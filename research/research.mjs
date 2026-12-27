// Legend Pro — Deep-History Research Engine (Node.js 22+, no npm packages)
// Imports the EXACT shared indicator/signal/simulation core from server/server.mjs
import { writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALERT_ASSETS,
  ALERT_TIMEFRAMES,
  STRATEGY_META,
  simulateTradesAsync,
  FILTERS,
} from '../server/server.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RULES_OUT = join(HERE, '..', 'server', 'rules.json');

const MIN_TRADES = 30;
const OOS_RATIO = 0.30;
const CTC = process.env.CTC_AFTER_T1 === 'true';

// One page of klines. Throws after repeated failure so partial history is never saved.
async function fetchPage(pair, tf, startTime) {
  let lastError = '';
  for (let attempt = 0; attempt < 6; attempt++) {
    const host = attempt % 2 ? 'https://api.binance.com' : 'https://data-api.binance.vision';
    let wait = 1000 * (attempt + 1);
    try {
      const res = await fetch(`${host}/api/v3/klines?symbol=${pair}&interval=${tf}&limit=1000&startTime=${startTime}`, { signal: AbortSignal.timeout(20000) });
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows)) return rows;
      }
      lastError = `HTTP ${res.status}`;
      if (res.status === 429 || res.status === 418) wait = Number(res.headers.get('retry-after') || 60) * 1000;
    } catch (e) { lastError = e?.message || 'network error'; }
    await new Promise(r => setTimeout(r, wait));
  }
  throw new Error(`History download failed for ${pair} ${tf}: ${lastError}`);
}

// Full history from the Binance listing date up to the last closed candle.
async function fetchDeepHistory(pair, tf) {
  const out = [];
  const now = Date.now();
  let startTime = 0;
  for (;;) {
    const rows = await fetchPage(pair, tf, startTime);
    for (const r of rows) {
      const closeTs = Number(r[6]);
      if (closeTs >= now) continue;
      out.push({ openTs: Number(r[0]), o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]), v: Number(r[5]), closeTs });
    }
    if (rows.length < 1000) break;
    startTime = Number(rows[rows.length - 1][0]) + 1;
    await new Promise(r => setTimeout(r, 150));
  }
  return out;
}

const day = ts => new Date(ts + 330 * 60000).toISOString().slice(0, 10);

function summarize(trades) {
  const total = trades.length;
  const pct = n => (total ? +((n / total) * 100).toFixed(1) : 0);
  const ctcCount = trades.filter(t => t.outcome === 'CTC').length;
  return {
    total,
    ctcCount,
    pctT1: pct(trades.filter(t => t.hitT1 || t.outcome === 'T2').length),
    pctT2: pct(trades.filter(t => t.outcome === 'T2').length),
  };
}

// The strict gate: 1:0.50 >= 80% AND 1:1 >= 60%, 100+ trades, 4+ years, every split and year.
export function strictGate(bars, trades) {
  const byYear = {};
  for (const t of trades) (byYear[new Date(bars[t.k].closeTs).getUTCFullYear()] ||= []).push(t);
  const years = Object.fromEntries(Object.entries(byYear).map(([y, list]) => [y, summarize(list)]));
  const i1 = Math.floor(bars.length * 0.6), i2 = Math.floor(bars.length * 0.8);
  const validation = summarize(trades.filter(t => t.k >= i1 && t.k < i2));
  const test = summarize(trades.filter(t => t.k >= i2));
  const all = summarize(trades);
  const fails = [];
  if (all.total < 100) fails.push(`trades ${all.total} < 100`);
  if (Object.keys(years).length < 4) fails.push('less than 4 years');
  if (all.pctT1 < 80 || all.pctT2 < 60) fails.push(`overall ${all.pctT1}% / ${all.pctT2}% (need 80 / 60)`);
  for (const [y, s] of Object.entries(years)) if (s.total >= 15 && (s.pctT1 < 70 || s.pctT2 < 50)) fails.push(`year ${y} weak`);
  for (const [name, s] of [['validation', validation], ['test', test]]) if (s.pctT1 < 75 || s.pctT2 < 55) fails.push(`${name} weak`);
  if (test.total < 30) fails.push(`test trades ${test.total} < 30`);
  return { verified: fails.length === 0, fails, years, validation, test, ctcCount: all.ctcCount };
}

function qualifies(res) {
  if (res.total < MIN_TRADES) return false;
  if (res.pctT2 >= 60) return true;
  if (res.pctT1 >= 70 && res.pctT2 >= 55) return true;
  return false;
}

