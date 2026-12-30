// STEP G: Engine 2 Multi-Asset Final Research Run
// Frozen Strategy: 4h G7_EMA_PULLBACK + dtrend + ATR 3.0 trail, BUY & SELL, NY 17:00 (DST) candles, hold 15 days.
// New file only. Node 22, no npm. Zero-delete.
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { getISTDayKey, isWeekendIST } from './config.mjs';
import { buildAllIndicators } from './indicators.mjs';
import { GOLD_STRATEGIES, precomputeDWM } from './strategies.mjs';

const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const DATA = arg('--data', 'multi-data');
const OUT = arg('--out', 'engine2-report');

const HOLD_MS = 15 * 86400000;
const ATR_MULT = 3.0;
const MAX_DAILY_SL = 3;
const PLACEBO_RUNS = 500;
const SEED = 20261231;

// ASSUMED per-instrument slippage + baseline swap (OANDA live swap rates vary daily).
const SPECS = {
  XAGUSD: { crypto: false, slip: 0.015, swapNight: 0.004, defaultSpread: 0.03 },
  WTI:    { crypto: false, slip: 0.020, swapNight: 0.010, defaultSpread: 0.04 },
  EURUSD: { crypto: false, slip: 0.00010, swapNight: 0.00008, defaultSpread: 0.00014 },
  GBPUSD: { crypto: false, slip: 0.00012, swapNight: 0.00009, defaultSpread: 0.00018 },
  USDJPY: { crypto: false, slip: 0.012, swapNight: 0.010, defaultSpread: 0.016 },
  AUDUSD: { crypto: false, slip: 0.00010, swapNight: 0.00006, defaultSpread: 0.00015 },
  USDCAD: { crypto: false, slip: 0.00012, swapNight: 0.00007, defaultSpread: 0.00018 },
  USDCHF: { crypto: false, slip: 0.00012, swapNight: 0.00007, defaultSpread: 0.00018 },
  BTCUSD: { crypto: true,  slip: 15.0,  swapNight: 8.0,   defaultSpread: 25.0 },
  ETHUSD: { crypto: true,  slip: 1.0,   swapNight: 0.5,   defaultSpread: 2.0 },
};

function mulberry32(a) {
  return function () {
    let t = (a += 0x6D2B79F5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const nyFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false,
});
function getNYParts(ts) {
  const parts = nyFmt.formatToParts(new Date(ts));
  const m = {};
  for (const p of parts) m[p.type] = p.value;
  return { y: +m.year, mo: +m.month, d: +m.day, h: (+m.hour) % 24, mi: +m.minute };
}
function getNYTradingDayKey(ts, isCrypto) {
  const p = getNYParts(ts + 7 * 3600000);
  const dt = new Date(Date.UTC(p.y, p.mo - 1, p.d));
  if (!isCrypto) {
    const dow = dt.getUTCDay();
    if (dow === 0) dt.setUTCDate(dt.getUTCDate() + 1);
    if (dow === 6) dt.setUTCDate(dt.getUTCDate() + 2);
  }
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}
function getNY4hBucket(ts, isCrypto) {
  const p = getNYParts(ts);
  const block = Math.floor(((p.h + 7) % 24) / 4);
  return `${getNYTradingDayKey(ts, isCrypto)}#${block}`;
}

function loadAsset(sym) {
  const fp = path.join(DATA, `${sym}_M1.csv.gz`);
  if (!fs.existsSync(fp)) return null;
  const lines = zlib.gunzipSync(fs.readFileSync(fp)).toString('utf8').split(/\r?\n/);
  const nMax = lines.length;
  const ts = new Float64Array(nMax), o = new Float32Array(nMax), h = new Float32Array(nMax), l = new Float32Array(nMax), c = new Float32Array(nMax), sp = new Float32Array(nMax);
  let n = 0, last = 0;
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const x = lines[i].split(',');
    const t = +x[0], vo = +x[1], vh = +x[2], vl = +x[3], vc = +x[4];
    const bid = +x[5], ask = +x[6];
    if (!(t > last) || !(vo > 0 && vh > 0 && vl > 0 && vc > 0)) continue;
    last = t; ts[n] = t; o[n] = vo; h[n] = vh; l[n] = vl; c[n] = vc;
    sp[n] = (ask > bid && bid > 0) ? (ask - bid) : 0;
    n++;
  }
  return { n, ts, o, h, l, c, sp };
}

