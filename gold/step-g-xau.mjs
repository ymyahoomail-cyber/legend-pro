// Engine 2 XAUUSD (Gold) Multi-Confluence Research Lab (2003-2026).
// Tests BOTH directions (CALL/BUY & PUT/SELL) using combinations of:
//   - 1h EMA(20/50) trend filter
//   - 5m & 15m Swing High/Low Liquidity Sweep + Support/Resistance Rejection
//   - RSI(14) momentum / reversal filter
//   - Bollinger Bands(20, 2) mean-reversion / squeeze filter
//   - Candle confirmation (bullish/bearish engulfing or strong body close)
// Zero external npm packages. Leaves gold/step-g.mjs and Engine 1 untouched.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const args = process.argv.slice(2);
const dataDir = args.includes('--data') ? args[args.indexOf('--data') + 1] : 'multi-data';
const outDir = args.includes('--out') ? args[args.indexOf('--out') + 1] : 'engine2-report';
const filePath = path.join(dataDir, 'XAUUSD_M1.csv.gz');

if (!fs.existsSync(filePath)) {
  console.error(`[FAIL] Missing ${filePath}`);
  process.exit(1);
}

console.log(`[LOAD] Reading ${filePath}...`);
const raw = zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8');
const lines = raw.trim().split(/\r?\n/);
const header = lines[0].toLowerCase().split(',').map(s => s.trim());
const pick = (...names) => names.map(n => header.indexOf(n)).find(i => i >= 0) ?? -1;

const iTs = pick('ts', 'timestamp', 'datetime_ist', 'datetime', 'date', 'time');
const iO = pick('o', 'open');
const iH = pick('h', 'high');
const iL = pick('l', 'low');
const iC = pick('c', 'close');
const isIst = header.includes('datetime_ist');

if (iTs < 0 || iO < 0 || iH < 0 || iL < 0 || iC < 0) {
  console.error(`[FAIL] Invalid CSV header: ${lines[0]}`);
  process.exit(1);
}

