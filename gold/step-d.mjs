// STEP D: XAUUSD accuracy report. New file only; does not change other files.
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { GOLD_CONFIG, getISTDayKey, isWeekendIST } from './config.mjs';
import { buildAllIndicators } from './indicators.mjs';
import { GOLD_STRATEGIES, precomputeDWM } from './strategies.mjs';

const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const DATA = arg('--data', 'gold-data'), OUT = arg('--out', 'gold-report');
const COST = GOLD_CONFIG.spreadUsd + GOLD_CONFIG.slippageUsd;
const HOLD = GOLD_CONFIG.maxHoldMinutes * 60000;

// ---------- data ----------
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
    if (!cur || cur.openTs !== b) { cur = { openTs: b, closeTs: b + ms, o: m.o[i], h: m.h[i], l: m.l[i], c: m.c[i] }; out.push(cur); }
    else { if (m.h[i] > cur.h) cur.h = m.h[i]; if (m.l[i] < cur.l) cur.l = m.l[i]; cur.c = m.c[i]; }
  }
  return out;
}

// ---------- G12 / G13 exact rules ----------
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

// ---------- higher timeframe trend (closed candles only) ----------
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

// ---------- signals and simulation ----------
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
// R05/R1: target = 0.5R / 1R, no CTC. OFF/CTC3/CTC5: target = max(1R, $4).
const MODES = { R05: { r: 0.5 }, R1: { r: 1 }, OFF: { r: 1, min: 4 }, CTC3: { r: 1, min: 4, ctc: 3 }, CTC5: { r: 1, min: 4, ctc: 5 } };
function simulate(m, bars, ind, list, mode) {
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
    const risk = Math.max(Math.abs(entry - s.slRef) + Math.max(ind.atr[s.k], 0.5) * 0.5, 2);
    const target = entry + d * Math.max(risk * mode.r, mode.min || 0);
    let sl = entry - d * risk, moved = false, result = 'TIME', exit = entry, exitTs = m.ts[i];
    const end = m.ts[i] + HOLD;
    for (; i < m.n && m.ts[i] < end; i++) {
      const hi = m.h[i], lo = m.l[i];
      exitTs = m.ts[i] + 60000;
      if (d === 1 ? lo <= sl : hi >= sl) { result = moved ? 'CTC' : 'SL'; exit = sl; break; }
      if (d === 1 ? hi >= target : lo <= target) { result = 'TARGET'; exit = target; break; }
      if (mode.ctc && !moved && (d === 1 ? hi >= entry + mode.ctc : lo <= entry - mode.ctc)) { moved = true; sl = entry; }
      exit = m.c[i];
    }
    busy = exitTs;
    if (result === 'SL') slDay.set(day, (slDay.get(day) || 0) + 1);
    trades.push({ ts: next.openTs, d, result, risk, netR: (d * (exit - entry) - COST) / risk });
  }
  return trades;
}
function stats(t) {
  const n = t.length;
  let win = 0, sl = 0, ctc = 0, sum = 0, gp = 0, gl = 0, run = 0, maxRun = 0, eq = 0, peak = 0, dd = 0, risk = 0;
  for (const x of t) {
    if (x.result === 'TARGET') win++;
    if (x.result === 'CTC') ctc++;
    if (x.result === 'SL') { sl++; run++; if (run > maxRun) maxRun = run; } else run = 0;
    sum += x.netR; risk += x.risk;
    if (x.netR > 0) gp += x.netR; else gl -= x.netR;
    eq += x.netR; if (eq > peak) peak = eq; if (peak - eq > dd) dd = peak - eq;
  }
  const pct = (v) => (n ? +((100 * v) / n).toFixed(2) : 0);
  return { trades: n, winPct: pct(win), slPct: pct(sl), ctcPct: pct(ctc), avgNetR: n ? +(sum / n).toFixed(3) : 0,
    pf: gl ? +(gp / gl).toFixed(2) : 0, maxStreak: maxRun, maxDD: +dd.toFixed(1), avgRiskUsd: n ? +(risk / n).toFixed(2) : 0 };
}

// ---------- run ----------
const m = load1m();
const first = m.ts[0], span = m.ts[m.n - 1] - first, cut1 = first + span * 0.6, cut2 = first + span * 0.8;
const weekdays = span / 86400000 * 5 / 7;
const h1 = resample(m, 60), h4 = resample(m, 240), d1 = resample(m, 1440);
const rows = [], yearly = [], verdicts = [];

