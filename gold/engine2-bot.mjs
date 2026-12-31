// Standalone Engine 2 XAUUSD Paper-Trade Bot (Telegram Alert + Commands)
// Zero external npm packages. Uses GitHub Secrets: TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID
// Does NOT touch Engine 1, server, bot, Redis, or rules.json.
import fs from 'node:fs';

const RULES_PATH = 'gold/engine2-rules.json';
const STATE_PATH = 'gold/engine2-state.json';

const BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const CHAT_ID = String(process.env.TELEGRAM_CHAT_ID || '').trim();
const IST = 330 * 60000;
const istString = ms => new Date(ms + IST).toISOString().slice(0, 16).replace('T', ' ');

let rules = {};
if (fs.existsSync(RULES_PATH)) {
  try { rules = JSON.parse(fs.readFileSync(RULES_PATH, 'utf8')); } catch {}
}

const STRATEGY_INFO = {
  SNIPER: {
    id: 'SNIPER',
    name: 'SNIPER_7F (74.2% / 82.8%) — 1hTrend+1hMACD+Sweep+Rej+RSI+Candle+Killzone',
    slAtr: 6.0,
  },
  CORE: {
    id: 'CORE',
    name: 'CORE_DAILY — 1hTrend+1hMACD+Sweep',
    slAtr: 4.0,
  },
};

function loadState() {
  const base = {
    serial: 0,
    paused: false,
    enabledStrategies: { SNIPER: true, CORE: true },
    openTrade: null,
    closedTrades: [],
    stats: { total: 0, wins: 0, losses: 0, pnlR: 0 },
    byStrategy: {
      SNIPER: { total: 0, wins: 0, losses: 0, pnlR: 0 },
      CORE: { total: 0, wins: 0, losses: 0, pnlR: 0 },
    },
    lastSignalTs: 0,
    tgOffset: 0,
    lastPrice: 0,
    lastBarTs: 0,
  };
  if (fs.existsSync(STATE_PATH)) {
    try {
      const saved = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
      return {
        ...base,
        ...saved,
        enabledStrategies: { ...base.enabledStrategies, ...(saved.enabledStrategies || {}) },
        stats: { ...base.stats, ...(saved.stats || {}) },
        byStrategy: {
          SNIPER: { ...base.byStrategy.SNIPER, ...(saved.byStrategy?.SNIPER || {}) },
          CORE: { ...base.byStrategy.CORE, ...(saved.byStrategy?.CORE || {}) },
        },
        closedTrades: Array.isArray(saved.closedTrades) ? saved.closedTrades : [],
      };
    } catch {}
  }
  return base;
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

async function sendTelegram(text) {
  if (!BOT_TOKEN || !CHAT_ID) {
    console.log('[DRY RUN - Telegram secrets missing]\n' + text);
    return false;
  }
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: CHAT_ID, text, parse_mode: 'HTML' }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      console.error('[TELEGRAM ERR]', await res.text());
      return false;
    }
    return true;
  } catch (e) {
    console.error('[TELEGRAM FETCH ERR]', e?.message || e);
    return false;
  }
}

function fmtStratStats(s) {
  if (!s || !s.total) return '0 trades';
  const wr = ((s.wins / s.total) * 100).toFixed(1);
  return `${wr}% (${s.wins}W/${s.losses}L/${s.total}) | Net R: ${s.pnlR}`;
}

