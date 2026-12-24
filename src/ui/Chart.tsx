import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Candle } from '../types';
import { sma, ema, rsi, macd, bollinger } from '../core/indicators';

export interface Marker { index: number; kind: 'bullish'|'bearish'|'sideways'|null }
export interface Overlays { sma: boolean; ema: boolean; bb: boolean; rsi: boolean; macd: boolean; st?: boolean }

export const volText = (v: number) =>
  Number.isNaN(v) ? 'n/a' : v >= 1e7 ? (v / 1e7).toFixed(2) + ' Cr' : v >= 1e5 ? (v / 1e5).toFixed(2) + ' L' : String(v);

interface STSummary {
  value: number;
  trend: 'BULLISH' | 'BEARISH';
  flips: number;
  lastFlipType: 'BUY' | 'SELL' | null;
  lastFlipDate: string;
  lastFlipPrice: number;
  sinceFlipPct: number;
}

const readColors = () => {
  const c = getComputedStyle(document.documentElement);
  const v = (n: string) => c.getPropertyValue(n).trim();
  return {
    up: v('--up'),
    down: v('--down'),
    grid: v('--line'),
    text: v('--muted'),
    sma: '#d99a1e',
    ema: '#2f8cf0',
    bb: '#8f6cf0',
    side: v('--muted'),
    ink: v('--text'),
  };
};

const fmt = (v: number) => (v >= 1000 ? v.toFixed(1) : v.toFixed(2));

declare global {
  interface Window {
    TradingView?: {
      widget: new (config: Record<string, unknown>) => unknown;
    };
  }
}

/** Exact Wilder ATR Supertrend calculation (same formula as TradingView ta.supertrend). */
function calcSupertrend(candles: Candle[], period: number, mult: number): { line: number[]; dir: number[]; summary: STSummary | null } {
  const p = Math.max(1, Math.round(period));
  const m = Math.max(0.1, mult);
  const line = new Array<number>(candles.length).fill(NaN);
  const dirs = new Array<number>(candles.length).fill(0);
  if (!candles || candles.length <= p) return { line, dir: dirs, summary: null };

  const tr: number[] = new Array(candles.length);
  tr[0] = candles[0].h - candles[0].l;
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevC = candles[i - 1].c;
    tr[i] = Math.max(c.h - c.l, Math.abs(c.h - prevC), Math.abs(c.l - prevC));
  }

  let atr = 0;
  for (let i = 0; i < p; i++) atr += tr[i];
  atr /= p;

  let finalUpper = 0;
  let finalLower = 0;
  let dir: 1 | -1 = 1;
  let flips = 0;
  let lastFlipType: 'BUY' | 'SELL' | null = null;
  let lastFlipDate = '';
  let lastFlipPrice = 0;

  for (let i = p - 1; i < candles.length; i++) {
    if (i > p - 1) atr = (atr * (p - 1) + tr[i]) / p;
    const c = candles[i];
    const hl2 = (c.h + c.l) / 2;
    const basicUpper = hl2 + m * atr;
    const basicLower = hl2 - m * atr;

    if (i === p - 1) {
      finalUpper = basicUpper;
      finalLower = basicLower;
      dir = c.c >= hl2 ? 1 : -1;
      dirs[i] = dir;
      line[i] = dir === 1 ? finalLower : finalUpper;
      continue;
    }

    const prevC = candles[i - 1].c;
    finalUpper = (basicUpper < finalUpper || prevC > finalUpper) ? basicUpper : finalUpper;
    finalLower = (basicLower > finalLower || prevC < finalLower) ? basicLower : finalLower;

    const prevDir = dir;
    if (prevDir === 1 && c.c < finalLower) dir = -1;
    else if (prevDir === -1 && c.c > finalUpper) dir = 1;

    dirs[i] = dir;
    line[i] = dir === 1 ? finalLower : finalUpper;

    if (dir !== prevDir) {
      flips++;
      lastFlipType = dir === 1 ? 'BUY' : 'SELL';
      lastFlipDate = c.t;
      lastFlipPrice = c.c;
    }
  }

  const last = candles[candles.length - 1];
  const value = dir === 1 ? finalLower : finalUpper;
  const sinceFlipPct = lastFlipPrice > 0 ? ((last.c / lastFlipPrice) - 1) * 100 : 0;

  return {
    line,
    dir: dirs,
    summary: {
      value,
      trend: dir === 1 ? 'BULLISH' : 'BEARISH',
      flips,
      lastFlipType,
      lastFlipDate,
      lastFlipPrice,
      sinceFlipPct,
    },
  };
}

function loadTvScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.TradingView?.widget) {
      resolve();
      return;
    }
    const existing = document.querySelector('script[data-tv-script="1"]') as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('tv.js failed')), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://s3.tradingview.com/tv.js';
    script.async = true;
    script.dataset.tvScript = '1';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('tv.js failed'));
    document.head.appendChild(script);
  });
}

export function Chart({ candles, markers, show, focus, ltp, theme, symbol }: {
  candles: Candle[];
  markers: Marker[];
  show: Overlays;
  focus: { index: number; n: number } | null;
  ltp?: number;
  theme: string;
  symbol?: string;
}) {
  const [full, setFull] = useState(false);
  const [stOn, setStOn] = useState(true);
  const [stPeriod, setStPeriod] = useState(6);
  const [stMult, setStMult] = useState(1.5);
  const [exchange, setExchange] = useState<'BSE' | 'NSE'>('BSE');
  const [reloadKey, setReloadKey] = useState(0);
  const [tvMode, setTvMode] = useState<'embed' | 'script'>('embed');
  const [mode, setMode] = useState<'app' | 'tv'>('tv');
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState({ count: 80, end: candles.length });
  const [cross, setCross] = useState<{ i: number; y: number } | null>(null);
  const [size, setSize] = useState({ w: 360, h: 320 });
  const containerRef = useRef<HTMLDivElement | null>(null);
  const containerId = useMemo(() => `tv_chart_${Math.random().toString(36).slice(2, 9)}`, []);

  const showSt = (show.st ?? true) && stOn;
  const tvTheme = theme === 'light' ? 'light' : 'dark';
  const clean = symbol
    ? symbol.replace(/\.NS$/i, '').replace(/\.BO$/i, '').replace(/^NSE:/i, '').replace(/^BSE:/i, '').trim().toUpperCase()
    : 'RELIANCE';
  const tvSymbol = clean.includes(':') ? clean : `${exchange}:${clean}`;

  const st = useMemo(() => calcSupertrend(candles, stPeriod, stMult), [candles, stPeriod, stMult]);
  const stResult = showSt ? st.summary : null;
  const ind = useMemo(() => {
    const close = candles.map(c => c.c);
    return { sma: sma(close, 20), ema: ema(close, 50), bb: bollinger(close), rsi: rsi(close), macd: macd(close) };
  }, [candles]);

  const params = new URLSearchParams({
    symbol: tvSymbol,
    interval: 'D',
    timezone: 'Asia/Kolkata',
    theme: tvTheme,
    style: '1',
    locale: 'en',
    withdateranges: '1',
    hide_side_toolbar: '0',
    allow_symbol_change: '1',
    saveimage: '1',
    hidesidetoolbar: '0',
  });
  if (showSt) params.set('studies', 'STD;Supertrend');

  const embedSrc = `https://www.tradingview.com/widgetembed/?${params.toString()}`;
  const externalUrl = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(tvSymbol)}`;

  useEffect(() => {
    setView(v => ({ count: Math.min(v.count, Math.max(20, candles.length)), end: candles.length }));
    setCross(null);
  }, [candles]);

  useEffect(() => {
    if (focus) {
      setMode('app');
      setView(v => ({
        count: v.count,
        end: Math.min(candles.length, Math.max(v.count, focus.index + Math.floor(v.count / 2))),
      }));
      setCross({ i: focus.index, y: -1 });
    }
  }, [focus, candles.length]);

  useEffect(() => {
    if (mode !== 'app' || !wrap.current) return;
    const ro = new ResizeObserver(() => {
      if (wrap.current) {
        const r = wrap.current.getBoundingClientRect();
        setSize({ w: r.width, h: r.height });
      }
    });
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, [mode]);

  const clamp = (count: number, end: number) => {
    count = Math.max(15, Math.min(count, Math.max(15, candles.length), 1000));
    return { count, end: Math.max(Math.min(count, candles.length), Math.min(end, candles.length)) };
  };

  const axisW = 52;
  const plotW = Math.max(60, size.w - axisW);
  const safeCount = Math.max(1, view.count);
  const end = Math.min(candles.length, Math.round(view.end));
  const start = Math.max(0, Math.min(end - 1, Math.round(view.end - safeCount)));
  const step = plotW / safeCount;

  useEffect(() => {
    if (mode !== 'app' || !canvas.current || !candles.length) return;
    const frame = requestAnimationFrame(() => {
      const COL = readColors();
      const cv = canvas.current!;
      const dpr = window.devicePixelRatio || 1;
      const { w, h } = size;
      cv.width = w * dpr;
      cv.height = h * dpr;
      cv.style.width = w + 'px';
      cv.style.height = h + 'px';
      const g = cv.getContext('2d')!;
      g.scale(dpr, dpr);
      g.clearRect(0, 0, w, h);
      g.font = '10px system-ui';

      const extra = (show.rsi ? 1 : 0) + (show.macd ? 1 : 0);
      const axisH = 16;
      const paneH = extra ? Math.min(70, h * 0.18) : 0;
      const volH = h * 0.14;
      const priceH = h - axisH - volH - paneH * extra;
      const vis = candles.slice(start, end);
      if (!vis.length) return;
      const X = (i: number) => (i - start + 0.5) * step;

      let lo = Math.min(...vis.map(c => c.l));
      let hi = Math.max(...vis.map(c => c.h));
      if (show.bb) {
        for (let i = start; i < end; i++) {
          if (ind.bb.lower[i] < lo) lo = ind.bb.lower[i];
          if (ind.bb.upper[i] > hi) hi = ind.bb.upper[i];
        }
      }
      if (showSt) {
        for (let i = start; i < end; i++) {
          const v = st.line[i];
          if (!Number.isNaN(v)) {
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        }
      }
      const pad = (hi - lo || hi * 0.01) * 0.08;
      lo -= pad;
      hi += pad;
      const Y = (p: number) => ((hi - p) / (hi - lo)) * priceH;

      g.strokeStyle = COL.grid;
      g.fillStyle = COL.text;
      g.lineWidth = 1;
      for (let i = 0; i <= 4; i++) {
        const p = lo + ((hi - lo) * i) / 4;
        const y = Y(p);
        g.beginPath();
        g.moveTo(0, y);
        g.lineTo(plotW, y);
        g.stroke();
        g.fillText(fmt(p), plotW + 4, Math.max(9, Math.min(priceH - 2, y + 3)));
      }

      const bw = Math.max(1, step * 0.7);
      const vmax = Math.max(1, ...vis.map(c => c.v || 0));
      vis.forEach((c, k) => {
        const i = start + k;
        const x = X(i);
        const col = c.c >= c.o ? COL.up : COL.down;
        g.globalAlpha = c.provisional ? 0.4 : 1;
        g.strokeStyle = g.fillStyle = col;
        g.beginPath();
        g.moveTo(x, Y(c.h));
        g.lineTo(x, Y(c.l));
        g.stroke();
        g.fillRect(x - bw / 2, Y(Math.max(c.o, c.c)), bw, Math.max(1, Math.abs(Y(c.o) - Y(c.c))));
        g.globalAlpha = 0.45;
        const vh = ((c.v || 0) / vmax) * (volH - 6);
        g.fillRect(x - bw / 2, priceH + volH - vh, bw, vh);
        g.globalAlpha = 1;
      });

      const line = (s: number[], color: string, y: (v: number) => number) => {
        g.strokeStyle = color;
        g.beginPath();
        let pen = false;
        for (let i = start; i < end; i++) {
          if (Number.isNaN(s[i])) {
            pen = false;
            continue;
          }
          pen ? g.lineTo(X(i), y(s[i])) : g.moveTo(X(i), y(s[i]));
          pen = true;
        }
        g.stroke();
      };

      g.save();
      g.beginPath();
      g.rect(0, 0, plotW, priceH);
      g.clip();
      if (show.sma) line(ind.sma, COL.sma, Y);
      if (show.ema) line(ind.ema, COL.ema, Y);
      if (show.bb) {
        line(ind.bb.upper, COL.bb, Y);
        line(ind.bb.mid, COL.bb, Y);
        line(ind.bb.lower, COL.bb, Y);
      }
      if (showSt) {
        g.lineWidth = 1.6;
        for (let i = Math.max(start, 1); i < end; i++) {
          const v0 = st.line[i - 1];
          const v1 = st.line[i];
          const d1 = st.dir[i];
          const d0 = st.dir[i - 1];
          if (Number.isNaN(v0) || Number.isNaN(v1)) continue;
          g.strokeStyle = d1 === 1 ? COL.up : COL.down;
          if (d1 === d0) {
            g.beginPath();
            g.moveTo(X(i - 1), Y(v0));
            g.lineTo(X(i), Y(v1));
            g.stroke();
          }
        }
        g.lineWidth = 1;
      }
      for (const m of markers) {
        if (m.index >= start && m.index < end) {
          const x = X(m.index);
          const y = Math.min(priceH - 8, Y(candles[m.index].l) + 4);
          g.fillStyle = m.kind === 'bullish' ? COL.up : m.kind === 'bearish' ? COL.down : COL.side;
          g.beginPath();
          g.moveTo(x, y);
          g.lineTo(x - 5, y + 8);
          g.lineTo(x + 5, y + 8);
          g.fill();
        }
      }
      if (ltp !== undefined) {
        const y = Math.max(8, Math.min(priceH - 8, Y(ltp)));
        g.strokeStyle = COL.ema;
        g.setLineDash([2, 3]);
        g.beginPath();
        g.moveTo(0, y);
        g.lineTo(plotW, y);
        g.stroke();
        g.setLineDash([]);
      }
      g.restore();

      if (ltp !== undefined) {
        const y = Math.max(8, Math.min(priceH - 8, Y(ltp)));
        g.fillStyle = COL.ema;
        g.fillRect(plotW, y - 8, axisW, 15);
        g.fillStyle = '#fff';
        g.fillText(fmt(ltp), plotW + 4, y + 3);
      }

      let lx = 4;
      for (const [on, label, color] of [
        [show.sma, 'SMA 20', COL.sma],
        [show.ema, 'EMA 50', COL.ema],
        [show.bb, 'BB 20,2', COL.bb],
        [showSt, `ST ${stPeriod},${stMult}`, st.dir[Math.max(0, end - 1)] === 1 ? COL.up : COL.down],
      ] as [boolean, string, string][]) {
        if (on) {
          g.fillStyle = color;
          g.fillText(label, lx, 10);
          lx += g.measureText(label).width + 10;
        }
      }

      let top = priceH + volH;
      g.fillStyle = COL.text;
      g.fillText('Vol ' + volText(vmax), plotW + 2, priceH + 12);

      if (show.rsi) {
        const y = (v: number) => top + paneH - (v / 100) * (paneH - 4) - 2;
        g.strokeStyle = COL.grid;
        for (const v of [30, 70]) {
          g.beginPath();
          g.moveTo(0, y(v));
          g.lineTo(plotW, y(v));
          g.stroke();
          g.fillStyle = COL.text;
          g.fillText(String(v), plotW + 4, y(v) + 3);
        }
        line(ind.rsi, COL.bb, y);
        g.fillStyle = COL.text;
        g.fillText('RSI 14', 4, top + 10);
        top += paneH;
      }

      if (show.macd) {
        const m = ind.macd;
        let a = 1e-9;
        for (let i = start; i < end; i++) {
          a = Math.max(a, Math.abs(m.line[i]) || 0, Math.abs(m.signal[i]) || 0, Math.abs(m.hist[i]) || 0);
        }
        const mid = top + paneH / 2;
        const y = (v: number) => mid - (v / a) * (paneH / 2 - 3);
        for (let i = start; i < end; i++) {
          if (!Number.isNaN(m.hist[i])) {
            g.fillStyle = m.hist[i] >= 0 ? COL.up : COL.down;
            g.globalAlpha = 0.5;
            g.fillRect(X(i) - bw / 2, Math.min(mid, y(m.hist[i])), bw, Math.abs(y(m.hist[i]) - mid));
            g.globalAlpha = 1;
          }
        }
        line(m.line, COL.ema, y);
        line(m.signal, COL.sma, y);
        g.fillStyle = COL.text;
        g.fillText('MACD 12,26,9', 4, top + 10);
      }

      g.fillStyle = COL.text;
      const every = Math.max(1, Math.ceil(90 / step));
      for (let i = start; i < end; i += every) {
        g.fillText(
          candles[i].t.length > 10 ? candles[i].t.slice(5) : candles[i].t.slice(2),
          Math.max(0, Math.min(plotW - 62, X(i) - 25)),
          h - 4
        );
      }

      if (cross && cross.i >= start && cross.i < end) {
        g.strokeStyle = COL.text;
        g.setLineDash([4, 3]);
        g.beginPath();
        g.moveTo(X(cross.i), 0);
        g.lineTo(X(cross.i), h - axisH);
        if (cross.y >= 0) {
          g.moveTo(0, cross.y);
          g.lineTo(plotW, cross.y);
        }
        g.stroke();
        g.setLineDash([]);
        if (cross.y >= 0 && cross.y < priceH) {
          g.fillStyle = COL.ink;
          g.fillRect(plotW, cross.y - 8, axisW, 15);
          g.fillStyle = document.documentElement.dataset.theme === 'light' ? '#fff' : '#000';
          g.fillText(fmt(hi - (cross.y / priceH) * (hi - lo)), plotW + 4, cross.y + 3);
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [mode, candles, markers, show, showSt, st, view, cross, size, ind, ltp, theme, start, end, step, plotW, stPeriod, stMult]);

  const pts = useRef(new Map<number, { x: number; y: number }>());
  const g = useRef({ x: 0, y: 0, end: 0, count: 0, dist: 0, moved: false, crossMode: false, timer: 0 });
  const pos = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const crossAt = (p: { x: number; y: number }) =>
    setCross({ i: Math.max(start, Math.min(end - 1, start + Math.floor(p.x / step))), y: p.y });
  const down = (e: React.PointerEvent) => {
    canvas.current!.setPointerCapture(e.pointerId);
    const p = pos(e);
    pts.current.set(e.pointerId, p);
    clearTimeout(g.current.timer);
    const two = [...pts.current.values()];
    Object.assign(g.current, {
      x: p.x,
      y: p.y,
      end: view.end,
      count: view.count,
      moved: two.length > 1,
      crossMode: false,
      dist: two.length > 1 ? Math.abs(two[0].x - two[1].x) : 0,
    });
    if (two.length === 1) {
      g.current.timer = window.setTimeout(() => {
        if (!g.current.moved) {
          g.current.crossMode = true;
          crossAt(p);
        }
      }, 350);
    }
  };
  const move = (e: React.PointerEvent) => {
    const p = pos(e);
    if (!pts.current.has(e.pointerId)) {
      if (e.pointerType === 'mouse') crossAt(p);
      return;
    }
    pts.current.set(e.pointerId, p);
    const all = [...pts.current.values()];
    const s = g.current;
    if (all.length > 1) {
      const d = Math.abs(all[0].x - all[1].x);
      if (d > 10 && s.dist > 10) setView(clamp((s.count * s.dist) / d, s.end));
      return;
    }
    if (s.crossMode) return crossAt(p);
    if (Math.abs(p.x - s.x) > 6) s.moved = true;
    if (s.moved) setView(clamp(s.count, s.end - (p.x - s.x) / step));
  };
  const up = (e: React.PointerEvent) => {
    clearTimeout(g.current.timer);
    if (pts.current.size === 1 && !g.current.moved && !g.current.crossMode) crossAt(pos(e));
    pts.current.delete(e.pointerId);
    if (pts.current.size) g.current.moved = true;
  };
  const sel = candles[cross && cross.i < candles.length ? cross.i : candles.length - 1];
  const prev = candles[(cross && cross.i < candles.length ? cross.i : candles.length - 1) - 1];

  useEffect(() => {
    if (mode !== 'tv' || tvMode !== 'script') return;
    let active = true;
    const host = containerRef.current;
    if (!host) return;
    host.innerHTML = '';

    loadTvScript()
      .then(() => {
        if (!active || !containerRef.current || !window.TradingView?.widget) return;
        new window.TradingView.widget({
          container_id: containerId,
          autosize: true,
          symbol: tvSymbol,
          interval: 'D',
          timezone: 'Asia/Kolkata',
          theme: tvTheme,
          style: '1',
          locale: 'en',
          withdateranges: true,
          hide_side_toolbar: false,
          allow_symbol_change: true,
          save_image: false,
          studies: showSt ? ['STD;Supertrend'] : [],
        });
      })
      .catch(() => {});

    return () => {
      active = false;
      if (containerRef.current) containerRef.current.innerHTML = '';
    };
  }, [mode, tvMode, containerId, tvSymbol, tvTheme, showSt, reloadKey]);

  return (
    <div className={full ? 'chartbox full' : 'chartbox'}>
      {mode === 'app' ? (
        <>
          <div className="ohlc">
            {sel && (
              <>
                <b>{sel.t}{sel.provisional ? ' (incomplete)' : ''}</b>
                <span>O {fmt(sel.o)}</span>
                <span>H {fmt(sel.h)}</span>
                <span>L {fmt(sel.l)}</span>
                <span>C {fmt(sel.c)}</span>
                <span>V {volText(sel.v)}</span>
                {prev && (
                  <span className={sel.c >= prev.c ? 'up' : 'down'}>
                    {((sel.c / prev.c - 1) * 100).toFixed(2)}%
                  </span>
                )}
              </>
            )}
          </div>
          <div className="canvaswrap" ref={wrap}>
            <canvas
              ref={canvas}
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
              onWheel={e => setView(clamp(view.count * (e.deltaY > 0 ? 1.15 : 0.87), view.end))}
            />
          </div>
        </>
      ) : tvMode === 'script' ? (
        <div
          style={{
            width: '100%',
            height: full ? '84vh' : 420,
            borderRadius: 10,
            overflow: 'hidden',
            background: tvTheme === 'dark' ? '#131722' : '#fff',
          }}
        >
          <div id={containerId} ref={containerRef} style={{ width: '100%', height: '100%' }} />
        </div>
      ) : (
        <iframe
          key={`${tvSymbol}-${tvTheme}-${reloadKey}`}
          src={embedSrc}
          title={`TradingView ${tvSymbol}`}
          loading="eager"
          allow="fullscreen"
          referrerPolicy="no-referrer-when-downgrade"
          style={{ width: '100%', height: full ? '84vh' : 460, border: 'none', borderRadius: 10, background: tvTheme === 'dark' ? '#131722' : '#fff' }}
          allowFullScreen
        />
      )}
      <div className="chartbtns" style={{ flexWrap: 'wrap', gap: 6 }}>
        <button type="button" className={mode === 'app' ? 'on' : ''} onClick={() => setMode('app')}>App Chart</button>
        <button type="button" className={mode === 'tv' ? 'on' : ''} onClick={() => setMode('tv')}>TradingView</button>
        {mode === 'tv' && (
          <button
            type="button"
            onClick={() => setTvMode(m => (m === 'embed' ? 'script' : 'embed'))}
            title="Switch TradingView embed mode"
          >
            {tvMode === 'embed' ? 'TV Script' : 'TV Embed'}
          </button>
        )}
        <button
          type="button"
          onClick={() => setExchange(ex => (ex === 'BSE' ? 'NSE' : 'BSE'))}
          title="Switch between BSE and NSE chart"
        >
          {exchange === 'BSE' ? 'BSE → NSE' : 'NSE → BSE'}
        </button>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, padding: '2px 7px', border: '1px solid var(--line)', borderRadius: 6, cursor: 'pointer' }}>
          <input type="checkbox" checked={showSt} onChange={() => setStOn(!stOn)} />
          ST ({stPeriod},{stMult})
        </label>
        {showSt && (
          <>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, padding: '2px 6px', border: '1px solid var(--line)', borderRadius: 6 }}>
              P:
              <input
                type="number"
                min={1}
                max={100}
                step={1}
                value={stPeriod}
                onChange={e => setStPeriod(Math.max(1, Math.min(100, Number(e.target.value) || 6)))}
                style={{ width: 38, background: 'transparent', color: 'inherit', border: 'none', fontSize: 11.5, textAlign: 'center', minHeight: 24, padding: 0 }}
              />
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, padding: '2px 6px', border: '1px solid var(--line)', borderRadius: 6 }}>
              M:
              <input
                type="number"
                min={0.1}
                max={20}
                step={0.1}
                value={stMult}
                onChange={e => setStMult(Math.max(0.1, Math.min(20, Number(e.target.value) || 1.5)))}
                style={{ width: 42, background: 'transparent', color: 'inherit', border: 'none', fontSize: 11.5, textAlign: 'center', minHeight: 24, padding: 0 }}
              />
            </label>
          </>
        )}
        <button type="button" onClick={() => { setReloadKey(k => k + 1); setView({ count: 80, end: candles.length }); setCross(null); }}>↻ Reload</button>
        {mode === 'app' && (
          <>
            <button type="button" aria-label="Zoom in" onClick={() => setView(clamp(view.count * 0.7, view.end))}>＋ Zoom</button>
            <button type="button" aria-label="Zoom out" onClick={() => setView(clamp(view.count * 1.4, view.end))}>－ Zoom</button>
            <button type="button" aria-label="Scroll back" onClick={() => setView(clamp(view.count, view.end - view.count * 0.8))}>◀</button>
            <button type="button" aria-label="Scroll forward" onClick={() => setView(clamp(view.count, view.end + view.count * 0.8))}>▶</button>
          </>
        )}
        <a
          href={externalUrl}
          target="_blank"
          rel="noopener noreferrer"
          style={{ display: 'inline-flex', alignItems: 'center', fontSize: 11.5, padding: '4px 8px', border: '1px solid var(--line)', borderRadius: 6, color: 'inherit', textDecoration: 'none' }}
        >
          ↗ TradingView
        </a>
        <button type="button" onClick={() => { setFull(!full); full ? document.exitFullscreen?.().catch(() => {}) : document.documentElement.requestFullscreen?.().catch(() => {}); }}>
          {full ? '✕ Exit' : '⛶ Full'}
        </button>
      </div>
      {mode === 'tv' && exchange === 'NSE' && (
        <div className="note" style={{ marginTop: 6, fontSize: 11.5 }}>
          TradingView widgets may not carry NSE data. Use App Chart, try BSE, or open ↗ TradingView.
        </div>
      )}
      {showSt && stResult && (
        <div className="note" style={{ marginTop: 6, fontSize: 11.5, lineHeight: 1.45 }}>
          <b>ST ({stPeriod}, {stMult}):</b>{' '}
          <span style={{ color: stResult.trend === 'BULLISH' ? '#22c55e' : '#ef4444', fontWeight: 700 }}>
            {stResult.trend === 'BULLISH' ? '🟢 BULLISH' : '🔴 BEARISH'}
          </span>{' '}
          · Level: <b>₹{stResult.value.toFixed(2)}</b> · Flips: <b>{stResult.flips}</b>
          {stResult.lastFlipType && (
            <>
              {' '}· Last {stResult.lastFlipType}: <b>{stResult.lastFlipDate}</b> @ ₹{stResult.lastFlipPrice.toFixed(2)} ({stResult.sinceFlipPct >= 0 ? '+' : ''}{stResult.sinceFlipPct.toFixed(2)}%)
            </>
          )}
        </div>
      )}
    </div>
  );
}
