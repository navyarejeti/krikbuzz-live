import { Router } from 'express';
import { requireAuth, requireRole } from '../auth';
import { currentScoreboard, listBalls, listMatches, matchExists, NotFoundError, playBall } from '../matches';

export const matchesRouter = Router();

matchesRouter.get('/', async (_req, res) => {
  res.json({ matches: await listMatches() });
});

// Every ball after `since`, in order. since=0 (or no since) returns the whole match so far.
matchesRouter.get('/:id/balls', async (req, res) => {
  const id = String(req.params.id);
  const raw = req.query.since;
  const since = raw === undefined ? 0 : Number(raw);
  if (!Number.isInteger(since) || since < 0) {
    res.status(400).json({ error: 'since must be a non-negative integer' });
    return;
  }
  if (!(await matchExists(id))) {
    res.status(404).json({ error: 'match not found' });
    return;
  }
  res.json({ balls: await listBalls(id, since) });
});

matchesRouter.get('/:id/scoreboard', async (req, res) => {
  try {
    res.json(await currentScoreboard(String(req.params.id)));
  } catch (e) {
    if (e instanceof NotFoundError) {
      res.status(404).json({ error: 'match not found' });
      return;
    }
    throw e;
  }
});

// Admin only: plays the next ball straight away, for testing without waiting for the timer.
matchesRouter.post('/:id/simulate', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    res.json({ ball: await playBall(String(req.params.id)) });
  } catch (e) {
    if (e instanceof NotFoundError) {
      res.status(404).json({ error: 'match not found' });
      return;
    }
    throw e;
  }
});
