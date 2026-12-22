/** Browser side of the Angel One integration. It only talks to our own server; no broker key or token exists here. */
import type { Candle, Exchange, Timeframe } from '../types';
import { nowIST, yearsBefore, toUTC, isoDate, dayMs } from '../core/time';
import { ohlcOk } from './validate';

export interface Status { server: boolean; unlocked?: boolean; configured?: boolean; connected?: boolean; marketData?: boolean; provider?: string; expiresAt?: number|null; client?: string|null; expired?: boolean; ai?: boolean }
export interface Instrument { token: string; symbol: string; name: string; exchange: Exchange }
export interface Tick { ltp: number; time: number; open?: number; high?: number; low?: number; prevClose?: number; volume?: number }
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try { res = await fetch(path, { credentials: 'same-origin', ...init, headers: { ...(init.method === 'POST' ? { 'x-legend-pro': '1', 'Content-Type': 'application/json' } : {}), ...init.headers } }); }
  catch (e) { if ((e as Error).name === 'AbortError') throw e; throw new Error('No connection to your server. Check the internet.'); }
  const j = await res.json().catch(() => null);
  if (!res.ok || !j) throw Object.assign(new Error(j?.error ?? `Server error ${res.status}`), { code: j?.code });
  return j as T;
}
/** server:false means the app is running as a static site (for example GitHub Pages) without the backend. */
export async function getStatus(): Promise<Status> {
  try { const s = await api<Status>('api/status'); return s.server ? s : { server: false }; }
  catch { return { server: false }; }
}
const searches = new Map<string, Promise<Instrument[]>>();
export function searchInstruments(q: string, signal?: AbortSignal): Promise<Instrument[]> {
  const k = q.trim().toUpperCase();
  let p = searches.get(k);
  if (!p) { p = api<{ items: Instrument[] }>('api/instruments?q=' + encodeURIComponent(k), { signal }).then(r => r.items); searches.set(k, p); p.catch(() => searches.delete(k)); }
  return p;
}
export function toCandles(raw: unknown[][]): Candle[] {
  return raw.map(r => {
    const t = String(r[0]);
    return { t: t.slice(11, 16) === '00:00' ? t.slice(0, 10) : t.slice(0, 16).replace('T', ' '), o: +(r[1] as number), h: +(r[2] as number), l: +(r[3] as number), c: +(r[4] as number), v: +(r[5] as number) };
  }).filter(ohlcOk);
}
/** 4h is built from 1h, weekly and monthly from daily. */
export const downloadBase = (tf: Timeframe): Timeframe => tf === '1w' || tf === '1M' ? '1d' : tf === '4h' ? '1h' : tf;
/** Only ask for what is missing when we already hold the older part. */
export function downloadRange(years: number|null, have: { first: string; last: string }|null, today = nowIST().slice(0, 10)): [string, string] {
  const want = years ? yearsBefore(today, years) : '2000-01-01';
  if (have && years && have.first.slice(0, 10) <= isoDate(toUTC(want) + 7 * dayMs)) return [isoDate(toUTC(have.last.slice(0, 10)) - dayMs), today];
  return [want, today];
}
const CACHE_PREFIX = 'legend_pro_c_';
const CACHE_TTL = 6 * 60 * 60 * 1000; // 6 hours for historical daily/weekly/monthly data
type CandleResult = { candles: Candle[]; truncated: boolean };
function readCache(key: string): CandleResult | null {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { ts: number; data: CandleResult };
    if (!saved || Date.now() - saved.ts > CACHE_TTL) { localStorage.removeItem(CACHE_PREFIX + key); return null; }
    return saved.data;
  } catch { return null; }
}
function writeCache(key: string, data: CandleResult) {
  try { localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ ts: Date.now(), data })); }
  catch { /* ignore storage quota or private-mode errors */ }
}
const running = new Map<string, Promise<CandleResult>>();
export function fetchCandles(ins: Instrument, tf: Timeframe, from: string, to: string, signal?: AbortSignal) {
  const url = `api/candles?exchange=${ins.exchange}&token=${ins.token}&tf=${tf}&from=${from}&to=${to}`;
  const cacheable = tf === '1d' || tf === '1w' || tf === '1M';
  if (cacheable) {
    const cached = readCache(url);
    if (cached && cached.candles.length) return Promise.resolve(cached);
  }
  let p = running.get(url); // identical requests share one call
  if (!p) {
    p = api<{ candles: unknown[][]; truncated: boolean }>(url, { signal })
      .then(r => {
        const res: CandleResult = { candles: toCandles(r.candles), truncated: r.truncated };
        if (cacheable && res.candles.length) writeCache(url, res);
        return res;
      })
      .finally(() => running.delete(url));
    running.set(url, p);
  }
  return p;
}
/** Live ticks. EventSource reconnects by itself; updates are delivered at most once per screen frame. */
export function openStream(ins: { exchange: Exchange; token: string }, onTick: (t: Tick) => void, onState: (s: string) => void): () => void {
  const es = new EventSource(`api/stream?exchange=${ins.exchange}&token=${ins.token}`);
  let latest: Tick|null = null, frame = 0;
  es.addEventListener('tick', e => { latest = JSON.parse((e as MessageEvent).data); frame ||= requestAnimationFrame(() => { frame = 0; if (latest) onTick(latest); }); });
  es.addEventListener('status', e => onState(JSON.parse((e as MessageEvent).data).state));
  es.onerror = () => onState(es.readyState === EventSource.CLOSED ? 'closed' : 'reconnecting');
  return () => { cancelAnimationFrame(frame); es.close(); };
}
/** Streams text from the optional server-side AI model (OpenAI-compatible SSE). */
export async function streamAI(system: string, user: string, onText: (all: string) => void, signal: AbortSignal): Promise<string> {
  const res = await fetch('api/ai', { method: 'POST', credentials: 'same-origin', signal, headers: { 'x-legend-pro': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ system, user }) });
  if (!res.ok || !res.body) throw new Error((await res.json().catch(() => null))?.error ?? 'AI request failed');
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buffer = '', all = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return all;
    buffer += dec.decode(value, { stream: true });
    const lines = buffer.split('\n'); buffer = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
      try { all += JSON.parse(line.slice(5)).choices?.[0]?.delta?.content ?? ''; onText(all); } catch { /* partial or comment line */ }
    }
  }
}
