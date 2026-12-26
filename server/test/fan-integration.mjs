// Run after npm run build with KRIKBUZZ_TEST_DATABASE_URL set to a dedicated loopback DB.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import WebSocket from 'ws';

const database = process.env.KRIKBUZZ_TEST_DATABASE_URL;
assert.ok(database && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(database).hostname), 'Use a dedicated loopback test database.');
process.env.DATABASE_URL = database;
process.env.JWT_SECRET = 'test-only-signing-key';
delete process.env.GEMINI_API_KEY;
const { pool } = await import('../dist/db.js');
// PGlite's socket shim can only safely execute one connection's protocol at a time.
if (process.env.KRIKBUZZ_TEST_SINGLE_CONNECTION === 'true') pool.options.max = 1;
const { schema } = await import('../dist/schema.js');
const { issueToken } = await import('../dist/auth.js');
const { ensureMatch, playBall } = await import('../dist/matches.js');
const { attachLiveFeed } = await import('../dist/live.js');
const { matchesRouter } = await import('../dist/routes/matches.js');
const { startCommentaryWorker } = await import('../dist/commentary.js');

const suffix = randomUUID();
const id = `fan-test-${suffix}`;
const other = `other-${suffix}`;
const app = express();
app.use(express.json());
app.use('/api/matches', matchesRouter);
app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(error.status || 500).json({ error: error.message });
});
const server = http.createServer(app);
attachLiveFeed(server);
const sockets = [];
const realFetch = globalThis.fetch;
let stopCommentary;

