/** Turns one chat message into a reply (A: Local Charts/Patterns + B: Live AI Screener + C: Chat CSV Analyzer + D: Daily/Weekly Futures Target, Volume, News Risk & 7-Day Impact Calculator). */
import { Msg, Query, DatasetMeta, TF_LABEL, Timeframe } from '../types';
import { parseQuery } from '../nlp/parser';
import { shortPattern } from '../nlp/describe';
import { findSymbols } from '../data/symbols';
import { canDerive } from '../core/aggregate';

export const uid = (prefix = '') =>
  (prefix ? `${prefix}_` : '') + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export interface Reply { context: Query; message: Msg }

const HELP = /^(hi|hello|hey|namaste|help|madad|kya kar sakte ho|what can you do|नमस्ते|मदद)[\s?!.]*$/i;
const RUN = /^(haan|han|ha|yes|ok|okay|run|run scan|scan|scan karo|chalao|chalu karo|हाँ|हां)[\s!.]*$/i;
const SHOW = /\b(chart|price|bhav|quote|ohlc|ohlcv|history|data)\b|चार्ट|भाव/i;
const HAS_PATTERN_WORDS = /\b(candle|candles|red|green|lal|hari|doji|hammer|engulf\w*|pattern|scan|inside|outside|pinbar|marubozu|setup|kitni baar|kya hua)\b|कैंडल|लाल|हरी|पैटर्न/i;
const PATTERN_ATTEMPT_RE = /\b(bullish|bearish|reversal|shooting\s*star|morning\s*star|evening\s*star|gap\s*(?:up|down)|higher\s*high|lower\s*low|rule|strategy)\b/i;

const OPEN_STOCK_RE = /\b(chart|price|bhav|quote|ohlc|ohlcv|history|data|open|khol|kholo|nikal|nikalo|dikha|dikhao|dekhna|dekho|search|find|dhund|dhundo|bata|batao|bataiye|lagao|laga\s*do|naam\s+ka\s+stock|naam\s+ka\s+share|stock\s+hai|share\s+hai|ke\s+bare|ke\s+baare|about|info|detail|details)\b|चार्ट|भाव|खोलो|निकालो|दिखाओ|बताओ/i;
const SCREENER_FILTER_RE = /\b(kitne|kaun|konsa|kaunsa|top|gainers?|losers?|breakout|breakdown|screener|screen|aaj|kal|today|yesterday|prev\s+high|previous\s+high|day\s+high|near\s+high|20d|20\s*day|3m|drawdown|gir|gira|gire|fall|drop|down|badha|upar|monday|tuesday|wednesday|thursday|friday|list|compare|vs|versus|all\s+stocks|sab\s+stocks|sabhi\s+stocks|saare\s+stocks)\b|%|कितने|कौन|कौनसा|आज|कल/i;
const CHAT_QUESTION_RE = /\b(rsi|ema|sma|macd|vwap|supertrend|news|fundamental|dividend|result|earnings|bonus|split|pe\s+ratio|p\/e|market\s*cap|target|tgt|support|resistance|stop\s*loss|sl|tsl|rr|r:r|bo|bd|vol|volume|cmp|btst|eod|oi|iv|buy|sell|hold|kharid|bech|kaisa\s+hai|kyu|kyun|why|compare|versus|vs|sector\s+ke\s+stocks|profit|loss|revenue|debt|ipo|impact|weekly|daily)\b/i;
const ALL_STOCKS_RE = /\b(all|sab|sabhi|saare|list)\b/i;

const FUT_TARGET_RE = /\b(entry|entri|target|targets|tgt|ctc|avr|avg|average|perform\w*|1\s*:\s*1|1\s*:\s*1\/4|1\/4|0\.25|1\s*ratio\s*1|supertrend\s*green|st\s*green|green\s*hua|green\s*flip|kitna\s+uper|kitna\s+point|next\s+day|news|impact|7\s*days?|weekly|1w|1wk)\b/i;

const CODING_OR_GENERAL_RE = /\b(code|coding|function|script|javascript|js|typescript|ts|python|html|css|react|node|kotlin|java|sql|json|api|bug|error|fix|syntax|weather|mausam|joke|story|essay|email|translate|summarize|summary\s+likho)\b/i;

const TRADING_AI_SYSTEM = [
  'You are Legend Pro AI Assistant.',
  'Reply in clear, helpful Hindi/English hybrid (Hinglish).',
  'When the user asks for code, scripts, HTML, CSS, JavaScript, Python, TypeScript, JSON, or commands, ALWAYS put the complete copy-ready code inside proper fenced markdown code blocks (e.g. ```javascript ... ```).',
  'When sharing URLs or links, write them as full clickable https:// links.',
  'Understand trading short language automatically: SL=Stop Loss, TSL=Trailing SL, TGT=Target, CTC=Cost to Cost, BE=Break Even, R:R=Risk Reward, BO=Breakout, BD=Breakdown, ST=Supertrend, VOL=Volume, CMP=Current Market Price, H/L=High/Low, MKT=Market, ATH=All Time High, 52W=52-Week, CE/PE=Call/Put Option, OI=Open Interest, IV=Implied Volatility, EOD=End of Day, BTST=Buy Today Sell Tomorrow.',
  'ONLY when the user specifically asks about a stock or market news, include:',
  '1) News Signal Dot: 🟢 Green (positive / no negative news), 🟡 Yellow (moderate risk / mixed), or 🔴 Red (negative news / high risk).',
  '2) Kya news hai (short summary) aur Next 7 days impact.',
  '3) One crisp helpful trade line.',
  'For general, weather, or coding questions, answer directly and cleanly without forcing stock lists or trade lines.',
].join(' ');

const lastKnownSymbols = new Set<string>();
const lastScreenSymbols = new Set<string>();

const FALLBACK_CORE_SYMBOLS = [
  'RELIANCE', 'TCS', 'INFY', 'WIPRO', 'SBIN', 'HDFCBANK', 'ICICIBANK',
  'AXISBANK', 'KOTAKBANK', 'INDUSINDBK', 'PNB', 'BANKBARODA', 'YESBANK',
  'ITC', 'LT', 'BHARTIARTL', 'HINDUNILVR', 'HCLTECH', 'TECHM', 'ONGC',
  'NTPC', 'POWERGRID', 'COALINDIA', 'IRCTC', 'IRFC', 'RVNL', 'TITAN',
  'ASIANPAINT', 'SUNPHARMA', 'CIPLA', 'AFFLE', 'ETERNAL', 'ADANIGREEN',
  'ADANIENT', 'ADANIPORTS', 'TATAMOTORS', 'TATASTEEL', 'TATAPOWER',
  'BAJFINANCE', 'MARUTI', 'DMART', 'JIOFIN', 'GAIL', 'ABCAPITAL',
];

const TICKER_STOPWORDS = new Set([
  'AI', 'IT', 'NSE', 'BSE', 'ST', 'CTC', 'SL', 'TSL', 'TP', 'TGT', 'EMA', 'SMA', 'RSI',
  'ATR', 'MACD', 'VWAP', 'PE', 'PB', 'EPS', 'IPO', 'ETF', 'API', 'CSV', 'CMP', 'ATH',
  'PDF', 'URL', 'ID', 'OK', 'NO', 'YES', 'ALL', 'AND', 'OR', 'FOR', 'NOT', 'BTST', 'EOD',
  'IN', 'ON', 'AT', 'TO', 'OF', 'AS', 'IS', 'BY', 'IF', 'UP', 'DO', 'GO', 'OI', 'IV',
  'SO', 'AM', 'AN', 'BE', 'HE', 'ME', 'MY', 'US', 'WE', 'EQ', 'BO', 'BD', 'HI', 'CE',
  'LO', 'DT', 'DD', 'TF', 'OHLC', 'OHLCV', 'LTD', 'PVT', 'RED', 'TOP', 'VOL', 'RR',
  'LOW', 'BUY', 'SELL', 'HOLD', 'NEW', 'NOW', 'DAY', 'ONE', 'TWO', 'OUT', 'MKT',
  'HIGH', 'NEXT', 'OPEN', 'DATA', 'LIST', 'NOTE', 'INFO', 'DATE', 'TIME',
  'NAME', 'RATE', 'RISK', 'NEWS', 'YEAR', 'WEEK', 'BEST', 'REAL', 'LIVE',
  'FUT', 'AVR', 'AVG', 'HUA', 'LIYA', 'LIYE', 'KITNA', 'POINT', 'POINTS',
  'PRICE', 'ENTRY', 'DAILY', 'GREEN', 'RATIO', 'SHARE', 'STOCK', 'TARGET',
  'WEEKLY', 'IMPACT', 'DAYS', 'BATAO',
]);

function normalizeChartSymbol(sym: string): string {
  const clean = String(sym || '').trim().toUpperCase().replace(/^(NSE|BSE):/, '');
  if (clean === 'RELIANC') return 'RELIANCE';
  return clean || 'RELIANCE';
}

