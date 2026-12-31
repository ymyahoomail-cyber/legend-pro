// Engine 2 XAUUSD (Gold) High-Accuracy 6-to-8 Factor Deep Confluence Scanner (2003-2026).
// Upgrades: 5, 6, 7 & 8 factor merges + London/NY Killzone filter + SL=5.0/6.0 ATR noise cushion.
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
const iO = pick('o', 'open');
const iH = pick('h', 'high');
const iL = pick('l', 'low');
const iC = pick('c', 'close');
const isIst = header.includes('datetime_ist');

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

function computeInd(bars) {
  const n = bars.length;
  const ema9 = new Float64Array(n), ema21 = new Float64Array(n), ema50 = new Float64Array(n);
  const atr = new Float64Array(n), rsi = new Float64Array(n);
  const macdHist = new Float64Array(n), adx = new Float64Array(n);
  const bbUp = new Float64Array(n), bbLo = new Float64Array(n);

  let e9 = bars[0]?.c || 0, e21 = e9, e50 = e9, e12 = e9, e26 = e9, sig = 0;
  let a = 0, avgG = 0, avgL = 0, smTr = 0, smPdm = 0, smMdm = 0, dxSm = 0;
  let sum = 0, sumSq = 0;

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

    const up = b.h - p.h, dn = p.l - b.l;
    const pdm = up > dn && up > 0 ? up : 0, mdm = dn > up && dn > 0 ? dn : 0;
    smTr = i === 0 ? tr : smTr - smTr / 14 + tr;
    smPdm = i === 0 ? pdm : smPdm - smPdm / 14 + pdm;
    smMdm = i === 0 ? mdm : smMdm - smMdm / 14 + mdm;
    const pdi = smTr > 0 ? (smPdm / smTr) * 100 : 0;
    const mdi = smTr > 0 ? (smMdm / smTr) * 100 : 0;
    const dx = (pdi + mdi) > 0 ? (Math.abs(pdi - mdi) / (pdi + mdi)) * 100 : 0;
    dxSm = i === 0 ? dx : (dxSm * 13 + dx) / 14;
    adx[i] = dxSm;

    sum += b.c; sumSq += b.c * b.c;
    if (i >= 20) {
      const old = bars[i - 20].c;
      sum -= old; sumSq -= old * old;
      const mean = sum / 20;
      const sd = Math.sqrt(Math.max(0, sumSq / 20 - mean * mean));
      bbUp[i] = mean + 2 * sd; bbLo[i] = mean - 2 * sd;
    }
  }
  return { ema9, ema21, ema50, atr, rsi, macdHist, adx, bbUp, bbLo };
}

const i1h = computeInd(bars1h);
const i15 = computeInd(bars15);
const i5 = computeInd(bars5);

const h1MapCtx = new Map();
for (let i = 50; i < bars1h.length; i++) {
  const b = bars1h[i];
  const dir = i1h.ema21[i] > i1h.ema50[i] && b.c > i1h.ema21[i] ? 1
    : (i1h.ema21[i] < i1h.ema50[i] && b.c < i1h.ema21[i] ? -1 : 0);
  h1MapCtx.set(b.ts, { dir, macd: i1h.macdHist[i], adx: i1h.adx[i] });
}

const m15MapCtx = new Map();
for (let i = 30; i < bars15.length; i++) {
  const b = bars15[i];
  m15MapCtx.set(b.ts, {
    up: b.c > i15.ema21[i] && i15.rsi[i] > 50,
    dn: b.c < i15.ema21[i] && i15.rsi[i] < 50,
  });
}

// 11 factors (added Bit 10: LDN+NY Killzone 07:00-18:00 UTC / 12:30-23:30 IST)
const NAMES = ['1hTrend', '1hADX', '1hMACD', '15mDir', 'Sweep', 'SR_Rej', 'FVG', 'BB', 'RSI', 'Candle', 'Killzone'];
const n = bars5.length;
const bullMask = new Uint16Array(n);
const bearMask = new Uint16Array(n);

for (let i = 60; i < n; i++) {
  const b = bars5[i], p = bars5[i - 1], p2 = bars5[i - 2];
  const c1 = h1MapCtx.get(Math.floor(b.ts / H1_MS) * H1_MS);
  const c15 = m15MapCtx.get(Math.floor(b.ts / M15_MS) * M15_MS);

  let hi20 = -Infinity, lo20 = Infinity;
  for (let j = i - 20; j < i; j++) {
    if (bars5[j].h > hi20) hi20 = bars5[j].h;
    if (bars5[j].l < lo20) lo20 = bars5[j].l;
  }

  const rng = b.h - b.l || 1e-9;
  const body = Math.abs(b.c - b.o);
  const hr = new Date(b.ts).getUTCHours();
  let bm = 0, sm = 0;

  if (c1?.dir === 1) bm |= 1;
  if (c1?.dir === -1) sm |= 1;
  if (c1 && c1.adx > 22) { bm |= 2; sm |= 2; }
  if (c1 && c1.macd > 0) bm |= 4;
  if (c1 && c1.macd < 0) sm |= 4;
  if (c15?.up) bm |= 8;
  if (c15?.dn) sm |= 8;
  if ((b.l < lo20 || p.l < lo20) && b.c > lo20) bm |= 16;
  if ((b.h > hi20 || p.h > hi20) && b.c < hi20) sm |= 16;
  if (b.l <= lo20 * 1.0005 && (Math.min(b.o, b.c) - b.l) / rng > 0.35) bm |= 32;
  if (b.h >= hi20 * 0.9995 && (b.h - Math.max(b.o, b.c)) / rng > 0.35) sm |= 32;
  if (b.l > p2.h && b.c > b.o) bm |= 64;
  if (b.h < p2.l && b.c < b.o) sm |= 64;
  if (b.l <= i5.bbLo[i] && b.c > i5.bbLo[i]) bm |= 128;
  if (b.h >= i5.bbUp[i] && b.c < i5.bbUp[i]) sm |= 128;
  if (i5.rsi[i] >= 35 && i5.rsi[i] <= 65 && b.c > i5.ema9[i]) bm |= 256;
  if (i5.rsi[i] >= 35 && i5.rsi[i] <= 65 && b.c < i5.ema9[i]) sm |= 256;
  if (b.c > b.o && (b.c > p.h || body / rng > 0.55)) bm |= 512;
  if (b.c < b.o && (b.c < p.l || body / rng > 0.55)) sm |= 512;
  if (hr >= 7 && hr < 18) { bm |= 1024; sm |= 1024; }

  bullMask[i] = bm;
  bearMask[i] = sm;
}

