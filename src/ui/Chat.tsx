import React, { lazy, memo, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Chat as ChatT, Msg, Query } from '../types';
import {
  askAIScreener,
  attachChatCsvFiles,
  clearChatCsvs,
  formatCsvWelcome,
  getActiveChatCsv,
  getChatCsvList,
  getLastUploadedCsvFiles,
  removeChatCsv,
  respond,
  setActiveChatCsvId,
  titleFor,
  uid,
} from './brain';
import { useApp } from './ctx';

const card = (name: 'StockCard'|'RulesCard'|'ResultCard'|'AskAI') =>
  lazy(() => import('./cards').then(m => ({ default: m[name] as React.ComponentType<any> })));
const StockCard = card('StockCard'), RulesCard = card('RulesCard'), ResultCard = card('ResultCard'), AskAI = card('AskAI');
const ImportPanel = lazy(() => import('./ImportPanel'));

const EXAMPLES = [
  'RELIANCE',
  'weekly chart me 3 red candles ke baad green candle',
  'Thursday ko konsa stock 2% up huwa tha',
  'साप्ताहिक चार्ट में 3 लाल कैंडल के बाद हरी कैंडल',
];
const QUICK_SHARES = ['RELIANCE', 'TCS', 'WIPRO', 'INFY', 'ADANIGREEN', 'HDFCBANK', 'MRF', 'SBIN'];
/** Files waiting for their import card; File objects cannot be stored in chat history. */
const attached = new Map<string, File[]>();
/** Raw uploaded CSV/TSV/TXT files per chat so "Save to Charts" can pass them to ImportPanel. */
const lastRawChatFiles = new Map<string, File[]>();

const IMPORT_TO_CHARTS_RE = /^(import\s+csv\s+to\s+charts?|save\s+csv\s+to\s+charts?|save\s+to\s+charts?|open\s+import\s+panel|chart\s+import)$/i;
const CSV_EXT_RE = /\.(csv|tsv|txt)$/i;

/** Splits [[Label|Command]] markers out of a text reply so they render as tappable chips. */
function parseButtons(text: string): { body: string; buttons: { label: string; cmd: string }[] } {
  const buttons: { label: string; cmd: string }[] = [];
  const body = text.replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, (_, label, cmd) => {
    buttons.push({ label: label.trim(), cmd: cmd.trim() });
    return '';
  }).trim();
  return { body, buttons };
}

/** Cards are built only when they come near the screen, which keeps long chats fast. */
function WhenVisible({ children, eager }: { children: React.ReactNode; eager: boolean }) {
  const ref = useRef<HTMLDivElement>(null), [on, setOn] = useState(eager);
  useEffect(() => {
    if (on) return;
    const io = new IntersectionObserver(e => { if (e[0].isIntersecting) setOn(true); }, { rootMargin: '300px' });
    io.observe(ref.current!); return () => io.disconnect();
  }, [on]);
  return <div ref={ref}>{on ? <Suspense fallback={<div className="skeleton" />}>{children}</Suspense> : <div className="skeleton tall" />}</div>;
}

