# Krikbuzz Live

A real-time cricket match centre with a live scoreboard, ball-by-ball AI commentary, over predictions, a leaderboard, fan chat and grounded match Q&A.
Built for India AI Open Round 2 (Full Stack Developer, Build level).

[Open the live match centre](https://krikbuzz-live-production-33b7137b.up.railway.app/)

## Demo walkthrough

1. Open the match centre in two tabs. Disconnect and reconnect one tab to see it catch up from its last delivery.
2. Create a fan account. Pick a runs bucket for the next over and watch the leaderboard update after the over completes.
3. Send a friendly fan chat message. In **Ask the match**, try “Who is the top scorer?” and “What will the next ball be?” to see a data-backed answer and an unsupported-question response.

## Structure

```
server/    API + WebSocket hub (Node, TypeScript, Express 5, ws, Postgres)
server/web/  React + Vite match centre, served by Express at /
scripts/   contract checks against a running server
```

## Run locally

```bash
cd server
npm ci
cp .env.example .env   # fill in DATABASE_URL, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
npm run dev            # open http://localhost:4000 for the match centre
npm test               # cricket rules, prediction scoring and moderation
```

The demo match starts on its own when the server starts. Set `SIMULATOR_ENABLED=false` to turn it off locally. On Railway, build and start from `server/` with `npm run build` and `npm start`. The build includes the match centre and uses the same public origin for the page, API and WebSocket.

## Check the contract

```bash
API=http://localhost:4000 ADMIN_EMAIL=... ADMIN_PASSWORD=... ./scripts/contract.sh
node scripts/ws-check.mjs http://localhost:4000
# Use a dedicated local Postgres database, with no production data.
npm --prefix server run build
KRIKBUZZ_TEST_DATABASE_URL=postgres://... node server/test/fan-integration.mjs
```

The WebSocket check opens 50 viewers plus a reconnecting viewer. It verifies sequence order, publish-to-receive latency (using synced test/server clocks), and replay against the REST history.

## What would change at 100,000 viewers

The current deployment uses one WebSocket hub. Outbound bandwidth, concurrent socket memory and reconnect bursts would be the first things to measure. Multiple hubs could subscribe to a Redis channel and broadcast each committed delivery to their own clients. PostgreSQL would remain the source of truth for replay. Recent delivery caching and jittered retries would reduce database load when many viewers reconnect together.

## Endpoints

| Method | Path | Auth | Result |
| --- | --- | --- | --- |
| GET | `/api/health` | none | `{ "status": "ok" }` |
| POST | `/api/auth/signup` | none | 201 `{ token, user }`; 409 if the email exists; 400 if invalid |
| POST | `/api/auth/login` | none | 200 `{ token, user }`; 401 on a wrong email or password |
| GET | `/api/matches` | none | `{ matches: [...] }` with id, cycle, innings, target, lastSeq |
| GET | `/api/matches/:id/balls?since=<seq>` | none | `{ balls: [...] }`: every ball with `seq` > since, in order; 400 if since is not a whole number; 404 for an unknown match |
| GET | `/api/matches/:id/scoreboard` | none | runs, wickets, overs, run rate, extras for the innings in play |
| POST | `/api/matches/:id/predictions` | bearer | `{ innings, over, bucket }` with optional `cycle`; 201 `{ prediction }`, 409 for closed or duplicate picks |
| GET | `/api/matches/:id/predictions` | bearer | `{ predictions: [...] }` with the signed-in fan's recent picks and results |
| GET | `/api/matches/:id/leaderboard` | none | `{ leaderboard: [...] }` ranked by total points and correct picks |
| POST | `/api/matches/:id/chat` | bearer | `{ text }`; 201 `{ message }`, 422 if blocked, 429 if rate-limited |
| GET | `/api/matches/:id/chat` | none | `{ messages: [...] }` with the latest 50 accepted messages in order |
| POST | `/api/matches/:id/ask` | none | `{ question }` → `{ answer }`. Supports match score, run rate, wickets, extras, chase target, last delivery, player figures and match leaders |
| POST | `/api/matches/:id/simulate` | admin | plays the next ball now and returns it; 401 without a token, 403 for a fan |
| WS | `/ws?matchId=<id>&since=<seq>` | none | missed `ball` frames, `ready`, then live `ball`, `commentary`, `chat` and `leaderboard` frames |

Each ball has `seq`, `cycle`, `innings`, `over`, `ball` (legal ball number in the over, null for wides and no-balls), `legal`, `runsOffBat`, `extraType`, `extraRuns`, `runs`, `wicket`, `batter`, `bowler` and `dismissed`.

## Decisions

**Auth and roles**
- **Roles are set on the server only.** Signup ignores any `role` in the body and always creates a fan. The single admin account is created at startup from `ADMIN_EMAIL` / `ADMIN_PASSWORD`.
- **Auth:** bcrypt (cost 10) for passwords; a JWT signed with `JWT_SECRET` carries the user id and role, valid for 7 days, sent as `Authorization: Bearer <token>`.
- **Login errors** use one message for an unknown email and a wrong password, so emails can't be probed.
- **Signup returns 201** (resource created).

**Match data**
- **`seq` is global per match and never resets.** When the demo loops, `cycle` goes up and `seq` keeps counting, so a reconnecting client's `since` always works.
- **Overs are numbered from 1**, as in cricket: the first over is over 1.
- **Each innings is 5 overs**, or ends early on 10 wickets, or (innings 2) when the target is reached. Innings 2 is followed by a new cycle with innings 1.
- **Overs, balls and bowler are derived from the innings' balls**, not stored separately, so they can't drift apart.
- **Wides and no-balls are not legal balls**: they don't advance the over. Byes and leg-byes are legal. All extras count to the total, but byes and leg-byes are not credited to the batter.
- **Overs display as `12.3`** meaning 12 overs and 3 legal balls. **Run rate divides by the real overs** (75 balls = 12.5), so 120 runs gives 9.6, not 9.76.
- **Player names are fictional.** The demo match uses made-up squads, not real players.

**Simulator**
- **One ball every 2 seconds**, under the 3-second limit. A random roll gives wides, no-balls, byes, leg-byes, wickets and runs.
- **Restart-safe:** the position is stored in the `matches` row, so a restart carries on from the last `seq`.
- **One instance plays the demo:** a Postgres advisory lock. A second instance stays idle until the first stops. This is groundwork for two instances (G1).
- **Writes are serialised:** each ball is written in a transaction that locks the match row (`SELECT ... FOR UPDATE`), so the timer and the admin endpoint can't write the same `seq`.

**Live feed and reconnect**
- A connection joins its match room before reading the scoreboard snapshot. The snapshot's `lastSeq` fixes the end of replay. Balls through that sequence come from PostgreSQL in pages. Live balls that arrive during replay are buffered, then anything already replayed is skipped.
- The server publishes after the transaction commits. Live frames include `scoreboard`, which uses the same cricket rules as REST, and `publishedAt` for measuring latency. One serialised frame is shared across the match room. The hub currently runs on one instance.
- The browser starts from a score and recent history, then connects with `since` equal to the last delivered sequence. Reconnecting preserves that cursor. An unexpected gap triggers REST catch-up. Slow or disconnected clients can replay from PostgreSQL.

**Predictions**
- The first delivery locks the over, including a wide. While the current over is underway, picks open for the following over. When a fifth over starts, the first over of the next innings opens. The browser sends `cycle` so a stale tab cannot accidentally predict a later demo loop.
- Both prediction writes and ball writes lock the same match row. A unique database key allows one pick per fan, match, cycle, innings and over. Late and duplicate requests return 409.
- Scoring runs in the sixth legal ball's transaction, including extras in the run total. The right bucket earns 10 points, an adjacent bucket earns 3, and other picks earn 0. An incomplete or unplayed over in an innings that has ended is void. Scores accumulate across cycles on the match leaderboard.

**Fan chat**
- A PostgreSQL sliding window allows five submissions per fan in ten seconds. Moderated attempts count toward the limit, with no database transaction held while waiting for the model.
- Obvious abuse and messages classified as abusive by the local model return 422. Set `GEMINI_API_KEY` on the server for a hosted review of messages that pass the local screen. `GEMINI_MODEL` is optional. On an unavailable key, timeout or provider error, the local classifier decision applies. The local model uses a small English training sample, so its language coverage is limited.
- Only accepted messages are stored and broadcast. The chat history and leaderboard reload when a viewer reconnects.
- `GET /api/health` includes the `X-Gemini-Moderation` response header. `ready` means Gemini returned a valid allow verdict for a fixed startup probe. The request does not save or broadcast a chat message.

**Commentary and Ask**
- New deliveries are marked for commentary in the ball transaction. The WebSocket sends the ball immediately. A background worker then writes the commentary to that ball's `(match_id, seq)` and broadcasts a separate `commentary` frame. Pending deliveries survive a restart. Replay and REST include any stored line. Balls recorded before this feature may have no line.
- Gemini receives a delivery outcome stripped of names and scoreboard context. It writes a short reaction from a constrained vocabulary. The server validates it and appends the exact outcome. The resulting line is cached in PostgreSQL by delivery outcome, so repeat outcomes reuse it across matches and restarts. On provider errors or missing credentials the worker writes the verified outcome as fallback text. The `commentarySource` field distinguishes these cases.
- Ask pins the current cycle and sequence at request time. Gemini routes the question to a supported intent, and common questions also have a rule-based fallback. Only the routing decision is cached. PostgreSQL aggregates the score and player statistics, and server templates render the answers. Questions outside the data get a refusal. The `X-Ask-Routing` header shows whether the provider or fallback handled the intent.

**Schema**
- Created at startup with `CREATE TABLE IF NOT EXISTS`, so a fresh database needs no manual step.
