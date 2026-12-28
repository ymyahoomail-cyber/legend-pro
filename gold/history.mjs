// XAUUSD Special Engine — Historical Dukascopy CSV.gz Backtester (Node 22+, no npm)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { GOLD_CONFIG, getISTDayKey, isWeekendIST, toISTString } from './config.mjs';
import { buildAllIndicators } from './indicators.mjs';
import { GOLD_STRATEGIES, precomputeDWM } from './strategies.mjs';

const DATA_DIR = path.resolve('gold-data');
const TF_LIST = ['5m', '10m', '15m', '25m', '30m', '1h', '4h'];
const TF_MS = {
  '5m': 5 * 60000,
  '10m': 10 * 60000,
  '15m': 15 * 60000,
  '25m': 25 * 60000,
  '30m': 30 * 60000,
  '1h': 60 * 60000,
  '4h': 4 * 60 * 60000,
};

function loadBars1m() {
  if (!fs.existsSync(DATA_DIR)) {
    throw new Error(`Missing directory: ${DATA_DIR}`);
  }
  const files = fs.readdirSync(DATA_DIR)
    .filter(f => /^xau_\d{4}\.csv\.gz$/.test(f))
    .sort();
  if (!files.length) throw new Error('No xau_YYYY.csv.gz files found in gold-data/');

  const bars = [];
  for (const file of files) {
    const gz = fs.readFileSync(path.join(DATA_DIR, file));
    const text = zlib.gunzipSync(gz).toString('utf8');
    const lines = text.split('\n');
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const [ts, o, h, l, c, v, sp] = line.split(',');
      const openTs = Number(ts);
      if (!Number.isFinite(openTs)) continue;
      bars.push({
        openTs,
        closeTs: openTs + 60000 - 1,
        o: Number(o),
        h: Number(h),
        l: Number(l),
        c: Number(c),
        v: Number(v) || 0,
        spread: sp !== undefined && sp !== '' && Number.isFinite(Number(sp)) ? Math.max(0, Number(sp)) : null,
      });
    }
  }
  bars.sort((a, b) => a.openTs - b.openTs);
  return { files, bars };
}

function findGaps(bars1m) {
  const gaps = [];
  for (let i = 1; i < bars1m.length; i++) {
    const diffMin = (bars1m[i].openTs - bars1m[i - 1].openTs) / 60000;
    if (diffMin > 60) {
      gaps.push({
        from: toISTString(bars1m[i - 1].openTs),
        to: toISTString(bars1m[i].openTs),
        hours: +(diffMin / 60).toFixed(1),
      });
    }
  }
  return gaps;
}