const Message = memo(function Message({ m, last, act }: { m: Msg; last: boolean; act: React.MutableRefObject<Actions> }) {
  const delBtn = (
    <button
      type="button"
      aria-label="Delete message"
      title="Delete message"
      onClick={() => act.current.removeMsg(m.id)}
      style={{
        background: 'transparent',
        border: 'none',
        color: 'var(--muted, #888)',
        fontSize: 12,
        padding: '2px 5px',
        cursor: 'pointer',
        opacity: 0.7,
        alignSelf: 'center',
      }}
    >
      🗑
    </button>
  );

  if (m.role === 'user') {
    return (
      <div className="msg user" style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4 }}>
        {delBtn}
        <div className="bubble">{m.text}</div>
      </div>
    );
  }
  const props = {
    msg: m,
    update: (p: Partial<Msg>) => act.current.update(m.id, p),
    setContext: (q: Query) => act.current.setContext(q),
    reply: (x: Omit<Msg, 'id'|'role'>) => act.current.reply(x),
  };
  const parsed = m.kind === 'text' && m.text ? parseButtons(m.text) : null;
  return (
    <div className="msg ai">
      <div className="avatar" aria-hidden="true">L</div>
      <div className={'bubble' + (m.kind === 'text' || m.kind === 'help' ? '' : ' card')}>
        {m.kind === 'help' && (
          <>
            <p>Main aapke stored market data par candle patterns scan karta hoon, live AI screener chalata hoon, aur uploaded CSV files ka analysis karta hoon. Likh kar poochhiye:</p>
            <ul>
              <li>Stock ka naam: <i>TCS</i> ya <i>INFY BSE</i></li>
              <li><i>Reliance weekly chart me last 5 years, 3 red candles ke baad green candle</i></li>
              <li>Live AI Screener: <i>Thursday ko konsa stock 2% up huwa tha</i></li>
              <li><b>＋</b> se CSV / TSV / TXT attach karke seedha chat me sawaal poochhein (e.g. <i>top 10 return</i>, <i>MARSONS ki detail</i>, <i>win rate &gt; 50</i>)</li>
              <li><b>＋</b> se XLSX / bhavcopy ZIP ya OHLC CSV chart storage me import karein</li>
            </ul>
          </>
        )}
        {m.kind === 'text' && (
          <>
            {parsed?.body && <p className="pre">{parsed.body}</p>}
            {!!parsed?.buttons.length && (
              <div className="chips" style={{ flexWrap: 'wrap', marginTop: 8 }}>
                {parsed.buttons.map((b, i) => (
                  <button key={`${b.cmd}_${i}`} type="button" onClick={() => act.current.send(b.cmd)}>
                    {b.label}
                  </button>
                ))}
              </div>
            )}
            {m.warnings?.map(w => <div className="note warn" key={w}>❓ {w}</div>)}
            {m.askAI && !m.text && (
              <>
                <p className="muted">Example: "3 red candles ke baad green candle". Ya "help" likhiye.</p>
                <Suspense fallback={null}>
                  <AskAI text={m.askAI} query={act.current.context()} reply={props.reply} />
                </Suspense>
              </>
            )}
          </>
        )}
        {m.kind === 'import' && (
          attached.has(m.id) ? (
            <WhenVisible eager>
              <ImportPanel
                files={attached.get(m.id)!}
                onDone={(summary, first) => {
                  attached.delete(m.id);
                  act.current.update(m.id, { kind: 'text', text: summary });
                  if (first) {
                    const q = { ...act.current.context(), symbol: first.symbol, exchange: first.exchange, timeframe: first.base };
                    act.current.setContext(q);
                    act.current.reply({ kind: 'stock', query: q });
                  }
                }}
              />
            </WhenVisible>
          ) : (
            <p className="muted">This file import was not finished. Attach the file again with ＋.</p>
          )
        )}
        {(m.kind === 'stock' || m.kind === 'rules' || m.kind === 'result') && (
          <WhenVisible eager={last}>
            {m.kind === 'stock' ? <StockCard {...props} /> : m.kind === 'rules' ? <RulesCard {...props} /> : <ResultCard {...props} />}
          </WhenVisible>
        )}
        {(m.kind === 'stock' || m.kind === 'result') && m.warnings?.map(w => <div className="note warn" key={w}>❓ {w}</div>)}
      </div>
      {delBtn}
    </div>
  );
});

interface Actions {
  update: (id: string, p: Partial<Msg>) => void;
  removeMsg: (id: string) => void;
  setContext: (q: Query) => void;
  reply: (m: Omit<Msg, 'id'|'role'>) => void;
  context: () => Query;
  send: (t: string) => void;
}

