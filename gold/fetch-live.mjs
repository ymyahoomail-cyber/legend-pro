// XAUUSD Special Engine — Online Market Live Fetch + Backtest Runner (Node 22+, no npm)
import { GOLD_CONFIG, toISTString } from './config.mjs';
import { runBacktest } from './backtest.mjs';
import { GOLD_STRATEGIES } from './strategies.mjs';

const BINANCE_HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com'];
const PAIR = 'PAXGUSDT'; // Gold / XAUUSD online proxy

async function fetchKlines(interval, limit = 1000) {
  for (const host of BINANCE_HOSTS) {
    try {
      const url = `${host}/api/v3/klines?symbol=${PAIR}&interval=${interval}&limit=${limit}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) continue;
      const rows = await res.json();
      if (!Array.isArray(rows) || !rows.length) continue;
      const now = Date.now();
      return rows
        .map(r => ({
          openTs: Number(r[0]),
          o: Number(r[1]),
          h: Number(r[2]),
          l: Number(r[3]),
          c: Number(r[4]),
          v: Number(r[5]),
          closeTs: Number(r[6]),
        }))
        .filter(b => b.closeTs < now); // sirf band candle (no future leak)
    } catch { /* next host */ }
  }
  throw new Error(`Online market data unreachable for ${PAIR} ${interval}`);
}

async function main() {
  const tf = process.env.GOLD_TF || '15m';
  console.log(`=== XAUUSD Special Engine — Online Live Backtest ===`);
  console.log(`Time: ${toISTString(Date.now())}`);
  console.log(`Pair: ${PAIR} | TF: ${tf} | Spread+Slippage: $${(GOLD_CONFIG.spreadUsd + GOLD_CONFIG.slippageUsd).toFixed(2)}`);

  const [bars1m, barsTF] = await Promise.all([
    fetchKlines('1m', 1000),
    fetchKlines(tf, 1000),
  ]);

  console.log(`Fetched closed bars -> 1m: ${bars1m.length}, ${tf}: ${barsTF.length}`);
  if (barsTF.length < 150) {
    console.log('Not enough closed bars yet.');
    return;
  }

  console.log(`Range: ${toISTString(barsTF[0].openTs)} -> ${toISTString(barsTF[barsTF.length - 1].closeTs)}\n`);

  const results = [];
  for (const name of Object.keys(GOLD_STRATEGIES)) {
    const r3 = runBacktest(barsTF, bars1m, name, { ctcUsd: 3.0, targetR: 1.0 });
    const rOff = runBacktest(barsTF, bars1m, name, { ctcUsd: null, targetR: 1.0 });
    results.push({ name, ctc3: r3, ctcOff: rOff });
    console.log(
      `${name.padEnd(20)} | Trades: ${String(r3.trades).padStart(3)} | ` +
      `CTC$3 Win: ${r3.winPct}% SL: ${r3.slPct}% CTC: ${r3.ctcPct}% avgR: ${r3.avgNetR} PF: ${r3.pf} | ` +
      `OFF Win: ${rOff.winPct}% PF: ${rOff.pf}`
    );
  }

  const passed = results.filter(x => x.ctc3.trades >= 10 && x.ctc3.avgNetR > 0 && x.ctc3.pf > 1.2);
  console.log(`\nLive Online Scan Summary: ${passed.length} strategy passed quick PF>1.2 filter (0 PASS on full 2003-2026 gate until multi-year run).`);
}

main().catch(err => {
  console.error('GOLD LIVE FETCH ERROR:', err?.message || err);
  process.exit(1);
});
