// Legend Pro — 24x7 Automated Alert & Paper Trading Server (Node.js 22+, zero npm packages)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHmac, timingSafeEqual } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const RULES_PATH = join(HERE, 'rules.json');

const PORT = Number(process.env.PORT || 10000);
const REDIS_URL = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const TG_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const TG_CHAT_ID = (process.env.TELEGRAM_CHAT_ID || '').trim();
const ADMIN_PASS = process.env.ADMIN_PASS || '';
const SESSION_SECRET = process.env.SESSION_SECRET || ADMIN_PASS || 'legend-pro-dev-secret';
const PAPER_MODE = (process.env.PAPER_MODE || 'true').toLowerCase() !== 'false';
const ONLY_VERIFIED = (process.env.ONLY_VERIFIED || 'false').toLowerCase() === 'true';

const STATE_KEY = 'legend_pro:state:v1';
const LOCK_KEY = 'legend_pro:scan_lock';
const DEDUP_PREFIX = 'legend_pro:dedup:';
const COOKIE_NAME = 'lp_admin_session';

export const ALERT_ASSETS = {
  XAUUSD: { name: 'Gold', pair: 'PAXGUSDT', roundTripCostPct: 0.08, session: 'gold' },
  BTCUSD: { name: 'Bitcoin', pair: 'BTCUSDT', roundTripCostPct: 0.10, session: 'crypto' },
  ETHUSD: { name: 'Ethereum', pair: 'ETHUSDT', roundTripCostPct: 0.10, session: 'crypto' },
};

export const ALERT_TIMEFRAMES = ['5m', '15m', '30m', '1h', '4h', '1d'];

export const STRATEGY_META = {
  A: { name: 'EMA Trend Pullback', version: 'v1' },
  B: { name: 'ADX Breakout', version: 'v1' },
  C: { name: 'RSI Mean Reversion', version: 'v1' },
  D: { name: 'Donchian Channel', version: 'v1' },
  E: { name: 'VWAP Momentum', version: 'v1' },
  F: { name: 'Volatility Expansion', version: 'v1' },
};

export const FILTERS = [
  'none',
  'trend',
  'volume',
  'adx',
  'trend+volume',
  'trend+adx',
  'adx+volume',
  'trend+adx+volume',
  'trend_strict',
  'atr_regime',
  'session_gold',
  'session_crypto',
  'power_buy',
  'power_sell',
  'trend_strict+atr_regime',
  'adx+atr_regime',
  'trend_strict+adx+volume',
];

export const NEWS_BLACKOUT_EVENTS = [
  { date: '2026-12-30', label: 'US Macro / Pending Home Sales' },
  { date: '2027-01-06', label: 'FOMC Minutes' },
  { date: '2027-01-08', label: 'US Non-Farm Payrolls (NFP)' },
  { date: '2027-01-13', label: 'US CPI Inflation' },
  { date: '2027-01-27', label: 'FOMC Rate Decision' },
];

const TF_MS = {
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
  '1h': 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '1d': 24 * 60 * 60_000,
};

let rulesCache = { updatedAt: null, rulesCount: 0, combinationsTried: 0, rules: [] };
let lastZeroRulesAlertAt = 0;
let lastStaleAlert = {};
let botOffset = 0;
let scanRunning = false;
let lastScanAt = 0;
let lastScanSummary = 'Not run yet';
let lastHeartbeatDay = '';
let lastDailySummaryDay = '';

function istDateStr(ts = Date.now()) {
  return new Date(ts + 330 * 60_000).toISOString().slice(0, 10);
}

function istClockStr(ts = Date.now()) {
  return new Date(ts + 330 * 60_000).toISOString().replace('T', ' ').slice(0, 19) + ' IST';
}

function isGoldSession(ts) {
  const h = new Date(ts).getUTCHours();
  return h >= 7 && h <= 21;
}

function isCryptoSession(ts) {
  const h = new Date(ts).getUTCHours();
  return (h >= 0 && h <= 4) || (h >= 12 && h <= 22);
}

