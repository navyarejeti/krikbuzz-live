// Use against a running server with the demo simulator enabled.
// node scripts/ws-check.mjs https://your-app.up.railway.app
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../server/package.json', import.meta.url));
const WebSocket = require('ws');
const base = (process.argv[2] ?? 'http://localhost:4000').replace(/^ws/, 'http');
const fanCount = 50;
const connections = [];

function connect(since) {
  const url = new URL(`/ws?matchId=demo&since=${since}`, base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(url, { handshakeTimeout: 10_000 });
  const fan = { socket, since, lastSeq: since, readySeq: null, received: new Map(), stopped: false, error: null };
  connections.push(fan);

  socket.on('message', (data) => {
    try {
      const message = JSON.parse(data.toString());
      if (message.type === 'ball') {
        assert.equal(message.seq, fan.lastSeq + 1, `out-of-order ball after seq ${fan.lastSeq}`);
        fan.lastSeq = message.seq;
        fan.received.set(message.seq, { message, arrival: Date.now() });
      } else if (message.type === 'ready') {
        assert.equal(message.scoreboard.lastSeq, fan.lastSeq, 'ready before replay finished');
        fan.readySeq = fan.lastSeq;
      }
    } catch (error) {
      fan.error = error;
    }
  });
  socket.on('error', (error) => { fan.error = error; });
  socket.on('close', (code) => {
    if (!fan.stopped) fan.error ??= new Error(`unexpected socket close (${code})`);
  });
  return fan;
}

function disconnect(fan) {
  fan.stopped = true;
  fan.socket.terminate();
}

async function waitFor(test, label) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    for (const fan of connections) if (fan.error) throw fan.error;
    if (test()) return;
    await delay(25);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function get(path) {
  const response = await fetch(new URL(path, base), { signal: AbortSignal.timeout(8000) });
  assert.ok(response.ok, `${path} returned ${response.status}`);
  return response.json();
}

try {
  const { lastSeq } = await get('/api/matches/demo/scoreboard');
  const fans = Array.from({ length: fanCount }, () => connect(lastSeq));
  const replayFan = connect(lastSeq);
  await waitFor(() => connections.every((fan) => fan.readySeq !== null), 'all sockets to finish replay');
  const missedAfter = replayFan.lastSeq;
  disconnect(replayFan);

  const liveAfter = Math.max(...fans.map((fan) => fan.lastSeq));
  const liveThrough = Math.max(liveAfter, missedAfter) + 3;
  await waitFor(() => fans.every((fan) => fan.lastSeq >= liveThrough), 'three live balls on every socket');
  let maxDelay = 0;
  let maxSpread = 0;
  for (let seq = liveAfter + 1; seq <= liveThrough; seq++) {
    const deliveries = fans.map((fan) => fan.received.get(seq));
    assert.ok(deliveries.every((delivery) => Number.isFinite(delivery?.message.publishedAt)));
    const times = deliveries.map((delivery) => delivery.arrival);
    maxSpread = Math.max(maxSpread, Math.max(...times) - Math.min(...times));
    for (const { message, arrival } of deliveries) {
      const latency = arrival - message.publishedAt;
      assert.ok(latency >= -1000 && latency <= 1000, `seq ${seq}: ${latency} ms publish-to-receive (check host clocks)`);
      maxDelay = Math.max(maxDelay, latency);
    }
  }

  const caughtUp = connect(missedAfter);
  await waitFor(() => caughtUp.readySeq !== null && caughtUp.lastSeq > caughtUp.readySeq, 'replay followed by a live ball');
  assert.ok(caughtUp.readySeq >= missedAfter + 3, 'expected at least three missed balls');
  const { balls } = await get(`/api/matches/demo/balls?since=${missedAfter}`);
  const missed = balls.filter((ball) => ball.seq <= caughtUp.readySeq);
  assert.equal(missed.length, caughtUp.readySeq - missedAfter);
  for (const ball of missed) {
    // Commentary is written after delivery, so REST may already have a line absent during replay.
    const { commentary, commentarySource, ...storedBall } = ball;
    const { commentary: replayedLine, commentarySource: replayedSource, ...replayedBall } = caughtUp.received.get(ball.seq).message;
    assert.deepEqual(replayedBall, { type: 'ball', ...storedBall });
    if (replayedLine !== undefined) {
      assert.equal(replayedLine, commentary);
      assert.equal(replayedSource, commentarySource);
    }
  }
  assert.ok(Number.isFinite(caughtUp.received.get(caughtUp.readySeq + 1)?.message.publishedAt));

  console.log(`PASS  ${fanCount} fans received every checked live ball in order. Max publish-to-receive: ${maxDelay} ms. Max fan-out spread: ${maxSpread} ms.`);
  console.log(`PASS  reconnect replayed seq ${missedAfter + 1}–${caughtUp.readySeq} from storage before resuming live.`);
} finally {
  for (const fan of connections) disconnect(fan);
}
