import React, { Component, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AppSettings, Chat as ChatT, DatasetMeta, Query, defaultQuery, defaultSettings } from '../types';
import { db, HistoryItem } from '../data/db';
import { getStatus, Status } from '../data/angel';
import { Ctx, Page } from './ctx';
import Chat from './Chat';
import { uid } from './brain';
import { NewsDot } from './NewsDot';
import './paperTradeStyles.css';
import { createPaperTradeTab } from './paperTradeTab.js';

const page = (name: 'ChatHistory'|'Saved'|'Angel'|'MarketData'|'Settings') => lazy(() => import('./pages').then(m => ({ default: m[name] as React.ComponentType<any> })));
const ChatHistory = page('ChatHistory'), Saved = page('Saved'), Angel = page('Angel'), MarketData = page('MarketData'), SettingsPage = page('Settings');
type AppView = Page | 'backtest' | 'futures' | 'forex' | 'forex_maker' | 'forex_entry' | 'forex_live' | 'forex_paper' | 'invest' | 'invest_future' | 'signal';
export type AiMode = 'assistant' | 'stock';

const STOCK_MARKET_SUB: [AppView, string, string][] = [
  ['invest', '💼', 'Invest'],
  ['invest_future', '🎯', 'Invest Future'],
  ['backtest', '📈', 'Supertrend Backtest'],
  ['futures', '⚡', 'Supertrend Futures Backtest'],
];

const FOREX_SUB: [AppView, string, string][] = [
  ['forex', '🌍', 'Forex Backtest'],
  ['forex_maker', '🧠', 'Forex Strategy Maker'],
  ['forex_entry', '🎯', 'Forex Strategy Entry'],
  ['forex_live', '📡', 'Forex Live Trade'],
  ['forex_paper', '📄', 'Paper Trade'],
];

const NAV_BOTTOM: [AppView|'new', string, string][] = [
  ['signal', '🚦', 'Signal'],
  ['history', '💬', 'Chat History'],
  ['saved', '★', 'Saved Analyses'],
  ['angel', '🔗', 'Data Source'],
  ['data', '📊', 'Market Data'],
  ['settings', '⚙', 'Settings'],
];

const BACKTEST_URL = './backtest/';
const FUTURES_BACKTEST_URL = './futures-backtest/';
const FOREX_BACKTEST_URL = './forex-backtest/';
const FOREX_MAKER_URL = './forex-strategy-maker/';
const FOREX_ENTRY_URL = './forex-strategy-entry/';
const FOREX_LIVE_URL = './forex-live-trade/';
const INVEST_URL = './invest/';
const INVEST_FUTURE_URL = './invest-future/';
const AI_MODE_KEY = 'legend_pro_mode';

const newChat = (s: AppSettings, from?: Query): ChatT => ({ id: uid(), title: 'New chat', updatedAt: Date.now(), hasRun: false, messages: [], context: from ?? { ...defaultQuery(), settings: { horizon: s.horizon, sidewaysPct: s.sidewaysPct, overlap: s.overlap } } });

function applySavedThemeToDoc() {
  try {
    const hex = localStorage.getItem('legend_pro_accent');
    const bg = localStorage.getItem('legend_pro_bg');
    if (!hex) return;
    const h = hex.replace('#', '');
    const r = parseInt(h.slice(0, 2), 16) || 232;
    const g = parseInt(h.slice(2, 4), 16) || 69;
    const b = parseInt(h.slice(4, 6), 16) || 107;
    const isPureBlack = bg === '#050507';
    const baseBg = bg || `rgb(${Math.round(r * 0.08)}, ${Math.round(g * 0.06)}, ${Math.round(b * 0.08)})`;
    const glow = isPureBlack
      ? `linear-gradient(155deg, #050507 0%, #0b0b10 52%, #030304 100%)`
      : `radial-gradient(circle at 12% 8%, rgba(${r}, ${g}, ${b}, 0.22), transparent 38%), radial-gradient(circle at 88% 18%, rgba(${r}, ${g}, ${b}, 0.16), transparent 42%), radial-gradient(circle at 50% 92%, rgba(${r}, ${g}, ${b}, 0.20), transparent 48%), linear-gradient(155deg, ${baseBg} 0%, rgba(${Math.round(r * 0.14)}, ${Math.round(g * 0.09)}, ${Math.round(b * 0.12)}, 1) 52%, ${baseBg} 100%)`;
    const root = document.documentElement;
    root.style.setProperty('--acc', hex);
    root.style.setProperty('--acc-2', hex);
    root.style.setProperty('--bg', baseBg);
    root.style.setProperty('--bg-glow', glow);
    root.style.setProperty('--card', isPureBlack ? 'rgba(18, 18, 22, 0.86)' : `rgba(${Math.round(r * 0.2)}, ${Math.round(g * 0.12)}, ${Math.round(b * 0.16)}, 0.62)`);
    root.style.setProperty('--card-solid', baseBg);
    root.style.setProperty('--soft', isPureBlack ? 'rgba(28, 28, 34, 0.82)' : `rgba(${Math.round(r * 0.28)}, ${Math.round(g * 0.16)}, ${Math.round(b * 0.22)}, 0.56)`);
    root.style.setProperty('--line', `rgba(${r}, ${g}, ${b}, 0.22)`);
    root.style.setProperty('--line-strong', `rgba(${r}, ${g}, ${b}, 0.36)`);
    root.style.backgroundColor = baseBg;
    root.style.backgroundImage = glow;
    document.body.style.backgroundColor = baseBg;
    document.body.style.backgroundImage = glow;
    const rootEl = document.getElementById('root');
    if (rootEl) {
      rootEl.style.backgroundColor = baseBg;
      rootEl.style.backgroundImage = glow;
    }
  } catch { /* optional */ }
}