function qualifiesOOS(res) {
  if (res.total < 8) return false;
  if (res.pctT2 >= 55) return true;
  return false;
}

export function metrics(trades) {
  let gain = 0, loss = 0, streak = 0, maxLosingStreak = 0, sum = 0;
  for (const t of trades) {
    sum += t.netR;
    if (t.netR > 0) { gain += t.netR; streak = 0; }
    else { loss -= t.netR; maxLosingStreak = Math.max(maxLosingStreak, ++streak); }
  }
  return {
    avgNetR: trades.length ? +(sum / trades.length).toFixed(3) : 0,
    profitFactor: loss > 0 ? +(gain / loss).toFixed(2) : null,
    maxLosingStreak,
  };
}

// Lower bound of the 95% Wilson interval, in percent.
export function wilson(wins, n) {
  if (!n) return 0;
  const z = 1.96, p = wins / n;
  return +(100 * (p + z * z / (2 * n) - z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / (1 + z * z / n)).toFixed(1);
}

// 1m bars for one candle only, cached. null = unavailable (worst case is assumed).
function minuteLoader(pair) {
  const cache = new Map();
  return async candle => {
    if (cache.has(candle.openTs)) return cache.get(candle.openTs);
    let out = [];
    try {
      let from = candle.openTs;
      while (from <= candle.closeTs) {
        const rows = await fetchPage(pair, '1m', from);
        const inside = rows.filter(r => Number(r[0]) <= candle.closeTs);
        for (const r of inside) out.push({ o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]) });
        if (rows.length < 1000 || inside.length < rows.length) break;
        from = Number(rows[rows.length - 1][0]) + 1;
      }
    } catch { out = []; }
    const value = out.length ? out : null;
    cache.set(candle.openTs, value);
    return value;
  };
}

let combinationsTried = 0;

// Filter is chosen on the first 60% only. 60-80% validates, the last 20% is only reported.
export async function pickFilter(bars, strategyId, costPct, load1m) {
  const cut = Math.floor(bars.length * 0.6);
  const run = filter => { combinationsTried++; return simulateTradesAsync(bars, strategyId, { costPct, cooldownBars: 1, maxHoldBars: 100, filter, ctcAfterT1: CTC }, load1m); };
  const older = res => summarize(res.trades.filter(t => t.k < cut));
  let best = { filter: 'none', full: await run('none') };
  const base = older(best.full);
  let bestScore = base.pctT1 + base.pctT2;
  for (const filter of FILTERS.slice(1)) {
    const full = await run(filter);
    const s = older(full);
    if (s.total < 60 || s.pctT1 < base.pctT1 + 2 || s.pctT2 < base.pctT2) continue;
    if (s.pctT1 + s.pctT2 > bestScore) { best = { filter, full }; bestScore = s.pctT1 + s.pctT2; }
  }
  return best;
}

