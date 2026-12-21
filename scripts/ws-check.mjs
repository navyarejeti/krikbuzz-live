// Opens one WebSocket to the hub and prints the first message.
// Usage (after npm install in server/): node ../scripts/ws-check.mjs wss://your-app.up.railway.app
import { createRequire } from 'node:module';
const require = createRequire(new URL('../server/package.json', import.meta.url));
const WebSocket = require('ws');

const base = (process.argv[2] ?? 'ws://localhost:4000').replace(/^http/, 'ws');
const ws = new WebSocket(`${base}/ws?matchId=demo&since=0`);
const timer = setTimeout(() => { console.error('FAIL  no message within 5 s'); process.exit(1); }, 5000);
ws.on('message', (m) => {
  clearTimeout(timer);
  console.log('PASS  websocket message:', m.toString());
  ws.close();
});
ws.on('error', (e) => { console.error('FAIL ', e.message); process.exit(1); });
