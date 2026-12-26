import { createRoot } from 'react-dom/client';
import type { BallJson } from '../src/matches';
import { RECENT_BALLS, useMatchFeed } from './useMatchFeed';
import { nextPredictableOver } from '../src/game/prediction-rules';
import { TEAM_NAMES } from '../src/game/names';
import { AccountPanel, ChatPanel, LeaderboardPanel, PredictionPanel, useFanSession } from './fanPanels';
import { AskPanel } from './askPanel';
import './style.css';

const extras: Record<string, [string, string]> = {
  wide: ['Wd', 'Wide'],
  noball: ['Nb', 'No-ball'],
  bye: ['B', 'Bye'],
  legbye: ['Lb', 'Leg bye'],
};

function describe(ball: BallJson): [string, string, string] {
  if (ball.wicket) return ['W', `${ball.dismissed ?? ball.batter} is out`, 'wicket'];
  const runs = `${ball.runs} ${ball.runs === 1 ? 'run' : 'runs'}`;
  const extra = extras[ball.extraType];
  if (extra) return [extra[0], `${extra[1]} · ${runs}`, 'extra'];
  if (ball.runsOffBat === 6) return ['6', 'Six runs', 'boundary'];
  if (ball.runsOffBat === 4) return ['4', 'Four runs', 'boundary'];
  return [String(ball.runs), ball.runs ? runs : 'Dot ball', ''];
}

function FeedItem({ ball, line }: { ball: BallJson; line?: string }) {
  const [mark, label, tone] = describe(ball);
  return (
    <li className="delivery">
      <span className={`ball-mark ${tone}`} aria-hidden="true">{mark}</span>
      <div>
        <p className="delivery-result">{label}</p>
        <p className="delivery-players">{ball.bowler} to {ball.batter}</p>
        {line && <p className="delivery-commentary">{line}</p>}
      </div>
      <span className="delivery-over">
        Over {ball.over}{ball.ball === null ? '' : ` · Ball ${ball.ball}`}
      </span>
    </li>
  );
}

function App() {
  const { score, balls, lines, connection, retry, chat, appendChat, leaderboard, communityState, predictionRevision } = useMatchFeed();
  const { session, save } = useFanSession();
  const inInnings = balls.filter((ball) => ball.cycle === score?.cycle && ball.innings === score.innings);
  const recent = inInnings.slice(-6);
  const newestFirst = [...balls].reverse();
  const target = score ? nextPredictableOver({ cycle: score.cycle, innings: score.innings }, newestFirst[0]) : null;

  return (
    <>
      <header className="masthead">
        <div className="page-width masthead-inner">
          <span className="wordmark">Krikbuzz<span> Live</span></span>
          <span className={`connection ${connection === 'Live' ? 'connected' : ''}`} role="status">
            <span />{connection}
          </span>
        </div>
      </header>
      <main className="page-width">
        <div className="title-block">
          <p className="eyebrow">Demo match</p>
          <h1>Blue Tigers <span>vs</span> Red Falcons</h1>
          <nav className="match-nav" aria-label="Match sections">
            <a href="#score-heading">Score</a><a href="#prediction-heading">Predictions</a><a href="#chat-heading">Fan chat</a><a href="#ask-heading">Ask the match</a>
          </nav>
        </div>
        <div className="match-layout">
          <section className="scorecard" aria-labelledby="score-heading">
            <h2 id="score-heading">Scoreboard</h2>
            {score ? (
              <>
                <p className="innings">Innings {score.innings} · {TEAM_NAMES[score.innings - 1]} batting</p>
                <div className="scoreline">
                  <strong aria-label={`${score.runs} runs for ${score.wickets} wickets`}>{score.runs}<span>/</span>{score.wickets}</strong>
                  <span>{score.overs} overs</span>
                </div>
                <dl className="score-stats">
                  <div><dt>Run rate</dt><dd>{score.runRate.toFixed(2)}</dd></div>
                  <div><dt>Extras</dt><dd>{score.extras}</dd></div>
                  {score.target !== null && <div><dt>Target</dt><dd>{score.target}</dd></div>}
                </dl>
                <div className="recent">
                  <h3>Recent deliveries</h3>
                  {recent.length ? (
                    <ul className="recent-balls" aria-label="Recent deliveries in this innings">
                      {recent.map((ball) => {
                        const [mark, label, tone] = describe(ball);
                        return <li key={ball.seq} className={`ball-mark ${tone}`} aria-label={label}>{mark}</li>;
                      })}
                    </ul>
                  ) : <p>Waiting for the first ball of this innings.</p>}
                </div>
              </>
            ) : <p>{connection === 'Unavailable' ? 'The score could not be loaded.' : 'Waiting for match data…'}</p>}
            {connection === 'Unavailable' && <button type="button" onClick={retry}>Try again</button>}
            {connection === 'Offline' && score && <p className="notice">Showing the last score received.</p>}
          </section>

          <section className="feed" aria-labelledby="feed-heading">
            <header className="feed-heading">
              <h2 id="feed-heading">Ball-by-ball</h2>
              <span>Latest {RECENT_BALLS}</span>
            </header>
            {newestFirst.length ? (
              <ol className="deliveries" tabIndex={0} aria-label="Recent ball-by-ball commentary">
                {newestFirst.map((ball) => <FeedItem key={ball.seq} ball={ball} line={lines[ball.seq]?.commentary ?? ball.commentary} />)}
              </ol>
            ) : <p className="empty">Deliveries will appear here as the match starts.</p>}
          </section>
        </div>
        <div className="fan-layout">
          <div>
            <AskPanel />
            <PredictionPanel session={session} target={target} revision={predictionRevision} live={connection === 'Live'} />
            <LeaderboardPanel leaderboard={leaderboard} state={communityState} />
          </div>
          <div>
            <ChatPanel session={session} messages={chat} state={communityState} append={appendChat} />
            <AccountPanel session={session} save={save} />
          </div>
        </div>
      </main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
