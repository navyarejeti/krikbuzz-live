import { EventEmitter } from 'node:events';
import { pool } from './db';
import { generateGeminiJson } from './gemini';
import { onBallCommitted, pendingCommentary } from './matches';
import type { BallJson } from './matches';

export interface CommentaryLine {
  matchId: string;
  seq: number;
  commentary: string;
  commentarySource: 'ai' | 'fallback';
}

const events = new EventEmitter();
const templates = new Map<string, string>();
let nextAttempt = 0;
const reactionWords = 'a again ah and another away back big comes delivery goes great here it is keeps look moment now oh on play right see still that the there this well we what'.split(' ');

export function onCommentaryPosted(listener: (line: CommentaryLine) => void) {
  events.on('commentary', listener);
  return () => events.off('commentary', listener);
}

export function deliveryFact(ball: Pick<BallJson, 'wicket' | 'runsOffBat' | 'extraType' | 'extraRuns'>) {
  const offBat = `${ball.runsOffBat} ${ball.runsOffBat === 1 ? 'run' : 'runs'} off the bat`;
  const extras = `${ball.extraRuns} ${ball.extraRuns === 1 ? 'run' : 'runs'}`;
  if (ball.wicket) return 'A wicket falls.';
  if (ball.extraType === 'wide') return `Wide called, ${extras} added.`;
  if (ball.extraType === 'noball') return ball.runsOffBat ? `No-ball, plus ${offBat}.` : `No-ball called, ${extras} added.`;
  if (ball.extraType === 'bye') return `The batting side adds ${extras} in byes.`;
  if (ball.extraType === 'legbye') return `The batting side adds ${extras} in leg byes.`;
  if (ball.runsOffBat === 0) return 'Dot ball, no run.';
  return `${offBat}.`;
}

async function makeCommentary(ball: BallJson): Promise<Pick<CommentaryLine, 'commentary' | 'commentarySource'>> {
  const fact = deliveryFact(ball);
  const key = `v1:${ball.wicket}:${ball.extraType}:${ball.runsOffBat}:${ball.extraRuns}`;
  let line = templates.get(key);
  if (!line) {
    const { rows } = await pool.query<{ line: string }>('SELECT line FROM commentary_templates WHERE delivery_key = $1', [key]);
    line = rows[0]?.line;
  }
  if (!line && process.env.GEMINI_API_KEY && Date.now() >= nextAttempt) {
    const vocabulary = [...reactionWords, ...(ball.wicket ? ['breakthrough', 'falls', 'wicket'] : []),
      ...(ball.runsOffBat >= 4 ? ['boundary', 'scoring', 'shot'] : [])];
    const { value } = await generateGeminiJson(
      'Write an expressive reaction of 2–6 words to this cricket delivery outcome. Return the reaction only, using words from the supplied vocabulary and ending with an exclamation mark. For example, "There it is!". Do not repeat the outcome or add statistics, names, or actions not given.',
      { outcome: fact, vocabulary },
      { type: 'OBJECT', properties: { reaction: { type: 'STRING' } }, required: ['reaction'] },
      5500,
    );
    const reaction = (value as { reaction?: unknown } | null)?.reaction;
    if (typeof reaction === 'string' && /^(?:[a-z]+ ){1,5}[a-z]+!$/i.test(reaction) &&
      reaction.slice(0, -1).toLowerCase().split(' ').every((word) => vocabulary.includes(word))) {
      line = `${reaction} ${fact}`;
      await pool.query('INSERT INTO commentary_templates (delivery_key, line) VALUES ($1, $2) ON CONFLICT DO NOTHING', [key, line]);
    } else {
      // Leave room for chat and Ask when the provider is slow or out of quota.
      nextAttempt = Date.now() + 25_000;
    }
  }
  if (!line) return { commentary: fact, commentarySource: 'fallback' };
  templates.set(key, line);
  return { commentary: line, commentarySource: 'ai' };
}

export function startCommentaryWorker() {
  let working = false;
  let stopped = false;
  async function drain() {
    if (working || stopped) return;
    working = true;
    try {
      while (!stopped) {
        const pending = await pendingCommentary();
        if (!pending.length) return;
        for (const ball of pending) {
          if (stopped) return;
          const line = await makeCommentary(ball);
          if (stopped) return;
          const updated = await pool.query(
            `UPDATE balls SET commentary = $3, commentary_source = $4, commentary_pending = false
             WHERE match_id = $1 AND seq = $2 AND commentary_pending`,
            [ball.matchId, ball.seq, line.commentary, line.commentarySource],
          );
          if (updated.rowCount) events.emit('commentary', { matchId: ball.matchId, seq: ball.seq, ...line } satisfies CommentaryLine);
        }
      }
    } catch (error) {
      console.error('commentary worker will retry', error);
    } finally {
      working = false;
    }
  }
  const unsubscribe = onBallCommitted(() => { void drain(); });
  const retry = setInterval(() => { void drain(); }, 3000);
  retry.unref();
  void drain();
  return () => {
    stopped = true;
    unsubscribe();
    clearInterval(retry);
  };
}