// Upstash Redis REST helpers
async function redisCmd(command) {
  if (!REDIS_URL || !REDIS_TOKEN) return null;
  const res = await fetch(REDIS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${REDIS_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`Redis HTTP ${res.status}`);
  const data = await res.json();
  return data?.result ?? null;
}

async function loadState() {
  const fallback = {
    paused: false,
    serial: 0,
    openTrades: [],
    closedTrades: [],
    outbox: [],
    dailySlCount: {},
    lastSignalAt: {},
    lastError: null,
  };
  try {
    const raw = await redisCmd(['GET', STATE_KEY]);
    if (!raw) return fallback;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return {
      ...fallback,
      ...parsed,
      openTrades: Array.isArray(parsed.openTrades) ? parsed.openTrades : [],
      closedTrades: Array.isArray(parsed.closedTrades) ? parsed.closedTrades : [],
      outbox: Array.isArray(parsed.outbox) ? parsed.outbox : [],
      dailySlCount: parsed.dailySlCount && typeof parsed.dailySlCount === 'object' ? parsed.dailySlCount : {},
      lastSignalAt: parsed.lastSignalAt && typeof parsed.lastSignalAt === 'object' ? parsed.lastSignalAt : {},
    };
  } catch (e) {
    fallback.lastError = e?.message || 'Redis load error';
    return fallback;
  }
}

async function saveState(state) {
  try {
    const trimmed = {
      ...state,
      closedTrades: state.closedTrades.slice(-1000),
      outbox: state.outbox.slice(-200),
    };
    await redisCmd(['SET', STATE_KEY, JSON.stringify(trimmed)]);
  } catch (e) {
    console.error('Redis save failed:', e?.message || e);
  }
}

async function acquireLock() {
  if (!REDIS_URL || !REDIS_TOKEN) return true;
  const res = await redisCmd(['SET', LOCK_KEY, String(Date.now()), 'NX', 'EX', 120]);
  return res === 'OK';
}

async function releaseLock() {
  if (!REDIS_URL || !REDIS_TOKEN) return;
  try { await redisCmd(['DEL', LOCK_KEY]); } catch {}
}

async function claimDedup(key, ttlSec = 7 * 86400) {
  if (!REDIS_URL || !REDIS_TOKEN) return true;
  const res = await redisCmd(['SET', `${DEDUP_PREFIX}${key}`, '1', 'NX', 'EX', ttlSec]);
  return res === 'OK';
}

// Rules loader
export async function loadRules() {
  try {
    const raw = await readFile(RULES_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    rulesCache = {
      updatedAt: parsed.updatedAt || null,
      rulesCount: Array.isArray(parsed.rules) ? parsed.rules.length : 0,
      combinationsTried: Number(parsed.combinationsTried || 0),
      rules: Array.isArray(parsed.rules) ? parsed.rules : [],
    };
  } catch {
    rulesCache = { updatedAt: null, rulesCount: 0, combinationsTried: 0, rules: [] };
  }
  return rulesCache;
}

export function findRule(sym, tf, strategyId) {
  return rulesCache.rules.find(
    r => r.sym === sym && r.tf === tf && r.strategyId === strategyId
  ) || null;
}

// Telegram delivery with outbox retry
async function sendTelegramRaw(text) {
  if (!TG_TOKEN || !TG_CHAT_ID) return false;
  const res = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: TG_CHAT_ID,
      text,
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(12_000),
  });
  return res.ok;
}

async function queueTelegram(state, text) {
  const sent = await sendTelegramRaw(text);
  if (!sent && TG_TOKEN && TG_CHAT_ID) {
    state.outbox.push({ text, ts: Date.now(), attempts: 1 });
  }
}

async function flushOutbox(state) {
  if (!state.outbox.length || !TG_TOKEN || !TG_CHAT_ID) return;
  const remaining = [];
  for (const item of state.outbox) {
    if (item.attempts >= 8) continue;
    const ok = await sendTelegramRaw(item.text);
    if (!ok) remaining.push({ ...item, attempts: item.attempts + 1 });
  }
  state.outbox = remaining;
}

// Indicators
function calcEMA(values, period) {
  const out = new Array(values.length).fill(NaN);
  const k = 2 / (period + 1);
  let prev = NaN;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    prev = Number.isFinite(prev) ? (v - prev) * k + prev : v;
    out[i] = prev;
  }
  return out;
}

function calcRSI(closes, period = 14) {
  const out = new Array(closes.length).fill(NaN);
  let gain = 0, loss = 0;
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = Math.max(0, diff);
    const l = Math.max(0, -diff);
    if (i <= period) {
      gain += g;
      loss += l;
      if (i === period) {
        const rs = loss === 0 ? 100 : gain / loss;
        out[i] = 100 - 100 / (1 + rs);
      }
    } else {
      gain = (gain * (period - 1) + g) / period;
      loss = (loss * (period - 1) + l) / period;
      const rs = loss === 0 ? 100 : gain / loss;
      out[i] = 100 - 100 / (1 + rs);
    }
  }
  return out;
}

function calcATR(bars, period = 14) {
  const out = new Array(bars.length).fill(NaN);
  const trs = new Array(bars.length).fill(0);
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const prevC = i > 0 ? bars[i - 1].c : b.c;
    trs[i] = Math.max(b.h - b.l, Math.abs(b.h - prevC), Math.abs(b.l - prevC));
  }
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    if (i < period) {
      sum += trs[i];
      if (i === period - 1) out[i] = sum / period;
    } else {
      out[i] = (out[i - 1] * (period - 1) + trs[i]) / period;
    }
  }
  return out;
}

function calcADX(bars, period = 14) {
  const out = new Array(bars.length).fill(NaN);
  if (bars.length <= period * 2) return out;
  const plusDM = [], minusDM = [], tr = [];
  for (let i = 1; i < bars.length; i++) {
    const up = bars[i].h - bars[i - 1].h;
    const down = bars[i - 1].l - bars[i].l;
    plusDM.push(up > down && up > 0 ? up : 0);
    minusDM.push(down > up && down > 0 ? down : 0);
    tr.push(Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - bars[i - 1].c), Math.abs(bars[i].l - bars[i - 1].c)));
  }
  let smTR = 0, smP = 0, smM = 0;
  for (let i = 0; i < period; i++) { smTR += tr[i]; smP += plusDM[i]; smM += minusDM[i]; }
  const dx = [];
  for (let i = period; i < tr.length; i++) {
    smTR = smTR - smTR / period + tr[i];
    smP = smP - smP / period + plusDM[i];
    smM = smM - smM / period + minusDM[i];
    const pdi = smTR ? (smP / smTR) * 100 : 0;
    const mdi = smTR ? (smM / smTR) * 100 : 0;
    const sum = pdi + mdi;
    dx.push(sum ? (Math.abs(pdi - mdi) / sum) * 100 : 0);
  }
  let adx = dx.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period * 2] = adx;
  for (let i = period; i < dx.length; i++) {
    adx = (adx * (period - 1) + dx[i]) / period;
    out[period + 1 + i] = adx;
  }
  return out;
}

