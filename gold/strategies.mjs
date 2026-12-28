import { getSessionHours } from './config.mjs';

const DAY = 86400000;

function swingLevels(bars, k, lookback = 20) {
  let hi = -Infinity, lo = Infinity;
  for (let i = Math.max(0, k - lookback); i < k; i++) {
    if (bars[i].h > hi) hi = bars[i].h;
    if (bars[i].l < lo) lo = bars[i].l;
  }
  return { hi, lo };
}

// Previous UTC Day High/Low (PDH/PDL UTC)
function prevDayHL(bars, k) {
  const day = Math.floor(bars[k].openTs / DAY);
  let hi = -Infinity, lo = Infinity, found = false;
  for (let i = k - 1; i >= 0; i--) {
    const d = Math.floor(bars[i].openTs / DAY);
    if (d === day - 1) {
      found = true;
      if (bars[i].h > hi) hi = bars[i].h;
      if (bars[i].l < lo) lo = bars[i].l;
    } else if (d < day - 1) break;
  }
  return found ? { hi, lo } : null;
}

// Previous UTC Week High/Low
function prevWeekHL(bars, k) {
  const d = new Date(bars[k].openTs);
  const dow = d.getUTCDay();
  const wkStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - (dow === 0 ? 6 : dow - 1));
  const prevStart = wkStart - 7 * DAY;
  let hi = -Infinity, lo = Infinity, found = false;
  for (let i = k - 1; i >= 0; i--) {
    const ts = bars[i].openTs;
    if (ts >= prevStart && ts < wkStart) {
      found = true;
      if (bars[i].h > hi) hi = bars[i].h;
      if (bars[i].l < lo) lo = bars[i].l;
    } else if (ts < prevStart) break;
  }
  return found ? { hi, lo } : null;
}

// Previous UTC Month High/Low
function prevMonthHL(bars, k) {
  const d = new Date(bars[k].openTs);
  const mStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const pmStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1);
  let hi = -Infinity, lo = Infinity, found = false;
  for (let i = k - 1; i >= 0; i--) {
    const ts = bars[i].openTs;
    if (ts >= pmStart && ts < mStart) {
      found = true;
      if (bars[i].h > hi) hi = bars[i].h;
      if (bars[i].l < lo) lo = bars[i].l;
    } else if (ts < pmStart) break;
  }
  return found ? { hi, lo } : null;
}

function candlePattern(bars, k) {
  const c = bars[k], p = bars[k - 1];
  const rng = Math.max(c.h - c.l, 1e-6);
  const body = Math.abs(c.c - c.o);
  const upper = c.h - Math.max(c.o, c.c);
  const lower = Math.min(c.o, c.c) - c.l;
  return {
    bullEngulf: p.c < p.o && c.c > c.o && c.c >= p.o && c.o <= p.c,
    bearEngulf: p.c > p.o && c.c < c.o && c.c <= p.o && c.o >= p.c,
    hammer: lower >= 2 * body && upper <= 0.5 * body && body / rng <= 0.4,
    star: upper >= 2 * body && lower <= 0.5 * body && body / rng <= 0.4,
    bullMarubozu: c.c > c.o && body / rng >= 0.85,
    bearMarubozu: c.c < c.o && body / rng >= 0.85,
    doji: body / rng <= 0.12,
    pinBull: lower >= 0.6 * rng,
    pinBear: upper >= 0.6 * rng,
    insideBar: c.h <= p.h && c.l >= p.l,
  };
}

// G12 CL Score (-100 to +100):
// EMA20/50 (+25/-25), close/EMA200 (+25/-25), RSI>55/<45 (+25/-25), MACD hist rising/falling (+25/-25)
function calcCLScore(bars, k, ind) {
  if (k < 1) return 0;
  let score = 0;
  if (ind.ema20[k] > ind.ema50[k]) score += 25;
  else if (ind.ema20[k] < ind.ema50[k]) score -= 25;

  if (bars[k].c > ind.ema200[k]) score += 25;
  else if (bars[k].c < ind.ema200[k]) score -= 25;

  if (ind.rsi[k] > 55) score += 25;
  else if (ind.rsi[k] < 45) score -= 25;

  if (ind.macd.hist[k] > ind.macd.hist[k - 1]) score += 25;
  else if (ind.macd.hist[k] < ind.macd.hist[k - 1]) score -= 25;
  return score;
}

// G13 GM Score (-100 to +100):
// 20-bar high/low break (+25/-25), Supertrend(10,3) (+25/-25), ADX>25 + DI proxy (+25/-25), range>ATR & body>=60% (+25/-25)
function calcGMScore(bars, k, ind) {
  if (k < 21) return 0;
  const c = bars[k];
  const { hi, lo } = swingLevels(bars, k, 20);
  let score = 0;

  if (c.c > hi) score += 25;
  else if (c.c < lo) score -= 25;

  if (ind.st.trend[k] === 1) score += 25;
  else if (ind.st.trend[k] === -1) score -= 25;

  if (ind.adx[k] > 25) {
    if (ind.ema9[k] > ind.ema20[k]) score += 25;
    else if (ind.ema9[k] < ind.ema20[k]) score -= 25;
  }

  const rng = c.h - c.l;
  const body = Math.abs(c.c - c.o);
  if (rng > ind.atr[k] && rng > 0 && body / rng >= 0.60) {
    if (c.c > c.o) score += 25;
    else if (c.c < c.o) score -= 25;
  }
  return score;
}

