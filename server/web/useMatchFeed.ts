import { useEffect, useState } from 'react';
import type { BallJson, ScoreSnapshot } from '../src/matches';

const MATCH = '/api/matches/demo';
export const RECENT_BALLS = 24;

type Connection = 'Loading' | 'Connecting' | 'Catching up' | 'Live' | 'Reconnecting' | 'Offline' | 'Unavailable';
type ReadyFrame = { type: 'ready'; scoreboard: ScoreSnapshot };
type BallFrame = BallJson & { type: 'ball'; scoreboard?: ScoreSnapshot };

export function useMatchFeed() {
  const [score, setScore] = useState<ScoreSnapshot | null>(null);
  const [balls, setBalls] = useState<BallJson[]>([]);
  const [connection, setConnection] = useState<Connection>('Loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    let socket: WebSocket | null = null;
    let retry: number | undefined;
    let failures = 0;
    let lastSeq = 0;
    let hasSnapshot = false;
    let loading = false;

    async function get<T>(path: string): Promise<T> {
      const response = await fetch(path, { signal: abort.signal, cache: 'no-store' });
      if (!response.ok) throw new Error(`Match request failed (${response.status})`);
      return response.json() as Promise<T>;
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
        const message = JSON.parse(event.data) as BallFrame | ReadyFrame;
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

  return { score, balls, connection, retry: () => setAttempt((value) => value + 1) };
}
