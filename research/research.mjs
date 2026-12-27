// Legend Pro — Deep-History Research Engine (Node.js 22+, no npm packages)
// Imports the EXACT shared indicator/signal/simulation core from server/server.mjs
import { writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALERT_ASSETS,
  ALERT_TIMEFRAMES,
  STRATEGY_META,
  FILTERS,
  simulateTrades,
  simulateTrades1m,
  computeMetrics,
} from '../server/server.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RULES_OUT = join(HERE, '..', 'server', 'rules.json');

const CTC_AFTER_T1 = (process.env.CTC_AFTER_T1 || 'false').toLowerCase() === 'true';
const MIN_TRADES = 30;
const MIN_TEST_TRADES = 30;
const OOS_RATIO = 0.20;

const oneMinCache = new Map();

async function fetchPage(pair, tf, startTime, limit = 1000) {
  let lastError = '';
  for (let attempt = 0; attempt < 6; attempt++) {
    const host = attempt % 2 ? 'https://api.binance.com' : 'https://data-api.binance.vision';
    let wait = 1000 * (attempt + 1);
    try {
      const res = await fetch(
        `${host}/api/v3/klines?symbol=${pair}&interval=${tf}&limit=${limit}&startTime=${startTime}`,
        { signal: AbortSignal.timeout(20_000) }
      );
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows)) return rows;
      }
      lastError = `HTTP ${res.status}`;
      if (res.status === 429 || res.status === 418) {
        wait = Number(res.headers.get('retry-after') || 60) * 1000;
      }
    } catch (e) {
      lastError = e?.message || 'network error';
    }
    await new Promise(r => setTimeout(r, wait));
  }
  throw new Error(`History download failed for ${pair} ${tf}: ${lastError}`);
}

async function fetchDeepHistory(pair, tf) {
  const out = [];
  const now = Date.now();
  let startTime = 0;
  for (;;) {
    const rows = await fetchPage(pair, tf, startTime, 1000);
    for (const r of rows) {
      const closeTs = Number(r[6]);
      if (closeTs >= now) continue;
      out.push({
        openTs: Number(r[0]),
        o: Number(r[1]),
        h: Number(r[2]),
        l: Number(r[3]),
        c: Number(r[4]),
        v: Number(r[5]),
        closeTs,
      });
    }
    if (rows.length < 1000) break;
    startTime = Number(rows[rows.length - 1][0]) + 1;
    await new Promise(r => setTimeout(r, 150));
  }
  return out;
}

// Fetch 1m window lazily for ambiguous candles (1d needs 2 requests), cached per asset + openTs
async function fetch1mWindowCached(sym, pair, tf, openTs, closeTs) {
  const key = `${sym}:${openTs}`;
  if (oneMinCache.has(key)) return oneMinCache.get(key);
  const out = [];
  try {
    const reqs = tf === '1d' ? 2 : 1;
    let cursor = openTs;
    for (let r = 0; r < reqs; r++) {
      const rows = await fetchPage(pair, '1m', cursor, 1000);
      for (const row of rows) {
        const oTs = Number(row[0]);
        const cTs = Number(row[6]);
        if (oTs >= openTs && cTs <= closeTs + 60_000) {
          out.push({
            openTs: oTs,
            o: Number(row[1]),
            h: Number(row[2]),
            l: Number(row[3]),
            c: Number(row[4]),
            v: Number(row[5]),
            closeTs: cTs,
          });
        }
      }
      if (!rows.length || rows.length < 1000) break;
      cursor = Number(rows[rows.length - 1][0]) + 1;
    }
  } catch {
    oneMinCache.set(key, null);
    return null;
  }
  const val = out.length ? out : null;
  oneMinCache.set(key, val);
  return val;
}

const day = ts => new Date(ts + 330 * 60_000).toISOString().slice(0, 10);

function wilsonLowerBound(wins, total, z = 1.96) {
  if (!total) return 0;
  const p = wins / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = p + z2 / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
  return +((center - margin) / denom).toFixed(4);
}

function summarizeSplit(trades, costPct) {
  const m = computeMetrics(trades, costPct);
  return {
    total: m.total,
    ctcCount: m.ctcCount,
    pctT1: m.pctT1,
    pctT2: m.pctT2,
    avgNetR: m.avgNetR,
    profitFactor: m.profitFactor,
    maxLosingStreak: m.maxLosingStreak,
  };
}

