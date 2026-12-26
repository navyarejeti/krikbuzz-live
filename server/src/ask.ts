import { pool } from './db';
import { currentScoreboard } from './matches';
import type { ScoreSnapshot } from './matches';
import { TEAM_NAMES } from './game/names';
import { BALLS_PER_OVER } from './game/cricket';
import { classifyQuestion, questionContext, REFUSAL } from './ask-intent';
import type { Intent } from './ask-intent';
import { deliveryFact } from './commentary';
import type { BallJson } from './matches';

type WindowParams = [matchId: string, cycle: number, lastSeq: number, innings: number | null];
const ballWindow = 'match_id = $1 AND cycle = $2 AND seq <= $3 AND ($4::int IS NULL OR innings = $4)';
const chargedRuns = "runs_off_bat + CASE WHEN extra_type IN ('wide', 'noball') THEN extra_runs ELSE 0 END";

const oversText = (balls: number) => `${Math.floor(balls / BALLS_PER_OVER)}.${balls % BALLS_PER_OVER}`;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

async function rankedAnswer(window: WindowParams, batting: boolean) {
  const player = batting ? 'batter' : 'bowler';
  const total = batting ? 'SUM(runs_off_bat)' : 'COUNT(*) FILTER (WHERE wicket)';
  const { rows } = await pool.query<{ player: string; total: number }>(
    `SELECT ${player} AS player, (${total})::int AS total FROM balls WHERE ${ballWindow}
     GROUP BY ${player} ORDER BY total DESC, player`, window,
  );
  const first = rows[0];
  if (!first) return REFUSAL;
  if (!first.total) return batting ? 'No batter has scored yet.' : 'No bowler has taken a wicket yet.';
  const leaders = rows.filter((row) => row.total === first.total).map((row) => row.player);
  const amount = plural(first.total, batting ? 'run' : 'wicket');
  if (leaders.length > 1) return `${leaders.join(', ')} are tied for the lead with ${amount} each.`;
  return `${first.player} leads with ${amount}.`;
}

async function playerAnswer(window: WindowParams, name: string, batting: boolean) {
  if (batting) {
    const { rows: [row] } = await pool.query<{ runs: number | null }>(
      `SELECT SUM(runs_off_bat)::int AS runs FROM balls WHERE ${ballWindow} AND batter = $5`, [...window, name],
    );
    return row.runs === null ? REFUSAL : `${name} has scored ${plural(row.runs, 'run')}.`;
  }
  const { rows: [row] } = await pool.query<{ wickets: number; runs: number | null; balls: number }>(
    `SELECT COUNT(*) FILTER (WHERE wicket)::int AS wickets, SUM(${chargedRuns})::int AS runs,
            COUNT(*) FILTER (WHERE legal)::int AS balls FROM balls WHERE ${ballWindow} AND bowler = $5`, [...window, name],
  );
  if (row.runs === null) return REFUSAL;
  return `${name} has ${plural(row.wickets, 'wicket')} for ${plural(row.runs, 'run')} from ${oversText(row.balls)} overs.`;
}

async function scoreFor(snapshot: ScoreSnapshot, innings: number) {
  if (snapshot.innings === innings) return snapshot;
  const { rows: [row] } = await pool.query<{ runs: number | null; wickets: number; balls: number; extras: number }>(
    `SELECT SUM(runs_off_bat + extra_runs)::int AS runs, COUNT(*) FILTER (WHERE wicket)::int AS wickets,
            COUNT(*) FILTER (WHERE legal)::int AS balls, SUM(extra_runs)::int AS extras FROM balls WHERE ${ballWindow}`,
    [snapshot.matchId, snapshot.cycle, snapshot.lastSeq, innings],
  );
  if (row.runs === null) return null;
  return { runs: row.runs, wickets: row.wickets, overs: oversText(row.balls), extras: row.extras,
    runRate: row.balls ? row.runs * BALLS_PER_OVER / row.balls : 0 };
}

async function answerIntent(intent: Intent, snapshot: ScoreSnapshot, context: ReturnType<typeof questionContext>) {
  const innings = context.scope === 'current' ? snapshot.innings : context.scope;
  const window: WindowParams = [snapshot.matchId, snapshot.cycle, snapshot.lastSeq, innings];
  switch (intent) {
    case 'topScorer': case 'topBowler':
      return rankedAnswer(window, intent === 'topScorer');
    case 'playerRuns': case 'bowlerFigures':
      return context.player ? playerAnswer(window, context.player, intent === 'playerRuns') : REFUSAL;
    case 'target':
      return snapshot.target === null || innings === 1 ? REFUSAL : `The chase target is ${plural(snapshot.target, 'run')}.`;
    case 'runsNeeded':
      return snapshot.target === null || innings === 1 ? REFUSAL : `${TEAM_NAMES[1]} need ${plural(snapshot.target - snapshot.runs, 'run')} to win.`;
    case 'lastBall': {
      const latestWindow = innings === null ? 'match_id = $1 AND seq <= $2' : ballWindow;
      const { rows: [last] } = await pool.query<Pick<BallJson, 'batter' | 'bowler' | 'wicket' | 'runsOffBat' | 'extraType' | 'extraRuns'>>(
        `SELECT batter, bowler, wicket, runs_off_bat AS "runsOffBat", extra_type AS "extraType", extra_runs AS "extraRuns"
         FROM balls WHERE ${latestWindow} ORDER BY seq DESC LIMIT 1`,
        innings === null ? [snapshot.matchId, snapshot.lastSeq] : window,
      );
      return last ? `${last.bowler} to ${last.batter}. ${deliveryFact(last)}` : REFUSAL;
    }
    case 'unsupported': return REFUSAL;
    default: {
      const side = innings ?? snapshot.innings;
      const score = await scoreFor(snapshot, side);
      if (!score) return REFUSAL;
      const team = TEAM_NAMES[side - 1];
      if (intent === 'runRate') return `${team} have a run rate of ${score.runRate.toFixed(2)} runs per over.`;
      if (intent === 'wickets') return `${team} have lost ${plural(score.wickets, 'wicket')}.`;
      if (intent === 'extras') return `${team} have received ${plural(score.extras, 'extra')}.`;
      return `${team} are ${score.runs}/${score.wickets} after ${score.overs} overs.`;
    }
  }
}

export async function askMatch(matchId: string, question: string) {
  const context = questionContext(question);
  // Pin answers to one match cycle and committed sequence. The model sees no stats.
  const snapshot = await currentScoreboard(matchId);
  const { intent, routing } = await classifyQuestion(question, context);
  return { answer: await answerIntent(intent, snapshot, context), routing };
}
