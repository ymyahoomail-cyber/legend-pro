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

// Fast precomputed UTC Day/Week/Month levels — O(n) single pass
export function precomputeDWM(bars) {
  const n = bars.length;
  const pdh = new Float64Array(n).fill(NaN);
  const pdl = new Float64Array(n).fill(NaN);
  const pwh = new Float64Array(n).fill(NaN);
  const pwl = new Float64Array(n).fill(NaN);
  const pmh = new Float64Array(n).fill(NaN);
  const pml = new Float64Array(n).fill(NaN);

  let curD = -1, dHi = -Infinity, dLo = Infinity, prevDHi = NaN, prevDLo = NaN;
  let curW = -1, wHi = -Infinity, wLo = Infinity, prevWHi = NaN, prevWLo = NaN;
  let curM = -1, mHi = -Infinity, mLo = Infinity, prevMHi = NaN, prevMLo = NaN;

  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const dt = new Date(b.openTs);
    const dKey = Math.floor(b.openTs / DAY);
    const dow = dt.getUTCDay();
    const wKey = Math.floor(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() - (dow === 0 ? 6 : dow - 1)) / DAY);
    const mKey = dt.getUTCFullYear() * 12 + dt.getUTCMonth();

    if (dKey !== curD) {
      if (curD !== -1) { prevDHi = dHi; prevDLo = dLo; }
      curD = dKey; dHi = b.h; dLo = b.l;
    } else {
      if (b.h > dHi) dHi = b.h;
      if (b.l < dLo) dLo = b.l;
    }

    if (wKey !== curW) {
      if (curW !== -1) { prevWHi = wHi; prevWLo = wLo; }
      curW = wKey; wHi = b.h; wLo = b.l;
    } else {
      if (b.h > wHi) wHi = b.h;
      if (b.l < wLo) wLo = b.l;
    }

    if (mKey !== curM) {
      if (curM !== -1) { prevMHi = mHi; prevMLo = mLo; }
      curM = mKey; mHi = b.h; mLo = b.l;
    } else {
      if (b.h > mHi) mHi = b.h;
      if (b.l < mLo) mLo = b.l;
    }

    pdh[i] = prevDHi; pdl[i] = prevDLo;
    pwh[i] = prevWHi; pwl[i] = prevWLo;
    pmh[i] = prevMHi; pml[i] = prevMLo;
  }

  return { pdh, pdl, pwh, pwl, pmh, pml };
}

export function candlePatterns(bars, k) {
  if (k < 2) return {};
  const c = bars[k], p = bars[k - 1], pp = bars[k - 2];
  const rng = Math.max(c.h - c.l, 1e-6);
  const body = Math.abs(c.c - c.o);
  const upper = c.h - Math.max(c.o, c.c);
  const lower = Math.min(c.o, c.c) - c.l;
  const pBody = Math.abs(p.c - p.o);
  const pRng = Math.max(p.h - p.l, 1e-6);
  const ppBody = Math.abs(pp.c - pp.o);

  const bullEngulf = p.c < p.o && c.c > c.o && c.c >= p.o && c.o <= p.c;
  const bearEngulf = p.c > p.o && c.c < c.o && c.c <= p.o && c.o >= p.c;
  const hammer = lower >= 2 * body && upper <= 0.5 * body && body / rng <= 0.4;
  const invertedHammer = upper >= 2 * body && lower <= 0.5 * body && body / rng <= 0.4 && c.c >= p.l;
  const shootingStar = upper >= 2 * body && lower <= 0.5 * body && body / rng <= 0.4 && c.c <= p.h;
  const hangingMan = lower >= 2 * body && upper <= 0.5 * body && body / rng <= 0.4 && p.c > p.o;
  const bullMarubozu = c.c > c.o && body / rng >= 0.85;
  const bearMarubozu = c.c < c.o && body / rng >= 0.85;
  const doji = body / rng <= 0.12;
  const pinBull = lower >= 0.6 * rng && body / rng <= 0.35;
  const pinBear = upper >= 0.6 * rng && body / rng <= 0.35;
  const insideBar = c.h <= p.h && c.l >= p.l;
  const outsideBar = c.h >= p.h && c.l <= p.l;
  const bullHarami = p.c < p.o && c.c > c.o && c.h <= Math.max(p.o, p.c) && c.l >= Math.min(p.o, p.c);
  const bearHarami = p.c > p.o && c.c < c.o && c.h <= Math.max(p.o, p.c) && c.l >= Math.min(p.o, p.c);
  const morningStar = pp.c < pp.o && pBody / pRng <= 0.35 && c.c > c.o && c.c >= (pp.o + pp.c) / 2;
  const eveningStar = pp.c > pp.o && pBody / pRng <= 0.35 && c.c < c.o && c.c <= (pp.o + pp.c) / 2;
  const threeSoldiers = pp.c > pp.o && p.c > p.o && c.c > c.o && c.c > p.c && p.c > pp.c && ppBody > 0;
  const threeCrows = pp.c < pp.o && p.c < p.o && c.c < c.o && c.c < p.c && p.c < pp.c && ppBody > 0;

  return {
    bullEngulf, bearEngulf, hammer, invertedHammer, shootingStar, hangingMan,
    bullMarubozu, bearMarubozu, doji, pinBull, pinBear, insideBar, outsideBar,
    bullHarami, bearHarami, morningStar, eveningStar, threeSoldiers, threeCrows,
    anyBull: bullEngulf || hammer || invertedHammer || bullMarubozu || pinBull || bullHarami || morningStar || threeSoldiers,
    anyBear: bearEngulf || shootingStar || hangingMan || bearMarubozu || pinBear || bearHarami || eveningStar || threeCrows,
  };
}

