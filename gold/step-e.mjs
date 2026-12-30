// STEP E: XAUUSD final limited research (1h, 4h, 1d). New file only; does not modify existing files.
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { GOLD_CONFIG, getISTDayKey, isWeekendIST, getSessionHours } from './config.mjs';
import { buildAllIndicators } from './indicators.mjs';
import { GOLD_STRATEGIES, precomputeDWM } from './strategies.mjs';

const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const DATA = arg('--data', 'gold-data'), OUT = arg('--out', 'gold-report');
const BASE_COST = 0.45;
const SENSITIVITY_COSTS = [0.30, 0.45, 0.80];

// ---------- data loading (same fast typed-array approach) ----------
function parseTs(s) {
  const n = Number(s);
  if (!Number.isNaN(n)) return n < 1e11 ? n * 1000 : n;
  const iso = s.includes('T') ? s : s.replace(' ', 'T');
  return Date.parse(/Z$|[+-]\d\d:\d\d$/.test(iso) ? iso : iso + '+05:30');
}

function load1m() {
  const files = fs.readdirSync(DATA).filter((f) => f.endsWith('.csv.gz')).sort();
  if (!files.length) throw new Error('No csv.gz in ' + DATA);
  const cap = 12e6, ts = new Float64Array(cap), o = new Float32Array(cap), h = new Float32Array(cap), l = new Float32Array(cap), c = new Float32Array(cap);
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

function resample(m, mins) {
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

// ---------- G12 / G13 (exact Step D rules) ----------
function dmi(b, len = 14) {
  const plus = new Float64Array(b.length), minus = new Float64Array(b.length);
  let tr = 0, p = 0, m = 0;
  for (let i = 1; i < b.length; i++) {
    const up = b[i].h - b[i - 1].h, dn = b[i - 1].l - b[i].l;
    const r = Math.max(b[i].h - b[i].l, Math.abs(b[i].h - b[i - 1].c), Math.abs(b[i].l - b[i - 1].c));
    tr = tr - tr / len + r;
    p = p - p / len + (up > dn && up > 0 ? up : 0);
    m = m - m / len + (dn > up && dn > 0 ? dn : 0);
    plus[i] = tr ? p / tr : 0; minus[i] = tr ? m / tr : 0;
  }
  return { plus, minus };
}
const sign = (up, down) => (up ? 25 : down ? -25 : 0);
function clScore(b, k, x) {
  const hist = x.macd.hist;
  return sign(x.ema20[k] > x.ema50[k], x.ema20[k] < x.ema50[k]) + sign(b[k].c > x.ema200[k], b[k].c < x.ema200[k])
    + sign(x.rsi[k] > 55, x.rsi[k] < 45) + sign(hist[k] > 0 && hist[k] > hist[k - 1], hist[k] < 0 && hist[k] < hist[k - 1]);
}
function gmScore(b, k, x) {
  let hi = -Infinity, lo = Infinity;
  for (let i = k - 20; i < k; i++) { if (b[i].h > hi) hi = b[i].h; if (b[i].l < lo) lo = b[i].l; }
  const c = b[k], range = c.h - c.l, strong = range > x.atr[k] && Math.abs(c.c - c.o) >= 0.6 * range;
  return sign(c.c > hi, c.c < lo) + sign(x.st.trend[k] === 1, x.st.trend[k] === -1)
    + sign(x.adx[k] > 25 && x.di.plus[k] > x.di.minus[k], x.adx[k] > 25 && x.di.minus[k] > x.di.plus[k])
    + sign(strong && c.c > c.o, strong && c.c < c.o);
}
const crossSignal = (score) => (b, k, x) => {
  const cur = score(b, k, x), prev = score(b, k - 1, x);
  if (cur >= 75 && prev < 75) return { side: 'BUY', slRef: b[k].l };
  if (cur <= -75 && prev > -75) return { side: 'SELL', slRef: b[k].h };
  return null;
};
const STRATS = { ...GOLD_STRATEGIES, G12_CL_SCORE: crossSignal(clScore), G13_GM_SCORE: crossSignal(gmScore) };

// ---------- HTF Daily trend (closed candles only, no lookahead) ----------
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

// ---------- signals & binary search ----------
function signals(bars, fn, ind, dwm) {
  const list = [];
  for (let k = 205; k < bars.length - 1; k++) {
    if (isWeekendIST(bars[k].closeTs)) continue;
    const s = fn(bars, k, ind, dwm);
    if (s) list.push({ k, dir: s.side === 'BUY' ? 1 : -1, slRef: s.slRef });
  }
  return list;
}
function lowerBound(m, t) {
  let a = 0, b = m.n;
  while (a < b) { const x = (a + b) >> 1; if (m.ts[x] < t) a = x + 1; else b = x; }
  return a;
}

// ---------- exits (CTC OFF) ----------
const EXITS = {
  R1_5: { type: 'fixed', r: 1.5 },
  R2_0: { type: 'fixed', r: 2.0 },
  R3_0: { type: 'fixed', r: 3.0 },
  ATR3: { type: 'trail', atrMult: 3.0 },
};

const HOLD_DAYS = { '1h': 5, '4h': 15, '1d': 60 };

function simulate(m, bars, ind, list, exitCfg, tf) {
  const holdMs = HOLD_DAYS[tf] * 86400000;
  const trades = [], slDay = new Map();
  let busy = 0;
  for (const s of list) {
    const bar = bars[s.k];
    if (bar.closeTs < busy) continue;
    const day = getISTDayKey(bar.closeTs);
    if ((slDay.get(day) || 0) >= GOLD_CONFIG.maxDailySL) continue;
    const next = bars[s.k + 1];
    let i = lowerBound(m, next.openTs);
    if (i >= m.n || m.ts[i] >= next.closeTs) continue;

    const entry = m.o[i], d = s.dir;
    const atrEntry = Math.max(ind.atr[s.k], 0.5);
    const risk = Math.max(Math.abs(entry - s.slRef) + atrEntry * 0.5, 2);
    const target = exitCfg.type === 'fixed' ? entry + d * (risk * exitCfg.r) : null;
    let sl = entry - d * risk;
    let result = 'TIME', exit = entry, exitTs = m.ts[i];
    const entryTs = m.ts[i];
    const end = entryTs + holdMs;

    // For ATR3 trailing: move SL only after a CLOSED TF bar
    let tfIdx = s.k + 1;

    for (; i < m.n && m.ts[i] < end; i++) {
      const barOpen = m.o[i], hi = m.h[i], lo = m.l[i];
      exitTs = m.ts[i] + 60000;

      // Update trailing SL only after previous TF candle has closed
      if (exitCfg.type === 'trail') {
        while (tfIdx < bars.length && bars[tfIdx].closeTs <= m.ts[i]) {
          const closedC = bars[tfIdx].c;
          const closedAtr = Math.max(ind.atr[tfIdx] || atrEntry, 0.5);
          const candidate = closedC - d * (exitCfg.atrMult * closedAtr);
          if (d === 1 ? candidate > sl : candidate < sl) sl = candidate;
          tfIdx++;
        }
      }

      // Gap / weekend fill at open if price opens beyond SL
      if (d === 1 ? barOpen <= sl : barOpen >= sl) {
        result = (d === 1 ? barOpen >= entry : barOpen <= entry) ? 'TRAIL' : 'SL';
        exit = barOpen;
        break;
      }
      // SL and target in same 1m bar -> SL wins (conservative)
      if (d === 1 ? lo <= sl : hi >= sl) {
        result = (d === 1 ? sl >= entry : sl <= entry) ? 'TRAIL' : 'SL';
        exit = sl;
        break;
      }
      if (target !== null && (d === 1 ? hi >= target : lo <= target)) {
        result = 'TARGET';
        exit = target;
        break;
      }
      exit = m.c[i];
    }

    busy = exitTs;
    if (result === 'SL') slDay.set(day, (slDay.get(day) || 0) + 1);
    const grossUsd = d * (exit - entry);
    trades.push({
      ts: entryTs,
      exitTs,
      holdHours: +((exitTs - entryTs) / 3600000).toFixed(2),
      d,
      result,
      risk,
      grossUsd,
      netR: (grossUsd - BASE_COST) / risk,
    });
  }
  return trades;
}

function stats(t, cost = BASE_COST) {
  const n = t.length;
  let win = 0, sl = 0, sum = 0, gp = 0, gl = 0, run = 0, maxRun = 0, eq = 0, peak = 0, dd = 0, risk = 0, hold = 0;
  let buy = 0, sell = 0;
  for (const x of t) {
    const netR = (x.grossUsd - cost) / x.risk;
    if (x.d === 1) buy++; else sell++;
    if (netR > 0) win++;
    if (x.result === 'SL') { sl++; run++; if (run > maxRun) maxRun = run; } else run = 0;
    sum += netR; risk += x.risk; hold += x.holdHours;
    if (netR > 0) gp += netR; else gl -= netR;
    eq += netR; if (eq > peak) peak = eq; if (peak - eq > dd) dd = peak - eq;
  }
  const pct = (v) => (n ? +((100 * v) / n).toFixed(2) : 0);
  return {
    trades: n,
    buy,
    sell,
    winPct: pct(win),
    slPct: pct(sl),
    avgNetR: n ? +(sum / n).toFixed(3) : 0,
    pf: gl ? +(gp / gl).toFixed(2) : 0,
    maxStreak: maxRun,
    maxDD: +dd.toFixed(1),
    avgRiskUsd: n ? +(risk / n).toFixed(2) : 0,
    avgHoldH: n ? +(hold / n).toFixed(1) : 0,
    totalR: +sum.toFixed(2),
  };
}

function exTop5TotalR(t, cost = BASE_COST) {
  if (t.length <= 5) return 0;
  const rs = t.map((x) => (x.grossUsd - cost) / x.risk).sort((a, b) => b - a);
  let sum = 0;
  for (let i = 5; i < rs.length; i++) sum += rs[i];
  return +sum.toFixed(2);
}

// ---------- main run ----------
const m = load1m();
const first = m.ts[0], span = m.ts[m.n - 1] - first, cut1 = first + span * 0.6, cut2 = first + span * 0.8;
const weekdays = (span / 86400000) * (5 / 7);
const d1 = resample(m, 1440);

const rows = [], yearly = [], allCombos = [];

for (const [tf, mins] of [['1h', 60], ['4h', 240], ['1d', 1440]]) {
  const bars = resample(m, mins), ind = buildAllIndicators(bars), dwm = precomputeDWM(bars);
  ind.di = dmi(bars);
  const td = htfTrend(bars, d1);

  const nearLevel = (s) => [dwm.pdh, dwm.pdl, dwm.pwh, dwm.pwl].some((a) =>
    Math.min(Math.abs(bars[s.k].l - a[s.k]), Math.abs(bars[s.k].h - a[s.k])) <= ind.atr[s.k] * 0.5);

  const filters = {
    none: () => true,
    dtrend: (s) => td[s.k] === s.dir,
    nearDW: nearLevel,
  };
  if (tf !== '1d') {
    filters.london = (s) => { const h = getSessionHours(bars[s.k].closeTs).lonH; return h >= 8 && h < 16; };
    filters.ny = (s) => { const h = getSessionHours(bars[s.k].closeTs).nyH; return h >= 8 && h < 16; };
  }

  for (const [name, fn] of Object.entries(STRATS)) {
    const all = signals(bars, fn, ind, dwm);
    for (const [fname, keep] of Object.entries(filters)) {
      const list = all.filter(keep);
      for (const [ename, exitCfg] of Object.entries(EXITS)) {
        const t = simulate(m, bars, ind, list, exitCfg, tf);
        const trainSet = t.filter((x) => x.ts < cut1);
        const valSet = t.filter((x) => x.ts >= cut1 && x.ts < cut2);
        const testSet = t.filter((x) => x.ts >= cut2);
        const trainValSet = t.filter((x) => x.ts < cut2);

        const stAll = stats(t, BASE_COST);
        const stTrain = stats(trainSet, BASE_COST);
        const stVal = stats(valSet, BASE_COST);
        const stTest = stats(testSet, BASE_COST);
        const stTV = stats(trainValSet, BASE_COST);

        const yearsMap = new Map();
        for (const x of t) {
          const y = new Date(x.ts + 19800000).getUTCFullYear();
          if (!yearsMap.has(y)) yearsMap.set(y, []);
          yearsMap.get(y).push(x);
        }
        let posYears = 0;
        const totalYears = yearsMap.size;
        for (const [year, set] of yearsMap) {
          const ys = stats(set, BASE_COST);
          if (ys.totalR > 0) posYears++;
          yearly.push({ tf, strategy: name, filter: fname, exit: ename, year, ...ys });
        }
        const posYearPct = totalYears ? +((100 * posYears) / totalYears).toFixed(1) : 0;
        const ex5All = exTop5TotalR(t, BASE_COST);
        const ex5Test = exTop5TotalR(testSet, BASE_COST);

        const corePositive =
          stTrain.avgNetR > 0 && stTrain.pf > 1.2 &&
          stVal.avgNetR > 0 && stVal.pf > 1.2 &&
          stTest.avgNetR > 0 && stTest.pf > 1.2 &&
          posYearPct >= 60 &&
          ex5All > 0;

        let status = '-';
        if (corePositive) {
          status = stTest.trades >= 100 ? 'PASS' : (tf === '1d' ? 'LOW SAMPLE' : '-');
        }

        const c030 = stats(testSet, 0.30);
        const c080 = stats(testSet, 0.80);

        rows.push({
          tf, strategy: name, filter: fname, exit: ename,
          perDay: +(t.length / weekdays).toFixed(2),
          tv_trades: stTV.trades, tv_avgNetR: stTV.avgNetR, tv_pf: stTV.pf,
          train_avgNetR: stTrain.avgNetR, train_pf: stTrain.pf,
          val_avgNetR: stVal.avgNetR, val_pf: stVal.pf,
          test_trades: stTest.trades, test_buy: stTest.buy, test_sell: stTest.sell,
          test_winPct: stTest.winPct, test_avgNetR: stTest.avgNetR, test_pf: stTest.pf,
          test_maxDD: stTest.maxDD, test_maxStreak: stTest.maxStreak,
          test_avgRiskUsd: stTest.avgRiskUsd, test_avgHoldH: stTest.avgHoldH,
          cost030_testAvgR: c030.avgNetR, cost030_testPF: c030.pf,
          cost080_testAvgR: c080.avgNetR, cost080_testPF: c080.pf,
          posYearPct, exTop5AllR: ex5All, exTop5TestR: ex5Test,
          status,
        });

        allCombos.push({
          tf, name, fname, ename, status, posYearPct, ex5All,
          tvTrades: stTV.trades, tvAvgR: stTV.avgNetR, tvPF: stTV.pf,
          train: stTrain, val: stVal, test: stTest, all: stAll,
          perDay: +(t.length / weekdays).toFixed(2),
          c030, c080,
        });
      }
    }
    console.log(`${tf} ${name} done (${all.length} signals)`);
  }
}

// Rank strictly by TRAIN + VAL (no test peeking)
const rankedTV = [...allCombos]
  .filter((c) => c.tvTrades >= 50)
  .sort((a, b) => (b.tvAvgR - a.tvAvgR) || (b.tvPF - a.tvPF));
const top10 = rankedTV.slice(0, 10);
const passCount = allCombos.filter((c) => c.status === 'PASS').length;
const lowSampleCount = allCombos.filter((c) => c.status === 'LOW SAMPLE').length;

// ---------- report ----------
const csv = (list) => [Object.keys(list[0]).join(','), ...list.map((r) => Object.values(r).join(','))].join('\n');
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'stepe.csv'), csv(rows));
fs.writeFileSync(path.join(OUT, 'stepe_yearly.csv'), csv(yearly));

