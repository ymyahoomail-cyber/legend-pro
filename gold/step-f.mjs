// STEP F: XAUUSD MTF Chain (64 combos max: 2 contexts x 4 1h events x 4 15m triggers x 2 exits)
// New file only; does not modify existing files. Node 22, no npm.
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { GOLD_CONFIG, getISTDayKey, isWeekendIST } from './config.mjs';
import { buildAllIndicators } from './indicators.mjs';

const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const DATA = arg('--data', 'gold-data'), OUT = arg('--out', 'gold-report');

const BASE_COST = 0.45;
const SWAP_STRESS = 0.30; // $/oz per night stress check
const HOLD_MS = 5 * 86400000; // 5 days
const MAX_TRIGGER_15M = 8; // within 8 closed 15m candles after 1h event
const PLACEBO_RUNS = 200;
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
  hour: '2-digit', minute: '2-digit', hour12: false,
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
function getNYWeekKey(ts) {
  const dKey = getNYTradingDayKey(ts);
  const dt = new Date(dKey + 'T00:00:00Z');
  const dayNum = (dt.getUTCDay() + 6) % 7;
  dt.setUTCDate(dt.getUTCDate() - dayNum + 3);
  const firstThu = new Date(Date.UTC(dt.getUTCFullYear(), 0, 4));
  const wk = 1 + Math.round(((dt - firstThu) / 86400000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
  return `${dt.getUTCFullYear()}-W${String(wk).padStart(2, '0')}`;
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
  console.log(`1m bars: ${n} | skipped rows: ${bad}`);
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

function resampleNYKey(m, keyFn, approxMs) {
  const out = [];
  let curKey = null, cur = null;
  for (let i = 0; i < m.n; i++) {
    const t = m.ts[i];
    const k = keyFn(t);
    if (k !== curKey) {
      if (cur) cur.closeTs = t;
      curKey = k;
      cur = { key: k, openTs: t, closeTs: t + approxMs, o: m.o[i], h: m.h[i], l: m.l[i], c: m.c[i] };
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

function mapNYLevelsToBars(bars, d1NY, w1NY) {
  const pdh = new Float64Array(bars.length), pdl = new Float64Array(bars.length);
  const pwh = new Float64Array(bars.length), pwl = new Float64Array(bars.length);
  let di = -1, wi = -1;
  for (let i = 0; i < bars.length; i++) {
    const t = bars[i].closeTs;
    while (di + 1 < d1NY.length && d1NY[di + 1].closeTs <= t) di++;
    while (wi + 1 < w1NY.length && w1NY[wi + 1].closeTs <= t) wi++;
    if (di >= 0) { pdh[i] = d1NY[di].h; pdl[i] = d1NY[di].l; }
    if (wi >= 0) { pwh[i] = w1NY[wi].h; pwl[i] = w1NY[wi].l; }
  }
  return { pdh, pdl, pwh, pwl };
}

function lowerBound1m(m, t) {
  let a = 0, b = m.n;
  while (a < b) { const x = (a + b) >> 1; if (m.ts[x] < t) a = x + 1; else b = x; }
  return a;
}
function lowerBoundBars(arr, t) {
  let a = 0, b = arr.length;
  while (a < b) { const x = (a + b) >> 1; if (arr[x].openTs < t) a = x + 1; else b = x; }
  return a;
}

// ---------- 15m triggers (strictly closed candles) ----------
function isEngulfing(b, i, dir) {
  if (i < 1) return false;
  const cur = b[i], prev = b[i - 1];
  if (dir === 1) return prev.c < prev.o && cur.c > cur.o && cur.c >= prev.o && cur.o <= prev.c;
  return prev.c > prev.o && cur.c < cur.o && cur.c <= prev.o && cur.o >= prev.c;
}
function isPinBar(b, i, dir) {
  const cur = b[i], range = cur.h - cur.l;
  if (range <= 0) return false;
  const body = Math.abs(cur.c - cur.o);
  const upWick = cur.h - Math.max(cur.c, cur.o);
  const dnWick = Math.min(cur.c, cur.o) - cur.l;
  if (dir === 1) return dnWick >= 0.6 * range && body <= 0.35 * range;
  return upWick >= 0.6 * range && body <= 0.35 * range;
}
function isSwing8Break(b, i, dir) {
  if (i < 8) return false;
  if (dir === 1) {
    let hi = -Infinity;
    for (let j = i - 8; j < i; j++) if (b[j].h > hi) hi = b[j].h;
    return b[i].c > hi;
  } else {
    let lo = Infinity;
    for (let j = i - 8; j < i; j++) if (b[j].l < lo) lo = b[j].l;
    return b[i].c < lo;
  }
}

// ---------- trade simulator ----------
function simulate(m, h1, indH1, entries, exitType) {
  const trades = [], slDay = new Map();
  let busy = 0;
  for (const e of entries) {
    if (e.entryOpenTs < busy) continue;
    const day = getISTDayKey(e.entryOpenTs);
    if ((slDay.get(day) || 0) >= GOLD_CONFIG.maxDailySL) continue;
    let i = lowerBound1m(m, e.entryOpenTs);
    if (i >= m.n) continue;

    const entry = m.o[i], d = e.dir;
    const atr1h = Math.max(indH1.atr[e.h1Idx] || 1, 0.5);
    const risk = Math.max(Math.abs(entry - e.slRef), atr1h * 0.5, 2);
    const target = exitType === 'FIX2R' ? entry + d * (risk * 2) : null;
    let sl = entry - d * risk;
    let result = 'TIME', exit = entry, exitTs = m.ts[i];
    const entryTs = m.ts[i];
    const end = entryTs + HOLD_MS;
    let h1Idx = e.h1Idx + 1;

    for (; i < m.n && m.ts[i] < end; i++) {
      const barOpen = m.o[i], hi = m.h[i], lo = m.l[i];
      exitTs = m.ts[i] + 60000;

      if (exitType === 'ATR3') {
        while (h1Idx < h1.length && h1[h1Idx].closeTs <= m.ts[i]) {
          const cand = h1[h1Idx].c - d * (3 * Math.max(indH1.atr[h1Idx] || atr1h, 0.5));
          if (d === 1 ? cand > sl : cand < sl) sl = cand;
          h1Idx++;
        }
      }

      if (d === 1 ? barOpen <= sl : barOpen >= sl) {
        result = (d === 1 ? barOpen >= entry : barOpen <= entry) ? 'TRAIL' : 'SL';
        exit = barOpen; break;
      }
      if (d === 1 ? lo <= sl : hi >= sl) {
        result = (d === 1 ? sl >= entry : sl <= entry) ? 'TRAIL' : 'SL';
        exit = sl; break;
      }
      if (target !== null && (d === 1 ? hi >= target : lo <= target)) {
        result = 'TARGET'; exit = target; break;
      }
      exit = m.c[i];
    }

    busy = exitTs;
    if (result === 'SL') slDay.set(day, (slDay.get(day) || 0) + 1);
    trades.push({
      ts: entryTs,
      nights: Math.max(0, Math.floor((exitTs - entryTs) / 86400000)),
      d, result, risk,
      grossUsd: d * (exit - entry),
    });
  }
  return trades;
}

function stats(t, cost = BASE_COST, swap = 0) {
  const n = t.length;
  let win = 0, sum = 0, gp = 0, gl = 0, eq = 0, peak = 0, dd = 0;
  for (const x of t) {
    const netR = (x.grossUsd - cost - x.nights * swap) / x.risk;
    if (netR > 0) win++;
    sum += netR;
    if (netR > 0) gp += netR; else gl -= netR;
    eq += netR; if (eq > peak) peak = eq; if (peak - eq > dd) dd = peak - eq;
  }
  return {
    trades: n,
    winPct: n ? +((100 * win) / n).toFixed(2) : 0,
    avgNetR: n ? +(sum / n).toFixed(3) : 0,
    pf: gl ? +(gp / gl).toFixed(2) : 0,
    maxDD: +dd.toFixed(1),
    totalR: +sum.toFixed(2),
  };
}

function exTop5(t) {
  if (t.length <= 5) return 0;
  const rs = t.map((x) => (x.grossUsd - BASE_COST) / x.risk).sort((a, b) => b - a);
  let s = 0; for (let i = 5; i < rs.length; i++) s += rs[i];
  return +s.toFixed(2);
}

// ---------- main ----------
const m = load1m();
const first = m.ts[0], span = m.ts[m.n - 1] - first, cut1 = first + span * 0.6, cut2 = first + span * 0.8;
const weekdays = (span / 86400000) * (5 / 7);

const m15 = resampleUTC(m, 15);
const h1 = resampleUTC(m, 60);
const h4 = resampleUTC(m, 240);
const d1NY = resampleNYKey(m, getNYTradingDayKey, 86400000);
const w1NY = resampleNYKey(m, getNYWeekKey, 7 * 86400000);

const indH1 = buildAllIndicators(h1);
const lv = mapNYLevelsToBars(h1, d1NY, w1NY);
const dTrend = htfTrend(h1, d1NY);
const h4Trend = htfTrend(h1, h4);

// Build 1h events
const events = { PD_BRK_RET: [], PW_BRK_RET: [], LIQ_SWEEP: [], EMA20_PB: [] };
for (let k = 205; k < h1.length - 2; k++) {
  if (isWeekendIST(h1[k].closeTs)) continue;
  const cur = h1[k], prev = h1[k - 1], atr = Math.max(indH1.atr[k] || 1, 0.5);
  // 1) PDH/PDL break-retest
  if (lv.pdh[k] > 0) {
    if (prev.c > lv.pdh[k] && cur.l <= lv.pdh[k] + atr * 0.25 && cur.c > lv.pdh[k]) events.PD_BRK_RET.push({ k, dir: 1, slRef: Math.min(cur.l, lv.pdh[k] - atr * 0.25) });
    else if (prev.c < lv.pdl[k] && cur.h >= lv.pdl[k] - atr * 0.25 && cur.c < lv.pdl[k]) events.PD_BRK_RET.push({ k, dir: -1, slRef: Math.max(cur.h, lv.pdl[k] + atr * 0.25) });
  }
  // 2) PWH/PWL break-retest
  if (lv.pwh[k] > 0) {
    if (prev.c > lv.pwh[k] && cur.l <= lv.pwh[k] + atr * 0.25 && cur.c > lv.pwh[k]) events.PW_BRK_RET.push({ k, dir: 1, slRef: Math.min(cur.l, lv.pwh[k] - atr * 0.25) });
    else if (prev.c < lv.pwl[k] && cur.h >= lv.pwl[k] - atr * 0.25 && cur.c < lv.pwl[k]) events.PW_BRK_RET.push({ k, dir: -1, slRef: Math.max(cur.h, lv.pwl[k] + atr * 0.25) });
  }
  // 3) Liquidity sweep (20-bar high/low sweep & close back inside)
  let hi20 = -Infinity, lo20 = Infinity;
  for (let j = k - 20; j < k; j++) { if (h1[j].h > hi20) hi20 = h1[j].h; if (h1[j].l < lo20) lo20 = h1[j].l; }
  if (cur.l < lo20 && cur.c > lo20) events.LIQ_SWEEP.push({ k, dir: 1, slRef: cur.l });
  else if (cur.h > hi20 && cur.c < hi20) events.LIQ_SWEEP.push({ k, dir: -1, slRef: cur.h });
  // 4) EMA20 pullback
  const e20 = indH1.ema20[k];
  if (cur.c > e20 && cur.l <= e20 + atr * 0.15 && prev.c > indH1.ema20[k - 1]) events.EMA20_PB.push({ k, dir: 1, slRef: Math.min(cur.l, prev.l) });
  else if (cur.c < e20 && cur.h >= e20 - atr * 0.15 && prev.c < indH1.ema20[k - 1]) events.EMA20_PB.push({ k, dir: -1, slRef: Math.max(cur.h, prev.h) });
}

const CONTEXTS = {
  D: (e) => dTrend[e.k] === e.dir,
  D_H4: (e) => dTrend[e.k] === e.dir && h4Trend[e.k] === e.dir,
};
const TRIGGERS = ['BASELINE', 'ENGULF', 'PINBAR', 'SWING8'];
const EXITS = ['ATR3', 'FIX2R'];

function buildEntries(evList, trigName) {
  const out = [];
  for (const e of evList) {
    if (trigName === 'BASELINE') {
      out.push({ h1Idx: e.k, entryOpenTs: h1[e.k + 1].openTs, dir: e.dir, slRef: e.slRef });
      continue;
    }
    const start15 = lowerBoundBars(m15, h1[e.k].closeTs);
    for (let j = 0; j < MAX_TRIGGER_15M && start15 + j + 1 < m15.length; j++) {
      const idx = start15 + j;
      if (isWeekendIST(m15[idx].closeTs)) continue;
      let hit = false;
      if (trigName === 'ENGULF') hit = isEngulfing(m15, idx, e.dir);
      else if (trigName === 'PINBAR') hit = isPinBar(m15, idx, e.dir);
      else if (trigName === 'SWING8') hit = isSwing8Break(m15, idx, e.dir);
      if (hit) {
        const slRef = e.dir === 1 ? Math.min(e.slRef, m15[idx].l) : Math.max(e.slRef, m15[idx].h);
        out.push({ h1Idx: e.k, entryOpenTs: m15[idx + 1].openTs, dir: e.dir, slRef });
        break;
      }
    }
  }
  return out;
}

const allRows = [];
for (const [ctxName, ctxFn] of Object.entries(CONTEXTS)) {
  for (const [evName, evRaw] of Object.entries(events)) {
    const evFiltered = evRaw.filter(ctxFn);
    for (const trigName of TRIGGERS) {
      const entries = buildEntries(evFiltered, trigName);
      for (const exitType of EXITS) {
        const trades = simulate(m, h1, indH1, entries, exitType);
        const tr = trades.filter((x) => x.ts < cut1);
        const va = trades.filter((x) => x.ts >= cut1 && x.ts < cut2);
        const te = trades.filter((x) => x.ts >= cut2);
        const tv = trades.filter((x) => x.ts < cut2);

        const stTV = stats(tv), stTr = stats(tr), stVa = stats(va), stTe = stats(te), stAll = stats(trades);
        const stTeSwap = stats(te, BASE_COST, SWAP_STRESS);

        const yMap = new Map();
        for (const x of trades) {
          const y = new Date(x.ts + 19800000).getUTCFullYear();
          if (!yMap.has(y)) yMap.set(y, []);
          yMap.get(y).push(x);
        }
        let posY = 0;
        for (const set of yMap.values()) if (stats(set).totalR > 0) posY++;
        const posYearPct = yMap.size ? +((100 * posY) / yMap.size).toFixed(1) : 0;
        const ex5 = exTop5(trades);

        allRows.push({
          ctx: ctxName, event: evName, trigger: trigName, exit: exitType,
          perDay: +(trades.length / weekdays).toFixed(2),
          tvTrades: stTV.trades, tvAvgR: stTV.avgNetR, tvPF: stTV.pf,
          trAvgR: stTr.avgNetR, trPF: stTr.pf,
          vaAvgR: stVa.avgNetR, vaPF: stVa.pf,
          teTrades: stTe.trades, teWinPct: stTe.winPct, teAvgR: stTe.avgNetR, tePF: stTe.pf, teDD: stTe.maxDD,
          teSwapAvgR: stTeSwap.avgNetR,
          posYearPct, exTop5R: ex5,
          allAvgR: stAll.avgNetR, allCount: trades.length,
        });
      }
    }
  }
}

// Rank STRICTLY by Train+Val (no test peeking), pick max 3
const ranked = [...allRows].filter((r) => r.tvTrades >= 50).sort((a, b) => (b.tvAvgR - a.tvAvgR) || (b.tvPF - a.tvPF));
const top3 = ranked.slice(0, 3);

// Placebo on Top 3 only (fast & clean)
const rng = mulberry32(SEED);
const validH1 = [];
for (let k = 205; k < h1.length - 2; k++) {
  if (!isWeekendIST(h1[k].closeTs) && dTrend[k] !== 0) validH1.push(k);
}
for (const r of top3) {
  const scores = [];
  for (let p = 0; p < PLACEBO_RUNS; p++) {
    const sample = [];
    for (let i = 0; i < r.allCount; i++) {
      const k = validH1[Math.floor(rng() * validH1.length)];
      const dir = dTrend[k];
      sample.push({ h1Idx: k, entryOpenTs: h1[k + 1].openTs, dir, slRef: dir === 1 ? h1[k].l : h1[k].h });
    }
    sample.sort((a, b) => a.entryOpenTs - b.entryOpenTs);
    scores.push(stats(simulate(m, h1, indH1, sample, r.exit)).avgNetR);
  }
  scores.sort((a, b) => a - b);
  const beat = scores.filter((v) => v < r.allAvgR).length;
  r.placeboPct = +((100 * beat) / PLACEBO_RUNS).toFixed(1);
  r.pass =
    r.trAvgR > 0 && r.trPF > 1.2 &&
    r.vaAvgR > 0 && r.vaPF > 1.2 &&
    r.teAvgR > 0 && r.tePF > 1.2 &&
    r.teTrades >= 100 &&
    r.posYearPct >= 60 &&
    r.exTop5R > 0 &&
    r.placeboPct > 95 ? 'PASS' : '-';
}

const passCount = top3.filter((r) => r.pass === 'PASS').length;
fs.mkdirSync(OUT, { recursive: true });
const csv = (list) => [Object.keys(list[0]).join(','), ...list.map((r) => Object.values(r).join(','))].join('\n');
fs.writeFileSync(path.join(OUT, 'stepf.csv'), csv(allRows));

const md = [
  `# XAUUSD Step F: MTF Chain Research`,
  `Combos tried: ${allRows.length} (strictly 64 max) | PASS (in Top 3): ${passCount}`,
  `NOTE: Test 20% data has already been viewed TWICE (Step D & Step E). Ranking strictly on Train+Val (80%).`,
  `Cost: $${BASE_COST} | Swap stress: $${SWAP_STRESS}/oz/night | Hold: 5 days.`,
  ``,
  `## Top 3 Selected from Train+Val (Test revealed once)`,
  `| Context | Event (1h) | Trigger (15m) | Exit | /day | TV avgR | TV PF | Tr PF | Va PF | Te T | Te Win% | Te avgR | Te PF | TeSwapR | PosYr% | ExTop5R | Placebo% | Gate |`,
  `|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|`,
  ...top3.map((r) => `| ${r.ctx} | ${r.event} | ${r.trigger} | ${r.exit} | ${r.perDay} | ${r.tvAvgR} | ${r.tvPF} | ${r.trPF} | ${r.vaPF} | ${r.teTrades} | ${r.teWinPct} | ${r.teAvgR} | ${r.tePF} | ${r.teSwapAvgR} | ${r.posYearPct}% | ${r.exTop5R} | ${r.placeboPct} | ${r.pass} |`),
].join('\n');

fs.writeFileSync(path.join(OUT, 'stepf.md'), md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\n' + md + '\n');
console.log(md);
