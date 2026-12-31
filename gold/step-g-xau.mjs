// Engine 2 XAUUSD (Gold) 15m Intraday High-Frequency Sweep (2003-2026).
// Target: ~3-4 trades/day with Fixed R:R (1:1 and 1:0.5) & $0.60 spread+slippage.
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

// Use 15m bars (Intraday) + 1h trend filter
const M15_MS = 15 * 60 * 1000;
const H1_MS = 60 * 60 * 1000;
const m15Map = new Map();
const h1Map = new Map();
const daySet = new Set();
let firstTs = Infinity, lastTs = 0, rowCount = 0;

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
  rowCount++;
  daySet.add(Math.floor(ts / 86400000));

  const b15 = Math.floor(ts / M15_MS) * M15_MS;
  let bar15 = m15Map.get(b15);
  if (!bar15) m15Map.set(b15, { ts: b15, o, h, l, c });
  else {
    if (h > bar15.h) bar15.h = h;
    if (l < bar15.l) bar15.l = l;
    bar15.c = c;
  }

  const b1h = Math.floor(ts / H1_MS) * H1_MS;
  let bar1h = h1Map.get(b1h);
  if (!bar1h) h1Map.set(b1h, { ts: b1h, o, h, l, c });
  else {
    if (h > bar1h.h) bar1h.h = h;
    if (l < bar1h.l) bar1h.l = l;
    bar1h.c = c;
  }
}

const bars15 = Array.from(m15Map.values()).sort((a, b) => a.ts - b.ts);
const bars1h = Array.from(h1Map.values()).sort((a, b) => a.ts - b.ts);
const tradingDays = Math.max(1, daySet.size);

// Precompute 1h EMA trends
function build1hTrend(emaLen) {
  const m = new Map();
  let ema = bars1h[0]?.c || 0;
  const k = 2 / (emaLen + 1);
  for (const b of bars1h) {
    ema = b.c * k + ema * (1 - k);
    m.set(b.ts, b.c >= ema ? 1 : -1);
  }
  return m;
}

const h1Trends = {
  20: build1hTrend(20),
  50: build1hTrend(50),
};

// Precompute 15m ATR(14) once for speed
const atrs = new Float64Array(bars15.length);
let atr = 0, prevC = bars15[0]?.c || 0;
for (let i = 1; i < bars15.length; i++) {
  const b = bars15[i];
  const tr = Math.max(b.h - b.l, Math.abs(b.h - prevC), Math.abs(b.l - prevC));
  atr = i === 1 ? tr : (atr * 13 + tr) / 14;
  atrs[i] = atr;
  prevC = b.c;
}

const OOS_SPLIT_MS = Date.UTC(2019, 0, 1);