function buildSeries(bars) {
  const closes = bars.map(b => b.c);
  const vols = bars.map(b => b.v || 0);
  const ema20 = calcEMA(closes, 20);
  const ema50 = calcEMA(closes, 50);
  const ema200 = calcEMA(closes, 200);
  const rsi14 = calcRSI(closes, 14);
  const atr14 = calcATR(bars, 14);
  const adx14 = calcADX(bars, 14);
  const volAvg = calcEMA(vols, 20);
  const atrAvg = calcEMA(atr14.map(x => (Number.isFinite(x) ? x : 0)), 50);
  return { closes, vols, ema20, ema50, ema200, rsi14, atr14, adx14, volAvg, atrAvg };
}

export function checkFilter(bars, s, i, filter, side, sym = 'BTCUSD') {
  if (!filter || filter === 'none') return true;
  const parts = filter.split('+');
  const c = bars[i].c;
  const e20 = s.ema20[i], e50 = s.ema50[i], e200 = s.ema200[i];
  const adx = s.adx14[i], atr = s.atr14[i], atrAvg = s.atrAvg[i];
  const vol = s.vols[i], volAvg = s.volAvg[i];
  const ts = bars[i].closeTs || bars[i].openTs || 0;

  for (const p of parts) {
    if (p === 'trend') {
      if (!Number.isFinite(e50)) return false;
      if (side === 'BUY' && c < e50) return false;
      if (side === 'SELL' && c > e50) return false;
    } else if (p === 'trend_strict') {
      if (!Number.isFinite(e20) || !Number.isFinite(e50) || !Number.isFinite(e200)) return false;
      if (side === 'BUY' && !(c > e20 && e20 > e50 && e50 > e200)) return false;
      if (side === 'SELL' && !(c < e20 && e20 < e50 && e50 < e200)) return false;
    } else if (p === 'volume') {
      if (!Number.isFinite(volAvg) || volAvg <= 0 || vol < volAvg * 1.1) return false;
    } else if (p === 'adx') {
      if (!Number.isFinite(adx) || adx < 22) return false;
    } else if (p === 'atr_regime') {
      if (!Number.isFinite(atr) || !Number.isFinite(atrAvg) || atrAvg <= 0) return false;
      const ratio = atr / atrAvg;
      if (ratio < 0.7 || ratio > 2.2) return false;
    } else if (p === 'session_gold') {
      if (sym === 'XAUUSD' && !isGoldSession(ts)) return false;
    } else if (p === 'session_crypto') {
      if (sym !== 'XAUUSD' && !isCryptoSession(ts)) return false;
    } else if (p === 'power_buy') {
      if (side !== 'BUY') return false;
      if (!Number.isFinite(e20) || !Number.isFinite(e50) || !Number.isFinite(adx)) return false;
      if (!(c > e20 && e20 >= e50 && adx >= 20)) return false;
    } else if (p === 'power_sell') {
      if (side !== 'SELL') return false;
      if (!Number.isFinite(e20) || !Number.isFinite(e50) || !Number.isFinite(adx)) return false;
      if (!(c < e20 && e20 <= e50 && adx >= 20)) return false;
    }
  }
  return true;
}

export function evaluateSignal(bars, strategyId, i, series = null) {
  if (i < 60 || i >= bars.length) return null;
  const s = series || buildSeries(bars);
  const c = bars[i].c, prevC = bars[i - 1].c;
  const e20 = s.ema20[i], e50 = s.ema50[i], pE20 = s.ema20[i - 1], pE50 = s.ema50[i - 1];
  const rsi = s.rsi14[i], pRsi = s.rsi14[i - 1];
  const adx = s.adx14[i];
  const atr = s.atr14[i];
  if (!Number.isFinite(atr) || atr <= 0) return null;

  let side = null;
  let reason = '';

  if (strategyId === 'A') {
    if (Number.isFinite(e20) && Number.isFinite(e50) && pE20 <= pE50 && e20 > e50 && c > e20) {
      side = 'BUY'; reason = 'EMA20 crossed above EMA50';
    } else if (Number.isFinite(e20) && Number.isFinite(e50) && pE20 >= pE50 && e20 < e50 && c < e20) {
      side = 'SELL'; reason = 'EMA20 crossed below EMA50';
    }
  } else if (strategyId === 'B') {
    const highs = bars.slice(i - 20, i).map(b => b.h);
    const lows = bars.slice(i - 20, i).map(b => b.l);
    const hi = Math.max(...highs), lo = Math.min(...lows);
    if (c > hi && Number.isFinite(adx) && adx >= 20) { side = 'BUY'; reason = '20-bar breakout + ADX'; }
    else if (c < lo && Number.isFinite(adx) && adx >= 20) { side = 'SELL'; reason = '20-bar breakdown + ADX'; }
  } else if (strategyId === 'C') {
    if (Number.isFinite(rsi) && pRsi < 30 && rsi >= 30 && c > prevC) { side = 'BUY'; reason = 'RSI14 reclaimed 30'; }
    else if (Number.isFinite(rsi) && pRsi > 70 && rsi <= 70 && c < prevC) { side = 'SELL'; reason = 'RSI14 rejected 70'; }
  } else if (strategyId === 'D') {
    const highs = bars.slice(i - 55, i).map(b => b.h);
    const lows = bars.slice(i - 55, i).map(b => b.l);
    if (c > Math.max(...highs)) { side = 'BUY'; reason = 'Donchian 55 high break'; }
    else if (c < Math.min(...lows)) { side = 'SELL'; reason = 'Donchian 55 low break'; }
  } else if (strategyId === 'E') {
    if (Number.isFinite(e20) && c > e20 && prevC <= pE20 && rsi > 50) { side = 'BUY'; reason = 'Momentum reclaim EMA20'; }
    else if (Number.isFinite(e20) && c < e20 && prevC >= pE20 && rsi < 50) { side = 'SELL'; reason = 'Momentum reject EMA20'; }
  } else if (strategyId === 'F') {
    const range = bars[i].h - bars[i].l;
    if (range > atr * 1.8 && c > bars[i].o) { side = 'BUY'; reason = 'Expansion candle bullish'; }
    else if (range > atr * 1.8 && c < bars[i].o) { side = 'SELL'; reason = 'Expansion candle bearish'; }
  }

  if (!side) return null;
  const slDist = Math.max(atr * 1.5, c * 0.0015);
  return { side, reason, atr, slDist };
}

