// Standalone Engine 2 XAUUSD (Gold) backtest runner (4h EMA Pullback + Daily Trend + ATR 3.0 Trailing).
// Zero external npm packages. Supports both:
//   - datetime_ist,open,high,low,close,volume (IST timestamps, e.g. 2003-2026 Dukascopy dataset)
//   - ts,o,h,l,c,bid,ask (epoch ms/s)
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
  if (Number.isFinite(num) && num > 0) {
    return num < 1e12 ? num * 1000 : num;
  }
  const s = val.trim().replace(' ', 'T');
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s}${isIst ? '+05:30' : 'Z'}`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

// Aggregate into 4h & Daily bars
const H4_MS = 4 * 3600 * 1000;
const D1_MS = 24 * 3600 * 1000;
const h4Map = new Map();
const d1Map = new Map();

let firstTs = Infinity;
let lastTs = 0;
let rowCount = 0;

for (let i = 1; i < lines.length; i++) {
  const line = lines[i];
  if (!line) continue;
  const p = line.split(',');
  const ts = parseTs(p[iTs] || '');
  if (!ts) continue;

  const o = Number(p[iO]);
  const h = Number(p[iH]);
  const l = Number(p[iL]);
  const c = Number(p[iC]);
  if (!Number.isFinite(c) || c <= 0) continue;

  const bid = iBid >= 0 ? Number(p[iBid]) : c - 0.15;
  const ask = iAsk >= 0 ? Number(p[iAsk]) : c + 0.15;
  const spread = Number.isFinite(ask - bid) && ask > bid ? (ask - bid) : 0.30;

  if (ts < firstTs) firstTs = ts;
  if (ts > lastTs) lastTs = ts;
  rowCount++;

  const b4 = Math.floor(ts / H4_MS) * H4_MS;
  let bar4 = h4Map.get(b4);
  if (!bar4) {
    h4Map.set(b4, { ts: b4, o, h, l, c, spread });
  } else {
    if (h > bar4.h) bar4.h = h;
    if (l < bar4.l) bar4.l = l;
    bar4.c = c;
    bar4.spread = spread;
  }

  const bd = Math.floor(ts / D1_MS) * D1_MS;
  let barD = d1Map.get(bd);
  if (!barD) {
    d1Map.set(bd, { ts: bd, o, h, l, c });
  } else {
    if (h > barD.h) barD.h = h;
    if (l < barD.l) barD.l = l;
    barD.c = c;
  }
}

const bars4 = Array.from(h4Map.values()).sort((a, b) => a.ts - b.ts);
const barsD = Array.from(d1Map.values()).sort((a, b) => a.ts - b.ts);

if (bars4.length < 100) {
  console.error(`[FAIL] Too few 4h bars parsed: ${bars4.length} (raw rows: ${rowCount})`);
  process.exit(1);
}

// Daily EMA 50 trend map (1 = bull, -1 = bear)
const dailyTrend = new Map();
let emaD = barsD[0]?.c || 0;
const kD = 2 / (50 + 1);
for (const b of barsD) {
  emaD = b.c * kD + emaD * (1 - kD);
  dailyTrend.set(b.ts, b.c >= emaD ? 1 : -1);
}

// 4h EMA 21 & ATR 14 backtest with ATR 3.0 trailing stop
let ema4 = bars4[0]?.c || 0;
const k4 = 2 / (21 + 1);
let atr = 0;
let prevClose = bars4[0]?.c || 0;

let pos = null; // { dir, entry, stop, qty }
let equity = 10000;
let peak = equity;
let maxDD = 0;
const trades = [];
const RISK_PCT = 0.01;
const ATR_MULT = 3.0;

for (let i = 1; i < bars4.length; i++) {
  const b = bars4[i];
  const tr = Math.max(b.h - b.l, Math.abs(b.h - prevClose), Math.abs(b.l - prevClose));
  atr = i === 1 ? tr : (atr * 13 + tr) / 14;
  ema4 = b.c * k4 + ema4 * (1 - k4);
  prevClose = b.c;

  if (i < 60 || atr <= 0) continue;

  const dayKey = Math.floor(b.ts / D1_MS) * D1_MS;
  const dTrend = dailyTrend.get(dayKey) || 0;

  if (pos) {
    if (pos.dir === 1) {
      const newStop = b.h - ATR_MULT * atr;
      if (newStop > pos.stop) pos.stop = newStop;
      if (b.l <= pos.stop) {
        const pnl = (pos.stop - pos.entry - b.spread) * pos.qty;
        equity += pnl;
        trades.push({ dir: 'LONG', pnl });
        pos = null;
      }
    } else {
      const newStop = b.l + ATR_MULT * atr;
      if (newStop < pos.stop) pos.stop = newStop;
      if (b.h >= pos.stop) {
        const pnl = (pos.entry - pos.stop - b.spread) * pos.qty;
        equity += pnl;
        trades.push({ dir: 'SHORT', pnl });
        pos = null;
      }
    }
    if (equity > peak) peak = equity;
    const dd = (peak - equity) / peak * 100;
    if (dd > maxDD) maxDD = dd;
  } else {
    const riskUsd = equity * RISK_PCT;
    const stopDist = ATR_MULT * atr;
    if (dTrend === 1 && b.l <= ema4 && b.c > ema4) {
      pos = { dir: 1, entry: b.c, stop: b.c - stopDist, qty: riskUsd / stopDist };
    } else if (dTrend === -1 && b.h >= ema4 && b.c < ema4) {
      pos = { dir: -1, entry: b.c, stop: b.c + stopDist, qty: riskUsd / stopDist };
    }
  }
}

const wins = trades.filter(t => t.pnl > 0);
const losses = trades.filter(t => t.pnl <= 0);
const grossWin = wins.reduce((s, t) => s + t.pnl, 0);
const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
const pf = grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? 99 : 0);
const winRate = trades.length > 0 ? (wins.length / trades.length) * 100 : 0;
const netPct = ((equity - 10000) / 10000) * 100;
const verdict = trades.length >= 20 && pf >= 1.15 && maxDD <= 35 ? 'PASS' : 'FAIL';

const startDate = new Date(firstTs).toISOString().slice(0, 10);
const endDate = new Date(lastTs).toISOString().slice(0, 10);

const report = [
  '# Engine 2 XAUUSD (Gold) Step G Report',
  `- **Range:** ${startDate} -> ${endDate}`,
  `- **Raw Rows:** ${rowCount.toLocaleString()}`,
  `- **4h Bars:** ${bars4.length.toLocaleString()} | **Daily Bars:** ${barsD.length.toLocaleString()}`,
  `- **Trades:** ${trades.length} (${wins.length} wins / ${losses.length} losses)`,
  `- **Win Rate:** ${winRate.toFixed(1)}%`,
  `- **Profit Factor:** ${pf.toFixed(2)}`,
  `- **Net Return:** ${netPct.toFixed(2)}% (Start $10,000 -> End $${equity.toFixed(2)})`,
  `- **Max Drawdown:** ${maxDD.toFixed(2)}%`,
  `- **VERDICT:** **${verdict}**`,
].join('\n');

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'stepg.md'), report + '\n', 'utf8');
console.log(report);
