// Standalone Engine 2 XAUUSD (Gold) Multi-Parameter Sweep (2003-2026).
// Zero external npm packages. Loads XAUUSD_M1.csv.gz once and sweeps:
//   - Mode: BOTH (Long+Short) vs LONG_ONLY
//   - Daily EMA: 50, 100, 200
//   - ATR Trailing Multiplier: 2.5, 3.0, 4.0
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
const iBid = pick('bid');
const iAsk = pick('ask');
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

  const bid = iBid >= 0 ? Number(p[iBid]) : c - 0.15;
  const ask = iAsk >= 0 ? Number(p[iAsk]) : c + 0.15;
  const spread = Number.isFinite(ask - bid) && ask > bid ? (ask - bid) : 0.30;

  if (ts < firstTs) firstTs = ts;
  if (ts > lastTs) lastTs = ts;
  rowCount++;

  const b4 = Math.floor(ts / H4_MS) * H4_MS;
  let bar4 = h4Map.get(b4);
  if (!bar4) h4Map.set(b4, { ts: b4, o, h, l, c, spread });
  else {
    if (h > bar4.h) bar4.h = h;
    if (l < bar4.l) bar4.l = l;
    bar4.c = c;
    bar4.spread = spread;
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

function runBacktest({ mode, dEmaLen, atrMult, h4EmaLen = 21, riskPct = 0.01 }) {
  const dailyTrend = buildDailyTrend(dEmaLen);
  let ema4 = bars4[0]?.c || 0;
  const k4 = 2 / (h4EmaLen + 1);
  let atr = 0;
  let prevClose = bars4[0]?.c || 0;
  let pos = null;
  let equity = 10000, peak = equity, maxDD = 0;
  let wins = 0, losses = 0, grossWin = 0, grossLoss = 0;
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
      let exitPnl = null;
      if (pos.dir === 1) {
        const ns = b.h - atrMult * atr;
        if (ns > pos.stop) pos.stop = ns;
        if (b.l <= pos.stop) exitPnl = (pos.stop - pos.entry - b.spread) * pos.qty;
      } else {
        const ns = b.l + atrMult * atr;
        if (ns < pos.stop) pos.stop = ns;
        if (b.h >= pos.stop) exitPnl = (pos.entry - pos.stop - b.spread) * pos.qty;
      }
      if (exitPnl !== null) {
        equity += exitPnl;
        if (exitPnl > 0) { wins++; grossWin += exitPnl; }
        else { losses++; grossLoss += Math.abs(exitPnl); }
        const yr = new Date(b.ts).getUTCFullYear();
        yearly.set(yr, (yearly.get(yr) || 0) + exitPnl);
        pos = null;
        if (equity > peak) peak = equity;
        const dd = (peak - equity) / peak * 100;
        if (dd > maxDD) maxDD = dd;
      }
    } else {
      const riskUsd = equity * riskPct;
      const stopDist = atrMult * atr;
      if (dTrend === 1 && b.l <= ema4 && b.c > ema4) {
        pos = { dir: 1, entry: b.c, stop: b.c - stopDist, qty: riskUsd / stopDist };
      } else if (mode === 'BOTH' && dTrend === -1 && b.h >= ema4 && b.c < ema4) {
        pos = { dir: -1, entry: b.c, stop: b.c + stopDist, qty: riskUsd / stopDist };
      }
    }
  }

  const trades = wins + losses;
  const pf = grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? 99 : 0);
  const wr = trades > 0 ? (wins / trades) * 100 : 0;
  const ret = ((equity - 10000) / 10000) * 100;
  const verdict = trades >= 20 && pf >= 1.15 && maxDD <= 35 ? 'PASS' : 'FAIL';
  return { mode, dEmaLen, atrMult, trades, wins, losses, wr, pf, ret, equity, maxDD, verdict, yearly };
}

const results = [];
for (const mode of ['BOTH', 'LONG_ONLY']) {
  for (const dEmaLen of [50, 100, 200]) {
    for (const atrMult of [2.5, 3.0, 4.0]) {
      results.push(runBacktest({ mode, dEmaLen, atrMult }));
    }
  }
}

results.sort((a, b) => b.pf - a.pf || b.ret - a.ret);
const best = results[0];
const startDate = new Date(firstTs).toISOString().slice(0, 10);
const endDate = new Date(lastTs).toISOString().slice(0, 10);

const linesOut = [
  '# Engine 2 XAUUSD (Gold) Step G Sweep Report',
  `- **Range:** ${startDate} -> ${endDate} | **Raw Rows:** ${rowCount.toLocaleString()}`,
  `- **4h Bars:** ${bars4.length.toLocaleString()} | **Daily Bars:** ${barsD.length.toLocaleString()}`,
  '',
  '| Mode | D-EMA | ATR | Trades | Win% | PF | Net Ret% | Max DD% | Verdict |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---|',
  ...results.map(r =>
    `| ${r.mode} | ${r.dEmaLen} | ${r.atrMult.toFixed(1)} | ${r.trades} | ${r.wr.toFixed(1)}% | ${r.pf.toFixed(2)} | ${r.ret.toFixed(1)}% | ${r.maxDD.toFixed(1)}% | **${r.verdict}** |`
  ),
  '',
  `## Best Config: ${best.mode} | D-EMA ${best.dEmaLen} | ATR ${best.atrMult.toFixed(1)} -> VERDICT: **${best.verdict}**`,
  `- Start: $10,000 -> End: $${best.equity.toFixed(2)} (${best.ret.toFixed(2)}%) | PF: ${best.pf.toFixed(2)} | Max DD: ${best.maxDD.toFixed(2)}%`,
  '',
  '### Yearly PnL (USD) for Best Config:',
  ...Array.from(best.yearly.entries()).sort((a, b) => a[0] - b[0]).map(([y, v]) => `- ${y}: ${v >= 0 ? '+' : ''}$${v.toFixed(2)}`),
];

const report = linesOut.join('\n');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'stepg.md'), report + '\n', 'utf8');
console.log(report);
