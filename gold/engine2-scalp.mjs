// Engine 2 scalp setups. Pure functions shared by the live bot and the backtest.
// Every value at bar i uses only bars up to i (no look-ahead).
const M = 60000;

export function makeSeries(cap) {
  return { n: 0, t: new Float64Array(cap), o: new Float64Array(cap), h: new Float64Array(cap), l: new Float64Array(cap), c: new Float64Array(cap), v: new Float64Array(cap) };
}
export function push(s, t, o, h, l, c, v) {
  const i = s.n++;
  s.t[i] = t; s.o[i] = o; s.h[i] = h; s.l[i] = l; s.c[i] = c; s.v[i] = v;
}
export function fromBars(bars) {
  const s = makeSeries(bars.length);
  for (const b of bars) push(s, b.ts, b.o, b.h, b.l, b.c, b.v || 0);
  return s;
}
// Only fully closed higher-timeframe candles are returned (asOf = time up to which data is complete).
export function resample(src, tfMin, asOf) {
  const out = makeSeries(src.n), w = tfMin * M;
  for (let i = 0; i < src.n; i++) {
    const k = Math.floor(src.t[i] / w) * w;
    if (k + w > asOf) break;
    const j = out.n - 1;
    if (j < 0 || out.t[j] !== k) push(out, k, src.o[i], src.h[i], src.l[i], src.c[i], src.v[i]);
    else {
      if (src.h[i] > out.h[j]) out.h[j] = src.h[i];
      if (src.l[i] < out.l[j]) out.l[j] = src.l[i];
      out.c[j] = src.c[i]; out.v[j] += src.v[i];
    }
  }
  return out;
}

function ema(x, n, p) {
  const out = new Float64Array(n), k = 2 / (p + 1);
  for (let i = 0; i < n; i++) out[i] = i ? x[i] * k + out[i - 1] * (1 - k) : x[0];
  return out;
}

export function prepare(s) {
  const { n, t, o, h, l, c, v } = s;
  const A = () => new Float64Array(n);
  const x = { e5: ema(c, n, 5), e8: ema(c, n, 8), e9: ema(c, n, 9), e13: ema(c, n, 13), e20: ema(c, n, 20), e21: ema(c, n, 21), e50: ema(c, n, 50),
    atr: A(), atrAvg: A(), rsi: A(), hist: A(), k: A(), d: A(), bbU: A(), bbL: A(), bbW: A(), vwap: A(),
    sh: A(), psh: A(), sl: A(), psl: A(), shR: A(), slR: A(), sesH: A(), sesL: A() };
  const e12 = ema(c, n, 12), e26 = ema(c, n, 26), macd = A();
  for (let i = 0; i < n; i++) macd[i] = e12[i] - e26[i];
  const sig = ema(macd, n, 9);
  let g = 0, ls = 0, a = 0, sum = 0, sq = 0, atrSum = 0, pv = 0, vv = 0, day = -1, ses = -1, curH = 0, curL = 0, prevH = NaN, prevL = NaN;
  let sh = NaN, psh = NaN, sl = NaN, psl = NaN, shR = NaN, slR = NaN;
  const rawK = A();
  for (let i = 0; i < n; i++) {
    x.hist[i] = macd[i] - sig[i];
    const pc = i ? c[i - 1] : c[0];
    const tr = Math.max(h[i] - l[i], Math.abs(h[i] - pc), Math.abs(l[i] - pc));
    const w = Math.min(i + 1, 14), dl = c[i] - pc;
    a += (tr - a) / w; g += (Math.max(0, dl) - g) / w; ls += (Math.max(0, -dl) - ls) / w;
    x.atr[i] = a; x.rsi[i] = ls === 0 ? 100 : 100 - 100 / (1 + g / ls);
    atrSum += a; if (i >= 100) atrSum -= x.atr[i - 100];
    x.atrAvg[i] = atrSum / Math.min(i + 1, 100);
    sum += c[i]; sq += c[i] * c[i];
    if (i >= 20) { sum -= c[i - 20]; sq -= c[i - 20] * c[i - 20]; }
    const m = Math.min(i + 1, 20), mean = sum / m, sd = Math.sqrt(Math.max(0, sq / m - mean * mean));
    x.bbU[i] = mean + 2 * sd; x.bbL[i] = mean - 2 * sd; x.bbW[i] = 4 * sd;
    let hh = -Infinity, ll = Infinity;
    for (let j = Math.max(0, i - 13); j <= i; j++) { if (h[j] > hh) hh = h[j]; if (l[j] < ll) ll = l[j]; }
    rawK[i] = hh > ll ? (100 * (c[i] - ll)) / (hh - ll) : 50;
    x.k[i] = i >= 2 ? (rawK[i] + rawK[i - 1] + rawK[i - 2]) / 3 : rawK[i];
    x.d[i] = i >= 2 ? (x.k[i] + x.k[i - 1] + x.k[i - 2]) / 3 : x.k[i];
    // VWAP, reset each trading day (22:00 UTC)
    const dd = Math.floor((t[i] + 2 * 3600000) / 86400000);
    if (dd !== day) { day = dd; pv = 0; vv = 0; }
    const vol = v[i] > 0 ? v[i] : 1e-6;
    pv += ((h[i] + l[i] + c[i]) / 3) * vol; vv += vol; x.vwap[i] = pv / vv;
    // previous session high/low: Asia 22-07, London 07-13, New York 13-22 UTC
    const hr = new Date(t[i]).getUTCHours(), id = dd * 3 + (hr >= 22 || hr < 7 ? 0 : hr < 13 ? 1 : 2);
    if (id !== ses) { if (ses >= 0) { prevH = curH; prevL = curL; } ses = id; curH = h[i]; curL = l[i]; }
    else { if (h[i] > curH) curH = h[i]; if (l[i] < curL) curL = l[i]; }
    x.sesH[i] = prevH; x.sesL[i] = prevL;
    // swing pivots, confirmed 3 bars later
    const p = i - 3;
    if (p >= 3) {
      let isH = true, isL = true;
      for (let j = p - 3; j <= i; j++) { if (j === p) continue; if (h[j] >= h[p]) isH = false; if (l[j] <= l[p]) isL = false; }
      if (isH) { psh = sh; sh = h[p]; shR = x.rsi[p]; }
      if (isL) { psl = sl; sl = l[p]; slR = x.rsi[p]; }
    }
    x.sh[i] = sh; x.psh[i] = psh; x.sl[i] = sl; x.psl[i] = psl; x.shR[i] = shR; x.slR[i] = slR;
  }
  return x;
}

