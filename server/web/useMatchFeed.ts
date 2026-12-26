import { useEffect, useState } from 'react';
import type { BallJson, ScoreSnapshot } from '../src/matches';
import type { ChatMessage } from '../src/chat';
import type { LeaderboardEntry } from '../src/predictions';

export const MATCH = '/api/matches/demo';
export const RECENT_BALLS = 24;

type Connection = 'Loading' | 'Connecting' | 'Catching up' | 'Live' | 'Reconnecting' | 'Offline' | 'Unavailable';
type ReadyFrame = { type: 'ready'; scoreboard: ScoreSnapshot };
type BallFrame = BallJson & { type: 'ball'; scoreboard?: ScoreSnapshot };
type ChatFrame = { type: 'chat'; message: ChatMessage };
type LeaderboardFrame = { type: 'leaderboard'; leaderboard: LeaderboardEntry[]; throughSeq: number };
type CommentaryFrame = Pick<BallJson, 'seq' | 'commentary' | 'commentarySource'> & { type: 'commentary' };

function mergeMessages(existing: ChatMessage[], added: ChatMessage[]) {
  const byId = new Map([...existing, ...added].map((message) => [message.id, message]));
  return [...byId.values()].sort((a, b) => a.id - b.id).slice(-50);
}

export function useMatchFeed() {
  const [score, setScore] = useState<ScoreSnapshot | null>(null);
  const [balls, setBalls] = useState<BallJson[]>([]);
  const [connection, setConnection] = useState<Connection>('Loading');
  const [attempt, setAttempt] = useState(0);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [communityState, setCommunityState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [predictionRevision, setPredictionRevision] = useState(0);
  const [lines, setLines] = useState<Record<number, CommentaryFrame>>({});

  useEffect(() => {
    const abort = new AbortController();
    let socket: WebSocket | null = null;
    let retry: number | undefined;
    let failures = 0;
    let lastSeq = 0;
    let hasSnapshot = false;
    let loading = false;
    let leaderboardSeq = -1;
    let communityRequest = 0;

    async function get<T>(path: string): Promise<T> {
      const response = await fetch(path, { signal: abort.signal, cache: 'no-store' });
      if (!response.ok) throw new Error(`Match request failed (${response.status})`);
      return response.json() as Promise<T>;
    }

    async function loadCommunity() {
      const request = ++communityRequest;
      const version = leaderboardSeq;
      try {
        const [history, leaders] = await Promise.all([
          get<{ messages: ChatMessage[] }>(`${MATCH}/chat`),
          get<{ leaderboard: LeaderboardEntry[] }>(`${MATCH}/leaderboard`),
        ]);
        if (abort.signal.aborted || request !== communityRequest) return;
        setChat((current) => mergeMessages(current, history.messages));
        if (version === leaderboardSeq) setLeaderboard(leaders.leaderboard);
        setCommunityState('ready');
      } catch {
        if (!abort.signal.aborted && request === communityRequest) setCommunityState('error');
      }
    }

    function rememberLines(added: CommentaryFrame[]) {
      const floor = lastSeq - RECENT_BALLS * 2;
      setLines((current) => {
        const next: Record<number, CommentaryFrame> = {};
        for (const line of [...Object.values(current), ...added]) {
          if (line.seq >= floor) next[line.seq] = line;
        }
        return next;
      });
    }

    async function recoverRecentLines() {
      // A line can finish between the first HTTP snapshot and the socket joining the room.
      try {
        const { balls: recent } = await get<{ balls: BallJson[] }>(`${MATCH}/balls?since=${Math.max(0, lastSeq - RECENT_BALLS)}`);
        if (!abort.signal.aborted) rememberLines(recent.flatMap(({ seq, commentary, commentarySource }) =>
          commentary ? [{ type: 'commentary', seq, commentary, commentarySource }] : []));
      } catch {
        // The live line stream and the ball feed remain available independently.
      }
    }

    function scheduleReconnect() {
      setConnection(navigator.onLine ? 'Reconnecting' : 'Offline');
      if (!navigator.onLine) return;
      window.clearTimeout(retry);
      const delay = Math.min(800 * 2 ** failures, 10_000);
      failures++;
      retry = window.setTimeout(connect, delay + Math.random() * 250);
    }

    function connect() {
      if (abort.signal.aborted || socket || loading) return;
      if (!navigator.onLine) {
        setConnection('Offline');
        return;
      }
      if (!hasSnapshot) {
        void loadSnapshot();
        return;
      }

      const url = new URL('/ws', window.location.href);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.search = new URLSearchParams({ matchId: 'demo', since: String(lastSeq) }).toString();
      setConnection(failures ? 'Reconnecting' : 'Connecting');
      const active = new WebSocket(url);
      socket = active;

      active.onopen = () => {
        if (socket === active) setConnection('Catching up');
      };
      active.onmessage = (event) => {
        if (socket !== active) return;
        const message = JSON.parse(event.data) as BallFrame | ReadyFrame | ChatFrame | LeaderboardFrame | CommentaryFrame;
        if (message.type === 'ball') {
          if (message.seq <= lastSeq) return;
          if (message.seq !== lastSeq + 1) {
            // Leave the cursor at the last complete delivery and repair from REST.
            socket = null;
            active.close();
            void loadSnapshot(lastSeq);
            return;
          }
          lastSeq = message.seq;
          setBalls((recent) => [...recent, message].slice(-RECENT_BALLS));
          if (message.scoreboard) setScore(message.scoreboard);
        } else if (message.type === 'ready') {
          setScore(message.scoreboard);
          setConnection('Live');
          failures = 0;
          setPredictionRevision((value) => value + 1);
          void loadCommunity();
          void recoverRecentLines();
        } else if (message.type === 'chat') {
          setChat((current) => mergeMessages(current, [message.message]));
        } else if (message.type === 'commentary') {
          rememberLines([message]);
        } else if (message.type === 'leaderboard' && message.throughSeq > leaderboardSeq) {
          leaderboardSeq = message.throughSeq;
          setLeaderboard(message.leaderboard);
          setPredictionRevision((value) => value + 1);
        }
      };
      active.onclose = (event) => {
        if (socket !== active) return;
        socket = null;
        if (event.code === 1008) setConnection('Unavailable');
        else scheduleReconnect();
      };
    }

    async function loadSnapshot(after?: number) {
      loading = true;
      setConnection(after === undefined ? 'Loading' : 'Catching up');
      try {
        const snapshot = await get<ScoreSnapshot>(`${MATCH}/scoreboard`);
        const since = after ?? Math.max(0, snapshot.lastSeq - RECENT_BALLS);
        const { balls: history } = await get<{ balls: BallJson[] }>(`${MATCH}/balls?since=${since}`);
        if (abort.signal.aborted) return;
        const throughSnapshot = history.filter((ball) => ball.seq <= snapshot.lastSeq);
        setBalls((recent) => [...(after === undefined ? [] : recent), ...throughSnapshot].slice(-RECENT_BALLS));
        setScore(snapshot);
        lastSeq = snapshot.lastSeq;
        hasSnapshot = true;
      } catch {
        if (!abort.signal.aborted) {
          if (navigator.onLine) setConnection('Unavailable');
          else setConnection('Offline');
        }
        return;
      } finally {
        loading = false;
      }
      connect();
    }

    function offline() {
      window.clearTimeout(retry);
      const active = socket;
      socket = null;
      active?.close();
      setConnection('Offline');
    }

    function online() {
      window.clearTimeout(retry);
      connect();
    }

    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    connect();
    return () => {
      abort.abort();
      window.clearTimeout(retry);
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
      const active = socket;
      socket = null;
      active?.close();
    };
  }, [attempt]);

  return {
    score, balls, lines, connection, chat, leaderboard, communityState, predictionRevision,
    appendChat: (message: ChatMessage) => setChat((current) => mergeMessages(current, [message])),
    retry: () => setAttempt((value) => value + 1),
  };
}
