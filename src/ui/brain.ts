/** Turns one chat message into a reply (A: Local Charts/Patterns + B: Live AI Screener + C: Chat CSV Analyzer). */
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

/** Conversational Hindi/Hinglish phrases asking to open/find a stock. */
const OPEN_STOCK_RE = /\b(chart|price|bhav|quote|ohlc|ohlcv|history|data|open|khol|kholo|nikal|nikalo|dikha|dikhao|dekhna|dekho|search|find|dhund|dhundo|bata|batao|bataiye|lagao|laga\s*do|naam\s+ka\s+stock|naam\s+ka\s+share|stock\s+hai|share\s+hai|ke\s+bare|ke\s+baare|about|info|detail|details)\b|चार्ट|भाव|खोलो|निकालो|दिखाओ|बताओ/i;

/** Screener-condition words (kept separate so bare "stock"/"naam" doesn't dump 30 stocks). */
const SCREENER_FILTER_RE = /\b(kitne|kaun|konsa|kaunsa|top|gainers?|losers?|breakout|breakdown|screener|screen|aaj|kal|today|yesterday|prev\s+high|previous\s+high|day\s+high|near\s+high|20d|20\s*day|3m|drawdown|gir|gira|gire|fall|drop|down|badha|upar|monday|tuesday|wednesday|thursday|friday|list|compare|vs|versus|all\s+stocks|sab\s+stocks|sabhi\s+stocks|saare\s+stocks)\b|%|कितने|कौन|कौनसा|आज|कल/i;

/** Indicator / fundamental / advisory questions that should go to AI chat instead of only opening a chart. */
const CHAT_QUESTION_RE = /\b(rsi|ema|sma|macd|vwap|supertrend|news|fundamental|dividend|result|earnings|bonus|split|pe\s+ratio|p\/e|market\s*cap|target|support|resistance|stop\s*loss|buy|sell|hold|kharid|bech|kaisa\s+hai|kyu|kyun|why|compare|versus|vs|sector\s+ke\s+stocks|profit|loss|revenue|debt|ipo)\b/i;

const ALL_STOCKS_RE = /\b(all|sab|sabhi|saare|list)\b/i;

/** Cached known tickers so AI text replies can automatically get tappable stock chips. */
const lastKnownSymbols = new Set<string>();
const lastScreenSymbols = new Set<string>();

const FALLBACK_CORE_SYMBOLS = [
  'RELIANCE', 'TCS', 'INFY', 'WIPRO', 'SBIN', 'HDFCBANK', 'ICICIBANK',
  'AXISBANK', 'KOTAKBANK', 'INDUSINDBK', 'PNB', 'BANKBARODA', 'YESBANK',
  'ITC', 'LT', 'BHARTIARTL', 'HINDUNILVR', 'HCLTECH', 'TECHM', 'ONGC',
  'NTPC', 'POWERGRID', 'COALINDIA', 'IRCTC', 'IRFC', 'RVNL', 'TITAN',
  'ASIANPAINT', 'SUNPHARMA', 'CIPLA', 'AFFLE', 'ETERNAL', 'ADANIGREEN',
  'ADANIENT', 'ADANIPORTS', 'TATAMOTORS', 'TATASTEEL', 'TATAPOWER',
  'BAJFINANCE', 'MARUTI', 'DMART', 'JIOFIN',
];

const TICKER_STOPWORDS = new Set([
  'AI', 'IT', 'NSE', 'BSE', 'ST', 'CTC', 'SL', 'TP', 'EMA', 'SMA', 'RSI',
  'ATR', 'MACD', 'VWAP', 'PE', 'PB', 'EPS', 'IPO', 'ETF', 'API', 'CSV',
  'PDF', 'URL', 'ID', 'OK', 'NO', 'YES', 'ALL', 'AND', 'OR', 'FOR', 'NOT',
  'IN', 'ON', 'AT', 'TO', 'OF', 'AS', 'IS', 'BY', 'IF', 'UP', 'DO', 'GO',
  'SO', 'AM', 'AN', 'BE', 'HE', 'ME', 'MY', 'US', 'WE', 'EQ', 'BO', 'HI',
  'LO', 'DT', 'DD', 'TF', 'OHLC', 'OHLCV', 'LTD', 'PVT', 'RED', 'TOP',
  'LOW', 'BUY', 'SELL', 'HOLD', 'NEW', 'NOW', 'DAY', 'ONE', 'TWO', 'OUT',
  'HIGH', 'NEXT', 'OPEN', 'DATA', 'LIST', 'NOTE', 'INFO', 'DATE', 'TIME',
  'NAME', 'RATE', 'RISK', 'NEWS', 'YEAR', 'WEEK', 'BEST', 'REAL', 'LIVE',
]);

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
    const sym = m[1];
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

/** Common brand / renamed-company aliases -> NSE/BSE ticker. */
const ALIASES: [RegExp, string, string][] = [
  [/\b(zomato|blinkit|hyperpure)\b/i, 'ETERNAL', 'Zomato/Blinkit ab **ETERNAL** (Eternal Ltd) naam se listed hai.'],
];

/** Fast helper to detect timeframe & years directly from free text. */
function detectTf(t: string): Timeframe | null {
  if (/\b(monthly|1mo|month)\b|मासिक/i.test(t)) return '1M';
  if (/\b(weekly|1w|week|hafte)\b|साप्ताहिक|वीकली/i.test(t)) return '1w';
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
  const have = metas.filter(d => d.symbol === symbol);
  const ex = have.some(d => d.exchange === exchange) || !have.length ? exchange : have[0].exchange;
  const usable = have.filter(d => d.exchange === ex);
  const targetTf = forceTf ?? q.timeframe;
  const timeframe = usable.length && !usable.some(d => canDerive(d.base, targetTf)) ? usable[0].base : targetTf;
  return { ...q, symbol, exchange: ex, timeframe };
}

/* =========================
 * C: Chat CSV Analyzer Engine (Local Exact Parsing + Filter + Math + AI Insight)
 * ========================= */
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
  return String(s || '')
    .replace(/^\uFEFF/, '')
    .toLowerCase()
    .replace(/[_/\-]+/g, ' ')
    .replace(/[^a-z0-9%\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanCsvSym(s: string): string {
  return String(s || '')
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/\.(NS|BO)$/i, '')
    .replace(/-(EQ|BE)$/i, '')
    .toUpperCase();
}

function toCsvNum(raw: string): number {
  const s = String(raw || '')
    .trim()
    .replace(/[₹$,%\s]/g, '')
    .replace(/^\+/, '')
    .replace(/^\u2212/, '-');
  if (!s || s === '-' || s === '.' || s === '—' || /^(na|n\/a|null|none|nan|inf|-inf)$/i.test(s)) {
    return NaN;
  }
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
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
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
  while ((headerLine = nextLine()) !== null) {
    if (headerLine.trim()) break;
  }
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
    for (let i = 0; i < headers.length; i++) {
      row[i] = i < vals.length ? vals[i].trim() : '';
    }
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

  const looksLikeOhlc =
    findExact(/^open$/) !== -1 &&
    findExact(/^high$/) !== -1 &&
    findExact(/^low$/) !== -1 &&
    findExact(/^close$/) !== -1 &&
    dateCol !== -1;
  const looksLikeTrades =
    (findExact(/^entry date$/) !== -1 || findExact(/^flip date$/) !== -1 || findExact(/^green flip date$/) !== -1) &&
    findExact(/^exit date$/) !== -1;
  const looksLikeSummary =
    symCol !== -1 &&
    (findExact(/^total trades$/) !== -1 || findExact(/^compounded return pct$/) !== -1 || findExact(/^win rate pct$/) !== -1);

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
      const lbl = symCol !== -1 && rows[ri][symCol]
        ? cleanCsvSym(rows[ri][symCol])
        : (dateCol !== -1 ? rows[ri][dateCol] : `Row ${ri + 1}`);
      count++;
      sum += v;
      if (v < min) { min = v; minLabel = lbl; }
      if (v > max) { max = v; maxLabel = lbl; }
    }
    if (count > 0) {
      stats[ci] = { count, sum, avg: sum / count, min, max, minLabel, maxLabel };
    }
  }

  const uniqueSymbols = new Set<string>();
  if (symCol !== -1) {
    for (let ri = 0; ri < rows.length; ri++) {
      const s = cleanCsvSym(rows[ri][symCol]);
      if (s) {
        uniqueSymbols.add(s);
        lastKnownSymbols.add(s);
      }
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
    id: uid('csv'),
    name,
    delimiter,
    headers,
    normHeaders,
    types,
    rows,
    rowCount: rows.length,
    truncated,
    symCol,
    dateCol,
    pnlPctCol,
    resultCol,
    ctcHitCol,
    exitReasonCol,
    looksLikeOhlc,
    looksLikeTrades,
    looksLikeSummary,
    uniqueSymbols,
    stats,
    minDate,
    maxDate,
    uploadedAt: Date.now(),
  };
}