export function htfTrend(src, tfMin, asOf) {
  const s = resample(src, tfMin, asOf), e20 = ema(s.c, s.n, 20), e50 = ema(s.c, s.n, 50), dir = new Int8Array(s.n);
  for (let i = 50; i < s.n; i++) dir[i] = e20[i] > e50[i] && s.c[i] > e20[i] ? 1 : e20[i] < e50[i] && s.c[i] < e20[i] ? -1 : 0;
  return { s, dir, w: tfMin * M };
}
// Trend of the last HTF candle that had CLOSED by time T. ptr is a moving cursor.
export function trendAt(htf, T, ptr) {
  while (ptr.j + 1 < htf.s.n && htf.s.t[ptr.j + 1] + htf.w <= T) ptr.j++;
  return ptr.j >= 0 && htf.s.t[ptr.j] + htf.w <= T ? htf.dir[ptr.j] : 0;
}

// Each setup answers: is there a signal in direction d (+1 buy, -1 sell) on closed bar i?
function candles(s, x, i, d) {
  const { o, h, l, c } = s;
  const body = (j) => Math.abs(c[j] - o[j]), rng = (j) => h[j] - l[j] || 1e-9;
  const up = (j) => (c[j] - o[j]) * d > 0, down = (j) => (c[j] - o[j]) * d < 0;
  const wick = d === 1 ? Math.min(o[i], c[i]) - l[i] : h[i] - Math.max(o[i], c[i]);
  return {
    up: up(i),
    engulf: up(i) && down(i - 1) && body(i) > body(i - 1) && (c[i] - o[i - 1]) * d > 0,
    pin: wick / rng(i) > 0.55 && body(i) / rng(i) < 0.35,
    star: up(i) && down(i - 2) && body(i - 1) < body(i - 2) * 0.4 && (c[i] - (o[i - 2] + c[i - 2]) / 2) * d > 0,
    tweezer: up(i) && down(i - 1) && Math.abs(d === 1 ? l[i] - l[i - 1] : h[i] - h[i - 1]) < 0.1 * x.atr[i],
    maru: up(i) && body(i) / rng(i) > 0.8 && rng(i) > 1.3 * x.atr[i],
    soldiers: up(i) && up(i - 1) && up(i - 2) && (c[i] - c[i - 1]) * d > 0 && (c[i - 1] - c[i - 2]) * d > 0 && body(i) / rng(i) > 0.5 && body(i - 1) / rng(i - 1) > 0.5,
    doji: body(i - 1) / rng(i - 1) < 0.1,
  };
}

