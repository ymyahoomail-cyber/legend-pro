import React, { useMemo, useState } from 'react';
import type { Candle } from '../types';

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

/** Exact Wilder ATR Supertrend calculation (same formula as TradingView ta.supertrend). */
function calcSupertrend(candles: Candle[], period: number, mult: number): STSummary | null {
  const p = Math.max(1, Math.round(period));
  const m = Math.max(0.1, mult);
  if (!candles || candles.length <= p) return null;

  const tr: number[] = new Array(candles.length);
  tr[0] = candles[0].h - candles[0].l;
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i], prevC = candles[i - 1].c;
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
      continue;
    }

    const prevC = candles[i - 1].c;
    finalUpper = (basicUpper < finalUpper || prevC > finalUpper) ? basicUpper : finalUpper;
    finalLower = (basicLower > finalLower || prevC < finalLower) ? basicLower : finalLower;

    const prevDir = dir;
    if (prevDir === 1 && c.c < finalLower) dir = -1;
    else if (prevDir === -1 && c.c > finalUpper) dir = 1;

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
    value,
    trend: dir === 1 ? 'BULLISH' : 'BEARISH',
    flips,
    lastFlipType,
    lastFlipDate,
    lastFlipPrice,
    sinceFlipPct,
  };
}

export function Chart({ candles, show, theme, symbol }: {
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
  const [exchange, setExchange] = useState<'NSE' | 'BSE'>('NSE');
  const [reloadKey, setReloadKey] = useState(0);
  const [mode, setMode] = useState<'local' | 'tv'>('local');
  const [tvFailed, setTvFailed] = useState(false);

  const showSt = show.st ?? stOn;
  const tvTheme = theme === 'light' ? 'light' : 'dark';
  const clean = symbol
    ? symbol.replace(/\.NS$/i, '').replace(/\.BO$/i, '').replace(/^NSE:/i, '').replace(/^BSE:/i, '').trim().toUpperCase()
    : 'RELIANCE';
  const tvSymbol = clean.includes(':') ? clean : `${exchange}:${clean}`;

  const stResult = useMemo(
    () => (showSt ? calcSupertrend(candles, stPeriod, stMult) : null),
    [candles, showSt, stPeriod, stMult]
  );

  const visibleCandles = useMemo(() => (candles || []).slice(-120), [candles]);
  const localChart = useMemo(() => {
    if (!visibleCandles.length) return null;
    const minL = Math.min(...visibleCandles.map(c => c.l));
    const maxH = Math.max(...visibleCandles.map(c => c.h));
    const span = Math.max(1e-6, maxH - minL);
    const w = 640;
    const h = 320;
    const pad = 16;
    const step = (w - pad * 2) / visibleCandles.length;
    const yOf = (p: number) => pad + (1 - (p - minL) / span) * (h - pad * 2);
    const bars = visibleCandles.map((c, i) => {
      const x = pad + i * step + step * 0.5;
      const bw = Math.max(2, step * 0.62);
      const up = c.c >= c.o;
      const color = up ? '#22c55e' : '#ef4444';
      return {
        key: `${c.t}-${i}`,
        x,
        bw,
        color,
        yH: yOf(c.h),
        yL: yOf(c.l),
        yO: yOf(c.o),
        yC: yOf(c.c),
      };
    });
    const stPts = stResult
      ? visibleCandles.map((c, i) => `${pad + i * step + step * 0.5},${yOf(stResult.value)}`).join(' ')
      : '';
    return { w, h, minL, maxH, bars, stPts };
  }, [visibleCandles, stResult]);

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
    saveimage: '0',
    toolbarbg: tvTheme === 'dark' ? '#131722' : '#f1f3f6',
  });

  const src = `https://s.tradingview.com/widgetembed/?${params.toString()}`;
  const externalUrl = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(tvSymbol)}`;

  const renderLocalChart = () => {
    if (!localChart) {
      return (
        <div
          style={{
            width: '100%',
            height: full ? '84vh' : 420,
            borderRadius: 10,
            background: tvTheme === 'dark' ? '#131722' : '#fff',
            border: '1px solid var(--line)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 12.5,
            opacity: 0.85,
          }}
        >
          {tvSymbol} · Local candles data not loaded yet
        </div>
      );
    }

    return (
      <div
        style={{
          width: '100%',
          height: full ? '84vh' : 420,
          borderRadius: 10,
          background: tvTheme === 'dark' ? '#131722' : '#fff',
          border: '1px solid var(--line)',
          padding: 8,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, opacity: 0.85 }}>
          <b>{tvSymbol} · Local Candles ({visibleCandles.length})</b>
          <span>H: ₹{localChart.maxH.toFixed(2)} · L: ₹{localChart.minL.toFixed(2)}</span>
        </div>
        <svg
          key={`${tvSymbol}-${reloadKey}`}
          viewBox={`0 0 ${localChart.w} ${localChart.h}`}
          style={{ width: '100%', height: '92%', display: 'block' }}
        >
          {localChart.bars.map(b => (
            <g key={b.key}>
              <line x1={b.x} x2={b.x} y1={b.yH} y2={b.yL} stroke={b.color} strokeWidth={1.2} />
              <rect
                x={b.x - b.bw / 2}
                y={Math.min(b.yO, b.yC)}
                width={b.bw}
                height={Math.max(2, Math.abs(b.yC - b.yO))}
                fill={b.color}
              />
            </g>
          ))}
          {showSt && localChart.stPts && (
            <polyline
              fill="none"
              stroke={stResult?.trend === 'BULLISH' ? '#22c55e' : '#ef4444'}
              strokeWidth={2}
              strokeDasharray="5 3"
              points={localChart.stPts}
            />
          )}
        </svg>
      </div>
    );
  };

  return (
    <div className={full ? 'chartbox full' : 'chartbox'}>
      {mode === 'local' || tvFailed ? (
        renderLocalChart()
      ) : (
        <iframe
          key={`${tvSymbol}-${tvTheme}-${reloadKey}`}
          src={src}
          title={`TradingView ${tvSymbol}`}
          loading="eager"
          allow="fullscreen"
          referrerPolicy="no-referrer-when-downgrade"
          onError={() => setTvFailed(true)}
          style={{ width: '100%', height: full ? '84vh' : 420, border: 'none', borderRadius: 10, background: tvTheme === 'dark' ? '#131722' : '#fff' }}
          allowFullScreen
        />
      )}
      <div className="chartbtns" style={{ flexWrap: 'wrap', gap: 6 }}>
        <button
          type="button"
          onClick={() => {
            setTvFailed(false);
            setMode(m => (m === 'local' ? 'tv' : 'local'));
          }}
        >
          {mode === 'local' ? 'TV Widget' : 'Local Chart'}
        </button>
        <button
          type="button"
          onClick={() => {
            setTvFailed(false);
            setExchange(ex => (ex === 'NSE' ? 'BSE' : 'NSE'));
          }}
          title="Switch between NSE and BSE chart"
        >
          {exchange === 'NSE' ? 'NSE → BSE' : 'BSE → NSE'}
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
        <button
          type="button"
          onClick={() => {
            setTvFailed(false);
            setReloadKey(k => k + 1);
          }}
        >
          ↻ Reload
        </button>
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