async function main() {
  console.log('Legend Pro Deep-History Research started...');
  const rules = [];
  const allStats = [];
  const strategies = Object.keys(STRATEGY_META);

  for (const [sym, meta] of Object.entries(ALERT_ASSETS)) {
    const load1m = minuteLoader(meta.pair);
    for (const tf of ALERT_TIMEFRAMES) {
      process.stdout.write(`Fetching ${sym} (${meta.pair}) ${tf}... `);
      const bars = await fetchDeepHistory(meta.pair, tf);
      if (bars.length < 200) { console.log(`${bars.length} candles (skipped)`); continue; }
      console.log(`${bars.length} candles, ${day(bars[0].closeTs)} to ${day(bars[bars.length - 1].closeTs)}`);

      const splitIdx = Math.floor(bars.length * (1 - OOS_RATIO));
      const oosBars = bars.slice(splitIdx);
      const comboStats = [];

      for (const strategyId of strategies) {
        const { filter, full } = await pickFilter(bars, strategyId, meta.roundTripCostPct, load1m);
        const oos = await simulateTradesAsync(oosBars, strategyId, { costPct: meta.roundTripCostPct, cooldownBars: 1, maxHoldBars: 100, filter, ctcAfterT1: CTC }, load1m);
        const money = metrics(full.trades);

        if (full.total > 0) {
          const row = {
            sym,
            tf,
            strategyId,
            filter,
            total: full.total,
            ctcCount: full.ctcCount ?? 0,
            pctT1: +full.pctT1.toFixed(1),
            pctT2: +full.pctT2.toFixed(1),
            oosTotal: oos.total,
            oosCtcCount: oos.ctcCount ?? 0,
            oosPctT1: +oos.pctT1.toFixed(1),
            oosPctT2: +oos.pctT2.toFixed(1),
          };
          comboStats.push(row);
          const gate = strictGate(bars, full.trades);
          if (gate.verified) console.log(`  STRICT PASS: ${sym} ${tf} ${strategyId}`);
          row.gateFails = gate.fails;
          allStats.push(row);
        }

        const gate = strictGate(bars, full.trades);
        if (money.avgNetR <= 0) continue; // loses money after costs
        if (!gate.verified && !(qualifies(full) && qualifiesOOS(oos))) continue;

        rules.push({
          sym,
          tf,
          strategyId,
          version: STRATEGY_META[strategyId].version,
          filter,
          ctcAfterT1: CTC,
          ...money,
          wilsonT1: wilson(full.winsT1, full.total),
          lowSample: full.total < 100 || gate.test.total < 30,
          missing1mCount: full.missing1mCount,
          candlesCount: bars.length,
          startDate: day(bars[0].closeTs),
          endDate: day(bars[bars.length - 1].closeTs),
          verified: gate.verified,
          gateFails: gate.fails,
          years: gate.years,
          validation: gate.validation,
          test: gate.test,
          total: full.total,
          winsT1: full.winsT1,
          winsT2: full.winsT2,
          ctcCount: full.ctcCount ?? 0,
          losses: full.losses,
          expired: full.expired,
          pctT1: +full.pctT1.toFixed(1),
          pctT2: +full.pctT2.toFixed(1),
          oosTotal: oos.total,
          oosCtcCount: oos.ctcCount ?? 0,
          oosPctT1: +oos.pctT1.toFixed(1),
          oosPctT2: +oos.pctT2.toFixed(1),
        });
        console.log(`  ${gate.verified ? 'VERIFIED' : 'OBSERVATION'}: ${sym} ${tf} ${strategyId} | filter=${filter} | 1:0.5=${full.pctT1.toFixed(1)}% | 1:1=${full.pctT2.toFixed(1)}% (${full.winsT2}/${full.total}) | CTC=${full.ctcCount ?? 0} | avgR=${money.avgNetR} PF=${money.profitFactor} test=${gate.test.total} | OOS 1:1=${oos.pctT2.toFixed(1)}%`);
      }

      comboStats.sort((a, b) => (b.pctT2 - a.pctT2) || (b.pctT1 - a.pctT1));
      for (const s of comboStats.slice(0, 2)) {
        console.log(`  TOP: ${s.sym} ${s.tf} ${s.strategyId} | T=${s.total} | 1:0.5=${s.pctT1}% | 1:1=${s.pctT2}% | CTC=${s.ctcCount} | OOS(T=${s.oosTotal}) 1:1=${s.oosPctT2}%`);
      }
    }
  }

  console.log('\n=== OVERALL TOP 10 STRATEGIES (by 1:1 accuracy, min 20 trades) ===');
  allStats
    .filter(s => s.total >= 20)
    .sort((a, b) => (b.pctT2 - a.pctT2) || (b.pctT1 - a.pctT1))
    .slice(0, 10)
    .forEach(s => {
      console.log(`  ${s.sym} ${s.tf} ${s.strategyId} | T=${s.total} | 1:0.5=${s.pctT1}% | 1:1=${s.pctT2}% | CTC=${s.ctcCount} | OOS(T=${s.oosTotal}) 1:1=${s.oosPctT2}%`);
    });

  rules.sort((a, b) => (b.wilsonT1 - a.wilsonT1) || (b.pctT2 - a.pctT2) || (b.pctT1 - a.pctT1) || (b.total - a.total));
  console.log(`\nStrict 80/60 gate passed: ${rules.filter(r => r.verified).length} of ${rules.length} saved rules`);
  const payload = {
    updatedAt: new Date().toISOString(),
    ctcAfterT1: CTC,
    combinationsTried,
    verifiedCount: rules.filter(r => r.verified).length,
    rulesCount: rules.length,
    rules,
  };
  await writeFile(RULES_OUT, JSON.stringify(payload, null, 2), 'utf8');
  console.log(`\nDone! Saved ${rules.length} qualifying rules to ${RULES_OUT}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(e => {
    console.error('Research failed:', e);
    process.exit(1);
  });
}
