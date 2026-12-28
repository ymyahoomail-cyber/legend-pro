// XAUUSD Special Engine — Config (Node 22+, no npm packages)
export const GOLD_CONFIG = {
  symbol: 'XAUUSD',
  startYear: 2003,
  startMonth: 5, // May 2003 target (actual start logged from data)
  timeframes: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'],
  entryTimeframes: ['5m', '15m', '30m', '1h'],
  htfMap: { '1m': '15m', '5m': '1h', '15m': '4h', '30m': '4h', '1h': '1d', '4h': '1w', '1d': '1M' },
  // Costs (USD per oz, configurable via env)
  spreadUsd: Number(process.env.GOLD_SPREAD_USD ?? 0.30),
  slippageUsd: Number(process.env.GOLD_SLIPPAGE_USD ?? 0.15),
  // Trade rules
  minTargetUsd: 4.0,
  ctcLevels: [3.0, 5.0, null], // $3 vs $5 vs OFF
  maxOpenTrades: 1,
  maxDailySL: 3, // per IST day
  skipWeekendsIST: true, // Sat-Sun IST off
  maxHoldMinutes: 24 * 60,
  // Strict Gate (do not loosen)
  gate: {
    ctcOff05RMin: 75.0,
    ctcOff1RMin: 60.0,
    ctcOnAvgNetRMin: 0.0,
    ctcOnPFMin: 1.2,
    minTestTrades: 100,
    split: [0.60, 0.20, 0.20], // train / val / hidden test
  },
};

const istFmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hour12: false,
});

const nyFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: '2-digit', minute: '2-digit', hour12: false,
});

const lonFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  hour: '2-digit', minute: '2-digit', hour12: false,
});

export function toISTString(tsMs) {
  return istFmt.format(new Date(tsMs)) + ' IST';
}

export function getISTDayKey(tsMs) {
  const IST_OFFSET = 330 * 60000;
  return new Date(tsMs + IST_OFFSET).toISOString().slice(0, 10);
}

export function isWeekendIST(tsMs) {
  const day = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short' }).format(new Date(tsMs));
  return day === 'Sat' || day === 'Sun';
}

// DST-aware session hours
export function getSessionHours(tsMs) {
  const d = new Date(tsMs);
  const utcH = d.getUTCHours();
  const lonH = Number(lonFmt.format(d).split(':')[0]);
  const nyH = Number(nyFmt.format(d).split(':')[0]);
  return { utcH, lonH, nyH };
}
