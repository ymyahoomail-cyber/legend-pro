// Standalone Engine 2 XAUUSD Paper-Trade Bot (Telegram Alert)
// Zero external npm packages. Uses GitHub Secrets: TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID
// Does NOT touch Engine 1, server, bot, Redis, or rules.json.
import fs from 'node:fs';
import path from 'node:path';

const RULES_PATH = 'gold/engine2-rules.json';
const STATE_PATH = 'gold/engine2-state.json';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';

const rules = JSON.parse(fs.readFileSync(RULES_PATH, 'utf8'));

function loadState() {
  if (fs.existsSync(STATE_PATH)) {
    try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); } catch {}
  }
  return { openTrade: null, stats: { total: 0, wins: 0, losses: 0, pnlR: 0 }, lastSignalTs: 0 };
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

async function sendTelegram(text) {
  if (!BOT_TOKEN || !CHAT_ID) {
    console.log('[DRY RUN - Telegram secrets missing]\n' + text);
    return;
  }
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: CHAT_ID, text, parse_mode: 'HTML' }),
  });
  if (!res.ok) console.error('[TELEGRAM ERR]', await res.text());
}

async function fetchYahoo(interval, range) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=${interval}&range=${range}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`Yahoo fetch failed: ${res.status}`);
  const data = await res.json();
  const r = data.chart.result[0];
  const ts = r.timestamp || [];
  const q = r.indicators.quote[0];
  const bars = [];
  for (let i = 0; i < ts.length; i++) {
    if (q.open[i] == null || q.high[i] == null || q.low[i] == null || q.close[i] == null) continue;
    bars.push({ ts: ts[i] * 1000, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i] });
  }
  return bars;
}

function ema(vals, period) {
  const out = new Array(vals.length).fill(vals[0] || 0);
  const k = 2 / (period + 1);
  for (let i = 1; i < vals.length; i++) out[i] = vals[i] * k + out[i - 1] * (1 - k);
  return out;
}

function calcAtr(bars, period = 14) {
  let atr = 0;
  for (let i = 1; i < bars.length; i++) {
    const tr = Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - bars[i - 1].c), Math.abs(bars[i].l - bars[i - 1].c));
    atr = i === 1 ? tr : (atr * (period - 1) + tr) / period;
  }
  return atr;
}

function calcRsi(bars, period = 14) {
  let g = 0, l = 0;
  for (let i = 1; i < bars.length; i++) {
    const d = bars[i].c - bars[i - 1].c;
    g = i === 1 ? Math.max(0, d) : (g * (period - 1) + Math.max(0, d)) / period;
    l = i === 1 ? Math.max(0, -d) : (l * (period - 1) + Math.max(0, -d)) / period;
  }
  return 100 - 100 / (1 + (l === 0 ? 100 : g / l));
}

