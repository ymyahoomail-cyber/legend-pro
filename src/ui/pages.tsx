import React, { useEffect, useState } from 'react';
import { Chat, TF_LABEL, Timeframe, DatasetMeta, AppSettings } from '../types';
import { db, HistoryItem } from '../data/db';
import { api } from '../data/angel';
import { toCSV } from '../data/validate';
import { exportBackup, importBackup } from '../data/backup';
import ImportPanel from './ImportPanel';
import { saveFile, csvBlob } from './util';
import { useApp } from './ctx';

export function ChatHistory({ chats, current, open, rename, remove }: { chats: Chat[]; current: string; open: (id: string) => void; rename: (id: string, title: string) => void; remove: (id: string) => void }) {
  const [editing, setEditing] = useState(''), [name, setName] = useState(''), [q, setQ] = useState('');
  const allWithMsgs = chats.filter(c => c.messages.length);
  const list = allWithMsgs.filter(c => c.title.toLowerCase().includes(q.toLowerCase()));
  return <section>
    <div className="stockhead" style={{ marginBottom: 8 }}>
      <h2 style={{ margin: 0 }}>Chat History</h2>
      {allWithMsgs.length > 0 && (
        <button
          type="button"
          style={{ color: '#ef4444', borderColor: '#ef4444' }}
          onClick={() => {
            if (!confirm(`Delete ALL ${allWithMsgs.length} chats?`)) return;
            allWithMsgs.forEach(c => remove(c.id));
          }}
        >
          🗑 Delete all ({allWithMsgs.length})
        </button>
      )}
    </div>
    <input className="full" placeholder="Search chats" value={q} onChange={e => setQ(e.target.value)} />
    {!list.length && <p className="muted">No chats yet.</p>}
    {list.map(c => <div className="item chatitem" key={c.id}>
      {editing === c.id
        ? <form className="row" onSubmit={e => { e.preventDefault(); if (name.trim()) rename(c.id, name.trim()); setEditing(''); }}><input autoFocus className="grow" value={name} onChange={e => setName(e.target.value)} /><button className="primary">Save</button><button type="button" onClick={() => setEditing('')}>Cancel</button></form>
        : <><button className="link" onClick={() => open(c.id)}><b>{c.title}</b>{c.id === current ? ' (open)' : ''}<br /><small className="muted">{new Date(c.updatedAt).toLocaleString('en-IN')} · {c.messages.length} messages</small></button>
          <div className="row"><button onClick={() => { setEditing(c.id); setName(c.title); }}>Rename</button><button style={{ color: '#ef4444' }} onClick={() => { if (confirm(`Delete chat "${c.title}"?`)) remove(c.id); }}>Delete</button></div></>}
    </div>)}
  </section>;
}

export function Saved({ reopen }: { reopen: (h: HistoryItem) => void }) {
  const [items, setItems] = useState<HistoryItem[]|null>(null), [all, setAll] = useState(false);
  const load = () => db.history().then(h => setItems(h.sort((a, b) => b.analysedAt.localeCompare(a.analysedAt))));
  useEffect(() => { load(); }, []);
  if (!items) return <div className="skeleton tall" />;
  const list = items.filter(h => all || h.saved);
  return <section><h2>Saved Analyses</h2>
    <div className="chips"><button className={!all ? 'on' : ''} onClick={() => setAll(false)}>★ Saved</button><button className={all ? 'on' : ''} onClick={() => setAll(true)}>All analysis history ({items.length})</button></div>
    {!list.length && <p className="muted">{all ? 'Every scan you run appears here.' : 'Press ☆ Save under any result to keep it here.'}</p>}
    {list.map(h => <div className="item" key={h.id}>
      <div><b>{h.title ?? h.symbol}</b> {h.exchange} · {TF_LABEL[h.timeframe as Timeframe]}<br />{h.description}<br /><small className="muted">{h.analysedAt} · {h.period} · {h.occurrences} occurrences</small></div>
      <div className="row"><button onClick={() => reopen(h)}>Reopen</button><button onClick={async () => { await db.putHistory({ ...h, saved: !h.saved }); load(); }}>{h.saved ? 'Unsave' : '☆ Save'}</button><button onClick={async () => { await db.deleteHistory(h.id); load(); }}>Delete</button></div>
    </div>)}
    <p className="muted">Reopening recalculates on the data stored now.</p>
  </section>;
}

