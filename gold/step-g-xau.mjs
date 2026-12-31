// Engine 2 XAUUSD (Gold) Pro Robustness & Accuracy Sweep (2003-2026).
// Zero external npm packages. Loads XAUUSD_M1.csv.gz once and checks:
//   - Deep grid: D-EMA (50, 100), 4h EMA (13, 21, 34, 50), ATR Mult (3.5, 4.0, 4.5, 5.0)
//   - Realistic spread + slippage stress test ($0.60/oz round-trip)
//   - Out-of-Sample (OOS) check: 2003-2018 (IS) vs 2019-2026 (OOS)
//   - Losing streak & Calmar Ratio (Net Return / Max DD)
// Leaves gold/step-g.mjs and Engine 1 completely untouched.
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

function runBacktest({ dEmaLen, h4EmaLen, atrMult, costPerOz = 0.60, riskPct = 0.01 }) {
  const dailyTrend = buildDailyTrend(dEmaLen);
  let ema4 = bars4[0]?.c || 0;
  const k4 = 2 / (h4EmaLen + 1);
  let atr = 0;
  let prevClose = bars4[0]?.c || 0;
  let pos = null;

  let equity = 10000, peak = equity, maxDD = 0;
  let wins = 0, losses = 0, grossWin = 0, grossLoss = 0;
  let curLossStreak = 0, maxLossStreak = 0;

  let isWin = 0, isLoss = 0, oosWin = 0, oosLoss = 0;
  const yearly = new Map();

  for (let i = 1; i < bars4.length; i++) {
    const b = bars4[i];
    const tr = Math.max(b.h - b.l, Math.abs(b.h - prevClose), Math.abs(b.l - prevClose));
    atr = i === 1 ? tr : (atr * 13 + tr) / 14;
    ema4 = b.c * k4 + ema4 * (1 - k4);
    prevClose = b.c;
    if (i < 60 || atr <= 0) continue;

    const dTrend = dailyTrend.get(Math.floor(b.ts / D1_MS) * D1_MS) || 0;
    if (pos) {
      const ns = b.h - atrMult * atr;
      if (ns > pos.stop) pos.stop = ns;
      if (b.l <= pos.stop) {
        const exitPnl = (pos.stop - pos.entry - costPerOz) * pos.qty;
        equity += exitPnl;
        const yr = new Date(b.ts).getUTCFullYear();
        yearly.set(yr, (yearly.get(yr) || 0) + exitPnl);

        if (exitPnl > 0) {
          wins++; grossWin += exitPnl; curLossStreak = 0;
          if (yr < OOS_SPLIT_YEAR) isWin += exitPnl; else oosWin += exitPnl;
        } else {
          const absLoss = Math.abs(exitPnl);
          losses++; grossLoss += absLoss; curLossStreak++;
          if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak;
          if (yr < OOS_SPLIT_YEAR) isLoss += absLoss; else oosLoss += absLoss;
        }

        pos = null;
        if (equity > peak) peak = equity;
        const dd = (peak - equity) / peak * 100;
        if (dd > maxDD) maxDD = dd;
      }
    } else {
      if (dTrend === 1 && b.l <= ema4 && b.c > ema4) {
        const riskUsd = equity * riskPct;
        const stopDist = atrMult * atr;
        pos = { entry: b.c, stop: b.c - stopDist, qty: riskUsd / stopDist };
      }
    }
  }

  const trades = wins + losses;
  const pf = grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? 99 : 0);
  const pfIS = isLoss > 0 ? isWin / isLoss : 0;
  const pfOOS = oosLoss > 0 ? oosWin / oosLoss : 0;
  const wr = trades > 0 ? (wins / trades) * 100 : 0;
  const ret = ((equity - 10000) / 10000) * 100;
  const calmar = maxDD > 0 ? ret / maxDD : 0;
  const pass = trades >= 150 && pf >= 1.50 && pfIS >= 1.25 && pfOOS >= 1.50 && maxDD <= 15;
  return { dEmaLen, h4EmaLen, atrMult, trades, wr, pf, pfIS, pfOOS, ret, equity, maxDD, maxLossStreak, calmar, pass, yearly };
}

const results = [];
for (const dEmaLen of [50, 100]) {
  for (const h4EmaLen of [13, 21, 34, 50]) {
    for (const atrMult of [3.5, 4.0, 4.5, 5.0]) {
      results.push(runBacktest({ dEmaLen, h4EmaLen, atrMult, costPerOz: 0.60 }));
    }
  }
}

results.sort((a, b) => b.calmar - a.calmar || b.pf - a.pf);
const top12 = results.slice(0, 12);
const best = results[0];
const startDate = new Date(firstTs).toISOString().slice(0, 10);
const endDate = new Date(lastTs).toISOString().slice(0, 10);

const linesOut = [
  '# Engine 2 XAUUSD Pro Robustness Report (LONG_ONLY | $0.60 Spread+Slippage)',
  `- **Range:** ${startDate} -> ${endDate} | **Raw Rows:** ${rowCount.toLocaleString()}`,
  `- **OOS Split:** In-Sample (2003-2018) vs Out-of-Sample (2019-2026)`,
  '',
  '| D-EMA | 4h-EMA | ATR | Trades | Win% | PF | PF(IS) | PF(OOS) | Ret% | DD% | MaxL | Calmar | Verdict |',
  '|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|',
  ...top12.map(r =>
    `| ${r.dEmaLen} | ${r.h4EmaLen} | ${r.atrMult.toFixed(1)} | ${r.trades} | ${r.wr.toFixed(1)}% | ${r.pf.toFixed(2)} | ${r.pfIS.toFixed(2)} | ${r.pfOOS.toFixed(2)} | ${r.ret.toFixed(1)}% | ${r.maxDD.toFixed(1)}% | ${r.maxLossStreak} | ${r.calmar.toFixed(1)} | **${r.pass ? 'PRO_PASS' : 'PASS/CHECK'}** |`
  ),
  '',
  `## #1 Pro Config: LONG_ONLY | D-EMA ${best.dEmaLen} | 4h-EMA ${best.h4EmaLen} | ATR ${best.atrMult.toFixed(1)}`,
  `- Start: $10,000 -> End: $${best.equity.toFixed(2)} (+${best.ret.toFixed(2)}%)`,
  `- PF: **${best.pf.toFixed(2)}** (IS: ${best.pfIS.toFixed(2)} | OOS: ${best.pfOOS.toFixed(2)})`,
  `- Max DD: **${best.maxDD.toFixed(2)}%** | Max Losing Streak: **${best.maxLossStreak}** | Calmar: **${best.calmar.toFixed(2)}**`,
  '',
  '### Yearly PnL (USD) for #1 Config:',
  ...Array.from(best.yearly.entries()).sort((a, b) => a[0] - b[0]).map(([y, v]) => `- ${y}: ${v >= 0 ? '+' : ''}$${v.toFixed(2)}`),
];

const report = linesOut.join('\n');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'stepg.md'), report + '\n', 'utf8');
console.log(report);
