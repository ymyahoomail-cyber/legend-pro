// STEP E2: Hero Check (4h G7_EMA_PULLBACK + dtrend + ATR trailing)
// New file only; does not modify existing files. Node 22, no npm.
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { GOLD_CONFIG, getISTDayKey, isWeekendIST } from './config.mjs';
import { buildAllIndicators } from './indicators.mjs';
import { GOLD_STRATEGIES, precomputeDWM } from './strategies.mjs';

const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const DATA = arg('--data', 'gold-data'), OUT = arg('--out', 'gold-report');

const BASE_COST = 0.45;
const COSTS = [0.30, 0.45, 0.80];
const SWAP_STRESS = [0, 0.30, 0.60];
const ATR_MULTS = [2.5, 3.0, 3.5];
const HOLD_MS = 15 * 86400000;
const PLACEBO_RUNS = 500;
const SEED = 20261231;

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
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hour12: false,
});

function getNYParts(ts) {
  const parts = nyFmt.formatToParts(new Date(ts));
  const m = {};
  for (const p of parts) m[p.type] = p.value;
  return { y: +m.year, mo: +m.month, d: +m.day, h: (+m.hour) % 24, mi: +m.minute };
}

function getNYTradingDayKey(ts) {
  const p = getNYParts(ts + 7 * 3600000);
  const dt = new Date(Date.UTC(p.y, p.mo - 1, p.d));
  const dow = dt.getUTCDay();
  if (dow === 0) dt.setUTCDate(dt.getUTCDate() + 1);
  if (dow === 6) dt.setUTCDate(dt.getUTCDate() + 2);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function getNY4hBucket(ts) {
  const p = getNYParts(ts);
  const sh = (p.h + 7) % 24;
  const block = Math.floor(sh / 4);
  return `${getNYTradingDayKey(ts)}#${block}`;
}

function parseTs(s) {
  const n = Number(s);
  if (!Number.isNaN(n)) return n < 1e11 ? n * 1000 : n;
  const iso = s.includes('T') ? s : s.replace(' ', 'T');
  return Date.parse(/Z$|[+-]\d\d:\d\d$/.test(iso) ? iso : iso + '+05:30');
}

function load1m() {
  const files = fs.readdirSync(DATA).filter((f) => f.endsWith('.csv.gz')).sort();
  if (!files.length) throw new Error('No csv.gz in ' + DATA);
  const cap = 12e6;
  const ts = new Float64Array(cap), o = new Float32Array(cap), h = new Float32Array(cap), l = new Float32Array(cap), c = new Float32Array(cap);
  let n = 0, bad = 0, last = 0;
  for (const f of files) {
    const lines = zlib.gunzipSync(fs.readFileSync(path.join(DATA, f))).toString('utf8').split(/\r?\n/);
    const head = lines[0].toLowerCase().replace(/^\uFEFF/, '').split(',').map((s) => s.trim());
    const col = (word, short, def) => { let i = head.findIndex((x) => x.includes(word)); if (i < 0) i = head.indexOf(short); return i < 0 ? def : i; };
    const iT = Math.max(0, head.findIndex((x) => /time|date|^ts$|ist/.test(x)));
    const iO = col('open', 'o', 1), iH = col('high', 'h', 2), iL = col('low', 'l', 3), iC = col('close', 'c', 4);
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i]) continue;
      const x = lines[i].split(',');
      const t = parseTs(x[iT].trim()), vo = +x[iO], vh = +x[iH], vl = +x[iL], vc = +x[iC];
      if (!(t > last) || !(vo > 0 && vh > 0 && vl > 0 && vc > 0)) { bad++; continue; }
      last = t; ts[n] = t; o[n] = vo; h[n] = vh; l[n] = vl; c[n] = vc; n++;
    }
  }
  console.log(`1m bars: ${n} | skipped rows: ${bad} | ${new Date(ts[0]).toISOString()} -> ${new Date(ts[n - 1]).toISOString()}`);
  return { n, ts, o, h, l, c };
}

