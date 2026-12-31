// Engine 2 server for Render. Calls the bot every 5s and keeps its state safe on the engine2-state branch.
// Separate from Engine 1. Zero npm packages.
import http from 'node:http';
import fs from 'node:fs';
import { execFile } from 'node:child_process';

const PORT = Number(process.env.PORT || 10000);
const TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const CHAT = (process.env.TELEGRAM_CHAT_ID || '').trim();
const GH = (process.env.GH_STATE_TOKEN || '').trim();
const REPO = process.env.GH_REPO || 'ymyahoomail-cyber/legend-pro';
const BRANCH = 'engine2-state';
const STATE = 'gold/engine2-state.json';
const URL_ = `https://api.github.com/repos/${REPO}/contents/engine2-state.json`;

let busy = false, lastRun = 0, lastError = '', saved = '', savedAt = 0, saving = false;

http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end(`Engine 2 LIVE | Last run: ${lastRun ? new Date(lastRun).toISOString() : 'starting'} | State backup: ${GH ? (savedAt ? new Date(savedAt).toISOString() : 'pending') : 'OFF'} | ${lastError || 'OK'}\n`);
}).listen(PORT, () => console.log(`[Engine 2] port ${PORT}`));

const gh = (url, opt = {}) => fetch(url, {
  ...opt,
  headers: { Authorization: `Bearer ${GH}`, Accept: 'application/vnd.github+json', 'User-Agent': 'engine2', ...(opt.headers || {}) },
  signal: AbortSignal.timeout(20000),
});

async function restore() {
  if (!GH) { console.warn('[STATE] GH_STATE_TOKEN missing: state will reset on every restart/redeploy'); return; }
  const res = await gh(`${URL_}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github.raw+json' } });
  if (res.status === 404) return;
  if (!res.ok) throw new Error(`state restore HTTP ${res.status}`);
  const text = await res.text();
  JSON.parse(text);
  fs.writeFileSync(STATE, text);
  saved = text;
}

async function backup() {
  if (!GH || saving || !fs.existsSync(STATE)) return;
  saving = true;
  try {
    const text = fs.readFileSync(STATE, 'utf8');
    if (text === saved) return;
    const head = await gh(`${URL_}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github.object+json' } });
    if (!head.ok && head.status !== 404) throw new Error(`state read HTTP ${head.status}`);
    const sha = head.ok ? (await head.json()).sha : undefined;
    const res = await gh(URL_, {
      method: 'PUT',
      body: JSON.stringify({ message: 'engine2 state [skip render]', branch: BRANCH, sha, content: Buffer.from(text).toString('base64') }),
    });
    if (!res.ok) throw new Error(`state save HTTP ${res.status}`);
    saved = text; savedAt = Date.now(); lastError = '';
  } catch (e) {
    lastError = e.message; console.error('[STATE]', e.message);
  } finally { saving = false; }
}

// Serial number, trades and settings: save right away. Price/scan-time changes alone: every 5 minutes.
const important = (text) => {
  try {
    const s = JSON.parse(text);
    return JSON.stringify([s.serial, s.stats, s.openTrades, s.paused, s.enabledStrategies]);
  } catch { return ''; }
};

function maybeBackup() {
  if (!GH || !fs.existsSync(STATE)) return;
  const text = fs.readFileSync(STATE, 'utf8');
  if (text === saved) return;
  const wait = important(text) !== important(saved) ? 60000 : 300000;
  if (Date.now() - savedAt >= wait) backup();
}

function runBotOnce() {
  if (busy) return;
  busy = true;
  const env = { ...process.env };
  delete env.GH_STATE_TOKEN;
  execFile('node', ['gold/engine2-bot.mjs'], { env, timeout: 90000 }, (err, stdout, stderr) => {
    busy = false; lastRun = Date.now();
    if (stderr) console.error(stderr.trim());
    if (stdout && !stdout.startsWith('[OK]')) console.log(stdout.trim());
    if (err) console.error('[RUN]', err.message);
    maybeBackup();
  });
}

process.on('SIGTERM', async () => { await backup(); process.exit(0); });

async function start() {
  if (!TOKEN || !CHAT) { console.error('[WARN] TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID missing'); return; }
  try { await restore(); } catch (e) {
    // Never start with an empty state when the backup exists but cannot be read.
    lastError = e.message; console.error('[STATE]', e.message);
    setTimeout(start, 30000); return;
  }
  runBotOnce();
  setInterval(runBotOnce, 5000);
}
start();