const RESULT: Record<string, string> = { connected: 'Angel One connected.' };
export function Angel({ result }: { result: string }) {
  const { status, refreshStatus } = useApp();
  const [password, setPassword] = useState(''), [msg, setMsg] = useState(RESULT[result] ?? ''), [checking, setChecking] = useState(true);
  useEffect(() => { refreshStatus().finally(() => setChecking(false)); }, []);
  const post = async (path: string, body?: object) => { setMsg(''); try { const r = await api<any>(path, { method: 'POST', body: JSON.stringify(body ?? {}) }); await refreshStatus(); return r; } catch (e) { setMsg((e as Error).message); } };
  return <>
    <section><h2>Market Data Source</h2>
      <p className="status"><i className={'dot ' + (status.marketData && status.unlocked ? 'on' : 'off')} /> <b>{checking ? 'Checking…' : status.marketData ? 'Historical data provider available' : 'Backend unavailable'}</b></p>
      {msg && <div className="note">{msg}</div>}
      {!status.server && !checking && <div className="note warn">Backend server is not reachable. CSV/XLSX import, saved charts, scanner and analysis still work in this browser. Open the Render app address to download market data.</div>}
      {status.server && !status.unlocked && <form onSubmit={async e => { e.preventDefault(); await post('api/unlock', { password }); setPassword(''); }}>
        <label className="mini full-w">App password (APP_PASSWORD on your server)<input id="apppass" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} /></label>
        <button className="primary">Unlock</button>
        <p className="muted">Ye aapke Render server ka app password hai. Angel One PIN, password ya OTP yahan nahi dena hai.</p></form>}
      {status.server && status.unlocked && <div className="note">
        <b>Provider:</b> Yahoo Finance (unofficial, may be delayed or rate-limited).
        <br />Historical daily candles can be downloaded without Angel One login. Weekly/monthly charts are calculated by the app from daily candles.
        <br />Live tick-by-tick prices and order placement are not available through this free provider.
      </div>}
      {status.server && status.unlocked && <div className="row"><button onClick={() => refreshStatus()}>Refresh status</button><button onClick={() => post('api/logout')}>Lock app</button></div>}
    </section>
    <section><h2>Important data notes</h2><ul className="muted">
      <li>Yahoo Finance is an unofficial source; access, coverage and rate limits can change.</li>
      <li>Prices may be delayed. Do not treat them as guaranteed real-time exchange data.</li>
      <li>For exact historical records, use your own NSE/BSE CSV/XLSX files; imported data remains on this device.</li>
    </ul></section>
  </>;
}

export function MarketData({ openStock }: { openStock: (d: DatasetMeta) => void }) {
  const { metas, refreshData, status } = useApp();
  const [limit, setLimit] = useState(50), [q, setQ] = useState('');
  const list = metas.filter(d => d.symbol.includes(q.toUpperCase())).sort((a, b) => a.symbol.localeCompare(b.symbol));
  return <>
    <section><h2>Market Data</h2>
      <p className="muted">{status.marketData ? 'Search a stock in chat and download historical candles. Yahoo Finance data may be delayed and is not guaranteed real-time.' : <>Historical data downloads need the Render backend. CSV/XLSX import works without an account.</>}</p>
      <h3>Import CSV / XLSX / bhavcopy ZIP</h3>
      <ImportPanel files={null} />
      <p className="muted">Columns: Date, Open, High, Low, Close (Volume, Symbol optional). Select many daily files together. Duplicates are removed.</p>
    </section>
    <section><h2>Stored data ({metas.length})</h2>
      {metas.length > 8 && <input className="full" placeholder="Filter symbol" value={q} onChange={e => setQ(e.target.value)} />}
      {!metas.length && <p className="muted">No data yet. The app ships with no prices on purpose.</p>}
      {list.slice(0, limit).map(d => <div className="item" key={d.id}>
        <div><b>{d.symbol}</b> {d.exchange} · {TF_LABEL[d.base]} · {d.count} candles<br /><small className="muted">{d.first} to {d.last} · {d.source}</small></div>
        <div className="row"><button className="openstock" onClick={() => openStock(d)}>Open</button>
          <button onClick={async () => { const f = await db.dataset(d.id); if (f) saveFile(`${d.symbol}_${d.exchange}_${d.base}.csv`, csvBlob(toCSV([['Date','Symbol','Open','High','Low','Close','Volume'], ...f.candles.map(c => [c.t, d.symbol, c.o, c.h, c.l, c.c, c.v])]))); }}>CSV</button>
          <button onClick={async () => { const f = await db.dataset(d.id); if (f) saveFile(`${d.symbol}_${d.exchange}_${d.base}.xlsx`, await (await import('../data/xlsxWrite')).toXLSX([['Date','Symbol','Open','High','Low','Close','Volume'], ...f.candles.map(c => [c.t, d.symbol, c.o, c.h, c.l, c.c, c.v])])); }}>Excel</button>
          <button onClick={() => { if (confirm(`Delete ${d.symbol} ${TF_LABEL[d.base]} data?`)) db.deleteDataset(d.id).then(refreshData); }}>Delete</button></div>
      </div>)}
      {list.length > limit && <button className="wide" onClick={() => setLimit(limit + 100)}>Show more</button>}
      {metas.length > 0 && <button className="wide" onClick={async () => { if (!confirm('Delete ALL stored price data?')) return; for (const d of metas) await db.deleteDataset(d.id); await refreshData(); }}>Delete all price data</button>}
    </section>
  </>;
}

