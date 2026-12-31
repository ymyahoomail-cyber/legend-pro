// Engine 2 — 24x7 Render Live Server (Instant Telegram reply + 5m scan)
// Completely separate from Engine 1. Zero npm packages.
import http from 'node:http';
import { execFile } from 'node:child_process';

const PORT = Number(process.env.PORT || 10000);
const BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const CHAT_ID = String(process.env.TELEGRAM_CHAT_ID || '').trim();

let busy = false;
let lastRun = 0;

// Dummy HTTP server so Render keeps the service alive 24x7
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end(`Engine 2 LIVE | Last run: ${lastRun ? new Date(lastRun).toISOString() : 'starting...'}\n`);
});
server.listen(PORT, () => console.log(`[Engine 2 Server] Listening on port ${PORT}`));

function runBotOnce() {
  if (busy) return;
  busy = true;
  execFile('node', ['gold/engine2-bot.mjs'], { env: process.env, timeout: 60000 }, (err, stdout, stderr) => {
    busy = false;
    lastRun = Date.now();
    if (stdout) console.log(stdout.trim());
    if (stderr) console.error(stderr.trim());
    if (err) console.error('[Engine 2 Run Err]', err.message);
  });
}

// Run immediately on startup, then every 5 seconds for instant Telegram commands
// (gold/engine2-bot.mjs skips duplicate signals on the same closed candle automatically)
if (!BOT_TOKEN || !CHAT_ID) {
  console.error('[WARN] TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID missing in Render Env Vars!');
} else {
  runBotOnce();
  setInterval(runBotOnce, 5000);
}