function resampleNY(m, mode, isCrypto) {
  const out = [];
  let curKey = null, cur = null;
  for (let i = 0; i < m.n; i++) {
    const t = m.ts[i];
    const key = mode === '1d' ? getNYTradingDayKey(t, isCrypto) : getNY4hBucket(t, isCrypto);
    if (key !== curKey) {
      if (cur) cur.closeTs = t;
      curKey = key;
      cur = { openTs: t, closeTs: t + (mode === '1d' ? 86400000 : 14400000), o: m.o[i], h: m.h[i], l: m.l[i], c: m.c[i] };
      out.push(cur);
    } else {
      if (m.h[i] > cur.h) cur.h = m.h[i];
      if (m.l[i] < cur.l) cur.l = m.l[i];
      cur.c = m.c[i];
    }
  }
  return out;
}

function htfTrend(barsTF, htf) {
  const k = 2 / 51, out = new Int8Array(barsTF.length);
  let j = 0, ema = htf[0].c, dir = 0;
  for (let i = 0; i < barsTF.length; i++) {
    while (j < htf.length && htf[j].closeTs <= barsTF[i].closeTs) {
      ema = htf[j].c * k + ema * (1 - k);
      if (j >= 50) dir = htf[j].c > ema ? 1 : -1;
      j++;
    }
    out[i] = dir;
  }
  return out;
}

function lowerBound(m, t) {
  let a = 0, b = m.n;
  while (a < b) { const x = (a + b) >> 1; if (m.ts[x] < t) a = x + 1; else b = x; }
  return a;
}

function simulate(sym, spec, m, h4, ind, list, costMult = 1, swapMult = 1) {
  const trades = [], slDay = new Map();
  let busy = 0;
  for (const s of list) {
    const bar = h4[s.k];
    if (bar.closeTs < busy) continue;
    if (!spec.crypto && isWeekendIST(bar.closeTs)) continue;
    const day = getISTDayKey(bar.closeTs);
    if ((slDay.get(day) || 0) >= MAX_DAILY_SL) continue;
    const next = h4[s.k + 1];
    if (!next) continue;
    let i = lowerBound(m, next.openTs);
    if (i >= m.n || m.ts[i] >= next.closeTs) continue;

    const entry = m.o[i], d = s.dir;
    const spread = m.sp[i] > 0 ? m.sp[i] : spec.defaultSpread;
    const cost = (spread + spec.slip) * costMult;
    const atrEntry = ind.atr[s.k] || Math.abs(entry * 0.002);
    const risk = Math.max(Math.abs(entry - s.slRef) + atrEntry * 0.5, atrEntry * 0.5, spread * 2);
    let sl = entry - d * risk;
    let result = 'TIME', exit = entry, exitTs = m.ts[i];
    const entryTs = m.ts[i];
    const end = entryTs + HOLD_MS;
    let tfIdx = s.k + 1;

    for (; i < m.n && m.ts[i] < end; i++) {
      const barOpen = m.o[i], hi = m.h[i], lo = m.l[i];
      exitTs = m.ts[i] + 60000;
      while (tfIdx < h4.length && h4[tfIdx].closeTs <= m.ts[i]) {
        const closedAtr = ind.atr[tfIdx] || atrEntry;
        const cand = h4[tfIdx].c - d * (ATR_MULT * closedAtr);
        if (d === 1 ? cand > sl : cand < sl) sl = cand;
        tfIdx++;
      }
      if (d === 1 ? barOpen <= sl : barOpen >= sl) {
        result = (d === 1 ? barOpen >= entry : barOpen <= entry) ? 'TRAIL' : 'SL';
        exit = barOpen; break;
      }
      if (d === 1 ? lo <= sl : hi >= sl) {
        result = (d === 1 ? sl >= entry : sl <= entry) ? 'TRAIL' : 'SL';
        exit = sl; break;
      }
      exit = m.c[i];
    }

    busy = exitTs;
    if (result === 'SL') slDay.set(day, (slDay.get(day) || 0) + 1);
    const nights = Math.max(0, Math.floor((exitTs - entryTs) / 86400000));
    const swapCost = nights * spec.swapNight * swapMult;
    const netR = (d * (exit - entry) - cost - swapCost) / risk;
    trades.push({ sym, entryTs, exitTs, d, netR });
  }
  return trades;
}

function stats(trades, spanDays = 1) {
  const n = trades.length;
  let sum = 0, gp = 0, gl = 0, eq = 0, peak = 0, dd = 0;
  for (const x of trades) {
    sum += x.netR;
    if (x.netR > 0) gp += x.netR; else gl -= x.netR;
    eq += x.netR; if (eq > peak) peak = eq; if (peak - eq > dd) dd = peak - eq;
  }
  return {
    trades: n,
    perDay: +(n / Math.max(1, spanDays)).toFixed(3),
    avgNetR: n ? +(sum / n).toFixed(3) : 0,
    pf: gl ? +(gp / gl).toFixed(2) : 0,
    maxDD: +dd.toFixed(1),
    totalR: +sum.toFixed(2),
  };
}