const THEME_PRESETS = [
  { name: 'Black', hex: '#9ca3af', bg: '#050507' },
  { name: 'Maroon', hex: '#e8456b', bg: '#16070c' },
  { name: 'Red', hex: '#ef4444', bg: '#1a0608' },
  { name: 'Yellow', hex: '#eab308', bg: '#1a1604' },
  { name: 'Blue', hex: '#3b82f6', bg: '#050b18' },
  { name: 'Emerald', hex: '#10b981', bg: '#04140e' },
  { name: 'Purple', hex: '#a855f7', bg: '#0e0619' },
];

function hexToRgb(hex: string) {
  const h = (hex || '#000000').replace('#', '');
  const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
  return {
    r: parseInt(full.slice(0, 2), 16) || 0,
    g: parseInt(full.slice(2, 4), 16) || 0,
    b: parseInt(full.slice(4, 6), 16) || 0,
  };
}

function applyCustomTheme(accentHex: string, bgHex: string) {
  const root = document.documentElement;
  const a = hexToRgb(accentHex);
  const bg = hexToRgb(bgHex);
  const isPureBlack = bgHex.toLowerCase() === '#050507' || (bg.r < 12 && bg.g < 12 && bg.b < 14);
  const glow = isPureBlack
    ? `linear-gradient(160deg, ${bgHex} 0%, #09090d 55%, #020203 100%)`
    : `radial-gradient(circle at 15% 10%, rgba(${a.r}, ${a.g}, ${a.b}, 0.22), transparent 40%), radial-gradient(circle at 85% 90%, rgba(${a.r}, ${a.g}, ${a.b}, 0.16), transparent 45%), linear-gradient(155deg, ${bgHex} 0%, rgb(${Math.min(255, bg.r + 14)}, ${Math.min(255, bg.g + 14)}, ${Math.min(255, bg.b + 14)}) 55%, ${bgHex} 100%)`;
  const card = isPureBlack
    ? 'rgba(18, 18, 22, 0.88)'
    : `rgba(${Math.min(255, bg.r + 18)}, ${Math.min(255, bg.g + 18)}, ${Math.min(255, bg.b + 18)}, 0.72)`;
  const soft = isPureBlack
    ? 'rgba(28, 28, 34, 0.86)'
    : `rgba(${Math.min(255, bg.r + 28)}, ${Math.min(255, bg.g + 28)}, ${Math.min(255, bg.b + 28)}, 0.68)`;

  root.style.setProperty('--acc', accentHex);
  root.style.setProperty('--acc-2', accentHex);
  root.style.setProperty('--bg', bgHex);
  root.style.setProperty('--bg-glow', glow);
  root.style.setProperty('--card', card);
  root.style.setProperty('--card-solid', bgHex);
  root.style.setProperty('--soft', soft);
  root.style.setProperty('--line', `rgba(${a.r}, ${a.g}, ${a.b}, 0.28)`);
  root.style.setProperty('--line-strong', `rgba(${a.r}, ${a.g}, ${a.b}, 0.48)`);

  root.style.setProperty('background-color', bgHex, 'important');
  root.style.setProperty('background-image', glow, 'important');
  document.body.style.setProperty('background-color', bgHex, 'important');
  document.body.style.setProperty('background-image', glow, 'important');

  const rootEl = document.getElementById('root');
  if (rootEl) {
    rootEl.style.setProperty('background-color', bgHex, 'important');
    rootEl.style.setProperty('background-image', glow, 'important');
  }

  try {
    localStorage.setItem('legend_pro_accent', accentHex);
    localStorage.setItem('legend_pro_bg', bgHex);
  } catch { /* optional */ }
}

