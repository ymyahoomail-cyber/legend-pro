import React, { Component, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AppSettings, Chat as ChatT, DatasetMeta, Query, defaultQuery, defaultSettings } from '../types';
import { db, HistoryItem } from '../data/db';
import { getStatus, Status } from '../data/angel';
import { Ctx, Page } from './ctx';
import Chat from './Chat';
import { uid } from './brain';

const page = (name: 'ChatHistory'|'Saved'|'Angel'|'MarketData'|'Settings') => lazy(() => import('./pages').then(m => ({ default: m[name] as React.ComponentType<any> })));
const ChatHistory = page('ChatHistory'), Saved = page('Saved'), Angel = page('Angel'), MarketData = page('MarketData'), SettingsPage = page('Settings');
const NAV: [Page|'new'|'backtest'|'futures', string, string][] = [['new', '＋', 'New Chat'], ['backtest', '📈', 'Supertrend Backtest'], ['futures', '⚡', 'Supertrend Futures Backtest'], ['history', '💬', 'Chat History'], ['saved', '★', 'Saved Analyses'], ['angel', '🔗', 'Data Source'], ['data', '📊', 'Market Data'], ['settings', '⚙', 'Settings']];
const BACKTEST_URL = './backtest/';
const FUTURES_BACKTEST_URL = './futures-backtest/';

