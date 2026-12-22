import 'dotenv/config';
import http from 'node:http';
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import { WebSocketServer } from 'ws';
import { pool } from './db';
import { schema } from './schema';
import { authRouter } from './routes/auth';
import { matchesRouter } from './routes/matches';
import { ensureMatch } from './matches';
import { DEMO_MATCH_ID, startSimulator } from './simulator';

const app = express();
app.use(cors());
app.use(express.json());

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});
app.use('/api/auth', authRouter);
app.use('/api/matches', matchesRouter);

// Errors that carry a 4xx status (e.g. malformed JSON from express.json) keep it.
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = Number(err?.status ?? err?.statusCode) || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'internal error' : 'bad request' });
});

// API and WebSocket share one HTTP server, because the host exposes a single port.
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url ?? '', 'http://localhost');
  ws.send(JSON.stringify({
    type: 'hello',
    matchId: url.searchParams.get('matchId'),
    since: Number(url.searchParams.get('since') ?? 0),
  }));
  // Echo for now; replaced by the real hub on day 3.
  ws.on('message', (m) => ws.send(m.toString()));
});

// The admin account comes from environment variables, so it never appears in code
// and the admin role cannot be reached through signup.
async function seedAdmin() {
  const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) return;
  const hash = await bcrypt.hash(ADMIN_PASSWORD, 10);
  await pool.query(
    `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, 'Admin', 'admin')
     ON CONFLICT (email) DO UPDATE SET role = 'admin', password_hash = EXCLUDED.password_hash`,
    [ADMIN_EMAIL.trim().toLowerCase(), hash],
  );
}

async function main() {
  await pool.query(schema);
  await seedAdmin();
  await ensureMatch(DEMO_MATCH_ID, 'Demo match');
  if (process.env.SIMULATOR_ENABLED !== 'false') {
    // Runs in the background; the server answers requests while the simulator works.
    startSimulator().catch((e) => console.error('simulator failed to start', e));
  }
  // The host assigns the port; 4000 is only the local default.
  const port = Number(process.env.PORT) || 4000;
  server.listen(port, () => console.log(`listening on ${port}`));
}

main().catch((e) => {
  console.error('startup failed', e);
  process.exit(1);
});
