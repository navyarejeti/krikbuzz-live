import assert from 'node:assert/strict';
import test from 'node:test';
import { BUCKETS, nextPredictableOver, pointsFor } from '../src/game/prediction-rules';
import { geminiModerationStatus, isChatAllowed, localModeration, probeGeminiModeration } from '../src/moderation';

test('scoring includes both edges of each bucket and adjacent buckets earn three points', () => {
  for (const runs of [0, 5]) assert.deepEqual(BUCKETS.map((bucket) => pointsFor(bucket, runs)), [10, 3, 0]);
  for (const runs of [6, 10]) assert.deepEqual(BUCKETS.map((bucket) => pointsFor(bucket, runs)), [3, 10, 3]);
  for (const runs of [11, 22]) assert.deepEqual(BUCKETS.map((bucket) => pointsFor(bucket, runs)), [0, 3, 10]);
});

test('the first delivery locks an over and the target advances across innings and cycles', () => {
  const start = { cycle: 1, innings: 1 };
  assert.deepEqual(nextPredictableOver(start, undefined), { ...start, over: 1 });
  assert.deepEqual(nextPredictableOver(start, { ...start, over: 1 }), { ...start, over: 2 });
  assert.deepEqual(nextPredictableOver(start, { ...start, over: 5 }), { cycle: 1, innings: 2, over: 1 });
  const chase = { cycle: 1, innings: 2 };
  assert.deepEqual(nextPredictableOver(chase, { ...start, over: 5 }), { ...chase, over: 1 });
  assert.deepEqual(nextPredictableOver(chase, { ...chase, over: 5 }), { cycle: 2, innings: 1, over: 1 });
});

test('local moderation distinguishes chat abuse from sports criticism', async () => {
  assert.equal(localModeration('What a shot! The umpire made a bad call.'), true);
  assert.equal(localModeration('Blue Tigers are going to win this match.'), true);
  assert.equal(localModeration('You are a pathetic piece of trash.'), false);
  assert.equal(await isChatAllowed('Go die, you idiot.'), false);
});

test('provider readiness requires a valid verdict from Gemini', async (context) => {
  const original = process.env.GEMINI_API_KEY;
  context.after(() => {
    if (original === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = original;
  });
  delete process.env.GEMINI_API_KEY;
  await probeGeminiModeration();
  assert.equal(geminiModerationStatus(), 'not-configured');

  process.env.GEMINI_API_KEY = 'test-key';
  let response: Response;
  context.mock.method(globalThis, 'fetch', async () => response);
  context.mock.method(console, 'warn', () => {});
  response = Response.json({ candidates: [{ content: { parts: [{ text: '{"allowed":true}' }] } }] });
  await probeGeminiModeration();
  assert.equal(geminiModerationStatus(), 'ready');

  response = Response.json({ candidates: [{ content: { parts: [{ text: '{}' }] } }] });
  await probeGeminiModeration();
  assert.equal(geminiModerationStatus(), 'unavailable');
});