export function Settings() {
  const { settings, setSettings, refreshData } = useApp();
  const [msg, setMsg] = useState('');
  const [accent, setAccent] = useState(() => {
    try { return localStorage.getItem('legend_pro_accent') || '#e8456b'; } catch { return '#e8456b'; }
  });
  const [bgColor, setBgColor] = useState(() => {
    try { return localStorage.getItem('legend_pro_bg') || '#16070c'; } catch { return '#16070c'; }
  });
  useEffect(() => {
    applyCustomTheme(accent, bgColor);
  }, [accent, bgColor]);
  const set = (p: Partial<AppSettings>) => setSettings({ ...settings, ...p });
  return <>
    <section><h2>Appearance</h2>
      <label className="mini">Theme<select id="theme" value={settings.theme} onChange={e => set({ theme: e.target.value as AppSettings['theme'] })}><option value="dark">Dark</option><option value="light">Light</option><option value="system">Same as phone</option></select></label>
      <div style={{ marginTop: 12 }}>
        <div className="row" style={{ gap: 12, alignItems: 'center' }}>
          <label className="mini" style={{ flex: 1 }}>Background Color (पूरी ऐप का बैकग्राउंड)
            <div className="row" style={{ alignItems: 'center', marginTop: 4 }}>
              <input
                type="color"
                value={bgColor}
                onChange={e => { const v = e.target.value; setBgColor(v); applyCustomTheme(accent, v); }}
                style={{ width: 52, height: 38, padding: 2, borderRadius: 8, cursor: 'pointer' }}
              />
              <span className="muted" style={{ fontSize: 12.5 }}>{bgColor.toUpperCase()}</span>
            </div>
          </label>
          <label className="mini" style={{ flex: 1 }}>Accent Color (बटन, बॉर्डर और ग्लो)
            <div className="row" style={{ alignItems: 'center', marginTop: 4 }}>
              <input
                type="color"
                value={accent}
                onChange={e => { const v = e.target.value; setAccent(v); applyCustomTheme(v, bgColor); }}
                style={{ width: 52, height: 38, padding: 2, borderRadius: 8, cursor: 'pointer' }}
              />
              <span className="muted" style={{ fontSize: 12.5 }}>{accent.toUpperCase()}</span>
            </div>
          </label>
        </div>
        <div className="chips" style={{ marginTop: 10 }}>
          {THEME_PRESETS.map(p => (
            <button
              key={p.name}
              type="button"
              className={bgColor.toLowerCase() === p.bg.toLowerCase() ? 'on' : ''}
              onClick={() => { setAccent(p.hex); setBgColor(p.bg); applyCustomTheme(p.hex, p.bg); }}
            >
              {p.name}
            </button>
          ))}
        </div>
      </div>
      <label className="check" style={{ marginTop: 10 }}><input type="checkbox" checked={settings.animations} onChange={e => set({ animations: e.target.checked })} /> Animations (also off when the phone asks for reduced motion)</label>
    </section>
    <section><h2>Defaults for new chats</h2><div className="row">
      <label className="mini">Result after (candles)<input type="number" min={1} max={250} value={settings.horizon} onChange={e => set({ horizon: Math.max(1, Math.min(250, Math.round(+e.target.value) || 1)) })} /></label>
      <label className="mini">Sideways band ±%<input type="number" min={0} step={0.1} value={settings.sidewaysPct} onChange={e => set({ sidewaysPct: Math.max(0, +e.target.value || 0) })} /></label>
      <label className="mini">Overlapping signals<select value={settings.overlap} onChange={e => set({ overlap: e.target.value as 'all'|'skip' })}><option value="all">Count all</option><option value="skip">Skip</option></select></label>
    </div></section>
    <section><h2>Backup</h2>
      <p className="muted">Price data, chats, saved analyses and settings. No passwords or tokens are included.</p>
      <div className="row">
        <button id="backup" onClick={async () => saveFile('legend-pro-backup.json', new Blob([await exportBackup()], { type: 'application/json' }))}>⭳ Export backup</button>
        <label className="btn">Restore backup<input id="restore" type="file" accept=".json" hidden onChange={async e => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; try { setMsg(await importBackup(await f.text())); await refreshData(); setTimeout(() => location.reload(), 1200); } catch (x) { setMsg((x as Error).message); } }} /></label>
      </div>
      {msg && <div className="note">{msg}</div>}
    </section>
  </>;
}
