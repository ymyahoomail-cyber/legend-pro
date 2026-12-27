// Legend Pro — Deep-History Research Engine (Node.js 22+, no npm packages)
// Imports the EXACT shared indicator/signal/simulation core from server/server.mjs
import { writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALERT_ASSETS,
  ALERT_TIMEFRAMES,
  STRATEGY_META,
  simulateTrades,
} from '../server/server.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RULES_OUT = join(HERE, '..', 'server', 'rules.json');

// Deep history limits per timeframe (Binance klines: 1000 per request)
const MAX_PAGES = {
  '5m': 20,   // ~20,000 candles (~69 days)
  '15m': 20,  // ~20,000 candles (~208 days)
  '30m': 15,  // ~15,000 candles (~312 days)
  '1h': 15,   // ~15,000 candles (~625 days)
  '4h': 10,   // ~10,000 candles (~4.5 years)
  '1d': 5,    // all available daily candles
};

const MIN_TRADES = 30;
const OOS_RATIO = 0.30; // Last 30% of history for out-of-sample check

async function fetchDeepHistory(pair, tf, maxPages) {
  const out = [];
  let endTime = '';
  for (let p = 0; p < maxPages; p++) {
    let fetched = null;
    for (const host of ['https://data-api.binance.vision', 'https://api.binance.com']) {
      try {
        const url = `${host}/api/v3/klines?symbol=${pair}&interval=${tf}&limit=1000${endTime ? `&endTime=${endTime}` : ''}`;
        const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
        if (!res.ok) continue;
        const rows = await res.json();
        if (Array.isArray(rows) && rows.length) { fetched = rows; break; }
      } catch {}
    }
    if (!fetched || !fetched.length) break;
    const mapped = fetched.map(r => ({
      openTs: Number(r[0]),
      o: Number(r[1]),
      h: Number(r[2]),
      l: Number(r[3]),
      c: Number(r[4]),
      v: Number(r[5]),
      closeTs: Number(r[6]),
    }));
    out.unshift(...mapped);
    endTime = String(fetched[0][0] - 1);
    if (fetched.length < 1000) break;
    await new Promise(r => setTimeout(r, 150)); // respect rate limits
  }
  // Deduplicate & sort
  const map = new Map();
  for (const b of out) map.set(b.openTs, b);
  return [...map.values()].sort((a, b) => a.openTs - b.openTs);
}

function qualifies(res) {
  if (res.total < MIN_TRADES) return false;
  if (res.pctT2 >= 70) return true;
  if (res.pctT1 >= 80 && res.pctT2 >= 60) return true;
  return false;
}

function qualifiesOOS(res) {
  if (res.total < 5) return false;
  if (res.pctT2 >= 65) return true;
  if (res.pctT1 >= 75 && res.pctT2 >= 55) return true;
  return false;
}

async function main() {
  console.log('Legend Pro Deep-History Research started...');
  const rules = [];
  const strategies = Object.keys(STRATEGY_META);

  for (const [sym, meta] of Object.entries(ALERT_ASSETS)) {
    for (const tf of ALERT_TIMEFRAMES) {
      const pages = MAX_PAGES[tf] || 10;
      process.stdout.write(`Fetching ${sym} (${meta.pair}) ${tf}... `);
      const bars = await fetchDeepHistory(meta.pair, tf, pages);
      console.log(`${bars.length} candles`);
      if (bars.length < 200) continue;

      const splitIdx = Math.floor(bars.length * (1 - OOS_RATIO));
      const oosBars = bars.slice(splitIdx);

      for (const strategyId of strategies) {
        const full = simulateTrades(bars, strategyId, { costPct: meta.roundTripCostPct, cooldownBars: 1, maxHoldBars: 100 });
        if (!qualifies(full)) continue;

        const oos = simulateTrades(oosBars, strategyId, { costPct: meta.roundTripCostPct, cooldownBars: 1, maxHoldBars: 100 });
        if (!qualifiesOOS(oos)) continue;

        rules.push({
          sym,
          tf,
          strategyId,
          version: STRATEGY_META[strategyId].version,
          candlesCount: bars.length,
          total: full.total,
          winsT1: full.winsT1,
          winsT2: full.winsT2,
          losses: full.losses,
          expired: full.expired,
          pctT1: +full.pctT1.toFixed(1),
          pctT2: +full.pctT2.toFixed(1),
          oosTotal: oos.total,
          oosPctT1: +oos.pctT1.toFixed(1),
          oosPctT2: +oos.pctT2.toFixed(1),
        });
        console.log(`  PASS: ${sym} ${tf} ${strategyId} | 1:1=${full.pctT2.toFixed(1)}% (${full.winsT2}/${full.total}) | OOS 1:1=${oos.pctT2.toFixed(1)}%`);
      }
    }
  }

  rules.sort((a, b) => (b.pctT2 - a.pctT2) || (b.pctT1 - a.pctT1) || (b.total - a.total));
  const payload = {
    updatedAt: new Date().toISOString(),
    rulesCount: rules.length,
    rules,
  };
  await writeFile(RULES_OUT, JSON.stringify(payload, null, 2), 'utf8');
  console.log(`\nDone! Saved ${rules.length} qualifying rules to ${RULES_OUT}`);
}

main().catch(e => {
  console.error('Research failed:', e);
  process.exit(1);
});