function extractMentionedStockChips(text: string): string {
  if (!text || /\[\[📈/.test(text)) return '';
  const pool = new Set<string>(FALLBACK_CORE_SYMBOLS);
  lastKnownSymbols.forEach(s => pool.add(s.toUpperCase()));
  lastScreenSymbols.forEach(s => pool.add(s.toUpperCase()));

  const re = /(?:^|[^A-Za-z0-9&-])([A-Z][A-Z0-9&-]{1,19})(?=$|[^A-Za-z0-9&-])/g;
  const found: string[] = [];
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const sym = normalizeChartSymbol(m[1]);
    if (seen.has(sym) || TICKER_STOPWORDS.has(sym) || !pool.has(sym)) continue;
    seen.add(sym);
    found.push(sym);
  }
  if (!found.length || found.length > 10) return '';
  return '\n' + found.slice(0, 8).map(sym => `[[📈 ${sym}|${sym}]]`).join(' ');
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ALIASES: [RegExp, string, string][] = [
  [/\b(zomato|blinkit|hyperpure)\b/i, 'ETERNAL', 'Zomato/Blinkit ab **ETERNAL** (Eternal Ltd) naam se listed hai.'],
];

function detectTf(t: string): Timeframe | null {
  if (/\b(monthly|1mo|month)\b|मासिक/i.test(t)) return '1M';
  if (/\b(weekly|1w|1wk|week|hafte)\b|साप्ताहिक|वीकली/i.test(t)) return '1w';
  if (/\b(daily|1d|day|roz)\b|दैनिक|डेली/i.test(t)) return '1d';
  if (/\b(4h|4\s*hour)\b/i.test(t)) return '4h';
  if (/\b(1h|60m|hourly|hour)\b/i.test(t)) return '1h';
  if (/\b(15m|15\s*min)\b/i.test(t)) return '15m';
  if (/\b(5m|5\s*min)\b/i.test(t)) return '5m';
  return null;
}

function detectYears(t: string): number | null {
  const m = /\b(?:last\s+|pichhle\s+|pichle\s+)?(\d{1,2})\s*(?:y|yr|yrs|year|years|saal|साल)\b/i.exec(t);
  if (m) return Math.max(1, Math.min(25, Number(m[1])));
  return null;
}

function onStock(q: Query, symbol: string, exchange: Query['exchange'], metas: DatasetMeta[], forceTf?: Timeframe | null): Query {
  const normalizedSymbol = normalizeChartSymbol(symbol);
  const have = metas.filter(d => d.symbol === normalizedSymbol);
  const ex = have.some(d => d.exchange === exchange) || !have.length ? exchange : have[0].exchange;
  const usable = have.filter(d => d.exchange === ex);
  const targetTf = forceTf ?? q.timeframe;
  const timeframe = usable.length && !usable.some(d => canDerive(d.base, targetTf)) ? usable[0].base : targetTf;
  return { ...q, symbol: normalizedSymbol, exchange: ex, timeframe };
}

type BtCandle = { t: string; o: number; h: number; l: number; c: number; v: number };

function isFuturesTargetCalcQuery(text: string): boolean {
  const t = text.trim();
  if (CODING_OR_GENERAL_RE.test(t)) return false;
  if (!FUT_TARGET_RE.test(t)) return false;
  const hasStock = extractCandidateTicker(t) !== null;
  const hasPrice = /\b\d+(?:\.\d+)?\b/.test(t);
  return hasStock && (hasPrice || /\b(target|tgt|ctc|avr|avg|average|perform\w*|supertrend\s*green|green\s*hua|1\s*:\s*1|1\/4|0\.25|kitna\s+uper|kitna\s+point|next\s+day|news|impact|7\s*days?|weekly|1w|1wk)\b/i.test(t));
}

function extractCandidateTicker(text: string): string | null {
  const pool = new Set<string>(FALLBACK_CORE_SYMBOLS);
  lastKnownSymbols.forEach(s => pool.add(s.toUpperCase()));
  lastScreenSymbols.forEach(s => pool.add(s.toUpperCase()));

  const upperTokens = text.toUpperCase().match(/[A-Z][A-Z0-9&-]{1,19}/g) || [];
  for (const tok of upperTokens) {
    const norm = normalizeChartSymbol(tok);
    if (TICKER_STOPWORDS.has(norm)) continue;
    if (pool.has(norm)) return norm;
  }
  const hits = findSymbols(text, [...pool]);
  if (hits.length) return normalizeChartSymbol(hits[0].symbol);
  for (const tok of upperTokens) {
    const norm = normalizeChartSymbol(tok);
    if (!TICKER_STOPWORDS.has(norm) && /^[A-Z][A-Z0-9&-]{2,14}$/.test(norm)) {
      return norm;
    }
  }
  return null;
}

function parseEntryAndSize(text: string): { entryPrice: number | null; candleSize: number | null } {
  let entryPrice: number | null = null;
  let candleSize: number | null = null;

  const entryM =
    /(?:entry|entri|buy|price|cmp|@)\s*(?:at|pe|par|=|:)?\s*₹?\s*(\d+(?:\.\d+)?)/i.exec(text) ||
    /₹?\s*(\d+(?:\.\d+)?)\s*(?:pe|par|price|entry|entri)/i.exec(text);
  if (entryM) entryPrice = Number(entryM[1]);

  const sizeM =
    /(?:candle|range|size|high\s*low)\s*(?:ki|ka|of|=|:)?\s*(\d+(?:\.\d+)?)\s*(?:pt|pts|point|points)?/i.exec(text) ||
    /(\d+(?:\.\d+)?)\s*(?:pt|pts|point|points)\s*(?:ki|ka)?\s*(?:candle|size|range)?/i.exec(text);
  if (sizeM) candleSize = Number(sizeM[1]);

  return {
    entryPrice: entryPrice && Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : null,
    candleSize: candleSize && Number.isFinite(candleSize) && candleSize > 0 ? candleSize : null,
  };
}

function calcSupertrendSMA(candles: BtCandle[], period = 6, mult = 1) {
  const n = candles.length;
  if (n < period + 5) return [];
  const tr = new Array<number>(n);
  tr[0] = candles[0].h - candles[0].l;
  for (let i = 1; i < n; i++) {
    const pc = candles[i - 1].c;
    tr[i] = Math.max(candles[i].h - candles[i].l, Math.abs(candles[i].h - pc), Math.abs(candles[i].l - pc));
  }
  const atr = new Array<number | null>(n).fill(null);
  let roll = 0;
  for (let i = 0; i < n; i++) {
    roll += tr[i];
    if (i >= period) roll -= tr[i - period];
    if (i >= period - 1) atr[i] = roll / period;
  }
  const upper = new Array<number>(n).fill(0);
  const lower = new Array<number>(n).fill(0);
  const fUpper = new Array<number>(n).fill(0);
  const fLower = new Array<number>(n).fill(0);
  const trend = new Array<number>(n).fill(1);
  for (let i = 0; i < n; i++) {
    if (atr[i] !== null) {
      const hl2 = (candles[i].h + candles[i].l) / 2;
      upper[i] = hl2 + mult * (atr[i] as number);
      lower[i] = hl2 - mult * (atr[i] as number);
      fUpper[i] = upper[i];
      fLower[i] = lower[i];
    }
  }
  for (let i = 1; i < n; i++) {
    if (atr[i] === null || atr[i - 1] === null) continue;
    fUpper[i] = upper[i] < fUpper[i - 1] || candles[i - 1].c > fUpper[i - 1] ? upper[i] : fUpper[i - 1];
    fLower[i] = lower[i] > fLower[i - 1] || candles[i - 1].c < fLower[i - 1] ? lower[i] : fLower[i - 1];
    if (trend[i - 1] === 1 && candles[i].c < fLower[i]) trend[i] = -1;
    else if (trend[i - 1] === -1 && candles[i].c > fUpper[i]) trend[i] = 1;
    else trend[i] = trend[i - 1];
  }
  return candles.map((c, i) => ({ ...c, dir: trend[i], valid: atr[i] !== null })).filter(r => r.valid);
}

async function fetchNewsSignalForStock(sym: string, tfLabel: string, baseEntry: number, estVolPts: number, signal?: AbortSignal): Promise<{
  dot: string;
  label: string;
  summary: string;
  impact7d: string;
  newsPts: number;
  newsPct: number;
}> {
  const fallback = {
    dot: '🟡',
    label: 'Yellow (Check News Link)',
    summary: `${sym} ke liye latest exchange filing/news link open karke verify karein.`,
    impact7d: `Next 7 days mein normal trend/volume ke hisaab se ±${estVolPts.toFixed(2)} pts se zyada swing possible hai.`,
    newsPts: estVolPts * 0.8,
    newsPct: baseEntry > 0 ? ((estVolPts * 0.8) / baseEntry) * 100 : 0,
  };
  try {
    const res = await fetch('/api/ai', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', 'x-legend-pro': '1' },
      body: JSON.stringify({
        system: 'Return ONLY a strict compact JSON object with keys: dot ("GREEN"|"YELLOW"|"RED"), summary (short Hindi/English sentence of latest news or risk), impact7d (short 1-line impact for next 7 days), biasMult (number between -1.5 and 1.5). No markdown, no extra text.',
        user: `Stock: ${sym} (NSE, ${tfLabel}). Estimate current news sentiment, key news summary, and next 7 days impact.`,
      }),
    });
    if (!res.ok) return fallback;
    const raw = (await res.text()).trim();
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return fallback;
    const parsed = JSON.parse(jsonMatch[0]);
    const d = String(parsed?.dot || 'YELLOW').toUpperCase();
    const dot = d === 'GREEN' ? '🟢' : d === 'RED' ? '🔴' : '🟡';
    const label = d === 'GREEN' ? 'Green (Positive / Low Risk)' : d === 'RED' ? 'Red (Negative / High Risk)' : 'Yellow (Mixed / Caution)';
    const bias = Math.max(-1.5, Math.min(1.5, Number(parsed?.biasMult) || (d === 'GREEN' ? 0.9 : d === 'RED' ? -0.9 : 0.4)));
    const newsPts = estVolPts * bias;
    const newsPct = baseEntry > 0 ? (newsPts / baseEntry) * 100 : 0;
    return {
      dot,
      label,
      summary: String(parsed?.summary || fallback.summary),
      impact7d: String(parsed?.impact7d || fallback.impact7d),
      newsPts,
      newsPct,
    };
  } catch {
    return fallback;
  }
}

async function runFuturesTargetAnalysis(rawQuery: string, signal?: AbortSignal): Promise<string | null> {
  const sym = extractCandidateTicker(rawQuery);
  if (!sym) return null;
  const { entryPrice: userEntry, candleSize: userSize } = parseEntryAndSize(rawQuery);
  const isWeekly = /\b(weekly|1w|1wk|hafte|week)\b|साप्ताहिक|वीकली/i.test(rawQuery);
  const tf = isWeekly ? '1wk' : '1d';
  const tfLabel = isWeekly ? 'WEEKLY' : 'DAILY';
  const nextLabel = isWeekly ? 'Next-Week' : 'Next-Day';

  try {
    const res = await fetch(`/api/backtest-candles?symbol=${encodeURIComponent(sym)}&tf=${tf}`, {
      signal,
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = await res.json();
    const candles: BtCandle[] = Array.isArray(data?.candles) ? data.candles : [];
    const stRows = calcSupertrendSMA(candles, 6, 1);
    if (stRows.length < 15) return null;

    const mults: number[] = [];
    const maxPtsArr: number[] = [];
    const maxPctArr: number[] = [];
    let qtrHits = 0;
    let ctcHits = 0;
    let t11Hits = 0;
    let totalValid = 0;
    let invalidCount = 0;

    let active: {
      entry: number;
      size: number;
      maxHigh: number;
      qtrTarget: number;
      ctcTarget: number;
      t11: number;
      qtrHit: boolean;
      ctcHit: boolean;
    } | null = null;
    let lastFlip: { t: string; h: number; l: number; c: number; size: number } | null = null;

    for (let i = 1; i < stRows.length; i++) {
      const prev = stRows[i - 1];
      const row = stRows[i];

      if (active) {
        if (row.h > active.maxHigh) active.maxHigh = row.h;
        if (row.h >= active.qtrTarget) active.qtrHit = true;
        if (row.h >= active.ctcTarget) active.ctcHit = true;

        const hitT11 = row.h >= active.t11;
        const hitCtcSl = active.ctcHit && row.l <= active.entry;
        const hitRed = row.dir === -1;

        if (hitT11 || hitCtcSl || hitRed) {
          const mfePts = Math.max(0, active.maxHigh - active.entry);
          const mfePct = active.entry > 0 ? (mfePts / active.entry) * 100 : 0;
          const mfeMult = active.size > 0 ? mfePts / active.size : 0;
          totalValid++;
          if (active.qtrHit) qtrHits++;
          if (active.ctcHit) ctcHits++;
          if (hitT11) t11Hits++;
          maxPtsArr.push(mfePts);
          maxPctArr.push(mfePct);
          mults.push(Math.min(mfeMult, 4));
          active = null;
        }
        continue;
      }

      if (prev.dir === -1 && row.dir === 1) {
        const size = Math.max(0, row.h - row.l);
        lastFlip = { t: row.t, h: row.h, l: row.l, c: row.c, size };
        if (i + 1 < stRows.length) {
          const c2 = stRows[i + 1];
          if (c2.h > row.h && size > 0) {
            const entry = Math.max(c2.o, row.h);
            active = {
              entry,
              size,
              maxHigh: c2.h,
              qtrTarget: entry + size * 0.25,
              ctcTarget: entry + size * 0.5,
              t11: entry + size * 1.0,
              qtrHit: c2.h >= entry + size * 0.25,
              ctcHit: c2.h >= entry + size * 0.5,
            };
            i++;
          } else {
            invalidCount++;
          }
        }
      }
    }

    if (totalValid < 2) return null;

    const avgMult = mults.reduce((a, b) => a + b, 0) / mults.length;
    const avgPtsHist = maxPtsArr.reduce((a, b) => a + b, 0) / maxPtsArr.length;
    const avgPctHist = maxPctArr.reduce((a, b) => a + b, 0) / maxPctArr.length;
    const sortedMults = [...mults].sort((a, b) => a - b);
    const medianMult = sortedMults[Math.floor(sortedMults.length / 2)];
    const safeAvgMult = Math.max(0.35, Math.min(avgMult, 1.5));

    const lastBar = stRows[stRows.length - 1];
    const baseSize = userSize ?? (lastFlip && lastFlip.size > 0 ? lastFlip.size : Math.max(0.5, lastBar.h - lastBar.l));
    const baseEntry = userEntry ?? (lastFlip ? lastFlip.h : lastBar.c);

    const qtrPts = baseSize * 0.25;
    const qtrPrice = baseEntry + qtrPts;
    const ctcPts = baseSize * 0.5;
    const ctcPrice = baseEntry + ctcPts;
    const t11Pts = baseSize * 1.0;
    const t11Price = baseEntry + t11Pts;
    const perfAvgPts = baseSize * safeAvgMult;
    const perfAvgPrice = baseEntry + perfAvgPts;
    const perfAvgPct = baseEntry > 0 ? (perfAvgPts / baseEntry) * 100 : 0;

    const qtrRate = ((qtrHits / totalValid) * 100).toFixed(1);
    const ctcRate = ((ctcHits / totalValid) * 100).toFixed(1);
    const t11Rate = ((t11Hits / totalValid) * 100).toFixed(1);

    const volSlice = stRows.slice(-21, -1);
    const avgVol20 = volSlice.length ? volSlice.reduce((a, b) => a + (b.v || 0), 0) / volSlice.length : 0;
    const lastVol = lastBar.v || 0;
    const volRatio = avgVol20 > 0 ? lastVol / avgVol20 : 1;
    const avgRange20 = volSlice.length ? volSlice.reduce((a, b) => a + Math.max(0, b.h - b.l), 0) / volSlice.length : baseSize;
    const volBoost = Math.max(0.7, Math.min(volRatio, 1.8));
    const estVolPts = avgRange20 * 0.55 * volBoost;
    const estVolPrice = baseEntry + estVolPts;
    const estVolPct = baseEntry > 0 ? (estVolPts / baseEntry) * 100 : 0;
    const volLabel = volRatio >= 1.5 ? 'High VOL Spike' : volRatio >= 1.1 ? 'Above Avg VOL' : volRatio >= 0.8 ? 'Normal VOL' : 'Low VOL';

    const news = await fetchNewsSignalForStock(sym, tfLabel, baseEntry, estVolPts, signal);
    const newsTargetPrice = baseEntry + news.newsPts;
    const newsSign = news.newsPts >= 0 ? '+' : '';

    const out = [
      `Hello, main Legend Pro assistant hoon.`,
      `${sym} (${tfLabel} · ST 6, 1) — Live Performance, Volume, News & 7-Day Impact`,
      ``,
      `Inputs used:`,
      `• Entry Price (CMP/Flip High): ₹${baseEntry.toFixed(2)}${userEntry ? ' (aapke hisab se)' : ' (latest flip high)'}`,
      `• Candle Size (H−L): ${baseSize.toFixed(2)} pts${userSize ? ' (aapke hisab se)' : ' (latest green flip candle)'}`,
      ``,
      `${sym} Historical Performance (${totalValid} valid trades, ${invalidCount} invalid flips):`,
      `• Avg Move (Entry se Max High tak): +${avgPtsHist.toFixed(2)} pts (+${avgPctHist.toFixed(2)}% | ${avgMult.toFixed(2)}x candle size)`,
      `• Median Move: ${medianMult.toFixed(2)}x candle size`,
      `• 1:1/4 (0.25x) Hit Rate: ${qtrHits}/${totalValid} (${qtrRate}%)`,
      `• CTC (0.50x) Hit Rate: ${ctcHits}/${totalValid} (${ctcRate}%)`,
      `• 1:1 (1.00x) Hit Rate: ${t11Hits}/${totalValid} (${t11Rate}%)`,
      ``,
      `Volume-Based ${nextLabel} Estimate:`,
      `• VOL Status: ${volLabel} (${volRatio.toFixed(2)}x of 20-bar avg)`,
      `• Expected ${nextLabel} Target: ₹${estVolPrice.toFixed(2)} (+${estVolPts.toFixed(2)} pts | +${estVolPct.toFixed(2)}%)`,
      ``,
      `News & 7-Day Impact:`,
      `• Signal: ${news.dot} ${news.label}`,
      `• Kya News Hai: ${news.summary}`,
      `• Next 7 Days Impact: ${news.impact7d}`,
      `• News-Based Target: ₹${newsTargetPrice.toFixed(2)} (${newsSign}${news.newsPts.toFixed(2)} pts | ${newsSign}${news.newsPct.toFixed(2)}%)`,
      ``,
      `┌────────────────────────────────────────┐`,
      `│ ${sym} (${tfLabel}) — ALL TARGETS SUMMARY BOX`,
      `├────────────────────────────────────────┤`,
      `│ 0.25x (1:1/4) : ₹${qtrPrice.toFixed(2)} (+${qtrPts.toFixed(2)} pts | +${((qtrPts / baseEntry) * 100).toFixed(2)}%)`,
      `│ CTC (0.50x)   : ₹${ctcPrice.toFixed(2)} (+${ctcPts.toFixed(2)} pts | +${((ctcPts / baseEntry) * 100).toFixed(2)}%)`,
      `│ 1:1 (1.00x)   : ₹${t11Price.toFixed(2)} (+${t11Pts.toFixed(2)} pts | +${((t11Pts / baseEntry) * 100).toFixed(2)}%)`,
      `│ Performance   : ₹${perfAvgPrice.toFixed(2)} (+${perfAvgPts.toFixed(2)} pts | +${perfAvgPct.toFixed(2)}%)`,
      `│ Volume-Based  : ₹${estVolPrice.toFixed(2)} (+${estVolPts.toFixed(2)} pts | +${estVolPct.toFixed(2)}%)`,
      `│ News-Based    : ₹${newsTargetPrice.toFixed(2)} (${newsSign}${news.newsPts.toFixed(2)} pts | ${newsSign}${news.newsPct.toFixed(2)}%) ${news.dot}`,
      `└────────────────────────────────────────┘`,
      ``,
      safeAvgMult < 0.85
        ? `Helpful Trade Line: ${sym} (${tfLabel}) aksar 1:1 se pehle ghum jata hai (avg ${safeAvgMult.toFixed(2)}x), isliye ₹${perfAvgPrice.toFixed(2)} par safe booking ya CTC (₹${ctcPrice.toFixed(2)}) par SL trail karein — capital bachana pehla target hai.`
        : `Helpful Trade Line: ${sym} (${tfLabel}) ka momentum strong hai (avg ${safeAvgMult.toFixed(2)}x) — CTC ₹${ctcPrice.toFixed(2)} ke baad TSL laga kar 1:1 TGT (₹${t11Price.toFixed(2)}) hold karna disciplined trade hai.`,
      `[[📈 ${sym} Chart|chart ${sym}]] [[${isWeekly ? '📅 Daily batao' : '📆 Weekly batao'}|${sym} ${isWeekly ? 'daily' : 'weekly'} batao]] [[📰 ${sym} News|${sym} news risk]]`,
    ];
    return out.join('\n');
  } catch {
    return null;
  }
}

type CsvColType = 'number' | 'date' | 'text';

export interface CsvColStat {
  count: number;
  sum: number;
  avg: number;
  min: number;
  max: number;
  minLabel: string;
  maxLabel: string;
}

export interface ChatCsvDataset {
  id: string;
  name: string;
  delimiter: string;
  headers: string[];
  normHeaders: string[];
  types: CsvColType[];
  rows: string[][];
  rowCount: number;
  truncated: boolean;
  symCol: number;
  dateCol: number;
  pnlPctCol: number;
  resultCol: number;
  ctcHitCol: number;
  exitReasonCol: number;
  looksLikeOhlc: boolean;
  looksLikeTrades: boolean;
  looksLikeSummary: boolean;
  uniqueSymbols: Set<string>;
  stats: Record<number, CsvColStat>;
  minDate: string;
  maxDate: string;
  uploadedAt: number;
}

interface ChatCsvBucket {
  items: ChatCsvDataset[];
  activeId: string;
  lastFiles: File[];
}

const MAX_CSV_ROWS = 250000;
const chatCsvStore = new Map<string, ChatCsvBucket>();

const CSV_SHORT_STOPWORDS = new Set([
  'AI', 'IS', 'IN', 'ON', 'AT', 'TO', 'OF', 'AS', 'OR', 'BY', 'IF', 'UP', 'DO', 'DE',
  'GO', 'SO', 'AM', 'AN', 'BE', 'HE', 'ME', 'MY', 'US', 'WE', 'NO', 'OK', 'HI', 'VS',
  'KA', 'KI', 'KE', 'SE', 'ME', 'KO', 'HO', 'HA', 'NA', 'YE', 'WO', 'YA', 'SA', 'NE',
  'PE', 'PAR', 'THE', 'AND', 'FOR', 'NOT', 'ALL', 'ANY', 'TOP', 'LOW', 'MAX', 'MIN',
  'AVG', 'SUM', 'WIN', 'YES', 'CSV', 'ROW', 'COL', 'DAY', 'NEW', 'OLD', 'END', 'RUN',
  'GET', 'HOW', 'WHO', 'WHY', 'WAS', 'ARE', 'HAS', 'HAD', 'CAN', 'OUT', 'ONE', 'TWO',
  'PER', 'PCT', 'HIT', 'PTS', 'RED', 'LST', 'NUM', 'TXT', 'HAI', 'THA', 'THE', 'KAI',
  'KYA', 'KAB', 'AUR', 'BHI', 'SAB', 'KAM', 'EK', 'DO', 'YA', 'TOH', 'NAHI', 'HUA',
  'FILE', 'DATA', 'INFO', 'LIST', 'SHOW', 'FIND', 'OPEN', 'LAST', 'BEST', 'MOST',
  'DATE', 'TIME', 'SIZE', 'HIGH', 'OPEN', 'EXIT', 'FROM', 'WITH', 'THAN', 'MORE',
  'LESS', 'OVER', 'LOSS', 'RATE', 'ROWS', 'COLS', 'NAME', 'CODE', 'TYPE', 'ONLY',
  'DOES', 'GIVE', 'TELL', 'SORT', 'DESC', 'BOTH', 'INTO', 'MUJHE', 'BATAO', 'DIKHAO',
  'KITNE', 'KITNA', 'KAUN', 'KONSA', 'DETAIL', 'DETAILS', 'SUMMARY', 'COLUMNS', 'COLUMN',
  'HEADER', 'HEADERS', 'TOTAL', 'AVERAGE', 'COUNT', 'BOTTOM', 'WORST', 'FIRST', 'LATEST',
  'RECENT', 'OLDEST', 'MISSING', 'EMPTY', 'BLANK', 'DUPLICATE', 'DUPLICATES', 'COMPARE',
  'RETURN', 'RETURNS', 'TRADE', 'TRADES', 'PROFIT', 'PRICE', 'CLOSE', 'VOLUME', 'RESULT',
  'STATUS', 'REASON', 'SYMBOL', 'STOCK', 'STOCKS', 'SHARE', 'SHARES', 'CHECK', 'FILTER',
  'EXPLAIN', 'ANALYSE', 'ANALYZE', 'INSIGHT', 'REPORT', 'ABOVE', 'BELOW', 'UNDER', 'BETWEEN',
  'ZYADA', 'JYADA', 'UPAR', 'NICHE', 'NEECHE', 'BEECH', 'CHAHIYE', 'KARO', 'KRO', 'SAARE',
  'SABHI', 'SAARI', 'SARI', 'KAISA', 'KAISI', 'KYU', 'KYUN', 'KAISE', 'CHART', 'LIVE',
  'SCREENER', 'GROUP', 'BREAKDOWN', 'UNIQUE', 'DISTINCT', 'MEAN', 'MEDIAN',
]);

const COL_SYNONYMS: { words: RegExp; prefers: RegExp[] }[] = [
  { words: /\b(compounded\s*return|return\s*%|return\s*pct|return|returns|ret\s*%|ret)\b/i, prefers: [/^compounded return pct$/, /^return pct$/, /^return$/, /^pnl pct$/, /^pnl$/] },
  { words: /\b(pnl\s*%|pnl\s*pct|pnl|profit\s*%|p&l)\b/i, prefers: [/^pnl pct$/, /^pnl$/, /^compounded return pct$/, /^return pct$/] },
  { words: /\b(win\s*rate|win\s*%|win\s*pct|accuracy)\b/i, prefers: [/^win rate pct$/, /^win rate$/, /^win pct$/, /^win$/] },
  { words: /\b(total\s*trades|trades?|trade\s*count)\b/i, prefers: [/^total trades$/, /^trades$/, /^trade count$/] },
  { words: /\b(avg\s*trade|average\s*trade|avg\s*%|avg\s*pct)\b/i, prefers: [/^avg trade pct$/, /^avg pct$/, /^avg$/] },
  { words: /\b(ctc\s*hit\s*rate|ctc\s*rate|ctc\s*%|ctc\s*pct)\b/i, prefers: [/^ctc hit rate pct$/, /^ctc hit rate$/, /^ctc rate$/] },
  { words: /\b(ctc\s*sl|sl\s*exit|sl\s*exits)\b/i, prefers: [/^ctc sl exits$/, /^ctc sl$/, /^sl exits$/] },
  { words: /\b(ctc\s*hits?)\b/i, prefers: [/^ctc hits$/, /^ctc hit$/, /^ctc hit rate pct$/] },
  { words: /\b(overall\s*max\s*high|max\s*high|high\s*made)\b/i, prefers: [/^overall max high$/, /^max high$/, /^high$/] },
  { words: /\b(max\s*points|max\s*pts)\b/i, prefers: [/^max points$/, /^points$/] },
  { words: /\b(ctc\s*multiple|max\s*multiple|multiple)\b/i, prefers: [/^max ctc multiple$/, /^ctc multiple$/, /^multiple$/] },
  { words: /\b(candle\s*size|size\s*pts|size)\b/i, prefers: [/^candle size pts$/, /^candle size$/, /^size$/] },
  { words: /\b(flip\s*low)\b/i, prefers: [/^flip low$/] },
  { words: /\b(flip\s*date|green\s*flip)\b/i, prefers: [/^flip date$/, /^green flip date$/] },
  { words: /\b(entry\s*price|entry\s*₹|buy\s*price)\b/i, prefers: [/^entry price$/] },
  { words: /\b(entry\s*date|buy\s*date)\b/i, prefers: [/^entry date$/] },
  { words: /\b(exit\s*price|sell\s*price)\b/i, prefers: [/^exit price$/] },
  { words: /\b(exit\s*date|sell\s*date)\b/i, prefers: [/^exit date$/] },
  { words: /\b(exit\s*reason|reason)\b/i, prefers: [/^exit reason$/, /^reason$/] },
  { words: /\b(ctc\s*target|target)\b/i, prefers: [/^ctc target$/, /^target$/] },
  { words: /\b(ctc\s*date)\b/i, prefers: [/^ctc date$/] },
  { words: /\b(losses|loss\s*count|haare)\b/i, prefers: [/^losses$/, /^loss$/] },
  { words: /\b(wins|win\s*count|jeete)\b/i, prefers: [/^wins$/, /^win$/] },
  { words: /\b(result|outcome)\b/i, prefers: [/^result$/, /^status$/] },
  { words: /\b(status)\b/i, prefers: [/^status$/, /^result$/] },
  { words: /\b(symbol|ticker|stock\s*name|scrip)\b/i, prefers: [/^symbol$/, /^ticker$/, /^tradingsymbol$/, /^scrip$/, /^stock$/] },
  { words: /\b(volume|vol)\b/i, prefers: [/^volume$/, /^vol$/] },
  { words: /\b(close|closing|ltp)\b/i, prefers: [/^close$/, /^ltp$/, /^price$/] },
  { words: /\b(open|opening)\b/i, prefers: [/^open$/] },
  { words: /\b(high)\b/i, prefers: [/^high$/, /^overall max high$/, /^max high$/] },
  { words: /\b(low)\b/i, prefers: [/^low$/, /^flip low$/] },
  { words: /\b(date|datetime|time)\b/i, prefers: [/^date$/, /^datetime$/, /^flip date$/, /^entry date$/, /^exit date$/, /^timestamp$/] },
  { words: /\b(price|amount|cost|value|total|qty|quantity|score)\b/i, prefers: [/^price$/, /^amount$/, /^cost$/, /^value$/, /^total$/, /^qty$/, /^quantity$/, /^score$/] },
];

function normColName(s: string): string {
  return String(s || '').replace(/^\uFEFF/, '').toLowerCase().replace(/[_/\-]+/g, ' ').replace(/[^a-z0-9%\s]/g, '').replace(/\s+/g, ' ').trim();
}
function cleanCsvSym(s: string): string {
  return normalizeChartSymbol(String(s || '').replace(/^\uFEFF/, '').trim().replace(/\.(NS|BO)$/i, '').replace(/-(EQ|BE)$/i, ''));
}
function toCsvNum(raw: string): number {
  const s = String(raw || '').trim().replace(/[₹$,%\s]/g, '').replace(/^\+/, '').replace(/^\u2212/, '-');
  if (!s || s === '-' || s === '.' || s === '—' || /^(na|n\/a|null|none|nan|inf|-inf)$/i.test(s)) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}
function fmtCsvNum(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1e7) return n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(2);
}
function csvMedian(nums: number[]): number {
  if (!nums.length) return NaN;
  const sorted = nums.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function detectDelimiter(headerLine: string): string {
  const candidates = [',', '\t', ';'];
  let best = ',', bestScore = -1;
  for (const d of candidates) {
    let inQ = false, count = 0;
    for (let i = 0; i < headerLine.length; i++) {
      const ch = headerLine[i];
      if (ch === '"') inQ = !inQ;
      else if (ch === d && !inQ) count++;
    }
    if (count > bestScore) { bestScore = count; best = d; }
  }
  return best;
}
function splitCsvLine(line: string, delim: string): string[] {
  if (!line.includes('"')) return line.split(delim);
  const out: string[] = [];
  let cur = '', inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
      else inQ = !inQ;
    } else if (ch === delim && !inQ) {
      out.push(cur); cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}
function isDateLikeStr(v: string): boolean {
  return /^\d{4}[-/]\d{2}[-/]\d{2}/.test(v) || /^\d{2}[-/]\d{2}[-/]\d{4}/.test(v);
}
function isIndexLikeCol(normName: string): boolean {
  return /^(#|id|idx|index|sr|sr no|sno|s no|sl no)$/.test(normName);
}

function parseCsvDataset(name: string, text: string): ChatCsvDataset | null {
  const cleanText = text.replace(/^\uFEFF/, '');
  const len = cleanText.length;
  let pos = 0;
  const nextLine = (): string | null => {
    if (pos >= len) return null;
    const nl = cleanText.indexOf('\n', pos);
    const end = nl === -1 ? len : nl;
    let line = cleanText.slice(pos, end);
    pos = nl === -1 ? len : nl + 1;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    return line;
  };
  let headerLine: string | null = null;
  while ((headerLine = nextLine()) !== null) { if (headerLine.trim()) break; }
  if (!headerLine) return null;

  const delimiter = detectDelimiter(headerLine);
  const headers = splitCsvLine(headerLine, delimiter).map(h => h.replace(/^\uFEFF/, '').trim() || 'Col');
  if (headers.length < 2) return null;
  const normHeaders = headers.map(normColName);

  const rows: string[][] = [];
  let truncated = false;
  let line: string | null;
  while ((line = nextLine()) !== null) {
    if (!line.trim()) continue;
    if (rows.length >= MAX_CSV_ROWS) { truncated = true; break; }
    const vals = splitCsvLine(line, delimiter);
    const row = new Array<string>(headers.length);
    for (let i = 0; i < headers.length; i++) row[i] = i < vals.length ? vals[i].trim() : '';
    rows.push(row);
  }
  if (!rows.length) return null;

  const findExact = (re: RegExp) => normHeaders.findIndex(h => re.test(h));
  let symCol = findExact(/^(symbol|ticker|tradingsymbol|scrip|stock symbol|nse symbol|stock)$/);
  if (symCol === -1) symCol = findExact(/^(company|name)$/);
  const dateCol = findExact(/^(date|datetime|timestamp|flip date|green flip date|entry date|exit date|time)$/);
  const pnlPctCol = findExact(/^(pnl pct|pnl%|pnl)$/);
  const resultCol = findExact(/^(result|status)$/);
  const ctcHitCol = findExact(/^(ctc hit)$/);
  const exitReasonCol = findExact(/^(exit reason)$/);

  const looksLikeOhlc = findExact(/^open$/) !== -1 && findExact(/^high$/) !== -1 && findExact(/^low$/) !== -1 && findExact(/^close$/) !== -1 && dateCol !== -1;
  const looksLikeTrades = (findExact(/^entry date$/) !== -1 || findExact(/^flip date$/) !== -1 || findExact(/^green flip date$/) !== -1) && findExact(/^exit date$/) !== -1;
  const looksLikeSummary = symCol !== -1 && (findExact(/^total trades$/) !== -1 || findExact(/^compounded return pct$/) !== -1 || findExact(/^win rate pct$/) !== -1);

  const sampleCount = Math.min(rows.length, 500);
  const types: CsvColType[] = headers.map((_, ci) => {
    let nonEmpty = 0, numOk = 0, dateOk = 0;
    for (let ri = 0; ri < sampleCount; ri++) {
      const v = rows[ri][ci];
      if (!v) continue;
      nonEmpty++;
      if (!Number.isNaN(toCsvNum(v))) numOk++;
      if (isDateLikeStr(v)) dateOk++;
    }
    if (!nonEmpty) return 'text';
    if (dateOk / nonEmpty >= 0.7) return 'date';
    if (numOk / nonEmpty >= 0.75) return 'number';
    return 'text';
  });

  const stats: Record<number, CsvColStat> = {};
  for (let ci = 0; ci < headers.length; ci++) {
    if (types[ci] !== 'number') continue;
    let count = 0, sum = 0, min = Infinity, max = -Infinity, minLabel = '', maxLabel = '';
    for (let ri = 0; ri < rows.length; ri++) {
      const v = toCsvNum(rows[ri][ci]);
      if (Number.isNaN(v)) continue;
      const lbl = symCol !== -1 && rows[ri][symCol] ? cleanCsvSym(rows[ri][symCol]) : (dateCol !== -1 ? rows[ri][dateCol] : `Row ${ri + 1}`);
      count++; sum += v;
      if (v < min) { min = v; minLabel = lbl; }
      if (v > max) { max = v; maxLabel = lbl; }
    }
    if (count > 0) stats[ci] = { count, sum, avg: sum / count, min, max, minLabel, maxLabel };
  }

  const uniqueSymbols = new Set<string>();
  if (symCol !== -1) {
    for (let ri = 0; ri < rows.length; ri++) {
      const s = cleanCsvSym(rows[ri][symCol]);
      if (s) { uniqueSymbols.add(s); lastKnownSymbols.add(s); }
    }
  }
  let minDate = '', maxDate = '';
  if (dateCol !== -1) {
    for (let ri = 0; ri < rows.length; ri++) {
      const d = rows[ri][dateCol];
      if (!d) continue;
      if (!minDate || d < minDate) minDate = d;
      if (!maxDate || d > maxDate) maxDate = d;
    }
  }
  return {
    id: uid('csv'), name, delimiter, headers, normHeaders, types, rows, rowCount: rows.length, truncated,
    symCol, dateCol, pnlPctCol, resultCol, ctcHitCol, exitReasonCol,
    looksLikeOhlc, looksLikeTrades, looksLikeSummary, uniqueSymbols, stats, minDate, maxDate, uploadedAt: Date.now(),
  };
}

function getBucket(chatId: string): ChatCsvBucket | undefined { return chatCsvStore.get(chatId); }
export function getChatCsvList(chatId: string): ChatCsvDataset[] { return getBucket(chatId)?.items ?? []; }
export function getActiveChatCsv(chatId?: string): ChatCsvDataset | null {
  if (!chatId) return null;
  const b = getBucket(chatId);
  if (!b || !b.items.length) return null;
  return b.items.find(x => x.id === b.activeId) ?? b.items[b.items.length - 1];
}
export function hasChatCsv(chatId?: string): boolean { return !!getActiveChatCsv(chatId); }
export function setActiveChatCsvId(chatId: string, csvId: string): void {
  const b = getBucket(chatId);
  if (b && b.items.some(x => x.id === csvId)) b.activeId = csvId;
}
export function removeChatCsv(chatId: string, csvId: string): void {
  const b = getBucket(chatId);
  if (!b) return;
  b.items = b.items.filter(x => x.id !== csvId);
  b.lastFiles = b.lastFiles.filter(f => !b.items.every(x => x.name !== f.name) || b.items.length > 0);
  if (!b.items.length) chatCsvStore.delete(chatId);
  else if (b.activeId === csvId) b.activeId = b.items[b.items.length - 1].id;
}
export function clearChatCsvs(chatId: string): void { chatCsvStore.delete(chatId); }
export function getLastUploadedCsvFiles(chatId: string): File[] { return getBucket(chatId)?.lastFiles ?? []; }

export async function attachChatCsvFiles(chatId: string, files: File[]): Promise<{ added: ChatCsvDataset[]; failed: string[] }> {
  const added: ChatCsvDataset[] = [], failed: string[] = [];
  let bucket = chatCsvStore.get(chatId);
  if (!bucket) { bucket = { items: [], activeId: '', lastFiles: [] }; chatCsvStore.set(chatId, bucket); }
  for (const f of files) {
    try {
      const ds = parseCsvDataset(f.name, await f.text());
      if (!ds) { failed.push(`${f.name} (valid CSV header + rows nahi mile)`); continue; }
      const existingIdx = bucket.items.findIndex(x => x.name === ds.name);
      if (existingIdx >= 0) bucket.items[existingIdx] = ds; else bucket.items.push(ds);
      bucket.activeId = ds.id;
      bucket.lastFiles = [...bucket.lastFiles.filter(prev => prev.name !== f.name), f];
      added.push(ds);
    } catch (e) { failed.push(`${f.name} (${e instanceof Error ? e.message : 'read error'})`); }
  }
  if (!bucket.items.length) chatCsvStore.delete(chatId);
  return { added, failed };
}

function defaultMetricCol(ds: ChatCsvDataset): number {
  const prefs = [/^compounded return pct$/, /^return pct$/, /^pnl pct$/, /^win rate pct$/, /^overall max high$/, /^max high$/, /^ctc hit rate pct$/, /^avg trade pct$/, /^close$/, /^total trades$/, /^amount$/, /^price$/, /^value$/];
  for (const re of prefs) {
    const idx = ds.normHeaders.findIndex((h, i) => ds.types[i] === 'number' && re.test(h));
    if (idx !== -1) return idx;
  }
  const fallback = ds.headers.findIndex((_, i) => ds.types[i] === 'number' && !isIndexLikeCol(ds.normHeaders[i]));
  return fallback !== -1 ? fallback : ds.headers.findIndex((_, i) => ds.types[i] === 'number');
}

function resolveCol(ds: ChatCsvDataset, q: string, preferNumeric = false): number {
  const nq = normColName(q);
  const order = ds.normHeaders.map((h, i) => ({ h, i })).filter(x => x.h.length >= 2).sort((a, b) => b.h.length - a.h.length);
  for (const { h, i } of order) {
    if (preferNumeric && ds.types[i] !== 'number') continue;
    if (new RegExp(`(?:^|\\s)${escapeRe(h)}(?:$|\\s)`).test(nq)) return i;
  }
  for (const syn of COL_SYNONYMS) {
    if (!syn.words.test(q)) continue;
    for (const p of syn.prefers) {
      const idx = ds.normHeaders.findIndex((h, i) => p.test(h) && (!preferNumeric || ds.types[i] === 'number'));
      if (idx !== -1) return idx;
    }
  }
  const qTokens = new Set(nq.split(' ').filter(t => t.length >= 3));
  let bestIdx = -1, bestScore = 0;
  for (let i = 0; i < ds.normHeaders.length; i++) {
    if (preferNumeric && ds.types[i] !== 'number') continue;
    const hTokens = ds.normHeaders[i].split(' ').filter(t => t.length >= 2);
    let score = 0;
    for (const ht of hTokens) if (qTokens.has(ht)) score += ht.length;
    if (score > bestScore) { bestScore = score; bestIdx = i; }
  }
  if (bestIdx !== -1 && bestScore >= 3) return bestIdx;
  return preferNumeric ? defaultMetricCol(ds) : -1;
}

export function formatCsvWelcome(added: ChatCsvDataset[], failed: string[]): string {
  const parts: string[] = [];
  for (const ds of added) {
    const kind = ds.looksLikeSummary ? 'Backtest Summary' : ds.looksLikeTrades ? 'Backtest Trades' : ds.looksLikeOhlc ? 'OHLC Candles' : 'Custom CSV';
    const metaBits = [
      `${ds.rowCount.toLocaleString('en-IN')} rows`, `${ds.headers.length} columns`,
      ...(ds.symCol !== -1 ? [`${ds.uniqueSymbols.size} unique symbols`] : []),
      ...(ds.minDate && ds.maxDate ? [`${ds.minDate} → ${ds.maxDate}`] : []),
      ...(ds.truncated ? ['first 2,50,000 rows loaded'] : []),
    ];
    const metricIdx = defaultMetricCol(ds);
    const metricLine = metricIdx !== -1 && ds.stats[metricIdx]
      ? `\nKey (${ds.headers[metricIdx]}): min ${fmtCsvNum(ds.stats[metricIdx].min)} · avg ${fmtCsvNum(ds.stats[metricIdx].avg)} · max ${fmtCsvNum(ds.stats[metricIdx].max)} (${ds.stats[metricIdx].maxLabel})`
      : '';
    parts.push(`📄 ${ds.name} load ho gayi (${kind})\n${metaBits.join(' · ')}\nColumns: ${ds.headers.join(', ')}${metricLine}\n\nAb seedha kuch bhi poochho — e.g. kisi stock ka naam, "top 10 return", "win rate > 50", "total trades", "CTC hit YES", ya comparison ("A vs B").`);
  }
  if (failed.length) parts.push(`⚠ Load nahi hui: ${failed.join(' | ')}`);
  let chips = '';
  const latest = added[added.length - 1];
  if (latest) {
    const chipList: string[] = ['[[📋 Summary|csv summary]]', '[[🗂 Columns|csv columns]]', '[[🏆 Top 10|top 10]]', '[[📉 Bottom 10|bottom 10]]'];
    const sampleSym = latest.uniqueSymbols.values().next().value;
    if (sampleSym) chipList.push(`[[🔎 ${sampleSym}|${sampleSym} ki detail]]`);
    if (latest.looksLikeOhlc) chipList.push('[[📥 Save to Charts|import csv to charts]]');
    chips = '\n' + chipList.join(' ');
  }
  return parts.join('\n\n') + chips;
}

interface CsvFilter { desc: string; test: (row: string[]) => boolean; }
function makeCmpTest(col: number, op: string, target: number): (row: string[]) => boolean {
  return (row: string[]) => {
    const v = toCsvNum(row[col]);
    if (Number.isNaN(v)) return false;
    if (op === '>') return v > target; if (op === '>=') return v >= target;
    if (op === '<') return v < target; if (op === '<=') return v <= target;
    if (op === '!=') return v !== target; return v === target;
  };
}
function extractCsvSymbols(ds: ChatCsvDataset, rawQuery: string): string[] {
  if (ds.symCol === -1 || !ds.uniqueSymbols.size) return [];
  const found: string[] = [], seen = new Set<string>();
  const re = /(?:^|[^A-Za-z0-9&._-])([A-Za-z0-9][A-Za-z0-9&._-]{1,22})(?=$|[^A-Za-z0-9&._-])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rawQuery)) !== null) {
    const cand = cleanCsvSym(m[1]);
    if (!cand || seen.has(cand) || CSV_SHORT_STOPWORDS.has(cand)) continue;
    if (ds.uniqueSymbols.has(cand)) { seen.add(cand); found.push(cand); }
  }
  return found;
}
function extractCsvFilters(ds: ChatCsvDataset, rawQuery: string): { filters: CsvFilter[]; usedCols: Set<number> } {
  const filters: CsvFilter[] = [], usedCols = new Set<number>(), q = rawQuery.trim(), seenKey = new Set<string>();
  const addFilter = (key: string, desc: string, col: number, test: (row: string[]) => boolean) => {
    if (seenKey.has(key)) return; seenKey.add(key); if (col >= 0) usedCols.add(col); filters.push({ desc, test });
  };
  const bm = /(?:([a-zA-Z_% ]{2,28})\s+)?(?:between|from)\s+(-?\d+(?:\.\d+)?)\s*%?\s*(?:and|to|aur|-)\s*(-?\d+(?:\.\d+)?)\s*%?/i.exec(q);
  if (bm) {
    const lo = Math.min(Number(bm[2]), Number(bm[3])), hi = Math.max(Number(bm[2]), Number(bm[3]));
    const col = resolveCol(ds, bm[1] || q, true);
    if (col !== -1) addFilter(`btw_${col}_${lo}_${hi}`, `${ds.headers[col]} ${lo}..${hi}`, col, row => { const v = toCsvNum(row[col]); return !Number.isNaN(v) && v >= lo && v <= hi; });
  }
  const hbm = /([a-zA-Z_% ]{2,28}?)?\s*(-?\d+(?:\.\d+)?)\s*%?\s*se\s+(-?\d+(?:\.\d+)?)\s*%?\s*(?:ke\s*beech|tak)/i.exec(q);
  if (hbm) {
    const lo = Math.min(Number(hbm[2]), Number(hbm[3])), hi = Math.max(Number(hbm[2]), Number(hbm[3]));
    const col = resolveCol(ds, hbm[1] || q, true);
    if (col !== -1) addFilter(`btw_${col}_${lo}_${hi}`, `${ds.headers[col]} ${lo}..${hi}`, col, row => { const v = toCsvNum(row[col]); return !Number.isNaN(v) && v >= lo && v <= hi; });
  }
  const opRe = /([A-Za-z][A-Za-z0-9_% ]{1,26}?)\s*(>=|<=|!=|==|>|<|=)\s*(-?\d+(?:\.\d+)?)\s*%?/g;
  let om: RegExpExecArray | null;
  while ((om = opRe.exec(q)) !== null) {
    const col = resolveCol(ds, om[1], true), op = om[2] === '==' ? '=' : om[2], num = Number(om[3]);
    if (col !== -1 && Number.isFinite(num)) addFilter(`op_${col}_${op}_${num}`, `${ds.headers[col]} ${op} ${num}`, col, makeCmpTest(col, op, num));
  }
  const hiOpRe = /([A-Za-z][A-Za-z0-9_% ]{1,26}?)\s+(-?\d+(?:\.\d+)?)\s*%?\s+se\s+(zyada|jyada|bada|upar|adhik|kam|chota|chhota|niche|neeche)/gi;
  let hm: RegExpExecArray | null;
  while ((hm = hiOpRe.exec(q)) !== null) {
    const col = resolveCol(ds, hm[1], true), num = Number(hm[2]), op = /^(zyada|jyada|bada|upar|adhik)$/i.test(hm[3]) ? '>' : '<';
    if (col !== -1 && Number.isFinite(num)) addFilter(`op_${col}_${op}_${num}`, `${ds.headers[col]} ${op} ${num}`, col, makeCmpTest(col, op, num));
  }
  if (!filters.length) {
    const em = /\b(above|over|more\s+than|greater\s+than|at\s+least|below|under|less\s+than|at\s+most)\s+(-?\d+(?:\.\d+)?)\s*%?/i.exec(q);
    if (em) {
      const col = resolveCol(ds, q.slice(0, em.index) + ' ' + q.slice(em.index + em[0].length), true);
      const phrase = em[1].toLowerCase().replace(/\s+/g, ' ');
      const op = phrase === 'at least' ? '>=' : phrase === 'at most' ? '<=' : /^(above|over|more than|greater than)$/.test(phrase) ? '>' : '<';
      const num = Number(em[2]);
      if (col !== -1 && Number.isFinite(num)) addFilter(`op_${col}_${op}_${num}`, `${ds.headers[col]} ${op} ${num}`, col, makeCmpTest(col, op, num));
    }
    const pm = /(-?\d+(?:\.\d+)?)\s*%?\s*\+/.exec(q);
    if (pm && !filters.length) {
      const col = resolveCol(ds, q, true), num = Number(pm[1]);
      if (col !== -1 && Number.isFinite(num)) addFilter(`op_${col}_>=_${num}`, `${ds.headers[col]} >= ${num}`, col, makeCmpTest(col, '>=', num));
    }
  }
  if (ds.resultCol !== -1) {
    const rc = ds.resultCol;
    const askingWinMetric = /\bwin\s*(?:rate|%|pct|count)\b/i.test(q), askingLossMetric = /\bloss\s*(?:rate|%|pct|count)\b/i.test(q);
    if (/\b(?:result\s*=?\s*win|winning\s+trades?|win\s+trades?|sirf\s+win)\b/i.test(q) || (!askingWinMetric && /\bwin\b/i.test(q) && /\b(trades?|rows?|sirf|only|show|list|dikhao|kitne)\b/i.test(q))) addFilter('res_WIN', `${ds.headers[rc]} = WIN`, rc, r => r[rc].toUpperCase() === 'WIN');
    else if (/\b(?:result\s*=?\s*loss|losing\s+trades?|loss\s+trades?|sirf\s+loss)\b/i.test(q) || (!askingLossMetric && /\bloss(?:es)?\b/i.test(q) && /\b(trades?|rows?|sirf|only|show|list|dikhao|kitne)\b/i.test(q))) addFilter('res_LOSS', `${ds.headers[rc]} = LOSS`, rc, r => r[rc].toUpperCase() === 'LOSS');
    else if (/\b(?:result\s*=?\s*ctc|ctc\s+result)\b/i.test(q)) addFilter('res_CTC', `${ds.headers[rc]} = CTC`, rc, r => r[rc].toUpperCase() === 'CTC');
  }
  if (ds.ctcHitCol !== -1) {
    const cc = ds.ctcHitCol;
    if (/\bctc[\s_-]*hit\b.*\b(no|nahi|not|miss|fail)\b|\b(no|nahi)\b.*\bctc[\s_-]*hit\b|\bctc\s+nahi\b/i.test(q)) addFilter('ctc_NO', `${ds.headers[cc]} = NO`, cc, r => r[cc].toUpperCase() === 'NO');
    else if (/\bctc[\s_-]*hit\b.*\b(yes|hua|true|hit)\b|\bctc\s*yes\b/i.test(q)) addFilter('ctc_YES', `${ds.headers[cc]} = YES`, cc, r => r[cc].toUpperCase() === 'YES');
  }
  if (ds.exitReasonCol !== -1) {
    const ec = ds.exitReasonCol;
    if (/\bctc[\s_-]*sl\b/i.test(q) && !/\b(exits?|count|kitne)\b/i.test(q.replace(/ctc[\s_-]*sl/i, '')) || /\bctc[\s_-]*sl\b.*\b(rows?|trades?|sirf|only|list|dikhao|kitne)\b/i.test(q)) {
      if (ds.normHeaders[ec] === 'exit reason') addFilter('ex_CTCSL', `${ds.headers[ec]} = CTC_SL`, ec, r => r[ec].toUpperCase() === 'CTC_SL');
    } else if (/\bst[\s_-]*red\b/i.test(q)) addFilter('ex_STRED', `${ds.headers[ec]} = ST_RED`, ec, r => r[ec].toUpperCase() === 'ST_RED');
  }
  const txtEqRe = /([A-Za-z][A-Za-z0-9_ ]{1,24}?)\s*=\s*([A-Za-z][A-Za-z0-9_-]{1,24})/g;
  let tm: RegExpExecArray | null;
  while ((tm = txtEqRe.exec(q)) !== null) {
    const col = resolveCol(ds, tm[1], false);
    if (col !== -1 && ds.types[col] !== 'number') {
      const target = tm[2].toUpperCase();
      addFilter(`eq_${col}_${target}`, `${ds.headers[col]} = ${tm[2]}`, col, r => r[col].toUpperCase().includes(target));
    }
  }
  if (ds.dateCol !== -1) {
    const dc = ds.dateCol, dm = /\b(\d{4}-\d{2}-\d{2})\b/.exec(q);
    if (dm) addFilter(`dt_${dm[1]}`, `${ds.headers[dc]} starts ${dm[1]}`, dc, r => r[dc].startsWith(dm[1]));
    else {
      const mm = /\b(\d{4}-\d{2})\b/.exec(q);
      if (mm) addFilter(`dt_${mm[1]}`, `${ds.headers[dc]} in ${mm[1]}`, dc, r => r[dc].startsWith(mm[1]));
      else if (/\b(latest\s+date|aaj|last\s+day|pichli\s+date)\b/i.test(q) && ds.maxDate) {
        const day = ds.maxDate.slice(0, 10);
        addFilter(`dt_${day}`, `${ds.headers[dc]} = ${day}`, dc, r => r[dc].startsWith(day));
      }
    }
  }
  return { filters, usedCols };
}

function summarizeTradeSubset(ds: ChatCsvDataset, indices: number[]): string[] {
  const lines: string[] = [];
  if (ds.resultCol !== -1) {
    const counts = new Map<string, number>();
    for (const ri of indices) { const v = (ds.rows[ri][ds.resultCol] || 'BLANK').toUpperCase(); counts.set(v, (counts.get(v) || 0) + 1); }
    const parts = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}: ${v}`);
    if (parts.length) lines.push(`Breakdown (${ds.headers[ds.resultCol]}): ${parts.join(' | ')}`);
  }
  if (ds.ctcHitCol !== -1) {
    let yes = 0, no = 0;
    for (const ri of indices) { const v = ds.rows[ri][ds.ctcHitCol].toUpperCase(); if (v === 'YES') yes++; else if (v === 'NO') no++; }
    if (yes + no > 0) lines.push(`CTC Hits: ${yes} / ${yes + no} (${((yes / (yes + no)) * 100).toFixed(2)}%)`);
  }
  if (ds.exitReasonCol !== -1) {
    let ctcSl = 0, stRed = 0;
    for (const ri of indices) { const v = ds.rows[ri][ds.exitReasonCol].toUpperCase(); if (v === 'CTC_SL') ctcSl++; else if (v === 'ST_RED') stRed++; }
    if (ctcSl + stRed > 0) lines.push(`Exits: CTC_SL ${ctcSl} | ST_RED ${stRed}`);
  }
  if (ds.pnlPctCol !== -1) {
    let comp = 1, n = 0, sum = 0;
    for (const ri of indices) { const v = toCsvNum(ds.rows[ri][ds.pnlPctCol]); if (!Number.isNaN(v)) { comp *= (1 + v / 100); sum += v; n++; } }
    if (n > 0) { const compPct = (comp - 1) * 100; lines.push(`Compounded (${ds.headers[ds.pnlPctCol]}): ${compPct >= 0 ? '+' : ''}${compPct.toFixed(2)}% | Avg: ${(sum / n).toFixed(2)}%`); }
  }
  return lines;
}

function formatCompactRow(ds: ChatCsvDataset, rowIdx: number, maxCols = 8): string {
  const row = ds.rows[rowIdx], pick: number[] = [];
  const push = (i: number) => { if (i >= 0 && i < ds.headers.length && !pick.includes(i)) pick.push(i); };
  push(ds.symCol); push(ds.dateCol); push(defaultMetricCol(ds));
  for (let i = 0; i < ds.headers.length && pick.length < maxCols; i++) if (!isIndexLikeCol(ds.normHeaders[i])) push(i);
  return pick.map(i => `${ds.headers[i]}: ${row[i] || '—'}`).join(' | ');
}
function formatFullRowCard(ds: ChatCsvDataset, rowIdx: number): string {
  const row = ds.rows[rowIdx];
  return ds.headers.map((h, i) => `• ${h}: ${row[i] || '—'}`).join('\n');
}
function isExplicitLiveQuery(text: string): boolean {
  return /^live\s+/i.test(text.trim()) || /\b(live\s+screener|live\s+market|live\s+scan)\b/i.test(text);
}

export interface CsvQueryResult { localText: string; aiPrompt: string; needsAI: boolean; chips: string; matchedSymbols: string[]; }

export function runCsvQuery(ds: ChatCsvDataset, rawQuery: string): CsvQueryResult {
  const q = rawQuery.trim();
  const wantsColumns = /\b(columns?|headers?|fields?|schema|kaun\s*se\s+column)\b/i.test(q);
  const wantsMissing = /\b(missing|empty|blank|khali|null)\b/i.test(q);
  const wantsDupes = /\b(duplicates?|double\s+entries|repeated)\b/i.test(q);
  const wantsOverview = /\b(csv\s+summary|overview|file\s+info|file\s+detail|is\s+file\s+me)\b/i.test(q) || /^summary$/i.test(q);
  const wantsGroup = /\b(group\s*by|breakdown|distribution|value\s*counts?|kitne\s+win|kitne\s+loss)\b/i.test(q);
  const wantsCompare = /\b(compare|vs|versus)\b/i.test(q);
  const wantsAIReason = /\b(explain|samjhao|insight|suggest|recommend|strategy|analyse|analyze|best\s+stock|consistent|risk|kyu|kyun|why|kaise|kaisa|kaisi|advice|review|plan)\b/i.test(q);
  const matchedSyms = extractCsvSymbols(ds, q);
  const { filters } = extractCsvFilters(ds, q);
  const limMatch = /\b(?:top|bottom|best|worst|highest|lowest|first|last|latest|oldest|show|list)\s+(\d{1,2})\b/i.exec(q) || /\b(\d{1,2})\s+(?:stocks?|rows?|trades?|results?)\b/i.exec(q);
  const limit = Math.max(1, Math.min(50, limMatch ? Number(limMatch[1]) : 10));

  const makeChartChips = (syms: string[], includeSummary = false): string => {
    const out: string[] = [], seen = new Set<string>();
    for (const s of syms.slice(0, 6)) {
      const clean = cleanCsvSym(s);
      if (!clean || seen.has(clean)) continue;
      seen.add(clean); out.push(`[[📈 ${clean} Chart|chart ${clean}]]`);
    }
    if (includeSummary && !seen.has('CSV_SUM')) out.push('[[📋 Summary|csv summary]]');
    return out.length ? '\n' + out.join(' ') : '';
  };

  if (wantsColumns) {
    const colLines = ds.headers.map((h, i) => {
      const st = ds.stats[i];
      const extra = st ? ` | min ${fmtCsvNum(st.min)}, avg ${fmtCsvNum(st.avg)}, max ${fmtCsvNum(st.max)}` : (ds.types[i] === 'date' && i === ds.dateCol && ds.minDate ? ` | ${ds.minDate} → ${ds.maxDate}` : '');
      return `• ${h} (${ds.types[i]})${extra}`;
    });
    return { localText: `🗂 ${ds.name} — ${ds.headers.length} columns (${ds.rowCount.toLocaleString('en-IN')} rows):\n${colLines.join('\n')}`, aiPrompt: '', needsAI: false, chips: '', matchedSymbols: [] };
  }
  if (wantsMissing) {
    const lines: string[] = [];
    for (let ci = 0; ci < ds.headers.length; ci++) {
      let blanks = 0;
      for (let ri = 0; ri < ds.rows.length; ri++) if (!ds.rows[ri][ci]) blanks++;
      if (blanks > 0) lines.push(`• ${ds.headers[ci]}: ${blanks.toLocaleString('en-IN')} blank (${((blanks / ds.rowCount) * 100).toFixed(1)}%)`);
    }
    return { localText: lines.length ? `🔍 ${ds.name} — Blank/Missing cells:\n${lines.join('\n')}` : `✅ ${ds.name} mein kisi bhi column mein blank/missing value nahi mili (${ds.rowCount.toLocaleString('en-IN')} rows).`, aiPrompt: '', needsAI: false, chips: '', matchedSymbols: [] };
  }
  if (wantsDupes) {
    const seenRows = new Set<string>(); let dupRows = 0;
    for (const r of ds.rows) { const k = r.join('\x01'); if (seenRows.has(k)) dupRows++; else seenRows.add(k); }
    const lines = [`Exact duplicate rows: ${dupRows.toLocaleString('en-IN')} / ${ds.rowCount.toLocaleString('en-IN')}`];
    if (ds.symCol !== -1) {
      const symCounts = new Map<string, number>();
      for (const r of ds.rows) { const s = cleanCsvSym(r[ds.symCol]); if (s) symCounts.set(s, (symCounts.get(s) || 0) + 1); }
      const multi = [...symCounts.entries()].filter(([, c]) => c > 1).sort((a, b) => b[1] - a[1]);
      lines.push(`Unique symbols: ${symCounts.size} | Repeated symbols: ${multi.length}`);
      if (multi.length) lines.push('Top repeated: ' + multi.slice(0, 10).map(([s, c]) => `${s} (${c})`).join(', '));
    }
    return { localText: `🔎 ${ds.name} — Duplicate Check:\n${lines.join('\n')}`, aiPrompt: '', needsAI: false, chips: '', matchedSymbols: [] };
  }
  if (wantsOverview && !matchedSyms.length && !filters.length) {
    const lines: string[] = [`📋 ${ds.name} — Full Summary`, `Rows: ${ds.rowCount.toLocaleString('en-IN')} | Columns: ${ds.headers.length}${ds.symCol !== -1 ? ` | Unique symbols: ${ds.uniqueSymbols.size}` : ''}`];
    if (ds.minDate && ds.maxDate) lines.push(`Date range: ${ds.minDate} → ${ds.maxDate}`);
    const allIdx = ds.rows.map((_, i) => i);
    lines.push(...summarizeTradeSubset(ds, allIdx), '\nNumeric Stats:');
    for (let ci = 0; ci < ds.headers.length; ci++) {
      const st = ds.stats[ci];
      if (!st || isIndexLikeCol(ds.normHeaders[ci])) continue;
      lines.push(`• ${ds.headers[ci]}: min ${fmtCsvNum(st.min)} (${st.minLabel}) | avg ${fmtCsvNum(st.avg)} | max ${fmtCsvNum(st.max)} (${st.maxLabel})`);
    }
    const metric = defaultMetricCol(ds), sampleSyms: string[] = [];
    if (metric !== -1 && ds.symCol !== -1) {
      const topIdx = allIdx.filter(i => !Number.isNaN(toCsvNum(ds.rows[i][metric]))).sort((a, b) => toCsvNum(ds.rows[b][metric]) - toCsvNum(ds.rows[a][metric])).slice(0, 5);
      if (topIdx.length) {
        lines.push(`\nTop 5 by ${ds.headers[metric]}:`);
        topIdx.forEach((ri, k) => { sampleSyms.push(ds.rows[ri][ds.symCol]); lines.push(`${k + 1}. ${cleanCsvSym(ds.rows[ri][ds.symCol])} — ${ds.rows[ri][metric]}`); });
      }
    }
    const localText = lines.join('\n');
    return { localText, aiPrompt: `CSV Overview Question: ${q}\nFile: ${ds.name}\n${localText.slice(0, 8500)}\nReply briefly in simple Hindi/English.`, needsAI: wantsAIReason, chips: makeChartChips(sampleSyms), matchedSymbols: sampleSyms };
  }
  if (wantsCompare && matchedSyms.length >= 2 && ds.symCol !== -1) {
    const blocks: string[] = [`⚖ Compare (${ds.name}): ${matchedSyms.slice(0, 5).join(' vs ')}`];
    for (const sym of matchedSyms.slice(0, 5)) {
      const idxs: number[] = [];
      for (let i = 0; i < ds.rows.length; i++) if (cleanCsvSym(ds.rows[i][ds.symCol]) === sym) idxs.push(i);
      if (!idxs.length) continue;
      if (idxs.length === 1) blocks.push(`\n${sym}:\n` + formatFullRowCard(ds, idxs[0]));
      else { const sub = summarizeTradeSubset(ds, idxs); blocks.push(`\n${sym} (${idxs.length} rows):\n` + (sub.length ? sub.join('\n') : formatCompactRow(ds, idxs[0]))); }
    }
    const localText = blocks.join('\n');
    return { localText, aiPrompt: `Compare strictly from CSV (${ds.name}):\n${localText.slice(0, 8500)}\nUser asked: ${q}\nGive a short Hindi/English verdict.`, needsAI: true, chips: makeChartChips(matchedSyms, true), matchedSymbols: matchedSyms };
  }

  const symSet = matchedSyms.length ? new Set(matchedSyms) : null;
  let indices: number[] = [];
  for (let i = 0; i < ds.rows.length; i++) {
    const row = ds.rows[i];
    if (symSet && ds.symCol !== -1 && !symSet.has(cleanCsvSym(row[ds.symCol]))) continue;
    let ok = true;
    for (const f of filters) { if (!f.test(row)) { ok = false; break; } }
    if (ok) indices.push(i);
  }
  if (!indices.length) {
    const fDesc = [...(matchedSyms.length ? [`Symbol: ${matchedSyms.join(', ')}`] : []), ...filters.map(f => f.desc)].join(' AND ');
    return { localText: `🔎 ${ds.name} mein is condition se 0 rows mili (${fDesc || q}).\nTotal rows in file: ${ds.rowCount.toLocaleString('en-IN')}.`, aiPrompt: '', needsAI: false, chips: makeChartChips(matchedSyms, true), matchedSymbols: [] };
  }
  if (matchedSyms.length >= 1 && indices.length === 1 && !wantsGroup) {
    const sym = ds.symCol !== -1 ? cleanCsvSym(ds.rows[indices[0]][ds.symCol]) : matchedSyms[0];
    const localText = `🔎 ${sym} (${ds.name}):\n${formatFullRowCard(ds, indices[0])}`;
    return { localText, aiPrompt: `Answer strictly from this CSV row (${ds.name}):\n${localText}\nQuestion: ${q}\nReply concisely in simple Hindi/English.`, needsAI: wantsAIReason, chips: makeChartChips([sym], true), matchedSymbols: [sym] };
  }
  if (wantsGroup) {
    const colCandidates = [resolveCol(ds, q, false), ds.resultCol, ds.exitReasonCol, ds.ctcHitCol, ds.symCol].filter((c, i, a) => c !== -1 && a.indexOf(c) === i);
    const gc = colCandidates.find(c => ds.types[c] !== 'number') ?? colCandidates[0] ?? -1;
    if (gc !== -1) {
      const counts = new Map<string, number>();
      for (const ri of indices) { const val = ds.rows[ri][gc] || 'BLANK'; counts.set(val, (counts.get(val) || 0) + 1); }
      const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      const localLines = [`📊 Group by ${ds.headers[gc]} (${indices.length.toLocaleString('en-IN')} rows from ${ds.name}):`, ...sorted.slice(0, limit).map(([k, v]) => `• ${k}: ${v.toLocaleString('en-IN')} (${((v / indices.length) * 100).toFixed(2)}%)`)];
      if (sorted.length > limit) localLines.push(`… +${sorted.length - limit} aur values`);
      return { localText: localLines.join('\n'), aiPrompt: '', needsAI: false, chips: makeChartChips(matchedSyms, true), matchedSymbols: matchedSyms };
    }
  }

  const wantsBottom = /\b(bottom|worst|lowest|min|minimum|smallest|sabse\s+kam|sabse\s+chota|sabse\s+chhota|kam\s+wala)\b/i.test(q);
  const wantsTop = /\b(top|best|highest|max|maximum|largest|sabse\s+zyada|sabse\s+jyada|sabse\s+bada|zyada\s+wala)\b/i.test(q);
  const wantsOldest = /\b(oldest|first|purana|purane|start|shuru)\b/i.test(q);
  const wantsNewest = /\b(newest|latest|recent|last|naya|naye|aakhri|akhri)\b/i.test(q);
  const wantsSum = /\b(sum|total|kul|jod)\b/i.test(q);
  const wantsAvg = /\b(avg|average|ausat|mean|median)\b/i.test(q);
  const wantsCount = /\b(count|kitne|kitna|how\s+many|number\s+of)\b/i.test(q);

  const metricCol = resolveCol(ds, q, true);
  let sortDesc = '';
  if ((wantsOldest || wantsNewest) && ds.dateCol !== -1) {
    const dc = ds.dateCol, asc = wantsOldest && !wantsNewest;
    indices.sort((a, b) => asc ? ds.rows[a][dc].localeCompare(ds.rows[b][dc]) : ds.rows[b][dc].localeCompare(ds.rows[a][dc]));
    sortDesc = `${ds.headers[dc]} (${asc ? 'oldest first' : 'newest first'})`;
  } else if (metricCol !== -1 && (wantsTop || wantsBottom || !ds.looksLikeTrades || matchedSyms.length === 0)) {
    const asc = wantsBottom && !wantsTop;
    indices = indices.slice().sort((a, b) => {
      const av = toCsvNum(ds.rows[a][metricCol]), bv = toCsvNum(ds.rows[b][metricCol]);
      if (Number.isNaN(av) && Number.isNaN(bv)) return 0;
      if (Number.isNaN(av)) return 1; if (Number.isNaN(bv)) return -1;
      return asc ? av - bv : bv - av;
    });
    sortDesc = `${ds.headers[metricCol]} (${asc ? 'low → high' : 'high → low'})`;
  } else if (ds.dateCol !== -1) {
    const dc = ds.dateCol;
    indices.sort((a, b) => ds.rows[b][dc].localeCompare(ds.rows[a][dc]));
    sortDesc = `${ds.headers[dc]} (newest first)`;
  }

  const headBits: string[] = [];
  if (matchedSyms.length) headBits.push(`Symbol: ${matchedSyms.join(', ')}`);
  if (filters.length) headBits.push(`Filter: ${filters.map(f => f.desc).join(' AND ')}`);
  const outLines: string[] = [`📊 ${ds.name} — ${indices.length.toLocaleString('en-IN')} / ${ds.rowCount.toLocaleString('en-IN')} rows matched${headBits.length ? ` (${headBits.join(' | ')})` : ''}`];
  if (ds.looksLikeTrades || matchedSyms.length > 0 || filters.length > 0) outLines.push(...summarizeTradeSubset(ds, indices));
  if (metricCol !== -1 && (wantsSum || wantsAvg || wantsTop || wantsBottom || wantsCount || matchedSyms.length > 0 || filters.length > 0)) {
    const vals: number[] = []; let sum = 0, min = Infinity, max = -Infinity;
    for (const ri of indices) { const v = toCsvNum(ds.rows[ri][metricCol]); if (!Number.isNaN(v)) { vals.push(v); sum += v; if (v < min) min = v; if (v > max) max = v; } }
    if (vals.length > 0) {
      const avg = sum / vals.length, med = csvMedian(vals);
      outLines.push(wantsSum || wantsAvg ? `${ds.headers[metricCol]} — Total: ${fmtCsvNum(sum)} | Avg: ${fmtCsvNum(avg)} | Median: ${fmtCsvNum(med)} | Min: ${fmtCsvNum(min)} | Max: ${fmtCsvNum(max)} (${vals.length} valid)` : `${ds.headers[metricCol]} — Avg: ${fmtCsvNum(avg)} | Min: ${fmtCsvNum(min)} | Max: ${fmtCsvNum(max)}`);
    }
  }
  const showRows = indices.slice(0, limit);
  outLines.push(sortDesc ? `\nSorted by: ${sortDesc} | Showing ${showRows.length} of ${indices.length.toLocaleString('en-IN')}:` : `\nShowing ${showRows.length} of ${indices.length.toLocaleString('en-IN')}:`);
  const shownSyms: string[] = [];
  showRows.forEach((ri, k) => { if (ds.symCol !== -1 && ds.rows[ri][ds.symCol]) shownSyms.push(ds.rows[ri][ds.symCol]); outLines.push(`${k + 1}. ${formatCompactRow(ds, ri)}`); });
  if (indices.length > showRows.length) outLines.push(`… aur ${(indices.length - showRows.length).toLocaleString('en-IN')} rows (zyada dekhne ke liye "top 25" ya filter likho)`);

  const localText = outLines.join('\n');
  const needsAI = wantsAIReason || (!wantsTop && !wantsBottom && !wantsSum && !wantsAvg && !wantsCount && !matchedSyms.length && !filters.length && q.split(/\s+/).length >= 4);
  const compactSample = indices.slice(0, 20).map(ri => {
    const obj: Record<string, string> = {};
    for (let ci = 0; ci < Math.min(ds.headers.length, 10); ci++) obj[ds.headers[ci]] = ds.rows[ri][ci];
    return obj;
  });
  const aiPrompt = [`File: ${ds.name} (${ds.rowCount} rows, ${indices.length} matched)`, `Columns: ${ds.headers.join(', ')}`, `Computed exact summary:\n${localText.slice(0, 3000)}`, `Sample matched rows JSON:\n${JSON.stringify(compactSample).slice(0, 5200)}`, `User question: ${q}`, 'Answer strictly using the exact CSV data above in simple Hindi/English hybrid. Do not invent numbers.'].join('\n').slice(0, 10500);
  return { localText, aiPrompt, needsAI, chips: makeChartChips(matchedSyms.length ? matchedSyms : shownSyms, !wantsOverview), matchedSymbols: matchedSyms.length ? matchedSyms : shownSyms };
}

export type ScreenItem = { symbol: string; date: string; o: number; h: number; l: number; c: number; prevClose: number; changePct: number; fromDayHighPct: number; nearDayHigh?: boolean; high3m?: number; drawdown3mPct?: number; brokePrevHigh: boolean; brokePrevLow: boolean; breakout20d: boolean; breakdown20d: boolean; patterns: string[]; };
export type ScreenPayload = { cached?: boolean; updatedAt?: string; window?: string; count: number; items: ScreenItem[]; };
export type BrainResult = { mode: 'screen' | 'chat'; query: string; matched: ScreenItem[]; totalCount: number; updatedAt: string; summary: string; promptForAI: string; };
export type RespondOptions = { system?: string; user?: string; signal?: AbortSignal; refresh?: boolean; chatId?: string; onChunk?: (text: string) => void; };

const STRICT_SCREEN_KEYWORDS = ['stocks', 'kitne', 'kaun', 'konsa', 'kaunsa', 'sector', 'gainer', 'loser', 'breakout', 'breakdown', 'hammer', 'doji', 'shooting', 'marubozu', 'screener', 'scan', 'badha', 'gira', 'drawdown', 'friday', 'monday', 'tuesday', 'wednesday', 'thursday', '%'];
const SECTOR_RULES: [RegExp, string[]][] = [
  [/\b(it\s+sector|it\s+stocks?|software|tech\s+stocks?)\b/i, ['TCS', 'INFY', 'WIPRO', 'HCLTECH', 'TECHM']],
  [/\b(bank\s+sector|banks?|banking)\b/i, ['SBIN', 'HDFCBANK', 'ICICIBANK', 'AXISBANK', 'KOTAKBANK', 'INDUSINDBK', 'PNB', 'BANKBARODA', 'YESBANK']],
  [/\b(pharma|healthcare|medicine)\b/i, ['SUNPHARMA', 'CIPLA']],
  [/\b(energy|oil|gas|power|coal)\b/i, ['RELIANCE', 'ONGC', 'NTPC', 'POWERGRID', 'COALINDIA']],
  [/\b(rail|railway|railways)\b/i, ['IRCTC', 'IRFC', 'RVNL']],
  [/\b(fmcg|consumer)\b/i, ['ITC', 'HINDUNILVR']],
];
const MARKET_WIDE_RE = /\b(konsa|kaunsa|kaun\s*sa|kitne|top\s+gainer|top\s+loser|gainers?|losers?|breakout|breakdown|screener|monday|tuesday|wednesday|thursday|friday)\b|%/i;

export function isScreenerQuery(text: string): boolean {
  const q = text.toLowerCase();
  if (CODING_OR_GENERAL_RE.test(q) && !/\b(screener|gainers?|losers?|breakout|breakdown|stocks?)\b/i.test(q)) {
    return false;
  }
  return MARKET_WIDE_RE.test(q) || STRICT_SCREEN_KEYWORDS.some(k => q.includes(k));
}

export function filterScreenItems(items: ScreenItem[], query: string): { label: string; rows: ScreenItem[] } {
  const q = query.toLowerCase();
  const patterns: string[] = [];
  if (q.includes('hammer')) patterns.push('hammer');
  if (q.includes('doji')) patterns.push('doji');
  if (q.includes('shooting') || q.includes('star')) patterns.push('shootingStar');
  if (q.includes('marubozu')) patterns.push('marubozu');
  const pctMatch = /(\d+(?:\.\d+)?)\s*%/.exec(q);
  const pctVal = pctMatch ? Number(pctMatch[1]) : null;
  const isMultiScreenAsk = /\b(kitne|kaun|konsa|kaunsa|top|gainers?|losers?|list|all\s+stocks|sab\s+stocks|sabhi|saare)\b|sector/i.test(q);
  if (!isMultiScreenAsk && !patterns.length) {
    const directMatches = items.filter(x => new RegExp(`\\b${escapeRe(x.symbol)}\\b`, 'i').test(query));
    if (directMatches.length === 1) return { label: `Stock match (${directMatches[0].symbol})`, rows: directMatches };
  }
  let rows = items.slice(), label = 'All screened stocks';
  if (patterns.length) { rows = rows.filter(x => patterns.some(p => x.patterns?.includes(p))); label = `Pattern match (${patterns.join(', ')})`; }
  else if (q.includes('breakout') || q.includes('20d') || q.includes('20 day')) { rows = rows.filter(x => x.breakout20d); label = '20-day breakout'; }
  else if (q.includes('breakdown')) { rows = rows.filter(x => x.breakdown20d); label = '20-day breakdown'; }
  else if (pctVal !== null && (q.includes('gir') || q.includes('fall') || q.includes('drop') || q.includes('down'))) {
    const threshold = -Math.abs(pctVal);
    if (q.includes('high')) { rows = rows.filter(x => (typeof x.drawdown3mPct === 'number' ? x.drawdown3mPct : x.fromDayHighPct) <= threshold).sort((a, b) => (a.drawdown3mPct ?? a.fromDayHighPct) - (b.drawdown3mPct ?? b.fromDayHighPct)); label = `Down >= ${pctVal}% from 3m high`; }
    else { rows = rows.filter(x => x.changePct <= threshold).sort((a, b) => a.changePct - b.changePct); label = `Daily drop >= ${pctVal}%`; }
  } else if (pctVal !== null && (q.includes('up') || q.includes('gain') || q.includes('badha') || q.includes('upar') || q.includes('green'))) {
    rows = rows.filter(x => x.changePct >= Math.abs(pctVal)).sort((a, b) => b.changePct - a.changePct); label = `Up >= ${pctVal}%`;
  } else if (q.includes('prev high') || q.includes('previous high') || q.includes('kal ka high')) { rows = rows.filter(x => x.brokePrevHigh); label = 'Broke previous high'; }
  else if (q.includes('high') || q.includes('apne high') || q.includes('day high') || q.includes('top')) {
    const nearHigh = rows.filter(x => x.fromDayHighPct >= -0.5);
    rows = (nearHigh.length ? nearHigh : rows.filter(x => x.brokePrevHigh || x.changePct > 0)).sort((a, b) => b.fromDayHighPct - a.fromDayHighPct || b.changePct - a.changePct);
    label = nearHigh.length ? 'Near / at day high (within 0.5%)' : 'Positive / broke prev high';
  } else if (q.includes('loser') || q.includes('gir') || q.includes('down') || q.includes('red')) { rows = rows.filter(x => x.changePct < 0).sort((a, b) => a.changePct - b.changePct); label = 'Top losers'; }
  else if (q.includes('gainer') || q.includes('up') || q.includes('green')) { rows = rows.filter(x => x.changePct > 0).sort((a, b) => b.changePct - a.changePct); label = 'Top gainers'; }
  else {
    const sectorHit = SECTOR_RULES.find(([re]) => re.test(query));
    if (sectorHit) { const allowed = new Set(sectorHit[1]); rows = rows.filter(x => allowed.has(x.symbol.toUpperCase())); label = `Sector filter (${sectorHit[1].join(', ')})`; }
  }
  return { label, rows };
}

export async function fetchScreenData(refresh = false): Promise<ScreenPayload> {
  const res = await fetch(`/api/screen${refresh ? '?refresh=1' : ''}`, { headers: { 'x-legend-pro': '1' }, cache: 'no-store' });
  if (!res.ok) throw new Error(`Screener request failed (${res.status})`);
  return res.json();
}

export function formatPlainSummary(label: string, rows: ScreenItem[], updatedAt: string, totalCount: number): string {
  if (!rows.length) return `${label}: 0 stocks matched out of ${totalCount} (Updated: ${updatedAt}).`;
  const top = rows.slice(0, 25).map(r => `${r.symbol} (${r.c}, chg ${r.changePct}%, fromHigh ${r.fromDayHighPct}%${typeof r.drawdown3mPct === 'number' ? `, 3mDD ${r.drawdown3mPct}%` : ''})`);
  return `${label}: ${rows.length} stocks matched out of ${totalCount} (Session: ${rows[0].date}, Updated: ${updatedAt}). Stocks: ${top.join(', ')}.`;
}

export async function runBrainQuery(userQuery: string, options?: { refresh?: boolean }): Promise<BrainResult> {
  const cleanQuery = userQuery.trim();
  if (!isScreenerQuery(cleanQuery)) return { mode: 'chat', query: cleanQuery, matched: [], totalCount: 0, updatedAt: '', summary: cleanQuery, promptForAI: cleanQuery };
  const data = await fetchScreenData(Boolean(options?.refresh));
  const items = Array.isArray(data.items) ? data.items : [];
  items.forEach(r => { if (r?.symbol) lastScreenSymbols.add(r.symbol.toUpperCase()); });
  const { label, rows } = filterScreenItems(items, cleanQuery);
  const updatedAt = data.updatedAt || 'latest';
  const summary = formatPlainSummary(label, rows, updatedAt, items.length);
  const compactRows = rows.slice(0, 30).map(r => ({ sym: r.symbol, dt: r.date, c: r.c, chg: r.changePct, fromHigh: r.fromDayHighPct, dd3m: r.drawdown3mPct, prevHi: r.brokePrevHigh, bo20: r.breakout20d, pat: r.patterns }));
  const isUnfiltered = label === 'All screened stocks' && !ALL_STOCKS_RE.test(cleanQuery);
  const promptForAI = isUnfiltered
    ? [`User question: ${cleanQuery}`, `Note: Live screener cache currently has ${items.length} stocks (${items.map(r => r.symbol).join(', ')}). Do NOT dump all ${items.length} stocks if the user asked about a specific stock not listed here.`, `Data: ${JSON.stringify(compactRows)}`, 'Reply in simple Hindi/English hybrid. Answer directly and concisely.'].join('\n')
    : [`User question: ${cleanQuery}`, `Filter: ${label} | Date: ${items[0]?.date || 'latest'} | Matched: ${rows.length}/${items.length}`, `Data: ${JSON.stringify(compactRows)}`, 'Reply in simple Hindi/English hybrid. Always list exact stock names and count first.'].join('\n');
  return { mode: 'screen', query: cleanQuery, matched: rows, totalCount: items.length, updatedAt, summary: isUnfiltered ? `Screener mein abhi ${items.length} stocks cached hain.` : summary, promptForAI };
}

async function streamAiText(systemPrompt: string, userPrompt: string, opts: RespondOptions, onDelta: (full: string) => void): Promise<string | null> {
  try {
    const res = await fetch('/api/ai', { method: 'POST', signal: opts.signal, headers: { 'Content-Type': 'application/json', 'x-legend-pro': '1' }, body: JSON.stringify({ system: systemPrompt, user: userPrompt }) });
    if (!res.ok) return null;
    if (!res.body) { const raw = (await res.text()).trim(); if (raw) onDelta(raw); return raw || null; }
    const reader = res.body.getReader(), decoder = new TextDecoder();
    let buffer = '', fullText = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n'); buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') continue;
        try { const parsed = JSON.parse(payload); const delta = parsed?.choices?.[0]?.delta?.content ?? parsed?.text ?? ''; if (delta) { fullText += delta; onDelta(fullText); } }
        catch { fullText += payload; onDelta(fullText); }
      }
    }
    return fullText.trim() || null;
  } catch { return null; }
}

export async function askAIScreener(query: string, opts: RespondOptions = {}): Promise<string> {
  const cleanQuery = String(query || '').trim();

  if (isFuturesTargetCalcQuery(cleanQuery)) {
    opts.onChunk?.('Live historical performance, volume, news risk & 7-day impact calculate kar raha hoon...');
    const targetReport = await runFuturesTargetAnalysis(cleanQuery, opts.signal);
    if (targetReport) {
      opts.onChunk?.(targetReport);
      return targetReport;
    }
  }

  const activeCsv = opts.chatId ? getActiveChatCsv(opts.chatId) : null;
  if (activeCsv && !isExplicitLiveQuery(cleanQuery)) {
    const res = runCsvQuery(activeCsv, cleanQuery);
    opts.onChunk?.(res.localText + res.chips);
    if (!res.needsAI || !res.aiPrompt) return res.localText + res.chips;
    const csvSystem = `${TRADING_AI_SYSTEM} Use only the exact CSV numbers provided; do not invent rows or values.`;
    const aiText = await streamAiText(csvSystem, res.aiPrompt, opts, full => { opts.onChunk?.(`${res.localText}\n\nAI Insight:\n${full}${res.chips}`); });
    return aiText ? `${res.localText}\n\nAI Insight:\n${aiText}${res.chips}` : res.localText + res.chips;
  }

  let finalUserPrompt = opts.user || cleanQuery, fallbackSummary = '', matchedChips = '';
  const isScreen = isScreenerQuery(cleanQuery);
  if (isScreen) {
    try {
      const brain = await runBrainQuery(cleanQuery, { refresh: opts.refresh });
      fallbackSummary = brain.summary; finalUserPrompt = brain.promptForAI;
      if (brain.matched.length > 0 && (brain.matched.length < brain.totalCount || ALL_STOCKS_RE.test(cleanQuery))) {
        matchedChips = '\n' + brain.matched.slice(0, 8).map(r => `[[📈 ${r.symbol}|${r.symbol}]]`).join(' ');
      }
      opts.onChunk?.(fallbackSummary + matchedChips);
    } catch (err) { fallbackSummary = `Screener error: ${err instanceof Error ? err.message : String(err)}`; }
  }

  const systemPrompt = opts.system || (
    isScreen
      ? `${TRADING_AI_SYSTEM} Always start screener/stock-list replies with: "Hello, main Legend Pro assistant hoon." followed by the data date and exact count. Format matched stocks as a clean numbered list (1. SYMBOL (change: X percent)). End with: "Total count N stocks ka hai. Agar aapko kisi aur stock ke baare mein janna hai jo is list mein nahi hai, toh aap pooch sakte hain." Never dump all stocks when a specific stock is missing from the screener cache.`
      : TRADING_AI_SYSTEM
  );

  try {
    const res = await fetch('/api/ai', { method: 'POST', signal: opts.signal, headers: { 'Content-Type': 'application/json', 'x-legend-pro': '1' }, body: JSON.stringify({ system: systemPrompt, user: finalUserPrompt }) });
    if (!res.ok) return (fallbackSummary || `AI request failed (${res.status}).`) + matchedChips;
    if (!res.body) {
      const raw = (await res.text()) || fallbackSummary;
      const finalChips = isScreen ? (matchedChips || extractMentionedStockChips(raw)) : '';
      const out = raw + finalChips;
      if (finalChips && !matchedChips) opts.onChunk?.(out);
      return out;
    }
    const reader = res.body.getReader(), decoder = new TextDecoder();
    let buffer = '', fullText = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n'); buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') continue;
        try { const parsed = JSON.parse(payload); const delta = parsed?.choices?.[0]?.delta?.content ?? parsed?.text ?? ''; if (delta) { fullText += delta; opts.onChunk?.(fullText + matchedChips); } }
        catch { fullText += payload; opts.onChunk?.(fullText + matchedChips); }
      }
    }
    const baseText = fullText.trim() || fallbackSummary;
    const finalChips = isScreen ? (matchedChips || extractMentionedStockChips(baseText)) : '';
    const finalOutput = baseText + finalChips;
    if (finalChips && !matchedChips) opts.onChunk?.(finalOutput);
    return finalOutput;
  } catch (err) {
    if (fallbackSummary) return fallbackSummary + matchedChips;
    return `Error: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export function respond(input: string, context: Query, hasRun: boolean, metas: DatasetMeta[], chatId?: string): Reply {
  const t = input.trim(), known = [...new Set(metas.map(d => d.symbol))];
  known.forEach(s => { if (s) lastKnownSymbols.add(s.toUpperCase()); });
  const make = (q: Query, m: Omit<Msg, 'id'|'role'>): Reply => ({ context: q, message: { id: uid(), role: 'ai', ...m } });
  const has = !!context.pattern?.setup.length;
  const explicitTf = detectTf(t);
  const explicitYears = detectYears(t);
  const wantsPattern = HAS_PATTERN_WORDS.test(t) && !/\bcandle[\s_]*size\b/i.test(t);
  const looksLikePatternAttempt = wantsPattern || PATTERN_ATTEMPT_RE.test(t);
  const isScreenerFilter = SCREENER_FILTER_RE.test(t);
  const isChatQuestion = CHAT_QUESTION_RE.test(t);
  const isCodingOrGeneral = CODING_OR_GENERAL_RE.test(t);
  const wordCount = t.split(/\s+/).filter(Boolean).length;

  if (HELP.test(t)) return make(context, { kind: 'help' });

  if (isCodingOrGeneral) {
    return make(context, { kind: 'text', text: '', askAI: t });
  }

  if (isFuturesTargetCalcQuery(t)) {
    return make(context, { kind: 'text', text: '', askAI: t });
  }

  const activeCsv = chatId ? getActiveChatCsv(chatId) : null;
  if (activeCsv) {
    const wantsExplicitChart = /^chart\s+/i.test(t) || /\b(open\s+chart|show\s+chart|weekly\s+chart|daily\s+chart|monthly\s+chart|chart\s+kholo|chart\s+dikhao)\b/i.test(t) || (/\bchart\b/i.test(t) && !/\b(csv|file|column|row|summary)\b/i.test(t));
    const wantsExplicitCsv = /\b(csv|file|column|columns|row|rows|header|headers|summary|total|sum|avg|average|min|max|top|bottom|filter|compare|vs|versus|missing|blank|duplicate|group|breakdown|kitne|kitna|count|detail|details|ctc|pnl|win|loss|trade|trades|return|flip|exit|reason)\b/i.test(t);
    const bareTickerNotInCsv = /^[A-Z][A-Z0-9&-]{1,19}$/.test(t) && !CSV_SHORT_STOPWORDS.has(t) && !activeCsv.uniqueSymbols.has(cleanCsvSym(t));
    if (!wantsExplicitChart && !isExplicitLiveQuery(t) && !(wantsPattern && !wantsExplicitCsv) && !bareTickerNotInCsv) {
      return make(context, { kind: 'text', text: '', askAI: t });
    }
  }

  if (RUN.test(t)) return has && context.symbol
    ? make(context, { kind: 'result', query: context })
    : make(context, { kind: 'text', text: has ? 'Kis stock par scan karun? Stock ka naam likhiye.' : 'Pehle pattern batayiye, jaise "3 red candles ke baad green candle".' });

  if (/\b(parle[\s-]*g|parle\s+products?)\b/i.test(t)) {
    return make(context, { kind: 'text', text: 'Parle-G (Parle Products Pvt. Ltd.) stock market me listed nahi hai. Dhyan rahe: BSE par jo **Parle Industries (`PARLEIND`, 532911)** dikhta hai, wo alag infra/recycling company hai — biscuit wali company nahi.' });
  }
  for (const [re, sym, note] of ALIASES) {
    if (re.test(t) && !wantsPattern) {
      const q = { ...onStock(context, sym, 'NSE', metas, explicitTf), years: explicitYears ?? context.years, pattern: undefined };
      return make(q, { kind: 'stock', query: q, text: note });
    }
  }

  const hits = findSymbols(t, known);
  const seenSyms = new Set<string>();
  const uniqHits = hits.filter(h => {
    const k = normalizeChartSymbol(h.symbol);
    if (seenSyms.has(k)) return false;
    seenSyms.add(k);
    return true;
  });

  if (uniqHits.length >= 1 && !wantsPattern && !isScreenerFilter && !isChatQuestion) {
    const h = uniqHits[0];
    const q = { ...onStock(context, h.symbol, h.exchange, metas, explicitTf), years: explicitYears ?? context.years, pattern: undefined };
    return make(q, { kind: 'stock', query: q });
  }

  if (uniqHits.length >= 1 && SHOW.test(t) && !wantsPattern && !isScreenerFilter) {
    const h = uniqHits[0];
    const q = { ...onStock(context, h.symbol, h.exchange, metas, explicitTf), years: explicitYears ?? context.years, pattern: undefined };
    return make(q, { kind: 'stock', query: q });
  }

  if (looksLikePatternAttempt) {
    const parsed = parseQuery(t, known, context);
    if (parsed.pattern?.setup.length) {
      const q = {
        ...context,
        ...parsed,
        symbol: parsed.symbol ? normalizeChartSymbol(parsed.symbol) : context.symbol,
        timeframe: explicitTf ?? parsed.timeframe ?? context.timeframe,
        years: explicitYears ?? parsed.years ?? context.years,
      };
      return make(q, {
        kind: 'result',
        query: q,
        text: `Pattern ready: ${shortPattern(q.pattern!)}${q.symbol ? ` on ${q.symbol} (${TF_LABEL[q.timeframe]})` : ''}`,
      });
    }
  }

  if (OPEN_STOCK_RE.test(t) && uniqHits.length >= 1 && !isScreenerFilter && !isChatQuestion) {
    const h = uniqHits[0];
    const q = { ...onStock(context, h.symbol, h.exchange, metas, explicitTf), years: explicitYears ?? context.years, pattern: undefined };
    return make(q, { kind: 'stock', query: q });
  }

  if (isScreenerFilter || isChatQuestion || wordCount >= 2) {
    return make(context, { kind: 'text', text: '', askAI: t });
  }

  return make(context, { kind: 'text', text: '', askAI: t });
}

export function titleFor(text: string): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'New Chat';
  return clean.length > 36 ? clean.slice(0, 36).trim() + '…' : clean;
}

export function deleteChatFromList<T extends { id: string }>(chats: T[], chatId: string): T[] {
  return chats.filter(chat => chat.id !== chatId);
}