export function Chat({ chat, onChange }: { chat: ChatT; onChange: (c: ChatT) => void }) {
  const { metas } = useApp();
  const [text, setText] = useState(''), [thinking, setThinking] = useState(false), [shown, setShown] = useState(30), [sent, setSent] = useState(0);
  const [listening, setListening] = useState(false);
  const [, setCsvRev] = useState(0);
  const list = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null), recRef = useRef<any>(null);
  const latest = useRef(chat); latest.current = chat;
  const save = (c: ChatT) => { latest.current = c; onChange(c); };
  const act = useRef<Actions>(null!);
  act.current = {
    update: (id, p) => save({ ...latest.current, messages: latest.current.messages.map(m => m.id === id ? { ...m, ...p } : m) }),
    removeMsg: (id) => {
      attached.delete(id);
      save({ ...latest.current, updatedAt: Date.now(), messages: latest.current.messages.filter(m => m.id !== id) });
    },
    setContext: q => { if (JSON.stringify(q) !== JSON.stringify(latest.current.context)) save({ ...latest.current, context: q }); },
    reply: m => {
      save({
        ...latest.current,
        updatedAt: Date.now(),
        context: m.query ?? latest.current.context,
        hasRun: latest.current.hasRun || m.kind === 'result',
        messages: [...latest.current.messages, { id: uid(), role: 'ai', ...m }],
      });
      setSent(n => n + 1);
    },
    context: () => latest.current.context,
    send: (t: string) => send(t),
  };

  function clearCurrentChat() {
    if (!latest.current.messages.length) return;
    if (!window.confirm('Is chat ke saare messages delete karne hain?')) return;
    const chatId = latest.current.id;
    latest.current.messages.forEach(m => attached.delete(m.id));
    clearChatCsvs(chatId);
    lastRawChatFiles.delete(chatId);
    setCsvRev(n => n + 1);
    save({
      ...latest.current,
      title: 'New chat',
      updatedAt: Date.now(),
      hasRun: false,
      messages: [],
    });
  }

  useEffect(() => () => { try { recRef.current?.stop(); } catch { /* ignore */ } }, []);

  useLayoutEffect(() => {
    const el = list.current; if (!el) return;
    const users = el.querySelectorAll<HTMLElement>('.msg.user');
    const target = users[users.length - 1];
    if (target) el.scrollTop = target.offsetTop - 76; else el.scrollTop = 0;
  }, [chat.id, sent]);

  function push(user: string, make: () => { context: Query; message: Msg }) {
    const c = latest.current;
    const activeChatId = c.id;
    const mine: Msg = { id: uid(), role: 'user', kind: 'text', text: user };
    save({ ...c, updatedAt: Date.now(), messages: [...c.messages, mine] });
    setSent(n => n + 1);
    setThinking(true);

    requestAnimationFrame(() => setTimeout(async () => {
      try {
        const r = make(), now = latest.current;
        const msgId = r.message.id;
        const isAIQuery = r.message.kind === 'text' && !!r.message.askAI;
        const hasCsv = !!getActiveChatCsv(activeChatId);
        const initialMsg: Msg = isAIQuery
          ? { ...r.message, text: hasCsv ? 'CSV analyze kar raha hoon...' : 'Scanning...' }
          : r.message;

        save({
          ...now,
          context: r.context,
          hasRun: now.hasRun || r.message.kind === 'result',
          title: now.title === 'New chat' ? titleFor(r.context, user) : now.title,
          messages: [...now.messages, initialMsg],
        });

        if (isAIQuery && r.message.askAI) {
          const finalReply = await askAIScreener(r.message.askAI, {
            chatId: activeChatId,
            onChunk: chunk => act.current.update(msgId, { text: chunk }),
          });
          act.current.update(msgId, { text: finalReply });
        }
      } catch (e) {
        save({
          ...latest.current,
          messages: [...latest.current.messages, { id: uid(), role: 'ai', kind: 'text', text: '⚠ ' + (e as Error).message }],
        });
      }
      setThinking(false);
      setSent(n => n + 1);
    }, 0));
  }

  function openImportPanelForStoredFiles(label: string) {
    const chatId = latest.current.id;
    const stored = getLastUploadedCsvFiles(chatId);
    const raw = stored.length ? stored : (lastRawChatFiles.get(chatId) ?? []);
    if (!raw.length) {
      push(label, () => ({
        context: latest.current.context,
        message: { id: uid(), role: 'ai', kind: 'text', text: 'Import karne ke liye koi uploaded file nahi mili. ＋ se CSV file dobara attach karo.' },
      }));
      return;
    }
    push(label, () => {
      const id = uid();
      attached.set(id, raw);
      return { context: latest.current.context, message: { id, role: 'ai', kind: 'import' } };
    });
  }

  function send(value = text) {
    const t = value.trim(); if (!t || thinking) return;
    setText(''); if (input.current) input.current.style.height = '';
    if (IMPORT_TO_CHARTS_RE.test(t)) {
      openImportPanelForStoredFiles(t);
      return;
    }
    push(t, () => respond(t, latest.current.context, latest.current.hasRun, metas, latest.current.id));
  }

  function toggleVoice() {
    if (listening) { try { recRef.current?.stop(); } catch { /* ignore */ } setListening(false); return; }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) { alert('Is browser me voice input supported nahi hai.'); return; }
    const rec = new SR();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onstart = () => setListening(true);
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    rec.onresult = (e: any) => {
      const said = e.results?.[0]?.[0]?.transcript?.trim() ?? '';
      if (said) setText(prev => (prev ? prev + ' ' : '') + said);
    };
    recRef.current = rec;
    try { rec.start(); } catch { setListening(false); }
  }

  function attach(files: FileList|null) {
    if (!files?.length || thinking) return;
    const all = [...files];
    const csvFiles = all.filter(f => CSV_EXT_RE.test(f.name));
    const otherFiles = all.filter(f => !CSV_EXT_RE.test(f.name));

    // Only XLSX/ZIP attached -> preserve existing ImportPanel flow directly
    if (!csvFiles.length) {
      push(`📎 ${all.length > 3 ? all.length + ' files' : all.map(f => f.name).join(', ')}`, () => {
        const id = uid();
        attached.set(id, all);
        return { context: latest.current.context, message: { id, role: 'ai', kind: 'import' } };
      });
      return;
    }

    const c = latest.current;
    const chatId = c.id;
    const label = `📎 ${all.length > 3 ? all.length + ' files' : all.map(f => f.name).join(', ')}`;
    lastRawChatFiles.set(chatId, [
      ...(lastRawChatFiles.get(chatId) ?? []).filter(prev => !csvFiles.some(f => f.name === prev.name)),
      ...csvFiles,
    ]);

    const mine: Msg = { id: uid(), role: 'user', kind: 'text', text: label };
    save({ ...c, updatedAt: Date.now(), messages: [...c.messages, mine] });
    setSent(n => n + 1);
    setThinking(true);

    requestAnimationFrame(() => setTimeout(async () => {
      try {
        const { added, failed } = await attachChatCsvFiles(chatId, csvFiles);
        setCsvRev(n => n + 1);
        const now = latest.current;
        const extraMsgs: Msg[] = [];

        if (added.length > 0) {
          extraMsgs.push({
            id: uid(),
            role: 'ai',
            kind: 'text',
            text: formatCsvWelcome(added, failed),
          });
        } else if (failed.length > 0) {
          extraMsgs.push({
            id: uid(),
            role: 'ai',
            kind: 'text',
            text: `⚠ CSV Chat Analyzer me load nahi hui: ${failed.join(' | ')}\n[[📥 Open Import Panel|import csv to charts]]`,
          });
        }

        if (otherFiles.length > 0) {
          const id = uid();
          attached.set(id, otherFiles);
          extraMsgs.push({ id, role: 'ai', kind: 'import' });
        }

        save({
          ...now,
          title: now.title === 'New chat' ? titleFor(now.context, `CSV: ${csvFiles[0].name}`) : now.title,
          messages: [...now.messages, ...extraMsgs],
        });
      } catch (e) {
        save({
          ...latest.current,
          messages: [...latest.current.messages, { id: uid(), role: 'ai', kind: 'text', text: '⚠ ' + (e as Error).message }],
        });
      }
      setThinking(false);
      setSent(n => n + 1);
    }, 0));
  }

  const hidden = Math.max(0, chat.messages.length - shown);
  const c = chat.context;
  const csvList = getChatCsvList(chat.id);
  const activeCsv = getActiveChatCsv(chat.id);

  return (
    <div className="chat">
      <div className="messages" ref={list}>
        {!chat.messages.length && (
          <div className="welcome">
            <div className="logo" aria-hidden="true">L</div>
            <h2>What would you like to analyse today?</h2>
            <div className="examples">{EXAMPLES.map(x => <button key={x} onClick={() => send(x)}>{x}</button>)}</div>
          </div>
        )}
        {hidden > 0 && <button className="older" onClick={() => setShown(shown + 30)}>Load {Math.min(30, hidden)} earlier messages</button>}
        {chat.messages.slice(hidden).map((m, i, a) => <Message key={m.id} m={m} last={i >= a.length - 2} act={act} />)}
        {thinking && <div className="msg ai"><div className="avatar">L</div><div className="dots" aria-label="Thinking"><i /><i /><i /></div></div>}
        {!!chat.messages.length && <div className="tail" />}
      </div>
      <div className="composer">
        {csvList.length > 0 && (
          <div className="chips" aria-label="Attached CSV files" style={{ alignItems: 'center' }}>
            {csvList.map(ds => {
              const isOn = activeCsv?.id === ds.id;
              return (
                <div key={ds.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                  <button
                    type="button"
                    className={isOn ? 'on' : ''}
                    title={`${ds.name} (${ds.rowCount} rows, ${ds.headers.length} cols)`}
                    onClick={() => {
                      setActiveChatCsvId(chat.id, ds.id);
                      setCsvRev(n => n + 1);
                    }}
                  >
                    📄 {ds.name} ({ds.rowCount})
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${ds.name}`}
                    style={{ padding: '5px 7px', minHeight: 32, fontSize: 12 }}
                    onClick={() => {
                      removeChatCsv(chat.id, ds.id);
                      lastRawChatFiles.set(
                        chat.id,
                        (lastRawChatFiles.get(chat.id) ?? []).filter(f => f.name !== ds.name)
                      );
                      setCsvRev(n => n + 1);
                    }}
                  >
                    ✕
                  </button>
                </div>
              );
            })}
            <button type="button" onClick={() => send('csv summary')} disabled={thinking}>📋 Summary</button>
            <button type="button" onClick={() => send('csv columns')} disabled={thinking}>🗂 Columns</button>
            <button type="button" onClick={() => send('top 10')} disabled={thinking}>🏆 Top 10</button>
            {activeCsv?.looksLikeOhlc && (
              <button type="button" onClick={() => send('import csv to charts')} disabled={thinking}>📥 Charts Import</button>
            )}
            {csvList.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  clearChatCsvs(chat.id);
                  lastRawChatFiles.delete(chat.id);
                  setCsvRev(n => n + 1);
                }}
              >
                Clear CSV
              </button>
            )}
          </div>
        )}
        <div className="chips" aria-label="Quick shares">
          {QUICK_SHARES.map(s => (
            <button key={s} className={c.symbol === s ? 'on' : ''} onClick={() => send(s)} disabled={thinking}>{s}</button>
          ))}
          {chat.messages.length > 0 && (
            <button
              type="button"
              onClick={clearCurrentChat}
              disabled={thinking}
              style={{ color: '#ef4444', borderColor: '#ef4444' }}
              title="Delete all messages in this chat"
            >
              🗑 Clear Chat
            </button>
          )}
        </div>
        {(c.symbol || c.pattern) && (
          <div className="context">
            {c.symbol && <span>{c.symbol} · {c.exchange}</span>}
            <span>{c.timeframe}</span>
            {c.years && <span>{c.years}y</span>}
            {c.pattern && <span>pattern set</span>}
          </div>
        )}
        <div className="inputbar">
          <label className="icon attach" aria-label="Attach CSV or Excel">
            ＋<input id="attach" type="file" multiple accept=".csv,.tsv,.txt,.xlsx,.zip" onChange={e => { attach(e.target.files); e.target.value = ''; }} />
          </label>
          <textarea
            id="q"
            ref={input}
            rows={1}
            value={text}
            placeholder={listening ? 'Sun raha hoon…' : (activeCsv ? `${activeCsv.name} ke baare me poochho…` : 'Ask Legend Pro')}
            aria-label="Message"
            onChange={e => { setText(e.target.value); e.target.style.height = 'auto'; e.target.style.height = Math.min(e.target.scrollHeight, 130) + 'px'; }}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
          />
          <button type="button" className={'icon mic' + (listening ? ' live' : '')} aria-label={listening ? 'Stop voice input' : 'Voice input'} onClick={toggleVoice}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v3M8 21h8" />
            </svg>
          </button>
          {text.trim() ? (
            <button id="send" className="icon send ready" aria-label="Send" onClick={() => send()}>
              <svg viewBox="0 0 24 24" width="20" height="20">
                <path d="M12 19V5M5 12l7-7 7 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          ) : (
            <button type="button" className={'icon voice-wave' + (listening ? ' live' : '')} aria-label={listening ? 'Stop voice mode' : 'Start voice mode'} onClick={toggleVoice}>
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 10a2.5 2.5 0 0 1 0 4" /><path d="M13 7a6 6 0 0 1 0 10" /><path d="M5 9v6" />
              </svg>
            </button>
          )}
        </div>
        <div className="disclaimer">Educational analysis only — not investment advice.</div>
      </div>
    </div>
  );
}

export default Chat;