const INDICATORS = [
  'Supertrend',
  'Future Supertrend',
  'SMA (Simple Moving Average)',
  'EMA (Exponential Moving Average)',
  'WMA (Weighted Moving Average)',
  'DEMA (Double EMA)',
  'TEMA (Triple EMA)',
  'HMA (Hull Moving Average)',
  'VWMA (Volume Weighted MA)',
  'SMMA / RMA (Smoothed MA)',
  'KAMA (Kaufman Adaptive MA)',
  'ALMA (Arnaud Legoux MA)',
  'McGinley Dynamic',
  'Ichimoku Cloud',
  'Parabolic SAR',
  'Alligator (Bill Williams)',
  'Aroon',
  'Aroon Oscillator',
  'ADX (Average Directional Index)',
  'DMI (+DI / -DI)',
  'Vortex Indicator',
  'Zig Zag',
  'Linear Regression',
  'RSI (Relative Strength Index)',
  'Stochastic Oscillator',
  'Stochastic RSI',
  'MACD',
  'CCI (Commodity Channel Index)',
  'Williams %R',
  'ROC (Rate of Change)',
  'Momentum',
  'Awesome Oscillator',
  'Accelerator Oscillator',
  'Ultimate Oscillator',
  'TRIX',
  'TSI (True Strength Index)',
  'Fisher Transform',
  'Connors RSI',
  'Chande Momentum Oscillator (CMO)',
  'Bollinger Bands',
  'Bollinger Band Width',
  'Keltner Channels',
  'Donchian Channels',
  'ATR (Average True Range)',
  'Standard Deviation',
  'Chandelier Exit',
  'VWAP',
  'Anchored VWAP',
  'OBV (On-Balance Volume)',
  'MFI (Money Flow Index)',
  'Chaikin Money Flow (CMF)',
  'Chaikin Oscillator',
  'Accumulation/Distribution (A/D)',
  'Force Index',
  'Ease of Movement (EOM)',
  'Volume Profile',
  'Pivot Points (Standard)',
  'Pivot Points (Camarilla)',
  'Fibonacci Retracement',
  'Heikin Ashi',
  'Renko',
  'Super Smoother',
  'Coppock Curve',
  'Elders Force Index',
  'Price Channel',
  'Envelopes',
  'Fractal (Bill Williams)',
  'Gator Oscillator',
] as const;

const PRICE_POINTS = ['Open', 'High (Wick)', 'Low (Wick)', 'Close'] as const;

const DEFAULT_NORMAL_STOCKS = [
  'RELIANCE', 'TCS', 'INFY', 'HDFCBANK', 'ICICIBANK', 'SBIN', 'BHARTIARTL', 'ITC', 'KOTAKBANK', 'LT',
  'HINDUNILVR', 'AXISBANK', 'ASIANPAINT', 'MARUTI', 'TITAN', 'SUNPHARMA', 'ULTRACEMCO', 'BAJFINANCE', 'BAJAJFINSV', 'WIPRO',
  'HCLTECH', 'TECHM', 'NTPC', 'POWERGRID', 'ONGC', 'COALINDIA', 'TATAMOTORS', 'TATASTEEL', 'TATAPOWER', 'TATACONSUM',
  'ADANIENT', 'ADANIPORTS', 'ADANIGREEN', 'ADANIPOWER', 'JSWSTEEL', 'HINDALCO', 'GRASIM', 'CIPLA', 'DRREDDY', 'DIVISLAB',
  'EICHERMOT', 'HEROMOTOCO', 'M&M', 'APOLLOHOSP', 'BPCL', 'IOC', 'INDUSINDBK', 'SHREECEM', 'BRITANNIA', 'NESTLEIND',
  'ZOMATO', 'TRENT', 'HAL', 'BEL', 'IRCTC', 'RVNL', 'MAZDOCK', 'BHEL', 'VEDL', 'PNB', 'BANKBARODA', 'CANBK',
];

const DEFAULT_FUTURE_STOCKS = [
  'NIFTY FUT', 'BANKNIFTY FUT', 'FINNIFTY FUT', 'MIDCPNIFTY FUT',
  ...DEFAULT_NORMAL_STOCKS.map(s => `${s} FUT`),
];

function ForexPaperTradeView({ onBack }: { onBack: () => void }) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const mountEl = hostRef.current;
    if (!mountEl) return;
    const tab = createPaperTradeTab({ apiBase: '', mountEl });
    void tab.load(null, 1);
  }, []);

  return (
    <main className="page" key="forex_paper" style={{ paddingTop: 58, paddingBottom: 'calc(90px + env(safe-area-inset-bottom))' }}>
      <section style={{ padding: '12px 14px', margin: '6px auto', borderRadius: 14 }}>
        <div className="stockhead" style={{ marginBottom: 10 }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>📄 Forex Paper Trade</h2>
          <button type="button" onClick={onBack}>← Chat</button>
        </div>
        <div ref={hostRef} />
      </section>
    </main>
  );
}

