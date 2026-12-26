import { Router } from 'express';
import { requireAuth, requireRole } from '../auth';
import { currentScoreboard, listBalls, listMatches, matchExists, NotFoundError, parseSince, playBall } from '../matches';
import { BUCKETS } from '../game/prediction-rules';
import { getLeaderboard, listPredictions, recordPrediction } from '../predictions';
import { allowChatAttempt, listChat, saveChat } from '../chat';
import { isChatAllowed, normalizeChatText } from '../moderation';
import { askMatch } from '../ask';

export const matchesRouter = Router();

matchesRouter.get('/', async (_req, res) => {
  res.json({ matches: await listMatches() });
});

// Every ball after `since`, in order. since=0 (or no since) returns the whole match so far.
matchesRouter.get('/:id/balls', async (req, res) => {
  const id = String(req.params.id);
  const since = parseSince(req.query.since);
  if (since === null) {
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

matchesRouter.post('/:id/predictions', requireAuth, async (req, res) => {
  const { innings, over, bucket, cycle } = req.body ?? {};
  if ((innings !== 1 && innings !== 2) || !Number.isSafeInteger(over) || over < 1 || !BUCKETS.includes(bucket) ||
      (cycle !== undefined && (!Number.isSafeInteger(cycle) || cycle < 1))) {
    res.status(400).json({ error: 'Use innings 1 or 2, a positive over, and bucket 0-5, 6-10 or 11+.' });
    return;
  }
  const result = await recordPrediction(String(req.params.id), res.locals.user.id, { innings, over, bucket, cycle });
  res.status(result.status).json(result.body);
});

matchesRouter.get('/:id/predictions', requireAuth, async (req, res) => {
  const matchId = String(req.params.id);
  if (!await matchExists(matchId)) {
    res.status(404).json({ error: 'match not found' });
    return;
  }
  res.json({ predictions: await listPredictions(matchId, res.locals.user.id) });
});

matchesRouter.get('/:id/leaderboard', async (req, res) => {
  if (!await matchExists(req.params.id)) {
    res.status(404).json({ error: 'match not found' });
    return;
  }
  res.json({ leaderboard: await getLeaderboard(req.params.id) });
});

matchesRouter.get('/:id/chat', async (req, res) => {
  if (!await matchExists(req.params.id)) {
    res.status(404).json({ error: 'match not found' });
    return;
  }
  res.json({ messages: await listChat(req.params.id) });
});

matchesRouter.post('/:id/ask', async (req, res) => {
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  if (!question || question.length > 300 || question.includes('\0')) {
    res.status(400).json({ error: 'Enter a question of 1–300 characters.' });
    return;
  }
  try {
    const { answer, routing } = await askMatch(String(req.params.id), question);
    res.set('X-Ask-Routing', routing).json({ answer });
  } catch (error) {
    if (!(error instanceof NotFoundError)) throw error;
    res.status(404).json({ error: 'match not found' });
  }
});

matchesRouter.post('/:id/chat', requireAuth, async (req, res) => {
  const matchId = String(req.params.id);
  const userId = res.locals.user.id;
  const text = typeof req.body?.text === 'string' ? normalizeChatText(req.body.text) : '';
  if (!text || text.includes('\0') || [...text].length > 280) {
    res.status(400).json({ error: 'Enter a message of 1–280 characters.' });
    return;
  }
  if (!await matchExists(matchId)) {
    res.status(404).json({ error: 'match not found' });
    return;
  }
  if (!await allowChatAttempt(userId)) {
    res.set('Retry-After', '10').status(429).json({ error: 'Slow down. You can send five messages every ten seconds.' });
    return;
  }
  if (!await isChatAllowed(text)) {
    res.status(422).json({ error: 'Message blocked. Keep fan chat respectful.' });
    return;
  }
  res.status(201).json({ message: await saveChat(matchId, userId, text) });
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