async function pollTelegramCommands(state) {
  if (!BOT_TOKEN || !CHAT_ID) return false;
  let changed = false;
  try {
    const url = `https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?offset=${state.tgOffset || 0}&timeout=1`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return false;
    const j = await res.json();
    for (const u of (j.result || [])) {
      state.tgOffset = u.update_id + 1;
      changed = true;
      const msg = u.message;
      if (!msg || String(msg.chat?.id) !== CHAT_ID) continue;
      const text = String(msg.text || '').trim();
      const [rawCmd, arg1] = text.split(/\s+/);
      const cmd = (rawCmd || '').toLowerCase().split('@')[0];

      if (cmd === '/start' || cmd === '/help') {
        await sendTelegram(
          `<b>Gold Engine (Engine 2 — XAUUSD)</b>\n` +
          `Commands:\n` +
          `/status — Bot status, enabled strategies & open trade\n` +
          `/open — Current open paper trade details\n` +
          `/stats — Overall & strategy-wise win rate\n` +
          `/on SNIPER or /on CORE — Enable strategy\n` +
          `/off SNIPER or /off CORE — Disable strategy\n` +
          `/pause | /resume — Pause or resume signals`
        );
      } else if (cmd === '/status') {
        const sOn = state.enabledStrategies.SNIPER ? 'ON ✅' : 'OFF ❌';
        const cOn = state.enabledStrategies.CORE ? 'ON ✅' : 'OFF ❌';
        const openTxt = state.openTrade
          ? `#${state.openTrade.id} ${state.openTrade.dir} @ ${state.openTrade.entry.toFixed(2)} (SL: ${state.openTrade.sl.toFixed(2)})`
          : 'None';
        await sendTelegram(
          `<b>Gold Engine Status (XAUUSD)</b>\n` +
          `Mode: PAPER | Paused: ${state.paused ? 'YES' : 'NO'}\n` +
          `Last Price: ${state.lastPrice ? state.lastPrice.toFixed(2) : 'n/a'}\n` +
          `Last Scan: ${state.lastBarTs ? istString(state.lastBarTs) + ' IST' : 'n/a'}\n` +
          `Serial #: ${state.serial}\n` +
          `Open Trade: ${openTxt}\n` +
          `SNIPER_7F: ${sOn}\n` +
          `CORE_DAILY: ${cOn}\n` +
          `Total Closed: ${state.stats.total} | Net R: ${state.stats.pnlR}`
        );
      } else if (cmd === '/open') {
        if (!state.openTrade) {
          await sendTelegram('No open XAUUSD paper trade right now.');
        } else {
          const t = state.openTrade;
          await sendTelegram(
            `<b>Open Trade — Serial #${t.id}</b>\n` +
            `XAUUSD ${t.dir}\n` +
            `Strategy: ${t.strategy}\n` +
            `Entry: ${t.entry.toFixed(2)}\n` +
            `SL: ${t.sl.toFixed(2)}\n` +
            `TP 1:0.50: ${t.tp05.toFixed(2)}\n` +
            `TP 1:1: ${t.tp1.toFixed(2)}\n` +
            `Opened: ${istString(t.openedAt)} IST`
          );
        }
      } else if (cmd === '/stats') {
        const wr = state.stats.total ? ((state.stats.wins / state.stats.total) * 100).toFixed(1) : '0.0';
        await sendTelegram(
          `<b>Gold Engine Stats (XAUUSD)</b>\n` +
          `Overall: ${wr}% (${state.stats.wins}W / ${state.stats.losses}L / ${state.stats.total} total) | Net R: ${state.stats.pnlR}\n\n` +
          `<b>By Strategy:</b>\n` +
          `• SNIPER_7F: ${fmtStratStats(state.byStrategy.SNIPER)}\n` +
          `• CORE_DAILY: ${fmtStratStats(state.byStrategy.CORE)}`
        );
      } else if (cmd === '/pause') {
        state.paused = true;
        await sendTelegram('Engine 2 PAUSED.');
      } else if (cmd === '/resume') {
        state.paused = false;
        await sendTelegram('Engine 2 RESUMED.');
      } else if (cmd === '/on' && arg1 && STRATEGY_INFO[arg1.toUpperCase()]) {
        const k = arg1.toUpperCase();
        state.enabledStrategies[k] = true;
        await sendTelegram(`Strategy <b>${k}</b> ENABLED ✅`);
      } else if (cmd === '/off' && arg1 && STRATEGY_INFO[arg1.toUpperCase()]) {
        const k = arg1.toUpperCase();
        state.enabledStrategies[k] = false;
        await sendTelegram(`Strategy <b>${k}</b> DISABLED ❌`);
      }
    }
  } catch (e) {
    console.error('[TG POLL ERR]', e?.message || e);
  }
  return changed;
}