function getBucket(chatId: string): ChatCsvBucket | undefined {
  return chatCsvStore.get(chatId);
}

export function getChatCsvList(chatId: string): ChatCsvDataset[] {
  return getBucket(chatId)?.items ?? [];
}

export function getActiveChatCsv(chatId?: string): ChatCsvDataset | null {
  if (!chatId) return null;
  const b = getBucket(chatId);
  if (!b || !b.items.length) return null;
  return b.items.find(x => x.id === b.activeId) ?? b.items[b.items.length - 1];
}

export function hasChatCsv(chatId?: string): boolean {
  return !!getActiveChatCsv(chatId);
}

export function setActiveChatCsvId(chatId: string, csvId: string): void {
  const b = getBucket(chatId);
  if (b && b.items.some(x => x.id === csvId)) b.activeId = csvId;
}

export function removeChatCsv(chatId: string, csvId: string): void {
  const b = getBucket(chatId);
  if (!b) return;
  b.items = b.items.filter(x => x.id !== csvId);
  b.lastFiles = b.lastFiles.filter(f => !b.items.every(x => x.name !== f.name) || b.items.length > 0);
  if (!b.items.length) {
    chatCsvStore.delete(chatId);
  } else if (b.activeId === csvId) {
    b.activeId = b.items[b.items.length - 1].id;
  }
}

export function clearChatCsvs(chatId: string): void {
  chatCsvStore.delete(chatId);
}

export function getLastUploadedCsvFiles(chatId: string): File[] {
  return getBucket(chatId)?.lastFiles ?? [];
}

export async function attachChatCsvFiles(
  chatId: string,
  files: File[]
): Promise<{ added: ChatCsvDataset[]; failed: string[] }> {
  const added: ChatCsvDataset[] = [];
  const failed: string[] = [];
  let bucket = chatCsvStore.get(chatId);
  if (!bucket) {
    bucket = { items: [], activeId: '', lastFiles: [] };
    chatCsvStore.set(chatId, bucket);
  }

  for (const f of files) {
    try {
      const txt = await f.text();
      const ds = parseCsvDataset(f.name, txt);
      if (!ds) {
        failed.push(`${f.name} (valid CSV header + rows nahi mile)`);
        continue;
      }
      const existingIdx = bucket.items.findIndex(x => x.name === ds.name);
      if (existingIdx >= 0) bucket.items[existingIdx] = ds;
      else bucket.items.push(ds);
      bucket.activeId = ds.id;
      bucket.lastFiles = [
        ...bucket.lastFiles.filter(prev => prev.name !== f.name),
        f,
      ];
      added.push(ds);
    } catch (e) {
      failed.push(`${f.name} (${e instanceof Error ? e.message : 'read error'})`);
    }
  }

  if (!bucket.items.length) chatCsvStore.delete(chatId);
  return { added, failed };
}

function defaultMetricCol(ds: ChatCsvDataset): number {
  const prefs = [
    /^compounded return pct$/,
    /^return pct$/,
    /^pnl pct$/,
    /^win rate pct$/,
    /^overall max high$/,
    /^max high$/,
    /^ctc hit rate pct$/,
    /^avg trade pct$/,
    /^close$/,
    /^total trades$/,
    /^amount$/,
    /^price$/,
    /^value$/,
  ];
  for (const re of prefs) {
    const idx = ds.normHeaders.findIndex((h, i) => ds.types[i] === 'number' && re.test(h));
    if (idx !== -1) return idx;
  }
  const fallback = ds.headers.findIndex((_, i) => ds.types[i] === 'number' && !isIndexLikeCol(ds.normHeaders[i]));
  return fallback !== -1 ? fallback : ds.headers.findIndex((_, i) => ds.types[i] === 'number');
}

function resolveCol(ds: ChatCsvDataset, q: string, preferNumeric = false): number {
  const nq = normColName(q);

  // 1) Longest exact header match inside query
  const order = ds.normHeaders.map((h, i) => ({ h, i })).filter(x => x.h.length >= 2).sort((a, b) => b.h.length - a.h.length);
  for (const { h, i } of order) {
    if (preferNumeric && ds.types[i] !== 'number') continue;
    const re = new RegExp(`(?:^|\\s)${escapeRe(h)}(?:$|\\s)`);
    if (re.test(nq)) return i;
  }

  // 2) Synonym table
  for (const syn of COL_SYNONYMS) {
    if (!syn.words.test(q)) continue;
    for (const p of syn.prefers) {
      const idx = ds.normHeaders.findIndex((h, i) => p.test(h) && (!preferNumeric || ds.types[i] === 'number'));
      if (idx !== -1) return idx;
    }
  }

  // 3) Token overlap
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
    const kind = ds.looksLikeSummary
      ? 'Backtest Summary'
      : ds.looksLikeTrades
        ? 'Backtest Trades'
        : ds.looksLikeOhlc
          ? 'OHLC Candles'
          : 'Custom CSV';
    const metaBits = [
      `${ds.rowCount.toLocaleString('en-IN')} rows`,
      `${ds.headers.length} columns`,
      ...(ds.symCol !== -1 ? [`${ds.uniqueSymbols.size} unique symbols`] : []),
      ...(ds.minDate && ds.maxDate ? [`${ds.minDate} → ${ds.maxDate}`] : []),
      ...(ds.truncated ? ['first 2,50,000 rows loaded'] : []),
    ];
    const metricIdx = defaultMetricCol(ds);
    const metricLine = metricIdx !== -1 && ds.stats[metricIdx]
      ? `\nKey (${ds.headers[metricIdx]}): min ${fmtCsvNum(ds.stats[metricIdx].min)} · avg ${fmtCsvNum(ds.stats[metricIdx].avg)} · max ${fmtCsvNum(ds.stats[metricIdx].max)} (${ds.stats[metricIdx].maxLabel})`
      : '';
    parts.push(
      `📄 ${ds.name} load ho gayi (${kind})\n${metaBits.join(' · ')}\nColumns: ${ds.headers.join(', ')}${metricLine}\n\nAb seedha kuch bhi poochho — e.g. kisi stock ka naam, "top 10 return", "win rate > 50", "total trades", "CTC hit YES", ya comparison ("A vs B").`
    );
  }
  if (failed.length) {
    parts.push(`⚠ Load nahi hui: ${failed.join(' | ')}`);
  }

  let chips = '';
  const latest = added[added.length - 1];
  if (latest) {
    const chipList: string[] = [
      '[[📋 Summary|csv summary]]',
      '[[🗂 Columns|csv columns]]',
      '[[🏆 Top 10|top 10]]',
      '[[📉 Bottom 10|bottom 10]]',
    ];
    const sampleSym = latest.uniqueSymbols.values().next().value;
    if (sampleSym) chipList.push(`[[🔎 ${sampleSym}|${sampleSym} ki detail]]`);
    if (latest.looksLikeOhlc) chipList.push('[[📥 Save to Charts|import csv to charts]]');
    chips = '\n' + chipList.join(' ');
  }
  return parts.join('\n\n') + chips;
}

interface CsvFilter {
  desc: string;
  test: (row: string[]) => boolean;
}

function makeCmpTest(col: number, op: string, target: number): (row: string[]) => boolean {
  return (row: string[]) => {
    const v = toCsvNum(row[col]);
    if (Number.isNaN(v)) return false;
    if (op === '>') return v > target;
    if (op === '>=') return v >= target;
    if (op === '<') return v < target;
    if (op === '<=') return v <= target;
    if (op === '!=') return v !== target;
    return v === target;
  };
}

function extractCsvSymbols(ds: ChatCsvDataset, rawQuery: string): string[] {
  if (ds.symCol === -1 || !ds.uniqueSymbols.size) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  const re = /(?:^|[^A-Za-z0-9&._-])([A-Za-z0-9][A-Za-z0-9&._-]{1,22})(?=$|[^A-Za-z0-9&._-])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rawQuery)) !== null) {
    const cand = cleanCsvSym(m[1]);
    if (!cand || seen.has(cand) || CSV_SHORT_STOPWORDS.has(cand)) continue;
    if (ds.uniqueSymbols.has(cand)) {
      seen.add(cand);
      found.push(cand);
    }
  }
  return found;
}