function maxConcurrent(trades) {
  const ev = [];
  for (const t of trades) { ev.push([t.entryTs, 1]); ev.push([t.exitTs, -1]); }
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0, mx = 0;
  for (const [, d] of ev) { cur += d; if (cur > mx) mx = cur; }
  return mx;
}

const allTrades = [], allTrades2x = [], allSwap0 = [], allSwap2 = [], perAsset = [], placeboPools = [];
let minTs = Infinity, maxTs = 0;

for (const [sym, spec] of Object.entries(SPECS)) {
  const m = loadAsset(sym);
  if (!m || m.n < 10000) { console.log(`[SKIP] ${sym} missing or too short`); continue; }
  if (m.ts[0] < minTs) minTs = m.ts[0];
  if (m.ts[m.n - 1] > maxTs) maxTs = m.ts[m.n - 1];
  const d1 = resampleNY(m, '1d', spec.crypto);
  const h4 = resampleNY(m, '4h', spec.crypto);
  const ind = buildAllIndicators(h4);
  const dwm = precomputeDWM(h4);
  const td = htfTrend(h4, d1);
  const fn = GOLD_STRATEGIES.G7_EMA_PULLBACK;

  const list = [];
  for (let k = 205; k < h4.length - 1; k++) {
    if (!spec.crypto && isWeekendIST(h4[k].closeTs)) continue;
    const s = fn(h4, k, ind, dwm);
    if (!s) continue;
    const dir = s.side === 'BUY' ? 1 : -1;
    if (td[k] !== dir) continue;
    list.push({ k, dir, slRef: s.slRef });
  }

  const trades = simulate(sym, spec, m, h4, ind, list, 1, 1);
  const trades2x = simulate(sym, spec, m, h4, ind, list, 2, 1);
  const tSw0 = simulate(sym, spec, m, h4, ind, list, 1, 0);
  const tSw2 = simulate(sym, spec, m, h4, ind, list, 1, 2);

  const spanDays = ((m.ts[m.n - 1] - m.ts[0]) / 86400000) * (spec.crypto ? 1 : 5 / 7);
  const st = stats(trades, spanDays);
  const stB = stats(trades.filter((x) => x.d === 1), spanDays);
  const stS = stats(trades.filter((x) => x.d === -1), spanDays);
  perAsset.push({ sym, ...st, buyR: stB.avgNetR, buyPF: stB.pf, sellR: stS.avgNetR, sellPF: stS.pf });
  allTrades.push(...trades);
  allTrades2x.push(...trades2x);
  allSwap0.push(...tSw0);
  allSwap2.push(...tSw2);
  placeboPools.push({ sym, spec, m, h4, ind, buyN: trades.filter((x) => x.d === 1).length, sellN: trades.filter((x) => x.d === -1).length });
}

fs.mkdirSync(OUT, { recursive: true });
if (!allTrades.length || !Number.isFinite(minTs)) {
  const errMd = `# Engine 2 Step G\n**NO TRADES / DATA MISSING** — check fetch_multi.py logs.`;
  fs.writeFileSync(path.join(OUT, 'stepg.md'), errMd);
  console.log(errMd);
  process.exit(0);
}

const totalSpanDays = ((maxTs - minTs) / 86400000) * (5 / 7);
const pooled = stats(allTrades, totalSpanDays);
const pooledB = stats(allTrades.filter((x) => x.d === 1), totalSpanDays);
const pooledS = stats(allTrades.filter((x) => x.d === -1), totalSpanDays);
const pooled2x = stats(allTrades2x, totalSpanDays);
const pSw0 = stats(allSwap0, totalSpanDays);
const pSw2 = stats(allSwap2, totalSpanDays);
const maxOpen = maxConcurrent(allTrades);

const plusInst = perAsset.filter((a) => a.avgNetR > 0).length;
const plusInstPct = perAsset.length ? +((100 * plusInst) / perAsset.length).toFixed(1) : 0;

