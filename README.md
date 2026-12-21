# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed, predictions, fan chat and AI commentary.
Built for India AI Open Round 2 (Full Stack Developer, Build level).

## Structure

```
server/    API + WebSocket hub (Node, TypeScript, Express 5, ws, Postgres)
scripts/   contract checks against a running server
```

## Run locally

```bash
cd server
npm install
cp .env.example .env   # fill in DATABASE_URL, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
npm run dev            # http://localhost:4000
```

## Check the contract

```bash
API=http://localhost:4000 ADMIN_EMAIL=... ADMIN_PASSWORD=... ./scripts/contract.sh
node scripts/ws-check.mjs http://localhost:4000
```

## Endpoints so far

| Method | Path | Auth | Result |
| --- | --- | --- | --- |
| GET | `/api/health` | none | `{ "status": "ok" }` |
| POST | `/api/auth/signup` | none | 201 `{ token, user }`; 409 if the email exists; 400 if invalid |
| POST | `/api/auth/login` | none | 200 `{ token, user }`; 401 on a wrong email or password |
| POST | `/api/matches/:id/simulate` | admin | 401 without a valid token, 403 for a fan |
| WS | `/ws?matchId=<id>&since=<seq>` | none | sends a `hello` message (ball feed comes next) |

## Decisions

- **Roles are set on the server only.** Signup ignores any `role` in the body and always creates a fan. The single admin account is created at startup from `ADMIN_EMAIL` / `ADMIN_PASSWORD`.
- **Auth:** bcrypt (cost 10) for passwords; a JWT signed with `JWT_SECRET` carries the user id and role, valid for 7 days, sent as `Authorization: Bearer <token>`.
- **Login errors** use one message for an unknown email and a wrong password, so emails can't be probed.
- **Signup returns 201** (resource created).
- **Schema** is created at startup with `CREATE TABLE IF NOT EXISTS`, so a fresh database needs no manual step.