export function computeLevels(side, entry, slDist) {
  const sl = side === 'BUY' ? entry - slDist : entry + slDist;
  const t1 = side === 'BUY' ? entry + slDist * 0.5 : entry - slDist * 0.5;
  const t2 = side === 'BUY' ? entry + slDist * 1.0 : entry - slDist * 1.0;
  return { initialSl: sl, sl, t1, t2 };
}

export function computeMetrics(trades, costPct = 0.10) {
  const total = trades.length;
  if (!total) {
    return { total: 0, winsT1: 0, winsT2: 0, ctcCount: 0, losses: 0, expired: 0, pctT1: 0, pctT2: 0, avgNetR: 0, profitFactor: 0, maxLosingStreak: 0 };
  }
  let winsT1 = 0, winsT2 = 0, ctcCount = 0, losses = 0, expired = 0;
  let sumR = 0, grossWinR = 0, grossLossR = 0, streak = 0, maxStreak = 0;

  for (const t of trades) {
    const hitT1 = Boolean(t.hitT1 || t.outcome === 'T2');
    if (hitT1) winsT1++;
    let r = 0;
    if (t.outcome === 'T2') {
      winsT2++;
      r = 1.0;
      streak = 0;
    } else if (t.outcome === 'CTC') {
      ctcCount++;
      r = 0.0;
      streak = 0;
    } else if (t.outcome === 'SL') {
      losses++;
      r = -1.0;
      streak++;
    } else {
      expired++;
      r = Number.isFinite(t.r) ? t.r : 0;
      if (r < 0) streak++; else streak = 0;
    }
    const netR = Number.isFinite(t.netR) ? t.netR : (r - (costPct / 100) * 10);
    sumR += netR;
    if (netR > 0) grossWinR += netR;
    else if (netR < 0) grossLossR += Math.abs(netR);
    if (streak > maxStreak) maxStreak = streak;
  }

  return {
    total,
    winsT1,
    winsT2,
    ctcCount,
    losses,
    expired,
    pctT1: +((winsT1 / total) * 100).toFixed(1),
    pctT2: +((winsT2 / total) * 100).toFixed(1),
    avgNetR: +(sumR / total).toFixed(3),
    profitFactor: grossLossR > 0 ? +(grossWinR / grossLossR).toFixed(2) : (grossWinR > 0 ? 99 : 0),
    maxLosingStreak: maxStreak,
  };
}

// Shared signal-candle simulator (with explicit ctcAfterT1, no env override)
export function simulateTrades(bars, strategyId, opts = {}) {
  const {
    costPct = 0.10,
    cooldownBars = 1,
    maxHoldBars = 100,
    filter = 'none',
    ctcAfterT1 = false,
    sym = 'BTCUSD',
  } = opts;

  const series = buildSeries(bars);
  const trades = [];
  let lastTradeIdx = -9999;

  for (let i = 60; i < bars.length - 2; i++) {
    if (i - lastTradeIdx < cooldownBars) continue;
    const sig = evaluateSignal(bars, strategyId, i, series);
    if (!sig) continue;
    if (!checkFilter(bars, series, i, filter, sig.side, sym)) continue;

    const entryIdx = i + 1;
    const entry = bars[entryIdx].o;
    const lv = computeLevels(sig.side, entry, sig.slDist);
    let sl = lv.initialSl;
    let hitT1 = false;
    let outcome = 'EXPIRED';
    let exitPrice = bars[Math.min(bars.length - 1, entryIdx + maxHoldBars)].c;
    let exitIdx = Math.min(bars.length - 1, entryIdx + maxHoldBars);

    for (let j = entryIdx; j <= Math.min(bars.length - 1, entryIdx + maxHoldBars); j++) {
      const b = bars[j];
      if (sig.side === 'BUY') {
        if (b.l <= sl) {
          outcome = hitT1 && ctcAfterT1 ? 'CTC' : 'SL';
          exitPrice = sl;
          exitIdx = j;
          break;
        }
        if (b.h >= lv.t2) {
          hitT1 = true;
          outcome = 'T2';
          exitPrice = lv.t2;
          exitIdx = j;
          break;
        }
        if (b.h >= lv.t1) {
          hitT1 = true;
          if (ctcAfterT1) sl = entry;
        }
      } else {
        if (b.h >= sl) {
          outcome = hitT1 && ctcAfterT1 ? 'CTC' : 'SL';
          exitPrice = sl;
          exitIdx = j;
          break;
        }
        if (b.l <= lv.t2) {
          hitT1 = true;
          outcome = 'T2';
          exitPrice = lv.t2;
          exitIdx = j;
          break;
        }
        if (b.l <= lv.t1) {
          hitT1 = true;
          if (ctcAfterT1) sl = entry;
        }
      }
    }

    lastTradeIdx = i;
    const rawR = outcome === 'T2' ? 1.0 : outcome === 'CTC' ? 0.0 : outcome === 'SL' ? -1.0 : ((sig.side === 'BUY' ? exitPrice - entry : entry - exitPrice) / sig.slDist);
    const netR = rawR - (costPct / 100) * 10;
    trades.push({
      k: i,
      entryIdx,
      exitIdx,
      side: sig.side,
      entry,
      initialSl: lv.initialSl,
      sl,
      t1: lv.t1,
      t2: lv.t2,
      hitT1,
      ctcAfterT1,
      outcome,
      exitPrice,
      r: rawR,
      netR,
    });
  }

  const m = computeMetrics(trades, costPct);
  return { trades, ...m };
}