// Strict 60/20/20 gate: validation is only reported/confirmed, never used to pick filter
export function evaluateGate(bars, trades, costPct) {
  const byYear = {};
  for (const t of trades) {
    (byYear[new Date(bars[t.k].closeTs).getUTCFullYear()] ||= []).push(t);
  }
  const years = Object.fromEntries(
    Object.entries(byYear).map(([y, list]) => [y, summarizeSplit(list, costPct)])
  );
  const i1 = Math.floor(bars.length * 0.6);
  const i2 = Math.floor(bars.length * 0.8);
  const validation = summarizeSplit(trades.filter(t => t.k >= i1 && t.k < i2), costPct);
  const test = summarizeSplit(trades.filter(t => t.k >= i2), costPct);
  const all = summarizeSplit(trades, costPct);

  const fails = [];
  if (all.total < 100) fails.push(`trades ${all.total} < 100`);
  if (Object.keys(years).length < 4) fails.push('less than 4 years');
  if (all.pctT1 < 80 || all.pctT2 < 60) fails.push(`overall ${all.pctT1}% / ${all.pctT2}% (need 80 / 60)`);
  if (all.avgNetR <= 0) fails.push(`avgNetR ${all.avgNetR} <= 0`);
  if (test.total < MIN_TEST_TRADES) fails.push(`test trades ${test.total} < ${MIN_TEST_TRADES}`);
  for (const [y, s] of Object.entries(years)) {
    if (s.total >= 15 && (s.pctT1 < 70 || s.pctT2 < 50)) fails.push(`year ${y} weak`);
  }
  for (const [name, s] of [['validation', validation], ['test', test]]) {
    if (s.pctT1 < 75 || s.pctT2 < 55) fails.push(`${name} weak`);
  }

  const lowSample = all.total < 100 || test.total < MIN_TEST_TRADES;
  return {
    verified: fails.length === 0,
    lowSample,
    fails,
    years,
    validation,
    test,
    all,
  };
}

function qualifiesObservation(res) {
  if (res.total < MIN_TRADES) return false;
  if (res.avgNetR <= 0) return false;
  if (res.pctT2 >= 60) return true;
  if (res.pctT1 >= 70 && res.pctT2 >= 55) return true;
  return false;
}

function qualifiesOOS(res) {
  if (res.total < 8) return false;
  return res.pctT2 >= 55;
}

// Select filter ONLY on the first 60% of history; 60-80% validates; 80-100% is unseen test
export function pickFilter(bars, sym, strategyId, costPct) {
  const selectCut = Math.floor(bars.length * 0.6);
  const run = filter =>
    simulateTrades(bars, strategyId, {
      sym,
      costPct,
      cooldownBars: 1,
      maxHoldBars: 100,
      filter,
      ctcAfterT1: CTC_AFTER_T1,
    });

  const selectStats = res => summarizeSplit(res.trades.filter(t => t.k < selectCut), costPct);

  let best = { filter: 'none', full: run('none') };
  const base = selectStats(best.full);
  let bestScore = base.pctT1 + base.pctT2;

  for (const filter of FILTERS.slice(1)) {
    const full = run(filter);
    const s = selectStats(full);
    if (s.total < 50 || s.pctT1 < base.pctT1 + 2 || s.pctT2 < base.pctT2) continue;
    const score = s.pctT1 + s.pctT2;
    if (score > bestScore) {
      best = { filter, full };
      bestScore = score;
    }
  }
  return best;
}

