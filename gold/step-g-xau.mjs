// Engine 2 XAUUSD (Gold) 5m & 1m High-Frequency Intraday Sweep (2003-2026).
// Adds London+NY session filter (07:00-18:00 UTC / 12:30-23:30 IST) to cut noise.
// Compares both $0.30/oz (tight ECN) and $0.60/oz (stress test) spread+slippage.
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
const H1_MS = 60 * 60 * 1000;
const m5Map = new Map();
const h1Map = new Map();
const daySet = new Set();
const m1Recent = []; // Use last ~3 years of 1m bars for fast memory-safe 1m sweep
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

  const b5 = Math.floor(ts / M5_MS) * M5_MS;
  let bar5 = m5Map.get(b5);
  if (!bar5) m5Map.set(b5, { ts: b5, o, h, l, c });
  else {
    if (h > bar5.h) bar5.h = h;
    if (l < bar5.l) bar5.l = l;
    bar5.c = c;
  }

  const b1h = Math.floor(ts / H1_MS) * H1_MS;
  let bar1h = h1Map.get(b1h);
  if (!bar1h) h1Map.set(b1h, { ts: b1h, o, h, l, c });
  else {
    if (h > bar1h.h) bar1h.h = h;
    if (l < bar1h.l) bar1h.l = l;
    bar1h.c = c;
  }

  if (ts >= Date.UTC(2024, 0, 1)) {
    m1Recent.push({ ts, o, h, l, c });
  }
}

const bars5 = Array.from(m5Map.values()).sort((a, b) => a.ts - b.ts);
const bars1h = Array.from(h1Map.values()).sort((a, b) => a.ts - b.ts);
const tradingDays5 = Math.max(1, daySet.size);

// Precompute 1h EMA 20 trend
const h1Trend = new Map();
let e1h = bars1h[0]?.c || 0;
const k1h = 2 / 21;
for (const b of bars1h) {
  e1h = b.c * k1h + e1h * (1 - k1h);
  h1Trend.set(b.ts, b.c >= e1h ? 1 : -1);
}

function computeAtr(bars) {
  const arr = new Float64Array(bars.length);
  let atr = 0, pc = bars[0]?.c || 0;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    const tr = Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
    atr = i === 1 ? tr : (atr * 13 + tr) / 14;
    arr[i] = atr;
    pc = b.c;
  }
  return arr;
}

const atr5 = computeAtr(bars5);
const atr1 = computeAtr(m1Recent);
const OOS_SPLIT_MS = Date.UTC(2019, 0, 1);

function runSim(bars, atrs, tradingDays, { tf, rr, emaLen, slAtr, sessionOnly, costPerOz, riskPct = 0.005 }) {
  let ema = bars[0]?.c || 0;
  const k = 2 / (emaLen + 1);
  let pos = null;
  let equity = 10000, peak = equity, maxDD = 0;
  let wins = 0, losses = 0, gw = 0, gl = 0;

  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    ema = b.c * k + ema * (1 - k);
    const curAtr = atrs[i];
    if (i < 100 || curAtr <= 0) continue;

    if (pos) {
      let exitPrice = null;
      if (b.l <= pos.sl) exitPrice = pos.sl;
      else if (b.h >= pos.tp) exitPrice = pos.tp;
      if (exitPrice !== null) {
        const pnl = (exitPrice - pos.entry - costPerOz) * pos.qty;
        equity += pnl;
        if (pnl > 0) { wins++; gw += pnl; }
        else { losses++; gl += Math.abs(pnl); }
        pos = null;
        if (equity > peak) peak = equity;
        const dd = (peak - equity) / peak * 100;
        if (dd > maxDD) maxDD = dd;
      }
    } else {
      if (sessionOnly) {
        const hr = new Date(b.ts).getUTCHours();
        // 07:00-18:00 UTC = 12:30-23:30 IST (London + NY)
        if (hr < 7 || hr >= 18) continue;
      }
      const t1h = h1Trend.get(Math.floor(b.ts / H1_MS) * H1_MS) || 0;
      if (t1h === 1 && b.l <= ema && b.c > ema) {
        const slDist = slAtr * curAtr;
        pos = {
          entry: b.c,
          sl: b.c - slDist,
          tp: b.c + slDist * rr,
          qty: (equity * riskPct) / slDist,
        };
      }
    }
  }

  const trades = wins + losses;
  const wr = trades > 0 ? (wins / trades) * 100 : 0;
  const pf = gl > 0 ? gw / gl : 0;
  const ret = ((equity - 10000) / 10000) * 100;
  return { tf, rr, emaLen, slAtr, sessionOnly, costPerOz, trades, tpd: trades / tradingDays, wr, pf, ret, maxDD };
}

const m5Results = [];
for (const rr of [1.0, 0.5]) {
  for (const emaLen of [9, 21]) {
    for (const slAtr of [3.0, 4.0]) {
      for (const sessionOnly of [false, true]) {
        m5Results.push(runSim(bars5, atr5, tradingDays5, { tf: '5m', rr, emaLen, slAtr, sessionOnly, costPerOz: 0.30 }));
        m5Results.push(runSim(bars5, atr5, tradingDays5, { tf: '5m', rr, emaLen, slAtr, sessionOnly, costPerOz: 0.60 }));
      }
    }
  }
}

const m1Days = Math.max(1, new Set(m1Recent.map(b => Math.floor(b.ts / 86400000))).size);
const m1Results = [];
for (const rr of [1.0, 0.5]) {
  for (const emaLen of [9, 21]) {
    for (const slAtr of [3.0, 4.0]) {
      m1Results.push(runSim(m1Recent, atr1, m1Days, { tf: '1m(2024-26)', rr, emaLen, slAtr, sessionOnly: true, costPerOz: 0.30 }));
      m1Results.push(runSim(m1Recent, atr1, m1Days, { tf: '1m(2024-26)', rr, emaLen, slAtr, sessionOnly: true, costPerOz: 0.60 }));
    }
  }
}

m5Results.sort((a, b) => b.pf - a.pf || b.wr - a.wr);
m1Results.sort((a, b) => b.pf - a.pf || b.wr - a.wr);

const fmt = (title, rows) => [
  `## ${title}`,
  '| TF | R:R | EMA | SL(ATR) | Session | Cost | Trades | /Day | Win% | PF | Ret% | DD% |',
  '|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|',
  ...rows.slice(0, 10).map(r =>
    `| ${r.tf} | 1:${r.rr} | ${r.emaLen} | ${r.slAtr.toFixed(1)} | ${r.sessionOnly ? 'LDN+NY' : '24h'} | $${r.costPerOz.toFixed(2)} | ${r.trades} | **${r.tpd.toFixed(2)}** | **${r.wr.toFixed(1)}%** | ${r.pf.toFixed(2)} | ${r.ret.toFixed(1)}% | ${r.maxDD.toFixed(1)}% |`
  ),
  '',
];

const report = [
  '# Engine 2 XAUUSD 5m (2003-2026) & 1m (2024-2026) High-Frequency Sweep',
  `- **5m Bars:** ${bars5.length.toLocaleString()} (${tradingDays5} days) | **1m Bars (2024-26):** ${m1Recent.length.toLocaleString()} (${m1Days} days)`,
  '- **Note:** LONG_ONLY + 1h EMA 20 trend filter. Conservative fill (SL counted first).',
  '',
  ...fmt('Top 10 — 5m Timeframe (2003-2026)', m5Results),
  ...fmt('Top 10 — 1m Timeframe (2024-2026, LDN+NY Killzone)', m1Results),
].join('\n');

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'stepg.md'), report + '\n', 'utf8');
console.log(report);
