import { useState } from 'react';
import type { FormEvent } from 'react';
import { MATCH } from './useMatchFeed';

const suggestions = ['Who is the top scorer?', 'What is the current score?', 'What happened on the last ball?'];

export function AskPanel() {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function ask(text: string) {
    if (pending || !text.trim()) return;
    setQuestion(text);
    setPending(true);
    setError('');
    setAnswer('');
    try {
      const response = await fetch(`${MATCH}/ask`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: text }),
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) throw new Error('Match stats are unavailable. Try again in a moment.');
      const result = await response.json() as { answer: string };
      setAnswer(result.answer);
    } catch {
      setError('Couldn’t load an answer. Check your connection and try again.');
    } finally {
      setPending(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void ask(question);
  }

  return (
    <section className="fan-panel ask-panel" aria-labelledby="ask-heading">
      <h2 id="ask-heading">Ask the match</h2>
      <form className="chat-form" onSubmit={submit}>
        <label htmlFor="match-question">Question about this match</label>
        <div className="actions">
          <input id="match-question" maxLength={300} value={question} onChange={(event) => setQuestion(event.target.value)} readOnly={pending} />
          <button disabled={pending || !question.trim()}>Ask</button>
        </div>
      </form>
      <div className="ask-suggestions" aria-label="Example questions">
        {suggestions.map((text) => <button key={text} className="quiet" type="button" disabled={pending} onClick={() => void ask(text)}>{text}</button>)}
      </div>
      <div role="status" aria-live="polite" aria-atomic="true">
        {pending && <p className="muted">Checking the match data…</p>}
        {answer && <p className="ask-answer">{answer}</p>}
      </div>
      {error && <p className="fan-error" role="alert">{error}</p>}
    </section>
  );
}