function extractCsvFilters(ds: ChatCsvDataset, rawQuery: string): { filters: CsvFilter[]; usedCols: Set<number> } {
  const filters: CsvFilter[] = [];
  const usedCols = new Set<number>();
  const q = rawQuery.trim();
  const seenKey = new Set<string>();
  const addFilter = (key: string, desc: string, col: number, test: (row: string[]) => boolean) => {
    if (seenKey.has(key)) return;
    seenKey.add(key);
    if (col >= 0) usedCols.add(col);
    filters.push({ desc, test });
  };

  // 1) Range filters: "between 10 and 50" / "10 se 50 ke beech"
  const betweenRe = /(?:([a-zA-Z_% ]{2,28})\s+)?(?:between|from)\s+(-?\d+(?:\.\d+)?)\s*%?\s*(?:and|to|aur|-)\s*(-?\d+(?:\.\d+)?)\s*%?/i;
  const bm = betweenRe.exec(q);
  if (bm) {
    const lo = Math.min(Number(bm[2]), Number(bm[3]));
    const hi = Math.max(Number(bm[2]), Number(bm[3]));
    const col = resolveCol(ds, bm[1] || q, true);
    if (col !== -1) {
      addFilter(`btw_${col}_${lo}_${hi}`, `${ds.headers[col]} ${lo}..${hi}`, col, row => {
        const v = toCsvNum(row[col]);
        return !Number.isNaN(v) && v >= lo && v <= hi;
      });
    }
  }
  const hindiBtwRe = /([a-zA-Z_% ]{2,28}?)?\s*(-?\d+(?:\.\d+)?)\s*%?\s*se\s+(-?\d+(?:\.\d+)?)\s*%?\s*(?:ke\s*beech|tak)/i;
  const hbm = hindiBtwRe.exec(q);
  if (hbm) {
    const lo = Math.min(Number(hbm[2]), Number(hbm[3]));
    const hi = Math.max(Number(hbm[2]), Number(hbm[3]));
    const col = resolveCol(ds, hbm[1] || q, true);
    if (col !== -1) {
      addFilter(`btw_${col}_${lo}_${hi}`, `${ds.headers[col]} ${lo}..${hi}`, col, row => {
        const v = toCsvNum(row[col]);
        return !Number.isNaN(v) && v >= lo && v <= hi;
      });
    }
  }

  // 2) Symbol operator filters: "return > 100", "win rate >= 50%", "pnl < 0"
  const opRe = /([A-Za-z][A-Za-z0-9_% ]{1,26}?)\s*(>=|<=|!=|==|>|<|=)\s*(-?\d+(?:\.\d+)?)\s*%?/g;
  let om: RegExpExecArray | null;
  while ((om = opRe.exec(q)) !== null) {
    const col = resolveCol(ds, om[1], true);
    const op = om[2] === '==' ? '=' : om[2];
    const num = Number(om[3]);
    if (col !== -1 && Number.isFinite(num)) {
      addFilter(`op_${col}_${op}_${num}`, `${ds.headers[col]} ${op} ${num}`, col, makeCmpTest(col, op, num));
    }
  }

  // 3) Hindi/English word comparisons: "return 100 se zyada", "win 40 se kam", "above 50%"
  const hiOpRe = /([A-Za-z][A-Za-z0-9_% ]{1,26}?)\s+(-?\d+(?:\.\d+)?)\s*%?\s+se\s+(zyada|jyada|bada|upar|adhik|kam|chota|chhota|niche|neeche)/gi;
  let hm: RegExpExecArray | null;
  while ((hm = hiOpRe.exec(q)) !== null) {
    const col = resolveCol(ds, hm[1], true);
    const num = Number(hm[2]);
    const op = /^(zyada|jyada|bada|upar|adhik)$/i.test(hm[3]) ? '>' : '<';
    if (col !== -1 && Number.isFinite(num)) {
      addFilter(`op_${col}_${op}_${num}`, `${ds.headers[col]} ${op} ${num}`, col, makeCmpTest(col, op, num));
    }
  }

  if (!filters.length) {
    const enOpRe = /\b(above|over|more\s+than|greater\s+than|at\s+least|below|under|less\s+than|at\s+most)\s+(-?\d+(?:\.\d+)?)\s*%?/i;
    const em = enOpRe.exec(q);
    if (em) {
      const col = resolveCol(ds, q.slice(0, em.index) + ' ' + q.slice(em.index + em[0].length), true);
      const phrase = em[1].toLowerCase().replace(/\s+/g, ' ');
      const op = phrase === 'at least' ? '>=' : phrase === 'at most' ? '<=' : /^(above|over|more than|greater than)$/.test(phrase) ? '>' : '<';
      const num = Number(em[2]);
      if (col !== -1 && Number.isFinite(num)) {
        addFilter(`op_${col}_${op}_${num}`, `${ds.headers[col]} ${op} ${num}`, col, makeCmpTest(col, op, num));
      }
    }
    const plusRe = /(-?\d+(?:\.\d+)?)\s*%?\s*\+/;
    const pm = plusRe.exec(q);
    if (pm && !filters.length) {
      const col = resolveCol(ds, q, true);
      const num = Number(pm[1]);
      if (col !== -1 && Number.isFinite(num)) {
        addFilter(`op_${col}_>=_${num}`, `${ds.headers[col]} >= ${num}`, col, makeCmpTest(col, '>=', num));
      }
    }
  }

  // 4) Categorical filters for common trading columns
  if (ds.resultCol !== -1) {
    const rc = ds.resultCol;
    const askingWinMetric = /\bwin\s*(?:rate|%|pct|count)\b/i.test(q);
    const askingLossMetric = /\bloss\s*(?:rate|%|pct|count)\b/i.test(q);
    if (/\b(?:result\s*=?\s*win|winning\s+trades?|win\s+trades?|sirf\s+win)\b/i.test(q) || (!askingWinMetric && /\bwin\b/i.test(q) && /\b(trades?|rows?|sirf|only|show|list|dikhao|kitne)\b/i.test(q))) {
      addFilter(`res_WIN`, `${ds.headers[rc]} = WIN`, rc, r => r[rc].toUpperCase() === 'WIN');
    } else if (/\b(?:result\s*=?\s*loss|losing\s+trades?|loss\s+trades?|sirf\s+loss)\b/i.test(q) || (!askingLossMetric && /\bloss(?:es)?\b/i.test(q) && /\b(trades?|rows?|sirf|only|show|list|dikhao|kitne)\b/i.test(q))) {
      addFilter(`res_LOSS`, `${ds.headers[rc]} = LOSS`, rc, r => r[rc].toUpperCase() === 'LOSS');
    } else if (/\b(?:result\s*=?\s*ctc|ctc\s+result)\b/i.test(q)) {
      addFilter(`res_CTC`, `${ds.headers[rc]} = CTC`, rc, r => r[rc].toUpperCase() === 'CTC');
    }
  }

  if (ds.ctcHitCol !== -1) {
    const cc = ds.ctcHitCol;
    if (/\bctc[\s_-]*hit\b.*\b(no|nahi|not|miss|fail)\b|\b(no|nahi)\b.*\bctc[\s_-]*hit\b|\bctc\s+nahi\b/i.test(q)) {
      addFilter('ctc_NO', `${ds.headers[cc]} = NO`, cc, r => r[cc].toUpperCase() === 'NO');
    } else if (/\bctc[\s_-]*hit\b.*\b(yes|hua|true|hit)\b|\bctc\s*yes\b/i.test(q)) {
      addFilter('ctc_YES', `${ds.headers[cc]} = YES`, cc, r => r[cc].toUpperCase() === 'YES');
    }
  }

  if (ds.exitReasonCol !== -1) {
    const ec = ds.exitReasonCol;
    if (/\bctc[\s_-]*sl\b/i.test(q) && !/\b(exits?|count|kitne)\b/i.test(q.replace(/ctc[\s_-]*sl/i, '')) || /\bctc[\s_-]*sl\b.*\b(rows?|trades?|sirf|only|list|dikhao|kitne)\b/i.test(q)) {
      if (ds.normHeaders[ec] === 'exit reason') {
        addFilter('ex_CTCSL', `${ds.headers[ec]} = CTC_SL`, ec, r => r[ec].toUpperCase() === 'CTC_SL');
      }
    } else if (/\bst[\s_-]*red\b/i.test(q)) {
      addFilter('ex_STRED', `${ds.headers[ec]} = ST_RED`, ec, r => r[ec].toUpperCase() === 'ST_RED');
    }
  }

  // 5) Explicit text equality: "col = text"
  const txtEqRe = /([A-Za-z][A-Za-z0-9_ ]{1,24}?)\s*=\s*([A-Za-z][A-Za-z0-9_-]{1,24})/g;
  let tm: RegExpExecArray | null;
  while ((tm = txtEqRe.exec(q)) !== null) {
    const col = resolveCol(ds, tm[1], false);
    if (col !== -1 && ds.types[col] !== 'number') {
      const target = tm[2].toUpperCase();
      addFilter(`eq_${col}_${target}`, `${ds.headers[col]} = ${tm[2]}`, col, r => r[col].toUpperCase().includes(target));
    }
  }

  // 6) Date filters
  if (ds.dateCol !== -1) {
    const dc = ds.dateCol;
    const dm = /\b(\d{4}-\d{2}-\d{2})\b/.exec(q);
    if (dm) {
      addFilter(`dt_${dm[1]}`, `${ds.headers[dc]} starts ${dm[1]}`, dc, r => r[dc].startsWith(dm[1]));
    } else {
      const mm = /\b(\d{4}-\d{2})\b/.exec(q);
      if (mm) {
        addFilter(`dt_${mm[1]}`, `${ds.headers[dc]} in ${mm[1]}`, dc, r => r[dc].startsWith(mm[1]));
      } else if (/\b(latest\s+date|aaj|last\s+day|pichli\s+date)\b/i.test(q) && ds.maxDate) {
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
    for (const ri of indices) {
      const v = (ds.rows[ri][ds.resultCol] || 'BLANK').toUpperCase();
      counts.set(v, (counts.get(v) || 0) + 1);
    }
    const parts = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}: ${v}`);
    if (parts.length) lines.push(`Breakdown (${ds.headers[ds.resultCol]}): ${parts.join(' | ')}`);
  }
  if (ds.ctcHitCol !== -1) {
    let yes = 0, no = 0;
    for (const ri of indices) {
      const v = ds.rows[ri][ds.ctcHitCol].toUpperCase();
      if (v === 'YES') yes++;
      else if (v === 'NO') no++;
    }
    if (yes + no > 0) lines.push(`CTC Hits: ${yes} / ${yes + no} (${((yes / (yes + no)) * 100).toFixed(2)}%)`);
  }
  if (ds.exitReasonCol !== -1) {
    let ctcSl = 0, stRed = 0;
    for (const ri of indices) {
      const v = ds.rows[ri][ds.exitReasonCol].toUpperCase();
      if (v === 'CTC_SL') ctcSl++;
      else if (v === 'ST_RED') stRed++;
    }
    if (ctcSl + stRed > 0) lines.push(`Exits: CTC_SL ${ctcSl} | ST_RED ${stRed}`);
  }
  if (ds.pnlPctCol !== -1) {
    let comp = 1, n = 0, sum = 0;
    for (const ri of indices) {
      const v = toCsvNum(ds.rows[ri][ds.pnlPctCol]);
      if (!Number.isNaN(v)) { comp *= (1 + v / 100); sum += v; n++; }
    }
    if (n > 0) {
      const compPct = (comp - 1) * 100;
      lines.push(`Compounded (${ds.headers[ds.pnlPctCol]}): ${compPct >= 0 ? '+' : ''}${compPct.toFixed(2)}% | Avg: ${(sum / n).toFixed(2)}%`);
    }
  }
  return lines;
}

function formatCompactRow(ds: ChatCsvDataset, rowIdx: number, maxCols = 8): string {
  const row = ds.rows[rowIdx];
  const pick: number[] = [];
  const push = (i: number) => { if (i >= 0 && i < ds.headers.length && !pick.includes(i)) pick.push(i); };
  push(ds.symCol);
  push(ds.dateCol);
  const metric = defaultMetricCol(ds);
  push(metric);
  for (let i = 0; i < ds.headers.length && pick.length < maxCols; i++) {
    if (!isIndexLikeCol(ds.normHeaders[i])) push(i);
  }
  return pick.map(i => `${ds.headers[i]}: ${row[i] || '—'}`).join(' | ');
}

function formatFullRowCard(ds: ChatCsvDataset, rowIdx: number): string {
  const row = ds.rows[rowIdx];
  return ds.headers.map((h, i) => `• ${h}: ${row[i] || '—'}`).join('\n');
}

function isExplicitLiveQuery(text: string): boolean {
  return /^live\s+/i.test(text.trim()) || /\b(live\s+screener|live\s+market|live\s+scan)\b/i.test(text);
}

export interface CsvQueryResult {
  localText: string;
  aiPrompt: string;
  needsAI: boolean;
  chips: string;
  matchedSymbols: string[];
}

export function runCsvQuery(ds: ChatCsvDataset, rawQuery: string): CsvQueryResult {
  const q = rawQuery.trim();
  const nq = q.toLowerCase();

  const wantsColumns = /\b(columns?|headers?|fields?|schema|kaun\s*se\s+column)\b/i.test(q);
  const wantsMissing = /\b(missing|empty|blank|khali|null)\b/i.test(q);
  const wantsDupes = /\b(duplicates?|double\s+entries|repeated)\b/i.test(q);
  const wantsOverview = /\b(csv\s+summary|overview|file\s+info|file\s+detail|is\s+file\s+me)\b/i.test(q) || /^summary$/i.test(q);
  const wantsGroup = /\b(group\s*by|breakdown|distribution|value\s*counts?|kitne\s+win|kitne\s+loss)\b/i.test(q);
  const wantsCompare = /\b(compare|vs|versus)\b/i.test(q);
  const wantsAIReason = /\b(explain|samjhao|insight|suggest|recommend|strategy|analyse|analyze|best\s+stock|consistent|risk|kyu|kyun|why|kaise|kaisa|kaisi|advice|review|plan)\b/i.test(q);

  const matchedSyms = extractCsvSymbols(ds, q);
  const { filters } = extractCsvFilters(ds, q);

  // Extract limit like "top 15", "bottom 5", "first 20"
  const limMatch = /\b(?:top|bottom|best|worst|highest|lowest|first|last|latest|oldest|show|list)\s+(\d{1,2})\b/i.exec(q)
    || /\b(\d{1,2})\s+(?:stocks?|rows?|trades?|results?)\b/i.exec(q);
  const limit = Math.max(1, Math.min(50, limMatch ? Number(limMatch[1]) : 10));

  const makeChartChips = (syms: string[], includeSummary = false): string => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const s of syms.slice(0, 6)) {
      const clean = cleanCsvSym(s);
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      out.push(`[[📈 ${clean} Chart|chart ${clean}]]`);
    }
    if (includeSummary && !seen.has('CSV_SUM')) {
      out.push('[[📋 Summary|csv summary]]');
    }
    return out.length ? '\n' + out.join(' ') : '';
  };

  // A) Columns / Schema
  if (wantsColumns) {
    const colLines = ds.headers.map((h, i) => {
      const st = ds.stats[i];
      const extra = st
        ? ` | min ${fmtCsvNum(st.min)}, avg ${fmtCsvNum(st.avg)}, max ${fmtCsvNum(st.max)}`
        : (ds.types[i] === 'date' && i === ds.dateCol && ds.minDate ? ` | ${ds.minDate} → ${ds.maxDate}` : '');
      return `• ${h} (${ds.types[i]})${extra}`;
    });
    const localText = `🗂 ${ds.name} — ${ds.headers.length} columns (${ds.rowCount.toLocaleString('en-IN')} rows):\n${colLines.join('\n')}`;
    return { localText, aiPrompt: '', needsAI: false, chips: '', matchedSymbols: [] };
  }

  // B) Missing / Blank values
  if (wantsMissing) {
    const lines: string[] = [];
    for (let ci = 0; ci < ds.headers.length; ci++) {
      let blanks = 0;
      for (let ri = 0; ri < ds.rows.length; ri++) if (!ds.rows[ri][ci]) blanks++;
      if (blanks > 0) lines.push(`• ${ds.headers[ci]}: ${blanks.toLocaleString('en-IN')} blank (${((blanks / ds.rowCount) * 100).toFixed(1)}%)`);
    }
    const localText = lines.length
      ? `🔍 ${ds.name} — Blank/Missing cells:\n${lines.join('\n')}`
      : `✅ ${ds.name} mein kisi bhi column mein blank/missing value nahi mili (${ds.rowCount.toLocaleString('en-IN')} rows).`;
    return { localText, aiPrompt: '', needsAI: false, chips: '', matchedSymbols: [] };
  }

  // C) Duplicate check
  if (wantsDupes) {
    const seenRows = new Set<string>();
    let dupRows = 0;
    for (const r of ds.rows) {
      const k = r.join('\x01');
      if (seenRows.has(k)) dupRows++;
      else seenRows.add(k);
    }
    const lines = [`Exact duplicate rows: ${dupRows.toLocaleString('en-IN')} / ${ds.rowCount.toLocaleString('en-IN')}`];
    if (ds.symCol !== -1) {
      const symCounts = new Map<string, number>();
      for (const r of ds.rows) {
        const s = cleanCsvSym(r[ds.symCol]);
        if (s) symCounts.set(s, (symCounts.get(s) || 0) + 1);
      }
      const multi = [...symCounts.entries()].filter(([, c]) => c > 1).sort((a, b) => b[1] - a[1]);
      lines.push(`Unique symbols: ${symCounts.size} | Repeated symbols: ${multi.length}`);
      if (multi.length) {
        lines.push('Top repeated: ' + multi.slice(0, 10).map(([s, c]) => `${s} (${c})`).join(', '));
      }
    }
    return { localText: `🔎 ${ds.name} — Duplicate Check:\n${lines.join('\n')}`, aiPrompt: '', needsAI: false, chips: '', matchedSymbols: [] };
  }

  // D) Overview / Summary
  if (wantsOverview && !matchedSyms.length && !filters.length) {
    const lines: string[] = [
      `📋 ${ds.name} — Full Summary`,
      `Rows: ${ds.rowCount.toLocaleString('en-IN')} | Columns: ${ds.headers.length}${ds.symCol !== -1 ? ` | Unique symbols: ${ds.uniqueSymbols.size}` : ''}`,
    ];
    if (ds.minDate && ds.maxDate) lines.push(`Date range: ${ds.minDate} → ${ds.maxDate}`);
    const allIdx = ds.rows.map((_, i) => i);
    lines.push(...summarizeTradeSubset(ds, allIdx));
    lines.push('\nNumeric Stats:');
    for (let ci = 0; ci < ds.headers.length; ci++) {
      const st = ds.stats[ci];
      if (!st || isIndexLikeCol(ds.normHeaders[ci])) continue;
      lines.push(`• ${ds.headers[ci]}: min ${fmtCsvNum(st.min)} (${st.minLabel}) | avg ${fmtCsvNum(st.avg)} | max ${fmtCsvNum(st.max)} (${st.maxLabel})`);
    }
    const metric = defaultMetricCol(ds);
    const sampleSyms: string[] = [];
    if (metric !== -1 && ds.symCol !== -1) {
      const topIdx = allIdx
        .filter(i => !Number.isNaN(toCsvNum(ds.rows[i][metric])))
        .sort((a, b) => toCsvNum(ds.rows[b][metric]) - toCsvNum(ds.rows[a][metric]))
        .slice(0, 5);
      if (topIdx.length) {
        lines.push(`\nTop 5 by ${ds.headers[metric]}:`);
        topIdx.forEach((ri, k) => {
          sampleSyms.push(ds.rows[ri][ds.symCol]);
          lines.push(`${k + 1}. ${cleanCsvSym(ds.rows[ri][ds.symCol])} — ${ds.rows[ri][metric]}`);
        });
      }
    }
    const localText = lines.join('\n');
    const aiPrompt = `CSV Overview Question: ${q}\nFile: ${ds.name}\n${localText.slice(0, 8500)}\nReply briefly in simple Hindi/English plain text (no ** or \`):`;
    return { localText, aiPrompt, needsAI: wantsAIReason, chips: makeChartChips(sampleSyms), matchedSymbols: sampleSyms };
  }

  // E) Compare 2+ symbols
  if (wantsCompare && matchedSyms.length >= 2 && ds.symCol !== -1) {
    const blocks: string[] = [`⚖ Compare (${ds.name}): ${matchedSyms.slice(0, 5).join(' vs ')}`];
    for (const sym of matchedSyms.slice(0, 5)) {
      const idxs = [];
      for (let i = 0; i < ds.rows.length; i++) if (cleanCsvSym(ds.rows[i][ds.symCol]) === sym) idxs.push(i);
      if (!idxs.length) continue;
      if (idxs.length === 1) {
        blocks.push(`\n${sym}:\n` + formatFullRowCard(ds, idxs[0]));
      } else {
        const sub = summarizeTradeSubset(ds, idxs);
        blocks.push(`\n${sym} (${idxs.length} rows):\n` + (sub.length ? sub.join('\n') : formatCompactRow(ds, idxs[0])));
      }
    }
    const localText = blocks.join('\n');
    const aiPrompt = `Compare strictly from CSV (${ds.name}):\n${localText.slice(0, 8500)}\nUser asked: ${q}\nGive a short Hindi/English verdict (plain text, no ** or \`):`;
    return { localText, aiPrompt, needsAI: true, chips: makeChartChips(matchedSyms, true), matchedSymbols: matchedSyms };
  }

  // F) Apply symbol + conditional + date filters over ALL rows
  const symSet = matchedSyms.length ? new Set(matchedSyms) : null;
  let indices: number[] = [];
  for (let i = 0; i < ds.rows.length; i++) {
    const row = ds.rows[i];
    if (symSet && ds.symCol !== -1 && !symSet.has(cleanCsvSym(row[ds.symCol]))) continue;
    let ok = true;
    for (const f of filters) {
      if (!f.test(row)) { ok = false; break; }
    }
    if (ok) indices.push(i);
  }

  // No matches?
  if (!indices.length) {
    const fDesc = [
      ...(matchedSyms.length ? [`Symbol: ${matchedSyms.join(', ')}`] : []),
      ...filters.map(f => f.desc),
    ].join(' AND ');
    const localText = `🔎 ${ds.name} mein is condition se 0 rows mili (${fDesc || q}).\nTotal rows in file: ${ds.rowCount.toLocaleString('en-IN')}.`;
    return { localText, aiPrompt: '', needsAI: false, chips: makeChartChips(matchedSyms, true), matchedSymbols: [] };
  }

  // G) Exact single-symbol card (1 row found -> show EVERY column!)
  if (matchedSyms.length >= 1 && indices.length === 1 && !wantsGroup) {
    const sym = ds.symCol !== -1 ? cleanCsvSym(ds.rows[indices[0]][ds.symCol]) : matchedSyms[0];
    const header = `🔎 ${sym} (${ds.name}):`;
    const localText = `${header}\n${formatFullRowCard(ds, indices[0])}`;
    const aiPrompt = `Answer strictly from this CSV row (${ds.name}):\n${localText}\nQuestion: ${q}\nReply concisely in simple Hindi/English plain text (no ** or \`):`;
    return { localText, aiPrompt, needsAI: wantsAIReason, chips: makeChartChips([sym], true), matchedSymbols: [sym] };
  }

  // H) Group by / value breakdown
  if (wantsGroup) {
    const colCandidates = [
      resolveCol(ds, q, false),
      ds.resultCol,
      ds.exitReasonCol,
      ds.ctcHitCol,
      ds.symCol,
    ].filter((c, i, a) => c !== -1 && a.indexOf(c) === i);
    const gc = colCandidates.find(c => ds.types[c] !== 'number') ?? colCandidates[0] ?? -1;
    if (gc !== -1) {
      const counts = new Map<string, number>();
      for (const ri of indices) {
        const val = ds.rows[ri][gc] || 'BLANK';
        counts.set(val, (counts.get(val) || 0) + 1);
      }
      const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      const localLines = [
        `📊 Group by ${ds.headers[gc]} (${indices.length.toLocaleString('en-IN')} rows from ${ds.name}):`,
        ...sorted.slice(0, limit).map(([k, v]) => `• ${k}: ${v.toLocaleString('en-IN')} (${((v / indices.length) * 100).toFixed(2)}%)`),
      ];
      if (sorted.length > limit) localLines.push(`… +${sorted.length - limit} aur values`);
      return {
        localText: localLines.join('\n'),
        aiPrompt: '',
        needsAI: false,
        chips: makeChartChips(matchedSyms, true),
        matchedSymbols: matchedSyms,
      };
    }
  }

  // I) Sort / Top N / Bottom N / Aggregation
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
    const dc = ds.dateCol;
    const asc = wantsOldest && !wantsNewest;
    indices.sort((a, b) => asc ? ds.rows[a][dc].localeCompare(ds.rows[b][dc]) : ds.rows[b][dc].localeCompare(ds.rows[a][dc]));
    sortDesc = `${ds.headers[dc]} (${asc ? 'oldest first' : 'newest first'})`;
  } else if (metricCol !== -1 && (wantsTop || wantsBottom || !ds.looksLikeTrades || matchedSyms.length === 0)) {
    const asc = wantsBottom && !wantsTop;
    indices = indices.slice().sort((a, b) => {
      const av = toCsvNum(ds.rows[a][metricCol]);
      const bv = toCsvNum(ds.rows[b][metricCol]);
      const na = Number.isNaN(av), nb = Number.isNaN(bv);
      if (na && nb) return 0;
      if (na) return 1;
      if (nb) return -1;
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
  const outLines: string[] = [
    `📊 ${ds.name} — ${indices.length.toLocaleString('en-IN')} / ${ds.rowCount.toLocaleString('en-IN')} rows matched${headBits.length ? ` (${headBits.join(' | ')})` : ''}`,
  ];

  // Auto trading summary for multi-row symbol or trades CSV
  if (ds.looksLikeTrades || matchedSyms.length > 0 || filters.length > 0) {
    outLines.push(...summarizeTradeSubset(ds, indices));
  }

  // Exact math if numeric column exists and user asked sum/avg/min/max/count
  if (metricCol !== -1 && (wantsSum || wantsAvg || wantsTop || wantsBottom || wantsCount || matchedSyms.length > 0 || filters.length > 0)) {
    const vals: number[] = [];
    let sum = 0, min = Infinity, max = -Infinity;
    for (const ri of indices) {
      const v = toCsvNum(ds.rows[ri][metricCol]);
      if (!Number.isNaN(v)) {
        vals.push(v);
        sum += v;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    if (vals.length > 0) {
      const avg = sum / vals.length;
      const med = csvMedian(vals);
      if (wantsSum || wantsAvg) {
        outLines.push(`${ds.headers[metricCol]} — Total: ${fmtCsvNum(sum)} | Avg: ${fmtCsvNum(avg)} | Median: ${fmtCsvNum(med)} | Min: ${fmtCsvNum(min)} | Max: ${fmtCsvNum(max)} (${vals.length} valid)`);
      } else {
        outLines.push(`${ds.headers[metricCol]} — Avg: ${fmtCsvNum(avg)} | Min: ${fmtCsvNum(min)} | Max: ${fmtCsvNum(max)}`);
      }
    }
  }

  const showRows = indices.slice(0, limit);
  if (sortDesc) outLines.push(`\nSorted by: ${sortDesc} | Showing ${showRows.length} of ${indices.length.toLocaleString('en-IN')}:`);
  else outLines.push(`\nShowing ${showRows.length} of ${indices.length.toLocaleString('en-IN')}:`);

  const shownSyms: string[] = [];
  showRows.forEach((ri, k) => {
    if (ds.symCol !== -1 && ds.rows[ri][ds.symCol]) shownSyms.push(ds.rows[ri][ds.symCol]);
    outLines.push(`${k + 1}. ${formatCompactRow(ds, ri)}`);
  });
  if (indices.length > showRows.length) {
    outLines.push(`… aur ${(indices.length - showRows.length).toLocaleString('en-IN')} rows (zyada dekhne ke liye "top 25" ya filter likho)`);
  }

  const localText = outLines.join('\n');
  const needsAI = wantsAIReason || (!wantsTop && !wantsBottom && !wantsSum && !wantsAvg && !wantsCount && !matchedSyms.length && !filters.length && q.split(/\s+/).length >= 4);

  // Build compact AI prompt well under server/server.mjs 12,000 char limit
  const compactSample = indices.slice(0, 20).map(ri => {
    const obj: Record<string, string> = {};
    for (let ci = 0; ci < Math.min(ds.headers.length, 10); ci++) {
      obj[ds.headers[ci]] = ds.rows[ri][ci];
    }
    return obj;
  });
  const aiPrompt = [
    `File: ${ds.name} (${ds.rowCount} rows, ${indices.length} matched)`,
    `Columns: ${ds.headers.join(', ')}`,
    `Computed exact summary:\n${localText.slice(0, 3000)}`,
    `Sample matched rows JSON:\n${JSON.stringify(compactSample).slice(0, 5200)}`,
    `User question: ${q}`,
    'Answer strictly using the exact CSV data above in simple Hindi/English hybrid plain text (no ** or `). Do not invent numbers.',
  ].join('\n').slice(0, 10500);

  return {
    localText,
    aiPrompt,
    needsAI,
    chips: makeChartChips(matchedSyms.length ? matchedSyms : shownSyms, !wantsOverview),
    matchedSymbols: matchedSyms.length ? matchedSyms : shownSyms,
  };
}

/* =========================
 * B: Live AI Screener Logic
 * ========================= */
export type ScreenItem = {
  symbol: string;
  date: string;
  o: number;
  h: number;
  l: number;
  c: number;
  prevClose: number;
  changePct: number;
  fromDayHighPct: number;
  nearDayHigh?: boolean;
  high3m?: number;
  drawdown3mPct?: number;
  brokePrevHigh: boolean;
  brokePrevLow: boolean;
  breakout20d: boolean;
  breakdown20d: boolean;
  patterns: string[];
};

export type ScreenPayload = {
  cached?: boolean;
  updatedAt?: string;
  window?: string;
  count: number;
  items: ScreenItem[];
};

export type BrainResult = {
  mode: 'screen' | 'chat';
  query: string;
  matched: ScreenItem[];
  totalCount: number;
  updatedAt: string;
  summary: string;
  promptForAI: string;
};

export type RespondOptions = {
  system?: string;
  user?: string;
  signal?: AbortSignal;
  refresh?: boolean;
  chatId?: string;
  onChunk?: (text: string) => void;
};

const STRICT_SCREEN_KEYWORDS = [
  'stocks', 'kitne', 'kaun', 'konsa', 'kaunsa', 'list', 'sector',
  'high', 'low', 'top', 'gainer', 'loser', 'breakout', 'breakdown',
  'hammer', 'doji', 'shooting', 'star', 'marubozu', 'green', 'red',
  'pattern', 'candle', 'screen', 'screener', 'scan', 'aaj', 'badha',
  'gir', 'gira', 'fall', 'drop', 'drawdown', 'friday', 'monday',
  'tuesday', 'wednesday', 'thursday', '%'
];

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
  if (SCREENER_FILTER_RE.test(q) || MARKET_WIDE_RE.test(q)) return true;
  if (STRICT_SCREEN_KEYWORDS.some(k => q.includes(k))) return true;
  return false;
}

export function filterScreenItems(
  items: ScreenItem[],
  query: string
): { label: string; rows: ScreenItem[] } {
  const q = query.toLowerCase();
  const wantsHammer = q.includes('hammer');
  const wantsDoji = q.includes('doji');
  const wantsStar = q.includes('shooting') || q.includes('star');
  const wantsMarubozu = q.includes('marubozu');
  const wantsBreakout = q.includes('breakout') || q.includes('20d') || q.includes('20 day');
  const wantsBreakdown = q.includes('breakdown');
  const wantsPrevHigh = q.includes('prev high') || q.includes('previous high') || q.includes('kal ka high');
  const wantsDayHigh = q.includes('high') || q.includes('apne high') || q.includes('day high') || q.includes('top');

  const pctMatch = /(\d+(?:\.\d+)?)\s*%/.exec(q);
  const pctVal = pctMatch ? Number(pctMatch[1]) : null;

  const patterns: string[] = [];
  if (wantsHammer) patterns.push('hammer');
  if (wantsDoji) patterns.push('doji');
  if (wantsStar) patterns.push('shootingStar');
  if (wantsMarubozu) patterns.push('marubozu');

  // If the user named a single specific stock present in the screener cache, return just that stock.
  const isMultiScreenAsk = /\b(kitne|kaun|konsa|kaunsa|top|gainers?|losers?|list|all\s+stocks|sab\s+stocks|sabhi|saare)\b|sector/i.test(q);
  if (!isMultiScreenAsk && !patterns.length) {
    const directMatches = items.filter(x => new RegExp(`\\b${escapeRe(x.symbol)}\\b`, 'i').test(query));
    if (directMatches.length === 1) {
      return { label: `Stock match (${directMatches[0].symbol})`, rows: directMatches };
    }
  }

  let rows = items.slice();
  let label = 'All screened stocks';

  if (patterns.length) {
    rows = rows.filter(x => patterns.some(p => x.patterns?.includes(p)));
    label = `Pattern match (${patterns.join(', ')})`;
  } else if (wantsBreakout) {
    rows = rows.filter(x => x.breakout20d);
    label = '20-day breakout';
  } else if (wantsBreakdown) {
    rows = rows.filter(x => x.breakdown20d);
    label = '20-day breakdown';
  } else if (pctVal !== null && (q.includes('gir') || q.includes('fall') || q.includes('drop') || q.includes('down'))) {
    const threshold = -Math.abs(pctVal);
    if (q.includes('high')) {
      rows = rows
        .filter(x => (typeof x.drawdown3mPct === 'number' ? x.drawdown3mPct : x.fromDayHighPct) <= threshold)
        .sort((a, b) => (a.drawdown3mPct ?? a.fromDayHighPct) - (b.drawdown3mPct ?? b.fromDayHighPct));
      label = `Down >= ${pctVal}% from 3m high`;
    } else {
      rows = rows
        .filter(x => x.changePct <= threshold)
        .sort((a, b) => a.changePct - b.changePct);
      label = `Daily drop >= ${pctVal}%`;
    }
  } else if (pctVal !== null && (q.includes('up') || q.includes('gain') || q.includes('badha') || q.includes('upar') || q.includes('green'))) {
    rows = rows
      .filter(x => x.changePct >= Math.abs(pctVal))
      .sort((a, b) => b.changePct - a.changePct);
    label = `Up >= ${pctVal}%`;
  } else if (wantsPrevHigh) {
    rows = rows.filter(x => x.brokePrevHigh);
    label = 'Broke previous high';
  } else if (wantsDayHigh) {
    const nearHigh = rows.filter(x => x.fromDayHighPct >= -0.5);
    rows = (nearHigh.length ? nearHigh : rows.filter(x => x.brokePrevHigh || x.changePct > 0))
      .sort((a, b) => b.fromDayHighPct - a.fromDayHighPct || b.changePct - a.changePct);
    label = nearHigh.length ? 'Near / at day high (within 0.5%)' : 'Positive / broke prev high';
  } else if (q.includes('loser') || q.includes('gir') || q.includes('down') || q.includes('red')) {
    rows = rows.filter(x => x.changePct < 0).sort((a, b) => a.changePct - b.changePct);
    label = 'Top losers';
  } else if (q.includes('gainer') || q.includes('up') || q.includes('green')) {
    rows = rows.filter(x => x.changePct > 0).sort((a, b) => b.changePct - a.changePct);
    label = 'Top gainers';
  } else {
    const sectorHit = SECTOR_RULES.find(([re]) => re.test(query));
    if (sectorHit) {
      const allowed = new Set(sectorHit[1]);
      rows = rows.filter(x => allowed.has(x.symbol.toUpperCase()));
      label = `Sector filter (${sectorHit[1].join(', ')})`;
    }
  }

  return { label, rows };
}

export async function fetchScreenData(refresh = false): Promise<ScreenPayload> {
  const res = await fetch(`/api/screen${refresh ? '?refresh=1' : ''}`, {
    headers: { 'x-legend-pro': '1' },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`Screener request failed (${res.status})`);
  return res.json();
}

export function formatPlainSummary(
  label: string,
  rows: ScreenItem[],
  updatedAt: string,
  totalCount: number
): string {
  if (!rows.length) {
    return `${label}: 0 stocks matched out of ${totalCount} (Updated: ${updatedAt}).`;
  }
  const top = rows.slice(0, 25).map(r => {
    const dd = typeof r.drawdown3mPct === 'number' ? `, 3mDD ${r.drawdown3mPct}%` : '';
    return `${r.symbol} (${r.c}, chg ${r.changePct}%, fromHigh ${r.fromDayHighPct}%${dd})`;
  });
  return `${label}: ${rows.length} stocks matched out of ${totalCount} (Session: ${rows[0].date}, Updated: ${updatedAt}). Stocks: ${top.join(', ')}.`;
}

export async function runBrainQuery(
  userQuery: string,
  options?: { refresh?: boolean }
): Promise<BrainResult> {
  const cleanQuery = userQuery.trim();
  const shouldScreen = isScreenerQuery(cleanQuery);

  if (!shouldScreen) {
    return {
      mode: 'chat',
      query: cleanQuery,
      matched: [],
      totalCount: 0,
      updatedAt: '',
      summary: cleanQuery,
      promptForAI: cleanQuery,
    };
  }

  const data = await fetchScreenData(Boolean(options?.refresh));
  const items = Array.isArray(data.items) ? data.items : [];
  items.forEach(r => { if (r?.symbol) lastScreenSymbols.add(r.symbol.toUpperCase()); });
  const { label, rows } = filterScreenItems(items, cleanQuery);
  const updatedAt = data.updatedAt || 'latest';
  const summary = formatPlainSummary(label, rows, updatedAt, items.length);

  const compactRows = rows.slice(0, 30).map(r => ({
    sym: r.symbol,
    dt: r.date,
    c: r.c,
    chg: r.changePct,
    fromHigh: r.fromDayHighPct,
    dd3m: r.drawdown3mPct,
    prevHi: r.brokePrevHigh,
    bo20: r.breakout20d,
    pat: r.patterns,
  }));

  const isUnfiltered = label === 'All screened stocks' && !ALL_STOCKS_RE.test(cleanQuery);

  const promptForAI = isUnfiltered
    ? [
        `User question: ${cleanQuery}`,
        `Note: Live screener cache currently has ${items.length} stocks (${items.map(r => r.symbol).join(', ')}). Do NOT dump all ${items.length} stocks or write "Matched stocks count: ${items.length}" if the user asked about a specific stock not listed here.`,
        `Data: ${JSON.stringify(compactRows)}`,
        'Reply in simple Hindi/English hybrid plain text (no ** or `). Answer directly and concisely.',
      ].join('\n')
    : [
        `User question: ${cleanQuery}`,
        `Filter: ${label} | Date: ${items[0]?.date || 'latest'} | Matched: ${rows.length}/${items.length}`,
        `Data: ${JSON.stringify(compactRows)}`,
        'Reply in simple Hindi/English hybrid plain text (no ** or `). Always list exact stock names and count first.',
      ].join('\n');

  return {
    mode: 'screen',
    query: cleanQuery,
    matched: rows,
    totalCount: items.length,
    updatedAt,
    summary: isUnfiltered
      ? `Screener mein abhi ${items.length} stocks cached hain.`
      : summary,
    promptForAI,
  };
}

async function streamAiText(
  systemPrompt: string,
  userPrompt: string,
  opts: RespondOptions,
  onDelta: (full: string) => void
): Promise<string | null> {
  try {
    const res = await fetch('/api/ai', {
      method: 'POST',
      signal: opts.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-legend-pro': '1',
      },
      body: JSON.stringify({
        system: systemPrompt,
        user: userPrompt,
      }),
    });
    if (!res.ok) return null;
    if (!res.body) {
      const raw = (await res.text()).trim();
      if (raw) onDelta(raw);
      return raw || null;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload);
          const delta = parsed?.choices?.[0]?.delta?.content ?? parsed?.text ?? '';
          if (delta) {
            fullText += delta;
            onDelta(fullText);
          }
        } catch {
          fullText += payload;
          onDelta(fullText);
        }
      }
    }
    return fullText.trim() || null;
  } catch {
    return null;
  }
}

export async function askAIScreener(query: string, opts: RespondOptions = {}): Promise<string> {
  const cleanQuery = String(query || '').trim();

  // C: Active CSV mode — exact local browser engine + optional AI explanation
  const activeCsv = opts.chatId ? getActiveChatCsv(opts.chatId) : null;
  if (activeCsv && !isExplicitLiveQuery(cleanQuery)) {
    const res = runCsvQuery(activeCsv, cleanQuery);
    opts.onChunk?.(res.localText + res.chips);
    if (!res.needsAI || !res.aiPrompt) {
      return res.localText + res.chips;
    }
    const csvSystem =
      'You are Legend Pro CSV analyst. Reply concisely in simple Hindi/English hybrid plain text without markdown symbols (no ** or `). Use only the exact CSV numbers provided; do not invent rows or values.';
    const aiText = await streamAiText(csvSystem, res.aiPrompt, opts, full => {
      opts.onChunk?.(`${res.localText}\n\nAI Insight:\n${full}${res.chips}`);
    });
    if (!aiText) return res.localText + res.chips;
    return `${res.localText}\n\nAI Insight:\n${aiText}${res.chips}`;
  }

  let finalUserPrompt = opts.user || cleanQuery;
  let fallbackSummary = '';
  let matchedChips = '';

  if (isScreenerQuery(cleanQuery)) {
    try {
      const brain = await runBrainQuery(cleanQuery, { refresh: opts.refresh });
      fallbackSummary = brain.summary;
      finalUserPrompt = brain.promptForAI;
      const showChips =
        brain.matched.length > 0 &&
        (brain.matched.length < brain.totalCount || ALL_STOCKS_RE.test(cleanQuery));
      if (showChips) {
        matchedChips = '\n' + brain.matched.slice(0, 8).map(r => `[[📈 ${r.symbol}|${r.symbol}]]`).join(' ');
      }
      opts.onChunk?.(fallbackSummary + matchedChips);
    } catch (err) {
      fallbackSummary = `Screener error: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  const systemPrompt =
    opts.system ||
    'You are Legend Pro assistant. Reply in simple Hindi/English hybrid plain text without markdown symbols. Always state count and exact stock names when filtered screener data is given; never dump all stocks when a specific stock is missing from the screener cache.';

  try {
    const res = await fetch('/api/ai', {
      method: 'POST',
      signal: opts.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-legend-pro': '1',
      },
      body: JSON.stringify({
        system: systemPrompt,
        user: finalUserPrompt,
      }),
    });

    if (!res.ok) return (fallbackSummary || `AI request failed (${res.status}).`) + matchedChips;
    if (!res.body) {
      const raw = (await res.text()) || fallbackSummary;
      const finalChips = matchedChips || extractMentionedStockChips(raw);
      const out = raw + finalChips;
      if (finalChips && !matchedChips) opts.onChunk?.(out);
      return out;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload);
          const delta = parsed?.choices?.[0]?.delta?.content ?? parsed?.text ?? '';
          if (delta) {
            fullText += delta;
            opts.onChunk?.(fullText + matchedChips);
          }
        } catch {
          fullText += payload;
          opts.onChunk?.(fullText + matchedChips);
        }
      }
    }

    const baseText = fullText.trim() || fallbackSummary;
    const finalChips = matchedChips || extractMentionedStockChips(baseText);
    const finalOutput = baseText + finalChips;
    if (finalChips && !matchedChips) opts.onChunk?.(finalOutput);
    return finalOutput;
  } catch (err) {
    if (fallbackSummary) return fallbackSummary + matchedChips;
    return `Error: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/* =========================
 * A: Original Local Charts & Pattern Brain
 * ========================= */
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
  const wordCount = t.split(/\s+/).filter(Boolean).length;

  if (HELP.test(t)) return make(context, { kind: 'help' });

  // Active CSV routing: keeps explicit chart/live/pattern commands working while sending CSV queries straight to CSV engine.
  const activeCsv = chatId ? getActiveChatCsv(chatId) : null;
  if (activeCsv) {
    const wantsExplicitChart =
      /^chart\s+/i.test(t) ||
      /\b(open\s+chart|show\s+chart|weekly\s+chart|daily\s+chart|monthly\s+chart|chart\s+kholo|chart\s+dikhao)\b/i.test(t) ||
      (/\bchart\b/i.test(t) && !/\b(csv|file|column|row|summary)\b/i.test(t));
    const wantsExplicitCsv = /\b(csv|file|column|columns|row|rows|header|headers|summary|total|sum|avg|average|min|max|top|bottom|filter|compare|vs|versus|missing|blank|duplicate|group|breakdown|kitne|kitna|count|detail|details|ctc|pnl|win|loss|trade|trades|return|flip|exit|reason)\b/i.test(t);
    const bareTickerNotInCsv =
      /^[A-Z][A-Z0-9&-]{1,19}$/.test(t) &&
      !CSV_SHORT_STOPWORDS.has(t) &&
      !activeCsv.uniqueSymbols.has(cleanCsvSym(t));

    if (!wantsExplicitChart && !isExplicitLiveQuery(t) && !(wantsPattern && !wantsExplicitCsv) && !bareTickerNotInCsv) {
      return make(context, { kind: 'text', text: '', askAI: t });
    }
  }

  if (RUN.test(t)) return has && context.symbol
    ? make(context, { kind: 'result', query: context })
    : make(context, { kind: 'text', text: has ? 'Kis stock par scan karun? Stock ka naam likhiye.' : 'Pehle pattern batayiye, jaise "3 red candles ke baad green candle".' });

  // Unlisted famous brand check (e.g. Parle-G biscuits)
  if (/\b(parle[\s-]*g|parle\s+products?)\b/i.test(t)) {
    return make(context, {
      kind: 'text',
      text: 'Parle-G (Parle Products Pvt. Ltd.) stock market me listed nahi hai. Dhyan rahe: BSE par jo **Parle Industries (`PARLEIND`, 532911)** dikhta hai, wo alag infra/recycling company hai — biscuit wali company nahi.',
    });
  }

  // Renamed brand alias check (e.g. Zomato/Blinkit -> ETERNAL)
  for (const [re, sym, note] of ALIASES) {
    if (re.test(t) && !wantsPattern) {
      const q = { ...onStock(context, sym, 'NSE', metas, explicitTf), years: explicitYears ?? context.years, pattern: undefined };
      return make(q, { kind: 'stock', query: q, text: note });
    }
  }

  const hits = findSymbols(t, known);
  const seenSyms = new Set<string>();
  const uniqueHits = hits.filter(h => {
    if (seenSyms.has(h.symbol)) return false;
    seenSyms.add(h.symbol);
    return true;
  });

  // Market-wide screener query (e.g. "Thursday ko konsa stock 2% up huwa tha") -> route to AI Screener
  if (MARKET_WIDE_RE.test(t) && uniqueHits.length === 0) {
    return make(context, { kind: 'text', text: '', askAI: t });
  }

  const cleaned = t.toLowerCase()
    .replace(/\b(nse|bse|stock|stocks|share|shares|chart|price|ohlc|ohlcv|history|data|weekly|daily|monthly|yearly|last|pichhle|pichle|year|years|yr|yrs|saal|ka|ki|ke|dikhao|batao|chahiye|de|do|show|all|sab|sara|sare|saare|limited|ltd|\d+)\b/g, '')
    .replace(/\s+/g, ' ').trim();

  // Multiple shares matched (e.g. "Adani" or "Tata ka share nikal do")
  if (
    uniqueHits.length > 1 &&
    !wantsPattern &&
    !isScreenerFilter &&
    !isChatQuestion &&
    (cleaned === hits[0].match || OPEN_STOCK_RE.test(t))
  ) {
    const list = uniqueHits.map(h => h.symbol).join(', ');
    return make(context, {
      kind: 'text',
      text: `${uniqueHits.length} shares mile:\n${list}\n\nInme se kisi ek ka naam/symbol likho (jaise "${uniqueHits[0].symbol} weekly chart").`,
    });
  }

  const sym = uniqueHits[0] ?? null;
  const bare = Boolean(sym && cleaned === sym.match);
  const ticker = /^[A-Z][A-Z0-9&-]{1,19}$/.test(t) && !RUN.test(t) && !(isScreenerFilter && !sym);
  const conversationalStock = Boolean(
    sym &&
    uniqueHits.length === 1 &&
    !wantsPattern &&
    !isScreenerFilter &&
    !isChatQuestion &&
    (bare || SHOW.test(t) || explicitTf || explicitYears || OPEN_STOCK_RE.test(t) || wordCount <= 10)
  );

  if ((bare || ticker || conversationalStock) && !wantsPattern) {
    const clearPattern =
      SHOW.test(t) ||
      Boolean(explicitTf) ||
      Boolean(explicitYears) ||
      (!bare && !ticker && OPEN_STOCK_RE.test(t));
    const q = {
      ...onStock(context, sym ? sym.symbol : t.replace(/-EQ$/, ''), sym?.exchange ?? context.exchange, metas, explicitTf),
      years: explicitYears ?? context.years,
      pattern: clearPattern ? undefined : context.pattern,
    };
    return make(q, { kind: 'stock', query: q });
  }

  // Direct stock + chart request (e.g. "INFY weekly chart last 5 years") — always opens fresh chart
  if (sym && !wantsPattern && (SHOW.test(t) || explicitTf || explicitYears)) {
    const q = {
      ...onStock(context, sym.symbol, sym.exchange ?? context.exchange, metas, explicitTf),
      years: explicitYears ?? context.years,
      pattern: undefined,
    };
    return make(q, { kind: 'stock', query: q });
  }

  const p = parseQuery(t, context, known);
  let q = p.query;
  if (explicitTf) q = { ...q, timeframe: explicitTf };
  if (explicitYears) q = { ...q, years: explicitYears };
  if (q.symbol !== context.symbol) q = onStock(q, q.symbol, q.exchange, metas, explicitTf);

  const notes = [...new Set(p.assumptions)];
  const warnings = looksLikePatternAttempt
    ? p.questions
    : p.questions.filter(w => !/measurable rules|Rule Builder/i.test(w));
  const changed = JSON.stringify(q.pattern) !== JSON.stringify(context.pattern);
  const understood = p.changes.length > 0;

  // Fallback: if parser found a stock symbol (or user repeated the active symbol) in a normal sentence, open it directly.
  const mentionedCtxSym = Boolean(
    context.symbol &&
    new RegExp(`\\b${escapeRe(context.symbol)}\\b`, 'i').test(t)
  );
  if (
    !wantsPattern &&
    !isScreenerFilter &&
    !isChatQuestion &&
    ((q.symbol && q.symbol !== context.symbol) || mentionedCtxSym) &&
    (SHOW.test(t) || OPEN_STOCK_RE.test(t) || wordCount <= 10)
  ) {
    const sq = { ...q, pattern: undefined };
    return make(sq, { kind: 'stock', query: sq, warnings: warnings.length ? warnings : undefined });
  }

  if (!understood) {
    if (SHOW.test(t) && q.symbol && !wantsPattern) return make({ ...q, pattern: undefined }, { kind: 'stock', query: { ...q, pattern: undefined } });
    return make(context, { kind: 'text', warnings: warnings.length ? warnings : undefined, askAI: t });
  }
  if (!q.pattern?.setup.length || (SHOW.test(t) && !wantsPattern)) {
    if (q.symbol) return make({ ...q, pattern: undefined }, { kind: 'stock', query: { ...q, pattern: undefined }, warnings: warnings.length ? warnings : undefined });
    return make(context, { kind: 'text', text: p.changes.join(' · ') + '. Ab stock ka naam ya pattern batayiye.', warnings: warnings.length ? warnings : undefined });
  }

  // A brand-new pattern is shown for confirmation first. Follow-ups on an already-run analysis run straight away.
  const modified = p.changes.some(c => c.startsWith('Changed'));
  if (!hasRun || (changed && !modified) || !q.symbol) return make(q, { kind: 'rules', query: q, notes, warnings, text: q.symbol ? undefined : 'Stock ka naam bhi batayiye.' });
  return make(q, { kind: 'result', query: q, notes, warnings });
}

export const titleFor = (q: Query, text: string) => q.symbol ? `${q.symbol} ${q.pattern ? '· ' + shortPattern(q.pattern) : '· ' + TF_LABEL[q.timeframe]}` : text.slice(0, 40);