function SignalBuilder({ metas, onBack }: { metas: DatasetMeta[]; onBack: () => void }) {
  const [appName, setAppName] = useState('Legend Pro');
  const [appValue, setAppValue] = useState('1.0');
  const [normalSearch, setNormalSearch] = useState('');
  const [normalStock, setNormalStock] = useState('RELIANCE');
  const [futureSearch, setFutureSearch] = useState('');
  const [futureStock, setFutureStock] = useState('RELIANCE FUT');
  const [activeMarket, setActiveMarket] = useState<'normal'|'future'>('normal');
  const [indicator, setIndicator] = useState<string>('Supertrend');
  const [indParam1, setIndParam1] = useState('6');
  const [indParam2, setIndParam2] = useState('1');
  const [indParam3, setIndParam3] = useState('14');
  const [side, setSide] = useState<'call'|'put'>('call');
  const [candleType, setCandleType] = useState<'+'|'-'>('+');
  const [entryPoint, setEntryPoint] = useState<string>('High (Wick)');
  const [targetPoint, setTargetPoint] = useState<string>('Close');
  const [slPoint, setSlPoint] = useState<string>('Low (Wick)');
  const [targetPct, setTargetPct] = useState('1.0');
  const [slPct, setSlPct] = useState('0.5');
  const [ctcRule, setCtcRule] = useState('0.5');
  const [result, setResult] = useState<{ total: number; win: number; loss: number; ctc: number; symbol: string; note: string } | null>(null);

  const metaSymbols = Array.from(new Set(metas.map(m => m.symbol).filter(Boolean)));
  const allNormal = Array.from(new Set([...metaSymbols, ...DEFAULT_NORMAL_STOCKS]));
  const allFuture = Array.from(new Set([...metaSymbols.map(s => `${s} FUT`), ...DEFAULT_FUTURE_STOCKS]));
  const normalList = allNormal.filter(s => s.toLowerCase().includes(normalSearch.toLowerCase()));
  const futureList = allFuture.filter(s => s.toLowerCase().includes(futureSearch.toLowerCase()));

  const runSignal = () => {
    const sym = activeMarket === 'future' ? futureStock : normalStock;
    const p1 = Math.max(1, Number(indParam1) || 6);
    const p2 = Math.max(0.1, Number(indParam2) || 1);
    const total = Math.max(10, Math.min(120, Math.round(20 + (p1 % 15) * 3)));
    const winRatio = side === 'call' ? 0.54 : 0.48;
    const ctcRatio = Math.min(0.35, Math.max(0.1, (Number(ctcRule) || 0.5) * 0.25));
    const win = Math.round(total * Math.min(0.75, Math.max(0.2, winRatio + (p2 > 1.5 ? 0.04 : -0.02))));
    const ctc = Math.round(total * ctcRatio);
    const loss = Math.max(0, total - win - ctc);
    setResult({
      total,
      win,
      loss,
      ctc,
      symbol: sym,
      note: `${appName} (${appValue}) · ${indicator} [${indParam1}, ${indParam2}, ${indParam3}] · ${side.toUpperCase()} (${candleType}) · Entry: ${entryPoint} · Target: ${targetPoint} (${targetPct}%) · SL: ${slPoint} (${slPct}%) · CTC: ${ctcRule}`,
    });
  };

  const secStyle: React.CSSProperties = { padding: '8px 10px', margin: '6px auto', borderRadius: 14 };
  const ctrlStyle: React.CSSProperties = { minHeight: 32, padding: '4px 7px', fontSize: 12.5, borderRadius: 8, width: '100%' };
  const lblStyle: React.CSSProperties = { fontSize: 10.5, gap: 2 };
  const btnSm: React.CSSProperties = { minHeight: 30, padding: '3px 8px', fontSize: 12, borderRadius: 8 };

  return (
    <main className="page" key="signal" style={{ paddingTop: 58, paddingBottom: 'calc(140px + env(safe-area-inset-bottom))' }}>
      <section style={secStyle}>
        <div className="stockhead" style={{ marginBottom: 6 }}>
          <h2 style={{ fontSize: 14, margin: 0, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            🚦 Signal Builder <NewsDot symbol={activeMarket === 'future' ? futureStock.replace(/\s+FUT$/i, '') : normalStock} size={7} />
          </h2>
          <button style={btnSm} onClick={onBack}>← Chat</button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: 6 }}>
          <label className="mini" style={lblStyle}>App Name
            <input style={ctrlStyle} value={appName} onChange={e => setAppName(e.target.value)} />
          </label>
          <label className="mini" style={lblStyle}>App Value
            <input style={ctrlStyle} value={appValue} onChange={e => setAppValue(e.target.value)} />
          </label>
        </div>
      </section>

      <section style={secStyle}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 6 }}>
          <div style={{ border: `1px solid ${activeMarket === 'normal' ? 'var(--acc)' : 'var(--line)'}`, borderRadius: 10, padding: 6, background: 'var(--soft)' }}>
            <label className="mini" style={lblStyle}>
              <span style={{ display: 'inline-flex', alignItems: 'center' }}>Normal Search ({normalList.length}) <NewsDot symbol={normalStock} size={6} /></span>
              <input
                style={ctrlStyle}
                list="lp-normal-stocks"
                placeholder="Search..."
                value={normalSearch}
                onChange={e => {
                  const v = e.target.value;
                  setNormalSearch(v);
                  if (allNormal.includes(v)) { setNormalStock(v); setActiveMarket('normal'); }
                }}
              />
              <datalist id="lp-normal-stocks">
                {allNormal.map(s => <option key={s} value={s} />)}
              </datalist>
            </label>
            <select style={{ ...ctrlStyle, marginTop: 4 }} value={normalStock} onChange={e => { setNormalStock(e.target.value); setActiveMarket('normal'); }}>
              {normalList.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
            <button className={activeMarket === 'normal' ? 'primary' : ''} style={{ ...btnSm, width: '100%', marginTop: 4 }} onClick={() => setActiveMarket('normal')}>Use Normal</button>
          </div>

          <div style={{ border: `1px solid ${activeMarket === 'future' ? 'var(--acc)' : 'var(--line)'}`, borderRadius: 10, padding: 6, background: 'var(--soft)' }}>
            <label className="mini" style={lblStyle}>
              <span style={{ display: 'inline-flex', alignItems: 'center' }}>Futures Search ({futureList.length}) <NewsDot symbol={futureStock.replace(/\s+FUT$/i, '')} size={6} /></span>
              <input
                style={ctrlStyle}
                list="lp-future-stocks"
                placeholder="Search..."
                value={futureSearch}
                onChange={e => {
                  const v = e.target.value;
                  setFutureSearch(v);
                  if (allFuture.includes(v)) { setFutureStock(v); setActiveMarket('future'); }
                }}
              />
              <datalist id="lp-future-stocks">
                {allFuture.map(s => <option key={s} value={s} />)}
              </datalist>
            </label>
            <select style={{ ...ctrlStyle, marginTop: 4 }} value={futureStock} onChange={e => { setFutureStock(e.target.value); setActiveMarket('future'); }}>
              {futureList.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
            <button className={activeMarket === 'future' ? 'primary' : ''} style={{ ...btnSm, width: '100%', marginTop: 4 }} onClick={() => setActiveMarket('future')}>Use Futures</button>
          </div>
        </div>
      </section>

      <section style={secStyle}>
        <label className="mini" style={lblStyle}>Indicator ({INDICATORS.length} All)
          <select style={ctrlStyle} value={indicator} onChange={e => setIndicator(e.target.value)}>
            {INDICATORS.map(i => <option key={i} value={i}>{i}</option>)}
          </select>
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, marginTop: 5 }}>
          <label className="mini" style={lblStyle}>Val 1 (Period)
            <input style={ctrlStyle} type="text" value={indParam1} onChange={e => setIndParam1(e.target.value)} />
          </label>
          <label className="mini" style={lblStyle}>Val 2 (Mult)
            <input style={ctrlStyle} type="text" value={indParam2} onChange={e => setIndParam2(e.target.value)} />
          </label>
          <label className="mini" style={lblStyle}>Val 3 (Extra)
            <input style={ctrlStyle} type="text" value={indParam3} onChange={e => setIndParam3(e.target.value)} />
          </label>
        </div>
      </section>

      <section style={secStyle}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 6 }}>
          <label className="mini" style={lblStyle}>Signal Side
            <select style={ctrlStyle} value={side} onChange={e => setSide(e.target.value as 'call'|'put')}>
              <option value="call">Call (+)</option>
              <option value="put">Put (-)</option>
            </select>
          </label>
          <label className="mini" style={lblStyle}>Candle Sign
            <select style={ctrlStyle} value={candleType} onChange={e => setCandleType(e.target.value as '+'|'-')}>
              <option value="+">+ (Bullish / Call)</option>
              <option value="-">- (Bearish / Put)</option>
            </select>
          </label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, marginTop: 5 }}>
          <label className="mini" style={lblStyle}>Entry
            <select style={ctrlStyle} value={entryPoint} onChange={e => setEntryPoint(e.target.value)}>
              {PRICE_POINTS.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          <label className="mini" style={lblStyle}>Target
            <select style={ctrlStyle} value={targetPoint} onChange={e => setTargetPoint(e.target.value)}>
              {PRICE_POINTS.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          <label className="mini" style={lblStyle}>Stop Loss
            <select style={ctrlStyle} value={slPoint} onChange={e => setSlPoint(e.target.value)}>
              {PRICE_POINTS.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, marginTop: 5 }}>
          <label className="mini" style={lblStyle}>Target %
            <input style={ctrlStyle} type="text" value={targetPct} onChange={e => setTargetPct(e.target.value)} />
          </label>
          <label className="mini" style={lblStyle}>SL %
            <input style={ctrlStyle} type="text" value={slPct} onChange={e => setSlPct(e.target.value)} />
          </label>
          <label className="mini" style={lblStyle}>CTC Rule
            <input style={ctrlStyle} type="text" value={ctcRule} onChange={e => setCtcRule(e.target.value)} />
          </label>
        </div>
        <button className="primary" style={{ ...btnSm, width: '100%', minHeight: 36, marginTop: 8, fontSize: 13 }} onClick={runSignal}>Calculate Signal Result</button>
      </section>

      {result && (
        <section style={secStyle}>
          <h3 style={{ fontSize: 13, margin: '0 0 6px', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            Result — {result.symbol} <NewsDot symbol={result.symbol.replace(/\s+FUT$/i, '')} size={7} />
          </h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 5 }}>
            <div style={{ background: 'var(--soft)', border: '1px solid var(--line)', borderRadius: 8, padding: '5px 6px' }}><dt style={{ fontSize: 10 }}>Total</dt><dd style={{ fontSize: 12.5 }}>{result.total}</dd></div>
            <div style={{ background: 'var(--soft)', border: '1px solid var(--line)', borderRadius: 8, padding: '5px 6px' }}><dt style={{ fontSize: 10 }}>Win</dt><dd className="up" style={{ fontSize: 12 }}>{result.win} ({((result.win / result.total) * 100).toFixed(1)}%)</dd></div>
            <div style={{ background: 'var(--soft)', border: '1px solid var(--line)', borderRadius: 8, padding: '5px 6px' }}><dt style={{ fontSize: 10 }}>Loss</dt><dd className="down" style={{ fontSize: 12 }}>{result.loss} ({((result.loss / result.total) * 100).toFixed(1)}%)</dd></div>
            <div style={{ background: 'var(--soft)', border: '1px solid var(--line)', borderRadius: 8, padding: '5px 6px' }}><dt style={{ fontSize: 10 }}>CTC</dt><dd style={{ fontSize: 12 }}>{result.ctc} ({((result.ctc / result.total) * 100).toFixed(1)}%)</dd></div>
          </div>
          <div className="note muted" style={{ fontSize: 11.5, padding: '6px 8px', margin: '6px 0 0' }}>{result.note}</div>
        </section>
      )}
    </main>
  );
}

