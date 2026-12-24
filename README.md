# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed, predictions, fan chat and AI commentary.
Built for India AI Open Round 2 (Full Stack Developer, Build level).

## Structure

```
server/    API + WebSocket hub (Node, TypeScript, Express 5, ws, Postgres)
server/web/  React + Vite match centre, served by Express at /
scripts/   contract checks against a running server
```

## Run locally

```bash
cd server
npm install
cp .env.example .env   # fill in DATABASE_URL, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
npm run dev            # open http://localhost:4000 for the match centre
npm test               # cricket rules: scoreboard, overs, innings, wickets
```

The demo match starts on its own when the server starts. Set `SIMULATOR_ENABLED=false` to turn it off locally. On Railway, build and start from `server/` with `npm run build` and `npm start`. The build includes the match centre and uses the same public origin for the page, API and WebSocket.

## Check the contract

```bash
API=http://localhost:4000 ADMIN_EMAIL=... ADMIN_PASSWORD=... ./scripts/contract.sh
node scripts/ws-check.mjs http://localhost:4000
```

The WebSocket check opens 50 viewers plus a reconnecting viewer. It verifies sequence order, publish-to-receive latency (using synced test/server clocks), and replay against the REST history.

## Endpoints

| Method | Path | Auth | Result |
| --- | --- | --- | --- |
| GET | `/api/health` | none | `{ "status": "ok" }` |
| POST | `/api/auth/signup` | none | 201 `{ token, user }`; 409 if the email exists; 400 if invalid |
| POST | `/api/auth/login` | none | 200 `{ token, user }`; 401 on a wrong email or password |
| GET | `/api/matches` | none | `{ matches: [...] }` with id, cycle, innings, target, lastSeq |
| GET | `/api/matches/:id/balls?since=<seq>` | none | `{ balls: [...] }`: every ball with `seq` > since, in order; 400 if since is not a whole number; 404 for an unknown match |
| GET | `/api/matches/:id/scoreboard` | none | runs, wickets, overs, run rate, extras for the innings in play |
| POST | `/api/matches/:id/simulate` | admin | plays the next ball now and returns it; 401 without a token, 403 for a fan |
| WS | `/ws?matchId=<id>&since=<seq>` | none | sends `type: "ball"` for each missed ball in order, then `type: "ready"` with a scoreboard, then live `type: "ball"` frames |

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

**Planned rules (decided now, built on day 4)**
- **Predictions lock at the over's first delivery**, including a wide. Late predictions return 409.
- **Prediction uniqueness** is `(user_id, match_id, cycle, innings, over)`, so the second loop doesn't collide with the first.
- **An over cut short by the end of an innings is void**: nobody scores points for it, because fans predicted a full over.
- **Over numbering starts at 1**, as above. "3 for the next one" means the adjacent bucket.

**Schema**
- Created at startup with `CREATE TABLE IF NOT EXISTS`, so a fresh database needs no manual step.
