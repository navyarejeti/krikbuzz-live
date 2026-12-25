import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { ChatMessage } from '../src/chat';
import type { LeaderboardEntry, Prediction } from '../src/predictions';
import { BUCKETS } from '../src/game/prediction-rules';
import type { Bucket, OverTarget } from '../src/game/prediction-rules';
import { MATCH } from './useMatchFeed';

const SESSION_KEY = 'krikbuzz-fan';
type Session = { token: string; user: { id: number; name: string } };

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, { cache: 'no-store', ...options });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? 'Please try again.');
  return body as T;
}

function post<T>(path: string, data: object, token?: string) {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return request<T>(path, { method: 'POST', headers, body: JSON.stringify(data) });
}

export function useFanSession() {
  const [session, setSession] = useState<Session | null>(() => {
    try {
      return JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as Session | null;
    } catch {
      return null;
    }
  });
  function save(next: Session | null) {
    setSession(next);
    try {
      if (next) localStorage.setItem(SESSION_KEY, JSON.stringify(next));
      else localStorage.removeItem(SESSION_KEY);
    } catch {
      // Sign-in still works for this tab when local storage is unavailable.
    }
  }
  return { session, save };
}

export function AccountPanel({ session, save }: { session: Session | null; save: (next: Session | null) => void }) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setPending(true);
    setError('');
    try {
      save(await post<Session>(`/api/auth/${mode}`, values));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="fan-panel" id="fan-account" aria-labelledby="account-heading">
      <h2 id="account-heading">Fan account</h2>
      {session ? <div className="account-row"><p>Signed in as <strong>{session.user.name}</strong></p><button type="button" onClick={() => save(null)}>Sign out</button></div> : (
        <>
          <form onSubmit={submit} className="account-form">
            {mode === 'signup' && <label>Name<input name="name" autoComplete="name" required maxLength={60} /></label>}
            <label>Email<input name="email" type="email" autoComplete="email" required /></label>
            <label>Password<input name="password" type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} required minLength={6} /></label>
            <div className="actions">
              <button disabled={pending}>{mode === 'login' ? 'Sign in' : 'Create account'}</button>
              <button className="quiet" type="button" disabled={pending} onClick={() => { setError(''); setMode(mode === 'login' ? 'signup' : 'login'); }}>
                {mode === 'login' ? 'Create an account' : 'Back to sign in'}
              </button>
            </div>
          </form>
          {error && <p role="alert" className="fan-error">{error}</p>}
        </>
      )}
    </section>
  );
}

export function PredictionPanel({ session, target, revision, live }: {
  session: Session | null; target: OverTarget | null; revision: number; live: boolean;
}) {
  const [mine, setMine] = useState<Prediction[]>([]);
  const [mineRevision, setMineRevision] = useState(0);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const token = session?.token;

  useEffect(() => {
    if (!token) {
      setMine([]);
      setError('');
      return;
    }
    const abort = new AbortController();
    void request<{ predictions: Prediction[] }>(`${MATCH}/predictions`, {
      headers: { Authorization: `Bearer ${token}` }, signal: abort.signal,
    }).then(({ predictions }) => setMine(predictions)).catch((e: Error) => {
      if (!abort.signal.aborted) setError(e.message);
    });
    return () => abort.abort();
  }, [token, revision, mineRevision]);

  const active = mine.find((pick) => target && pick.cycle === target.cycle && pick.innings === target.innings && pick.over === target.over);
  const latest = mine[0];
  async function submit(bucket: Bucket) {
    if (!target || !token) return;
    setError('');
    setPending(true);
    try {
      const { prediction } = await post<{ prediction: Prediction }>(`${MATCH}/predictions`, { ...target, bucket }, token);
      setMine((current) => [prediction, ...current].slice(0, 12));
      setMineRevision((value) => value + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="fan-panel" aria-labelledby="prediction-heading">
      <h2 id="prediction-heading">Predict the next over</h2>
      <p>{target ? `Innings ${target.innings} · Over ${target.over}` : 'Waiting for the match to start…'}</p>
      {session ? <>
        <div className="bucket-options" aria-label="Runs in the next over">
          {BUCKETS.map((bucket) => (
            <button key={bucket} type="button" aria-pressed={active?.bucket === bucket}
              disabled={!live || !target || pending || Boolean(active)} onClick={() => void submit(bucket)}>{bucket} runs</button>
          ))}
        </div>
        {latest && <p role="status">Your latest pick · {latest.bucket} runs · {latest.voided ? 'Over voided' : latest.points === null ? 'Awaiting result' : `${latest.points} points`}</p>}
      </> : <a href="#fan-account">Sign in to predict</a>}
      <p className="muted">10 points for the right bucket, 3 for an adjacent one.</p>
      {error && <p role="alert" className="fan-error">{error}</p>}
    </section>
  );
}

type CommunityState = 'loading' | 'ready' | 'error';

export function LeaderboardPanel({ leaderboard, state }: { leaderboard: LeaderboardEntry[]; state: CommunityState }) {
  return (
    <section className="fan-panel" aria-labelledby="leaderboard-heading">
      <h2 id="leaderboard-heading">Leaderboard</h2>
      {leaderboard.length ? <ol className="ranking">
        {leaderboard.map((entry) => <li key={entry.userId}><span>{entry.name}</span><strong>{entry.points} pts</strong></li>)}
      </ol> : <p>{state === 'loading' ? 'Loading leaderboard…' : state === 'error' ? 'Leaderboard unavailable.' : 'No scored predictions yet.'}</p>}
    </section>
  );
}

export function ChatPanel({ session, messages, state, append }: {
  session: Session | null; messages: ChatMessage[]; state: CommunityState; append: (message: ChatMessage) => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session || !text.trim()) return;
    setError('');
    setPending(true);
    try {
      const { message } = await post<{ message: ChatMessage }>(`${MATCH}/chat`, { text }, session.token);
      append(message);
      setText('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="fan-panel" aria-labelledby="chat-heading">
      <h2 id="chat-heading">Fan chat</h2>
      <div role="log" aria-label="Match messages" className="chat-log" tabIndex={0}>
        {messages.length ? <ul>{[...messages].reverse().map((message) => (
          <li key={message.id}><strong>{message.name}</strong><p>{message.text}</p></li>
        ))}</ul> : <p>{state === 'loading' ? 'Loading chat…' : state === 'error' ? 'Chat history unavailable.' : 'No messages yet.'}</p>}
      </div>
      {session ? <form className="chat-form" onSubmit={submit}>
        <label htmlFor="chat-message">Message</label>
        <div className="actions">
          <input id="chat-message" value={text} maxLength={280} onChange={(event) => setText(event.target.value)} readOnly={pending} />
          <button disabled={pending || !text.trim()}>Send</button>
        </div>
        {error && <p role="alert" className="fan-error">{error}</p>}
      </form> : <a href="#fan-account">Sign in to chat</a>}
    </section>
  );
}