function parseTs(val) {
  const num = Number(val);
  if (Number.isFinite(num) && num > 0) return num < 1e12 ? num * 1000 : num;
  const s = val.trim().replace(' ', 'T');
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s}${isIst ? '+05:30' : 'Z'}`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

const M5_MS = 5 * 60 * 1000;
const M15_MS = 15 * 60 * 1000;
const H1_MS = 60 * 60 * 1000;

const m5Map = new Map();
const m15Map = new Map();
const h1Map = new Map();
const daySet = new Set();
let firstTs = Infinity, lastTs = 0;

for (let i = 1; i < lines.length; i++) {
  const line = lines[i];
  if (!line) continue;
  const p = line.split(',');
  const ts = parseTs(p[iTs] || '');
  if (!ts) continue;
  const o = Number(p[iO]), h = Number(p[iH]), l = Number(p[iL]), c = Number(p[iC]);
  if (!Number.isFinite(c) || c <= 0) continue;

  if (ts < firstTs) firstTs = ts;
  if (ts > lastTs) lastTs = ts;
  daySet.add(Math.floor(ts / 86400000));

  const agg = (map, bucket) => {
    const b = map.get(bucket);
    if (!b) map.set(bucket, { ts: bucket, o, h, l, c });
    else {
      if (h > b.h) b.h = h;
      if (l < b.l) b.l = l;
      b.c = c;
    }
  };

  agg(m5Map, Math.floor(ts / M5_MS) * M5_MS);
  agg(m15Map, Math.floor(ts / M15_MS) * M15_MS);
  agg(h1Map, Math.floor(ts / H1_MS) * H1_MS);
}

const bars5 = Array.from(m5Map.values()).sort((a, b) => a.ts - b.ts);
const bars15 = Array.from(m15Map.values()).sort((a, b) => a.ts - b.ts);
const bars1h = Array.from(h1Map.values()).sort((a, b) => a.ts - b.ts);
const tradingDays = Math.max(1, daySet.size);

// Precompute 1h EMA(20) & EMA(50) bias
const h1Bias = new Map();
let e20 = bars1h[0]?.c || 0, e50 = e20;
const k20 = 2 / 21, k50 = 2 / 51;
for (const b of bars1h) {
  e20 = b.c * k20 + e20 * (1 - k20);
  e50 = b.c * k50 + e50 * (1 - k50);
  h1Bias.set(b.ts, e20 > e50 && b.c > e20 ? 1 : (e20 < e50 && b.c < e20 ? -1 : 0));
}

// Compute indicators on any timeframe bars
function computeIndicators(bars) {
  const n = bars.length;
  const ema9 = new Float64Array(n);
  const ema21 = new Float64Array(n);
  const atr = new Float64Array(n);
  const rsi = new Float64Array(n);
  const bbUp = new Float64Array(n);
  const bbLo = new Float64Array(n);
  const swingHi = new Float64Array(n);
  const swingLo = new Float64Array(n);

  let e9 = bars[0]?.c || 0, e21 = e9, a = 0, avgG = 0, avgL = 0;
  let sum = 0, sumSq = 0;

  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const pc = i > 0 ? bars[i - 1].c : b.c;
    e9 = b.c * (2 / 10) + e9 * (1 - 2 / 10);
    e21 = b.c * (2 / 22) + e21 * (1 - 2 / 22);
    ema9[i] = e9; ema21[i] = e21;

    const tr = Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
    a = i === 0 ? tr : (a * 13 + tr) / 14;
    atr[i] = a;

    const diff = b.c - pc;
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgG = i === 0 ? g : (avgG * 13 + g) / 14;
    avgL = i === 0 ? l : (avgL * 13 + l) / 14;
    const rs = avgL === 0 ? 100 : avgG / avgL;
    rsi[i] = 100 - 100 / (1 + rs);

    sum += b.c; sumSq += b.c * b.c;
    if (i >= 20) {
      const old = bars[i - 20].c;
      sum -= old; sumSq -= old * old;
      const mean = sum / 20;
      const sd = Math.sqrt(Math.max(0, sumSq / 20 - mean * mean));
      bbUp[i] = mean + 2 * sd;
      bbLo[i] = mean - 2 * sd;
    }

    // Prior 20-bar Support/Resistance (excluding current bar)
    if (i >= 20) {
      let hi = -Infinity, lo = Infinity;
      for (let j = i - 20; j < i; j++) {
        if (bars[j].h > hi) hi = bars[j].h;
        if (bars[j].l < lo) lo = bars[j].l;
      }
      swingHi[i] = hi;
      swingLo[i] = lo;
    }
  }
  return { ema9, ema21, atr, rsi, bbUp, bbLo, swingHi, swingLo };
}

const ind5 = computeIndicators(bars5);
const ind15 = computeIndicators(bars15);

// 15m directional map for MTF confluence
const m15Dir = new Map();
for (let i = 1; i < bars15.length; i++) {
  const b = bars15[i];
  const up = b.c > ind15.ema21[i] && ind15.rsi[i] > 50;
  const dn = b.c < ind15.ema21[i] && ind15.rsi[i] < 50;
  m15Dir.set(b.ts, up ? 1 : (dn ? -1 : 0));
}

function runCombo({ name, bars, ind, rr, slAtr, costPerOz, signalFn, riskPct = 0.005 }) {
  let pos = null;
  let equity = 10000, peak = equity, maxDD = 0;
  let wins = 0, losses = 0, gw = 0, gl = 0;
  let buyT = 0, sellT = 0;

  for (let i = 60; i < bars.length; i++) {
    const b = bars[i];
    const curAtr = ind.atr[i];
    if (curAtr <= 0) continue;

    if (pos) {
      let exitPrice = null;
      if (pos.dir === 1) {
        if (b.l <= pos.sl) exitPrice = pos.sl;
        else if (b.h >= pos.tp) exitPrice = pos.tp;
      } else {
        if (b.h >= pos.sl) exitPrice = pos.sl;
        else if (b.l <= pos.tp) exitPrice = pos.tp;
      }
      if (exitPrice !== null) {
        const raw = pos.dir === 1 ? (exitPrice - pos.entry) : (pos.entry - exitPrice);
        const pnl = (raw - costPerOz) * pos.qty;
        equity += pnl;
        if (pnl > 0) { wins++; gw += pnl; }
        else { losses++; gl += Math.abs(pnl); }
        pos = null;
        if (equity > peak) peak = equity;
        const dd = (peak - equity) / peak * 100;
        if (dd > maxDD) maxDD = dd;
      }
    } else {
      const dir = signalFn(bars, ind, i);
      if (dir !== 0) {
        if (dir === 1) buyT++; else sellT++;
        const slDist = slAtr * curAtr;
        pos = {
          dir,
          entry: b.c,
          sl: dir === 1 ? b.c - slDist : b.c + slDist,
          tp: dir === 1 ? b.c + slDist * rr : b.c - slDist * rr,
          qty: (equity * riskPct) / slDist,
        };
      }
    }
  }

  const trades = wins + losses;
  const wr = trades > 0 ? (wins / trades) * 100 : 0;
  const pf = gl > 0 ? gw / gl : 0;
  const ret = ((equity - 10000) / 10000) * 100;
  return { name, rr, trades, tpd: trades / tradingDays, buyT, sellT, wr, pf, ret, maxDD };
}

// Helper checks
const isBullRej = (b) => b.c > b.o && (Math.min(b.o, b.c) - b.l) > (b.h - b.l) * 0.35;
const isBearRej = (b) => b.c < b.o && (b.h - Math.max(b.o, b.c)) > (b.h - b.l) * 0.35;

const strategies = [
  {
    name: 'S1: 5m Liquidity Sweep + Rejection (BOTH)',
    bars: bars5, ind: ind5, slAtr: 3.5,
    signalFn: (bars, ind, i) => {
      const b = bars[i], b1 = bars[i - 1];
      if ((b.l < ind.swingLo[i] || b1.l < ind.swingLo[i - 1]) && b.c > ind.swingLo[i] && isBullRej(b) && ind.rsi[i] < 45) return 1;
      if ((b.h > ind.swingHi[i] || b1.h > ind.swingHi[i - 1]) && b.c < ind.swingHi[i] && isBearRej(b) && ind.rsi[i] > 55) return -1;
      return 0;
    },
  },
  {
    name: 'S2: 5m BB Reversion + RSI Extreme + Rejection (BOTH)',
    bars: bars5, ind: ind5, slAtr: 3.5,
    signalFn: (bars, ind, i) => {
      const b = bars[i];
      if (b.l <= ind.bbLo[i] && ind.rsi[i] < 32 && b.c > b.o && b.c > ind.bbLo[i]) return 1;
      if (b.h >= ind.bbUp[i] && ind.rsi[i] > 68 && b.c < b.o && b.c < ind.bbUp[i]) return -1;
      return 0;
    },
  },
  {
    name: 'S3: MTF 1hBias + 15mDir + 5m EMA9 Pullback + RSI (BOTH)',
    bars: bars5, ind: ind5, slAtr: 4.0,
    signalFn: (bars, ind, i) => {
      const b = bars[i];
      const b1h = h1Bias.get(Math.floor(b.ts / H1_MS) * H1_MS) || 0;
      const d15 = m15Dir.get(Math.floor(b.ts / M15_MS) * M15_MS) || 0;
      if (b1h === 1 && d15 === 1 && b.l <= ind.ema9[i] && b.c > ind.ema9[i] && b.c > b.o && ind.rsi[i] >= 48 && ind.rsi[i] <= 68) return 1;
      if (b1h === -1 && d15 === -1 && b.h >= ind.ema9[i] && b.c < ind.ema9[i] && b.c < b.o && ind.rsi[i] <= 52 && ind.rsi[i] >= 32) return -1;
      return 0;
    },
  },
  {
    name: 'S4: 5m Liquidity Sweep + 1h Bias + Engulf (BOTH)',
    bars: bars5, ind: ind5, slAtr: 4.0,
    signalFn: (bars, ind, i) => {
      const b = bars[i], p = bars[i - 1];
      const b1h = h1Bias.get(Math.floor(b.ts / H1_MS) * H1_MS) || 0;
      if (b1h === 1 && b.l < ind.swingLo[i] && b.c > p.h && b.c > b.o) return 1;
      if (b1h === -1 && b.h > ind.swingHi[i] && b.c < p.l && b.c < b.o) return -1;
      return 0;
    },
  },
  {
    name: 'S5: 15m Liquidity Sweep + BB + RSI (BOTH)',
    bars: bars15, ind: ind15, slAtr: 3.5,
    signalFn: (bars, ind, i) => {
      const b = bars[i];
      if (b.l <= ind.swingLo[i] && b.l <= ind.bbLo[i] && ind.rsi[i] < 38 && b.c > b.o) return 1;
      if (b.h >= ind.swingHi[i] && b.h >= ind.bbUp[i] && ind.rsi[i] > 62 && b.c < b.o) return -1;
      return 0;
    },
  },
  {
    name: 'S6: 15m 1hBias + EMA21 Pullback + Strong Candle (BOTH)',
    bars: bars15, ind: ind15, slAtr: 4.0,
    signalFn: (bars, ind, i) => {
      const b = bars[i];
      const b1h = h1Bias.get(Math.floor(b.ts / H1_MS) * H1_MS) || 0;
      const body = Math.abs(b.c - b.o), rng = b.h - b.l || 1;
      if (b1h === 1 && b.l <= ind.ema21[i] && b.c > ind.ema21[i] && b.c > b.o && body / rng > 0.5) return 1;
      if (b1h === -1 && b.h >= ind.ema21[i] && b.c < ind.ema21[i] && b.c < b.o && body / rng > 0.5) return -1;
      return 0;
    },
  },
];

const res11 = strategies.map(s => runCombo({ ...s, rr: 1.0, costPerOz: 0.30 })).sort((a, b) => b.wr - a.wr || b.pf - a.pf);
const res05 = strategies.map(s => runCombo({ ...s, rr: 0.5, costPerOz: 0.30 })).sort((a, b) => b.wr - a.wr || b.pf - a.pf);

const startDate = new Date(firstTs).toISOString().slice(0, 10);
const endDate = new Date(lastTs).toISOString().slice(0, 10);

const fmt = (title, rows, target) => [
  `## ${title} (Target: >= ${target}%)`,
  '| Strategy | Trades | /Day | BUY/SELL | Win% | PF | Ret% | DD% |',
  '|---|---:|---:|---:|---:|---:|---:|---:|',
  ...rows.map(r =>
    `| ${r.name} | ${r.trades} | ${r.tpd.toFixed(2)} | ${r.buyT}/${r.sellT} | **${r.wr.toFixed(1)}%** | ${r.pf.toFixed(2)} | ${r.ret.toFixed(1)}% | ${r.maxDD.toFixed(1)}% |`
  ),
  '',
];

const report = [
  '# Engine 2 XAUUSD Multi-Confluence Lab (BOTH Sides | $0.30 ECN Spread)',
  `- **Range:** ${startDate} -> ${endDate} | **Trading Days:** ${tradingDays.toLocaleString()}`,
  '- **Note:** Conservative fill (SL counted first). Tests 1:1 & 1:0.5 R:R with Call+Put trades.',
  '',
  ...fmt('1:1 R:R — Ranked by Accuracy', res11, 65),
  ...fmt('1:0.5 R:R — Ranked by Accuracy', res05, 80),
].join('\n');

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'stepg.md'), report + '\n', 'utf8');
console.log(report);