const MAX_LOOK = 180; // up to 15 hours on 5m
function evalOutcome(i, dir, rr, slAtr) {
  const entry = bars5[i].c, slD = slAtr * i5.atr[i];
  if (slD <= 0) return 0;
  const sl = dir === 1 ? entry - slD : entry + slD;
  const tp = dir === 1 ? entry + slD * rr : entry - slD * rr;
  const end = Math.min(n - 1, i + MAX_LOOK);
  for (let j = i + 1; j <= end; j++) {
    const bj = bars5[j];
    if (dir === 1) {
      if (bj.l <= sl) return -1;
      if (bj.h >= tp) return 1;
    } else {
      if (bj.h >= sl) return -1;
      if (bj.l <= tp) return 1;
    }
  }
  return 0;
}

// Generate all 5, 6, and 7-factor bitmasks containing Bit 0 (1hTrend) + at least 1 structure factor
const masks = [];
function gen(start, k, cur) {
  if (k === 0) {
    if ((cur & 1) && (cur & (16 | 32 | 64))) masks.push(cur);
    return;
  }
  for (let i = start; i < 11; i++) gen(i + 1, k - 1, cur | (1 << i));
}
gen(0, 5, 0);
gen(0, 6, 0);
gen(0, 7, 0);

function maskLabel(m) {
  const out = [];
  for (let k = 0; k < 11; k++) if (m & (1 << k)) out.push(NAMES[k]);
  return out.join(' + ');
}

function scanSL(slAtr) {
  const out11B = new Int8Array(n), out11S = new Int8Array(n);
  const out05B = new Int8Array(n), out05S = new Int8Array(n);
  for (let i = 60; i < n - 1; i++) {
    if (i5.atr[i] <= 0) continue;
    out11B[i] = evalOutcome(i, 1, 1.0, slAtr);
    out11S[i] = evalOutcome(i, -1, 1.0, slAtr);
    out05B[i] = evalOutcome(i, 1, 0.5, slAtr);
    out05S[i] = evalOutcome(i, -1, 0.5, slAtr);
  }
  const r11 = [], r05 = [];
  const MIN_T = 50;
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
    if (t1 >= MIN_T) r11.push({ m, t: t1, w: w1, wr: (w1 / t1) * 100, slAtr });
    if (t5 >= MIN_T) r05.push({ m, t: t5, w: w5, wr: (w5 / t5) * 100, slAtr });
  }
  return { r11, r05 };
}

console.log(`[SCAN] Scanning ${masks.length} (5/6/7-factor) combos at SL=5.0 & 6.0 ATR...`);
const s5 = scanSL(5.0);
const s6 = scanSL(6.0);
const all11 = [...s5.r11, ...s6.r11].sort((a, b) => b.wr - a.wr || b.t - a.t);
const all05 = [...s5.r05, ...s6.r05].sort((a, b) => b.wr - a.wr || b.t - a.t);

const fmt = (title, rows, tgt) => [
  `## ${title} (Min Trades: 50 | Target: >= ${tgt}%)`,
  '| Rank | SL(ATR) | Merged Factors | Trades | Wins | Win% | Status |',
  '|---:|---:|---|---:|---:|---:|---|',
  ...rows.slice(0, 10).map((r, idx) =>
    `| ${idx + 1} | ${r.slAtr.toFixed(1)} | ${maskLabel(r.m)} | ${r.t} | ${r.w} | **${r.wr.toFixed(1)}%** | ${r.wr >= tgt ? '**HIT**' : 'BELOW'} |`
  ),
  '',
];

const report = [
  '# Engine 2 XAUUSD Deep 5/6/7-Factor + Killzone + SL 5/6 ATR Report (2003-2026)',
  `- **Combos Tested:** ${masks.length * 2} (${masks.length} combos x 2 SL levels) | **Bars:** ${n.toLocaleString()} (${tradingDays} days)`,
  '- **Note:** Conservative fill (SL counted first), CALL + PUT combined.',
  '',
  ...fmt('Top 10 — 1:1 R:R (Target >= 65%)', all11, 65),
  ...fmt('Top 10 — 1:0.5 R:R (Target >= 80%)', all05, 80),
].join('\n');

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'stepg.md'), report + '\n', 'utf8');
console.log(report);
