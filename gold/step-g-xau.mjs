// Engine 2 XAUUSD (Gold) Daily 5-6 Trades/Day High-Accuracy Scanner (2003-2026).
// Filters strictly for high-frequency setups (~4.5 to 8+ trades/day) ranked by Win%.
// CALL (BUY) & PUT (SELL) combined. Zero external npm packages. Engine 1 untouched.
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
const iO = pick('o', 'open'), iH = pick('h', 'high'), iL = pick('l', 'low'), iC = pick('c', 'close');
const isIst = header.includes('datetime_ist');

function parseTs(val) {
  const num = Number(val);
  if (Number.isFinite(num) && num > 0) return num < 1e12 ? num * 1000 : num;
  const s = val.trim().replace(' ', 'T');
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s}${isIst ? '+05:30' : 'Z'}`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

const M5_MS = 5 * 60 * 1000, M15_MS = 15 * 60 * 1000, H1_MS = 60 * 60 * 1000;
const m5Map = new Map(), m15Map = new Map(), h1Map = new Map(), daySet = new Set();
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
    else { if (h > b.h) b.h = h; if (l < b.l) b.l = l; b.c = c; }
  };
  agg(m5Map, Math.floor(ts / M5_MS) * M5_MS);
  agg(m15Map, Math.floor(ts / M15_MS) * M15_MS);
  agg(h1Map, Math.floor(ts / H1_MS) * H1_MS);
}

const bars5 = Array.from(m5Map.values()).sort((a, b) => a.ts - b.ts);
const bars15 = Array.from(m15Map.values()).sort((a, b) => a.ts - b.ts);
const bars1h = Array.from(h1Map.values()).sort((a, b) => a.ts - b.ts);
const tradingDays = Math.max(1, daySet.size);

function computeInd(bars) {
  const n = bars.length;
  const ema9 = new Float64Array(n), ema21 = new Float64Array(n), ema50 = new Float64Array(n);
  const atr = new Float64Array(n), rsi = new Float64Array(n), macdHist = new Float64Array(n);
  let e9 = bars[0]?.c || 0, e21 = e9, e50 = e9, e12 = e9, e26 = e9, sig = 0, a = 0, avgG = 0, avgL = 0;

  for (let i = 0; i < n; i++) {
    const b = bars[i], p = i > 0 ? bars[i - 1] : b;
    e9 = b.c * (2 / 10) + e9 * (1 - 2 / 10);
    e21 = b.c * (2 / 22) + e21 * (1 - 2 / 22);
    e50 = b.c * (2 / 51) + e50 * (1 - 2 / 51);
    ema9[i] = e9; ema21[i] = e21; ema50[i] = e50;

    e12 = b.c * (2 / 13) + e12 * (1 - 2 / 13);
    e26 = b.c * (2 / 27) + e26 * (1 - 2 / 27);
    const macd = e12 - e26;
    sig = macd * (2 / 10) + sig * (1 - 2 / 10);
    macdHist[i] = macd - sig;

    const tr = Math.max(b.h - b.l, Math.abs(b.h - p.c), Math.abs(b.l - p.c));
    a = i === 0 ? tr : (a * 13 + tr) / 14;
    atr[i] = a;

    const diff = b.c - p.c;
    avgG = i === 0 ? Math.max(0, diff) : (avgG * 13 + Math.max(0, diff)) / 14;
    avgL = i === 0 ? Math.max(0, -diff) : (avgL * 13 + Math.max(0, -diff)) / 14;
    rsi[i] = 100 - 100 / (1 + (avgL === 0 ? 100 : avgG / avgL));
  }
  return { ema9, ema21, ema50, atr, rsi, macdHist };
}

const i1h = computeInd(bars1h), i15 = computeInd(bars15), i5 = computeInd(bars5);
const h1Ctx = new Map(), m15Ctx = new Map();

for (let i = 50; i < bars1h.length; i++) {
  const b = bars1h[i];
  const dir = b.c > i1h.ema21[i] ? 1 : -1;
  h1Ctx.set(b.ts, { dir, macd: i1h.macdHist[i] });
}
for (let i = 25; i < bars15.length; i++) {
  const b = bars15[i];
  m15Ctx.set(b.ts, { up: b.c > i15.ema21[i], dn: b.c < i15.ema21[i] });
}

const NAMES = ['1hTrend', '1hMACD', '15mDir', 'EMA9_PB', 'EMA21_PB', 'Sweep', 'RSI_OK', 'Candle', 'Killzone'];
const n = bars5.length;
const bullMask = new Uint16Array(n), bearMask = new Uint16Array(n);

for (let i = 60; i < n; i++) {
  const b = bars5[i], p = bars5[i - 1];
  const c1 = h1Ctx.get(Math.floor(b.ts / H1_MS) * H1_MS);
  const c15 = m15Ctx.get(Math.floor(b.ts / M15_MS) * M15_MS);
  let hi15 = -Infinity, lo15 = Infinity;
  for (let j = i - 15; j < i; j++) { if (bars5[j].h > hi15) hi15 = bars5[j].h; if (bars5[j].l < lo15) lo15 = bars5[j].l; }
  const hr = new Date(b.ts).getUTCHours();
  let bm = 0, sm = 0;

  if (c1?.dir === 1) bm |= 1; else if (c1?.dir === -1) sm |= 1;
  if (c1?.macd > 0) bm |= 2; else if (c1?.macd < 0) sm |= 2;
  if (c15?.up) bm |= 4; else if (c15?.dn) sm |= 4;
  if (b.l <= i5.ema9[i] && b.c > i5.ema9[i]) bm |= 8;
  if (b.h >= i5.ema9[i] && b.c < i5.ema9[i]) sm |= 8;
  if (b.l <= i5.ema21[i] && b.c > i5.ema21[i]) bm |= 16;
  if (b.h >= i5.ema21[i] && b.c < i5.ema21[i]) sm |= 16;
  if (b.l < lo15 && b.c > lo15) bm |= 32;
  if (b.h > hi15 && b.c < hi15) sm |= 32;
  if (i5.rsi[i] >= 40 && i5.rsi[i] <= 70) bm |= 64;
  if (i5.rsi[i] >= 30 && i5.rsi[i] <= 60) sm |= 64;
  if (b.c > b.o) bm |= 128;
  if (b.c < b.o) sm |= 128;
  if (hr >= 7 && hr < 18) { bm |= 256; sm |= 256; }

  bullMask[i] = bm; bearMask[i] = sm;
}

const out11B = new Int8Array(n), out11S = new Int8Array(n);
const out05B = new Int8Array(n), out05S = new Int8Array(n);
const MAX_LOOK = 120;

function evalOutcome(i, dir, rr, slAtr) {
  const entry = bars5[i].c, slD = slAtr * i5.atr[i];
  if (slD <= 0) return 0;
  const sl = dir === 1 ? entry - slD : entry + slD;
  const tp = dir === 1 ? entry + slD * rr : entry - slD * rr;
  const end = Math.min(n - 1, i + MAX_LOOK);
  for (let j = i + 1; j <= end; j++) {
    const bj = bars5[j];
    if (dir === 1) { if (bj.l <= sl) return -1; if (bj.h >= tp) return 1; }
    else { if (bj.h >= sl) return -1; if (bj.l <= tp) return 1; }
  }
  return 0;
}

for (let i = 60; i < n - 1; i++) {
  if (i5.atr[i] <= 0) continue;
  out11B[i] = evalOutcome(i, 1, 1.0, 4.0);
  out11S[i] = evalOutcome(i, -1, 1.0, 4.0);
  out05B[i] = evalOutcome(i, 1, 0.5, 4.0);
  out05S[i] = evalOutcome(i, -1, 0.5, 4.0);
}

const masks = [];
function gen(start, k, cur) {
  if (k === 0) { if (cur & 1) masks.push(cur); return; }
  for (let i = start; i < 9; i++) gen(i + 1, k - 1, cur | (1 << i));
}
gen(0, 2, 0); gen(0, 3, 0); gen(0, 4, 0);

const maskLabel = m => NAMES.filter((_, k) => m & (1 << k)).join(' + ');
const MIN_TPD = 4.5;
const MIN_T = Math.floor(tradingDays * MIN_TPD);
const r11 = [], r05 = [];

for (const m of masks) {
  let w1 = 0, l1 = 0, w5 = 0, l5 = 0;
  for (let i = 60; i < n - 1; i++) {
    if ((bullMask[i] & m) === m) {
      if (out11B[i] === 1) w1++; else if (out11B[i] === -1) l1++;
      if (out05B[i] === 1) w5++; else if (out05B[i] === -1) l5++;
    } else if ((bearMask[i] & m) === m) {
      if (out11S[i] === 1) w1++; else if (out11S[i] === -1) l1++;
      if (out05S[i] === 1) w5++; else if (out05S[i] === -1) l5++;
    }
  }
  const t1 = w1 + l1, t5 = w5 + l5;
  if (t1 >= MIN_T) r11.push({ m, t: t1, tpd: t1 / tradingDays, wr: (w1 / t1) * 100 });
  if (t5 >= MIN_T) r05.push({ m, t: t5, tpd: t5 / tradingDays, wr: (w5 / t5) * 100 });
}

r11.sort((a, b) => b.wr - a.wr);
r05.sort((a, b) => b.wr - a.wr);

const fmt = (title, rows) => [
  `## ${title} (Min >= ${MIN_TPD} trades/day)`,
  '| Rank | Merged Factors | Total Trades | Avg /Day | Win% |',
  '|---:|---|---:|---:|---:|',
  ...rows.slice(0, 10).map((r, idx) =>
    `| ${idx + 1} | ${maskLabel(r.m)} | ${r.t} | **${r.tpd.toFixed(2)}** | **${r.wr.toFixed(1)}%** |`
  ),
  '',
];

const report = [
  `# Engine 2 XAUUSD 5-6 Trades/Day Scanner (SL=4.0 ATR | 2003-2026)`,
  `- **Trading Days:** ${tradingDays} | **Min Trades Filter:** ${MIN_T} (~${MIN_TPD}/day)`,
  ...fmt('Top 10 — 1:1 R:R (Daily 5-6+ Trades)', r11),
  ...fmt('Top 10 — 1:0.5 R:R (Daily 5-6+ Trades)', r05),
].join('\n');

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'stepg.md'), report + '\n', 'utf8');
console.log(report);
