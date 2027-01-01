// Legend Pro — backend for Angel One SmartAPI + 24x7 Alert Engine. Node 22+, no npm packages.
// Secrets come from environment variables only. Broker tokens stay on this server.
import http from 'node:http';
import { createHmac, createHash, randomBytes, timingSafeEqual, createCipheriv, createDecipheriv } from 'node:crypto';
import { readFile, writeFile, rm, stat } from 'node:fs/promises';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const IST = 330 * 60000, DAY = 86400000;
export const istString = ms => new Date(ms + IST).toISOString().slice(0, 16).replace('T', ' ');
/** Angel One sessions end at midnight IST. */
export const nextMidnightIST = (now = Date.now()) => (Math.floor((now + IST) / DAY) + 1) * DAY - IST;

export const INTERVALS = { '1m': ['ONE_MINUTE', 30], '3m': ['THREE_MINUTE', 60], '5m': ['FIVE_MINUTE', 100], '15m': ['FIFTEEN_MINUTE', 200], '30m': ['THIRTY_MINUTE', 200], '1h': ['ONE_HOUR', 400], '1d': ['ONE_DAY', 2000] };

// ============================================================================
// SHARED TRADING ENGINE CORE (Exported for research/research.mjs — zero side effects)
// ============================================================================

export const ALERT_ASSETS = {
  XAUUSD: { pair: 'PAXGUSDT', label: 'XAUUSD (PAXG data)', decimals: 2, roundTripCostPct: Number(process.env.COST_GOLD_PCT ?? 0.04) },
  BTCUSD: { pair: 'BTCUSDT', label: 'BTCUSD', decimals: 2, roundTripCostPct: Number(process.env.COST_CRYPTO_PCT ?? 0.15) },
  ETHUSD: { pair: 'ETHUSDT', label: 'ETHUSD', decimals: 2, roundTripCostPct: Number(process.env.COST_CRYPTO_PCT ?? 0.15) },
};

export const ALERT_TIMEFRAMES = ['5m', '15m', '30m', '1h', '4h', '1d'];

export const TF_MS = {
  '1m': 60000,
  '5m': 5 * 60000,
  '15m': 15 * 60000,
  '30m': 30 * 60000,
  '1h': 60 * 60000,
  '4h': 4 * 60 * 60000,
  '1d': 24 * 60 * 60000,
};

// Editable News Blackout List (UTC ISO timestamps). Engine warns on Telegram when no future dates remain.
export const NEWS_BLACKOUT_EVENTS = [
  { name: 'US CPI', utc: '2027-01-13T13:30:00Z' },
  { name: 'US NFP', utc: '2027-01-08T13:30:00Z' },
  { name: 'US FOMC', utc: '2027-01-27T19:00:00Z' },
];

export function checkNewsBlackout(nowMs = Date.now(), windowMin = 30) {
  let hasFuture = false;
  for (const ev of NEWS_BLACKOUT_EVENTS) {
    const t = Date.parse(ev.utc);
    if (!Number.isFinite(t)) continue;
    if (t > nowMs) hasFuture = true;
    if (Math.abs(nowMs - t) <= windowMin * 60000) {
      return { blocked: true, event: ev.name, timeIST: istString(t), hasFuture };
    }
  }
  return { blocked: false, event: null, timeIST: null, hasFuture };
}

export function calcEMA(closes, len) {
  const k = 2 / (len + 1), out = new Array(closes.length);
  out[0] = closes[0] || 0;
  for (let i = 1; i < closes.length; i++) out[i] = closes[i] * k + out[i - 1] * (1 - k);
  return out;
}

export function calcRSI(closes, len = 14) {
  const out = new Array(closes.length).fill(50);
  let g = 0, l = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const up = Math.max(0, d), dn = Math.max(0, -d);
    if (i <= len) { g += up / len; l += dn / len; }
    else { g = (g * (len - 1) + up) / len; l = (l * (len - 1) + dn) / len; }
    out[i] = l === 0 ? 100 : 100 - (100 / (1 + g / l));
  }
  return out;
}

export function calcATR(bars, len = 14) {
  const out = new Array(bars.length).fill(0);
  for (let i = 0; i < bars.length; i++) {
    const tr = i === 0 ? (bars[i].h - bars[i].l)
      : Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - bars[i - 1].c), Math.abs(bars[i].l - bars[i - 1].c));
    out[i] = i < len ? (i === 0 ? tr : out[i - 1] + (tr - out[i - 1]) / (i + 1))
      : (out[i - 1] * (len - 1) + tr) / len;
  }
  return out;
}

export function nearSR(bars, idx, side, atrVal, lookback = 60) {
  if (idx < lookback) return false;
  let hi = -Infinity, lo = Infinity;
  for (let k = idx - lookback; k < idx; k++) {
    if (bars[k].h > hi) hi = bars[k].h;
    if (bars[k].l < lo) lo = bars[k].l;
  }
  const close = bars[idx].c;
  const buf = atrVal * 1.0;
  if (side === 'BUY' && hi - close >= 0 && hi - close < buf) return true;
  if (side === 'SELL' && close - lo >= 0 && close - lo < buf) return true;
  return false;
}

export const STRATEGY_META = {
  A: { id: 'A', version: 'v1', side: 'BUY', name: 'Strategy A v1 — EMA Pullback Bounce (BUY)', rsiMin: 45, rsiMax: 65, bodyMin: 0.40 },
  B: { id: 'B', version: 'v1', side: 'SELL', name: 'Strategy B v1 — EMA Pullback Rejection (SELL)', rsiMin: 35, rsiMax: 55, bodyMin: 0.40 },
  C: { id: 'C', version: 'v1', side: 'BUY', name: 'Strategy C v1 — 20-Candle High Breakout (BUY)', rsiMin: 55, rsiMax: 75, bodyMin: 0.60, breakLookback: 20 },
  D: { id: 'D', version: 'v1', side: 'SELL', name: 'Strategy D v1 — 20-Candle Low Breakdown (SELL)', rsiMin: 25, rsiMax: 45, bodyMin: 0.60, breakLookback: 20 },
  E: { id: 'E', version: 'v1', side: 'BUY', name: 'Strategy E v1 — RSI Oversold Reversal (BUY)', rsiCross: 30 },
  F: { id: 'F', version: 'v1', side: 'SELL', name: 'Strategy F v1 — RSI Overbought Reversal (SELL)', rsiCross: 70 },
  G: { id: 'G', version: 'v1', side: 'BUY', name: 'Strategy G v1 — Previous Day Low Sweep Reversal (BUY)' },
  H: { id: 'H', version: 'v1', side: 'SELL', name: 'Strategy H v1 — Previous Day High Sweep Reversal (SELL)' },
  I: { id: 'I', version: 'v1', side: 'BUY', name: 'Strategy I v1 — Range Lower Band Return (BUY)' },
  J: { id: 'J', version: 'v1', side: 'SELL', name: 'Strategy J v1 — Range Upper Band Return (SELL)' },
  K: { id: 'K', version: 'v1', side: 'BUY', name: 'Strategy K v1 — Bullish Engulfing at Support (BUY)' },
  L: { id: 'L', version: 'v1', side: 'SELL', name: 'Strategy L v1 — Bearish Engulfing at Resistance (SELL)' },
  M: { id: 'M', version: 'v1', side: 'BUY', name: 'Strategy M v1 — Asia Range Breakout in London (BUY)' },
  N: { id: 'N', version: 'v1', side: 'SELL', name: 'Strategy N v1 — Asia Range Breakdown in London (SELL)' },
};

// Previous UTC day's high/low for every candle (cached per candle array).
const prevDayCache = new WeakMap();
function prevDayLevels(bars) {
  let c = prevDayCache.get(bars);
  if (c && c.hi.length === bars.length) return c;
  c = { hi: new Array(bars.length).fill(NaN), lo: new Array(bars.length).fill(NaN) };
  let day, hi = -Infinity, lo = Infinity, prevHi = NaN, prevLo = NaN;
  for (let i = 0; i < bars.length; i++) {
    const d = Math.floor(bars[i].openTs / DAY);
    if (d !== day) {
      if (day !== undefined) { prevHi = hi; prevLo = lo; }
      day = d; hi = -Infinity; lo = Infinity;
    }
    hi = Math.max(hi, bars[i].h); lo = Math.min(lo, bars[i].l);
    c.hi[i] = prevHi; c.lo[i] = prevLo;
  }
  prevDayCache.set(bars, c);
  return c;
}
function band(bars, k, len = 20) {
  let sum = 0, sq = 0;
  for (let j = k - len + 1; j <= k; j++) { sum += bars[j].c; sq += bars[j].c * bars[j].c; }
  const mid = sum / len, sd = Math.sqrt(Math.max(sq / len - mid * mid, 0));
  return { lower: mid - 2 * sd, upper: mid + 2 * sd };
}
function extreme(bars, from, to, key, pick) {
  let v = bars[from][key];
  for (let j = from + 1; j < to; j++) v = pick(v, bars[j][key]);
  return v;
}

// Asia session (00:00-07:00 UTC) range of the same day, for London-hours signals on 1h or lower.
function asiaRange(bars, k) {
  const c = bars[k];
  if (c.closeTs - c.openTs >= 3600000) return null;
  const dayStart = Math.floor(c.openTs / DAY) * DAY, asiaEnd = dayStart + 7 * 3600000;
  if (c.openTs < asiaEnd || c.openTs >= dayStart + 12 * 3600000) return null;
  let hi = -Infinity, lo = Infinity, count = 0;
  for (let j = k - 1; j >= 0 && bars[j].openTs >= dayStart; j--) {
    if (bars[j].openTs >= asiaEnd) continue;
    hi = Math.max(hi, bars[j].h); lo = Math.min(lo, bars[j].l); count++;
  }
  return count >= 6 ? { hi, lo } : null;
}

export const STRATEGIES = {
  M(bars, k, ind) {
    const r = asiaRange(bars, k), c = bars[k];
    if (r && bars[k - 1].c <= r.hi && c.c > r.hi && c.c > c.o && ind.ema20[k] > ind.ema50[k]) return { side: 'BUY', logic: `London breakout above Asia range high ${r.hi.toFixed(2)}` };
    return null;
  },
  N(bars, k, ind) {
    const r = asiaRange(bars, k), c = bars[k];
    if (r && bars[k - 1].c >= r.lo && c.c < r.lo && c.c < c.o && ind.ema20[k] < ind.ema50[k]) return { side: 'SELL', logic: `London breakdown below Asia range low ${r.lo.toFixed(2)}` };
    return null;
  },
  G(bars, k, ind) {
    const c = bars[k], level = prevDayLevels(bars).lo[k];
    if (c.l < level && c.c > level && c.c > c.o && ind.rsi[k] <= 55) return { side: 'BUY', logic: `Swept previous day low ${level.toFixed(2)} and closed back above it` };
    return null;
  },
  H(bars, k, ind) {
    const c = bars[k], level = prevDayLevels(bars).hi[k];
    if (c.h > level && c.c < level && c.c < c.o && ind.rsi[k] >= 45) return { side: 'SELL', logic: `Swept previous day high ${level.toFixed(2)} and closed back below it` };
    return null;
  },
  I(bars, k, ind) {
    if (k < 21 || ind.adx[k] >= 22) return null;
    const c = bars[k], p = bars[k - 1];
    if (p.c < band(bars, k - 1).lower && c.c > band(bars, k).lower && c.c > c.o) return { side: 'BUY', logic: `Range market (ADX ${ind.adx[k].toFixed(0)}), price returned inside lower band` };
    return null;
  },
  J(bars, k, ind) {
    if (k < 21 || ind.adx[k] >= 22) return null;
    const c = bars[k], p = bars[k - 1];
    if (p.c > band(bars, k - 1).upper && c.c < band(bars, k).upper && c.c < c.o) return { side: 'SELL', logic: `Range market (ADX ${ind.adx[k].toFixed(0)}), price returned inside upper band` };
    return null;
  },
  K(bars, k, ind) {
    if (k < 62) return null;
    const c = bars[k], p = bars[k - 1];
    const support = extreme(bars, k - 60, k - 1, 'l', Math.min);
    if (p.c < p.o && c.c > c.o && c.c > p.o && c.o <= p.c * 1.0005 && Math.min(c.l, p.l) <= support + ind.atr[k]) return { side: 'BUY', logic: `Bullish engulfing near 60-candle support ${support.toFixed(2)}` };
    return null;
  },
  L(bars, k, ind) {
    if (k < 62) return null;
    const c = bars[k], p = bars[k - 1];
    const resistance = extreme(bars, k - 60, k - 1, 'h', Math.max);
    if (p.c > p.o && c.c < c.o && c.c < p.o && c.o >= p.c * 0.9995 && Math.max(c.h, p.h) >= resistance - ind.atr[k]) return { side: 'SELL', logic: `Bearish engulfing near 60-candle resistance ${resistance.toFixed(2)}` };
    return null;
  },
  A(bars, k, ind) {
    const c = bars[k], rng = Math.max(c.h - c.l, 1e-9), bodyPct = Math.abs(c.c - c.o) / rng;
    if (ind.ema9[k] > ind.ema20[k] && ind.ema20[k] > ind.ema50[k] && c.l <= ind.ema20[k] && c.c > ind.ema20[k] && c.c > c.o && bodyPct >= 0.40 && ind.rsi[k] >= 45 && ind.rsi[k] <= 65) {
      return { side: 'BUY', logic: `EMA 9>20>50, low touched EMA20, bullish close above EMA20, body ${(bodyPct * 100).toFixed(0)}%, RSI ${ind.rsi[k].toFixed(1)}` };
    }
    return null;
  },
  B(bars, k, ind) {
    const c = bars[k], rng = Math.max(c.h - c.l, 1e-9), bodyPct = Math.abs(c.c - c.o) / rng;
    if (ind.ema9[k] < ind.ema20[k] && ind.ema20[k] < ind.ema50[k] && c.h >= ind.ema20[k] && c.c < ind.ema20[k] && c.c < c.o && bodyPct >= 0.40 && ind.rsi[k] >= 35 && ind.rsi[k] <= 55) {
      return { side: 'SELL', logic: `EMA 9<20<50, high touched EMA20, bearish close below EMA20, body ${(bodyPct * 100).toFixed(0)}%, RSI ${ind.rsi[k].toFixed(1)}` };
    }
    return null;
  },
  C(bars, k, ind) {
    if (k < 21) return null;
    const c = bars[k], rng = Math.max(c.h - c.l, 1e-9), bodyPct = Math.abs(c.c - c.o) / rng;
    let hi20 = -Infinity;
    for (let j = k - 20; j < k; j++) if (bars[j].h > hi20) hi20 = bars[j].h;
    if (c.c > hi20 && c.c > c.o && bodyPct >= 0.60 && ind.rsi[k] >= 55 && ind.rsi[k] <= 75) {
      return { side: 'BUY', logic: `Closed above 20-candle high, strong bullish body ${(bodyPct * 100).toFixed(0)}%, RSI ${ind.rsi[k].toFixed(1)}` };
    }
    return null;
  },
  D(bars, k, ind) {
    if (k < 21) return null;
    const c = bars[k], rng = Math.max(c.h - c.l, 1e-9), bodyPct = Math.abs(c.c - c.o) / rng;
    let lo20 = Infinity;
    for (let j = k - 20; j < k; j++) if (bars[j].l < lo20) lo20 = bars[j].l;
    if (c.c < lo20 && c.c < c.o && bodyPct >= 0.60 && ind.rsi[k] >= 25 && ind.rsi[k] <= 45) {
      return { side: 'SELL', logic: `Closed below 20-candle low, strong bearish body ${(bodyPct * 100).toFixed(0)}%, RSI ${ind.rsi[k].toFixed(1)}` };
    }
    return null;
  },
  E(bars, k, ind) {
    if (k < 1) return null;
    const c = bars[k], p = bars[k - 1];
    if (ind.rsi[k - 1] < 30 && ind.rsi[k] >= 30 && c.c > c.o && c.c > p.h) {
      return { side: 'BUY', logic: `RSI crossed above 30 (${ind.rsi[k - 1].toFixed(1)}->${ind.rsi[k].toFixed(1)}), bullish close above prev high` };
    }
    return null;
  },
  F(bars, k, ind) {
    if (k < 1) return null;
    const c = bars[k], p = bars[k - 1];
    if (ind.rsi[k - 1] > 70 && ind.rsi[k] <= 70 && c.c < c.o && c.c < p.l) {
      return { side: 'SELL', logic: `RSI crossed below 70 (${ind.rsi[k - 1].toFixed(1)}->${ind.rsi[k].toFixed(1)}), bearish close below prev low` };
    }
    return null;
  },
};