function aggregate(bars1m, tf) {
  const ms = TF_MS[tf];
  const out = [];
  let cur = null;
  for (const b of bars1m) {
    const key = Math.floor(b.openTs / ms) * ms;
    if (!cur || cur.bucket !== key) {
      if (cur) out.push(cur);
      cur = {
        bucket: key,
        openTs: b.openTs,
        closeTs: b.closeTs,
        o: b.o,
        h: b.h,
        l: b.l,
        c: b.c,
        v: b.v,
        spread: b.spread,
      };
    } else {
      if (b.h > cur.h) cur.h = b.h;
      if (b.l < cur.l) cur.l = b.l;
      cur.c = b.c;
      cur.v += b.v;
      cur.closeTs = b.closeTs;
      if (b.spread !== null) cur.spread = b.spread;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function lowerBound(arr, targetTs) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].openTs < targetTs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function simulate(barsTF, bars1m, strategyName, ind, dwm, { ctcUsd = 3.0, targetR = 1.0 } = {}) {
  const fn = GOLD_STRATEGIES[strategyName];
  const trades = [];
  const slByDay = new Map();
  let busyUntil = 0;

  for (let k = 205; k < barsTF.length - 1; k++) {
    const bar = barsTF[k];
    if (bar.closeTs < busyUntil) continue;
    if (GOLD_CONFIG.skipWeekendsIST && isWeekendIST(bar.closeTs)) continue;
    const dayKey = getISTDayKey(bar.closeTs);
    if ((slByDay.get(dayKey) || 0) >= GOLD_CONFIG.maxDailySL) continue;

    const sig = fn(barsTF, k, ind, dwm);
    if (!sig) continue;

    const nextBar = barsTF[k + 1];
    const startIdx = lowerBound(bars1m, nextBar.openTs);
    if (startIdx >= bars1m.length || bars1m[startIdx].openTs > nextBar.closeTs) {
      continue; // 1m data missing -> SKIP
    }

    const entry = bars1m[startIdx].o;
    const atrVal = Math.max(ind.atr[k], 0.5);
    const structDist = Math.abs(entry - sig.slRef);
    const risk = Math.max(structDist + atrVal * 0.5, 2.0);
    const dir = sig.side === 'BUY' ? 1 : -1;
    let sl = entry - dir * risk;
    const targetDist = Math.max(risk * targetR, GOLD_CONFIG.minTargetUsd);
    const target = entry + dir * targetDist;
    const ctcLevel = ctcUsd !== null ? entry + dir * ctcUsd : null;

    const deadline = nextBar.openTs + GOLD_CONFIG.maxHoldMinutes * 60000;
    let hit05R = false, hit1R = false, hit3 = false, hit4 = false, ctcActive = false;
    let outcome = 'EXPIRED';
    let exitPrice = bars1m[startIdx].c;
    let exitTs = bars1m[startIdx].closeTs;

    for (let i = startIdx; i < bars1m.length; i++) {
      const m = bars1m[i];
      if (m.openTs >= deadline) {
        outcome = 'EXPIRED';
        exitPrice = m.c;
        exitTs = m.closeTs;
        break;
      }
      const slHit = dir === 1 ? m.l <= sl : m.h >= sl;
      if (slHit) {
        outcome = ctcActive ? 'CTC' : 'SL';
        exitPrice = sl;
        exitTs = m.closeTs;
        break;
      }
      const fav = dir === 1 ? m.h - entry : entry - m.l;
      if (fav >= risk * 0.5) hit05R = true;
      if (fav >= risk * 1.0) hit1R = true;
      if (fav >= 3.0) hit3 = true;
      if (fav >= 4.0) hit4 = true;
      if (!ctcActive && ctcLevel !== null && fav >= ctcUsd) {
        ctcActive = true;
        sl = entry;
      }
      if (dir === 1 ? m.h >= target : m.l <= target) {
        outcome = 'TARGET';
        exitPrice = target;
        exitTs = m.closeTs;
        break;
      }
      exitPrice = m.c;
      exitTs = m.closeTs;
    }

    const spread = bars1m[startIdx].spread !== null ? bars1m[startIdx].spread : GOLD_CONFIG.spreadUsd;
    const cost = spread + GOLD_CONFIG.slippageUsd;
    busyUntil = exitTs;
    if (outcome === 'SL') slByDay.set(dayKey, (slByDay.get(dayKey) || 0) + 1);
    const grossUsd = dir * (exitPrice - entry);
    const netUsd = grossUsd - cost;
    const netR = netUsd / risk;
    const year = new Date(nextBar.openTs).getUTCFullYear();
    trades.push({ ts: nextBar.openTs, year, side: sig.side, outcome, hit05R, hit1R, hit3, hit4, netUsd, netR });
  }
  return trades;
}

function stats(trades) {
  const n = trades.length;
  if (!n) return { n: 0, win: 0, sl: 0, ctc: 0, h05: 0, h1: 0, h3: 0, h4: 0, avgR: 0, pf: 0, streak: 0, dd: 0, buys: 0, sells: 0 };
  const win = trades.filter(t => t.outcome === 'TARGET').length;
  const sl = trades.filter(t => t.outcome === 'SL').length;
  const ctc = trades.filter(t => t.outcome === 'CTC').length;
  const buys = trades.filter(t => t.side === 'BUY').length;
  const sells = trades.filter(t => t.side === 'SELL').length;
  const h05 = trades.filter(t => t.hit05R).length;
  const h1 = trades.filter(t => t.hit1R).length;
  const h3 = trades.filter(t => t.hit3).length;
  const h4 = trades.filter(t => t.hit4).length;
  const gw = trades.filter(t => t.netUsd > 0).reduce((s, t) => s + t.netUsd, 0);
  const gl = Math.abs(trades.filter(t => t.netUsd < 0).reduce((s, t) => s + t.netUsd, 0));
  let st = 0, maxSt = 0, eq = 0, pk = 0, dd = 0;
  for (const t of trades) {
    if (t.outcome === 'SL') { st++; if (st > maxSt) maxSt = st; } else st = 0;
    eq += t.netR; if (eq > pk) pk = eq; if (pk - eq > dd) dd = pk - eq;
  }
  return {
    n,
    win: +(win / n * 100).toFixed(1),
    sl: +(sl / n * 100).toFixed(1),
    ctc: +(ctc / n * 100).toFixed(1),
    h05: +(h05 / n * 100).toFixed(1),
    h1: +(h1 / n * 100).toFixed(1),
    h3: +(h3 / n * 100).toFixed(1),
    h4: +(h4 / n * 100).toFixed(1),
    avgR: +(trades.reduce((s, t) => s + t.netR, 0) / n).toFixed(3),
    pf: gl > 0 ? +(gw / gl).toFixed(2) : 0,
    streak: maxSt,
    dd: +dd.toFixed(2),
    buys,
    sells,
  };
}

function main() {
  const { files, bars } = loadBars1m();
  if (!bars.length) throw new Error('No 1m bars loaded');
  const gaps = findGaps(bars);
  const allRows = [];
  let passCount = 0;
  let combos = 0;

  for (const tf of TF_LIST) {
    const barsTF = aggregate(bars, tf);
    const ind = buildAllIndicators(barsTF);
    const dwm = precomputeDWM(barsTF);
    for (const name of Object.keys(GOLD_STRATEGIES)) {
      for (const ctcUsd of [3.0, 5.0, null]) {
        combos++;
        const tr = simulate(barsTF, bars, name, ind, dwm, { ctcUsd, targetR: 1.0 });
        const s = stats(tr);
        const testStart = Math.floor(tr.length * 0.8);
        const testTr = tr.slice(testStart);
        const ts = stats(testTr);
        let gate = 'FAIL';
        if (testTr.length >= GOLD_CONFIG.gate.minTestTrades) {
          if (ctcUsd === null && ts.h05 >= GOLD_CONFIG.gate.ctcOff05RMin && ts.h1 >= GOLD_CONFIG.gate.ctcOff1RMin) gate = 'PASS';
          if (ctcUsd !== null && ts.avgR > GOLD_CONFIG.gate.ctcOnAvgNetRMin && ts.pf > GOLD_CONFIG.gate.ctcOnPFMin) gate = 'PASS';
        }
        if (gate === 'PASS') passCount++;
        const mode = ctcUsd === null ? 'OFF' : `CTC$${ctcUsd}`;
        allRows.push({ name, tf, mode, s, testN: testTr.length, gate });
      }
    }
  }

  allRows.sort((a, b) => (b.gate === 'PASS' ? 1 : 0) - (a.gate === 'PASS' ? 1 : 0) || b.s.avgR - a.s.avgR || b.s.pf - a.s.pf);

  const lines = [];
  lines.push(`# XAUUSD Special Engine — Dukascopy 1m Historical Report`);
  lines.push(`Files: ${files.join(', ')}`);
  lines.push(`Bars (1m): ${bars.length}`);
  lines.push(`Coverage: ${toISTString(bars[0].openTs)} -> ${toISTString(bars[bars.length - 1].closeTs)}`);
  lines.push(`Gaps (>60m): ${gaps.length}`);
  lines.push(`Combos tested: ${combos} | Gate PASS: ${passCount === 0 ? '0 PASS' : passCount}`);
  lines.push('');
  lines.push(`## Top 20 Combos`);
  lines.push(`| Strategy | TF | Mode | Trades | BUY/SELL | 0.5R% | 1R% | +$3% | +$4% | Win% | SL% | CTC% | avgNetR | PF | MaxSL | DD | TestN | Gate |`);
  lines.push(`|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|`);
  for (const r of allRows.slice(0, 20)) {
    const { s } = r;
    lines.push(`| ${r.name} | ${r.tf} | ${r.mode} | ${s.n} | ${s.buys}/${s.sells} | ${s.h05} | ${s.h1} | ${s.h3} | ${s.h4} | ${s.win} | ${s.sl} | ${s.ctc} | ${s.avgR} | ${s.pf} | ${s.streak} | ${s.dd} | ${r.testN} | ${r.gate} |`);
  }

  const out = lines.join('\n');
  console.log(out);
  fs.mkdirSync('gold-data', { recursive: true });
  fs.writeFileSync('gold-data/report.md', out, 'utf8');
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n', 'utf8');
  }
}

main();
