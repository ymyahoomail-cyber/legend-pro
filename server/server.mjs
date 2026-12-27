// Legend Pro — backend for Angel One SmartAPI. Node 22+, no npm packages.
// Secrets come from environment variables only. Broker tokens stay on this server.
import http from 'node:http';
import { createHmac, createHash, randomBytes, timingSafeEqual, createCipheriv, createDecipheriv } from 'node:crypto';
import { readFile, writeFile, rm, stat } from 'node:fs/promises';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const IST = 330 * 60000, DAY = 86400000;
const istString = ms => new Date(ms + IST).toISOString().slice(0, 16).replace('T', ' ');
/** Angel One sessions end at midnight IST. */
export const nextMidnightIST = (now = Date.now()) => (Math.floor((now + IST) / DAY) + 1) * DAY - IST;

export const INTERVALS = { '1m': ['ONE_MINUTE', 30], '3m': ['THREE_MINUTE', 60], '5m': ['FIVE_MINUTE', 100], '15m': ['FIFTEEN_MINUTE', 200], '30m': ['THIRTY_MINUTE', 200], '1h': ['ONE_HOUR', 400], '1d': ['ONE_DAY', 2000] };

/** SmartAPI WebSocket 2.0 packet (little endian, prices in paise). */
export function parseTick(buf) {
  const b = Buffer.from(buf);
  if (b.length < 51) return null;
  const n = o => Number(b.readBigInt64LE(o)), price = o => n(o) / 100;
  const end = b.indexOf(0, 2);
  const t = { mode: b[0], exchangeType: b[1], token: b.toString('utf8', 2, end < 0 || end > 27 ? 27 : end), time: n(35), ltp: price(43) };
  if (t.mode >= 2 && b.length >= 123) Object.assign(t, { volume: n(67), open: price(91), high: price(99), low: price(107), prevClose: price(115) });
  return t;
}