export function calcADX(bars, len = 14) {
  const out = new Array(bars.length).fill(0);
  let tr = 0, plus = 0, minus = 0, adx = 0;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], p = bars[i - 1];
    const up = b.h - p.h, down = p.l - b.l;
    const t = Math.max(b.h - b.l, Math.abs(b.h - p.c), Math.abs(b.l - p.c));
    tr += t - tr / len;
    plus += (up > down && up > 0 ? up : 0) - plus / len;
    minus += (down > up && down > 0 ? down : 0) - minus / len;
    const sum = plus + minus;
    const dx = tr > 0 && sum > 0 ? (Math.abs(plus - minus) / sum) * 100 : 0;
    adx += (dx - adx) / len;
    out[i] = adx;
  }
  return out;
}

// Optional entry filters + Step 3 Power Upgrade filters.
const FILTER_CHECKS = {
  trend: (bars, k, ind, side) => k >= 200 && (side === 'BUY' ? bars[k].c > ind.ema200[k] : bars[k].c < ind.ema200[k]),
  trend_strict: (bars, k, ind, side) => k >= 200 && (side === 'BUY'
    ? ind.ema9[k] > ind.ema20[k] && ind.ema20[k] > ind.ema50[k] && ind.ema50[k] > ind.ema200[k]
    : ind.ema9[k] < ind.ema20[k] && ind.ema20[k] < ind.ema50[k] && ind.ema50[k] < ind.ema200[k]),
  atr_regime: (bars, k, ind) => {
    if (k < 50 || !ind.atr[k]) return false;
    let sum = 0;
    for (let j = k - 50; j < k; j++) sum += ind.atr[j] || 0;
    const avg = sum / 50;
    return avg > 0 && ind.atr[k] >= avg * 0.8 && ind.atr[k] <= avg * 1.8;
  },
  adx: (bars, k, ind) => ind.adx[k] >= 25,
  volume: (bars, k) => {
    if (k < 20) return false;
    let sum = 0;
    for (let j = k - 20; j < k; j++) sum += bars[j].v || 0;
    return sum > 0 && (bars[k].v || 0) >= 1.5 * (sum / 20);
  },
  session: (bars, k) => {
    if (bars[k].closeTs === undefined) return false;
    const hour = new Date(bars[k].closeTs).getUTCHours();
    return hour >= 7 && hour < 20; // London + New York
  },
  session_gold: (bars, k) => {
    if (bars[k].closeTs === undefined) return false;
    const hour = new Date(bars[k].closeTs).getUTCHours();
    return hour >= 12 && hour < 20; // London/NY overlap
  },
  session_crypto: (bars, k) => {
    if (bars[k].closeTs === undefined) return false;
    const hour = new Date(bars[k].closeTs).getUTCHours();
    return !(hour >= 2 && hour < 5);
  },
  power_buy: (bars, k, ind, side) => side === 'BUY' && FILTER_CHECKS.trend_strict(bars, k, ind, 'BUY') && FILTER_CHECKS.atr_regime(bars, k, ind) && ind.rsi[k] >= 48,
  power_sell: (bars, k, ind, side) => side === 'SELL' && FILTER_CHECKS.trend_strict(bars, k, ind, 'SELL') && FILTER_CHECKS.atr_regime(bars, k, ind) && ind.rsi[k] <= 52,
};
export const FILTERS = [
  'none', 'trend', 'adx', 'volume', 'session',
  'trend+adx', 'trend+volume', 'trend+session', 'adx+volume',
  'trend_strict', 'atr_regime', 'session_gold', 'session_crypto',
  'power_buy', 'power_sell', 'trend_strict+atr_regime', 'adx+atr_regime',
];
export function passesFilter(bars, k, ind, side, filter = 'none') {
  if (!filter || filter === 'none') return true;
  return filter.split('+').every(name => !!FILTER_CHECKS[name]?.(bars, k, ind, side));
}

export function buildIndicators(bars) {
  const closes = bars.map(b => b.c);
  return {
    ema9: calcEMA(closes, 9),
    ema20: calcEMA(closes, 20),
    ema50: calcEMA(closes, 50),
    ema200: calcEMA(closes, 200),
    adx: calcADX(bars, 14),
    rsi: calcRSI(closes, 14),
    atr: calcATR(bars, 14),
  };
}

export function evaluateSignal(bars, k, ind, strategyId, costPct = 0.15, filter = 'none') {
  const fn = STRATEGIES[strategyId];
  if (!fn || k < 62 || k >= bars.length) return { ok: false, reason: 'Insufficient warmup candles' };
  const c = bars[k];
  const atrVal = ind.atr[k];
  const range = c.h - c.l;
  if (!Number.isFinite(atrVal) || atrVal <= 0) return { ok: false, reason: 'Dead market (ATR=0)' };
  if (range > atrVal * 3) return { ok: false, reason: 'Spike candle (>3x ATR)' };
  const entry = c.c;
  const risk = atrVal * 1.5;
  const costDist = entry * (costPct / 100);
  if (risk <= costDist * 1.5) return { ok: false, reason: 'SL too small to cover fees+spread' };

  const sig = fn(bars, k, ind);
  if (!sig) return { ok: false, reason: `Rule ${strategyId} conditions not met` };
  if (!passesFilter(bars, k, ind, sig.side, filter)) return { ok: false, reason: `Filter ${filter} not met` };
  if (nearSR(bars, k, sig.side, atrVal, 60)) return { ok: false, reason: 'Blocked by S/R lock (within 1x ATR)' };

  const sl = sig.side === 'BUY' ? entry - risk : entry + risk;
  const t1 = sig.side === 'BUY' ? entry + risk * 0.5 : entry - risk * 0.5;
  const t2 = sig.side === 'BUY' ? entry + risk : entry - risk;
  return { ok: true, strategyId, side: sig.side, entry, sl, t1, t2, risk, atr: atrVal, logic: sig.logic };
}

// One candle against an open trade. Updates pos and returns the outcome if it closed.
function stepTrade(pos, b) {
  const buy = pos.side === 'BUY';
  if (buy ? b.l <= pos.sl : b.h >= pos.sl) return { outcome: pos.hitT1 && pos.ctc ? 'CTC' : 'SL', price: pos.sl }; // SL first
  if (!pos.hitT1 && (buy ? b.h >= pos.t1 : b.l <= pos.t1)) { pos.hitT1 = true; if (pos.ctc) pos.sl = pos.entry; }
  if (buy ? b.h >= pos.t2 : b.l <= pos.t2) return { outcome: 'T2', price: pos.t2 };
  return null;
}

// True when the order of prices inside the candle changes the result.
function isAmbiguous(pos, b) {
  const buy = pos.side === 'BUY';
  const sl = buy ? b.l <= pos.sl : b.h >= pos.sl;
  const t1 = !pos.hitT1 && (buy ? b.h >= pos.t1 : b.l <= pos.t1);
  const t2 = buy ? b.h >= pos.t2 : b.l <= pos.t2;
  if (sl && (t1 || t2)) return true;
  return pos.ctc && t1 && (buy ? b.l <= pos.entry : b.h >= pos.entry);
}

// Generator: yields an ambiguous candle and expects its 1m bars (or null) back.
function* simulateCore(bars, strategyId, { costPct = 0.15, cooldownBars = 1, maxHoldBars = 100, filter = 'none', entryMode = 'nextOpen', ctcAfterT1 = false } = {}) {
  const ind = buildIndicators(bars);
  let winsT1 = 0, winsT2 = 0, losses = 0, ctcCount = 0, expired = 0, total = 0, missing1mCount = 0;
  let lastExitIdx = -1, cooldownUntil = 0;
  const slByDay = new Map();
  const dayIST = ts => Math.floor((ts + IST) / DAY);
  const trades = [];

  for (let k = 62; k < bars.length - 1; k++) {
    if (lastExitIdx >= 0 && k - lastExitIdx < cooldownBars) continue;
    const closeTs = bars[k].closeTs;
    if (closeTs !== undefined && (closeTs < cooldownUntil || (slByDay.get(dayIST(closeTs)) || 0) >= 3)) continue;
    const sig = evaluateSignal(bars, k, ind, strategyId, costPct, filter);
    if (!sig.ok) continue;

    const entry = entryMode === 'nextOpen' ? (bars[k + 1]?.o ?? sig.entry) : sig.entry;
    const risk = sig.risk, dir = sig.side === 'BUY' ? 1 : -1;
    const pos = { side: sig.side, entry, sl: entry - dir * risk, t1: entry + dir * risk * 0.5, t2: entry + dir * risk, hitT1: false, ctc: ctcAfterT1 };
    const last = Math.min(bars.length - 1, k + maxHoldBars);
    let outcome = 'EXPIRED', exitPrice = bars[last].c, exitIdx = last;
    for (let j = k + 1; j <= last; j++) {
      const b = bars[j];
      let hit = null;
      if (isAmbiguous(pos, b)) {
        const minutes = yield b;
        if (minutes && minutes.length) {
          for (const m of minutes) { hit = stepTrade(pos, m); if (hit) break; }
        } else { missing1mCount++; hit = stepTrade(pos, b); }
      } else hit = stepTrade(pos, b);
      if (hit) { outcome = hit.outcome; exitPrice = hit.price; exitIdx = j; break; }
    }
    if (outcome === 'EXPIRED' && k + maxHoldBars > bars.length - 1) break;
    const exitTs = bars[exitIdx].closeTs;
    if (exitTs !== undefined) {
      cooldownUntil = exitTs + 30 * 60000;
      if (outcome === 'SL') slByDay.set(dayIST(exitTs), (slByDay.get(dayIST(exitTs)) || 0) + 1);
    }
    total++;
    if (pos.hitT1 || outcome === 'T2') winsT1++;
    if (outcome === 'T2') winsT2++;
    else if (outcome === 'CTC') ctcCount++;
    else if (outcome === 'SL') losses++;
    else expired++;

    const netRetPct = (dir * (exitPrice - entry) / entry) * 100 - costPct;
    const netR = netRetPct / ((risk / entry) * 100);
    trades.push({ k, exitIdx, side: sig.side, entry, exit: exitPrice, hitT1: pos.hitT1, outcome, netRetPct, netR });
    lastExitIdx = exitIdx;
    k = exitIdx;
  }
  const pctT1 = total ? (winsT1 / total) * 100 : 0;
  const pctT2 = total ? (winsT2 / total) * 100 : 0;
  return { total, winsT1, winsT2, losses, ctcCount, expired, pctT1, pctT2, missing1mCount, trades };
}