// G12 CL Score (-100 to +100)
export function calcCLScore(bars, k, ind) {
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

// G13 GM Score (-100 to +100)
export function calcGMScore(bars, k, ind) {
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

// 14 Strategies (BUY + SELL), closed-candle only, zero lookahead.
export const GOLD_STRATEGIES = {
  G1_LIQUIDITY_SWEEP(bars, k, ind) {
    const { hi, lo } = swingLevels(bars, k, 20), c = bars[k];
    if (c.l < lo && c.c > lo && c.c > c.o && ind.rsi[k] < 50) return { side: 'BUY', slRef: c.l };
    if (c.h > hi && c.c < hi && c.c < c.o && ind.rsi[k] > 50) return { side: 'SELL', slRef: c.h };
    return null;
  },
  G2_PDH_PDL_RETEST(bars, k, ind, dwm) {
    const hi = dwm.pdh[k], lo = dwm.pdl[k];
    if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
    const c = bars[k], p = bars[k - 1];
    if (p.c > hi && c.l <= hi && c.c > hi && c.c > c.o) return { side: 'BUY', slRef: Math.min(c.l, hi) };
    if (p.c < lo && c.h >= lo && c.c < lo && c.c < c.o) return { side: 'SELL', slRef: Math.max(c.h, lo) };
    return null;
  },
  G3_DWM_SR(bars, k, ind, dwm) {
    const levels = [dwm.pdh[k], dwm.pdl[k], dwm.pwh[k], dwm.pwl[k], dwm.pmh[k], dwm.pml[k]].filter(Number.isFinite);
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
    if (ind.ema9[k] > ind.ema20[k] && ind.ema20[k] > ind.ema50[k] && c.l <= ind.ema20[k] && c.c > ind.ema20[k] && c.c > c.o) {
      return { side: 'BUY', slRef: c.l };
    }
    if (ind.ema9[k] < ind.ema20[k] && ind.ema20[k] < ind.ema50[k] && c.h >= ind.ema20[k] && c.c < ind.ema20[k] && c.c < c.o) {
      return { side: 'SELL', slRef: c.h };
    }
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
    if (a.h < c.l && c.c > c.o) return { side: 'BUY', slRef: a.h };
    if (a.l > c.h && c.c < c.o) return { side: 'SELL', slRef: a.l };
    return null;
  },
  G11_CANDLE_AT_SR(bars, k, ind) {
    const { hi, lo } = swingLevels(bars, k, 40), c = bars[k], a = ind.atr[k];
    const pat = candlePatterns(bars, k);
    if (c.l <= lo + a * 0.6 && pat.anyBull) return { side: 'BUY', slRef: c.l };
    if (c.h >= hi - a * 0.6 && pat.anyBear) return { side: 'SELL', slRef: c.h };
    return null;
  },
  G12_CL_SCORE(bars, k, ind) {
    const cur = calcCLScore(bars, k, ind);
    const prev = calcCLScore(bars, k - 1, ind);
    if (cur >= 75 && prev < 75) return { side: 'BUY', slRef: bars[k].l };
    if (cur <= -75 && prev > -75) return { side: 'SELL', slRef: bars[k].h };
    return null;
  },
  G13_GM_SCORE(bars, k, ind) {
    const cur = calcGMScore(bars, k, ind);
    const prev = calcGMScore(bars, k - 1, ind);
    if (cur >= 75 && prev < 75) return { side: 'BUY', slRef: bars[k].l };
    if (cur <= -75 && prev > -75) return { side: 'SELL', slRef: bars[k].h };
    return null;
  },
  G14_FIB_ROUND(bars, k, ind) {
    const c = bars[k], a = ind.atr[k];
    const round = Math.round(c.c / 10) * 10;
    if (Math.abs(c.l - round) <= a * 0.4 && c.c > round && c.c > c.o) return { side: 'BUY', slRef: round - a * 0.3 };
    if (Math.abs(c.h - round) <= a * 0.4 && c.c < round && c.c < c.o) return { side: 'SELL', slRef: round + a * 0.3 };
    return null;
  },
};