function runIntraday({ mode, rr, h1EmaLen, m15EmaLen, slAtr, costPerOz = 0.60, riskPct = 0.005 }) {
  const trendMap = h1Trends[h1EmaLen];
  let ema15 = bars15[0]?.c || 0;
  const k15 = 2 / (m15EmaLen + 1);
  let pos = null;

  let equity = 10000, peak = equity, maxDD = 0;
  let wins = 0, losses = 0, grossWin = 0, grossLoss = 0;
  let isW = 0, isL = 0, oosW = 0, oosL = 0;

  for (let i = 1; i < bars15.length; i++) {
    const b = bars15[i];
    ema15 = b.c * k15 + ema15 * (1 - k15);
    const curAtr = atrs[i];
    if (i < 100 || curAtr <= 0) continue;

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
        const rawDiff = pos.dir === 1 ? (exitPrice - pos.entry) : (pos.entry - exitPrice);
        const pnl = (rawDiff - costPerOz) * pos.qty;
        equity += pnl;
        const isOos = b.ts >= OOS_SPLIT_MS;
        if (pnl > 0) {
          wins++; grossWin += pnl;
          if (isOos) oosW++; else isW++;
        } else {
          losses++; grossLoss += Math.abs(pnl);
          if (isOos) oosL++; else isL++;
        }
        pos = null;
        if (equity > peak) peak = equity;
        const dd = (peak - equity) / peak * 100;
        if (dd > maxDD) maxDD = dd;
      }
    } else {
      const h1T = trendMap.get(Math.floor(b.ts / H1_MS) * H1_MS) || 0;
      const slDist = slAtr * curAtr;
      const tpDist = slDist * rr;
      if (h1T === 1 && b.l <= ema15 && b.c > ema15) {
        pos = { dir: 1, entry: b.c, sl: b.c - slDist, tp: b.c + tpDist, qty: (equity * riskPct) / slDist };
      } else if (mode === 'BOTH' && h1T === -1 && b.h >= ema15 && b.c < ema15) {
        pos = { dir: -1, entry: b.c, sl: b.c + slDist, tp: b.c - tpDist, qty: (equity * riskPct) / slDist };
      }
    }
  }

  const trades = wins + losses;
  const tpd = trades / tradingDays;
  const wr = trades > 0 ? (wins / trades) * 100 : 0;
  const wrIS = (isW + isL) > 0 ? (isW / (isW + isL)) * 100 : 0;
  const wrOOS = (oosW + oosL) > 0 ? (oosW / (oosW + oosL)) * 100 : 0;
  const pf = grossLoss > 0 ? grossWin / grossLoss : 0;
  const ret = ((equity - 10000) / 10000) * 100;
  return { mode, rr, h1EmaLen, m15EmaLen, slAtr, trades, tpd, wr, wrIS, wrOOS, pf, ret, maxDD };
}

function sweep(rr) {
  const out = [];
  for (const mode of ['BOTH', 'LONG_ONLY']) {
    for (const h1EmaLen of [20, 50]) {
      for (const m15EmaLen of [9, 13, 21]) {
        for (const slAtr of [1.5, 2.0, 2.5, 3.0]) {
          out.push(runIntraday({ mode, rr, h1EmaLen, m15EmaLen, slAtr, costPerOz: 0.60 }));
        }
      }
    }
  }
  out.sort((a, b) => b.pf - a.pf || b.wr - a.wr);
  return out.slice(0, 8);
}

const top11 = sweep(1.0);
const top05 = sweep(0.5);
const startDate = new Date(firstTs).toISOString().slice(0, 10);
const endDate = new Date(lastTs).toISOString().slice(0, 10);

const fmt = (title, rows) => [
  `## ${title}`,
  '| Mode | 1h-EMA | 15m-EMA | SL(ATR) | Trades | /Day | Win% | IS% | OOS% | PF | Ret% | DD% |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ...rows.map(r =>
    `| ${r.mode} | ${r.h1EmaLen} | ${r.m15EmaLen} | ${r.slAtr.toFixed(1)} | ${r.trades} | **${r.tpd.toFixed(2)}** | **${r.wr.toFixed(1)}%** | ${r.wrIS.toFixed(1)}% | ${r.wrOOS.toFixed(1)}% | ${r.pf.toFixed(2)} | ${r.ret.toFixed(1)}% | ${r.maxDD.toFixed(1)}% |`
  ),
  '',
];

const report = [
  '# Engine 2 XAUUSD 15m Intraday Sweep ($0.60 Spread+Slippage | 0.5% Risk/Trade)',
  `- **Range:** ${startDate} -> ${endDate} | **Trading Days:** ${tradingDays.toLocaleString()} | **15m Bars:** ${bars15.length.toLocaleString()}`,
  '- **Note:** Conservative fill (if SL & TP hit in same 15m bar, SL counted first).',
  '',
  ...fmt('1:1 R:R (15m Intraday)', top11),
  ...fmt('1:0.5 R:R (15m Intraday)', top05),
].join('\n');

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'stepg.md'), report + '\n', 'utf8');
console.log(report);