const fmtRow = (c) =>
  `| ${c.tf} | ${c.name} | ${c.fname} | ${c.ename} | ${c.test.trades} | ${c.perDay} | ${c.test.winPct} | ${c.test.avgNetR} | ${c.test.pf} | ${c.test.maxDD} | ${c.test.maxStreak} | ${c.test.avgRiskUsd} | ${c.test.buy}/${c.test.sell} | ${c.test.avgHoldH}h | ${c.posYearPct}% | ${c.ex5All} | ${c.c030.avgNetR}/${c.c080.avgNetR} | ${c.status} |`;

const md = [
  `# XAUUSD Step E (Final Limited Research)`,
  `Combos tried: ${allCombos.length} | PASS: ${passCount} | LOW SAMPLE (1d): ${lowSampleCount}`,
  `Base cost: $${BASE_COST} (sensitivity shown on test: $0.30 / $0.80).`,
  `Notes: Overnight swap is NOT included. Last 20% test period was already seen in Step D. Ranking done strictly on Train+Val (80%); Test shown once for Top 10.`,
  ``,
  `| TF | Strategy | Filter | Exit | Test trades | /day | Win% | Test avgNetR | Test PF | MaxDD | Streak | AvgRisk$ | B/S | Hold | PosYr% | ExTop5R | $0.30/$0.80 | Gate |`,
  `|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|`,
  ...top10.map(fmtRow),
].join('\n');

fs.writeFileSync(path.join(OUT, 'stepe.md'), md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\n' + md + '\n');
console.log(md);
