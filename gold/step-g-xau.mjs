// Engine 2 XAUUSD (Gold) High-Win-Rate Fixed R:R Sweep (2003-2026).
// Tests Fixed TP/SL ratios: 1:1 (target >= 65% WR) and 1:0.5 (target ~80% WR).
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

const H4_MS = 4 * 3600 * 1000;
const D1_MS = 24 * 3600 * 1000;
const h4Map = new Map();
const d1Map = new Map();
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

  const b4 = Math.floor(ts / H4_MS) * H4_MS;
  let bar4 = h4Map.get(b4);
  if (!bar4) h4Map.set(b4, { ts: b4, o, h, l, c });
  else {
    if (h > bar4.h) bar4.h = h;
    if (l < bar4.l) bar4.l = l;
    bar4.c = c;
  }

  const bd = Math.floor(ts / D1_MS) * D1_MS;
  let barD = d1Map.get(bd);
  if (!barD) d1Map.set(bd, { ts: bd, o, h, l, c });
  else {
    if (h > barD.h) barD.h = h;
    if (l < barD.l) barD.l = l;
    barD.c = c;
  }
}

const bars4 = Array.from(h4Map.values()).sort((a, b) => a.ts - b.ts);
const barsD = Array.from(d1Map.values()).sort((a, b) => a.ts - b.ts);

function buildDailyTrend(emaLen) {
  const m = new Map();
  let ema = barsD[0]?.c || 0;
  const k = 2 / (emaLen + 1);
  for (const b of barsD) {
    ema = b.c * k + ema * (1 - k);
    m.set(b.ts, b.c >= ema ? 1 : -1);
  }
  return m;
}

const OOS_SPLIT_YEAR = 2019;

function runFixedRR({ rr, slAtr, dEmaLen, h4EmaLen, costPerOz = 0.60, riskPct = 0.01 }) {
  const dailyTrend = buildDailyTrend(dEmaLen);
  let ema4 = bars4[0]?.c || 0;
  const k4 = 2 / (h4EmaLen + 1);
  let atr = 0;
  let prevClose = bars4[0]?.c || 0;
  let pos = null;

  let equity = 10000, peak = equity, maxDD = 0;
  let wins = 0, losses = 0, grossWin = 0, grossLoss = 0;
  let isW = 0, isL = 0, oosW = 0, oosL = 0;

  for (let i = 1; i < bars4.length; i++) {
    const b = bars4[i];
    const tr = Math.max(b.h - b.l, Math.abs(b.h - prevClose), Math.abs(b.l - prevClose));
    atr = i === 1 ? tr : (atr * 13 + tr) / 14;
    ema4 = b.c * k4 + ema4 * (1 - k4);
    prevClose = b.c;
    if (i < 60 || atr <= 0) continue;

    const dTrend = dailyTrend.get(Math.floor(b.ts / D1_MS) * D1_MS) || 0;
    if (pos) {
      let exitPrice = null;
      // Conservative: check SL first if both touched in same 4h bar
      if (b.l <= pos.sl) exitPrice = pos.sl;
      else if (b.h >= pos.tp) exitPrice = pos.tp;

      if (exitPrice !== null) {
        const pnl = (exitPrice - pos.entry - costPerOz) * pos.qty;
        equity += pnl;
        const yr = new Date(b.ts).getUTCFullYear();
        if (pnl > 0) {
          wins++; grossWin += pnl;
          if (yr < OOS_SPLIT_YEAR) isW++; else oosW++;
        } else {
          losses++; grossLoss += Math.abs(pnl);
          if (yr < OOS_SPLIT_YEAR) isL++; else oosL++;
        }
        pos = null;
        if (equity > peak) peak = equity;
        const dd = (peak - equity) / peak * 100;
        if (dd > maxDD) maxDD = dd;
      }
    } else {
      if (dTrend === 1 && b.l <= ema4 && b.c > ema4) {
        const slDist = slAtr * atr;
        const tpDist = slDist * rr;
        pos = {
          entry: b.c,
          sl: b.c - slDist,
          tp: b.c + tpDist,
          qty: (equity * riskPct) / slDist,
        };
      }
    }
  }

  const trades = wins + losses;
  const wr = trades > 0 ? (wins / trades) * 100 : 0;
  const wrIS = (isW + isL) > 0 ? (isW / (isW + isL)) * 100 : 0;
  const wrOOS = (oosW + oosL) > 0 ? (oosW / (oosW + oosL)) * 100 : 0;
  const pf = grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? 99 : 0);
  const ret = ((equity - 10000) / 10000) * 100;
  return { rr, slAtr, dEmaLen, h4EmaLen, trades, wins, losses, wr, wrIS, wrOOS, pf, ret, maxDD };
}

function summarize(rr, targetWr) {
  const res = [];
  for (const dEmaLen of [50, 100, 200]) {
    for (const h4EmaLen of [13, 21, 34]) {
      for (const slAtr of [2.0, 2.5, 3.0, 4.0]) {
        res.push(runFixedRR({ rr, slAtr, dEmaLen, h4EmaLen, costPerOz: 0.60 }));
      }
    }
  }
  res.sort((a, b) => b.wr - a.wr || b.pf - a.pf);
  return { targetWr, top: res.slice(0, 6) };
}

const s11 = summarize(1.0, 65);
const s05 = summarize(0.5, 80);

const startDate = new Date(firstTs).toISOString().slice(0, 10);
const endDate = new Date(lastTs).toISOString().slice(0, 10);

const fmtTable = (title, obj) => [
  `## ${title} (Target Win%: >= ${obj.targetWr}%)`,
  '| D-EMA | 4h-EMA | SL(ATR) | Trades | Win% | IS% | OOS% | PF | Ret% | DD% | Status |',
  '|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|',
  ...obj.top.map(r =>
    `| ${r.dEmaLen} | ${r.h4EmaLen} | ${r.slAtr.toFixed(1)} | ${r.trades} | **${r.wr.toFixed(1)}%** | ${r.wrIS.toFixed(1)}% | ${r.wrOOS.toFixed(1)}% | ${r.pf.toFixed(2)} | ${r.ret.toFixed(1)}% | ${r.maxDD.toFixed(1)}% | ${r.wr >= obj.targetWr ? '**HIT**' : 'BELOW'} |`
  ),
  '',
];

const report = [
  '# Engine 2 XAUUSD Fixed R:R High-Accuracy Sweep (LONG_ONLY | $0.60 Spread+Slippage)',
  `- **Range:** ${startDate} -> ${endDate} | **Raw Rows:** ${rowCount.toLocaleString()}`,
  '- **Note:** Conservative fill (if SL and TP both hit in same 4h bar, SL counted first).',
  '',
  ...fmtTable('1:1 R:R (TP = 1.0x SL)', s11),
  ...fmtTable('1:0.5 R:R (TP = 0.5x SL)', s05),
].join('\n');

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'stepg.md'), report + '\n', 'utf8');
console.log(report);