// 1m-aware simulator for a single trade window (used by research & live verification)
export function simulateTrades1m(bars, strategyId, opts = {}) {
  const {
    costPct = 0.10,
    cooldownBars = 1,
    maxHoldBars = 100,
    filter = 'none',
    ctcAfterT1 = false,
    sym = 'BTCUSD',
    fetch1mWindow = null,
  } = opts;

  const series = buildSeries(bars);
  const trades = [];
  let lastTradeIdx = -9999;
  let missing1mCount = 0;

  for (let i = 60; i < bars.length - 2; i++) {
    if (i - lastTradeIdx < cooldownBars) continue;
    const sig = evaluateSignal(bars, strategyId, i, series);
    if (!sig) continue;
    if (!checkFilter(bars, series, i, filter, sig.side, sym)) continue;

    const entryIdx = i + 1;
    const entry = bars[entryIdx].o;
    const lv = computeLevels(sig.side, entry, sig.slDist);
    let sl = lv.initialSl;
    let hitT1 = false;
    let outcome = 'EXPIRED';
    let exitPrice = bars[Math.min(bars.length - 1, entryIdx + maxHoldBars)].c;
    let exitIdx = Math.min(bars.length - 1, entryIdx + maxHoldBars);

    for (let j = entryIdx; j <= Math.min(bars.length - 1, entryIdx + maxHoldBars); j++) {
      const b = bars[j];
      const touchesSl = sig.side === 'BUY' ? b.l <= sl : b.h >= sl;
      const touchesT1 = sig.side === 'BUY' ? b.h >= lv.t1 : b.l <= lv.t1;
      const touchesT2 = sig.side === 'BUY' ? b.h >= lv.t2 : b.l <= lv.t2;
      const ambiguous = (touchesSl && (touchesT1 || touchesT2)) || (ctcAfterT1 && hitT1 && touchesSl && touchesT2);

      let subBars = null;
      if (ambiguous && typeof fetch1mWindow === 'function') {
        subBars = await fetch1mWindow(b.openTs, b.closeTs);
      }

      if (ambiguous && (!subBars || !subBars.length)) {
        missing1mCount++;
        outcome = hitT1 && ctcAfterT1 ? 'CTC' : 'SL';
        exitPrice = sl;
        exitIdx = j;
        break;
      }

      const seq = subBars && subBars.length ? subBars : [b];
      let done = false;
      for (const mBar of seq) {
        if (sig.side === 'BUY') {
          if (mBar.l <= sl) {
            outcome = hitT1 && ctcAfterT1 ? 'CTC' : 'SL';
            exitPrice = sl;
            exitIdx = j;
            done = true;
            break;
          }
          if (mBar.h >= lv.t2) {
            hitT1 = true;
            outcome = 'T2';
            exitPrice = lv.t2;
            exitIdx = j;
            done = true;
            break;
          }
          if (mBar.h >= lv.t1) {
            hitT1 = true;
            if (ctcAfterT1) sl = entry;
          }
        } else {
          if (mBar.h >= sl) {
            outcome = hitT1 && ctcAfterT1 ? 'CTC' : 'SL';
            exitPrice = sl;
            exitIdx = j;
            done = true;
            break;
          }
          if (mBar.l <= lv.t2) {
            hitT1 = true;
            outcome = 'T2';
            exitPrice = lv.t2;
            exitIdx = j;
            done = true;
            break;
          }
          if (mBar.l <= lv.t1) {
            hitT1 = true;
            if (ctcAfterT1) sl = entry;
          }
        }
      }
      if (done) break;
    }

    lastTradeIdx = i;
    const rawR = outcome === 'T2' ? 1.0 : outcome === 'CTC' ? 0.0 : outcome === 'SL' ? -1.0 : ((sig.side === 'BUY' ? exitPrice - entry : entry - exitPrice) / sig.slDist);
    const netR = rawR - (costPct / 100) * 10;
    trades.push({ k: i, entryIdx, exitIdx, side: sig.side, entry, initialSl: lv.initialSl, sl, t1: lv.t1, t2: lv.t2, hitT1, ctcAfterT1, outcome, exitPrice, r: rawR, netR });
  }

  const m = computeMetrics(trades, costPct);
  return { trades, missing1mCount, ...m };
}

// Live Binance fetchers
async function fetchKlines(pair, interval, limit = 300) {
  const hosts = ['https://api.binance.com', 'https://data-api.binance.vision'];
  for (const h of hosts) {
    try {
      const res = await fetch(`${h}/api/v3/klines?symbol=${pair}&interval=${interval}&limit=${limit}`, { signal: AbortSignal.timeout(12_000) });
      if (!res.ok) continue;
      const rows = await res.json();
      if (!Array.isArray(rows)) continue;
      return rows.map(r => ({
        openTs: Number(r[0]),
        o: Number(r[1]),
        h: Number(r[2]),
        l: Number(r[3]),
        c: Number(r[4]),
        v: Number(r[5]),
        closeTs: Number(r[6]),
      }));
    } catch {}
  }
  return [];
}