async function main() {
  console.log(`Legend Pro Deep-History Research started (CTC_AFTER_T1=${CTC_AFTER_T1})...`);
  const rules = [];
  const allStats = [];
  const strategies = Object.keys(STRATEGY_META);
  let combinationsTried = 0;

  for (const [sym, meta] of Object.entries(ALERT_ASSETS)) {
    for (const tf of ALERT_TIMEFRAMES) {
      process.stdout.write(`Fetching ${sym} (${meta.pair}) ${tf}... `);
      const bars = await fetchDeepHistory(meta.pair, tf);
      if (bars.length < 200) {
        console.log(`${bars.length} candles (skipped)`);
        continue;
      }
      console.log(`${bars.length} candles, ${day(bars[0].closeTs)} to ${day(bars[bars.length - 1].closeTs)}`);

      const splitIdx = Math.floor(bars.length * (1 - OOS_RATIO));
      const oosBars = bars.slice(splitIdx);

      for (const strategyId of strategies) {
        combinationsTried += FILTERS.length;
        const { filter, full: fastFull } = pickFilter(bars, sym, strategyId, meta.roundTripCostPct);
        const full = await simulateTrades1m(bars, strategyId, {
          sym,
          costPct: meta.roundTripCostPct,
          cooldownBars: 1,
          maxHoldBars: 100,
          filter,
          ctcAfterT1: CTC_AFTER_T1,
          fetch1mWindow: (openTs, closeTs) => fetch1mWindowCached(sym, meta.pair, tf, openTs, closeTs),
        });
        const oos = await simulateTrades1m(oosBars, strategyId, {
          sym,
          costPct: meta.roundTripCostPct,
          cooldownBars: 1,
          maxHoldBars: 100,
          filter,
          ctcAfterT1: CTC_AFTER_T1,
          fetch1mWindow: (openTs, closeTs) => fetch1mWindowCached(sym, meta.pair, tf, openTs, closeTs),
        });

        const gate = evaluateGate(bars, full.trades, meta.roundTripCostPct);
        const wilsonLow = wilsonLowerBound(full.winsT2, full.total);

        if (full.total > 0) {
          allStats.push({
            sym,
            tf,
            strategyId,
            filter,
            total: full.total,
            pctT1: full.pctT1,
            pctT2: full.pctT2,
            avgNetR: full.avgNetR,
            profitFactor: full.profitFactor,
            maxLosingStreak: full.maxLosingStreak,
            wilsonLow,
            oosTotal: oos.total,
            oosPctT2: oos.pctT2,
            missing1mCount: full.missing1mCount + oos.missing1mCount,
          });
        }

        if (full.avgNetR <= 0) continue;
        if (!gate.verified && !(qualifiesObservation(full) && qualifiesOOS(oos))) continue;

        rules.push({
          sym,
          tf,
          strategyId,
          version: STRATEGY_META[strategyId].version,
          filter,
          ctcAfterT1: CTC_AFTER_T1,
          candlesCount: bars.length,
          startDate: day(bars[0].closeTs),
          endDate: day(bars[bars.length - 1].closeTs),
          verified: gate.verified,
          lowSample: gate.lowSample,
          gateFails: gate.fails,
          years: gate.years,
          validation: gate.validation,
          test: gate.test,
          total: full.total,
          winsT1: full.winsT1,
          winsT2: full.winsT2,
          ctcCount: full.ctcCount,
          losses: full.losses,
          expired: full.expired,
          pctT1: full.pctT1,
          pctT2: full.pctT2,
          avgNetR: full.avgNetR,
          profitFactor: full.profitFactor,
          maxLosingStreak: full.maxLosingStreak,
          wilsonLow,
          oosTotal: oos.total,
          oosPctT1: oos.pctT1,
          oosPctT2: oos.pctT2,
          missing1mCount: full.missing1mCount + oos.missing1mCount,
          pickedFilterFromFast: fastFull.filter,
        });

        console.log(
          `  ${gate.verified ? 'VERIFIED' : 'OBSERVATION'}${gate.lowSample ? ' [LOW SAMPLE]' : ''}: ` +
          `${sym} ${tf} ${strategyId} | filter=${filter} | T1=${full.pctT1}% | T2=${full.pctT2}% | ` +
          `testT=${gate.test.total} | avgNetR=${full.avgNetR} | PF=${full.profitFactor} | WLB=${wilsonLow}`
        );
      }
    }
  }

  rules.sort((a, b) => (b.wilsonLow - a.wilsonLow) || (b.avgNetR - a.avgNetR) || (b.total - a.total));
  const verifiedCount = rules.filter(r => r.verified).length;

  const payload = {
    updatedAt: new Date().toISOString(),
    ctcAfterT1: CTC_AFTER_T1,
    combinationsTried,
    rulesCount: rules.length,
    verifiedCount,
    rules,
  };

  await writeFile(RULES_OUT, JSON.stringify(payload, null, 2), 'utf8');
  console.log(`\nDone! Saved ${rules.length} rules (${verifiedCount} verified) after ${combinationsTried} combinations.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(e => {
    console.error('Research failed:', e);
    process.exit(1);
  });
}