async function main() {
  const state = loadState();
  const [bars5, bars1h] = await Promise.all([
    fetchYahoo('5m', '5d'),
    fetchYahoo('1h', '1mo'),
  ]);

  if (bars5.length < 30 || bars1h.length < 55) {
    console.log('[SKIP] Insufficient live candles.');
    return;
  }

  const last = bars5[bars5.length - 1];
  const prev = bars5[bars5.length - 2];

  // 1. Manage open paper trade
  if (state.openTrade) {
    const t = state.openTrade;
    let closed = null;
    if (t.dir === 'BUY') {
      if (last.l <= t.sl) closed = { result: 'LOSS', r: -1, price: t.sl };
      else if (last.h >= t.tp1) closed = { result: 'WIN (1:1)', r: 1, price: t.tp1 };
    } else {
      if (last.h >= t.sl) closed = { result: 'LOSS', r: -1, price: t.sl };
      else if (last.l <= t.tp1) closed = { result: 'WIN (1:1)', r: 1, price: t.tp1 };
    }
    if (closed) {
      state.stats.total++;
      if (closed.r > 0) state.stats.wins++; else state.stats.losses++;
      state.stats.pnlR = +(state.stats.pnlR + closed.r).toFixed(2);
      const wr = ((state.stats.wins / state.stats.total) * 100).toFixed(1);
      await sendTelegram(
        `<b>[PAPER CLOSE] XAUUSD ${t.dir} — ${closed.result}</b>\n` +
        `Strategy: ${t.strategy}\n` +
        `Entry: ${t.entry.toFixed(2)} | Exit: ${closed.price.toFixed(2)}\n` +
        `Total Trades: ${state.stats.total} | Win%: ${wr}% | Net R: ${state.stats.pnlR}`
      );
      state.openTrade = null;
      saveState(state);
    }
    return;
  }

  // 2. Compute 1h Trend & 1h MACD
  const c1 = bars1h.map(b => b.c);
  const e21 = ema(c1, 21), e50 = ema(c1, 50);
  const e12 = ema(c1, 12), e26 = ema(c1, 26);
  const macdLine = e12.map((v, i) => v - e26[i]);
  const sigLine = ema(macdLine, 9);
  const i1 = bars1h.length - 1;
  const macdHist = macdLine[i1] - sigLine[i1];
  const h1Trend = (e21[i1] > e50[i1] && c1[i1] > e21[i1]) ? 1 : (e21[i1] < e50[i1] && c1[i1] < e21[i1]) ? -1 : 0;

  // 3. Compute 5m Sweep + S/R Rejection + RSI + Candle + Killzone
  const slice20 = bars5.slice(-21, -1);
  const hi20 = Math.max(...slice20.map(b => b.h));
  const lo20 = Math.min(...slice20.map(b => b.l));
  const rng = last.h - last.l || 1e-9;
  const body = Math.abs(last.c - last.o);
  const atr5 = calcAtr(bars5.slice(-30));
  const rsi5 = calcRsi(bars5.slice(-30));
  const hr = new Date(last.ts).getUTCHours();
  const inKillzone = hr >= 7 && hr < 18;

  const bullSweep = (last.l < lo20 || prev.l < lo20) && last.c > lo20;
  const bearSweep = (last.h > hi20 || prev.h > hi20) && last.c < hi20;
  const bullRej = last.l <= lo20 * 1.0005 && (Math.min(last.o, last.c) - last.l) / rng > 0.35;
  const bearRej = last.h >= hi20 * 0.9995 && (last.h - Math.max(last.o, last.c)) / rng > 0.35;
  const bullCandle = last.c > last.o && (last.c > prev.h || body / rng > 0.55);
  const bearCandle = last.c < last.o && (last.c < prev.l || body / rng > 0.55);
  const rsiOk = rsi5 >= 35 && rsi5 <= 65;

  let signal = null;
  // Sniper 7-Factor check first
  if (h1Trend === 1 && macdHist > 0 && bullSweep && bullRej && rsiOk && bullCandle && inKillzone) {
    signal = { dir: 'BUY', strategy: 'SNIPER_7F (74.2% / 82.8%)', slAtr: 6.0 };
  } else if (h1Trend === -1 && macdHist < 0 && bearSweep && bearRej && rsiOk && bearCandle && inKillzone) {
    signal = { dir: 'SELL', strategy: 'SNIPER_7F (74.2% / 82.8%)', slAtr: 6.0 };
  }
  // Core Daily check
  else if (h1Trend === 1 && macdHist > 0 && bullSweep) {
    signal = { dir: 'BUY', strategy: 'CORE_DAILY (1hTrend+1hMACD+Sweep)', slAtr: 4.0 };
  } else if (h1Trend === -1 && macdHist < 0 && bearSweep) {
    signal = { dir: 'SELL', strategy: 'CORE_DAILY (1hTrend+1hMACD+Sweep)', slAtr: 4.0 };
  }

  if (signal && last.ts > state.lastSignalTs) {
    const slDist = signal.slAtr * atr5;
    const entry = last.c;
    const sl = signal.dir === 'BUY' ? entry - slDist : entry + slDist;
    const tp1 = signal.dir === 'BUY' ? entry + slDist : entry - slDist;
    const tp05 = signal.dir === 'BUY' ? entry + slDist * 0.5 : entry - slDist * 0.5;

    state.openTrade = { dir: signal.dir, strategy: signal.strategy, entry, sl, tp1, tp05, openedAt: last.ts };
    state.lastSignalTs = last.ts;
    saveState(state);

    await sendTelegram(
      `<b>[PAPER SIGNAL] XAUUSD ${signal.dir}</b>\n` +
      `Strategy: ${signal.strategy}\n` +
      `Entry: ${entry.toFixed(2)}\n` +
      `SL (${signal.slAtr} ATR): ${sl.toFixed(2)}\n` +
      `TP 1:0.5: ${tp05.toFixed(2)}\n` +
      `TP 1:1: ${tp1.toFixed(2)}\n` +
      `<i>Paper trade tracking active.</i>`
    );
  } else {
    console.log(`[OK] ${new Date(last.ts).toISOString()} Price=${last.c.toFixed(2)} | No signal.`);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