async function fetchFirst1mOpenAfter(pair, afterTs) {
  const hosts = ['https://api.binance.com', 'https://data-api.binance.vision'];
  for (const h of hosts) {
    try {
      const res = await fetch(`${h}/api/v3/klines?symbol=${pair}&interval=1m&startTime=${afterTs}&limit=2`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) continue;
      const rows = await res.json();
      if (Array.isArray(rows) && rows.length) {
        return { open: Number(rows[0][1]), openTs: Number(rows[0][0]) };
      }
    } catch {}
  }
  return null;
}

// Live open trade tracking (follows trade.ctcAfterT1 strictly)
async function trackOpenTrades1m(state) {
  if (!state.openTrades.length) return;
  const stillOpen = [];
  const byAsset = {};
  for (const t of state.openTrades) (byAsset[t.sym] ||= []).push(t);

  for (const [sym, list] of Object.entries(byAsset)) {
    const meta = ALERT_ASSETS[sym];
    if (!meta) continue;
    const m1 = await fetchKlines(meta.pair, '1m', 30);
    if (!m1.length) {
      stillOpen.push(...list);
      continue;
    }

    for (const t of list) {
      const ctcEnabled = Boolean(t.ctcAfterT1);
      let closed = null;

      for (const b of m1) {
        if (b.closeTs <= t.openedAt) continue;
        if (t.side === 'BUY') {
          if (b.l <= t.sl) {
            closed = { ...t, outcome: t.t1Hit && ctcEnabled ? 'CTC' : 'SL', exitPrice: t.sl, closedAt: b.closeTs };
            break;
          }
          if (b.h >= t.t2) {
            t.t1Hit = true;
            closed = { ...t, outcome: 'T2', exitPrice: t.t2, closedAt: b.closeTs };
            break;
          }
          if (b.h >= t.t1 && !t.t1Hit) {
            t.t1Hit = true;
            if (ctcEnabled) {
              t.sl = t.entry;
              await queueTelegram(state, `🔁 #${t.serial} ${sym} ${t.tf} BUY — T1 hit, SL moved to CTC (${t.entry})`);
            }
          }
        } else {
          if (b.h >= t.sl) {
            closed = { ...t, outcome: t.t1Hit && ctcEnabled ? 'CTC' : 'SL', exitPrice: t.sl, closedAt: b.closeTs };
            break;
          }
          if (b.l <= t.t2) {
            t.t1Hit = true;
            closed = { ...t, outcome: 'T2', exitPrice: t.t2, closedAt: b.closeTs };
            break;
          }
          if (b.l <= t.t1 && !t.t1Hit) {
            t.t1Hit = true;
            if (ctcEnabled) {
              t.sl = t.entry;
              await queueTelegram(state, `🔁 #${t.serial} ${sym} ${t.tf} SELL — T1 hit, SL moved to CTC (${t.entry})`);
            }
          }
        }
      }

      if (closed) {
        if (closed.outcome === 'SL') {
          const dKey = `${sym}:${istDateStr(closed.closedAt)}`;
          state.dailySlCount[dKey] = (state.dailySlCount[dKey] || 0) + 1;
        }
        state.closedTrades.push(closed);
        await queueTelegram(
          state,
          `📌 Closed #${closed.serial} ${sym} ${closed.tf} ${closed.side} | ${closed.outcome} @ ${closed.exitPrice} | InitSL: ${closed.initialSl}`
        );
      } else {
        stillOpen.push(t);
      }
    }
  }
  state.openTrades = stillOpen;
}

function isNewsBlackout(ts) {
  const d = istDateStr(ts);
  return NEWS_BLACKOUT_EVENTS.find(e => e.date === d) || null;
}

