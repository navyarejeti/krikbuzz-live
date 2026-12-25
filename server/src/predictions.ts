import type { PoolClient } from 'pg';
import { pool } from './db';
import { BALLS_PER_OVER } from './game/cricket';
import type { BallRow } from './game/cricket';
import { BUCKETS, nextPredictableOver, pointsFor } from './game/prediction-rules';
import type { Bucket, OverTarget } from './game/prediction-rules';

export interface Prediction extends OverTarget {
  bucket: Bucket;
  points: number | null;
  actualRuns: number | null;
  voided: boolean;
}

export interface LeaderboardEntry {
  rank: number;
  userId: number;
  name: string;
  points: number;
  correct: number;
}

const predictionColumns = 'cycle, innings, over, bucket, points, actual_runs AS "actualRuns", voided';

export async function recordPrediction(matchId: string, userId: number, input: Omit<OverTarget, 'cycle'> & { cycle?: number; bucket: Bucket }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // The simulator locks this same row before inserting the first delivery.
    const { rows: [position] } = await client.query<Pick<OverTarget, 'cycle' | 'innings'>>(
      'SELECT cycle, innings FROM matches WHERE id = $1 FOR UPDATE', [matchId],
    );
    if (!position) {
      await client.query('COMMIT');
      return { status: 404, body: { error: 'match not found' } };
    }
    const { rows: [latest] } = await client.query<OverTarget>(
      'SELECT cycle, innings, over FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1', [matchId],
    );
    const target = nextPredictableOver(position, latest);
    if (input.innings !== target.innings || input.over !== target.over || (input.cycle !== undefined && input.cycle !== target.cycle)) {
      await client.query('COMMIT');
      return { status: 409, body: { error: 'That over is closed for predictions.', next: target } };
    }
    const { rows: [prediction] } = await client.query<Prediction>(
      `INSERT INTO predictions (match_id, cycle, innings, over, user_id, bucket)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING ${predictionColumns}`,
      [matchId, target.cycle, target.innings, target.over, userId, input.bucket],
    );
    await client.query('COMMIT');
    return prediction
      ? { status: 201, body: { prediction } }
      : { status: 409, body: { error: 'You already predicted this over.' } };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function settlePredictions(client: PoolClient, matchId: string, ball: BallRow, inningsBalls: BallRow[], inningsEnded: boolean) {
  const key = [matchId, ball.cycle, ball.innings, ball.over];
  let changed = false;
  if (ball.ball === BALLS_PER_OVER) {
    const runs = inningsBalls.reduce((total, past) => past.over === ball.over ? total + past.runsOffBat + past.extraRuns : total,
      ball.runsOffBat + ball.extraRuns);
    const result = await client.query(
      `UPDATE predictions SET actual_runs = $5,
         points = CASE bucket WHEN '0-5' THEN $6::smallint WHEN '6-10' THEN $7::smallint ELSE $8::smallint END
       WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over = $4 AND points IS NULL AND NOT voided`,
      [...key, runs, ...BUCKETS.map((bucket) => pointsFor(bucket, runs))],
    );
    changed = Boolean(result.rowCount);
  }
  if (inningsEnded) {
    // Any remaining picks in this innings were for an incomplete or unplayed over.
    const result = await client.query(
      `UPDATE predictions SET voided = true WHERE match_id = $1 AND cycle = $2 AND innings = $3
       AND over >= $4 AND points IS NULL AND NOT voided`, key,
    );
    changed ||= Boolean(result.rowCount);
  }
  return changed;
}

export async function listPredictions(matchId: string, userId: number) {
  const { rows } = await pool.query<Prediction>(
    `SELECT ${predictionColumns} FROM predictions WHERE match_id = $1 AND user_id = $2
     ORDER BY cycle DESC, innings DESC, over DESC LIMIT 12`, [matchId, userId],
  );
  return rows;
}

export async function getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
  const { rows } = await pool.query<Omit<LeaderboardEntry, 'rank'>>(
    `SELECT u.id AS "userId", u.name, SUM(p.points)::int AS points,
            COUNT(*) FILTER (WHERE p.points = 10)::int AS correct
     FROM predictions p JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1 AND p.points IS NOT NULL
     GROUP BY u.id, u.name ORDER BY points DESC, correct DESC, u.id LIMIT 50`, [matchId],
  );
  return rows.map((row, index) => ({ rank: index + 1, ...row }));
}