const yMap = new Map();
for (const t of allTrades) {
  const y = new Date(t.entryTs + 19800000).getUTCFullYear();
  if (!yMap.has(y)) yMap.set(y, []);
  yMap.get(y).push(t);
}
let posY = 0;
const yearlyRows = [];
for (const [y, set] of [...yMap.entries()].sort((a, b) => a[0] - b[0])) {
  const ys = stats(set, 260);
  if (ys.totalR > 0) posY++;
  yearlyRows.push({ year: y, ...ys });
}
const posYearPct = yMap.size ? +((100 * posY) / yMap.size).toFixed(1) : 0;

const sortedR = allTrades.map((x) => x.netR).sort((a, b) => b - a);
const exTop5R = sortedR.length > 5 ? +sortedR.slice(5).reduce((a, b) => a + b, 0).toFixed(2) : 0;

const rng = mulberry32(SEED);
const pScores = [];
for (let r = 0; r < PLACEBO_RUNS; r++) {
  const runTrades = [];
  for (const p of placeboPools) {
    const sample = [];
    for (let i = 0; i < p.buyN; i++) {
      const k = 205 + Math.floor(rng() * (p.h4.length - 207));
      sample.push({ k, dir: 1, slRef: p.h4[k].l });
    }
    for (let i = 0; i < p.sellN; i++) {
      const k = 205 + Math.floor(rng() * (p.h4.length - 207));
      sample.push({ k, dir: -1, slRef: p.h4[k].h });
    }
    sample.sort((a, b) => a.k - b.k);
    runTrades.push(...simulate(p.sym, p.spec, p.m, p.h4, p.ind, sample, 1, 1));
  }
  pScores.push(stats(runTrades).avgNetR);
}
pScores.sort((a, b) => a - b);
const placeboPct = +((100 * pScores.filter((v) => v < pooled.avgNetR).length) / PLACEBO_RUNS).toFixed(1);

const pass =
  pooled.avgNetR > 0 && pooled.pf > 1.2 &&
  pooledB.avgNetR > 0 && pooledB.pf > 1.2 &&
  pooledS.avgNetR > 0 && pooledS.pf > 1.2 &&
  plusInstPct >= 60 && posYearPct >= 60 &&
  exTop5R > 0 && pooled2x.avgNetR > 0 &&
  placeboPct >= 95 ? 'PASS' : 'FAIL';

const md = [
  `# Engine 2 Multi-Asset Research Report (Step G)`,
  `**VERDICT: ${pass}** | Swap rates: **ASSUMED** (OANDA live rates vary daily).`,
  `Frozen: \`4h G7_EMA_PULLBACK + dtrend + ATR 3.0 trail\`, BUY & SELL, NY 17:00 (DST), hold 15d.`,
  ``,
  `## Pooled (excluding XAUUSD)`,
  `* Trades: **${pooled.trades}** (${pooled.perDay}/day) | Max Concurrent Open: **${maxOpen}**`,
  `* avgNetR: **${pooled.avgNetR}** | PF: **${pooled.pf}** | MaxDD: **${pooled.maxDD}R**`,
  `* BUY: avgNetR **${pooledB.avgNetR}**, PF **${pooledB.pf}** | SELL: avgNetR **${pooledS.avgNetR}**, PF **${pooledS.pf}**`,
  `* Plus Instruments: **${plusInstPct}%** | Plus Years: **${posYearPct}%** | ExTop5R: **${exTop5R}R**`,
  `* 2x Cost avgNetR: **${pooled2x.avgNetR}** | Placebo (500x same B/S mix): **${placeboPct} percentile**`,
  `* Swap Stress (ASSUMED): 0x = **${pSw0.avgNetR}R (PF ${pSw0.pf})** | 1x = **${pooled.avgNetR}R (PF ${pooled.pf})** | 2x = **${pSw2.avgNetR}R (PF ${pSw2.pf})**`,
  ``,
  `## Per Instrument`,
  `| Symbol | Trades | /day | avgNetR | PF | MaxDD | BUY R | BUY PF | SELL R | SELL PF |`,
  `|---|---|---|---|---|---|---|---|---|---|`,
  ...perAsset.map((a) => `| ${a.sym} | ${a.trades} | ${a.perDay} | ${a.avgNetR} | ${a.pf} | ${a.maxDD} | ${a.buyR} | ${a.buyPF} | ${a.sellR} | ${a.sellPF} |`),
  ``,
  `## Year-wise Pooled`,
  `| Year | Trades | avgNetR | PF | TotalR |`,
  `|---|---|---|---|---|`,
  ...yearlyRows.map((y) => `| ${y.year} | ${y.trades} | ${y.avgNetR} | ${y.pf} | ${y.totalR} |`),
].join('\n');

fs.writeFileSync(path.join(OUT, 'stepg.md'), md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\n' + md + '\n');
console.log(md);