async function runScanCycle() {
  if (scanRunning) return;
  scanRunning = true;
  const locked = await acquireLock();
  if (!locked) { scanRunning = false; return; }

  try {
    await loadRules();
    const state = await loadState();
    await flushOutbox(state);

    if (rulesCache.rulesCount === 0 && Date.now() - lastZeroRulesAlertAt > 6 * 3600_000) {
      lastZeroRulesAlertAt = Date.now();
      await queueTelegram(state, '⚠️ WARNING: server/rules.json has 0 rules. No signals will fire until research saves qualifying rules.');
    }

    await trackOpenTrades1m(state);

    const now = Date.now();
    const todayIst = istDateStr(now);
    const istHour = Number(new Date(now + 330 * 60_000).toISOString().slice(11, 13));

    if (istHour === 9 && lastHeartbeatDay !== todayIst) {
      lastHeartbeatDay = todayIst;
      await queueTelegram(state, `💓 Legend Pro Heartbeat (${istClockStr(now)}) | Mode: ${PAPER_MODE ? 'PAPER' : 'LIVE'} | Rules: ${rulesCache.rulesCount} | Open: ${state.openTrades.length}`);
    }

    if (istHour === 9 && lastDailySummaryDay !== todayIst) {
      lastDailySummaryDay = todayIst;
      const ctcTotal = state.closedTrades.filter(t => t.outcome === 'CTC').length;
      await queueTelegram(state, `📊 Daily Summary | Closed: ${state.closedTrades.length} | CTC: ${ctcTotal} | Open: ${state.openTrades.length}`);
    }

    if (!state.paused && rulesCache.rulesCount > 0) {
      const blackout = isNewsBlackout(now);
      if (!blackout) {
        for (const rule of rulesCache.rules) {
          if (ONLY_VERIFIED && !rule.verified) continue;
          const meta = ALERT_ASSETS[rule.sym];
          if (!meta) continue;
          const bars = await fetchKlines(meta.pair, rule.tf, 260);
          if (bars.length < 70) continue;

          const lastClosedIdx = bars.length - 2;
          const barAge = now - bars[lastClosedIdx].closeTs;
          const tfMs = TF_MS[rule.tf] || 3600_000;
          if (barAge > tfMs * 2.5) {
            if (!lastStaleAlert[rule.sym] || now - lastStaleAlert[rule.sym] > 3600_000) {
              lastStaleAlert[rule.sym] = now;
              await queueTelegram(state, `⚠️ Stale klines feed for ${rule.sym} ${rule.tf}`);
            }
            continue;
          }

          const sig = evaluateSignal(bars, rule.strategyId, lastClosedIdx);
          if (!sig) continue;
          if (!checkFilter(bars, buildSeries(bars), lastClosedIdx, rule.filter, sig.side, rule.sym)) continue;

          const cdKey = `${rule.sym}:${rule.tf}:${rule.strategyId}`;
          if (now - (state.lastSignalAt[cdKey] || 0) < 30 * 60_000) continue;

          const slKey = `${rule.sym}:${todayIst}`;
          if ((state.dailySlCount[slKey] || 0) >= 3) continue;

          if ((rule.sym === 'BTCUSD' || rule.sym === 'ETHUSD') && state.openTrades.some(t => (t.sym === 'BTCUSD' || t.sym === 'ETHUSD') && t.side !== sig.side)) {
            continue;
          }

          const dedupKey = `${rule.sym}:${rule.tf}:${rule.strategyId}:${bars[lastClosedIdx].closeTs}:${sig.side}`;
          if (!(await claimDedup(dedupKey))) continue;

          const first1m = await fetchFirst1mOpenAfter(meta.pair, bars[lastClosedIdx].closeTs);
          const entry = first1m && Number.isFinite(first1m.open) && first1m.open > 0 ? first1m.open : bars[lastClosedIdx].c;
          const entrySource = first1m ? '1m_open' : 'close_fallback';
          const lv = computeLevels(sig.side, entry, sig.slDist);
          const ctcAfterT1 = Boolean(rule.ctcAfterT1 ?? false);

          state.serial += 1;
          state.lastSignalAt[cdKey] = now;

          const trade = {
            serial: state.serial,
            sym: rule.sym,
            tf: rule.tf,
            strategyId: rule.strategyId,
            filter: rule.filter,
            side: sig.side,
            entry,
            entrySource,
            initialSl: lv.initialSl,
            sl: lv.sl,
            t1: lv.t1,
            t2: lv.t2,
            t1Hit: false,
            ctcAfterT1,
            verified: Boolean(rule.verified),
            openedAt: now,
            reason: sig.reason,
          };
          state.openTrades.push(trade);
          await queueTelegram(
            state,
            `${PAPER_MODE ? '[PAPER TRADE]' : '[LIVE]'} #${trade.serial} ${trade.sym} ${trade.tf} ${trade.side}\nEntry: ${trade.entry} (${entrySource}) | InitSL: ${trade.initialSl} | T1: ${trade.t1} | T2: ${trade.t2}\nCTC on T1: ${ctcAfterT1 ? 'ON' : 'OFF'} | Filter: ${trade.filter}`
          );
        }
      }
    }

    lastScanAt = now;
    lastScanSummary = `OK (${rulesCache.rulesCount} rules, ${state.openTrades.length} open)`;
    await saveState(state);
  } catch (e) {
    lastScanSummary = `ERR: ${e?.message || 'scan failed'}`;
    console.error('Scan cycle error:', e);
  } finally {
    await releaseLock();
    scanRunning = false;
  }
}

// Telegram command polling
function formatBacktestReply(sym, tf, strategyId) {
  const rule = findRule(sym, tf, strategyId);
  if (!rule) {
    return `No saved rule for ${sym} ${tf} ${strategyId} in server/rules.json.`;
  }
  const testTrades = rule.test?.total ?? rule.oosTotal ?? 0;
  const label = rule.lowSample ? ' [LOW SAMPLE]' : '';
  return [
    `Backtest ${sym} ${tf} ${strategyId}${label}`,
    `Range: ${rule.startDate} to ${rule.endDate} | Filter: ${rule.filter} | CTC on T1: ${rule.ctcAfterT1 ? 'ON' : 'OFF'}`,
    `Trades: ${rule.total} | T1(1:0.50): ${rule.pctT1}% | T2(1:1): ${rule.pctT2}% | CTC: ${rule.ctcCount ?? 0}`,
    `Test trades: ${testTrades} | Avg Net R: ${rule.avgNetR ?? 'n/a'} | PF: ${rule.profitFactor ?? 'n/a'} | Max Streak: ${rule.maxLosingStreak ?? 'n/a'}`,
    `Verified: ${rule.verified ? 'YES' : 'NO'}`,
  ].join('\n');
}