// Without 1m data, an ambiguous candle is resolved worst-case (SL first).
export function simulateTrades(bars, strategyId, opts) {
  const it = simulateCore(bars, strategyId, opts);
  let step = it.next();
  while (!step.done) step = it.next(null);
  return step.value;
}

export async function simulateTradesAsync(bars, strategyId, opts, load1m) {
  const it = simulateCore(bars, strategyId, opts);
  let step = it.next();
  while (!step.done) step = it.next(await load1m(step.value));
  return step.value;
}

// 1m-resolution backtest over signal-TF bars with optional next-1m-open entry and BTC/ETH same-direction lock
export function simulateTrades1m(bars, bars1m, strategyId, { costPct = 0.15, maxHoldBars = 100, filter = 'none', tfMs = 300000, btcEthLock = false, peerTrades = null, ctcAfterT1 = false } = {}) {
  const ind = buildIndicators(bars);
  let winsT1 = 0, winsT2 = 0, losses = 0, ctcCount = 0, expired = 0, total = 0;
  let cooldownUntil = 0;
  const slByDay = new Map();
  const dayIST = ts => Math.floor((ts + IST) / DAY);
  const trades = [];
  const sorted1m = [...(bars1m || [])].sort((a, b) => a.openTs - b.openTs);

  for (let k = 62; k < bars.length - 1; k++) {
    const closeTs = bars[k].closeTs;
    if (closeTs === undefined) continue;
    if (closeTs < cooldownUntil || (slByDay.get(dayIST(closeTs)) || 0) >= 3) continue;
    const sig = evaluateSignal(bars, k, ind, strategyId, costPct, filter);
    if (!sig.ok) continue;

    const entryBar1m = sorted1m.find(b => b.openTs >= closeTs);
    if (!entryBar1m) continue;
    const entryPrice = entryBar1m.o;
    const risk = sig.risk;
    let activeSl = sig.side === 'BUY' ? entryPrice - risk : entryPrice + risk;
    const t1 = sig.side === 'BUY' ? entryPrice + risk * 0.5 : entryPrice - risk * 0.5;
    const t2 = sig.side === 'BUY' ? entryPrice + risk : entryPrice - risk;
    const entryTs = entryBar1m.openTs;
    const deadline = closeTs + (tfMs || 60000) * maxHoldBars;

    if (btcEthLock && Array.isArray(peerTrades)) {
      const conflict = peerTrades.some(p => p.side === sig.side && p.entryTs < deadline && p.exitTs > entryTs);
      if (conflict) continue;
    }

    let hitT1 = false, outcome = 'EXPIRED', exitPrice = entryPrice, exitTs = deadline;
    const path = sorted1m.filter(b => b.openTs >= entryTs && b.openTs < deadline);
    if (!path.length) break;
    for (const b of path) {
      exitPrice = b.c;
      exitTs = b.closeTs;
      if (sig.side === 'BUY') {
        if (b.l <= activeSl) { outcome = hitT1 && ctcAfterT1 ? 'CTC' : 'SL'; exitPrice = activeSl; exitTs = b.closeTs; break; }
        if (!hitT1 && b.h >= t1) { hitT1 = true; if (ctcAfterT1) activeSl = entryPrice; }
        if (b.h >= t2) { outcome = 'T2'; exitPrice = t2; exitTs = b.closeTs; break; }
      } else {
        if (b.h >= activeSl) { outcome = hitT1 && ctcAfterT1 ? 'CTC' : 'SL'; exitPrice = activeSl; exitTs = b.closeTs; break; }
        if (!hitT1 && b.l <= t1) { hitT1 = true; if (ctcAfterT1) activeSl = entryPrice; }
        if (b.l <= t2) { outcome = 'T2'; exitPrice = t2; exitTs = b.closeTs; break; }
      }
    }
    if (outcome === 'EXPIRED' && exitTs < deadline) break;

    cooldownUntil = exitTs + 30 * 60000;
    if (outcome === 'SL') slByDay.set(dayIST(exitTs), (slByDay.get(dayIST(exitTs)) || 0) + 1);
    total++;
    if (hitT1 || outcome === 'T2') winsT1++;
    if (outcome === 'T2') winsT2++;
    else if (outcome === 'CTC') ctcCount++;
    else if (outcome === 'SL') losses++;
    else expired++;

    const rawRet = sig.side === 'BUY' ? (exitPrice - entryPrice) / entryPrice : (entryPrice - exitPrice) / entryPrice;
    const netRetPct = rawRet * 100 - costPct;
    trades.push({ k, entryTs, exitTs, side: sig.side, entry: entryPrice, exit: exitPrice, hitT1, outcome, netRetPct });
  }
  const pctT1 = total ? (winsT1 / total) * 100 : 0;
  const pctT2 = total ? (winsT2 / total) * 100 : 0;
  return { total, winsT1, winsT2, losses, ctcCount, expired, pctT1, pctT2, trades };
}

/** SmartAPI WebSocket 2.0 packet (little endian, prices in paise). */
export function parseTick(buf) {
  const b = Buffer.from(buf);
  if (b.length < 51) return null;
  const n = o => Number(b.readBigInt64LE(o)), price = o => n(o) / 100;
  const end = b.indexOf(0, 2);
  const t = { mode: b[0], exchangeType: b[1], token: b.toString('utf8', 2, end < 0 || end > 27 ? 27 : end), time: n(35), ltp: price(43) };
  if (t.mode >= 2 && b.length >= 123) Object.assign(t, { volume: n(67), open: price(91), high: price(99), low: price(107), prevClose: price(115) });
  return t;
}