for (const [tf, mins] of [['15m', 15], ['1h', 60]]) {
  const bars = resample(m, mins), ind = buildAllIndicators(bars), dwm = precomputeDWM(bars);
  ind.di = dmi(bars);
  const t1 = htfTrend(bars, h1), t4 = htfTrend(bars, h4), td = htfTrend(bars, d1);
  const nearLevel = (s) => [dwm.pdh, dwm.pdl, dwm.pwh, dwm.pwl].some((a) =>
    Math.min(Math.abs(bars[s.k].l - a[s.k]), Math.abs(bars[s.k].h - a[s.k])) <= ind.atr[s.k] * 0.5);
  const filters = { none: () => true, h4trend: (s) => t4[s.k] === s.dir, dtrend: (s) => td[s.k] === s.dir, nearDW: nearLevel };
  if (tf === '15m') filters.h1trend = (s) => t1[s.k] === s.dir;

  for (const [name, fn] of Object.entries(STRATS)) {
    const all = signals(bars, fn, ind, dwm);
    for (const [fname, keep] of Object.entries(filters)) {
      const list = all.filter(keep), res = {};
      for (const [mname, mode] of Object.entries(MODES)) {
        const t = simulate(m, bars, ind, list, mode);
        const parts = { all: t, train: t.filter((x) => x.ts < cut1), val: t.filter((x) => x.ts >= cut1 && x.ts < cut2),
          test: t.filter((x) => x.ts >= cut2), buy: t.filter((x) => x.d === 1), sell: t.filter((x) => x.d === -1) };
        res[mname] = {};
        for (const [seg, set] of Object.entries(parts)) {
          res[mname][seg] = stats(set);
          rows.push({ tf, strategy: name, filter: fname, mode: mname, segment: seg, ...res[mname][seg],
            perDay: seg === 'all' ? +(set.length / weekdays).toFixed(2) : '' });
        }
        const years = new Map();
        for (const x of t) { const y = new Date(x.ts + 19800000).getUTCFullYear(); if (!years.has(y)) years.set(y, []); years.get(y).push(x); }
        for (const [year, set] of years) yearly.push({ tf, strategy: name, filter: fname, mode: mname, year, ...stats(set) });
      }
      const pass = ['train', 'val', 'test'].every((s) => res.R05[s].winPct >= 75 && res.R1[s].winPct >= 60)
        && res.R05.test.trades >= 100 && res.R1.test.trades >= 100
        && res.CTC3.test.avgNetR > 0 && res.CTC3.test.pf > 1.2;
      verdicts.push({ tf, name, fname, pass, a: res.R05.test, b: res.R1.test, c: res.CTC3.test });
    }
    console.log(`${tf} ${name} done (${all.length} signals)`);
  }
}

// ---------- report ----------
const csv = (list) => [Object.keys(list[0]).join(','), ...list.map((r) => Object.values(r).join(','))].join('\n');
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'stepd.csv'), csv(rows));
fs.writeFileSync(path.join(OUT, 'stepd_yearly.csv'), csv(yearly));
const passed = verdicts.filter((v) => v.pass);
const line = (v) => `| ${v.tf} | ${v.name} | ${v.fname} | ${v.a.trades} | ${v.a.winPct} | ${v.b.winPct} | ${v.c.avgNetR} | ${v.c.pf} | ${v.pass ? 'PASS' : '-'} |`;
const top = [...verdicts].filter((v) => v.c.trades >= 100).sort((x, y) => y.c.avgNetR - x.c.avgNetR).slice(0, 20);
const md = [`# XAUUSD Step D`, `Combos: ${verdicts.length} | GATE PASS: ${passed.length}`,
  `Cost per trade: $${COST}. Test = last 20% of the period.`, '',
  '| TF | Strategy | Filter | Test trades | 0.5R win% | 1R win% | CTC3 avgNetR | CTC3 PF | Gate |', '|---|---|---|---|---|---|---|---|---|',
  ...(passed.length ? passed : top).map(line)].join('\n');
fs.writeFileSync(path.join(OUT, 'stepd.md'), md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
console.log(md);
