import { pool } from './db';
import { ensureMatch, playBall } from './matches';

export const DEMO_MATCH_ID = 'demo';
const INTERVAL_MS = 2000;       // one ball every 2 s, under the 3 s limit
const LOCK_KEY = 4242;          // advisory lock: only one instance drives the demo at a time
const RETRY_MS = 5000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Runs the demo match forever. Only the instance holding the advisory lock plays balls,
// so a second instance (later, for G1) stays idle and takes over if the first one dies.
export async function startSimulator(): Promise<void> {
  await ensureMatch(DEMO_MATCH_ID, 'Demo match');

  // A session-level lock lasts as long as this connection, so keep the client for the process lifetime.
  const lockClient = await pool.connect();
  for (;;) {
    const { rows } = await lockClient.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY]);
    if (rows[0].ok) break;
    await sleep(RETRY_MS);
  }
  console.log('simulator: this instance drives the demo match');

  const tick = async () => {
    try {
      await playBall(DEMO_MATCH_ID);
    } catch (e) {
      console.error('simulator: ball failed', e);
    }
    setTimeout(tick, INTERVAL_MS);
  };
  void tick();
}