export const SETUPS = {
  SWEEP: ['Swing liquidity sweep (BSL/SSL)', (s, x, i, d, k) => { const L = d === 1 ? x.sl[i] : x.sh[i]; return ((d === 1 ? s.l[i] : s.h[i]) - L) * d < 0 && (s.c[i] - L) * d > 0 && k.up; }],
  EQHL: ['Equal highs/lows grab', (s, x, i, d, k) => { const a = d === 1 ? x.sl[i] : x.sh[i], b = d === 1 ? x.psl[i] : x.psh[i]; const L = d === 1 ? Math.min(a, b) : Math.max(a, b); return Math.abs(a - b) < 0.3 * x.atr[i] && ((d === 1 ? s.l[i] : s.h[i]) - L) * d < 0 && (s.c[i] - L) * d > 0 && k.up; }],
  SESSION: ['Previous session high/low sweep', (s, x, i, d, k) => { const L = d === 1 ? x.sesL[i] : x.sesH[i]; return ((d === 1 ? s.l[i] : s.h[i]) - L) * d < 0 && (s.c[i] - L) * d > 0 && k.up; }],
  SRZONE: ['S/R zone + rejection candle', (s, x, i, d, k) => { const L = d === 1 ? x.sl[i] : x.sh[i]; return Math.abs((d === 1 ? s.l[i] : s.h[i]) - L) < 0.25 * x.atr[i] && (s.c[i] - L) * d > 0 && (k.pin || k.engulf || k.tweezer); }],
  RETEST: ['Breakout + retest', (s, x, i, d, k) => { const L = d === 1 ? x.sh[i] : x.sl[i]; if (!k.up || (s.c[i] - L) * d <= 0 || Math.abs((d === 1 ? s.l[i] : s.h[i]) - L) > 0.25 * x.atr[i]) return false; for (let j = i - 1; j > i - 8; j--) if ((s.c[j] - L) * d > x.atr[i] * 0.5) return true; return false; }],
  FAKEOUT: ['Failed breakout reversal', (s, x, i, d, k) => { const L = d === 1 ? x.sl[i] : x.sh[i]; return (s.c[i - 1] - L) * d < 0 && (s.c[i] - L) * d > 0 && k.up; }],
  BOS: ['Break of structure + displacement', (s, x, i, d) => { const L = d === 1 ? x.sh[i] : x.sl[i]; const st = d === 1 ? x.sh[i] > x.psh[i] && x.sl[i] > x.psl[i] : x.sh[i] < x.psh[i] && x.sl[i] < x.psl[i]; return st && (s.c[i] - L) * d > 0 && (s.c[i - 1] - L) * d <= 0 && Math.abs(s.c[i] - s.o[i]) > 0.6 * (s.h[i] - s.l[i]); }],
  CHOCH: ['Change of character', (s, x, i, d) => { const L = d === 1 ? x.sh[i] : x.sl[i]; const opp = d === 1 ? x.sh[i] < x.psh[i] && x.sl[i] < x.psl[i] : x.sh[i] > x.psh[i] && x.sl[i] > x.psl[i]; return opp && (s.c[i] - L) * d > 0 && (s.c[i - 1] - L) * d <= 0; }],
  EMA513: ['EMA 5/13 cross', (s, x, i, d) => (x.e5[i] - x.e13[i]) * d > 0 && (x.e5[i - 1] - x.e13[i - 1]) * d <= 0],
  EMA821: ['EMA 8/21 cross', (s, x, i, d) => (x.e8[i] - x.e21[i]) * d > 0 && (x.e8[i - 1] - x.e21[i - 1]) * d <= 0],
  PULL21: ['EMA21 pullback bounce', (s, x, i, d, k) => (x.e21[i] - x.e50[i]) * d > 0 && ((d === 1 ? s.l[i] : s.h[i]) - x.e21[i]) * d <= 0 && (s.c[i] - x.e21[i]) * d > 0 && k.up],
  RSIOB: ['RSI 30/70 bounce', (s, x, i, d) => (d === 1 ? x.rsi[i - 1] < 30 && x.rsi[i] >= 30 : x.rsi[i - 1] > 70 && x.rsi[i] <= 70)],
  RSI50: ['RSI 50 cross', (s, x, i, d, k) => (x.rsi[i] - 50) * d > 0 && (x.rsi[i - 1] - 50) * d <= 0 && k.up],
  RSIDIV: ['RSI regular divergence', (s, x, i, d, k) => { const L = d === 1 ? x.sl[i] : x.sh[i], R = d === 1 ? x.slR[i] : x.shR[i]; return ((d === 1 ? s.l[i] : s.h[i]) - L) * d < 0 && (x.rsi[i] - R) * d > 4 && k.up; }],
  MACD: ['MACD histogram flip', (s, x, i, d) => x.hist[i] * d > 0 && x.hist[i - 1] * d <= 0],
  STOCH: ['Stochastic reversal', (s, x, i, d) => (x.k[i] - x.d[i]) * d > 0 && (x.k[i - 1] - x.d[i - 1]) * d <= 0 && (d === 1 ? x.k[i - 1] < 20 : x.k[i - 1] > 80)],
  BBREV: ['Bollinger outer band bounce', (s, x, i, d, k) => { const B = d === 1 ? x.bbL : x.bbU; return ((d === 1 ? s.l[i - 1] : s.h[i - 1]) - B[i - 1]) * d < 0 && (s.c[i] - B[i]) * d > 0 && k.up; }],
  SQUEEZE: ['Bollinger squeeze breakout', (s, x, i, d) => { let min = Infinity; for (let j = i - 50; j < i - 1; j++) if (x.bbW[j] < min) min = x.bbW[j]; return x.bbW[i - 1] <= min * 1.15 && (s.c[i] - (d === 1 ? x.bbU[i] : x.bbL[i])) * d > 0; }],
  VWAP: ['VWAP bounce/rejection', (s, x, i, d, k) => ((d === 1 ? s.l[i] : s.h[i]) - x.vwap[i]) * d <= 0 && (s.c[i] - x.vwap[i]) * d > 0 && (s.c[i - 1] - x.vwap[i - 1]) * d > 0 && k.up],
  INSIDE: ['Inside bar breakout', (s, x, i, d) => s.h[i - 1] <= s.h[i - 2] && s.l[i - 1] >= s.l[i - 2] && (s.c[i] - (d === 1 ? s.h[i - 2] : s.l[i - 2])) * d > 0],
  MARU: ['Marubozu displacement', (s, x, i, d, k) => k.maru],
  SOLDIER: ['Three soldiers / crows', (s, x, i, d, k) => k.soldiers],
  ENGULF: ['Engulfing with EMA50 trend', (s, x, i, d, k) => k.engulf && (s.c[i] - x.e50[i]) * d > 0],
  PINBAR: ['Pin bar at 20-bar extreme', (s, x, i, d, k) => { if (!k.pin) return false; const v = d === 1 ? s.l : s.h; for (let j = i - 20; j < i; j++) if ((v[j] - v[i]) * d < 0) return false; return true; }],
  STAR: ['Morning/Evening star', (s, x, i, d, k) => k.star && (d === 1 ? x.rsi[i - 1] < 45 : x.rsi[i - 1] > 55)],
  TWEEZER: ['Tweezer top/bottom', (s, x, i, d, k) => k.tweezer && (d === 1 ? x.rsi[i - 1] < 40 : x.rsi[i - 1] > 60)],
  DOJI: ['Doji after sweep', (s, x, i, d, k) => { const L = d === 1 ? x.sl[i] : x.sh[i]; return k.doji && ((d === 1 ? s.l[i - 1] : s.h[i - 1]) - L) * d < 0 && (s.c[i] - (d === 1 ? s.h[i - 1] : s.l[i - 1])) * d > 0; }],
};

export const MIN_BARS = 120;
// Returns +1, -1 or 0 for a setup on closed bar i. Dead markets (very low ATR) are skipped.
export function signalAt(setup, s, x, i) {
  if (i < MIN_BARS || x.atr[i] < 0.7 * x.atrAvg[i]) return 0;
  const fn = SETUPS[setup][1];
  if (fn(s, x, i, 1, candles(s, x, i, 1))) return 1;
  if (fn(s, x, i, -1, candles(s, x, i, -1))) return -1;
  return 0;
}
