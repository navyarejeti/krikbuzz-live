import { EventEmitter } from 'node:events';
import { pool } from './db';
import { BallRow, Delivery, Positions, Scoreboard, rollDelivery, scoreboard, startPositions, step } from './game/cricket';
import { sidesFor } from './game/names';
import { settlePredictions } from './predictions';

// The JSON shape of one ball, as the API returns it.
export interface BallJson {
  seq: number;
  matchId: string;
  cycle: number;
  innings: number;
  over: number;
  ball: number | null;
  legal: boolean;
  runsOffBat: number;
  extraType: string;
  extraRuns: number;
  runs: number;
  wicket: boolean;
  batter: string;
  bowler: string;
  dismissed: string | null;
  commentary?: string;
  commentarySource?: 'ai' | 'fallback';
}

export class NotFoundError extends Error {}

export interface ScoreSnapshot extends Scoreboard {
  matchId: string;
  cycle: number;
  innings: number;
  target: number | null;
  lastSeq: number;
}

const ballEvents = new EventEmitter();

export function onBallCommitted(listener: (ball: BallJson, score: ScoreSnapshot, predictionsChanged: boolean) => void) {
  ballEvents.on('ball', listener);
  return () => ballEvents.off('ball', listener);
}

export function parseSince(raw: unknown): number | null {
  if (raw === undefined) return 0;
  if (typeof raw !== 'string' || raw.length === 0 || /\D/.test(raw)) return null;
  const since = Number(raw);
  return Number.isSafeInteger(since) ? since : null;
}

export async function ensureMatch(id: string, title: string): Promise<void> {
  const start = startPositions();
  await pool.query(
    `INSERT INTO matches (id, title, cycle, innings, striker, non_striker, next_bat, target, last_seq)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0)
     ON CONFLICT (id) DO NOTHING`,
    [id, title, start.cycle, start.innings, start.striker, start.nonStriker, start.nextBat, start.target],
  );
}

export async function matchExists(id: string): Promise<boolean> {
  const { rowCount } = await pool.query('SELECT 1 FROM matches WHERE id = $1', [id]);
  return (rowCount ?? 0) > 0;
}

function toBallJson(matchId: string, r: any): BallJson {
  return {
    seq: Number(r.seq),
    matchId,
    cycle: r.cycle,
    innings: r.innings,
    over: r.over,
    ball: r.ball,
    legal: r.legal,
    runsOffBat: r.runs_off_bat,
    extraType: r.extra_type,
    extraRuns: r.extra_runs,
    runs: r.runs_off_bat + r.extra_runs,
    wicket: r.wicket,
    batter: r.batter,
    bowler: r.bowler,
    dismissed: r.dismissed,
    ...(r.commentary ? { commentary: r.commentary, commentarySource: r.commentary_source } : {}),
  };
}

function toBallRow(r: any): BallRow {
  return {
    cycle: r.cycle,
    innings: r.innings,
    over: r.over,
    ball: r.ball,
    legal: r.legal,
    runsOffBat: r.runs_off_bat,
    extraType: r.extra_type,
    extraRuns: r.extra_runs,
    wicket: r.wicket,
    batter: r.batter,
    bowler: r.bowler,
    dismissed: r.dismissed,
  };
}

// Plays one delivery. The match row is locked for the whole transaction, so the
// simulator loop and the admin endpoint take turns and every seq is unique and in order.
export async function playBall(matchId: string, rng: () => number = Math.random, delivery?: Delivery): Promise<BallJson> {
  const client = await pool.connect();
  let ball: BallJson;
  let score: ScoreSnapshot;
  let predictionsChanged: boolean;
  try {
    await client.query('BEGIN');
    const m = await client.query('SELECT * FROM matches WHERE id = $1 FOR UPDATE', [matchId]);
    if (m.rowCount === 0) throw new NotFoundError(`match ${matchId} not found`);
    const row = m.rows[0];

    const pos: Positions = {
      cycle: row.cycle,
      innings: row.innings,
      striker: row.striker,
      nonStriker: row.non_striker,
      nextBat: row.next_bat,
      target: row.target,
    };

    const inn = await client.query(
      'SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 AND innings = $3 ORDER BY seq',
      [matchId, pos.cycle, pos.innings],
    );
    const inningsBalls = inn.rows.map(toBallRow);
    const sides = sidesFor(pos.innings);
    const result = step(pos, inningsBalls, delivery ?? rollDelivery(rng), sides.batting, sides.bowling);

    const seq = Number(row.last_seq) + 1;
    const b = result.ball;
    const inserted = await client.query(
      `INSERT INTO balls (match_id, seq, cycle, innings, over, ball, legal, runs_off_bat,
                          extra_type, extra_runs, wicket, batter, bowler, dismissed, commentary_pending)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, true)
       RETURNING *`,
      [matchId, seq, b.cycle, b.innings, b.over, b.ball, b.legal, b.runsOffBat,
        b.extraType, b.extraRuns, b.wicket, b.batter, b.bowler, b.dismissed],
    );

    const n = result.next;
    await client.query(
      `UPDATE matches SET cycle = $2, innings = $3, striker = $4, non_striker = $5,
                          next_bat = $6, target = $7, last_seq = $8
       WHERE id = $1`,
      [matchId, n.cycle, n.innings, n.striker, n.nonStriker, n.nextBat, n.target, seq],
    );

    ball = toBallJson(matchId, inserted.rows[0]);
    score = {
      matchId, cycle: n.cycle, innings: n.innings, target: n.target, lastSeq: seq,
      ...(result.inningsEnded ? scoreboard([]) : result.scoreAfter),
    };
    predictionsChanged = await settlePredictions(client, matchId, b, inningsBalls, result.inningsEnded);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  // A delivery to the socket is only eligible once replay can read the same committed ball.
  ballEvents.emit('ball', ball, score, predictionsChanged);
  return ball;
}

export async function listBalls(matchId: string, since: number, through = Number.MAX_SAFE_INTEGER, limit: number | null = null): Promise<BallJson[]> {
  const { rows } = await pool.query(
    'SELECT * FROM balls WHERE match_id = $1 AND seq > $2 AND seq <= $3 ORDER BY seq LIMIT $4',
    [matchId, since, through, limit],
  );
  return rows.map((r) => toBallJson(matchId, r));
}

export async function pendingCommentary(): Promise<BallJson[]> {
  const { rows } = await pool.query('SELECT * FROM balls WHERE commentary_pending ORDER BY match_id, seq LIMIT 25');
  return rows.map((row) => toBallJson(row.match_id, row));
}

export async function listMatches() {
  const { rows } = await pool.query(
    'SELECT id, title, cycle, innings, target, last_seq FROM matches ORDER BY id',
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    cycle: r.cycle,
    innings: r.innings,
    target: r.target,
    lastSeq: Number(r.last_seq),
  }));
}

// Scoreboard for the innings being played right now.
export async function currentScoreboard(matchId: string): Promise<ScoreSnapshot> {
  const m = await pool.query('SELECT * FROM matches WHERE id = $1', [matchId]);
  if (m.rowCount === 0) throw new NotFoundError(`match ${matchId} not found`);
  const row = m.rows[0];
  // Read through the same seq as the match position, even if another ball commits between queries.
  const inn = await pool.query(
    'SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND seq <= $4 ORDER BY seq',
    [matchId, row.cycle, row.innings, row.last_seq],
  );
  return {
    matchId,
    cycle: row.cycle,
    innings: row.innings,
    target: row.target,
    lastSeq: Number(row.last_seq),
    ...scoreboard(inn.rows.map(toBallRow)),
  };
}