async function pollTelegramCommands() {
  if (!TG_TOKEN) return;
  try {
    const res = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/getUpdates?offset=${botOffset}&timeout=10`, { signal: AbortSignal.timeout(18_000) });
    if (!res.ok) return;
    const data = await res.json();
    if (!data?.ok || !Array.isArray(data.result)) return;

    const state = await loadState();
    for (const upd of data.result) {
      botOffset = Math.max(botOffset, Number(upd.update_id) + 1);
      const msg = upd.message;
      if (!msg || String(msg.chat?.id) !== TG_CHAT_ID) continue;
      const text = (msg.text || '').trim();
      if (!text.startsWith('/')) continue;

      const parts = text.split(/\s+/);
      const cmd = parts[0].toLowerCase();

      if (cmd === '/status') {
        const passCount = rulesCache.rules.filter(r => r.verified).length;
        const warn = rulesCache.rulesCount === 0 ? '\n⚠️ WARNING: rules.json has 0 rules (no signals)' : '';
        await sendTelegramRaw([
          'Legend Pro Status',
          `Mode: ${PAPER_MODE ? 'PAPER' : 'LIVE'}`,
          `Paused: ${state.paused}`,
          `Redis: ${REDIS_URL ? 'Connected' : 'Missing'}`,
          `Rules: ${rulesCache.rulesCount} active (tried: ${rulesCache.combinationsTried})`,
          `80% Gate Pass: ${passCount}`,
          `Only Verified: ${ONLY_VERIFIED}`,
          `Pending Messages: ${state.outbox.length}`,
          `Open Trades: ${state.openTrades.length}`,
          `Serial #: ${state.serial}${warn}`,
        ].join('\n'));
      } else if (cmd === '/pause') {
        state.paused = true;
        await saveState(state);
        await sendTelegramRaw('⏸ Legend Pro paused.');
      } else if (cmd === '/resume') {
        state.paused = false;
        await saveState(state);
        await sendTelegramRaw('▶️ Legend Pro resumed.');
      } else if (cmd === '/open') {
        if (!state.openTrades.length) {
          await sendTelegramRaw('No open trades.');
        } else {
          await sendTelegramRaw(state.openTrades.map(t => `#${t.serial} ${t.sym} ${t.tf} ${t.side} @ ${t.entry} | InitSL:${t.initialSl} SL:${t.sl} CTC:${t.ctcAfterT1 ? 'ON' : 'OFF'}`).join('\n'));
        }
      } else if (cmd === '/trade') {
        const id = Number(parts[1]);
        const t = [...state.openTrades, ...state.closedTrades].find(x => x.serial === id);
        if (!t) {
          await sendTelegramRaw(`Trade #${id} not found.`);
        } else {
          await sendTelegramRaw(`Trade #${t.serial} ${t.sym} ${t.tf} ${t.side}\nEntry: ${t.entry} (${t.entrySource || 'n/a'})\nInitial SL: ${t.initialSl} | Current SL: ${t.sl}\nT1: ${t.t1} | T2: ${t.t2}\nCTC on T1: ${t.ctcAfterT1 ? 'ON' : 'OFF'} | Outcome: ${t.outcome || 'OPEN'}`);
        }
      } else if (cmd === '/backtest') {
        const sym = (parts[1] || 'BTCUSD').toUpperCase();
        const tf = (parts[2] || '30m').toLowerCase();
        const strat = (parts[3] || 'B').toUpperCase();
        await sendTelegramRaw(formatBacktestReply(sym, tf, strat));
      } else if (cmd === '/why') {
        await sendTelegramRaw(`Last scan: ${lastScanSummary} at ${lastScanAt ? istClockStr(lastScanAt) : 'never'}`);
      } else if (cmd === '/stats') {
        const ctc = state.closedTrades.filter(t => t.outcome === 'CTC').length;
        const t2 = state.closedTrades.filter(t => t.outcome === 'T2').length;
        const sl = state.closedTrades.filter(t => t.outcome === 'SL').length;
        await sendTelegramRaw(`Closed: ${state.closedTrades.length} | T2: ${t2} | CTC: ${ctc} | SL: ${sl}`);
      }
    }
  } catch {}
}

// Auth & CSV
function signSession(val) {
  return createHmac('sha256', SESSION_SECRET).update(val).digest('hex');
}

function isAuthed(req) {
  if (!ADMIN_PASS) return true;
  const raw = req.headers.cookie || '';
  const m = raw.match(new RegExp(`${COOKIE_NAME}=([^;]+)`));
  if (!m) return false;
  const [val, sig] = m[1].split('.');
  if (!val || !sig) return false;
  const exp = signSession(val);
  try { return timingSafeEqual(Buffer.from(sig), Buffer.from(exp)); } catch { return false; }
}

function tradesToCsv(state) {
  const rows = ['serial,status,sym,tf,strategyId,filter,side,entry,entrySource,initialSl,sl,t1,t2,t1Hit,ctcAfterT1,outcome,exitPrice,openedAt,closedAt'];
  for (const t of state.openTrades) {
    rows.push([t.serial, 'OPEN', t.sym, t.tf, t.strategyId, t.filter, t.side, t.entry, t.entrySource || '', t.initialSl, t.sl, t.t1, t.t2, t.t1Hit, t.ctcAfterT1, 'OPEN', '', t.openedAt, ''].join(','));
  }
  for (const t of state.closedTrades) {
    rows.push([t.serial, 'CLOSED', t.sym, t.tf, t.strategyId, t.filter, t.side, t.entry, t.entrySource || '', t.initialSl, t.sl, t.t1, t.t2, t.t1Hit, t.ctcAfterT1, t.outcome, t.exitPrice, t.openedAt, t.closedAt || ''].join(','));
  }
  return rows.join('\n');
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`);

  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, mode: PAPER_MODE ? 'PAPER' : 'LIVE', rulesCount: rulesCache.rulesCount, lastScanSummary }));
    return;
  }

  if (url.pathname === '/api/admin/trades.csv') {
    if (!isAuthed(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const state = await loadState();
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="legend-pro-trades.csv"',
    });
    res.end(tradesToCsv(state));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await loadRules();
  server.listen(PORT, () => {
    console.log(`Legend Pro server listening on :${PORT} (${PAPER_MODE ? 'PAPER' : 'LIVE'})`);
    runScanCycle();
    setInterval(runScanCycle, 60_000);
    setInterval(pollTelegramCommands, 5_000);
  });
}