async function fetchYahoo(interval, range) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=${interval}&range=${range}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) });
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
  const cmdChanged = await pollTelegramCommands(state);

  const [bars5, bars1h] = await Promise.all([
    fetchYahoo('5m', '10d'),
    fetchYahoo('1h', '3mo'),
  ]);

  if (bars5.length < 30 || bars1h.length < 55) {
    console.log(`[SKIP] Insufficient live candles. bars5=${bars5.length}, bars1h=${bars1h.length}`);
    if (cmdChanged) saveState(state);
    return;
  }

  const last = bars5[bars5.length - 1];
  const prev = bars5[bars5.length - 2];
  state.lastPrice = last.c;
  state.lastBarTs = last.ts;

  // 1. Manage open paper trade
  if (state.openTrade) {
    const t = state.openTrade;
    let closed = null;
    if (t.dir === 'BUY') {
      if (last.l <= t.sl) closed = { result: 'SL HIT (LOSS)', r: -1, price: t.sl };
      else if (last.h >= t.tp1) closed = { result: 'TARGET 1:1 HIT (WIN)', r: 1, price: t.tp1 };
    } else {
      if (last.h >= t.sl) closed = { result: 'SL HIT (LOSS)', r: -1, price: t.sl };
      else if (last.l <= t.tp1) closed = { result: 'TARGET 1:1 HIT (WIN)', r: 1, price: t.tp1 };
    }
    if (closed) {
      const sk = t.strategyId || (String(t.strategy).includes('SNIPER') ? 'SNIPER' : 'CORE');
      state.stats.total++;
      if (closed.r > 0) state.stats.wins++; else state.stats.losses++;
      state.stats.pnlR = +(state.stats.pnlR + closed.r).toFixed(2);

      state.byStrategy[sk] ||= { total: 0, wins: 0, losses: 0, pnlR: 0 };
      state.byStrategy[sk].total++;
      if (closed.r > 0) state.byStrategy[sk].wins++; else state.byStrategy[sk].losses++;
      state.byStrategy[sk].pnlR = +(state.byStrategy[sk].pnlR + closed.r).toFixed(2);

      state.closedTrades.unshift({ ...t, exit: closed.price, result: closed.result, r: closed.r, closedAt: last.ts });
      if (state.closedTrades.length > 200) state.closedTrades.pop();

      const wr = ((state.stats.wins / state.stats.total) * 100).toFixed(1);
      await sendTelegram(
        `<b>[PAPER CLOSE] #${t.id || '-'} XAUUSD ${t.dir} — ${closed.result}</b>\n` +
        `Strategy: ${t.strategy}\n` +
        `Entry: ${t.entry.toFixed(2)} | Exit: ${closed.price.toFixed(2)}\n` +
        `Overall: ${wr}% (${state.stats.wins}W/${state.stats.losses}L/${state.stats.total}) | Net R: ${state.stats.pnlR}\n` +
        `Time: ${istString(last.ts)} IST`
      );
      state.openTrade = null;
    }
    saveState(state);
    return;
  }

  if (state.paused) {
    console.log('[PAUSED] Engine 2 is paused via Telegram.');
    saveState(state);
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
  if (state.enabledStrategies.SNIPER && h1Trend === 1 && macdHist > 0 && bullSweep && bullRej && rsiOk && bullCandle && inKillzone) {
    signal = { dir: 'BUY', strategyId: 'SNIPER', strategy: STRATEGY_INFO.SNIPER.name, slAtr: STRATEGY_INFO.SNIPER.slAtr };
  } else if (state.enabledStrategies.SNIPER && h1Trend === -1 && macdHist < 0 && bearSweep && bearRej && rsiOk && bearCandle && inKillzone) {
    signal = { dir: 'SELL', strategyId: 'SNIPER', strategy: STRATEGY_INFO.SNIPER.name, slAtr: STRATEGY_INFO.SNIPER.slAtr };
  } else if (state.enabledStrategies.CORE && h1Trend === 1 && macdHist > 0 && bullSweep) {
    signal = { dir: 'BUY', strategyId: 'CORE', strategy: STRATEGY_INFO.CORE.name, slAtr: STRATEGY_INFO.CORE.slAtr };
  } else if (state.enabledStrategies.CORE && h1Trend === -1 && macdHist < 0 && bearSweep) {
    signal = { dir: 'SELL', strategyId: 'CORE', strategy: STRATEGY_INFO.CORE.name, slAtr: STRATEGY_INFO.CORE.slAtr };
  }

  if (signal && last.ts > state.lastSignalTs) {
    state.serial = (state.serial || 0) + 1;
    const slDist = signal.slAtr * atr5;
    const entry = last.c;
    const slPct = ((slDist / entry) * 100).toFixed(2);
    const sl = signal.dir === 'BUY' ? entry - slDist : entry + slDist;
    const tp1 = signal.dir === 'BUY' ? entry + slDist : entry - slDist;
    const tp05 = signal.dir === 'BUY' ? entry + slDist * 0.5 : entry - slDist * 0.5;

    state.openTrade = {
      id: state.serial,
      strategyId: signal.strategyId,
      dir: signal.dir,
      strategy: signal.strategy,
      entry, sl, tp1, tp05,
      openedAt: last.ts,
    };
    state.lastSignalTs = last.ts;
    saveState(state);

    const icon = signal.dir === 'BUY' ? '🟢' : '🔴';
    await sendTelegram(
      `<b>[PAPER TRADE] ${icon} Serial #${state.serial} | ${signal.dir} — XAUUSD</b>\n` +
      `Strategy: ${signal.strategy}\n` +
      `Live Stats (${signal.strategyId}): ${fmtStratStats(state.byStrategy[signal.strategyId])}\n` +
      `Entry: ${entry.toFixed(2)}\n` +
      `SL (${signal.slAtr} ATR): ${sl.toFixed(2)} (${slDist.toFixed(2)} pts / ${slPct}%)\n` +
      `Target 1:0.50: ${tp05.toFixed(2)}\n` +
      `Target 1:1: ${tp1.toFixed(2)}\n` +
      `Time: ${istString(last.ts)} IST`
    );
  } else {
    console.log(`[OK] ${new Date(last.ts).toISOString()} Price=${last.c.toFixed(2)} | bars5=${bars5.length}, bars1h=${bars1h.length} | No signal.`);
    saveState(state);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