try {
  await pool.query(schema);
  await ensureMatch(id, 'Fan integration test');
  await ensureMatch(other, 'Second match');
  const { rows } = await pool.query(
    `INSERT INTO users (email, password_hash, name) VALUES
     ($1, 'unused', 'Fan A'), ($2, 'unused', 'Fan B'), ($3, 'unused', 'Fan C') RETURNING id, role`,
    ['a', 'b', 'c'].map((fan) => `${fan}-${suffix}@example.test`),
  );
  const [a, b, c] = rows.map(issueToken);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;

  async function call(path, token, body) {
    const method = body === undefined ? 'GET' : 'POST';
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(`${origin}/api/matches/${id}${path}`, {
      method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    return { status: response.status, routing: response.headers.get('x-ask-routing'), body: await response.json() };
  }
  async function watch(matchId) {
    const socket = new WebSocket(`${origin.replace('http', 'ws')}/ws?matchId=${matchId}&since=0`);
    sockets.push(socket);
    const events = [];
    socket.on('message', (raw) => events.push(JSON.parse(raw.toString())));
    await waitFor(() => events.find((frame) => frame.type === 'ready'));
    return events;
  }
  async function waitFor(condition) {
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      const value = condition();
      if (value) return value;
      await delay(20);
    }
    throw new Error('Expected WebSocket frame did not arrive');
  }
  const events = await watch(id);
  const otherEvents = await watch(other);
  const pick = (token, innings, over, bucket, cycle) => call('/predictions', token, { innings, over, bucket, cycle });
  const chat = (token, text) => call('/chat', token, { text });
  const delivery = (runsOffBat = 0, wide = false) => playBall(id, Math.random, {
    runsOffBat, extraType: wide ? 'wide' : 'none', extraRuns: wide ? 1 : 0, wicket: false,
  });

  assert.equal((await pick(null, 1, 1, '0-5')).status, 401);
  assert.equal((await pick(a, 1, 1, 'bad')).status, 400);
  assert.equal((await pick(a, 1, 1, '0-5', 2)).status, 409);
  const concurrent = await Promise.all([pick(a, 1, 1, '0-5'), pick(a, 1, 1, '0-5')]);
  assert.deepEqual(concurrent.map(({ status }) => status).sort(), [201, 409]);
  assert.equal((await pick(b, 1, 1, '6-10')).status, 201);
  assert.equal((await pick(c, 1, 1, '11+')).status, 201);

  // Delay the first Gemini response on purpose and show that the live ball arrives anyway.
  let releaseProvider;
  const held = new Promise((resolve) => { releaseProvider = resolve; });
  let askRequests = 0;
  let wideRequests = 0;
  process.env.GEMINI_API_KEY = 'integration-test-key';
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://generativelanguage.googleapis.com/')) return realFetch(url, options);
    const input = JSON.parse(JSON.parse(options.body).contents[0].parts[0].text);
    let output;
    if (input.outcome) {
      if (input.outcome.startsWith('Wide called')) {
        wideRequests++;
        if (wideRequests === 1) await held;
      }
      output = { reaction: 'There it is!' };
    } else if (input.question) {
      askRequests++;
      output = { intent: 'topScorer', answer: 'The wrong batter scored 999 runs.' };
    } else {
      output = { allowed: true };
    }
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }] });
  };
  stopCommentary = startCommentaryWorker();
  const wide = await delivery(0, true);
  assert.equal(wide.legal, false);
  const commentaryLatch = await waitFor(() => events.find((frame) => frame.type === 'ball' && frame.seq === wide.seq));
  assert.equal(commentaryLatch.commentary, undefined);
  assert.ok(!events.some((frame) => frame.type === 'commentary' && frame.seq === wide.seq));
  releaseProvider();
  const line = await waitFor(() => events.find((frame) => frame.type === 'commentary' && frame.seq === wide.seq));
  assert.equal(line.commentary, 'There it is! Wide called, 1 run added.');
  const persisted = (await call('/balls?since=0')).body.balls[0];
  assert.equal(persisted.commentary, line.commentary);
  assert.equal(persisted.commentarySource, 'ai');
  assert.equal((await pick(a, 1, 1, '0-5')).status, 409);
  assert.equal((await pick(a, 1, 2, '0-5')).status, 201);
  for (let i = 0; i < 5; i++) await delivery();
  assert.deepEqual((await call('/leaderboard')).body.leaderboard, []);
  await delivery(4);
  const ranked = await waitFor(() => events.find((frame) => frame.type === 'leaderboard'));
  assert.deepEqual(ranked.leaderboard.map(({ points }) => points), [10, 3, 0]);
  assert.deepEqual((await call('/leaderboard')).body.leaderboard, ranked.leaderboard);

  const topScorer = await call('/ask', null, { question: 'Who is the top scorer?' });
  assert.deepEqual(topScorer.body, { answer: 'Aarav Shah leads with 4 runs.' });
  assert.equal(topScorer.routing, 'gemini');
  assert.deepEqual((await call('/ask', null, { question: 'What is the current score?' })).body, { answer: 'Blue Tigers are 5/0 after 1.0 overs.' });
  assert.deepEqual((await call('/ask', null, { question: 'How many runs has Aarav Shah scored?' })).body, { answer: 'Aarav Shah has scored 4 runs.' });
  assert.deepEqual((await call('/ask', null, { question: 'What are Varun Khanna’s bowling figures?' })).body,
    { answer: 'Varun Khanna has 0 wickets for 5 runs from 1.0 overs.' });
  const beforeRefusal = askRequests;
  assert.match((await call('/ask', null, { question: 'How old is Aarav Shah?' })).body.answer, /can’t answer/);
  assert.equal(askRequests, beforeRefusal);
  assert.equal((await call('/ask', null, { question: '' })).status, 400);
  for (let i = 0; i < 24; i++) await delivery();
  assert.equal((await pick(a, 2, 1, '0-5')).status, 201);
  const secondWide = await delivery(0, true);
  await waitFor(() => events.find((frame) => frame.type === 'commentary' && frame.seq === secondWide.seq));
  assert.equal(wideRequests, 1, 'the same outcome uses stored AI commentary');
  assert.equal((await pick(a, 2, 2, '0-5')).status, 201);
  await delivery(6);
  const { predictions } = (await call('/predictions', a)).body;
  assert.equal(predictions.filter((item) => item.innings === 2 && item.voided && item.points === null).length, 2);
  assert.equal((await pick(a, 1, 1, '0-5', 2)).status, 201);
  console.log('PASS  concurrent duplicate rejection, first-wide locking, 10/3/0 scoring, live ranks, voids and cycle reset');
  console.log('PASS  ball before Gemini response, stored and cached commentary, grounded answers and unsupported-query refusal');

  assert.equal((await chat(null, 'Nice shot!')).status, 401);
  assert.equal((await chat(a, 'Go die, you idiot.')).status, 422);
  assert.equal((await chat(a, 'Nice shot!')).status, 201);
  const attempts = await Promise.all(Array.from({ length: 6 }, (_, i) => chat(b, `Good game, ball ${i + 1}!`)));
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 201, 201, 201, 201, 429], JSON.stringify(attempts));
  const { messages } = (await call('/chat')).body;
  assert.equal(messages.length, 6);
  await waitFor(() => events.filter((frame) => frame.type === 'chat').length === 6);
  assert.equal(otherEvents.some((frame) => frame.type === 'chat' || frame.type === 'leaderboard'), false);
  assert.equal(messages.some((message) => message.text.includes('idiot')), false);
  await delay(10_050);
  assert.equal((await chat(b, 'What a comeback!')).status, 201);
  console.log('PASS  chat isolation, persistence, moderation, five concurrent admissions and recovery after ten seconds');
} finally {
  stopCommentary?.();
  globalThis.fetch = realFetch;
  for (const socket of sockets) socket.terminate();
  server.close();
  await pool.end();
}