const newChat = (s: AppSettings, from?: Query): ChatT => ({ id: uid(), title: 'New chat', updatedAt: Date.now(), hasRun: false, messages: [], context: from ?? { ...defaultQuery(), settings: { horizon: s.horizon, sidewaysPct: s.sidewaysPct, overlap: s.overlap } } });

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
  const [view, setView] = useState<Page|'backtest'|'futures'>(hash ? 'angel' : 'chat');
  const [menu, setMenu] = useState(false);
  const [settings, setSettingsState] = useState<AppSettings>(defaultSettings);
  const [metas, setMetas] = useState<DatasetMeta[]>([]);
  const [chats, setChats] = useState<ChatT[]>([]);
  const [chat, setChat] = useState<ChatT>(() => newChat(defaultSettings));
  const [status, setStatus] = useState<Status>({ server: false });
  const [error, setError] = useState(''), [update, setUpdate] = useState<ServiceWorker|null>(null);
  const [theme, setTheme] = useState<'dark'|'light'>(() => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  const timer = useRef(0), pending = useRef<ChatT|null>(null);

  const refreshData = useCallback(async () => setMetas(await db.metas()), []);
  const refreshStatus = useCallback(async () => { const s = await getStatus(); setStatus(s); return s; }, []);

  // The interface is already on screen; storage and server status load behind it.
  useEffect(() => {
    if (hash) history.replaceState(null, '', location.pathname);
    (async () => {
      try {
        const [s, all, m] = await Promise.all([db.settings(), db.chats(), db.metas()]);
        const cfg = { ...defaultSettings, ...s };
        setSettingsState(cfg); setMetas(m);
        const list = all.sort((a, b) => b.updatedAt - a.updatedAt);
        // One-time move of the previous version's saved context into a chat.
        const old = await db.get<Query>('context');
        if (old) {
          if (old.symbol || old.pattern) { const c = { ...newChat(cfg, old), title: 'Previous analysis', messages: [{ id: uid(), role: 'ai' as const, kind: (old.pattern ? 'rules' : 'stock') as 'rules'|'stock', query: old, text: old.pattern ? 'Aapka pichhla analysis:' : undefined }] }; await db.putChat(c); list.unshift(c); }
          await db.del('context');
        }
        setChats(list);
        setChat(c => c.messages.length ? c : list[0] ?? newChat(cfg));
      } catch (e) { setError('Local storage is not available: ' + (e as Error).message); }
    })();
    refreshStatus();
    const online = () => refreshStatus();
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

  // Chats are written shortly after changes, and immediately when the app is hidden.
  const flush = useCallback(() => { clearTimeout(timer.current); const c = pending.current; pending.current = null; if (c) db.putChat(c).catch(() => setError('Could not save the chat (storage full?).')); }, []);
  useEffect(() => { const h = () => document.hidden && flush(); document.addEventListener('visibilitychange', h); addEventListener('pagehide', flush); return () => { document.removeEventListener('visibilitychange', h); removeEventListener('pagehide', flush); }; }, [flush]);
  const changeChat = useCallback((c: ChatT) => {
    setChat(c);
    if (!c.messages.length) return;
    if (pending.current && pending.current.id !== c.id) flush();
    pending.current = c; clearTimeout(timer.current); timer.current = window.setTimeout(flush, 250);
    setChats(list => list.some(x => x.id === c.id) ? list.map(x => x.id === c.id ? c : x) : [c, ...list]);
  }, [flush]);

  const go = useCallback((p: Page|'backtest'|'futures') => { setView(p); setMenu(false); }, []);
  const startChat = (from?: Query) => { flush(); setChat(newChat(settings, from)); go('chat'); };
  const open = (id: string) => { flush(); const c = chats.find(x => x.id === id); if (c) setChat(c); go('chat'); };
  const reopen = (h: HistoryItem) => { flush(); const c = { ...newChat(settings, h.query), title: `${h.symbol} · ${h.description}`, hasRun: true, messages: [{ id: uid(), role: 'ai' as const, kind: 'result' as const, query: h.query }] }; changeChat(c); go('chat'); };
  const openStock = (d: DatasetMeta) => { const q = { ...chat.context, symbol: d.symbol, exchange: d.exchange, timeframe: d.base }; changeChat({ ...chat, context: q, updatedAt: Date.now(), title: chat.messages.length ? chat.title : d.symbol, messages: [...chat.messages, { id: uid(), role: 'ai', kind: 'stock', query: q }] }); go('chat'); };
  const rename = (id: string, title: string) => { const c = chats.find(x => x.id === id); if (!c) return; const n = { ...c, title }; db.putChat(n); setChats(chats.map(x => x.id === id ? n : x)); if (chat.id === id) setChat(n); };
  const remove = (id: string) => { if (pending.current?.id === id) { clearTimeout(timer.current); pending.current = null; } db.deleteChat(id); setChats(chats.filter(x => x.id !== id)); if (chat.id === id) setChat(newChat(settings)); };
  const setSettings = (s: AppSettings) => { setSettingsState(s); db.putSettings(s).catch(() => {}); };

  return (
    <ErrorBoundary>
      <Ctx.Provider value={{ metas, refreshData, settings, setSettings, theme, status, refreshStatus, go }}>
        <div className={'shell' + (menu ? ' menu-open' : '')}>
          <div className="scrim" onClick={() => setMenu(false)} />
          <aside aria-label="Menu">
            <div className="brand">Legend <span>Pro</span></div>
            {NAV.map(([k, icon, label]) => <button key={k} className={view === k ? 'on' : ''} onClick={() => k === 'new' ? startChat() : go(k)}><i aria-hidden="true">{icon}</i>{label}</button>)}
            {!!chats.length && <div className="recent"><small>Recent</small>{chats.slice(0, 8).map(c => <button key={c.id} className={c.id === chat.id && view === 'chat' ? 'on' : ''} onClick={() => open(c.id)}>{c.title}</button>)}</div>}
          </aside>
          <div className="main">
            <header className="gem-header">
              <button className="icon" id="menu" aria-label="Open menu" onClick={() => setMenu(true)}>
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 9h16M4 15h11" /></svg>
              </button>
              <button className="brand-btn" onClick={() => go('angel')} aria-label="Legend Pro data source">
                <span>Legend Pro</span>
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
                {status.connected && <i className="dot on" title="Angel One connected" />}
                {!status.connected && status.expired && <i className="dot warn" title="Angel One expired" />}
              </button>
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
            {view === 'chat' ? <Chat key={chat.id} chat={chat} onChange={changeChat} /> : view === 'backtest' ? (
              <main className="page" key="backtest" style={{ padding: 0, display: 'flex', flexDirection: 'column', flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', gap: 8 }}>
                  <strong>Supertrend Backtest Viewer</strong>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <a href={BACKTEST_URL} target="_blank" rel="noopener noreferrer" style={{ padding: '6px 10px', borderRadius: 8, background: '#26272b', color: '#fff', textDecoration: 'none', fontSize: 13 }}>Full Screen ↗</a>
                    <button onClick={() => go('chat')}>← Chat</button>
                  </div>
                </div>
                <iframe src={BACKTEST_URL} title="Supertrend Backtest Viewer" style={{ width: '100%', flex: 1, minHeight: '78vh', border: 'none', background: '#0b0e14' }} />
              </main>
            ) : view === 'futures' ? (
              <main className="page" key="futures" style={{ padding: 0, display: 'flex', flexDirection: 'column', flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', gap: 8 }}>
                  <strong>Supertrend Futures Backtest (218 FUT · ST 6, 1)</strong>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <a href={FUTURES_BACKTEST_URL} target="_blank" rel="noopener noreferrer" style={{ padding: '6px 10px', borderRadius: 8, background: '#26272b', color: '#fff', textDecoration: 'none', fontSize: 13 }}>Full Screen ↗</a>
                    <button onClick={() => go('chat')}>← Chat</button>
                  </div>
                </div>
                <iframe src={FUTURES_BACKTEST_URL} title="Supertrend Futures Backtest Viewer" style={{ width: '100%', flex: 1, minHeight: '78vh', border: 'none', background: '#0b0e14' }} />
              </main>
            ) : <main className="page" key={view}><Suspense fallback={<div className="skeleton tall" />}>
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
