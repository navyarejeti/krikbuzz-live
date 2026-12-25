import assert from 'node:assert/strict';
import test from 'node:test';
import { BUCKETS, nextPredictableOver, pointsFor } from '../src/game/prediction-rules';
import { isChatAllowed, localModeration } from '../src/moderation';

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