function resampleUTC(m, mins) {
  const ms = mins * 60000, out = [];
  let cur = null;
  for (let i = 0; i < m.n; i++) {
    const b = Math.floor(m.ts[i] / ms) * ms;
    if (!cur || cur.openTs !== b) {
      cur = { openTs: b, closeTs: b + ms, o: m.o[i], h: m.h[i], l: m.l[i], c: m.c[i] };
      out.push(cur);
    } else {
      if (m.h[i] > cur.h) cur.h = m.h[i];
      if (m.l[i] < cur.l) cur.l = m.l[i];
      cur.c = m.c[i];
    }
  }
  return out;
}

function resampleNY(m, mode) {
  const out = [];
  let curKey = null, cur = null;
  for (let i = 0; i < m.n; i++) {
    const t = m.ts[i];
    const key = mode === '1d' ? getNYTradingDayKey(t) : getNY4hBucket(t);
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

function nightsHeld(entryTs, exitTs) {
  return Math.max(0, Math.floor((exitTs - entryTs) / 86400000));
}

function simulate(m, bars, ind, list, atrMult) {
  const trades = [], slDay = new Map();
  let busy = 0;
  for (const s of list) {
    const bar = bars[s.k];
    if (bar.closeTs < busy) continue;
    const day = getISTDayKey(bar.closeTs);
    if ((slDay.get(day) || 0) >= GOLD_CONFIG.maxDailySL) continue;
    const next = bars[s.k + 1];
    if (!next) continue;
    let i = lowerBound(m, next.openTs);
    if (i >= m.n || m.ts[i] >= next.closeTs) continue;

    const entry = m.o[i], d = s.dir;
    const atrEntry = Math.max(ind.atr[s.k] || 1, 0.5);
    const risk = Math.max(Math.abs(entry - s.slRef) + atrEntry * 0.5, 2);
    let sl = entry - d * risk;
    let result = 'TIME', exit = entry, exitTs = m.ts[i];
    const entryTs = m.ts[i];
    const end = entryTs + HOLD_MS;
    let tfIdx = s.k + 1;

    for (; i < m.n && m.ts[i] < end; i++) {
      const barOpen = m.o[i], hi = m.h[i], lo = m.l[i];
      exitTs = m.ts[i] + 60000;

      while (tfIdx < bars.length && bars[tfIdx].closeTs <= m.ts[i]) {
        const closedC = bars[tfIdx].c;
        const closedAtr = Math.max(ind.atr[tfIdx] || atrEntry, 0.5);
        const cand = closedC - d * (atrMult * closedAtr);
        if (d === 1 ? cand > sl : cand < sl) sl = cand;
        tfIdx++;
      }

      if (d === 1 ? barOpen <= sl : barOpen >= sl) {
        result = (d === 1 ? barOpen >= entry : barOpen <= entry) ? 'TRAIL' : 'SL';
        exit = barOpen;
        break;
      }
      if (d === 1 ? lo <= sl : hi >= sl) {
        result = (d === 1 ? sl >= entry : sl <= entry) ? 'TRAIL' : 'SL';
        exit = sl;
        break;
      }
      exit = m.c[i];
    }

    busy = exitTs;
    if (result === 'SL') slDay.set(day, (slDay.get(day) || 0) + 1);
    trades.push({
      ts: entryTs,
      exitTs,
      nights: nightsHeld(entryTs, exitTs),
      d,
      result,
      risk,
      grossUsd: d * (exit - entry),
    });
  }
  return trades;
}

function stats(t, cost = BASE_COST, swapPerNight = 0) {
  const n = t.length;
  let win = 0, sum = 0, gp = 0, gl = 0, eq = 0, peak = 0, dd = 0, buy = 0, sell = 0;
  for (const x of t) {
    const netR = (x.grossUsd - cost - x.nights * swapPerNight) / x.risk;
    if (x.d === 1) buy++; else sell++;
    if (netR > 0) win++;
    sum += netR;
    if (netR > 0) gp += netR; else gl -= netR;
    eq += netR; if (eq > peak) peak = eq; if (peak - eq > dd) dd = peak - eq;
  }
  return {
    trades: n, buy, sell,
    winPct: n ? +((100 * win) / n).toFixed(2) : 0,
    avgNetR: n ? +(sum / n).toFixed(3) : 0,
    pf: gl ? +(gp / gl).toFixed(2) : 0,
    maxDD: +dd.toFixed(1),
    totalR: +sum.toFixed(2),
  };
}

function runHeroVariant(label, m, bars, d1, atrMult, cut1, cut2, doPlacebo = false) {
  const ind = buildAllIndicators(bars);
  const dwm = precomputeDWM(bars);
  const td = htfTrend(bars, d1);
  const fn = GOLD_STRATEGIES.G7_EMA_PULLBACK;

  const list = [];
  for (let k = 205; k < bars.length - 1; k++) {
    if (isWeekendIST(bars[k].closeTs)) continue;
    const s = fn(bars, k, ind, dwm);
    if (!s) continue;
    const dir = s.side === 'BUY' ? 1 : -1;
    if (td[k] !== dir) continue;
    list.push({ k, dir, slRef: s.slRef });
  }

  const trades = simulate(m, bars, ind, list, atrMult);
  const train = trades.filter((x) => x.ts < cut1);
  const val = trades.filter((x) => x.ts >= cut1 && x.ts < cut2);
  const test = trades.filter((x) => x.ts >= cut2);
  const buys = trades.filter((x) => x.d === 1);
  const sells = trades.filter((x) => x.d === -1);

  const stAll = stats(trades, BASE_COST, 0);
  const stTrain = stats(train, BASE_COST, 0);
  const stVal = stats(val, BASE_COST, 0);
  const stTest = stats(test, BASE_COST, 0);
  const stBuy = stats(buys, BASE_COST, 0);
  const stSell = stats(sells, BASE_COST, 0);

  const yMap = new Map();
  for (const x of trades) {
    const y = new Date(x.ts + 19800000).getUTCFullYear();
    if (!yMap.has(y)) yMap.set(y, []);
    yMap.get(y).push(x);
  }
  const yearlyRows = [];
  let posYears = 0;
  for (const [year, set] of [...yMap.entries()].sort((a, b) => a[0] - b[0])) {
    const ys = stats(set, BASE_COST, 0);
    if (ys.totalR > 0) posYears++;
    yearlyRows.push({ label, atrMult, year, ...ys });
  }
  const posYearPct = yMap.size ? +((100 * posYears) / yMap.size).toFixed(1) : 0;

  const weak = [];
  if (stTrain.pf < 1.2) weak.push(`Train PF=${stTrain.pf}`);
  if (stVal.pf < 1.2) weak.push(`Val PF=${stVal.pf}`);
  if (stTest.pf < 1.2) weak.push(`Test PF=${stTest.pf}`);
  if (stBuy.pf < 1.2) weak.push(`BUY PF=${stBuy.pf}`);
  if (stSell.pf < 1.2) weak.push(`SELL PF=${stSell.pf}`);

  const stress = [];
  for (const c of COSTS) {
    for (const sw of SWAP_STRESS) {
      stress.push({ cost: c, swap: sw, all: stats(trades, c, sw), test: stats(test, c, sw) });
    }
  }

  let placeboPct = null, placeboMedian = null, placeboP95 = null;
  if (doPlacebo) {
    const pool = [];
    for (let k = 205; k < bars.length - 1; k++) {
      if (isWeekendIST(bars[k].closeTs)) continue;
      if (td[k] === 0) continue;
      const dir = td[k];
      pool.push({ k, dir, slRef: dir === 1 ? bars[k].l : bars[k].h });
    }
    const rng = mulberry32(SEED);
    const targetN = trades.length;
    const scores = [];
    for (let r = 0; r < PLACEBO_RUNS; r++) {
      const sample = [];
      for (let i = 0; i < targetN; i++) {
        sample.push(pool[Math.floor(rng() * pool.length)]);
      }
      sample.sort((a, b) => a.k - b.k);
      const pt = simulate(m, bars, ind, sample, atrMult);
      scores.push(stats(pt, BASE_COST, 0).avgNetR);
    }
    scores.sort((a, b) => a - b);
    const beat = scores.filter((v) => v < stAll.avgNetR).length;
    placeboPct = +((100 * beat) / PLACEBO_RUNS).toFixed(1);
    placeboMedian = scores[Math.floor(PLACEBO_RUNS * 0.5)];
    placeboP95 = scores[Math.floor(PLACEBO_RUNS * 0.95)];
  }

  return {
    label, atrMult, stAll, stTrain, stVal, stTest, stBuy, stSell,
    posYearPct, weak: weak.join('; ') || 'NONE', yearlyRows, stress,
    placeboPct, placeboMedian, placeboP95,
  };
}

const m = load1m();
const first = m.ts[0], span = m.ts[m.n - 1] - first;
const cut1 = first + span * 0.6, cut2 = first + span * 0.8;

const d1UTC = resampleUTC(m, 1440), h4UTC = resampleUTC(m, 240);
const d1NY = resampleNY(m, '1d'), h4NY = resampleNY(m, '4h');

const results = [];
const allYearly = [];

for (const mult of ATR_MULTS) {
  const rUTC = runHeroVariant('UTC', m, h4UTC, d1UTC, mult, cut1, cut2, mult === 3.0);
  const rNY = runHeroVariant('NY17', m, h4NY, d1NY, mult, cut1, cut2, mult === 3.0);
  results.push(rUTC, rNY);
  allYearly.push(...rUTC.yearlyRows, ...rNY.yearlyRows);
}

fs.mkdirSync(OUT, { recursive: true });
const csv = (list) => [Object.keys(list[0]).join(','), ...list.map((r) => Object.values(r).join(','))].join('\n');

const summaryRows = results.map((r) => ({
  tz: r.label, atr: r.atrMult,
  all_trades: r.stAll.trades, all_avgR: r.stAll.avgNetR, all_PF: r.stAll.pf, all_DD: r.stAll.maxDD,
  train_avgR: r.stTrain.avgNetR, train_PF: r.stTrain.pf,
  val_avgR: r.stVal.avgNetR, val_PF: r.stVal.pf,
  test_trades: r.stTest.trades, test_avgR: r.stTest.avgNetR, test_PF: r.stTest.pf,
  buy_PF: r.stBuy.pf, sell_PF: r.stSell.pf, posYearPct: r.posYearPct,
  placeboPct: r.placeboPct ?? '-', placeboP95: r.placeboP95 ?? '-',
  weakParts: r.weak,
}));
fs.writeFileSync(path.join(OUT, 'stepe2.csv'), csv(summaryRows));
fs.writeFileSync(path.join(OUT, 'stepe2_yearly.csv'), csv(allYearly));

const mdLines = [
  `# XAUUSD Step E2: Hero Check (4h G7_EMA_PULLBACK + dtrend + ATR trail)`,
  `NOTE: Test 20% data has already been viewed TWICE (Step D & Step E).`,
  `Placebo: 500 random entry runs with same dtrend + exit + fixed seed (${SEED}).`,
  ``,
  `## UTC vs NY 17:00 (DST) & ATR 2.5 / 3.0 / 3.5`,
  `| TZ | ATR | All T | All avgR | All PF | Train PF | Val PF | Test T | Test avgR | Test PF | BUY PF | SELL PF | PosYr% | Placebo %ile | PF<1.2 Parts |`,
  `|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|`,
  ...summaryRows.map((r) => `| ${r.tz} | ${r.atr} | ${r.all_trades} | ${r.all_avgR} | ${r.all_PF} | ${r.train_PF} | ${r.val_PF} | ${r.test_trades} | ${r.test_avgR} | ${r.test_PF} | ${r.buy_PF} | ${r.sell_PF} | ${r.posYearPct}% | ${r.placeboPct} | ${r.weakParts} |`),
  ``,
  `## Cost ($0.30 / $0.45 / $0.80) & Swap Stress ($0 / $0.30 / $0.60 per oz/night) — ATR 3.0 NY17`,
  `| Cost$ | Swap$/night | All avgR | All PF | Test avgR | Test PF |`,
  `|---|---|---|---|---|---|`,
  ...results.find((r) => r.label === 'NY17' && r.atrMult === 3.0).stress.map((s) =>
    `| ${s.cost} | ${s.swap} | ${s.all.avgNetR} | ${s.all.pf} | ${s.test.avgNetR} | ${s.test.pf} |`
  ),
];

const md = mdLines.join('\n');
fs.writeFileSync(path.join(OUT, 'stepe2.md'), md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\n' + md + '\n');
console.log(md);
