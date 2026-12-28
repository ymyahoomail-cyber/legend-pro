// Closed-candle only indicators — zero future leak, no npm packages.
export function sma(values, len) {
  const out = new Array(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= len) sum -= values[i - len];
    if (i >= len - 1) out[i] = sum / len;
  }
  return out;
}

export function ema(values, len) {
  const out = new Array(values.length).fill(NaN);
  const k = 2 / (len + 1);
  let prev = values[0] ?? 0;
  out[0] = prev;
  for (let i = 1; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function rsi(closes, len = 14) {
  const out = new Array(closes.length).fill(50);
  let g = 0, l = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const up = Math.max(0, d), dn = Math.max(0, -d);
    if (i <= len) { g += up / len; l += dn / len; }
    else { g = (g * (len - 1) + up) / len; l = (l * (len - 1) + dn) / len; }
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}

export function macd(closes, fast = 12, slow = 26, sigLen = 9) {
  const ef = ema(closes, fast), es = ema(closes, slow);
  const line = closes.map((_, i) => ef[i] - es[i]);
  const signal = ema(line, sigLen);
  const hist = line.map((v, i) => v - signal[i]);
  return { line, signal, hist };
}

export function atr(bars, len = 14) {
  const out = new Array(bars.length).fill(0);
  for (let i = 0; i < bars.length; i++) {
    const tr = i === 0
      ? bars[i].h - bars[i].l
      : Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - bars[i - 1].c), Math.abs(bars[i].l - bars[i - 1].c));
    out[i] = i < len
      ? (i === 0 ? tr : out[i - 1] + (tr - out[i - 1]) / (i + 1))
      : (out[i - 1] * (len - 1) + tr) / len;
  }
  return out;
}

export function adx(bars, len = 14) {
  const out = new Array(bars.length).fill(0);
  let tr = 0, plus = 0, minus = 0, val = 0;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], p = bars[i - 1];
    const up = b.h - p.h, dn = p.l - b.l;
    const t = Math.max(b.h - b.l, Math.abs(b.h - p.c), Math.abs(b.l - p.c));
    tr += t - tr / len;
    plus += (up > dn && up > 0 ? up : 0) - plus / len;
    minus += (dn > up && dn > 0 ? dn : 0) - minus / len;
    const sum = plus + minus;
    const dx = tr > 0 && sum > 0 ? (Math.abs(plus - minus) / sum) * 100 : 0;
    val += (dx - val) / len;
    out[i] = val;
  }
  return out;
}

export function bollinger(closes, len = 20, mult = 2) {
  const mid = sma(closes, len);
  const upper = new Array(closes.length).fill(NaN);
  const lower = new Array(closes.length).fill(NaN);
  for (let i = len - 1; i < closes.length; i++) {
    let sq = 0;
    for (let j = i - len + 1; j <= i; j++) sq += (closes[j] - mid[i]) ** 2;
    const sd = Math.sqrt(sq / len);
    upper[i] = mid[i] + mult * sd;
    lower[i] = mid[i] - mult * sd;
  }
  return { mid, upper, lower };
}

export function stochastic(bars, kLen = 14, dLen = 3) {
  const k = new Array(bars.length).fill(50);
  for (let i = kLen - 1; i < bars.length; i++) {
    let hi = -Infinity, lo = Infinity;
    for (let j = i - kLen + 1; j <= i; j++) { if (bars[j].h > hi) hi = bars[j].h; if (bars[j].l < lo) lo = bars[j].l; }
    k[i] = hi > lo ? ((bars[i].c - lo) / (hi - lo)) * 100 : 50;
  }
  return { k, d: sma(k, dLen) };
}

export function cci(bars, len = 20) {
  const tp = bars.map(b => (b.h + b.l + b.c) / 3);
  const mid = sma(tp, len);
  const out = new Array(bars.length).fill(0);
  for (let i = len - 1; i < bars.length; i++) {
    let md = 0;
    for (let j = i - len + 1; j <= i; j++) md += Math.abs(tp[j] - mid[i]);
    md /= len;
    out[i] = md > 0 ? (tp[i] - mid[i]) / (0.015 * md) : 0;
  }
  return out;
}

export function supertrend(bars, len = 10, mult = 3) {
  const a = atr(bars, len);
  const trend = new Array(bars.length).fill(1);
  const line = new Array(bars.length).fill(NaN);
  let upper = 0, lower = 0;
  for (let i = 0; i < bars.length; i++) {
    const hl2 = (bars[i].h + bars[i].l) / 2;
    const bu = hl2 + mult * a[i], bl = hl2 - mult * a[i];
    if (i === 0) { upper = bu; lower = bl; line[i] = bl; continue; }
    upper = bu < upper || bars[i - 1].c > upper ? bu : upper;
    lower = bl > lower || bars[i - 1].c < lower ? bl : lower;
    if (trend[i - 1] === 1) {
      trend[i] = bars[i].c < lower ? -1 : 1;
    } else {
      trend[i] = bars[i].c > upper ? 1 : -1;
    }
    line[i] = trend[i] === 1 ? lower : upper;
  }
  return { trend, line };
}

export function ichimoku(bars) {
  const midHL = (i, len) => {
    if (i < len - 1) return NaN;
    let hi = -Infinity, lo = Infinity;
    for (let j = i - len + 1; j <= i; j++) { if (bars[j].h > hi) hi = bars[j].h; if (bars[j].l < lo) lo = bars[j].l; }
    return (hi + lo) / 2;
  };
  return {
    tenkan: bars.map((_, i) => midHL(i, 9)),
    kijun: bars.map((_, i) => midHL(i, 26)),
  };
}

export function buildAllIndicators(bars) {
  const closes = bars.map(b => b.c);
  const vols = bars.map(b => b.v || 0);
  return {
    ema9: ema(closes, 9),
    ema20: ema(closes, 20),
    ema50: ema(closes, 50),
    ema200: ema(closes, 200),
    sma20: sma(closes, 20),
    sma50: sma(closes, 50),
    rsi: rsi(closes, 14),
    macd: macd(closes, 12, 26, 9),
    adx: adx(bars, 14),
    atr: atr(bars, 14),
    bb: bollinger(closes, 20, 2),
    stoch: stochastic(bars, 14, 3),
    cci: cci(bars, 20),
    st: supertrend(bars, 10, 3),
    ichi: ichimoku(bars),
    volSma: sma(vols, 20),
  };
}
