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

function prevDayHL(bars, k) {
  const day = Math.floor(bars[k].openTs / DAY);
  let hi = -Infinity, lo = Infinity, found = false;
  for (let i = k - 1; i >= 0; i--) {
    const d = Math.floor(bars[i].openTs / DAY);
    if (d === day - 1) { found = true; if (bars[i].h > hi) hi = bars[i].h; if (bars[i].l < lo) lo = bars[i].l; }
    else if (d < day - 1) break;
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

// 14 Strategies (BUY + SELL), closed-candle only.
export const GOLD_STRATEGIES = {
  G1_LIQUIDITY_SWEEP(bars, k, ind) {
    const { hi, lo } = swingLevels(bars, k, 20), c = bars[k];
    if (c.l < lo && c.c > lo && c.c > c.o && ind.rsi[k] < 50) return { side: 'BUY', slRef: c.l };
    if (c.h > hi && c.c < hi && c.c < c.o && ind.rsi[k] > 50) return { side: 'SELL', slRef: c.h };
    return null;
  },
  G2_PDH_PDL_RETEST(bars, k, ind) {
    const pd = prevDayHL(bars, k); if (!pd) return null;
    const c = bars[k], p = bars[k - 1];
    if (p.c > pd.hi && c.l <= pd.hi && c.c > pd.hi && c.c > c.o) return { side: 'BUY', slRef: Math.min(c.l, pd.hi) };
    if (p.c < pd.lo && c.h >= pd.lo && c.c < pd.lo && c.c < c.o) return { side: 'SELL', slRef: Math.max(c.h, pd.lo) };
    return null;
  },
  G3_DWM_SR(bars, k, ind) {
    const { hi, lo } = swingLevels(bars, k, 120), c = bars[k], a = ind.atr[k];
    if (Math.abs(c.l - lo) <= a * 0.5 && c.c > c.o && ind.rsi[k] <= 45) return { side: 'BUY', slRef: lo };
    if (Math.abs(c.h - hi) <= a * 0.5 && c.c < c.o && ind.rsi[k] >= 55) return { side: 'SELL', slRef: hi };
    return null;
  },
  G4_ASIA_BREAKOUT(bars, k, ind) {
    const { utcH } = getSessionHours(bars[k].openTs);
    if (utcH < 7 || utcH >= 10) return null;
    const { hi, lo } = swingLevels(bars, k, 12), c = bars[k];
    if (c.c > hi && c.c > c.o && ind.ema20[k] > ind.ema50[k]) return { side: 'BUY', slRef: bars[k].l };
    if (c.c < lo && c.c < c.o && ind.ema20[k] < ind.ema50[k]) return { side: 'SELL', slRef: bars[k].h };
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
    if (p.c > ind.bb.upper[k - 1] && c.c < ind.bb.upper[k] && c.c < c.o) return { side: 'SELL', slRef: c.h };
    return null;
  },
  G9_RSI_MACD_DIV(bars, k, ind) {
    if (k < 25) return null;
    const prev = k - 10, c = bars[k];
    if (c.l < bars[prev].l && ind.rsi[k] > ind.rsi[prev] && ind.macd.hist[k] > ind.macd.hist[prev]) return { side: 'BUY', slRef: c.l };
    if (c.h > bars[prev].h && ind.rsi[k] < ind.rsi[prev] && ind.macd.hist[k] < ind.macd.hist[prev]) return { side: 'SELL', slRef: c.h };
    return null;
  },
  G10_OB_FVG(bars, k) {
    if (k < 5) return null;
    const a = bars[k - 2], c = bars[k];
    if (a.h < c.l && c.c > c.o) return { side: 'BUY', slRef: a.h }; // Bullish FVG
    if (a.l > c.h && c.c < c.o) return { side: 'SELL', slRef: a.l }; // Bearish FVG
    return null;
  },
  G11_CANDLE_AT_SR(bars, k, ind) {
    const { hi, lo } = swingLevels(bars, k, 40), c = bars[k], a = ind.atr[k];
    const pat = candlePattern(bars, k);
    if (c.l <= lo + a * 0.6 && (pat.bullEngulf || pat.hammer || pat.bullMarubozu || pat.pinBull)) return { side: 'BUY', slRef: c.l };
    if (c.h >= hi - a * 0.6 && (pat.bearEngulf || pat.star || pat.bearMarubozu || pat.pinBear)) return { side: 'SELL', slRef: c.h };
    return null;
  },
  G12_CL_SCORE(bars, k, ind) {
    // Proxy Confluence Level score (0-4) — see QUESTIONS FOR CLAUDE
    const c = bars[k];
    let buy = 0, sell = 0;
    if (ind.ema20[k] > ind.ema50[k]) buy++; else sell++;
    if (ind.st.trend[k] === 1) buy++; else sell++;
    if (ind.rsi[k] >= 48 && ind.rsi[k] <= 68) buy++;
    if (ind.rsi[k] <= 52 && ind.rsi[k] >= 32) sell++;
    if (c.c > ind.ichi.kijun[k]) buy++; else sell++;
    if (buy >= 4 && c.c > c.o) return { side: 'BUY', slRef: c.l };
    if (sell >= 4 && c.c < c.o) return { side: 'SELL', slRef: c.h };
    return null;
  },
  G13_GM_SCORE(bars, k, ind) {
    // Proxy Gold Momentum score (0-4) — see QUESTIONS FOR CLAUDE
    const c = bars[k];
    let buy = 0, sell = 0;
    if (ind.adx[k] >= 22) { if (ind.macd.hist[k] > 0) buy++; else sell++; }
    if (ind.stoch.k[k] > ind.stoch.d[k] && ind.stoch.k[k] < 80) buy++;
    if (ind.stoch.k[k] < ind.stoch.d[k] && ind.stoch.k[k] > 20) sell++;
    if (ind.cci[k] > 80) buy++;
    if (ind.cci[k] < -80) sell++;
    if ((bars[k].v || 0) >= (ind.volSma[k] || 0)) { if (c.c > c.o) buy++; else sell++; }
    if (buy >= 3 && c.c > c.o) return { side: 'BUY', slRef: c.l };
    if (sell >= 3 && c.c < c.o) return { side: 'SELL', slRef: c.h };
    return null;
  },
  G14_FIB_ROUND(bars, k, ind) {
    const c = bars[k], a = ind.atr[k];
    const round = Math.round(c.c / 10) * 10; // $10 round numbers
    if (Math.abs(c.l - round) <= a * 0.4 && c.c > round && c.c > c.o) return { side: 'BUY', slRef: round - a * 0.3 };
    if (Math.abs(c.h - round) <= a * 0.4 && c.c < round && c.c < c.o) return { side: 'SELL', slRef: round + a * 0.3 };
    return null;
  },
};