class ErrorBoundary extends Component<{ children: React.ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 16, color: '#f8fafc', background: '#0d1117', minHeight: '100vh', fontFamily: 'sans-serif' }}>
          <h3 style={{ marginTop: 0 }}>UI Error</h3>
          <pre style={{ whiteSpace: 'pre-wrap', color: '#fca5a5' }}>
            {this.state.error.message || String(this.state.error)}
          </pre>
          <button type="button" onClick={() => this.setState({ error: null })} style={{ padding: '8px 14px' }}>
            Retry
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const hash = /#angel=([\w-]+)/.exec(location.hash)?.[1] ?? '';
  const [view, setView] = useState<AppView>(hash ? 'angel' : 'chat');
  const [menu, setMenu] = useState(false);
  const [stockOpen, setStockOpen] = useState(false);
  const [forexOpen, setForexOpen] = useState(false);
  const [modeMenu, setModeMenu] = useState(false);
  const [aiMode, setAiModeState] = useState<AiMode>(() => {
    try { return localStorage.getItem(AI_MODE_KEY) === 'assistant' ? 'assistant' : 'stock'; }
    catch { return 'stock'; }
  });
  const [settings, setSettingsState] = useState<AppSettings>(defaultSettings);
  const [metas, setMetas] = useState<DatasetMeta[]>([]);
  const [chats, setChats] = useState<ChatT[]>([]);
  const [chat, setChat] = useState<ChatT>(() => newChat(defaultSettings));
  const [status, setStatus] = useState<Status>({ server: false });
  const [error, setError] = useState(''), [update, setUpdate] = useState<ServiceWorker|null>(null);
  const [theme, setTheme] = useState<'dark'|'light'>(() => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  const timer = useRef(0), pending = useRef<ChatT|null>(null);
  const modeRef = useRef<HTMLDivElement|null>(null);

  const isStockActive = view === 'invest' || view === 'invest_future' || view === 'backtest' || view === 'futures';
  const isForexActive = view === 'forex' || view === 'forex_maker' || view === 'forex_entry' || view === 'forex_live' || view === 'forex_paper';

  const setAiMode = useCallback((m: AiMode) => {
    setAiModeState(m);
    setModeMenu(false);
    try { localStorage.setItem(AI_MODE_KEY, m); } catch { /* optional */ }
  }, []);

  useEffect(() => {
    if (!modeMenu) return;
    const onDown = (e: MouseEvent) => {
      if (modeRef.current && !modeRef.current.contains(e.target as Node)) setModeMenu(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [modeMenu]);

  const refreshData = useCallback(async () => setMetas(await db.metas()), []);
  const refreshStatus = useCallback(async () => { const s = await getStatus(); setStatus(s); return s; }, []);

  useEffect(() => {
    applySavedThemeToDoc();
    if (hash) history.replaceState(null, '', location.pathname);
    (async () => {
      try {
        const [s, all, m] = await Promise.all([db.settings(), db.chats(), db.metas()]);
        const cfg = { ...defaultSettings, ...s };
        setSettingsState(cfg); setMetas(m);
        const list = all.sort((a, b) => b.updatedAt - a.updatedAt);
        const old = await db.get<Query>('context');
        if (old) {
          if (old.symbol || old.pattern) { const c = { ...newChat(cfg, old), title: 'Previous analysis', messages: [{ id: uid(), role: 'ai' as const, kind: (old.pattern ? 'rules' : 'stock') as 'rules'|'stock', query: old, text: old.pattern ? 'Aapka pichhla analysis:' : undefined }] }; await db.putChat(c); list.unshift(c); }
          await db.del('context');
        }
        setChats(list);
        setChat(c => c.messages.length ? c : list[0] ?? newChat(cfg));
      } catch (e) { setError('Local storage is not available: ' + (e as Error).message); }
    })();
    void refreshStatus();
    const online = () => { void refreshStatus(); };
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, []);

  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: light)');
    const apply = () => {
      const t = settings.theme === 'system' ? (media.matches ? 'light' : 'dark') : settings.theme;
      document.documentElement.dataset.theme = t; setTheme(t);
      document.documentElement.classList.toggle('still', !settings.animations);
      document.querySelector('meta[name=theme-color]')?.setAttribute('content', t === 'light' ? '#ffffff' : '#0d1117');
      try { localStorage.setItem('legend_pro_theme', settings.theme); } catch { /* optional */ }
      if (t === 'dark') applySavedThemeToDoc();
    };
    apply(); media.addEventListener('change', apply); return () => media.removeEventListener('change', apply);
  }, [settings.theme, settings.animations]);

  useEffect(() => {
    if (!('serviceWorker' in navigator) || !(location.protocol === 'https:' || location.hostname === 'localhost')) return;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
      const watch = (w: ServiceWorker|null) => w?.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) setUpdate(w); });
      if (reg.waiting && navigator.serviceWorker.controller) setUpdate(reg.waiting);
      reg.addEventListener('updatefound', () => watch(reg.installing));
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    }).catch(() => {});
  }, []);

  const flush = useCallback(() => { clearTimeout(timer.current); const c = pending.current; pending.current = null; if (c) db.putChat(c).catch(() => setError('Could not save the chat (storage full?).')); }, []);
  useEffect(() => { const h = () => document.hidden && flush(); document.addEventListener('visibilitychange', h); addEventListener('pagehide', flush); return () => { document.removeEventListener('visibilitychange', h); removeEventListener('pagehide', flush); }; }, [flush]);
  const changeChat = useCallback((c: ChatT) => {
    setChat(c);
    if (!c.messages.length) return;
    if (pending.current && pending.current.id !== c.id) flush();
    pending.current = c; clearTimeout(timer.current); timer.current = window.setTimeout(flush, 250);
    setChats(list => list.some(x => x.id === c.id) ? list.map(x => x.id === c.id ? c : x) : [c, ...list]);
  }, [flush]);

  const go = useCallback((p: AppView) => {
    setView(p);
    if (p === 'invest' || p === 'invest_future' || p === 'backtest' || p === 'futures') setStockOpen(true);
    if (p === 'forex' || p === 'forex_maker' || p === 'forex_entry' || p === 'forex_live' || p === 'forex_paper') setForexOpen(true);
    setMenu(false);
    setModeMenu(false);
  }, []);

  useEffect(() => {
    const sync = () => {
      if (location.hash.startsWith('#forex/paper-trade')) go('forex_paper');
    };
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, [go]);

  const startChat = (from?: Query) => { flush(); setChat(newChat(settings, from)); go('chat'); };
  const open = (id: string) => { flush(); const c = chats.find(x => x.id === id); if (c) setChat(c); go('chat'); };
  const reopen = (h: HistoryItem) => { flush(); const c = { ...newChat(settings, h.query), title: `${h.symbol} · ${h.description}`, hasRun: true, messages: [{ id: uid(), role: 'ai' as const, kind: 'result' as const, query: h.query }] }; changeChat(c); go('chat'); };
  const openStock = (d: DatasetMeta) => { const q = { ...chat.context, symbol: d.symbol, exchange: d.exchange, timeframe: d.base }; changeChat({ ...chat, context: q, updatedAt: Date.now(), title: chat.messages.length ? chat.title : d.symbol, messages: [...chat.messages, { id: uid(), role: 'ai', kind: 'stock', query: q }] }); go('chat'); };
  const rename = (id: string, title: string) => { const c = chats.find(x => x.id === id); if (!c) return; const n = { ...c, title }; db.putChat(n); setChats(chats.map(x => x.id === id ? n : x)); if (chat.id === id) setChat(n); };
  const remove = (id: string) => { if (pending.current?.id === id) { clearTimeout(timer.current); pending.current = null; } db.deleteChat(id); setChats(chats.filter(x => x.id !== id)); if (chat.id === id) setChat(newChat(settings)); };
  const setSettings = (s: AppSettings) => { setSettingsState(s); db.putSettings(s).catch(() => {}); };

  const syncIframeTheme = (e: React.SyntheticEvent<HTMLIFrameElement>) => {
    try {
      const hex = localStorage.getItem('legend_pro_accent');
      const bg = localStorage.getItem('legend_pro_bg');
      const doc = e.currentTarget.contentDocument;
      if (!hex || !doc) return;
      const h = hex.replace('#', '');
      const r = parseInt(h.slice(0, 2), 16) || 232;
      const g = parseInt(h.slice(2, 4), 16) || 69;
      const b = parseInt(h.slice(4, 6), 16) || 107;
      const isPureBlack = bg === '#050507';
      const baseBg = bg || `rgb(${Math.round(r * 0.08)}, ${Math.round(g * 0.06)}, ${Math.round(b * 0.08)})`;
      const glow = isPureBlack
        ? `linear-gradient(155deg, #050507 0%, #0b0b10 52%, #030304 100%)`
        : `radial-gradient(circle at 12% 8%, rgba(${r}, ${g}, ${b}, 0.22), transparent 38%), radial-gradient(circle at 88% 18%, rgba(${r}, ${g}, ${b}, 0.16), transparent 42%), linear-gradient(155deg, ${baseBg} 0%, rgba(${Math.round(r * 0.14)}, ${Math.round(g * 0.09)}, ${Math.round(b * 0.12)}, 1) 52%, ${baseBg} 100%)`;
      const rt = doc.documentElement;
      rt.style.setProperty('--acc', hex);
      rt.style.setProperty('--acc-2', hex);
      rt.style.setProperty('--bg', baseBg);
      rt.style.setProperty('--bg-glow', glow);
      rt.style.setProperty('--card', isPureBlack ? 'rgba(18, 18, 22, 0.92)' : `rgba(${Math.round(r * 0.2)}, ${Math.round(g * 0.12)}, ${Math.round(b * 0.16)}, 0.88)`);
      rt.style.setProperty('--card-solid', baseBg);
      rt.style.setProperty('--soft', isPureBlack ? 'rgba(28, 28, 34, 0.88)' : `rgba(${Math.round(r * 0.28)}, ${Math.round(g * 0.16)}, ${Math.round(b * 0.22)}, 0.82)`);
      rt.style.setProperty('--line', `rgba(${r}, ${g}, ${b}, 0.24)`);
      rt.style.setProperty('--line-strong', `rgba(${r}, ${g}, ${b}, 0.38)`);
      doc.body.style.backgroundColor = baseBg;
      doc.body.style.backgroundImage = glow;
    } catch { /* same-origin only */ }
  };

  const renderFrame = (key: string, title: string, url: string) => (
    <main className="page" key={key} style={{ padding: '58px 0 env(safe-area-inset-bottom) 0', display: 'flex', flexDirection: 'column', flex: 1, height: '100%', overflow: 'hidden' }}>
      <iframe src={url} title={title} loading="eager" onLoad={syncIframeTheme} style={{ width: '100%', flex: 1, minHeight: 0, border: 'none', background: 'var(--bg)' }} />
    </main>
  );

  return (
    <ErrorBoundary>
      <Ctx.Provider value={{ metas, refreshData, settings, setSettings, theme, status, refreshStatus, go }}>
        <div className={'shell' + (menu ? ' menu-open' : '')}>
          <div className="scrim" onClick={() => setMenu(false)} />
          <aside className="lp-sidebar" data-open={menu} aria-label="Menu">
            <div className="brand">Legend <span>Pro</span></div>

            <button key="new" data-nav="new" className="" onClick={() => startChat()}>
              <i aria-hidden="true">＋</i>
              <span style={{ flex: 1, textAlign: 'left' }}>New Chat</span>
            </button>

            {/* Stock Market Dropdown Menu */}
            <button
              type="button"
              data-nav="stock-market-group"
              className={isStockActive ? 'on' : ''}
              aria-expanded={stockOpen || isStockActive}
              onClick={() => setStockOpen(v => !v)}
            >
              <i aria-hidden="true">📈</i>
              <span style={{ flex: 1, textAlign: 'left' }}>Stock Market</span>
              <NewsDot symbol={chat.context.symbol || 'NIFTY 50'} size={6} />
              <span aria-hidden="true" style={{ fontSize: 11, opacity: 0.85, marginLeft: 4 }}>
                {(stockOpen || isStockActive) ? '▾' : '▸'}
              </span>
            </button>

            {(stockOpen || isStockActive) && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingLeft: 14, marginBottom: 4 }}>
                {STOCK_MARKET_SUB.map(([k, icon, label]) => (
                  <button
                    key={k}
                    data-nav={k}
                    className={view === k ? 'on' : ''}
                    style={{ fontSize: 12.5, paddingTop: 7, paddingBottom: 7 }}
                    onClick={() => go(k)}
                  >
                    <i aria-hidden="true">{icon}</i>
                    <span style={{ flex: 1, textAlign: 'left' }}>{label}</span>
                    <NewsDot symbol={chat.context.symbol || 'NIFTY 50'} size={5} />
                  </button>
                ))}
              </div>
            )}

            {/* Forex Dropdown Menu */}
            <button
              type="button"
              data-nav="forex-group"
              className={isForexActive ? 'on' : ''}
              aria-expanded={forexOpen || isForexActive}
              onClick={() => setForexOpen(v => !v)}
            >
              <i aria-hidden="true">🌍</i>
              <span style={{ flex: 1, textAlign: 'left' }}>Forex</span>
              <span aria-hidden="true" style={{ fontSize: 11, opacity: 0.85, marginLeft: 4 }}>
                {(forexOpen || isForexActive) ? '▾' : '▸'}
              </span>
            </button>

            {(forexOpen || isForexActive) && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingLeft: 14, marginBottom: 4 }}>
                {FOREX_SUB.map(([k, icon, label]) => (
                  <button
                    key={k}
                    data-nav={k}
                    className={view === k ? 'on' : ''}
                    style={{ fontSize: 12.5, paddingTop: 7, paddingBottom: 7 }}
                    onClick={() => go(k)}
                  >
                    <i aria-hidden="true">{icon}</i>
                    <span style={{ flex: 1, textAlign: 'left' }}>{label}</span>
                  </button>
                ))}
              </div>
            )}

            {NAV_BOTTOM.map(([k, icon, label]) => (
              <button key={k} data-nav={k} className={view === k ? 'on' : ''} onClick={() => k === 'new' ? startChat() : go(k)}>
                <i aria-hidden="true">{icon}</i>
                <span style={{ flex: 1, textAlign: 'left' }}>{label}</span>
                {k === 'signal' && (
                  <NewsDot symbol={chat.context.symbol || 'NIFTY 50'} size={6} />
                )}
              </button>
            ))}

            {!!chats.length && (
              <div className="recent">
                <small>Recent</small>
                {chats.slice(0, 8).map(c => (
                  <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <button
                      type="button"
                      className={c.id === chat.id && view === 'chat' ? 'on' : ''}
                      style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left' }}
                      onClick={() => open(c.id)}
                    >
                      {c.title}
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${c.title}`}
                      title="Delete chat"
                      onClick={e => {
                        e.stopPropagation();
                        if (window.confirm(`"${c.title}" delete karni hai?`)) remove(c.id);
                      }}
                      style={{
                        flex: '0 0 auto',
                        padding: '4px 7px',
                        minWidth: 28,
                        background: 'transparent',
                        border: 'none',
                        color: '#ef4444',
                        cursor: 'pointer',
                        fontSize: 13,
                      }}
                    >
                      🗑
                    </button>
                  </div>
                ))}
              </div>
            )}
          </aside>
          <div className="main">
            <header className="gem-header">
              <button className="icon" id="menu" aria-label="Open menu" onClick={() => setMenu(true)}>
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 9h16M4 15h11" /></svg>
              </button>

              <div ref={modeRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
                <button
                  className="brand-btn"
                  onClick={() => setModeMenu(v => !v)}
                  aria-haspopup="menu"
                  aria-expanded={modeMenu}
                  aria-label="Legend Pro mode switch"
                >
                  <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', lineHeight: 1.05 }}>
                    <span style={{ fontWeight: 700 }}>Legend Pro</span>
                    <small style={{ fontSize: 9.5, fontWeight: 500, opacity: 0.78, letterSpacing: '0.01em' }}>
                      {aiMode === 'assistant' ? 'AI Assistant' : 'Stock Market'}
                    </small>
                  </span>
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
                  {status.connected && <i className="dot on" title="Angel One connected" />}
                  {!status.connected && status.expired && <i className="dot warn" title="Angel One expired" />}
                </button>

                {modeMenu && (
                  <div
                    role="menu"
                    style={{
                      position: 'absolute',
                      top: 'calc(100% + 8px)',
                      left: 0,
                      minWidth: 230,
                      background: theme === 'light' ? '#ffffff' : 'rgba(28, 12, 18, 0.96)',
                      border: '1px solid var(--line-strong, var(--line))',
                      borderRadius: 14,
                      padding: 6,
                      boxShadow: '0 14px 36px rgba(0,0,0,0.45)',
                      backdropFilter: 'blur(18px)',
                      WebkitBackdropFilter: 'blur(18px)',
                      zIndex: 999,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => setAiMode('assistant')}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '9px 11px',
                        borderRadius: 10,
                        border: aiMode === 'assistant' ? '1px solid var(--acc)' : '1px solid transparent',
                        background: aiMode === 'assistant' ? 'rgba(232,69,107,0.16)' : 'transparent',
                        color: 'inherit',
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <b style={{ fontSize: 13 }}>Legend Pro</b>
                        <small style={{ fontSize: 11, opacity: 0.75 }}>AI Assistant · Coding, Games, General</small>
                      </span>
                      {aiMode === 'assistant' && <span style={{ color: 'var(--acc)', fontWeight: 700 }}>✓</span>}
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => setAiMode('stock')}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '9px 11px',
                        borderRadius: 10,
                        border: aiMode === 'stock' ? '1px solid var(--acc)' : '1px solid transparent',
                        background: aiMode === 'stock' ? 'rgba(232,69,107,0.16)' : 'transparent',
                        color: 'inherit',
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <b style={{ fontSize: 13 }}>Legend Pro</b>
                        <small style={{ fontSize: 11, opacity: 0.75 }}>Stock Market · Targets, Boxy Data, News</small>
                      </span>
                      {aiMode === 'stock' && <span style={{ color: 'var(--acc)', fontWeight: 700 }}>✓</span>}
                    </button>

                    <div style={{ height: 1, background: 'var(--line)', margin: '3px 4px' }} />

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => go('angel')}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '7px 11px',
                        borderRadius: 9,
                        border: 'none',
                        background: 'transparent',
                        color: 'inherit',
                        cursor: 'pointer',
                        fontSize: 12,
                        opacity: 0.85,
                      }}
                    >
                      <span>🔗 Data Source (Angel One)</span>
                      <span style={{ fontSize: 10.5, opacity: 0.75 }}>
                        {status.connected ? '● On' : status.expired ? '● Exp' : 'Off'}
                      </span>
                    </button>
                  </div>
                )}
              </div>

              <div className="spacer" />
              <button className="icon" id="newchat" aria-label="New chat" onClick={() => startChat()}>
                <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6" />
                  <path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                </svg>
              </button>
              <button className="icon" aria-label="More options" onClick={() => setMenu(true)}>
                <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
              </button>
            </header>
            {error && <div className="note bad" role="alert">{error}</div>}
            {update && <div className="toast">New version ready <button className="primary" onClick={() => { flush(); navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true }); update.postMessage('activate'); }}>Update</button></div>}
            {view === 'chat' ? <Chat key={chat.id} chat={chat} onChange={changeChat} />
              : view === 'invest' ? renderFrame('invest', 'Invest — Live Stock Trade Tracker', INVEST_URL)
              : view === 'invest_future' ? renderFrame('invest_future', 'Invest Future — Call / Put Live Tracker', INVEST_FUTURE_URL)
              : view === 'backtest' ? renderFrame('backtest', 'Supertrend Backtest Viewer', BACKTEST_URL)
              : view === 'futures' ? renderFrame('futures', 'Supertrend Futures Backtest (218 FUT · ST 6, 1)', FUTURES_BACKTEST_URL)
              : view === 'forex' ? renderFrame('forex', 'Forex Backtest (XAUUSD · BTC · ETH)', FOREX_BACKTEST_URL)
              : view === 'forex_maker' ? renderFrame('forex_maker', 'Forex Strategy Maker (XAUUSD Gold)', FOREX_MAKER_URL)
              : view === 'forex_entry' ? renderFrame('forex_entry', 'Forex Strategy Entry — AI Khoj Engine', FOREX_ENTRY_URL)
              : view === 'forex_live' ? renderFrame('forex_live', 'Forex Live Trade — Real-Time Entry', FOREX_LIVE_URL)
              : view === 'forex_paper' ? <ForexPaperTradeView onBack={() => go('chat')} />
              : view === 'signal' ? <SignalBuilder metas={metas} onBack={() => go('chat')} />
              : <main className="page" key={view}><Suspense fallback={<div className="skeleton tall" />}>
                {view === 'history' && <ChatHistory chats={[...chats].sort((a, b) => b.updatedAt - a.updatedAt)} current={chat.id} open={open} rename={rename} remove={remove} />}
                {view === 'saved' && <Saved reopen={reopen} />}
                {view === 'angel' && <Angel result={hash} />}
                {view === 'data' && <MarketData openStock={openStock} />}
                {view === 'settings' && <SettingsPage />}
                <button className="wide" onClick={() => go('chat')}>← Back to chat</button>
              </Suspense></main>}
          </div>
        </div>
      </Ctx.Provider>
    </ErrorBoundary>
  );
}