export function createApp(env = process.env) {
  const cfg = {
    apiKey: (env.ANGEL_API_KEY || '').trim(), clientCode: (env.ANGEL_CLIENT_CODE || '').trim().toUpperCase(), password: env.APP_PASSWORD || '',
    publicIp: (env.PUBLIC_IP || '').trim(), base: env.ANGEL_BASE || 'https://apiconnect.angelone.in', login: env.ANGEL_LOGIN || 'https://smartapi.angelone.in/publisher-login',
    ws: env.ANGEL_WS || 'wss://smartapisocket.angelone.in/smart-stream', master: env.ANGEL_MASTER || 'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json',
    llmUrl: (env.LLM_BASE_URL || '').trim().replace(/\/chat\/completions\/?$/, '').replace(/\/$/, ''),
    llmKey: (env.LLM_API_KEY || '').trim(),
    llmModel: (env.LLM_MODEL || '').trim(),
    geminiKey: (env.GEMINI_API_KEY || '').trim(),
    geminiModel: (env.GEMINI_MODEL || 'gemini-2.5-flash').trim(),
    groqKey: (env.GROQ_API_KEY || '').trim(),
    groqModel: (env.GROQ_MODEL || 'llama-3.1-8b-instant').trim(),
    tgToken: (env.TG_BOT_TOKEN || '').trim(),
    tgChatId: (env.TG_CHAT_ID || '').trim(),
    redisUrl: (env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/$/, ''),
    redisToken: (env.UPSTASH_REDIS_REST_TOKEN || '').trim(),
    paperMode: env.PAPER_MODE !== 'false',
    onlyVerified: env.ONLY_VERIFIED === 'true',
    rulesFile: env.RULES_FILE || join(HERE, 'rules.json'),
    renderOrigin: (env.RENDER_ORIGIN || '').trim().replace(/\/$/, ''),
    appDir: env.APP_DIR || join(HERE, '..', 'dist'), sessionFile: env.SESSION_FILE || join(HERE, '.session.enc'), secure: env.INSECURE_COOKIE !== '1',
    gap: Number(env.REQUEST_GAP_MS ?? 400),
  };
  if (cfg.password.length < 12) throw new Error('APP_PASSWORD must be set and at least 12 characters.');
  const key = createHash('sha256').update('legend-pro|' + cfg.password + '|' + cfg.apiKey).digest();
  const configured = () => !!(cfg.apiKey && cfg.clientCode);
  const aiProviders = () => {
    const list = [];
    if (cfg.geminiKey) list.push({ name: 'Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', key: cfg.geminiKey, model: cfg.geminiModel });
    if (cfg.groqKey) list.push({ name: 'Groq', url: 'https://api.groq.com/openai/v1', key: cfg.groqKey, model: cfg.groqModel });
    if (cfg.llmUrl && cfg.llmKey && cfg.llmModel) list.push({ name: 'CustomLLM', url: cfg.llmUrl, key: cfg.llmKey, model: cfg.llmModel });
    return list;
  };
  const publicData = true;

  // ---- app login (HttpOnly cookie) ----
  const sign = s => createHmac('sha256', key).update(s).digest('base64url');
  const same = (a, b) => { const x = createHash('sha256').update(a).digest(), y = createHash('sha256').update(b).digest(); return timingSafeEqual(x, y); };
  const cookie = req => /(?:^|; )legend_pro=([^;]+)/.exec(req.headers.cookie || '')?.[1] || '';
  const unlocked = req => { const [exp, mac] = cookie(req).split('.'); return !!mac && Number(exp) > Date.now() && same(mac, sign(exp)); };
  const setCookie = (res, value, age) => res.setHeader('Set-Cookie', `legend_pro=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${cfg.secure ? '; Secure' : ''}`);
  let fails = [];

  // ---- broker session (encrypted at rest) ----
  let session = null, pendingUntil = 0;
  const seal = obj => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv), d = Buffer.concat([c.update(JSON.stringify(obj)), c.final()]); return Buffer.concat([iv, c.getAuthTag(), d]); };
  const unseal = b => { const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString()); };
  const ready = readFile(cfg.sessionFile).then(b => { session = unseal(b); }).catch(() => {});
  const save = () => session ? writeFile(cfg.sessionFile, seal(session), { mode: 0o600 }) : rm(cfg.sessionFile, { force: true });
  const active = () => session && session.expiresAt > Date.now() ? session : null;
  async function drop() { session = null; await save(); feed.close('disconnected'); }

  const headers = jwt => ({ 'Content-Type': 'application/json', Accept: 'application/json', 'X-UserType': 'USER', 'X-SourceID': 'WEB',
    'X-ClientLocalIP': '127.0.0.1', 'X-ClientPublicIP': cfg.publicIp || '127.0.0.1', 'X-MACAddress': '00:00:00:00:00:00', 'X-PrivateKey': cfg.apiKey, ...(jwt ? { Authorization: 'Bearer ' + jwt } : {}) });
  const fail = (status, message, code) => Object.assign(new Error(message), { status, code });

  let chain = Promise.resolve(), lastCall = 0;
  const queued = fn => { const p = chain.then(async () => { const wait = lastCall + cfg.gap - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait)); lastCall = Date.now(); return fn(); }); chain = p.catch(() => {}); return p; };

  async function angel(path, body, { retry = 2, signal } = {}) {
    if (!active()) throw fail(401, 'Angel One is not connected or the session expired. Connect again.', 'angel_expired');
    let res, json;
    try {
      res = await fetch(cfg.base + path, { method: body ? 'POST' : 'GET', headers: headers(session.jwt), body: body && JSON.stringify(body), signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]) });
      const text = await res.text();
      try { json = JSON.parse(text); } catch { json = { message: text.slice(0, 200) }; }
    } catch (e) {
      if (signal?.aborted) throw fail(499, 'Cancelled');
      if (retry > 0) { await new Promise(r => setTimeout(r, cfg.gap * 2)); return angel(path, body, { retry: retry - 1, signal }); }
      throw fail(502, 'Could not reach Angel One. Check the server\'s internet connection.');
    }
    const message = json.message || res.statusText, code = json.errorcode || json.errorCode || '';
    if (res.status === 429 || /exceeding access rate|too many requests/i.test(message) || code === 'AB1021') {
      if (retry > 0) { await new Promise(r => setTimeout(r, Math.max(cfg.gap * 4, 50))); return angel(path, body, { retry: retry - 1, signal }); }
      throw fail(429, 'Angel One rate limit reached. Wait a minute and try again.');
    }
    if (['AG8001', 'AG8002', 'AG8003', 'AB1010'].includes(code) || res.status === 401) { await drop(); throw fail(401, 'Angel One session expired. Connect again.', 'angel_expired'); }
    if (!res.ok || json.status === false) throw fail(502, `Angel One: ${message}${code ? ` (${code})` : ''}. If this mentions IP or access, check that the server's static IP is the one registered in your SmartAPI app.`);
    return json.data;
  }

  // ---- instruments (public master file, refreshed daily) ----
  let instruments = null, loadedAt = 0, loading = null;
  async function master() {
    if (instruments && Date.now() - loadedAt < DAY / 2) return instruments;
    loading ??= (async () => {
      const res = await fetch(cfg.master, { signal: AbortSignal.timeout(90000) });
      if (!res.ok) throw fail(502, 'Instrument list could not be downloaded from Angel One.');
      const out = [];
      for (const i of await res.json()) {
        const nse = i.exch_seg === 'NSE' && /-(EQ|BE)$/.test(i.symbol);
        const bse = i.exch_seg === 'BSE' && !i.instrumenttype;
        if (nse || bse) out.push({ token: String(i.token), exchange: i.exch_seg, symbol: i.symbol.replace(/-(EQ|BE)$/, ''), name: i.name });
      }
      instruments = out; loadedAt = Date.now(); return out;
    })().finally(() => { loading = null; });
    return loading;
  }
  async function search(q) {
    const s = q.trim().toUpperCase();
    if (s.length < 2) return [];
    const rank = i => i.symbol === s ? 0 : i.symbol.startsWith(s) ? 1 : i.symbol.includes(s) || i.name.toUpperCase().includes(s) ? 2 : 9;
    return (await master()).map(i => [rank(i), i]).filter(x => x[0] < 9).sort((a, b) => a[0] - b[0] || a[1].exchange.localeCompare(b[1].exchange) * -1).slice(0, 20).map(x => x[1]);
  }

  // ---- public market-data fallback (Yahoo Finance) ----
  async function publicSearch(q) {
    const term = String(q || '').trim();
    if (term.length < 2) return [];
    const url = 'https://query1.finance.yahoo.com/v1/finance/search?q=' + encodeURIComponent(term) + '&quotesCount=30&newsCount=0';
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 LegendPro/1.0' }, signal: AbortSignal.timeout(12000) });
    if (!res.ok) throw fail(res.status === 429 ? 429 : 502, `Public market search unavailable (${res.status}). Try again later or import a CSV.`);
    const data = await res.json();
    const quotes = (data.quotes || []).filter(x => x.quoteType === 'EQUITY' && /\.(NS|BO)$/.test(x.symbol || ''));
    const rank = x => {
      const symbol = String(x.symbol).replace(/\.(NS|BO)$/, '').toUpperCase();
      const t = term.toUpperCase();
      return symbol === t ? 0 : symbol.startsWith(t) ? 1 : `${x.shortname || ''} ${x.longname || ''}`.toUpperCase().includes(t) ? 2 : 3;
    };
    return quotes.sort((a,b) => rank(a)-rank(b)).slice(0,20).map(x => ({
      token: String(x.symbol), symbol: String(x.symbol).replace(/\.(NS|BO)$/, '').toUpperCase(),
      name: String(x.shortname || x.longname || x.symbol), exchange: String(x.symbol).endsWith('.BO') ? 'BSE' : 'NSE'
    }));
  }

  async function publicCandles(exchange, token, tf, from, to, signal) {
    if (!['NSE','BSE'].includes(exchange) || !/^[A-Z0-9.^_-]{1,32}\.(NS|BO)$/.test(token) || !/^\d{4}-\d\d-\d\d$/.test(from) || !/^\d{4}-\d\d-\d\d$/.test(to) || from > to) throw fail(400, 'Bad market history request.');
    if ((exchange === 'NSE' && !token.endsWith('.NS')) || (exchange === 'BSE' && !token.endsWith('.BO'))) throw fail(400, 'Exchange and symbol do not match.');
    const intervals = { '1m':'1m', '5m':'5m', '15m':'15m', '30m':'30m', '1h':'60m', '1d':'1d', '1wk':'1wk', '1mo':'1mo' };
    const interval = intervals[tf];
    if (!interval) throw fail(400, 'Unsupported timeframe.');
    const start = Math.floor(Date.parse(from + 'T00:00:00Z') / 1000);
    const end = Math.floor((Date.parse(to + 'T00:00:00Z') + DAY) / 1000);
    const now = Math.floor(Date.now() / 1000);
    const maxAge = interval === '1m' ? 6 * DAY / 1000 : ['5m','15m','30m'].includes(interval) ? 58 * DAY / 1000 : interval === '60m' ? 720 * DAY / 1000 : null;
    const effectiveStart = maxAge ? Math.max(start, now - maxAge) : start;
    const url = interval === '1d' && (now - start > 5 * 365 * DAY / 1000)
      ? `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(token)}?range=max&interval=1d&events=div%2Csplits`
      : `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(token)}?period1=${effectiveStart}&period2=${end}&interval=${interval}&events=div%2Csplits`;
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 LegendPro/1.0' }, signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]) });
    if (!res.ok) throw fail(res.status === 429 ? 429 : 502, `Yahoo Finance history unavailable (${res.status}). Try later or import a CSV.`);
    const payload = await res.json();
    const result = payload.chart?.result?.[0];
    if (payload.chart?.error || !result) throw fail(502, payload.chart?.error?.description || 'No historical data returned for this symbol.');
    const q = result.indicators?.quote?.[0] || {}, ts = result.timestamp || [];
    const out = [];
    for (let i=0;i<ts.length;i++) {
      const c = q.close?.[i];
      if (c == null || !Number.isFinite(Number(c))) continue;
      const ist = new Date((Number(ts[i]) + 19800) * 1000).toISOString().slice(0,16).replace('T',' ');
      out.push([ist, Number(q.open?.[i] ?? c), Number(q.high?.[i] ?? c), Number(q.low?.[i] ?? c), Number(c), Number(q.volume?.[i] ?? 0)]);
    }
    return { candles: out, truncated: maxAge ? effectiveStart > start : false, provider: 'Yahoo Finance (unofficial; delayed)' };
  }

  // ---- backtest viewer candles ----
  const BT_RANGE = { '5m': '60d', '15m': '60d', '1d': '5y', '1wk': '10y', '1mo': 'max' };
  const BT_ORIGINS = new Set([
    'https://ymyahoomail-cyber.github.io',
    'https://legend-pro.onrender.com',
    ...(cfg.renderOrigin ? [cfg.renderOrigin] : []),
  ]);
  const btCache = new Map();
  const btRate = new Map();
  const btCorsHeaders = req => {
    const origin = String(req.headers.origin || '');
    const local = origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:');
    const sameHost = !!req.headers.host && (origin === 'https://' + req.headers.host || origin === 'http://' + req.headers.host);
    const allow = (BT_ORIGINS.has(origin) || local || sameHost) ? origin : (cfg.renderOrigin || 'https://legend-pro.onrender.com');
    return {
      'Access-Control-Allow-Origin': allow,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
      'Cache-Control': 'no-store',
    };
  };
  const btAllowRate = req => {
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    const now = Date.now();
    const hits = (btRate.get(ip) || []).filter(t => now - t < 60000);
    if (hits.length >= 60) { btRate.set(ip, hits); return false; }
    hits.push(now);
    btRate.set(ip, hits);
    if (btRate.size > 500) btRate.delete(btRate.keys().next().value);
    return true;
  };
  async function fetchBacktestCandles(symbol, tf, force, signal) {
    const clean = String(symbol || '').trim().toUpperCase().replace(/\.NS$/i, '');
    const range = BT_RANGE[tf];
    if (!/^[A-Z0-9._&-]{1,25}$/.test(clean) || !range) throw fail(400, 'Invalid symbol or timeframe.');
    const isIntraday = tf === '5m' || tf === '15m';
    const cacheKey = `${clean}|${tf}`;
    const now = Date.now();
    const ttl = isIntraday ? 60000 : 5 * 60000;
    const hit = btCache.get(cacheKey);
    if (!force && hit && now - hit.at < ttl) return { ...hit.payload, cached: true };

    const ySym = encodeURIComponent(clean + '.NS');
    const hosts = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
    let lastStatus = 502, lastMsg = 'Yahoo Finance unavailable.';
    for (const host of hosts) {
      const url = `${host}/v8/finance/chart/${ySym}?interval=${tf}&range=${range}&events=div%2Csplits`;
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': ua, Accept: 'application/json' },
          signal: AbortSignal.any([AbortSignal.timeout(12000), ...(signal ? [signal] : [])]),
        });
        if (!res.ok) { lastStatus = res.status === 429 ? 429 : 502; lastMsg = `Yahoo Finance HTTP ${res.status}`; continue; }
        const json = await res.json();
        const r0 = json?.chart?.result?.[0];
        const ts = r0?.timestamp;
        const q = r0?.indicators?.quote?.[0];
        if (!r0 || !Array.isArray(ts) || !q) { lastStatus = 502; lastMsg = json?.chart?.error?.description || 'Empty Yahoo chart response.'; continue; }
        const candles = [];
        for (let i = 0; i < ts.length; i++) {
          const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
          if (o == null || h == null || l == null || c == null) continue;
          const no = Number(o), nh = Number(h), nl = Number(l), nc = Number(c);
          if (!Number.isFinite(no) || !Number.isFinite(nh) || !Number.isFinite(nl) || !Number.isFinite(nc)) continue;
          const ist = new Date((Number(ts[i]) + 19800) * 1000).toISOString();
          candles.push({ t: isIntraday ? ist.slice(0, 16).replace('T', ' ') : ist.slice(0, 10), o: no, h: nh, l: nl, c: nc, v: Number(q.volume?.[i] ?? 0) || 0 });
        }
        if (!candles.length) { lastStatus = 502; lastMsg = 'No valid candles returned.'; continue; }
        const payload = { symbol: clean, tf, cached: false, provider: 'Yahoo Finance (via Render)', candles };
        if (btCache.size >= 300) btCache.delete(btCache.keys().next().value);
        btCache.set(cacheKey, { at: now, payload });
        return payload;
      } catch (e) {
        if (signal?.aborted) throw fail(499, 'Cancelled');
        lastStatus = 502; lastMsg = e?.name === 'TimeoutError' ? 'Yahoo timeout' : (e?.message || 'Yahoo fetch failed');
      }
    }
    throw fail(lastStatus, lastMsg);
  }

  // ---- live XAUUSD (GC=F) auto-fetch & #5 Rule scanner (5m / 1m) ----
  const xauCache = new Map();
  async function fetchXauusdLive(tf = '5m', force = false, signal) {
    const cleanTf = tf === '1m' ? '1m' : '5m';
    const range = cleanTf === '1m' ? '5d' : '60d';
    const cacheKey = `XAU|${cleanTf}`;
    const now = Date.now();
    const hit = xauCache.get(cacheKey);
    if (!force && hit && now - hit.at < 60000) return { ...hit.payload, cached: true };
    const hosts = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
    let lastStatus = 502, lastMsg = 'Gold live data unavailable.';
    for (const host of hosts) {
      const url = `${host}/v8/finance/chart/GC%3DF?interval=${cleanTf}&range=${range}&events=div%2Csplits`;
      try {
        const res = await fetch(url, { headers: { 'User-Agent': ua, Accept: 'application/json' }, signal: AbortSignal.any([AbortSignal.timeout(12000), ...(signal ? [signal] : [])]) });
        if (!res.ok) { lastStatus = res.status === 429 ? 429 : 502; lastMsg = `Yahoo HTTP ${res.status}`; continue; }
        const json = await res.json();
        const r0 = json?.chart?.result?.[0], ts = r0?.timestamp, q = r0?.indicators?.quote?.[0];
        if (!r0 || !Array.isArray(ts) || !q) { lastStatus = 502; lastMsg = 'Empty gold response.'; continue; }
        const bars = [];
        for (let i = 0; i < ts.length; i++) {
          const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
          if (o == null || h == null || l == null || c == null) continue;
          const no = Number(o), nh = Number(h), nl = Number(l), nc = Number(c);
          if (!Number.isFinite(no) || !Number.isFinite(nh) || !Number.isFinite(nl) || !Number.isFinite(nc)) continue;
          bars.push({ ts: Number(ts[i]), dt: new Date(Number(ts[i]) * 1000), o: no, h: nh, l: nl, c: nc });
        }
        if (bars.length < 210) { lastStatus = 502; lastMsg = 'Not enough candles for EMA-200.'; continue; }
        const closes = bars.map(b => b.c), ema50 = calcEMA(closes, 50), ema200 = calcEMA(closes, 200);
        let wins = 0, losses = 0, lastSignal = null;
        for (let i = 202; i < bars.length; i++) {
          const d = bars[i].dt, dow = d.getUTCDay();
          if (dow === 0 || dow === 6 || d.getUTCHours() !== 10) continue;
          const rng = Math.max(bars[i].h - bars[i].l, 1e-6), bodyPct = (Math.abs(bars[i].c - bars[i].o) / rng) * 100;
          if (bodyPct < 60) continue;
          let hi20 = -Infinity, lo20 = Infinity;
          for (let k = i - 20; k < i; k++) { if (bars[k].h > hi20) hi20 = bars[k].h; if (bars[k].l < lo20) lo20 = bars[k].l; }
          const isBuy = bars[i].c > hi20 && bars[i].c > ema50[i] && ema50[i] > ema200[i];
          const isSell = bars[i].c < lo20 && bars[i].c < ema50[i] && ema50[i] < ema200[i];
          if (!isBuy && !isSell) continue;
          const entry = bars[i].c, risk = Math.max(rng, entry * 0.0005), sl = isBuy ? entry - risk : entry + risk, tgt = isBuy ? entry + risk * 0.50 : entry - risk * 0.50;
          let outcome = 'OPEN';
          for (let j = i + 1; j < Math.min(bars.length, i + 60); j++) {
            if (isBuy) { if (bars[j].h >= tgt) { wins++; outcome = 'WIN'; break; } if (bars[j].l <= sl) { losses++; outcome = 'SL'; break; } }
            else { if (bars[j].l <= tgt) { wins++; outcome = 'WIN'; break; } if (bars[j].h >= sl) { losses++; outcome = 'SL'; break; } }
          }
          lastSignal = { timeUTC: bars[i].dt.toISOString().slice(0, 16).replace('T', ' '), side: isBuy ? 'BUY' : 'SELL', entry: +entry.toFixed(2), sl: +sl.toFixed(2), target: +tgt.toFixed(2), bodyPct: +bodyPct.toFixed(1), outcome };
        }
        const lastBar = bars[bars.length - 1], total = wins + losses;
        const payload = { symbol: 'GC=F (Gold / XAUUSD proxy)', tf: cleanTf, range, candlesCount: bars.length, latestTimeUTC: lastBar.dt.toISOString().slice(0, 16).replace('T', ' '), latestPrice: +lastBar.c.toFixed(2), updatedAtIST: istString(now), recentTrades: total, wins, losses, winRate: total ? +((wins / total) * 100).toFixed(1) : 0, lastSignal, cached: false, provider: 'Yahoo Finance GC=F (auto-fetch)' };
        xauCache.set(cacheKey, { at: now, payload });
        return payload;
      } catch (e) {
        if (signal?.aborted) throw fail(499, 'Cancelled');
        lastStatus = 502; lastMsg = e?.name === 'TimeoutError' ? 'Timeout' : (e?.message || 'Fetch error');
      }
    }
    throw fail(lastStatus, lastMsg);
  }

  // ============================================================================
  // 24x7 ALERT ENGINE (Upstash Redis REST + rules.json + Telegram commands)
  // ============================================================================
  const useRedis = !!(cfg.redisUrl && cfg.redisToken);
  let redisWrite = useRedis;
  let lastRedisWarnAt = 0;
  let lastScanIST = '';
  const memDedup = new Set();
  async function warnRedisWriteFail(cmd, err) {
    redisWrite = false;
    const msg = `Redis ${cmd} write failed: ${err}`;
    console.error(msg);
    const now = Date.now();
    if (now - lastRedisWarnAt >= 3600000) {
      lastRedisWarnAt = now;
      sendTG(`⚠️ Legend Pro: Redis write fail (${cmd}: ${err}). In-memory dedup fallback active.\nTime: ${istString(now)} IST`).catch(() => {});
    }
  }
  async function redisRaw(args) {
    try {
      const res = await fetch(cfg.redisUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.redisToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      const j = await res.json();
      if (j.error) return { ok: false, error: j.error };
      return { ok: true, result: j.result };
    } catch (e) { return { ok: false, error: e?.message || 'network error' }; }
  }
  async function redisCmd(args) {
    if (!useRedis) return null;
    const r = await redisRaw(args);
    if (!r.ok) {
      if (args[0] === 'SET') await warnRedisWriteFail(args[0], r.error);
      else console.error(`Redis ${args[0]} failed: ${r.error}`);
    } else if (args[0] === 'SET') {
      redisWrite = true;
    }
    return r.ok ? r.result : null;
  }

  const STATE_KEY = 'legend_pro:state:v1';
  const state = {
    serial: 0,
    paused: false,
    enabledStrategies: { A: true, B: true, C: true, D: true, E: true, F: true },
    openTrades: [],
    closedTrades: [],
    cooldowns: {},
    dailySLCount: {},
    tgOffset: 0,
    outbox: [],
    lastHeartbeatDay: '',
    lastDailySummaryDay: '',
    feedStale: false,
  };
  let rulesData = { valid: false, rules: [], note: 'Not loaded' };
  let lastCandleByAsset = {};
  let serverTimeOffsetMs = 0;
  let scanning = false;

  let stateReady = !useRedis, restoredState = false;
  async function saveState() {
    if (!useRedis || !stateReady) return;
    await redisCmd(['SET', STATE_KEY, JSON.stringify(state)]);
  }
  async function loadState() {
    if (stateReady) return true;
    const r = await redisRaw(['GET', STATE_KEY]);
    if (!r.ok) { console.error(`State read failed: ${r.error}`); return false; }
    if (r.result) {
      try { Object.assign(state, JSON.parse(r.result)); restoredState = true; }
      catch { console.error('Stored state is corrupt; not overwriting it.'); return false; }
    }
    state.outbox ||= [];
    state.lastHeartbeatDay ||= '';
    state.lastDailySummaryDay ||= '';
    state.feedStale = !!state.feedStale;
    stateReady = true;
    return true;
  }
  async function loadRules() {
    try {
      const raw = await readFile(cfg.rulesFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed.rules)) throw new Error('rules array missing');
      rulesData = { valid: true, rules: parsed.rules, updatedAt: parsed.updatedAt || 'unknown' };
    } catch (e) {
      rulesData = { valid: false, rules: [], note: e?.message || 'rules.json missing or invalid' };
    }
  }

  async function sendTG(text) {
    if (!cfg.tgToken || !cfg.tgChatId) return false;
    const str = String(text);
    const chunks = [];
    for (let i = 0; i < str.length; i += 3900) chunks.push(str.slice(i, i + 3900));
    let ok = true;
    for (const chunk of chunks) {
      try {
        const res = await fetch(`https://api.telegram.org/bot${cfg.tgToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: cfg.tgChatId, text: chunk }),
          signal: AbortSignal.timeout(8000),
        });
        if (res.status === 429) {
          const j = await res.json().catch(() => ({}));
          const waitSec = Number(j?.parameters?.retry_after || 2);
          await new Promise(r => setTimeout(r, Math.min(waitSec, 15) * 1000));
          ok = false;
        } else if (!res.ok) ok = false;
      } catch { ok = false; }
    }
    return ok;
  }

  async function notify(text) {
    state.outbox.push(String(text));
    if (state.outbox.length > 50) state.outbox.shift();
    await saveState();
    await flushOutbox();
  }
  let flushing = false;
  async function flushOutbox() {
    if (flushing) return;
    flushing = true;
    try {
      while (state.outbox.length) {
        const text = state.outbox[0];
        if (!(await sendTG(text))) break;
        if (state.outbox[0] === text) state.outbox.shift();
        await saveState();
      }
    } finally { flushing = false; }
  }

  async function syncBinanceTime() {
    try {
      const res = await fetch('https://data-api.binance.vision/api/v3/time', { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return;
      const j = await res.json();
      if (j?.serverTime) serverTimeOffsetMs = Number(j.serverTime) - Date.now();
    } catch {}
  }
  const nowServer = () => Date.now() + serverTimeOffsetMs;

  async function fetchBinanceKlines(pair, tf, limit = 1000, startTime) {
    for (const h of ['https://data-api.binance.vision', 'https://api.binance.com']) {
      try {
        const res = await fetch(`${h}/api/v3/klines?symbol=${pair}&interval=${tf}&limit=${limit}${startTime ? `&startTime=${startTime}` : ''}`, { signal: AbortSignal.timeout(9000) });
        if (!res.ok) continue;
        const rows = await res.json();
        if (!Array.isArray(rows) || !rows.length) continue;
        const srvNow = nowServer();
        const bars = rows.map(r => ({
          openTs: Number(r[0]), o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]), v: Number(r[5]), closeTs: Number(r[6]),
        }));
        return { bars, closed: bars.filter(b => b.closeTs < srvNow) };
      } catch {}
    }
    return null;
  }

  const isWeekendIST = ms => {
    const day = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short' }).format(new Date(ms));
    return day === 'Sat' || day === 'Sun';
  };
  const dateKeyIST = ms => new Date(ms + IST).toISOString().slice(0, 10);

  function liveStatsText(strategyId, sym, tf) {
    const matched = state.closedTrades.filter(t => t.strategyId === strategyId && t.sym === sym && t.tf === tf);
    const total = matched.length;
    if (!total) return 'Live: 0 trades';
    const w1 = matched.filter(t => t.t1Hit || t.hitT1 || t.outcome === 'T2').length;
    const w2 = matched.filter(t => t.outcome === 'T2').length;
    return `Live 1:0.50: ${((w1 / total) * 100).toFixed(1)}% (${w1}/${total}) | 1:1: ${((w2 / total) * 100).toFixed(1)}% (${w2}/${total})`;
  }

  async function maybeSendScheduledReports(now) {
    const istNow = new Date(now + IST);
    const dayStr = istNow.toISOString().slice(0, 10);
    const hh = istNow.getUTCHours();

    if (hh >= 9 && state.lastHeartbeatDay !== dayStr) {
      state.lastHeartbeatDay = dayStr;
      await notify(`💓 9 AM IST Heartbeat — Legend Pro\nMode: ${cfg.paperMode ? 'PAPER' : 'LIVE'} | Paused: ${state.paused}\nRules: ${rulesData.valid ? rulesData.rules.length : 0} (${rulesData.valid && !rulesData.rules.length ? '⚠️ 0 rules: koi alert nahi aayega\n' : ''}80% Gate Pass: ${rulesData.rules.filter(r => r.verified === true).length})\nOpen Trades: ${state.openTrades.length} | Outbox: ${state.outbox.length}\nTime: ${istString(now)} IST`);
    }

    const prevDayDate = new Date(now + IST - DAY).toISOString().slice(0, 10);
    if (hh >= 9 && state.lastDailySummaryDay !== prevDayDate && state.closedTrades.some(t => t.exitTs && dateKeyIST(t.exitTs) === prevDayDate)) {
      const dayTrades = state.closedTrades.filter(t => t.exitTs && dateKeyIST(t.exitTs) === prevDayDate);
      const t2 = dayTrades.filter(t => t.outcome === 'T2').length;
      const ctc = dayTrades.filter(t => t.outcome === 'CTC').length;
      const sl = dayTrades.filter(t => t.outcome === 'SL').length;
      const exp = dayTrades.filter(t => t.outcome === 'EXPIRED').length;
      const t1 = dayTrades.filter(t => t.t1Hit || t.hitT1 || t.outcome === 'T2').length;
      state.lastDailySummaryDay = prevDayDate;
      await notify(`📊 Daily Summary (${prevDayDate} IST)\nClosed: ${dayTrades.length} | T1(1:0.50): ${t1} | T2(1:1): ${t2} | CTC: ${ctc} | SL: ${sl} | Expired: ${exp}`);
    }
  }

  async function trackOpenTrades1m() {
    for (const t of [...state.openTrades]) {
      const meta = ALERT_ASSETS[t.sym];
      if (!meta) continue;
      const deadline = t.entryCloseTs + (TF_MS[t.tf] || 60000) * 100;
      let from = (t.lastCheckedTs || t.entryCloseTs) + 1;
      let lastClose = t.lastClose ?? t.entry;
      for (let page = 0; page < 50 && state.openTrades.includes(t); page++) {
        const data = await fetchBinanceKlines(meta.pair, '1m', 1000, from);
        if (!data) break;
        for (const b of data.bars) {
          if (b.openTs >= deadline) { await closeTrade(t, 'EXPIRED', lastClose, deadline); break; }
          const buy = t.side === 'BUY';
          const hitSL = buy ? b.l <= t.sl : b.h >= t.sl;
          const hitT1 = buy ? b.h >= t.t1 : b.l <= t.t1;
          const hitT2 = buy ? b.h >= t.t2 : b.l <= t.t2;
          const at = Math.min(b.closeTs, nowServer());
          const ctcOn = t.ctcAfterT1 === true;
          if (hitSL) { await closeTrade(t, t.t1Hit && ctcOn ? 'CTC' : 'SL', t.sl, at); break; }
          if (!t.t1Hit && hitT1) {
            t.t1Hit = true;
            if (ctcOn) t.sl = t.entry;
            await notify(`🎯 T1 (1:0.50) HIT — Serial #${t.id}\n${meta.label} (${t.tf.toUpperCase()}) | ${t.side}\nPrice: $${t.t1.toFixed(meta.decimals)}\n${ctcOn ? '🛡️ SL moved to CTC (Entry)' : 'SL unchanged'}: $${t.sl.toFixed(meta.decimals)}\nHolding for T2: $${t.t2.toFixed(meta.decimals)}.\nTime: ${istString(at)} IST`);
          }
          if (hitT2) { await closeTrade(t, 'T2', t.t2, at); break; }
          if (b.closeTs < nowServer()) { t.lastCheckedTs = b.closeTs; t.lastClose = lastClose = b.c; }
        }
        if (data.bars.length < 1000) break;
        from = data.bars[data.bars.length - 1].closeTs + 1;
      }
      if (state.openTrades.includes(t)) await saveState();
    }
  }

  async function closeTrade(t, outcome, exitPrice, atTs) {
    const idx = state.openTrades.indexOf(t);
    if (idx === -1) return;
    state.openTrades.splice(idx, 1);
    const now = atTs ?? nowServer();
    t.outcome = outcome; t.exit = exitPrice; t.exitTs = now;
    const dir = t.side === 'BUY' ? 1 : -1;
    const costPct = ALERT_ASSETS[t.sym]?.roundTripCostPct ?? 0.15;
    const rawPct = t.entry ? (dir * (exitPrice - t.entry) / t.entry) * 100 : 0;
    t.netRetPct = +(rawPct - costPct).toFixed(2);
    t.pnlR = outcome === 'T2'
      ? 1
      : (outcome === 'CTC'
        ? 0
        : (outcome === 'SL'
          ? -1
          : +(rawPct / Math.max(((t.risk || 0) / Math.max(t.entry || 1, 1e-9)) * 100, 1e-9)).toFixed(2)));
    state.closedTrades.unshift(t);
    if (state.closedTrades.length > 200) state.closedTrades.pop();
    state.cooldowns[t.sym] = now + 30 * 60000;
    if (outcome === 'SL') {
      const k = `${dateKeyIST(now)}:${t.sym}`;
      state.dailySLCount[k] = (state.dailySLCount[k] || 0) + 1;
    }
    await saveState();
    const meta = ALERT_ASSETS[t.sym];
    const icon = outcome === 'SL' ? '❌' : (outcome === 'CTC' ? '🛡️' : (outcome === 'T2' ? '✅' : '⏳'));
    const title = outcome === 'SL' ? 'SL HIT' : (outcome === 'CTC' ? 'CTC HIT (after T1)' : (outcome === 'T2' ? 'TARGET HIT (SUCCESS)' : 'EXPIRED (100 candles)'));
    await notify(`${icon} ${title} — Serial #${t.id}\nStrategy: ${STRATEGY_META[t.strategyId]?.name || t.strategyId}\nAsset: ${meta?.label || t.sym} (${t.tf.toUpperCase()}) · ${t.side === 'BUY' ? 'BUY / CALL' : 'SELL / PUT'}\nEntry: $${t.entry.toFixed(meta?.decimals ?? 2)}\nExit: $${exitPrice.toFixed(meta?.decimals ?? 2)}\nTime: ${istString(now)} IST`);
  }

  async function scanEngine() {
    if (scanning) return;
    scanning = true;
    try {
      if (!(await loadState())) return;
      await flushOutbox();
      await syncBinanceTime();
      const now = nowServer();
      lastScanIST = istString(now);
      await maybeSendScheduledReports(now);
      await trackOpenTrades1m();
      if (state.paused || !rulesData.valid || !rulesData.rules.length) return;

      const news = checkNewsBlackout(now, 30);
      if (news.blocked) return;

      const assets = isWeekendIST(now) ? ['BTCUSD', 'ETHUSD'] : ['XAUUSD', 'BTCUSD', 'ETHUSD'];
      const candidates = [];
      let fetchedAny = false;

      for (const sym of assets) {
        const meta = ALERT_ASSETS[sym];
        const slToday = state.dailySLCount[`${dateKeyIST(now)}:${sym}`] || 0;
        if (slToday >= 3) continue;
        if (state.openTrades.some(t => t.sym === sym)) continue;
        if ((state.cooldowns[sym] || 0) > now) continue;

        for (const tf of ALERT_TIMEFRAMES) {
          const matchingRules = rulesData.rules.filter(r => r.sym === sym && r.tf === tf && state.enabledStrategies[r.strategyId] !== false && (!cfg.onlyVerified || r.verified === true));
          if (!matchingRules.length) continue;

          const data = await fetchBinanceKlines(meta.pair, tf, 1500);
          if (!data || data.closed.length < 70) continue;
          fetchedAny = true;
          const closed = data.closed;
          lastCandleByAsset[sym] = closed[closed.length - 1].closeTs;
          const ind = buildIndicators(closed);
          const k = closed.length - 1;
          const sigBar = closed[k];

          for (const rule of matchingRules) {
            const sig = evaluateSignal(closed, k, ind, rule.strategyId, meta.roundTripCostPct, rule.filter);
            if (!sig.ok) continue;
            const livePrice = data.bars[data.bars.length - 1]?.c ?? sig.entry;
            if (Math.abs(livePrice - sig.entry) > sig.atr * 0.25) continue;

            const dedupKey = `legend_pro:dedup:${sym}:${rule.strategyId}:${tf}:${sigBar.closeTs}`;
            if (useRedis) {
              const r = await redisRaw(['SET', dedupKey, '1', 'NX', 'EX', String(7 * 86400)]);
              if (!r.ok) {
                await warnRedisWriteFail('SET', r.error);
                if (memDedup.has(dedupKey)) continue;
                memDedup.add(dedupKey);
                if (memDedup.size > 5000) memDedup.delete(memDedup.values().next().value);
              } else {
                redisWrite = true;
                if (r.result !== 'OK') continue;
              }
            } else {
              if (memDedup.has(dedupKey)) continue;
              memDedup.add(dedupKey);
              if (memDedup.size > 5000) memDedup.delete(memDedup.values().next().value);
            }
            candidates.push({ sym, tf, rule, sig, sigBar, meta });
          }
        }
      }

      if (!fetchedAny && !state.feedStale) {
        state.feedStale = true;
        await notify(`⚠️ Stale Data Alert: Binance klines unreachable at ${istString(now)} IST.`);
      } else if (fetchedAny && state.feedStale) {
        state.feedStale = false;
        await notify(`✅ Recovery Alert: Binance klines restored at ${istString(now)} IST.`);
      }

      if (!candidates.length) return;
      candidates.sort((a, b) => (Number(b.rule.verified === true) - Number(a.rule.verified === true)) || ((b.rule.wilsonT1 || 0) - (a.rule.wilsonT1 || 0)) || (b.rule.pctT2 - a.rule.pctT2) || (b.rule.pctT1 - a.rule.pctT1) || (b.rule.total - a.rule.total));
      for (const c of candidates) {
        if (state.openTrades.some(t => t.sym === c.sym)) continue;
        if ((c.sym === 'BTCUSD' || c.sym === 'ETHUSD') && state.openTrades.some(t => (t.sym === 'BTCUSD' || t.sym === 'ETHUSD') && t.side === c.sig.side)) continue;

        const first = await fetchBinanceKlines(c.meta.pair, '1m', 1, c.sigBar.closeTs + 1);
        const liveEntry = first?.bars?.[0]?.o;
        if (Number.isFinite(liveEntry)) {
          const dir = c.sig.side === 'BUY' ? 1 : -1, r = c.sig.risk;
          c.sig = { ...c.sig, entry: liveEntry, sl: liveEntry - dir * r, t1: liveEntry + dir * r * 0.5, t2: liveEntry + dir * r };
        }
        state.serial++;
        const slDist = Math.abs(c.sig.entry - c.sig.sl);
        const slPct = (slDist / c.sig.entry) * 100;
        const trade = {
          id: state.serial, sym: c.sym, tf: c.tf, strategyId: c.rule.strategyId, side: c.sig.side,
          entry: c.sig.entry, sl: c.sig.sl, t1: c.sig.t1, t2: c.sig.t2, risk: c.sig.risk,
          initialSl: c.sig.sl, ctcAfterT1: c.rule.ctcAfterT1 === true,
          entryCloseTs: c.sigBar.closeTs, t1Hit: false, sent: false, logic: c.sig.logic,
        };
        state.openTrades.push(trade);
        await saveState();

        const d = c.meta.decimals;
        const tag = cfg.paperMode ? '[PAPER TRADE] ' : '';
        const msg = `${tag}${c.sig.side === 'BUY' ? '🟢' : '🔴'} Serial #${trade.id} | ${c.sig.side === 'BUY' ? 'BUY / CALL' : 'SELL / PUT'} — ${c.meta.label} (${c.tf.toUpperCase()})\n`
          + `Strategy: ${STRATEGY_META[c.rule.strategyId]?.name || c.rule.strategyId}\n`
          + (c.rule.verified === true ? '✅ 80% GATE: PASS\n' : '⚠️ 80% GATE: FAIL — observation only, real money mat lagana\n')
          + `Filter: ${c.rule.filter || 'none'}${c.rule.test?.total ? ` | Recent unseen data 1:0.50: ${c.rule.test.pctT1}% 1:1: ${c.rule.test.pctT2}% (${c.rule.test.total} trades)` : ''}\n`
          + (c.rule.lowSample ? '[LOW SAMPLE]\n' : '')
          + `CTC after T1: ${c.rule.ctcAfterT1 === true ? 'ON' : 'OFF'}\n`
          + `Entry (first 1m after closed candle): $${trade.entry.toFixed(d)}\n`
          + `SL: $${trade.sl.toFixed(d)} (${slDist.toFixed(d)} pts / ${slPct.toFixed(2)}%)\n`
          + `Target 1:0.50: $${trade.t1.toFixed(d)} (T1->CTC) | Backtest: ${c.rule.pctT1.toFixed(1)}% (${c.rule.winsT1}/${c.rule.total})\n`
          + `Target 1:1: $${trade.t2.toFixed(d)} | Backtest: ${c.rule.pctT2.toFixed(1)}% (${c.rule.winsT2}/${c.rule.total})\n`
          + `Backtest Depth: ${c.rule.candlesCount} candles${c.rule.startDate ? ` (${c.rule.startDate} se ${c.rule.endDate})` : ''}\n`
          + `${liveStatsText(c.rule.strategyId, c.sym, c.tf)}\n`
          + `Logic: ${c.sig.logic}\n`
          + `Time: ${istString(c.sigBar.closeTs)} IST`;
        trade.sent = true;
        await notify(msg);
      }
    } finally { scanning = false; }
  }

  async function pollTelegramCommands() {
    if (!cfg.tgToken || !cfg.tgChatId) return;
    if (!(await loadState())) return;
    try {
      const res = await fetch(`https://api.telegram.org/bot${cfg.tgToken}/getUpdates?offset=${state.tgOffset}&timeout=1`, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) return;
      const j = await res.json();
      let gotUpdate = false;
      for (const u of (j.result || [])) {
        state.tgOffset = u.update_id + 1;
        gotUpdate = true;
        const msg = u.message;
        if (!msg || String(msg.chat?.id) !== cfg.tgChatId) continue;
        const text = String(msg.text || '').trim();
        const [cmd, arg1, arg2, arg3] = text.split(/\s+/);
        if (cmd === '/status') {
          await sendTG(`Legend Pro Status\nMode: ${cfg.paperMode ? 'PAPER' : 'LIVE'}\nPaused: ${state.paused}\nRedis: ${useRedis ? 'Connected' : 'RAM only'}\nRules: ${rulesData.valid ? `${rulesData.rules.length} active` : `INVALID (${rulesData.note})`}\n${rulesData.valid && !rulesData.rules.length ? '⚠️ 0 rules: koi alert nahi aayega\n' : ''}80% Gate Pass: ${rulesData.rules.filter(r => r.verified === true).length}\nOnly Verified: ${cfg.onlyVerified}\nCTC on T1: ${rulesData.rules.some(r => r.ctcAfterT1 === true) ? 'MIXED/ON' : 'OFF (per-rule)'}\nPending Messages: ${state.outbox.length}\nOpen Trades: ${state.openTrades.length}\nSerial #: ${state.serial}`);
        } else if (cmd === '/open') {
          await sendTG(state.openTrades.length ? state.openTrades.map(t => `#${t.id} ${t.sym} ${t.tf} ${t.side} ${t.strategyId} @ $${t.entry} (SL: $${t.sl}${t.t1Hit ? ' CTC' : ''})`).join('\n') : 'No open trades.');
        } else if (cmd === '/pause') {
          state.paused = true; await saveState(); await sendTG('Engine PAUSED.');
        } else if (cmd === '/resume') {
          state.paused = false; await saveState(); await sendTG('Engine RESUMED.');
        } else if (cmd === '/on' && arg1 && STRATEGY_META[arg1.toUpperCase()]) {
          state.enabledStrategies[arg1.toUpperCase()] = true; await saveState(); await sendTG(`Strategy ${arg1.toUpperCase()} enabled.`);
        } else if (cmd === '/off' && arg1 && STRATEGY_META[arg1.toUpperCase()]) {
          state.enabledStrategies[arg1.toUpperCase()] = false; await saveState(); await sendTG(`Strategy ${arg1.toUpperCase()} disabled.`);
        } else if (cmd === '/trade' && arg1) {
          const id = Number(arg1);
          const t = state.openTrades.find(x => x.id === id) || state.closedTrades.find(x => x.id === id);
          await sendTG(t ? JSON.stringify(t, null, 2) : `Trade #${id} not found.`);
        } else if (cmd === '/why') {
          const id = Number(arg1);
          const t = state.openTrades.find(x => x.id === id) || state.closedTrades.find(x => x.id === id) || state.closedTrades[0] || state.openTrades[0];
          if (!t) { await sendTG('No trade found to explain.'); continue; }
          const r = rulesData.rules.find(x => x.sym === t.sym && x.tf === t.tf && x.strategyId === t.strategyId);
          await sendTG(`Why #${t.id} (${t.sym} ${t.tf} ${t.side} ${t.strategyId})\nLogic: ${t.logic || 'n/a'}\nFilter: ${r?.filter || 'none'}\nGate: ${r?.verified ? 'PASS' : `FAIL (${(r?.gateFails || []).join(', ') || 'not in rules'})`}\nCooldown: 30m | Daily SL Cap: 3 | BTC/ETH Lock: active | CTC on T1: ${t.ctcAfterT1 ?? r?.ctcAfterT1 ? 'ON' : 'OFF'}`);
        } else if (cmd === '/backtest') {
          const sym = (arg1 || 'XAUUSD').toUpperCase();
          const tf = (arg2 || '4h').toLowerCase();
          const strat = (arg3 || 'A').toUpperCase();
          const meta = ALERT_ASSETS[sym];
          if (!meta || !STRATEGY_META[strat]) { await sendTG('Usage: /backtest XAUUSD 4h A'); continue; }
          const rule = rulesData.rules.find(r => r.sym === sym && r.tf === tf && r.strategyId === strat);
          if (!rule) { await sendTG(`No saved research rule for ${sym} ${tf} ${strat}.`); continue; }
          await sendTG(`Research ${sym} ${tf} ${strat} (filter=${rule.filter || 'none'}, CTC ${rule.ctcAfterT1 ? 'ON' : 'OFF'})${rule.lowSample ? ' [LOW SAMPLE]' : ''}\n${rule.startDate} se ${rule.endDate}\nTrades: ${rule.total} | 1:0.50: ${rule.pctT1}% | 1:1: ${rule.pctT2}%\nUnseen test: ${rule.test?.total ?? 0} trades | ${rule.test?.pctT1 ?? '-'}% / ${rule.test?.pctT2 ?? '-'}%\nAvg net R: ${rule.avgNetR ?? '-'} | Profit factor: ${rule.profitFactor ?? '-'} | Max losing streak: ${rule.maxLosingStreak ?? '-'}\n80% gate: ${rule.verified ? 'PASS' : 'FAIL'}`);
        } else if (cmd === '/stats') {
          const tot = state.closedTrades.length;
          const w1 = state.closedTrades.filter(t => t.t1Hit || t.hitT1 || t.outcome === 'T2').length;
          const w2 = state.closedTrades.filter(t => t.outcome === 'T2').length;
          const ctc = state.closedTrades.filter(t => t.outcome === 'CTC').length;
          await sendTG(`Live Stats (${tot} closed)\n1:0.50: ${tot ? ((w1 / tot) * 100).toFixed(1) : 0}% (${w1}/${tot})\n1:1: ${tot ? ((w2 / tot) * 100).toFixed(1) : 0}% (${w2}/${tot}) | CTC: ${ctc}`);
        }
      }
      if (gotUpdate) await saveState();
    } catch {}
  }

  let tgTimer = null, cmdTimer = null;
  async function startEngine() {
    await loadRules();
    if (!(await loadState())) console.error('Warning: Redis state read failed. Scanning is on hold until it works.');
    const news = checkNewsBlackout(Date.now(), 30);
    if (!useRedis) await sendTG('Warning: UPSTASH_REDIS_REST_URL/TOKEN missing. Running in RAM only (state resets on restart).');
    if (!rulesData.valid) await sendTG(`Warning: rules.json missing or invalid (${rulesData.note}). Server running, NO signals will be sent.`);
    if (rulesData.valid && !rulesData.rules.length) await sendTG('⚠️ Warning: rules.json mein 0 rules hain. Koi signal nahi aayega.');
    if (!news.hasFuture) await sendTG('Warning: NEWS_BLACKOUT_EVENTS has no future CPI/NFP/FOMC dates left.');
    if (restoredState) console.log(`Engine restarted. Restored Serial #${state.serial}, ${state.openTrades.length} open trade(s).`);
    tgTimer = setInterval(() => { scanEngine().catch(() => {}); }, 60000);
    tgTimer.unref?.();
    cmdTimer = setInterval(() => { pollTelegramCommands().catch(() => {}); }, 5000);
    cmdTimer.unref?.();
  }

  // ---- history ----
  async function candles(exchange, token, tf, from, to, signal) {
    const spec = INTERVALS[tf];
    if (!spec || !['NSE', 'BSE'].includes(exchange) || !/^\d{1,10}$/.test(token) || !/^\d{4}-\d\d-\d\d$/.test(from) || !/^\d{4}-\d\d-\d\d$/.test(to) || from > to) throw fail(400, 'Bad history request.');
    const [interval, span] = spec, rows = new Map();
    const start = Date.parse(from + 'T00:00:00Z');
    let end = Date.parse(to + 'T00:00:00Z'), empty = 0, requests = 0;
    const fmt = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
    let until = fmt(end + (15 * 60 + 30) * 60000);
    while (end >= start && requests < 120) {
      const a = Math.max(start, end - (span - 1) * DAY);
      const data = await queued(() => angel('/rest/secure/angelbroking/historical/v1/getCandleData', { exchange, symboltoken: token, interval, fromdate: fmt(a + (9 * 60) * 60000), todate: until }, { signal })) || [];
      requests++;
      let first = null;
      for (const r of data) { const t = String(r[0]); first ??= t; rows.set(t, r.slice(0, 6)); }
      if (data.length >= 500 && first && Date.parse(first.slice(0, 10) + 'T00:00:00Z') > a + 5 * DAY) {
        const prevEnd = Date.parse(first.slice(0, 16) + ':00Z') - 60000;
        end = Date.parse(first.slice(0, 10) + 'T00:00:00Z'); until = fmt(prevEnd); continue;
      }
      empty = data.length ? 0 : empty + 1;
      if (empty >= 2) break;
      end = a - DAY; until = fmt(end + (15 * 60 + 30) * 60000);
    }
    return { candles: [...rows.keys()].sort().map(k => rows.get(k)), truncated: requests >= 120 };
  }

  // ---- live feed ----
  const feed = {
    ws: null, clients: new Set(), ping: null, retry: null, delay: 1000, lastPong: 0, state: 'idle',
    send(c, event, data) { c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); },
    status(state) { this.state = state; for (const c of this.clients) this.send(c, 'status', { state }); },
    subscribe(action, c) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ correlationID: 'legend_pro', action, params: { mode: 2, tokenList: [{ exchangeType: c.exchange === 'BSE' ? 3 : 1, tokens: [c.token] }] } })); },
    add(c) { if (this.clients.size >= 10) return false; this.clients.add(c); if (this.ws?.readyState === 1) { this.subscribe(1, c); this.send(c, 'status', { state: 'connected' }); } else { this.send(c, 'status', { state: 'connecting' }); this.open(); } return true; },
    remove(c) { this.clients.delete(c); if (![...this.clients].some(x => x.token === c.token && x.exchange === c.exchange)) this.subscribe(0, c); if (!this.clients.size) this.close(); },
    open() {
      if (this.ws || !this.clients.size) return;
      clearTimeout(this.retry);
      if (!active()) return this.status('expired');
      const ws = this.ws = new WebSocket(cfg.ws, { headers: { Authorization: 'Bearer ' + session.jwt, 'x-api-key': cfg.apiKey, 'x-client-code': cfg.clientCode, 'x-feed-token': session.feed } });
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        this.delay = 1000; this.lastPong = Date.now();
        for (const c of this.clients) this.subscribe(1, c);
        this.status('connected');
        this.ping = setInterval(() => { if (Date.now() - this.lastPong > 35000) return ws.close(); try { ws.send('ping'); } catch {} }, 10000);
      };
      ws.onmessage = e => {
        this.lastPong = Date.now();
        if (typeof e.data === 'string') return;
        const t = parseTick(e.data);
        if (t) for (const c of this.clients) if (c.token === t.token && (c.exchange === 'BSE' ? 3 : 1) === t.exchangeType) this.send(c, 'tick', t);
      };
      ws.onerror = () => {};
      ws.onclose = () => {
        if (this.ws !== ws) return;
        clearInterval(this.ping); this.ws = null;
        if (!this.clients.size) return;
        this.status('reconnecting');
        this.retry = setTimeout(() => this.open(), this.delay);
        this.delay = Math.min(this.delay * 2, 30000);
      };
    },
    close(state) { clearInterval(this.ping); clearTimeout(this.retry); const ws = this.ws; this.ws = null; ws?.close(); if (state) this.status(state); },
  };

  // ---- HTTP ----
  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  const redirect = (res, to) => { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); res.end(); };
  const body = req => new Promise((ok, no) => { let s = ''; req.on('data', d => { s += d; if (s.length > 200000) { req.destroy(); no(fail(413, 'Too large')); } }); req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { no(fail(400, 'Bad JSON')); } }); });
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.csv': 'text/csv; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json' };
  async function serveStatic(res, path) {
    let rel = path === '/' ? '/index.html' : path;
    if (rel.endsWith('/')) rel += 'index.html';
    const file = normalize(rel);
    try {
      let full = join(cfg.appDir, file);
      const root = join(cfg.appDir, '/');
      if (!full.startsWith(root)) throw 0;
      let st = await stat(full);
      if (st.isDirectory()) {
        if (!path.endsWith('/')) { if (path.startsWith('//')) throw 0; return redirect(res, path + '/'); }
        full = join(full, 'index.html'); st = await stat(full);
      }
      if (!st.isFile()) throw 0;
      const ext = extname(full).toLowerCase();
      const isHashed = /-[A-Z0-9]{8}\.js$/.test(full);
      const isFresh = ext === '.html' || ext === '.csv' || ext === '.webmanifest' || /[\\/]sw\.js$/.test(full);
      const hdrs = { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': isHashed ? 'public, max-age=31536000, immutable' : (isFresh ? 'no-cache, must-revalidate' : 'no-cache'), 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'no-referrer' };
      if (isFresh) hdrs['Pragma'] = 'no-cache';
      let data = await readFile(full);
      if (ext === '.html' && /index\.html$/i.test(full)) {
        let html = data.toString('utf8');
        if (!html.includes('/demo-nav.js')) {
          html = html.replace('</body>', '<script src="/demo-nav.js"></script></body>');
          data = Buffer.from(html, 'utf8');
        }
      }
      res.writeHead(200, hdrs); res.end(data);
    } catch { res.writeHead(404); res.end('Not found'); }
  }

  async function route(req, res) {
    await ready;
    const url = new URL(req.url, 'http://x'), path = url.pathname;
    if (path === '/health') return json(res, 200, { ok: true, timeIST: istString(nowServer()), paperMode: cfg.paperMode, rulesValid: rulesData.valid, rulesCount: rulesData.rules.length, openTrades: state.openTrades.length, redis: useRedis, redisWrite, lastScanIST });
    if (!path.startsWith('/api/')) return serveStatic(res, path);
    if (path === '/api/xauusd-live') {
      const cors = btCorsHeaders(req);
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
      if (req.method !== 'GET') { res.writeHead(405, { 'Content-Type': 'application/json', ...cors }); return res.end(JSON.stringify({ error: 'Method not allowed' })); }
      if (!btAllowRate(req)) { res.writeHead(429, { 'Content-Type': 'application/json', ...cors }); return res.end(JSON.stringify({ error: 'Too many requests. Wait a minute.' })); }
      const abort = new AbortController(); res.on('close', () => { if (!res.writableEnded) abort.abort(); });
      try { const data = await fetchXauusdLive(url.searchParams.get('tf') || '5m', url.searchParams.get('refresh') === '1', abort.signal); res.writeHead(200, { 'Content-Type': 'application/json', ...cors }); return res.end(JSON.stringify(data)); }
      catch (e) { if (res.writableEnded || res.headersSent) return res.end(); res.writeHead(e.status || 502, { 'Content-Type': 'application/json', ...cors }); return res.end(JSON.stringify({ error: e.status ? e.message : 'XAUUSD live fetch error.' })); }
    }
    if (path === '/api/backtest-candles') {
      const cors = btCorsHeaders(req);
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
      if (req.method !== 'GET') { res.writeHead(405, { 'Content-Type': 'application/json', ...cors }); return res.end(JSON.stringify({ error: 'Method not allowed' })); }
      if (!btAllowRate(req)) { res.writeHead(429, { 'Content-Type': 'application/json', ...cors }); return res.end(JSON.stringify({ error: 'Too many requests. Wait a minute.' })); }
      const abort = new AbortController(); res.on('close', () => { if (!res.writableEnded) abort.abort(); });
      try { const data = await fetchBacktestCandles(url.searchParams.get('symbol') || '', url.searchParams.get('tf') || '5m', url.searchParams.get('refresh') === '1', abort.signal); res.writeHead(200, { 'Content-Type': 'application/json', ...cors }); return res.end(JSON.stringify(data)); }
      catch (e) { if (res.writableEnded || res.headersSent) return res.end(); res.writeHead(e.status || 502, { 'Content-Type': 'application/json', ...cors }); return res.end(JSON.stringify({ error: e.status ? e.message : 'Backtest candle fetch error.' })); }
    }
    if (req.method === 'POST' && req.headers['x-legend-pro'] !== '1' && req.headers['x-ashraf'] !== '1') throw fail(403, 'Blocked');

    if (path === '/api/status') {
      const u = unlocked(req), a = active();
      return json(res, 200, { server: true, unlocked: u, ...(u ? { configured: configured(), connected: !!a, marketData: publicData, provider: 'Yahoo Finance (unofficial)', expiresAt: a?.expiresAt ?? null, client: a?.client ?? null, expired: !!session && !a, ai: aiProviders().length > 0, feed: feed.state } : {}) });
    }
    if (path === '/api/unlock' && req.method === 'POST') {
      fails = fails.filter(t => Date.now() - t < 900000);
      if (fails.length >= 8) throw fail(429, 'Too many wrong attempts. Wait 15 minutes.');
      if (!same(String((await body(req)).password ?? ''), cfg.password)) { fails.push(Date.now()); throw fail(401, 'Wrong app password.'); }
      const exp = String(Date.now() + 30 * DAY);
      setCookie(res, `${exp}.${sign(exp)}`, 30 * 86400);
      return json(res, 200, { ok: true });
    }
    if (path === '/api/angel/callback') {
      const jwt = url.searchParams.get('auth_token'), feedToken = url.searchParams.get('feed_token');
      if (!unlocked(req) || Date.now() > pendingUntil) return redirect(res, '/#angel=not-started');
      pendingUntil = 0;
      if (!jwt || !feedToken) return redirect(res, '/#angel=failed');
      session = { jwt, feed: feedToken, expiresAt: nextMidnightIST(), client: '' };
      try {
        const profile = await angel('/rest/secure/angelbroking/user/v1/getProfile');
        const client = String(profile?.clientcode ?? '').toUpperCase();
        if (client !== cfg.clientCode) { await drop(); return redirect(res, '/#angel=wrong-account'); }
        session.client = client; feed.close(); await save(); feed.open();
        return redirect(res, '/#angel=connected');
      } catch { await drop(); return redirect(res, '/#angel=failed'); }
    }

    if (!unlocked(req)) throw fail(401, 'Enter your app password first.', 'locked');
    if (path === '/api/forex/paper-trades' && req.method === 'GET') {
      const symFilter = (url.searchParams.get('sym') || '').toUpperCase();
      const page = Math.max(1, Number(url.searchParams.get('page') || 1) || 1);
      const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') || 20) || 20));
      const all = [
        ...state.openTrades.map(t => ({ ...t, status: 'OPEN', pnlR: null, netRetPct: null })),
        ...state.closedTrades.map(t => ({ ...t, status: 'CLOSED' })),
      ].sort((a, b) => (b.id || 0) - (a.id || 0));

      const calcAsset = sym => {
        const list = all.filter(t => t.sym === sym);
        const closed = list.filter(t => t.status === 'CLOSED');
        const wins = closed.filter(t => (t.pnlR ?? 0) > 0).length;
        const losses = closed.filter(t => (t.pnlR ?? 0) < 0).length;
        const totalR = closed.reduce((s, t) => s + Number(t.pnlR ?? (t.outcome === 'T2' ? 1 : t.outcome === 'SL' ? -1 : 0)), 0);
        const totalPct = closed.reduce((s, t) => s + Number(t.netRetPct ?? 0), 0);
        return { sym, open: list.filter(t => t.status === 'OPEN').length, closed: closed.length, wins, losses, totalR: +totalR.toFixed(2), totalPct: +totalPct.toFixed(2) };
      };

      const byAsset = {
        BTCUSD: calcAsset('BTCUSD'),
        XAUUSD: calcAsset('XAUUSD'),
        ETHUSD: calcAsset('ETHUSD'),
      };
      const overall = {
        open: byAsset.BTCUSD.open + byAsset.XAUUSD.open + byAsset.ETHUSD.open,
        closed: byAsset.BTCUSD.closed + byAsset.XAUUSD.closed + byAsset.ETHUSD.closed,
        wins: byAsset.BTCUSD.wins + byAsset.XAUUSD.wins + byAsset.ETHUSD.wins,
        losses: byAsset.BTCUSD.losses + byAsset.XAUUSD.losses + byAsset.ETHUSD.losses,
        totalR: +(byAsset.BTCUSD.totalR + byAsset.XAUUSD.totalR + byAsset.ETHUSD.totalR).toFixed(2),
        totalPct: +(byAsset.BTCUSD.totalPct + byAsset.XAUUSD.totalPct + byAsset.ETHUSD.totalPct).toFixed(2),
      };

      const filtered = symFilter && ALERT_ASSETS[symFilter] ? all.filter(t => t.sym === symFilter) : all;
      const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
      const safePage = Math.min(page, totalPages);
      const trades = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

      return json(res, 200, { ok: true, paperMode: cfg.paperMode, byAsset, overall, page: safePage, pageSize, totalPages, totalTrades: filtered.length, trades });
    }
    if (path === '/api/admin/trades.csv') {
      const rows = ['id,status,sym,tf,strategyId,side,entry,sl,t1,t2,exit,outcome,t1Hit,entryCloseTs,exitTs,initialSl,ctcAfterT1,pnlR,netRetPct'];
      for (const t of state.openTrades) rows.push([t.id, 'OPEN', t.sym, t.tf, t.strategyId, t.side, t.entry, t.sl, t.t1, t.t2, '', '', !!t.t1Hit, t.entryCloseTs || '', '', t.initialSl ?? t.sl, t.ctcAfterT1 === true, '', ''].join(','));
      for (const t of state.closedTrades) rows.push([t.id, 'CLOSED', t.sym, t.tf, t.strategyId, t.side, t.entry, t.sl, t.t1, t.t2, t.exit ?? '', t.outcome ?? '', !!(t.t1Hit || t.hitT1), t.entryCloseTs || '', t.exitTs || '', t.initialSl ?? t.sl, t.ctcAfterT1 === true, t.pnlR ?? '', t.netRetPct ?? ''].join(','));
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="legend-pro-trades.csv"', 'Cache-Control': 'no-store' });
      return res.end(rows.join('\n'));
    }
    if (path === '/api/logout' && req.method === 'POST') { setCookie(res, '', 0); return json(res, 200, { ok: true }); }
    if (path === '/api/angel/login') {
      if (!configured()) throw fail(503, 'Server is missing ANGEL_API_KEY or ANGEL_CLIENT_CODE.');
      pendingUntil = Date.now() + 600000;
      return redirect(res, `${cfg.login}?api_key=${encodeURIComponent(cfg.apiKey)}&state=${randomBytes(12).toString('hex')}`);
    }
    if (path === '/api/angel/disconnect' && req.method === 'POST') {
      let remote = true;
      if (active()) await angel('/rest/secure/angelbroking/user/v1/logout', { clientcode: cfg.clientCode }, { retry: 0 }).catch(() => { remote = false; });
      await drop();
      return json(res, 200, { ok: true, remote });
    }
    if (path === '/api/instruments') return json(res, 200, { items: active() ? await search(url.searchParams.get('q') || '') : await publicSearch(url.searchParams.get('q') || '') });
    if (path === '/api/candles') {
      const abort = new AbortController(); res.on('close', () => { if (!res.writableEnded) abort.abort(); });
      const g = k => url.searchParams.get(k) || '';
      return json(res, 200, active() ? await candles(g('exchange'), g('token'), g('tf'), g('from'), g('to'), abort.signal) : await publicCandles(g('exchange'), g('token'), g('tf'), g('from'), g('to'), abort.signal));
    }
    if (path === '/api/stream') {
      const exchange = url.searchParams.get('exchange'), token = url.searchParams.get('token');
      if (!['NSE', 'BSE'].includes(exchange) || !/^\d{1,10}$/.test(token || '')) throw fail(400, 'Bad stream request.');
      if (!active()) throw fail(401, 'Angel One is not connected.', 'angel_expired');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      const client = { res, exchange, token };
      if (!feed.add(client)) return res.end('event: status\ndata: {"state":"busy"}\n\n');
      const keep = setInterval(() => { if (!active()) { feed.send(client, 'status', { state: 'expired' }); res.end(); } else res.write(': keep\n\n'); }, 15000);
      res.on('close', () => { clearInterval(keep); feed.remove(client); });
      return;
    }
    if (path === '/api/ai' && req.method === 'POST') {
      const providers = aiProviders();
      if (!providers.length) throw fail(503, 'No AI model is configured on the server.');
      const { system, user } = await body(req);
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 50000);
      res.on('close', () => { clearTimeout(timer); abort.abort(); });
      let up = null, lastErr = 'All AI providers failed';
      for (const p of providers) {
        try {
          const r = await fetch(p.url + '/chat/completions', { method: 'POST', signal: abort.signal, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + p.key }, body: JSON.stringify({ model: p.model, stream: true, temperature: 0.3, max_tokens: 2048, messages: [{ role: 'system', content: String(system).slice(0, 6000) }, { role: 'user', content: String(user).slice(0, 12000) }] }) });
          if (r.ok && r.body) { up = r; break; }
          const errTxt = await r.text().catch(() => '');
          lastErr = `${p.name} ${r.status}: ${errTxt.slice(0, 180)}`;
        } catch (e) { lastErr = `${p.name}: ${e?.message || 'timeout'}`; if (abort.signal.aborted) break; }
      }
      if (!up || !up.body) { clearTimeout(timer); throw fail(502, `AI unavailable (${lastErr})`); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      const reader = up.body.getReader();
      try { while (true) { const { done, value } = await reader.read(); if (done) break; if (value) res.write(value); } }
      catch {} finally { clearTimeout(timer); reader.releaseLock(); }
      return res.end();
    }
    if (path === '/api/screen') {
      const WATCHLIST = [
        'RELIANCE','TCS','INFY','WIPRO','SBIN','HDFCBANK','ICICIBANK','AXISBANK','KOTAKBANK','INDUSINDBK',
        'PNB','BANKBARODA','YESBANK','ITC','LT','BHARTIARTL','HINDUNILVR','HCLTECH','TECHM','ONGC',
        'NTPC','POWERGRID','COALINDIA','IRCTC','IRFC','RVNL','TITAN','ASIANPAINT','SUNPHARMA','CIPLA',
        'DRREDDY','SRF','GRASIM','ULTRACEMCO','HINDALCO','ABCAPITAL','ABFRL','IDEA','ABSLAMC',
        'CESC','PCBL','SAREGAMA','FSL','KEC','CEATLTD','ZENSARTECH',
        'ADANIENT','ADANIGREEN','ADANIENSOL','ADANIPORTS','ADANIPOWER','ATGL','AMBUJACEM','ACC',
        'EICHERMOT','TATAMOTORS','M&M','MARUTI','BAJAJ-AUTO','HEROMOTOCO','TVSMOTOR',
        'TATASTEEL','TATAPOWER','TATACONSUM','TATACOMM','TRENT',
        'BAJFINANCE','BAJAJFINSV','JIOFIN','JSWSTEEL','VEDL','DMART','HAL','BEL'
      ];
      const force = url.searchParams.get('refresh') === '1';
      if (!globalThis.__screenCache) globalThis.__screenCache = { at: 0, items: [] };
      const cache = globalThis.__screenCache;
      if (!force && cache.items.length && Date.now() - cache.at < 10 * 60000) return json(res, 200, { cached: true, updatedAt: istString(cache.at), window: '3mo_daily', count: cache.items.length, items: cache.items });
      const fetchOne = async sym => {
        const u = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym + '.NS')}?range=3mo&interval=1d`;
        try {
          const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 LegendPro/1.0' }, signal: AbortSignal.timeout(8000) });
          if (!r.ok) return null;
          const j = await r.json(), res0 = j.chart?.result?.[0], q = res0?.indicators?.quote?.[0], ts = res0?.timestamp || [];
          if (!q || ts.length < 2) return null;
          const bars = [];
          for (let i = 0; i < ts.length; i++) {
            const c = q.close?.[i]; if (c == null || !Number.isFinite(Number(c))) continue;
            bars.push({ t: new Date((Number(ts[i]) + 19800) * 1000).toISOString().slice(0, 10), o: Number(q.open?.[i] ?? c), h: Number(q.high?.[i] ?? c), l: Number(q.low?.[i] ?? c), c: Number(c), v: Number(q.volume?.[i] ?? 0) });
          }
          if (bars.length < 2) return null;
          const last = bars[bars.length - 1], prev = bars[bars.length - 2], prev20 = bars.slice(-21, -1);
          const hi20 = Math.max(...prev20.map(b => b.h)), lo20 = Math.min(...prev20.map(b => b.l)), high3m = Math.max(...bars.map(b => b.h));
          const range = last.h - last.l, body = Math.abs(last.c - last.o), upper = last.h - Math.max(last.o, last.c), lower = Math.min(last.o, last.c) - last.l;
          const patterns = [];
          if (last.c > last.o) patterns.push('green'); else if (last.c < last.o) patterns.push('red');
          if (range > 0) { if (body / range <= 0.1) patterns.push('doji'); if (body > 0 && lower >= 2 * body && upper <= 0.5 * body) patterns.push('hammer'); if (body > 0 && upper >= 2 * body && lower <= 0.5 * body) patterns.push('shootingStar'); if (body / range >= 0.85) patterns.push('marubozu'); }
          return { symbol: sym, date: last.t, o: +last.o.toFixed(2), h: +last.h.toFixed(2), l: +last.l.toFixed(2), c: +last.c.toFixed(2), prevClose: +prev.c.toFixed(2), changePct: prev.c ? +(((last.c - prev.c) / prev.c) * 100).toFixed(2) : 0, fromDayHighPct: last.h ? +(((last.c - last.h) / last.h) * 100).toFixed(2) : 0, nearDayHigh: last.h ? ((last.c - last.h) / last.h) * 100 >= -0.5 : false, high3m: +high3m.toFixed(2), drawdown3mPct: high3m ? +(((last.c - high3m) / high3m) * 100).toFixed(2) : 0, brokePrevHigh: last.h > prev.h, brokePrevLow: last.l < prev.l, breakout20d: last.c > hi20, breakdown20d: last.c < lo20, patterns };
        } catch { return null; }
      };
      const items = [];
      for (let i = 0; i < WATCHLIST.length; i += 8) { const batch = await Promise.all(WATCHLIST.slice(i, i + 8).map(fetchOne)); for (const x of batch) if (x) items.push(x); }
      cache.at = Date.now(); cache.items = items;
      return json(res, 200, { cached: false, updatedAt: istString(cache.at), window: '3mo_daily', count: items.length, items });
    }
    throw fail(404, 'Unknown request');
  }

  const server = http.createServer((req, res) => route(req, res).catch(e => {
    if (res.headersSent) return res.end();
    json(res, e.status || 500, { error: e.status ? e.message : 'Server error', code: e.code });
  }));
  server.on('close', () => { clearInterval(tgTimer); clearInterval(cmdTimer); feed.close(); });
  return { server, feed, startEngine, expire: () => { if (session) session.expiresAt = Date.now() - 1; } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server, startEngine } = createApp();
  const port = Number(process.env.PORT || 8080), host = process.env.HOST || '0.0.0.0';
  server.listen(port, host, () => {
    console.log(`Legend Pro server on http://${host}:${port}`);
    startEngine().catch(e => console.error('Engine start error:', e?.message || e));
  });
}