// 14 Strategies (BUY + SELL), closed-candle only.
export const GOLD_STRATEGIES = {
  G1_LIQUIDITY_SWEEP(bars, k, ind) {
    const { hi, lo } = swingLevels(bars, k, 20), c = bars[k];
    if (c.l < lo && c.c > lo && c.c > c.o && ind.rsi[k] < 50) return { side: 'BUY', slRef: c.l };
    if (c.h > hi && c.c < hi && c.c < c.o && ind.rsi[k] > 50) return { side: 'SELL', slRef: c.h };
    return null;
  },
  G2_PDH_PDL_RETEST(bars, k) {
    const pd = prevDayHL(bars, k); if (!pd) return null; // PDH/PDL UTC
    const c = bars[k], p = bars[k - 1];
    if (p.c > pd.hi && c.l <= pd.hi && c.c > pd.hi && c.c > c.o) return { side: 'BUY', slRef: Math.min(c.l, pd.hi) };
    if (p.c < pd.lo && c.h >= pd.lo && c.c < pd.lo && c.c < c.o) return { side: 'SELL', slRef: Math.max(c.h, pd.lo) };
    return null;
  },
  G3_DWM_SR(bars, k, ind) {
    // Asli D/W/M UTC levels
    const d = prevDayHL(bars, k), w = prevWeekHL(bars, k), m = prevMonthHL(bars, k);
    const levels = [];
    if (d) levels.push(d.hi, d.lo);
    if (w) levels.push(w.hi, w.lo);
    if (m) levels.push(m.hi, m.lo);
    if (!levels.length) return null;
    const c = bars[k], a = ind.atr[k];
    for (const lv of levels) {
      if (Math.abs(c.l - lv) <= a * 0.45 && c.c > lv && c.c > c.o && ind.rsi[k] <= 48) {
        return { side: 'BUY', slRef: Math.min(c.l, lv) };
      }
      if (Math.abs(c.h - lv) <= a * 0.45 && c.c < lv && c.c < c.o && ind.rsi[k] >= 52) {
        return { side: 'SELL', slRef: Math.max(c.h, lv) };
      }
    }
    return null;
  },
  G4_ASIA_BREAKOUT(bars, k, ind) {
    const { utcH } = getSessionHours(bars[k].openTs);
    if (utcH < 7 || utcH >= 10) return null;
    const { hi, lo } = swingLevels(bars, k, 12), c = bars[k];
    if (c.c > hi && c.c > c.o && ind.ema20[k] > ind.ema50[k]) return { side: 'BUY', slRef: c.l };
    if (c.c < lo && c.c < c.o && ind.ema20[k] < ind.ema50[k]) return { side: 'SELL', slRef: c.h };
    return null;
  },
  G5_LONDON_BREAKOUT(bars, k, ind) {
    const { lonH } = getSessionHours(bars[k].openTs);
    if (lonH < 8 || lonH >= 12) return null;
    const { hi, lo } = swingLevels(bars, k, 16), c = bars[k];
    if (c.c > hi && ind.adx[k] >= 20 && c.c > c.o) return { side: 'BUY', slRef: c.l };
    if (c.c < lo && ind.adx[k] >= 20 && c.c < c.o) return { side: 'SELL', slRef: c.h };
    return null;
  },
  G6_NY_REVERSAL(bars, k, ind) {
    const { nyH } = getSessionHours(bars[k].openTs);
    if (nyH < 8 || nyH >= 12) return null;
    const c = bars[k], p = bars[k - 1];
    if (p.c < p.o && c.c > p.o && ind.rsi[k] < 40) return { side: 'BUY', slRef: Math.min(c.l, p.l) };
    if (p.c > p.o && c.c < p.o && ind.rsi[k] > 60) return { side: 'SELL', slRef: Math.max(c.h, p.h) };
    return null;
  },
  G7_EMA_PULLBACK(bars, k, ind) {
    const c = bars[k];
    if (ind.ema9[k] > ind.ema20[k] && ind.ema20[k] > ind.ema50[k] && c.l <= ind.ema20[k] && c.c > ind.ema20[k] && c.c > c.o) return { side: 'BUY', slRef: c.l };
    if (ind.ema9[k] < ind.ema20[k] && ind.ema20[k] < ind.ema50[k] && c.h >= ind.ema20[k] && c.c < ind.ema20[k] && c.c < c.o) return { side: 'SELL', slRef: c.h };
    return null;
  },
  G8_MEAN_REVERSION(bars, k, ind) {
    if (ind.adx[k] >= 25) return null;
    const c = bars[k], p = bars[k - 1];
    if (p.c < ind.bb.lower[k - 1] && c.c > ind.bb.lower[k] && c.c > c.o) return { side: 'BUY', slRef: c.l };
    if (p.c > ind.bb.upper[k - 1] && c.c < ind.bb.upper[k] && c.c < c.o) return { side: '