export function createApp(env = process.env) {
  const cfg = {
    apiKey: (env.ANGEL_API_KEY || '').trim(), clientCode: (env.ANGEL_CLIENT_CODE || '').trim().toUpperCase(), password: env.APP_PASSWORD || '',
    publicIp: (env.PUBLIC_IP || '').trim(), base: env.ANGEL_BASE || 'https://apiconnect.angelone.in', login: env.ANGEL_LOGIN || 'https://smartapi.angelone.in/publisher-login',
    ws: env.ANGEL_WS || 'wss://smartapisocket.angelone.in/smart-stream', master: env.ANGEL_MASTER || 'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json',
    llmUrl: (env.LLM_BASE_URL || '').trim().replace(/\/chat\/completions\/?$/, '').replace(/\/$/, ''),
    llmKey: (env.LLM_API_KEY || '').trim(),
    llmModel: (env.LLM_MODEL || '').trim(),
    geminiKey: (env.GEMINI_API_KEY || '').trim(),
    geminiModel: (env.GEMINI_MODEL || 'gemini-2.5-flash').trim(),
    groqKey: (env.GROQ_API_KEY || '').trim(),
    groqModel: (env.GROQ_MODEL || 'llama-3.1-8b-instant').trim(),
    tgToken: (env.TG_BOT_TOKEN || '9094352417:AAFRrmZSY5FaVjEcG7i2j6Q0Fhy9AM3dfX0').trim(),
    tgChatId: (env.TG_CHAT_ID || '7859587528').trim(),
    renderOrigin: (env.RENDER_ORIGIN || '').trim().replace(/\/$/, ''),
    appDir: env.APP_DIR || join(HERE, '..', 'dist'), sessionFile: env.SESSION_FILE || join(HERE, '.session.enc'), secure: env.INSECURE_COOKIE !== '1',
    gap: Number(env.REQUEST_GAP_MS ?? 400),
  };
  if (cfg.password.length < 12) throw new Error('APP_PASSWORD must be set and at least 12 characters.');
  const key = createHash('sha256').update('legend-pro|' + cfg.password + '|' + cfg.apiKey).digest();
  const configured = () => !!(cfg.apiKey && cfg.clientCode);
  const aiProviders = () => {
    const list = [];
    if (cfg.geminiKey) list.push({ name: 'Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', key: cfg.geminiKey, model: cfg.geminiModel });
    if (cfg.groqKey) list.push({ name: 'Groq', url: 'https://api.groq.com/openai/v1', key: cfg.groqKey, model: cfg.groqModel });
    if (cfg.llmUrl && cfg.llmKey && cfg.llmModel) list.push({ name: 'CustomLLM', url: cfg.llmUrl, key: cfg.llmKey, model: cfg.llmModel });
    return list;
  };
  const publicData = true;

  // ---- app login (HttpOnly cookie) ----
  const sign = s => createHmac('sha256', key).update(s).digest('base64url');
  const same = (a, b) => { const x = createHash('sha256').update(a).digest(), y = createHash('sha256').update(b).digest(); return timingSafeEqual(x, y); };
  const cookie = req => /(?:^|; )legend_pro=([^;]+)/.exec(req.headers.cookie || '')?.[1] || '';
  const unlocked = req => { const [exp, mac] = cookie(req).split('.'); return !!mac && Number(exp) > Date.now() && same(mac, sign(exp)); };
  const setCookie = (res, value, age) => res.setHeader('Set-Cookie', `legend_pro=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${cfg.secure ? '; Secure' : ''}`);
  let fails = [];

  // ---- broker session (encrypted at rest) ----
  let session = null, pendingUntil = 0;
  const seal = obj => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv), d = Buffer.concat([c.update(JSON.stringify(obj)), c.final()]); return Buffer.concat([iv, c.getAuthTag(), d]); };
  const unseal = b => { const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString()); };
  const ready = readFile(cfg.sessionFile).then(b => { session = unseal(b); }).catch(() => {});
  const save = () => session ? writeFile(cfg.sessionFile, seal(session), { mode: 0o600 }) : rm(cfg.sessionFile, { force: true });
  const active = () => session && session.expiresAt > Date.now() ? session : null;
  async function drop() { session = null; await save(); feed.close('disconnected'); }

  const headers = jwt => ({ 'Content-Type': 'application/json', Accept: 'application/json', 'X-UserType': 'USER', 'X-SourceID': 'WEB',
    'X-ClientLocalIP': '127.0.0.1', 'X-ClientPublicIP': cfg.publicIp || '127.0.0.1', 'X-MACAddress': '00:00:00:00:00:00', 'X-PrivateKey': cfg.apiKey, ...(jwt ? { Authorization: 'Bearer ' + jwt } : {}) });
  const fail = (status, message, code) => Object.assign(new Error(message), { status, code });

  let chain = Promise.resolve(), lastCall = 0;
  const queued = fn => { const p = chain.then(async () => { const wait = lastCall + cfg.gap - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait)); lastCall = Date.now(); return fn(); }); chain = p.catch(() => {}); return p; };

  async function angel(path, body, { retry = 2, signal } = {}) {
    if (!active()) throw fail(401, 'Angel One is not connected or the session expired. Connect again.', 'angel_expired');
    let res, json;
    try {
      res = await fetch(cfg.base + path, { method: body ? 'POST' : 'GET', headers: headers(session.jwt), body: body && JSON.stringify(body), signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]) });
      const text = await res.text();
      try { json = JSON.parse(text); } catch { json = { message: text.slice(0, 200) }; }
    } catch (e) {
      if (signal?.aborted) throw fail(499, 'Cancelled');
      if (retry > 0) { await new Promise(r => setTimeout(r, cfg.gap * 2)); return angel(path, body, { retry: retry - 1, signal }); }
      throw fail(502, 'Could not reach Angel One. Check the server\'s internet connection.');
    }
    const message = json.message || res.statusText, code = json.errorcode || json.errorCode || '';
    if (res.status === 429 || /exceeding access rate|too many requests/i.test(message) || code === 'AB1021') {
      if (retry > 0) { await new Promise(r => setTimeout(r, Math.max(cfg.gap * 4, 50))); return angel(path, body, { retry: retry - 1, signal }); }
      throw fail(429, 'Angel One rate limit reached. Wait a minute and try again.');
    }
    if (['AG8001', 'AG8002', 'AG8003', 'AB1010'].includes(code) || res.status === 401) { await drop(); throw fail(401, 'Angel One session expired. Connect again.', 'angel_expired'); }
    if (!res.ok || json.status === false) throw fail(502, `Angel One: ${message}${code ? ` (${code})` : ''}. If this mentions IP or access, check that the server's static IP is the one registered in your SmartAPI app.`);
    return json.data;
  }

  // ---- instruments (public master file, refreshed daily) ----
  let instruments = null, loadedAt = 0, loading = null;
  async function master() {
    if (instruments && Date.now() - loadedAt < DAY / 2) return instruments;
    loading ??= (async () => {
      const res = await fetch(cfg.master, { signal: AbortSignal.timeout(90000) });
      if (!res.ok) throw fail(502, 'Instrument list could not be downloaded from Angel One.');
      const out = [];
      for (const i of await res.json()) {
        const nse = i.exch_seg === 'NSE' && /-(EQ|BE)$/.test(i.symbol);
        const bse = i.exch_seg === 'BSE' && !i.instrumenttype;
        if (nse || bse) out.push({ token: String(i.token), exchange: i.exch_seg, symbol: i.symbol.replace(/-(EQ|BE)$/, ''), name: i.name });
      }
      instruments = out; loadedAt = Date.now(); return out;
    })().finally(() => { loading = null; });
    return loading;
  }
  async function search(q) {
    const s = q.trim().toUpperCase();
    if (s.length < 2) return [];
    const rank = i => i.symbol === s ? 0 : i.symbol.startsWith(s) ? 1 : i.symbol.includes(s) || i.name.toUpperCase().includes(s) ? 2 : 9;
    return (await master()).map(i => [rank(i), i]).filter(x => x[0] < 9).sort((a, b) => a[0] - b[0] || a[1].exchange.localeCompare(b[1].exchange) * -1).slice(0, 20).map(x => x[1]);
  }

  // ---- public market-data fallback (Yahoo Finance) ----
  async function publicSearch(q) {
    const term = String(q || '').trim();
    if (term.length < 2) return [];
    const url = 'https://query1.finance.yahoo.com/v1/finance/search?q=' + encodeURIComponent(term) + '&quotesCount=30&newsCount=0';
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 LegendPro/1.0' }, signal: AbortSignal.timeout(12000) });
    if (!res.ok) throw fail(res.status === 429 ? 429 : 502, `Public market search unavailable (${res.status}). Try again later or import a CSV.`);
    const data = await res.json();
    const quotes = (data.quotes || []).filter(x => x.quoteType === 'EQUITY' && /\.(NS|BO)$/.test(x.symbol || ''));
    const rank = x => {
      const symbol = String(x.symbol).replace(/\.(NS|BO)$/, '').toUpperCase();
      const t = term.toUpperCase();
      return symbol === t ? 0 : symbol.startsWith(t) ? 1 : `${x.shortname || ''} ${x.longname || ''}`.toUpperCase().includes(t) ? 2 : 3;
    };
    return quotes.sort((a,b) => rank(a)-rank(b)).slice(0,20).map(x => ({
      token: String(x.symbol), symbol: String(x.symbol).replace(/\.(NS|BO)$/, '').toUpperCase(),
      name: String(x.shortname || x.longname || x.symbol), exchange: String(x.symbol).endsWith('.BO') ? 'BSE' : 'NSE'
    }));
  }

  async function publicCandles(exchange, token, tf, from, to, signal) {
    if (!['NSE','BSE'].includes(exchange) || !/^[A-Z0-9.^_-]{1,32}\.(NS|BO)$/.test(token) || !/^\d{4}-\d\d-\d\d$/.test(from) || !/^\d{4}-\d\d-\d\d$/.test(to) || from > to) throw fail(400, 'Bad market history request.');
    if ((exchange === 'NSE' && !token.endsWith('.NS')) || (exchange === 'BSE' && !token.endsWith('.BO'))) throw fail(400, 'Exchange and symbol do not match.');
    const intervals = { '1m':'1m', '5m':'5m', '15m':'15m', '30m':'30m', '1h':'60m', '1d':'1d', '1wk':'1wk', '1mo':'1mo' };
    const interval = intervals[tf];
    if (!interval) throw fail(400, 'Unsupported timeframe.');
    const start = Math.floor(Date.parse(from + 'T00:00:00Z') / 1000);
    const end = Math.floor((Date.parse(to + 'T00:00:00Z') + DAY) / 1000);
    const now = Math.floor(Date.now() / 1000);
    const maxAge = interval === '1m' ? 6 * DAY / 1000 : ['5m','15m','30m'].includes(interval) ? 58 * DAY / 1000 : interval === '60m' ? 720 * DAY / 1000 : null;
    const effectiveStart = maxAge ? Math.max(start, now - maxAge) : start;
    const url = interval === '1d' && (now - start > 5 * 365 * DAY / 1000)
      ? `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(token)}?range=max&interval=1d&events=div%2Csplits`
      : `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(token)}?period1=${effectiveStart}&period2=${end}&interval=${interval}&events=div%2Csplits`;
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 LegendPro/1.0' }, signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]) });
    if (!res.ok) throw fail(res.status === 429 ? 429 : 502, `Yahoo Finance history unavailable (${res.status}). Try later or import a CSV.`);
    const payload = await res.json();
    const result = payload.chart?.result?.[0];
    if (payload.chart?.error || !result) throw fail(502, payload.chart?.error?.description || 'No historical data returned for this symbol.');
    const q = result.indicators?.quote?.[0] || {}, ts = result.timestamp || [];
    const out = [];
    for (let i=0;i<ts.length;i++) {
      const c = q.close?.[i];
      if (c == null || !Number.isFinite(Number(c))) continue;
      const ist = new Date((Number(ts[i]) + 19800) * 1000).toISOString().slice(0,16).replace('T',' ');
      out.push([ist, Number(q.open?.[i] ?? c), Number(q.high?.[i] ?? c), Number(q.low?.[i] ?? c), Number(c), Number(q.volume?.[i] ?? 0)]);
    }
    return { candles: out, truncated: maxAge ? effectiveStart > start : false, provider: 'Yahoo Finance (unofficial; delayed)' };
  }

  // ---- backtest viewer candles ----
  const BT_RANGE = { '5m': '60d', '15m': '60d', '1d': '5y', '1wk': '10y', '1mo': 'max' };
  const BT_ORIGINS = new Set([
    'https://ymyahoomail-cyber.github.io',
    'https://legend-pro.onrender.com',
    ...(cfg.renderOrigin ? [cfg.renderOrigin] : []),
  ]);
  const btCache = new Map();
  const btRate = new Map();
  const btCorsHeaders = req => {
    const origin = String(req.headers.origin || '');
    const local = origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:');
    const sameHost = !!req.headers.host && (origin === 'https://' + req.headers.host || origin === 'http://' + req.headers.host);
    const allow = (BT_ORIGINS.has(origin) || local || sameHost) ? origin : (cfg.renderOrigin || 'https://legend-pro.onrender.com');
    return {
      'Access-Control-Allow-Origin': allow,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
      'Cache-Control': 'no-store',
    };
  };
  const btAllowRate = req => {
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    const now = Date.now();
    const hits = (btRate.get(ip) || []).filter(t => now - t < 60000);
    if (hits.length >= 60) { btRate.set(ip, hits); return false; }
    hits.push(now);
    btRate.set(ip, hits);
    if (btRate.size > 500) btRate.delete(btRate.keys().next().value);
    return true;
  };
  async function fetchBacktestCandles(symbol, tf, force, signal) {
    const clean = String(symbol || '').trim().toUpperCase().replace(/\.NS$/i, '');
    const range = BT_RANGE[tf];
    if (!/^[A-Z0-9._&-]{1,25}$/.test(clean) || !range) throw fail(400, 'Invalid symbol or timeframe.');
    const isIntraday = tf === '5m' || tf === '15m';
    const cacheKey = `${clean}|${tf}`;
    const now = Date.now();
    const ttl = isIntraday ? 60000 : 5 * 60000;
    const hit = btCache.get(cacheKey);
    if (!force && hit && now - hit.at < ttl) return { ...hit.payload, cached: true };

    const ySym = encodeURIComponent(clean + '.NS');
    const hosts = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
    let lastStatus = 502, lastMsg = 'Yahoo Finance unavailable.';
    for (const host of hosts) {
      const url = `${host}/v8/finance/chart/${ySym}?interval=${tf}&range=${range}&events=div%2Csplits`;
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': ua, Accept: 'application/json' },
          signal: AbortSignal.any([AbortSignal.timeout(12000), ...(signal ? [signal] : [])]),
        });
        if (!res.ok) {
          lastStatus = res.status === 429 ? 429 : 502;
          lastMsg = `Yahoo Finance HTTP ${res.status}`;
          continue;
        }
        const json = await res.json();
        const r0 = json?.chart?.result?.[0];
        const ts = r0?.timestamp;
        const q = r0?.indicators?.quote?.[0];
        if (!r0 || !Array.isArray(ts) || !q) {
          lastStatus = 502;
          lastMsg = json?.chart?.error?.description || 'Empty Yahoo chart response.';
          continue;
        }
        const candles = [];
        for (let i = 0; i < ts.length; i++) {
          const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
          if (o == null || h == null || l == null || c == null) continue;
          const no = Number(o), nh = Number(h), nl = Number(l), nc = Number(c);
          if (!Number.isFinite(no) || !Number.isFinite(nh) || !Number.isFinite(nl) || !Number.isFinite(nc)) continue;
          const ist = new Date((Number(ts[i]) + 19800) * 1000).toISOString();
          candles.push({
            t: isIntraday ? ist.slice(0, 16).replace('T', ' ') : ist.slice(0, 10),
            o: no, h: nh, l: nl, c: nc, v: Number(q.volume?.[i] ?? 0) || 0,
          });
        }
        if (!candles.length) {
          lastStatus = 502;
          lastMsg = 'No valid candles returned.';
          continue;
        }
        const payload = { symbol: clean, tf, cached: false, provider: 'Yahoo Finance (via Render)', candles };
        if (btCache.size >= 300) btCache.delete(btCache.keys().next().value);
        btCache.set(cacheKey, { at: now, payload });
        return payload;
      } catch (e) {
        if (signal?.aborted) throw fail(499, 'Cancelled');
        lastStatus = 502;
        lastMsg = e?.name === 'TimeoutError' ? 'Yahoo timeout' : (e?.message || 'Yahoo fetch failed');
      }
    }
    throw fail(lastStatus, lastMsg);
  }

  // ---- live XAUUSD (GC=F) auto-fetch & #5 Rule scanner (5m / 1m) ----
  const xauCache = new Map();
  async function fetchXauusdLive(tf = '5m', force = false, signal) {
    const cleanTf = tf === '1m' ? '1m' : '5m';
    const range = cleanTf === '1m' ? '5d' : '60d';
    const cacheKey = `XAU|${cleanTf}`;
    const now = Date.now();
    const hit = xauCache.get(cacheKey);
    if (!force && hit && now - hit.at < 60000) return { ...hit.payload, cached: true };

    const hosts = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
    let lastStatus = 502, lastMsg = 'Gold live data unavailable.';
    for (const host of hosts) {
      const url = `${host}/v8/finance/chart/GC%3DF?interval=${cleanTf}&range=${range}&events=div%2Csplits`;
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': ua, Accept: 'application/json' },
          signal: AbortSignal.any([AbortSignal.timeout(12000), ...(signal ? [signal] : [])]),
        });
        if (!res.ok) { lastStatus = res.status === 429 ? 429 : 502; lastMsg = `Yahoo HTTP ${res.status}`; continue; }
        const json = await res.json();
        const r0 = json?.chart?.result?.[0];
        const ts = r0?.timestamp;
        const q = r0?.indicators?.quote?.[0];
        if (!r0 || !Array.isArray(ts) || !q) { lastStatus = 502; lastMsg = 'Empty gold response.'; continue; }

        const bars = [];
        for (let i = 0; i < ts.length; i++) {
          const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
          if (o == null || h == null || l == null || c == null) continue;
          const no = Number(o), nh = Number(h), nl = Number(l), nc = Number(c);
          if (!Number.isFinite(no) || !Number.isFinite(nh) || !Number.isFinite(nl) || !Number.isFinite(nc)) continue;
          bars.push({ ts: Number(ts[i]), dt: new Date(Number(ts[i]) * 1000), o: no, h: nh, l: nl, c: nc });
        }
        if (bars.length < 210) { lastStatus = 502; lastMsg = 'Not enough candles for EMA-200.'; continue; }

        const ema = (arr, span) => {
          const k = 2 / (span + 1), out = new Array(arr.length);
          out[0] = arr[0];
          for (let i = 1; i < arr.length; i++) out[i] = arr[i] * k + out[i - 1] * (1 - k);
          return out;
        };
        const closes = bars.map(b => b.c);
        const ema50 = ema(closes, 50);
        const ema200 = ema(closes, 200);

        let wins = 0, losses = 0, lastSignal = null;
        for (let i = 202; i < bars.length; i++) {
          const d = bars[i].dt;
          const dow = d.getUTCDay();
          if (dow === 0 || dow === 6 || d.getUTCHours() !== 10) continue;
          const rng = Math.max(bars[i].h - bars[i].l, 1e-6);
          const bodyPct = (Math.abs(bars[i].c - bars[i].o) / rng) * 100;
          if (bodyPct < 60) continue;
          let hi20 = -Infinity, lo20 = Infinity;
          for (let k = i - 20; k < i; k++) {
            if (bars[k].h > hi20) hi20 = bars[k].h;
            if (bars[k].l < lo20) lo20 = bars[k].l;
          }
          const isBuy = bars[i].c > hi20 && bars[i].c > ema50[i] && ema50[i] > ema200[i];
          const isSell = bars[i].c < lo20 && bars[i].c < ema50[i] && ema50[i] < ema200[i];
          if (!isBuy && !isSell) continue;

          const entry = bars[i].c;
          const risk = Math.max(rng, entry * 0.0005);
          const sl = isBuy ? entry - risk : entry + risk;
          const tgt = isBuy ? entry + risk * 0.50 : entry - risk * 0.50;
          let outcome = 'OPEN';
          for (let j = i + 1; j < Math.min(bars.length, i + 60); j++) {
            if (isBuy) {
              if (bars[j].h >= tgt) { wins++; outcome = 'WIN'; break; }
              if (bars[j].l <= sl) { losses++; outcome = 'SL'; break; }
            } else {
              if (bars[j].l <= tgt) { wins++; outcome = 'WIN'; break; }
              if (bars[j].h >= sl) { losses++; outcome = 'SL'; break; }
            }
          }
          lastSignal = {
            timeUTC: bars[i].dt.toISOString().slice(0, 16).replace('T', ' '),
            side: isBuy ? 'BUY' : 'SELL',
            entry: +entry.toFixed(2),
            sl: +sl.toFixed(2),
            target: +tgt.toFixed(2),
            bodyPct: +bodyPct.toFixed(1),
            outcome,
          };
        }

        const lastBar = bars[bars.length - 1];
        const total = wins + losses;
        const payload = {
          symbol: 'GC=F (Gold / XAUUSD proxy)',
          tf: cleanTf,
          range,
          candlesCount: bars.length,
          latestTimeUTC: lastBar.dt.toISOString().slice(0, 16).replace('T', ' '),
          latestPrice: +lastBar.c.toFixed(2),
          updatedAtIST: istString(now),
          recentTrades: total,
          wins,
          losses,
          winRate: total ? +((wins / total) * 100).toFixed(1) : 0,
          lastSignal,
          cached: false,
          provider: 'Yahoo Finance GC=F (auto-fetch)',
        };
        xauCache.set(cacheKey, { at: now, payload });
        return payload;
      } catch (e) {
        if (signal?.aborted) throw fail(499, 'Cancelled');
        lastStatus = 502;
        lastMsg = e?.name === 'TimeoutError' ? 'Timeout' : (e?.message || 'Fetch error');
      }
    }
    throw fail(lastStatus, lastMsg);
  }

  // ---- 24x7 HARDCORE DEEP-HISTORY MULTI-STRATEGY ENGINE (XAUUSD + BTCUSD + ETHUSD) ----
  // Depth: up to 30,000 candles cached incrementally | Strategies: A–F (unique tags for easy copy-paste)
  // Floor: Min 30 past trades AND 1:1 >= 70% | Priority: HIGHEST 1:1 accuracy wins first
  // Anti-Glitch: Closed Candle Entry | S/R Lock | 1 active trade/asset | NO BUY+SELL conflict | 30m Cooldown
  const ALERT_TIMEFRAMES = ['5m', '15m', '30m', '1h', '4h', '1d'];
  const MAX_HISTORY_PAGES = 30;
  const MIN_BACKTEST_TRADES = 30;
  const MIN_RR1_FLOOR_PCT = 70;
  const COOLDOWN_MS = 30 * 60000;
  const histCache = new Map();
  const tgSent = new Set();
  const activeTrades = [];
  const lastClosedAt = new Map();
  let tradeSerial = 0;

  const isWeekendIST = ms => {
    const day = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short' }).format(new Date(ms));
    return day === 'Sat' || day === 'Sun';
  };
  const calcEMA = (closes, len) => {
    const k = 2 / (len + 1), out = new Array(closes.length);
    out[0] = closes[0] || 0;
    for (let i = 1; i < closes.length; i++) out[i] = closes[i] * k + out[i - 1] * (1 - k);
    return out;
  };
  const calcRSI = (closes, len = 14) => {
    const out = new Array(closes.length).fill(50);
    let g = 0, l = 0;
    for (let i = 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      const up = Math.max(0, d), dn = Math.max(0, -d);
      if (i <= len) { g += up / len; l += dn / len; }
      else { g = (g * (len - 1) + up) / len; l = (l * (len - 1) + dn) / len; }
      out[i] = l === 0 ? 100 : 100 - (100 / (1 + g / l));
    }
    return out;
  };
  const calcATR = (bars, len = 14) => {
    const out = new Array(bars.length).fill(0);
    for (let i = 0; i < bars.length; i++) {
      const tr = i === 0 ? (bars[i].h - bars[i].l)
        : Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - bars[i - 1].c), Math.abs(bars[i].l - bars[i - 1].c));
      out[i] = i < len ? ((i === 0 ? tr : out[i - 1] + (tr - out[i - 1]) / (i + 1)))
        : (out[i - 1] * (len - 1) + tr) / len;
    }
    return out;
  };

  const nearSR = (bars, idx, side, atrVal) => {
    let hi = -Infinity, lo = Infinity;
    for (let k = Math.max(0, idx - 60); k < idx; k++) {
      if (bars[k].h > hi) hi = bars[k].h;
      if (bars[k].l < lo) lo = bars[k].l;
    }
    const price = bars[idx].c;
    const buf = atrVal * 0.40;
    if (side === 'BUY' && hi - price >= 0 && hi - price < buf) return true;
    if (side === 'SELL' && price - lo >= 0 && price - lo < buf) return true;
    return false;
  };

  const checkRule = (bars, k, ema9, ema20, ema50, rsi, key) => {
    const c = bars[k], p = bars[k - 1];
    const rng = Math.max(c.h - c.l, 1e-8);
    const bodyOk = Math.abs(c.c - c.o) / rng >= 0.35;
    if (key === 'A' && bodyOk && ema9[k] > ema20[k] && ema20[k] > ema50[k] && rsi[k] >= 50 && rsi[k] <= 70 && p.l <= ema20[k - 1] && c.c > ema20[k] && c.c > c.o) return 'BUY';
    if (key === 'B' && bodyOk && ema9[k] < ema20[k] && ema20[k] < ema50[k] && rsi[k] <= 50 && rsi[k] >= 30 && p.h >= ema20[k - 1] && c.c < ema20[k] && c.c < c.o) return 'SELL';
    if (key === 'C' && bodyOk && ema9[k] > ema20[k] && ema20[k] > ema50[k] && rsi[k] >= 52 && rsi[k] <= 72 && c.c > p.h) return 'BUY';
    if (key === 'D' && bodyOk && ema9[k] < ema20[k] && ema20[k] < ema50[k] && rsi[k] <= 48 && rsi[k] >= 28 && c.c < p.l) return 'SELL';
    if (key === 'E' && bodyOk && rsi[k - 1] < 38 && rsi[k] >= 38 && c.c > c.o) return 'BUY';
    if (key === 'F' && bodyOk && rsi[k - 1] > 62 && rsi[k] <= 62 && c.c < c.o) return 'SELL';
    return null;
  };

  const ruleMeta = (key, rVal, prevRVal) => ({
    A: { name: 'Strategy A — EMA Pullback Bounce (BUY)', logic: `EMA 9>20>50 + EMA20 Pullback Bounce + Strong Green Body + S/R Clear + RSI ${rVal}` },
    B: { name: 'Strategy B — EMA Pullback Rejection (SELL)', logic: `EMA 9<20<50 + EMA20 Pullback Rejection + Strong Red Body + S/R Clear + RSI ${rVal}` },
    C: { name: 'Strategy C — Prev High Breakout (BUY)', logic: `EMA Bullish Stack + Prev High Breakout + Strong Body + S/R Clear + RSI ${rVal}` },
    D: { name: 'Strategy D — Prev Low Breakdown (SELL)', logic: `EMA Bearish Stack + Prev Low Breakdown + Strong Body + S/R Clear + RSI ${rVal}` },
    E: { name: 'Strategy E — RSI Oversold Reversal (BUY)', logic: `RSI Oversold Reversal (${prevRVal}→${rVal}) + Strong Green Body + S/R Clear` },
    F: { name: 'Strategy F — RSI Overbought Reversal (SELL)', logic: `RSI Overbought Reversal (${prevRVal}→${rVal}) + Strong Red Body + S/R Clear` },
  })[key];

  const btRuleStats = (bars, ema9, ema20, ema50, rsi, atr, key, rr, slMult = 1.0) => {
    let wins = 0, total = 0;
    for (let k = 62; k < bars.length - 3; k++) {
      const side = checkRule(bars, k, ema9, ema20, ema50, rsi, key);
      if (!side) continue;
      if (nearSR(bars, k, side, atr[k])) continue;
      const entry = bars[k].c;
      const r = Math.max(atr[k], entry * 0.0004) * slMult;
      const tp = side === 'BUY' ? entry + r * rr : entry - r * rr;
      const sl = side === 'BUY' ? entry - r : entry + r;
      let outcome = null;
      for (let j = k + 1; j < bars.length; j++) {
        const b = bars[j];
        if (side === 'BUY') {
          if (b.l <= sl) { outcome = 0; break; }
          if (b.h >= tp) { outcome = 1; break; }
        } else {
          if (b.h >= sl) { outcome = 0; break; }
          if (b.l <= tp) { outcome = 1; break; }
        }
      }
      if (outcome !== null) { total++; wins += outcome; }
    }
    const pct = total ? (wins / total) * 100 : 0;
    return { wins, total, pct, text: total ? `${pct.toFixed(1)}% (${wins}/${total})` : 'No history' };
  };

  async function sendTG(text) {
    if (!cfg.tgToken || cfg.tgToken === 'APNA_BOT_TOKEN_YAHAN_DALO' || !cfg.tgChatId) return;
    try {
      await fetch(`https://api.telegram.org/bot${cfg.tgToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: cfg.tgChatId, text, parse_mode: 'HTML' }),
        signal: AbortSignal.timeout(8000),
      });
    } catch {}
  }

  async function fetchBinancePaged(pair, tf, pages = 1, endTs = null) {
    const out = [];
    let endTime = endTs ? String(endTs) : '';
    for (let p = 0; p < pages; p++) {
      let fetched = null;
      for (const h of ['https://data-api.binance.vision', 'https://api.binance.com']) {
        try {
          const url = `${h}/api/v3/klines?symbol=${pair}&interval=${tf}&limit=1000${endTime ? `&endTime=${endTime}` : ''}`;
          const res = await fetch(url, { signal: AbortSignal.timeout(9000) });
          if (!res.ok) continue;
          const rows = await res.json();
          if (Array.isArray(rows) && rows.length) { fetched = rows; break; }
        } catch {}
      }
      if (!fetched || !fetched.length) break;
      out.unshift(...fetched.map(r => ({ ts: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] })));
      endTime = String(fetched[0][0] - 1);
      if (fetched.length < 1000) break;
    }
    return out;
  }

  async function getLongestCandles(sym, tf) {
    const key = `${sym}_${tf}`;
    const pair = sym === 'XAUUSD' ? 'PAXGUSDT' : sym === 'BTCUSD' ? 'BTCUSDT' : 'ETHUSDT';
    let cached = histCache.get(key);
    if (!cached || cached.bars.length < 500) {
      let bars = await fetchBinancePaged(pair, tf, 3);
      if (sym === 'XAUUSD' && tf !== '1d') bars = bars.filter(x => !isWeekendIST(x.ts));
      cached = { bars, pagesLoaded: 3, done: bars.length < 2500 };
      if (bars.length >= 100) histCache.set(key, cached);
      return bars;
    }
    if (!cached.done && cached.pagesLoaded < MAX_HISTORY_PAGES && cached.bars.length) {
      const older = await fetchBinancePaged(pair, tf, 2, cached.bars[0].ts - 1);
      if (older && older.length) {
        const filtered = (sym === 'XAUUSD' && tf !== '1d') ? older.filter(x => !isWeekendIST(x.ts)) : older;
        cached.bars = [...filtered, ...cached.bars];
        cached.pagesLoaded += 2;
        if (older.length < 1500) cached.done = true;
      } else {
        cached.done = true;
      }
    }
    const latest = await fetchBinancePaged(pair, tf, 1);
    if (latest && latest.length) {
      const map = new Map(cached.bars.map(b => [b.ts, b]));
      for (const b of latest.slice(-15)) {
        if (sym === 'XAUUSD' && tf !== '1d' && isWeekendIST(b.ts)) continue;
        map.set(b.ts, b);
      }
      cached.bars = [...map.values()].sort((a, b) => a.ts - b.ts).slice(-30000);
    }
    return cached.bars;
  }

  async function checkActiveTrades(sym, tf, lastBar) {
    for (let idx = activeTrades.length - 1; idx >= 0; idx--) {
      const t = activeTrades[idx];
      if (t.sym !== sym || t.tf !== tf || lastBar.ts <= t.entryTs) continue;
      let hit = null;
      if (t.side === 'BUY') {
        if (lastBar.l <= t.sl) hit = 'SL';
        else if (lastBar.h >= t.tp1) hit = 'TARGET 1:1';
      } else {
        if (lastBar.h >= t.sl) hit = 'SL';
        else if (lastBar.l <= t.tp1) hit = 'TARGET 1:1';
      }
      if (!hit) continue;
      activeTrades.splice(idx, 1);
      lastClosedAt.set(sym, Date.now());
      const icon = hit === 'SL' ? '❌' : '✅';
      const label = hit === 'SL' ? 'SL HIT (STOP LOSS)' : 'TARGET HIT (SUCCESS)';
      const sideLabel = t.side === 'BUY' ? 'BUY / CALL' : 'SELL / PUT';
      const msg = `${icon} <b>${label} — Serial #${t.id}</b>\n`
        + `<b>Strategy:</b> ${t.strategy}\n`
        + `<b>Asset:</b> ${t.sym} (${t.tf.toUpperCase()}) · ${sideLabel}\n`
        + `<b>Entry:</b> $${t.entry.toFixed(2)}\n`
        + `<b>Exit:</b> $${(hit === 'SL' ? t.sl : t.tp1).toFixed(2)}\n`
        + `<b>Time:</b> ${istString(Date.now())} IST`;
      await sendTG(msg);
    }
  }

  let scanning = false;
  async function scanAllTelegram() {
    if (scanning || !cfg.tgToken || cfg.tgToken === 'APNA_BOT_TOKEN_YAHAN_DALO') return;
    scanning = true;
    try {
      const assets = isWeekendIST(Date.now()) ? ['BTCUSD', 'ETHUSD'] : ['XAUUSD', 'BTCUSD', 'ETHUSD'];
      const slMult = 1.0;

      for (const sym of assets) {
        const candidates = [];
        for (const tf of ALERT_TIMEFRAMES) {
          try {
            const bars = await getLongestCandles(sym, tf);
            if (!bars || bars.length < 150) continue;
            const liveBar = bars[bars.length - 1];
            const i = bars.length - 2; // Strictly CLOSED candle
            const closedBar = bars[i];

            await checkActiveTrades(sym, tf, liveBar);

            const hasOpenTrade = activeTrades.some(t => t.sym === sym);
            const inCooldown = Date.now() - (lastClosedAt.get(sym) || 0) < COOLDOWN_MS;
            if (hasOpenTrade || inCooldown) continue;

            const closes = bars.map(x => x.c);
            const ema9 = calcEMA(closes, 9), ema20 = calcEMA(closes, 20), ema50 = calcEMA(closes, 50);
            const rsi = calcRSI(closes, 14), atr = calcATR(bars, 14);
            const entry = closedBar.c;
            const risk = Math.max(atr[i], entry * 0.0004) * slMult;
            const rVal = rsi[i].toFixed(1), prevRVal = rsi[i - 1].toFixed(1);

            for (const ruleKey of ['A', 'B', 'C', 'D', 'E', 'F']) {
              const side = checkRule(bars, i, ema9, ema20, ema50, rsi, ruleKey);
              if (!side) continue;
              if (nearSR(bars, i, side, atr[i])) continue;

              const alertId = `${sym}_${tf}_${ruleKey}_${closedBar.ts}`;
              if (tgSent.has(alertId)) continue;

              const st1 = btRuleStats(bars, ema9, ema20, ema50, rsi, atr, ruleKey, 1.0, slMult);
              const st05 = btRuleStats(bars, ema9, ema20, ema50, rsi, atr, ruleKey, 0.5, slMult);
              const total = st1.total;

              // Floor: Min 30 past trades AND 1:1 >= 70%
              if (total < MIN_BACKTEST_TRADES || st1.pct < MIN_RR1_FLOOR_PCT) continue;

              candidates.push({ sym, tf, ruleKey, side, alertId, closedBar, entry, risk, st1, st05, total, rVal, prevRVal, barsCount: bars.length });
            }
          } catch {}
        }

        // Priority: Pick ONLY the SINGLE HIGHEST 1:1 accuracy setup (tie-break: 1:0.50 %, then total trades)
        if (candidates.length > 0 && !activeTrades.some(t => t.sym === sym)) {
          candidates.sort((a, b) => (b.st1.pct - a.st1.pct) || (b.st05.pct - a.st05.pct) || (b.total - a.total));
          const p = candidates[0];
          const meta = ruleMeta(p.ruleKey, p.rVal, p.prevRVal);
          tgSent.add(p.alertId);
          if (tgSent.size > 1000) tgSent.delete(tgSent.values().next().value);

          tradeSerial++;
          const serial = tradeSerial;
          const sl = p.side === 'BUY' ? p.entry - p.risk : p.entry + p.risk;
          const tp05 = p.side === 'BUY' ? p.entry + p.risk * 0.5 : p.entry - p.risk * 0.5;
          const tp1 = p.side === 'BUY' ? p.entry + p.risk : p.entry - p.risk;
          activeTrades.push({ id: serial, sym: p.sym, tf: p.tf, side: p.side, strategy: meta.name, entry: p.entry, sl, tp05, tp1, entryTs: p.closedBar.ts });

          const icon = p.side === 'BUY' ? '🟢' : '🔴';
          const sideLabel = p.side === 'BUY' ? 'BUY / CALL' : 'SELL / PUT';
          const msg = `${icon} <b>Serial #${serial} | ${sideLabel} — ${p.sym} (${p.tf.toUpperCase()})</b>\n`
            + `<b>Strategy:</b> ${meta.name}\n`
            + `<b>Entry (Closed Candle):</b> $${p.entry.toFixed(2)}\n`
            + `<b>SL:</b> $${sl.toFixed(2)}\n`
            + `<b>Target (1:0.50):</b> $${tp05.toFixed(2)} | <b>Accuracy:</b> ${p.st05.text}\n`
            + `<b>Target (1:1):</b> $${tp1.toFixed(2)} | <b>Accuracy:</b> ${p.st1.text}\n`
            + `<b>Backtest Depth:</b> ${p.barsCount.toLocaleString('en-IN')} candles\n`
            + `<b>Logic:</b> ${meta.logic}\n`
            + `<b>Time:</b> ${istString(p.closedBar.ts)} IST`;
          await sendTG(msg);
        }
      }
    } finally {
      scanning = false;
    }
  }
  const tgTimer = setInterval(() => { scanAllTelegram().catch(() => {}); }, 60000);
  tgTimer.unref?.();
  setTimeout(() => { scanAllTelegram().catch(() => {}); }, 5000).unref?.();

  // ---- history ----
  async function candles(exchange, token, tf, from, to, signal) {
    const spec = INTERVALS[tf];
    if (!spec || !['NSE', 'BSE'].includes(exchange) || !/^\d{1,10}$/.test(token) || !/^\d{4}-\d\d-\d\d$/.test(from) || !/^\d{4}-\d\d-\d\d$/.test(to) || from > to) throw fail(400, 'Bad history request.');
    const [interval, span] = spec, rows = new Map();
    const start = Date.parse(from + 'T00:00:00Z');
    let end = Date.parse(to + 'T00:00:00Z'), empty = 0, requests = 0;
    const fmt = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
    let until = fmt(end + (15 * 60 + 30) * 60000);
    while (end >= start && requests < 120) {
      const a = Math.max(start, end - (span - 1) * DAY);
      const data = await queued(() => angel('/rest/secure/angelbroking/historical/v1/getCandleData', { exchange, symboltoken: token, interval, fromdate: fmt(a + (9 * 60) * 60000), todate: until }, { signal })) || [];
      requests++;
      let first = null;
      for (const r of data) { const t = String(r[0]); first ??= t; rows.set(t, r.slice(0, 6)); }
      if (data.length >= 500 && first && Date.parse(first.slice(0, 10) + 'T00:00:00Z') > a + 5 * DAY) {
        const prevEnd = Date.parse(first.slice(0, 16) + ':00Z') - 60000;
        end = Date.parse(first.slice(0, 10) + 'T00:00:00Z'); until = fmt(prevEnd); continue;
      }
      empty = data.length ? 0 : empty + 1;
      if (empty >= 2) break;
      end = a - DAY; until = fmt(end + (15 * 60 + 30) * 60000);
    }
    return { candles: [...rows.keys()].sort().map(k => rows.get(k)), truncated: requests >= 120 };
  }

  // ---- live feed ----
  const feed = {
    ws: null, clients: new Set(), ping: null, retry: null, delay: 1000, lastPong: 0, state: 'idle',
    send(c, event, data) { c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); },
    status(state) { this.state = state; for (const c of this.clients) this.send(c, 'status', { state }); },
    subscribe(action, c) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ correlationID: 'legend_pro', action, params: { mode: 2, tokenList: [{ exchangeType: c.exchange === 'BSE' ? 3 : 1, tokens: [c.token] }] } })); },
    add(c) { if (this.clients.size >= 10) return false; this.clients.add(c); if (this.ws?.readyState === 1) { this.subscribe(1, c); this.send(c, 'status', { state: 'connected' }); } else { this.send(c, 'status', { state: 'connecting' }); this.open(); } return true; },
    remove(c) { this.clients.delete(c); if (![...this.clients].some(x => x.token === c.token && x.exchange === c.exchange)) this.subscribe(0, c); if (!this.clients.size) this.close(); },
    open() {
      if (this.ws || !this.clients.size) return;
      clearTimeout(this.retry);
      if (!active()) return this.status('expired');
      const ws = this.ws = new WebSocket(cfg.ws, { headers: { Authorization: 'Bearer ' + session.jwt, 'x-api-key': cfg.apiKey, 'x-client-code': cfg.clientCode, 'x-feed-token': session.feed } });
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        this.delay = 1000; this.lastPong = Date.now();
        for (const c of this.clients) this.subscribe(1, c);
        this.status('connected');
        this.ping = setInterval(() => { if (Date.now() - this.lastPong > 35000) return ws.close(); try { ws.send('ping'); } catch {} }, 10000);
      };
      ws.onmessage = e => {
        this.lastPong = Date.now();
        if (typeof e.data === 'string') return;
        const t = parseTick(e.data);
        if (t) for (const c of this.clients) if (c.token === t.token && (c.exchange === 'BSE' ? 3 : 1) === t.exchangeType) this.send(c, 'tick', t);
      };
      ws.onerror = () => {};
      ws.onclose = () => {
        if (this.ws !== ws) return;
        clearInterval(this.ping); this.ws = null;
        if (!this.clients.size) return;
        this.status('reconnecting');
        this.retry = setTimeout(() => this.open(), this.delay);
        this.delay = Math.min(this.delay * 2, 30000);
      };
    },
    close(state) { clearInterval(this.ping); clearTimeout(this.retry); const ws = this.ws; this.ws = null; ws?.close(); if (state) this.status(state); },
  };

  // ---- HTTP ----
  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  const redirect = (res, to) => { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); res.end(); };
  const body = req => new Promise((ok, no) => { let s = ''; req.on('data', d => { s += d; if (s.length > 200000) { req.destroy(); no(fail(413, 'Too large')); } }); req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { no(fail(400, 'Bad JSON')); } }); });
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.csv': 'text/csv; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json' };
  async function serveStatic(res, path) {
    let rel = path === '/' ? '/index.html' : path;
    if (rel.endsWith('/')) rel += 'index.html';
    const file = normalize(rel);
    try {
      let full = join(cfg.appDir, file);
      const root = join(cfg.appDir, '/');
      if (!full.startsWith(root)) throw 0;
      let st = await stat(full);
      if (st.isDirectory()) {
        if (!path.endsWith('/')) {
          if (path.startsWith('//')) throw 0;
          return redirect(res, path + '/');
        }
        full = join(full, 'index.html');
        st = await stat(full);
      }
      if (!st.isFile()) throw 0;
      const ext = extname(full).toLowerCase();
      const isHashed = /-[A-Z0-9]{8}\.js$/.test(full);
      const isFresh = ext === '.html' || ext === '.csv' || ext === '.webmanifest' || /[\\/]sw\.js$/.test(full);
      const hdrs = {
        'Content-Type': TYPES[ext] || 'application/octet-stream',
        'Cache-Control': isHashed ? 'public, max-age=31536000, immutable' : (isFresh ? 'no-cache, must-revalidate' : 'no-cache'),
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'no-referrer',
      };
      if (isFresh) hdrs['Pragma'] = 'no-cache';
      res.writeHead(200, hdrs);
      res.end(await readFile(full));
    } catch { res.writeHead(404); res.end('Not found'); }
  }

  async function route(req, res) {
    await ready;
    const url = new URL(req.url, 'http://x'), path = url.pathname;
    if (!path.startsWith('/api/')) return serveStatic(res, path);
    if (path === '/api/xauusd-live') {
      const cors = btCorsHeaders(req);
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
      if (req.method !== 'GET') {
        res.writeHead(405, { 'Content-Type': 'application/json', ...cors });
        return res.end(JSON.stringify({ error: 'Method not allowed' }));
      }
      if (!btAllowRate(req)) {
        res.writeHead(429, { 'Content-Type': 'application/json', ...cors });
        return res.end(JSON.stringify({ error: 'Too many requests. Wait a minute.' }));
      }
      const abort = new AbortController();
      res.on('close', () => { if (!res.writableEnded) abort.abort(); });
      try {
        const data = await fetchXauusdLive(
          url.searchParams.get('tf') || '5m',
          url.searchParams.get('refresh') === '1',
          abort.signal
        );
        res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
        return res.end(JSON.stringify(data));
      } catch (e) {
        if (res.writableEnded || res.headersSent) return res.end();
        res.writeHead(e.status || 502, { 'Content-Type': 'application/json', ...cors });
        return res.end(JSON.stringify({ error: e.status ? e.message : 'XAUUSD live fetch error.' }));
      }
    }
    if (path === '/api/backtest-candles') {
      const cors = btCorsHeaders(req);
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
      if (req.method !== 'GET') {
        res.writeHead(405, { 'Content-Type': 'application/json', ...cors });
        return res.end(JSON.stringify({ error: 'Method not allowed' }));
      }
      if (!btAllowRate(req)) {
        res.writeHead(429, { 'Content-Type': 'application/json', ...cors });
        return res.end(JSON.stringify({ error: 'Too many requests. Wait a minute.' }));
      }
      const abort = new AbortController();
      res.on('close', () => { if (!res.writableEnded) abort.abort(); });
      try {
        const data = await fetchBacktestCandles(
          url.searchParams.get('symbol') || '',
          url.searchParams.get('tf') || '5m',
          url.searchParams.get('refresh') === '1',
          abort.signal
        );
        res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
        return res.end(JSON.stringify(data));
      } catch (e) {
        if (res.writableEnded || res.headersSent) return res.end();
        res.writeHead(e.status || 502, { 'Content-Type': 'application/json', ...cors });
        return res.end(JSON.stringify({ error: e.status ? e.message : 'Backtest candle fetch error.' }));
      }
    }
    if (req.method === 'POST' && req.headers['x-legend-pro'] !== '1' && req.headers['x-ashraf'] !== '1') throw fail(403, 'Blocked');

    if (path === '/api/status') {
      const u = unlocked(req), a = active();
      return json(res, 200, { server: true, unlocked: u, ...(u ? { configured: configured(), connected: !!a, marketData: publicData, provider: 'Yahoo Finance (unofficial)', expiresAt: a?.expiresAt ?? null, client: a?.client ?? null, expired: !!session && !a, ai: aiProviders().length > 0, feed: feed.state } : {}) });
    }
    if (path === '/api/unlock' && req.method === 'POST') {
      fails = fails.filter(t => Date.now() - t < 900000);
      if (fails.length >= 8) throw fail(429, 'Too many wrong attempts. Wait 15 minutes.');
      if (!same(String((await body(req)).password ?? ''), cfg.password)) { fails.push(Date.now()); throw fail(401, 'Wrong app password.'); }
      const exp = String(Date.now() + 30 * DAY);
      setCookie(res, `${exp}.${sign(exp)}`, 30 * 86400);
      return json(res, 200, { ok: true });
    }
    if (path === '/api/angel/callback') {
      const jwt = url.searchParams.get('auth_token'), feedToken = url.searchParams.get('feed_token');
      if (!unlocked(req) || Date.now() > pendingUntil) return redirect(res, '/#angel=not-started');
      pendingUntil = 0;
      if (!jwt || !feedToken) return redirect(res, '/#angel=failed');
      session = { jwt, feed: feedToken, expiresAt: nextMidnightIST(), client: '' };
      try {
        const profile = await angel('/rest/secure/angelbroking/user/v1/getProfile');
        const client = String(profile?.clientcode ?? '').toUpperCase();
        if (client !== cfg.clientCode) { await drop(); return redirect(res, '/#angel=wrong-account'); }
        session.client = client; feed.close(); await save(); feed.open();
        return redirect(res, '/#angel=connected');
      } catch { await drop(); return redirect(res, '/#angel=failed'); }
    }

    if (!unlocked(req)) throw fail(401, 'Enter your app password first.', 'locked');
    if (path === '/api/logout' && req.method === 'POST') { setCookie(res, '', 0); return json(res, 200, { ok: true }); }
    if (path === '/api/angel/login') {
      if (!configured()) throw fail(503, 'Server is missing ANGEL_API_KEY or ANGEL_CLIENT_CODE.');
      pendingUntil = Date.now() + 600000;
      return redirect(res, `${cfg.login}?api_key=${encodeURIComponent(cfg.apiKey)}&state=${randomBytes(12).toString('hex')}`);
    }
    if (path === '/api/angel/disconnect' && req.method === 'POST') {
      let remote = true;
      if (active()) await angel('/rest/secure/angelbroking/user/v1/logout', { clientcode: cfg.clientCode }, { retry: 0 }).catch(() => { remote = false; });
      await drop();
      return json(res, 200, { ok: true, remote });
    }
    if (path === '/api/instruments') return json(res, 200, { items: active() ? await search(url.searchParams.get('q') || '') : await publicSearch(url.searchParams.get('q') || '') });
    if (path === '/api/candles') {
      const abort = new AbortController();
      res.on('close', () => { if (!res.writableEnded) abort.abort(); });
      const g = k => url.searchParams.get(k) || '';
      return json(res, 200, active() ? await candles(g('exchange'), g('token'), g('tf'), g('from'), g('to'), abort.signal) : await publicCandles(g('exchange'), g('token'), g('tf'), g('from'), g('to'), abort.signal));
    }
    if (path === '/api/stream') {
      const exchange = url.searchParams.get('exchange'), token = url.searchParams.get('token');
      if (!['NSE', 'BSE'].includes(exchange) || !/^\d{1,10}$/.test(token || '')) throw fail(400, 'Bad stream request.');
      if (!active()) throw fail(401, 'Angel One is not connected.', 'angel_expired');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      const client = { res, exchange, token };
      if (!feed.add(client)) return res.end('event: status\ndata: {"state":"busy"}\n\n');
      const keep = setInterval(() => { if (!active()) { feed.send(client, 'status', { state: 'expired' }); res.end(); } else res.write(': keep\n\n'); }, 15000);
      res.on('close', () => { clearInterval(keep); feed.remove(client); });
      return;
    }
    if (path === '/api/ai' && req.method === 'POST') {
      const providers = aiProviders();
      if (!providers.length) throw fail(503, 'No AI model is configured on the server.');
      const { system, user } = await body(req);
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 50000);
      res.on('close', () => { clearTimeout(timer); abort.abort(); });
      let up = null, lastErr = 'All AI providers failed';
      for (const p of providers) {
        try {
          const r = await fetch(p.url + '/chat/completions', {
            method: 'POST',
            signal: abort.signal,
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + p.key },
            body: JSON.stringify({
              model: p.model,
              stream: true,
              temperature: 0.3,
              max_tokens: 2048,
              messages: [
                { role: 'system', content: String(system).slice(0, 6000) },
                { role: 'user', content: String(user).slice(0, 12000) },
              ],
            }),
          });
          if (r.ok && r.body) { up = r; break; }
          const errTxt = await r.text().catch(() => '');
          lastErr = `${p.name} ${r.status}: ${errTxt.slice(0, 180)}`;
          console.error('AI fallback skip:', lastErr);
        } catch (e) {
          lastErr = `${p.name}: ${e?.message || 'timeout'}`;
          console.error('AI fallback skip:', lastErr);
          if (abort.signal.aborted) break;
        }
      }
      if (!up || !up.body) {
        clearTimeout(timer);
        throw fail(502, `AI unavailable (${lastErr})`);
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      const reader = up.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) res.write(value);
        }
      } catch (e) {
        console.error('AI stream error:', e?.message || e);
      } finally {
        clearTimeout(timer);
        reader.releaseLock();
      }
      return res.end();
    }
    if (path === '/api/screen') {
      const WATCHLIST = [
        'RELIANCE','TCS','INFY','WIPRO','SBIN','HDFCBANK','ICICIBANK','AXISBANK','KOTAKBANK','INDUSINDBK',
        'PNB','BANKBARODA','YESBANK','ITC','LT','BHARTIARTL','HINDUNILVR','HCLTECH','TECHM','ONGC',
        'NTPC','POWERGRID','COALINDIA','IRCTC','IRFC','RVNL','TITAN','ASIANPAINT','SUNPHARMA','CIPLA',
        'DRREDDY','SRF','GRASIM','ULTRACEMCO','HINDALCO','ABCAPITAL','ABFRL','IDEA','ABSLAMC',
        'CESC','PCBL','SAREGAMA','FSL','KEC','CEATLTD','ZENSARTECH',
        'ADANIENT','ADANIGREEN','ADANIENSOL','ADANIPORTS','ADANIPOWER','ATGL','AMBUJACEM','ACC',
        'EICHERMOT','TATAMOTORS','M&M','MARUTI','BAJAJ-AUTO','HEROMOTOCO','TVSMOTOR',
        'TATASTEEL','TATAPOWER','TATACONSUM','TATACOMM','TRENT',
        'BAJFINANCE','BAJAJFINSV','JIOFIN','JSWSTEEL','VEDL','DMART','HAL','BEL'
      ];
      const force = url.searchParams.get('refresh') === '1';
      if (!globalThis.__screenCache) globalThis.__screenCache = { at: 0, items: [] };
      const cache = globalThis.__screenCache;
      if (!force && cache.items.length && Date.now() - cache.at < 10 * 60000) {
        return json(res, 200, { cached: true, updatedAt: istString(cache.at), window: '3mo_daily', count: cache.items.length, items: cache.items });
      }
      const fetchOne = async sym => {
        const ySym = encodeURIComponent(sym + '.NS');
        const u = `https://query1.finance.yahoo.com/v8/finance/chart/${ySym}?range=3mo&interval=1d`;
        try {
          const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 LegendPro/1.0' }, signal: AbortSignal.timeout(8000) });
          if (!r.ok) return null;
          const j = await r.json();
          const res0 = j.chart?.result?.[0];
          const q = res0?.indicators?.quote?.[0], ts = res0?.timestamp || [];
          if (!q || ts.length < 2) return null;
          const bars = [];
          for (let i = 0; i < ts.length; i++) {
            const c = q.close?.[i];
            if (c == null || !Number.isFinite(Number(c))) continue;
            bars.push({ t: new Date((Number(ts[i]) + 19800) * 1000).toISOString().slice(0, 10), o: Number(q.open?.[i] ?? c), h: Number(q.high?.[i] ?? c), l: Number(q.low?.[i] ?? c), c: Number(c), v: Number(q.volume?.[i] ?? 0) });
          }
          if (bars.length < 2) return null;
          const last = bars[bars.length - 1], prev = bars[bars.length - 2];
          const prev20 = bars.slice(-21, -1);
          const hi20 = Math.max(...prev20.map(b => b.h)), lo20 = Math.min(...prev20.map(b => b.l));
          const high3m = Math.max(...bars.map(b => b.h));
          const drawdown3mPct = high3m ? +(((last.c - high3m) / high3m) * 100).toFixed(2) : 0;
          const chg = prev.c ? +(((last.c - prev.c) / prev.c) * 100).toFixed(2) : 0;
          const fromDayHigh = last.h ? +(((last.c - last.h) / last.h) * 100).toFixed(2) : 0;
          const range = last.h - last.l, body = Math.abs(last.c - last.o);
          const upper = last.h - Math.max(last.o, last.c), lower = Math.min(last.o, last.c) - last.l;
          const patterns = [];
          if (last.c > last.o) patterns.push('green'); else if (last.c < last.o) patterns.push('red');
          if (range > 0) {
            if (body / range <= 0.1) patterns.push('doji');
            if (body > 0 && lower >= 2 * body && upper <= 0.5 * body) patterns.push('hammer');
            if (body > 0 && upper >= 2 * body && lower <= 0.5 * body) patterns.push('shootingStar');
            if (body / range >= 0.85) patterns.push('marubozu');
          }
          return {
            symbol: sym, date: last.t, o: +last.o.toFixed(2), h: +last.h.toFixed(2), l: +last.l.toFixed(2), c: +last.c.toFixed(2),
            prevClose: +prev.c.toFixed(2), changePct: chg, fromDayHighPct: fromDayHigh, nearDayHigh: fromDayHigh >= -0.5,
            high3m: +high3m.toFixed(2), drawdown3mPct,
            brokePrevHigh: last.h > prev.h, brokePrevLow: last.l < prev.l,
            breakout20d: last.c > hi20, breakdown20d: last.c < lo20,
            patterns,
          };
        } catch { return null; }
      };
      const items = [];
      for (let i = 0; i < WATCHLIST.length; i += 8) {
        const batch = await Promise.all(WATCHLIST.slice(i, i + 8).map(fetchOne));
        for (const x of batch) if (x) items.push(x);
      }
      cache.at = Date.now(); cache.items = items;
      return json(res, 200, { cached: false, updatedAt: istString(cache.at), window: '3mo_daily', count: items.length, items });
    }
    throw fail(404, 'Unknown request');
  }

  const server = http.createServer((req, res) => route(req, res).catch(e => {
    if (res.headersSent) return res.end();
    json(res, e.status || 500, { error: e.status ? e.message : 'Server error', code: e.code });
  }));
  server.on('close', () => { clearInterval(tgTimer); feed.close(); });
  return { server, feed, expire: () => { if (session) session.expiresAt = Date.now() - 1; } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server } = createApp();
  const port = Number(process.env.PORT || 8080), host = process.env.HOST || '127.0.0.1';
  server.listen(port, host, () => console.log(`Legend Pro server on http://${host}:${port}`)); // request URLs are never logged
}
