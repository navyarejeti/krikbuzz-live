import { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { currentScoreboard, listBalls, NotFoundError, onBallCommitted, parseSince } from './matches';
import { onChatPosted } from './chat';
import { getLeaderboard } from './predictions';
import { onCommentaryPosted } from './commentary';

const REPLAY_PAGE = 200;
const MAX_PENDING_BALLS = 2000;
const MAX_BUFFERED_BYTES = 1024 * 1024;

interface Viewer {
  socket: WebSocket;
  matchId: string;
  lastSeq: number;
  pending: Map<number, string> | null;
}

async function sync(viewer: Viewer) {
  const { socket, matchId } = viewer;
  try {
    // The viewer is already in the room. This score fixes the upper bound of replay.
    const score = await currentScoreboard(matchId);
    if (viewer.lastSeq > score.lastSeq) {
      socket.close(1008, 'since is ahead of the match');
      return;
    }
    while (viewer.lastSeq < score.lastSeq && socket.readyState === WebSocket.OPEN) {
      const page = await listBalls(matchId, viewer.lastSeq, score.lastSeq, REPLAY_PAGE);
      if (socket.readyState !== WebSocket.OPEN) return;
      if (!page.length) throw new Error('missing committed replay balls');

      // Wait for the last write before reading another page so replay cannot outpace the socket.
      await new Promise<void>((resolve, reject) => {
        for (const [index, ball] of page.entries()) {
          const frame = JSON.stringify({ type: 'ball', ...ball });
          const callback = index === page.length - 1 ? (error?: Error) => {
            if (error) reject(error);
            else resolve();
          } : undefined;
          socket.send(frame, callback);
        }
      });
      viewer.lastSeq = page[page.length - 1].seq;
    }

    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'ready', scoreboard: score }));
    const pending = viewer.pending!;
    viewer.pending = null;
    for (const [seq, frame] of [...pending].sort(([a], [b]) => a - b)) offer(viewer, seq, frame);
  } catch (error) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (error instanceof NotFoundError) socket.close(1008, 'match not found');
    else {
      console.error('websocket replay failed', error);
      socket.close(1011, 'replay failed; reconnect');
    }
  }
}

function offer(viewer: Viewer, seq: number, frame: string) {
  const { socket } = viewer;
  if (socket.readyState !== WebSocket.OPEN || seq <= viewer.lastSeq) return;
  if (viewer.pending) {
    viewer.pending.set(seq, frame);
    if (viewer.pending.size > MAX_PENDING_BALLS) socket.terminate();
    return;
  }
  if (seq !== viewer.lastSeq + 1) {
    // Concurrent writers can finish their JS callbacks out of order. Recover from the DB.
    viewer.pending = new Map([[seq, frame]]);
    void sync(viewer);
    return;
  }
  if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
    socket.terminate();
    return;
  }
  viewer.lastSeq = seq;
  socket.send(frame);
}

export function attachLiveFeed(server: Server) {
  const hub = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
  const rooms = new Map<string, Set<Viewer>>();
  const pinged = new WeakSet<WebSocket>();

  function broadcast(matchId: string, message: object) {
    const room = rooms.get(matchId);
    if (!room?.size) return;
    const frame = JSON.stringify(message);
    for (const { socket } of room) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      if (socket.bufferedAmount > MAX_BUFFERED_BYTES) socket.terminate();
      else socket.send(frame);
    }
  }

  hub.on('connection', (socket, req) => {
    socket.on('error', () => socket.terminate());
    socket.on('pong', () => pinged.delete(socket));

    const { searchParams } = new URL(req.url ?? '', 'http://localhost');
    const matchId = searchParams.get('matchId') ?? '';
    const cursors = searchParams.getAll('since');
    const since = parseSince(cursors[0]);
    if (!matchId || matchId.length > 100 || cursors.length > 1 || since === null) {
      socket.close(1008, 'valid matchId and since required');
      return;
    }

    const room = rooms.get(matchId) ?? new Set<Viewer>();
    rooms.set(matchId, room);
    const viewer: Viewer = { socket, matchId, lastSeq: since, pending: new Map() };
    room.add(viewer);
    socket.once('close', () => {
      room.delete(viewer);
      if (!room.size) rooms.delete(matchId);
    });
    void sync(viewer);
  });

  const unsubscribe = onBallCommitted((ball, scoreboard, predictionsChanged) => {
    const room = rooms.get(ball.matchId);
    if (!room?.size) return;
    const frame = JSON.stringify({ type: 'ball', ...ball, scoreboard, publishedAt: Date.now() });
    for (const viewer of room) offer(viewer, ball.seq, frame);
    if (predictionsChanged) {
      void getLeaderboard(ball.matchId).then((leaderboard) => {
        broadcast(ball.matchId, { type: 'leaderboard', leaderboard, throughSeq: ball.seq });
      }).catch((error) => console.error('leaderboard broadcast failed', error));
    }
  });
  const unsubscribeChat = onChatPosted((message) => broadcast(message.matchId, { type: 'chat', message }));
  const unsubscribeCommentary = onCommentaryPosted((line) => broadcast(line.matchId, { type: 'commentary', ...line }));

  const heartbeat = setInterval(() => {
    for (const socket of hub.clients) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      if (pinged.has(socket)) socket.terminate();
      else {
        pinged.add(socket);
        socket.ping();
      }
    }
  }, 15_000);
  heartbeat.unref();
  hub.once('close', () => {
    unsubscribe();
    unsubscribeChat();
    unsubscribeCommentary();
    clearInterval(heartbeat);
  });
}
