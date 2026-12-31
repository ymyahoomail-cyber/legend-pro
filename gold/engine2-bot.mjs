// Engine 2: standalone XAUUSD PAPER-trade Telegram bot. Zero npm packages.
// Runs on Render through gold/engine2-server.mjs. Does not touch Engine 1.
import fs from 'node:fs';
import { fromBars, resample, prepare, htfTrend, trendAt, signalAt, SETUPS, MIN_BARS } from './engine2-scalp.mjs';

const RULES_PATH = 'gold/engine2-rules.json';
const STATE_PATH = 'gold/engine2-state.json';
const TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const CHAT = (process.env.TELEGRAM_CHAT_ID || '').trim();
const WINDOW = 3000; // candles used for every signal, live and backtest
const M1 = 60000, M5 = 300000, H1 = 3600000, IST = 19800000;

const rules = JSON.parse(fs.readFileSync(RULES_PATH, 'utf8'));
const OLD = rules.strategies; // the original four, logic unchanged
const SC = rules.scalp;
const SCALPS = rules.scalps.map((x) => ({ ...x, name: `${SETUPS[x.setup][0]} | ${x.tf}m${x.htf ? ` + ${x.htf}m trend` : ''}`, scalp: true }));
const STRATS = [...OLD, ...SCALPS];
const cfgOf = (id) => STRATS.find((x) => x.id === id);
const istStr = (ms) => new Date(ms + IST).toISOString().slice(0, 16).replace('T', ' ') + ' IST';
const istDay = (ms) => new Date(ms + IST).toISOString().slice(0, 10);
const f2 = (x) => x.toFixed(2);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const nameOf = (id) => cfgOf(id)?.name || id;
const emptyStats = () => ({ total: 0, wins: 0, losses: 0, be: 0, timed: 0, hit05: 0, netR: 0 });

function loadState() {
  let s = {};
  // A broken state file must stop the run, otherwise it would be overwritten with an empty one.
  if (fs.existsSync(STATE_PATH)) s = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  const state = {
    serial: 0, paused: false, enabledStrategies: {}, openTrades: {}, stats: emptyStats(), byStrategy: {}, closedTrades: [], lastSignalTs: {},
    slDay: {}, outbox: [], tgOffset: 0, lastBarTs: 0, lastPrice: 0, lastRunAt: 0,
    lastDailyReportDate: '', lastScanAt: 0, tfSeen: {}, lastErrorAlert: 0, lastStaleAlert: 0, lastNewsWarn: '', why: {}, backtest: null, wantBacktest: false, ...s,
  };
  for (const x of STRATS) {
    state.enabledStrategies[x.id] ??= x.enabled !== false;
    state.openTrades[x.id] ??= null;
    state.byStrategy[x.id] = { ...emptyStats(), ...(state.byStrategy[x.id] || {}) };
  }
  return state;
}
const saveState = (s) => fs.writeFileSync(STATE_PATH, JSON.stringify(s, null, 2) + '\n');

async function tg(method, body) {
  const res = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
  });
  const j = await res.json();
  if (!j.ok) throw new Error(`Telegram ${method}: ${j.error_code} ${j.description}`);
  return j.result;
}

function queue(state, text) {
  let part = '';
  for (const line of String(text).split('\n')) {
    if (part && part.length + line.length > 3500) { state.outbox.push(part); part = ''; }
    part += (part ? '\n' : '') + line;
  }
  if (part) state.outbox.push(part);
}

async function flush(state) {
  while (state.outbox.length) {
    try {
      await tg('sendMessage', { chat_id: CHAT, text: state.outbox[0].slice(0, 4000), parse_mode: 'HTML' });
      state.outbox.shift();
    } catch (e) {
      console.error('[TELEGRAM]', e.message);
      state.outbox = state.outbox.slice(-100);
      process.exitCode = 1; // red run, message stays queued
      return;
    }
  }
}

function statLine(s) {
  if (!s.total) return '0 closed trades';
  const pct = (n) => ((100 * n) / s.total).toFixed(1) + '%';
  return `${s.total} closed | 1:1 ${pct(s.wins)} | 1:0.50 ${pct(s.hit05)} | W ${s.wins} L ${s.losses} CTC ${s.be} Time ${s.timed} | Net R ${f2(s.netR)}`;
}
const tradeText = (t) =>
  `<b>#${t.id} ${t.dir} [${t.sid}]</b>\nEntry ${f2(t.entry)} | SL ${f2(t.sl)}${t.ctc ? ' (CTC)' : ''}\n` +
  `T1 1:0.50 ${f2(t.tp05)}${t.hit05 ? ' ✅' : ''} | T2 1:1 ${f2(t.tp1)}\nOpened ${istStr(t.openedAt)}`;

function command(state, text) {
  const [raw, a] = text.trim().split(/\s+/);
  const cmd = (raw || '').toLowerCase().split('@')[0];
  const arg = (a || '').toUpperCase();
  const ids = STRATS.map((x) => x.id);
  const openList = ids.map((id) => state.openTrades[id]).filter(Boolean);
  const total = (id) => state.byStrategy[id]?.total || 0;
  if (cmd === '/start' || cmd === '/help') {
    return `<b>Gold Engine 2 (PAPER)</b>\n/status /open /stats /why ID /backtest [ID]\n/trade 5\n/on ID | /off ID\n/off scalp | /on scalp | /off all | /on all\n/pause /resume\n\nID list /status me hai. Reply 2-10 sec me (Render).`;
  }
  if (cmd === '/status') {
    return `<b>Engine 2 Status</b>\nMode: PAPER | Paused: ${state.paused ? 'YES' : 'NO'}\nLast scan: ${state.lastScanAt ? istStr(state.lastScanAt) : 'n/a'}\n` +
      `Price (GC futures): ${state.lastPrice ? f2(state.lastPrice) : 'n/a'}\nSerial #: ${state.serial} | Open: ${openList.length}\n` +
      `Closed: ${state.stats.total} | Net R ${f2(state.stats.netR)}\n\n` + ids.map((id) => `${state.enabledStrategies[id] ? '✅' : '❌'} ${id}`).join('\n');
  }
  if (cmd === '/open') return openList.length ? openList.map(tradeText).join('\n\n') : 'Koi open paper trade nahi.';
  if (cmd === '/stats') {
    const used = ids.filter(total);
    return `<b>Live paper stats</b>\n<b>Overall</b>: ${statLine(state.stats)}\n\n` + (used.length ? used.map((id) => `<b>${id}</b>: ${statLine(state.byStrategy[id])}`).join('\n') : 'Abhi kisi strategy ka closed trade nahi.');
  }
  if (cmd === '/why') {
    if (arg && ids.includes(arg)) return `<b>${arg}</b>\n${esc(state.why[arg] || 'abhi data nahi')}`;
    return '<b>Last candle: pass ✅ / fail ❌</b>\n' + OLD.map((x) => `<b>${x.id}</b>\n${esc(state.why[x.id] || 'n/a')}`).join('\n\n') + '\n\nScalp ke liye: /why ID';
  }
  if (cmd === '/backtest') {
    const one = arg && cfgOf(arg);
    if (one) return `<b>${one.id}</b> — ${esc(one.name)}\n${backtestFull(one)}`;
    return `<b>Backtest ${esc(rules.bt_period)}</b>\nT1% | T2% | trades/din | avg R\n` +
      STRATS.map((x) => `${x.id}: ${x.bt.t1} | ${x.bt.t2} | ${x.bt.per_day} | ${x.bt.avg_r}`).join('\n') + '\n\nMinus avg R = lambe data par nuksaan. Detail: /backtest ID';
  }
  if (cmd === '/trade') {
    const n = Number(a);
    const t = openList.find((x) => x.id === n) || state.closedTrades.find((x) => x.id === n);
    return t ? tradeText(t) + `\n${esc(nameOf(t.sid))}` + (t.result ? `\nResult: ${t.result} @ ${f2(t.exit)} | ${f2(t.netR)}R\nClosed ${istStr(t.closedAt)}` : '\nStatus: OPEN') : 'Trade nahi mila.';
  }
  if (cmd === '/pause' || cmd === '/resume') { state.paused = cmd === '/pause'; return state.paused ? 'Naye signal band. Open trade track hote rahenge.' : 'Signals chalu.'; }
  if (cmd === '/on' || cmd === '/off') {
    const list = arg === 'ALL' ? ids : arg === 'SCALP' ? SCALPS.map((x) => x.id) : ids.filter((x) => x === arg);
    if (!list.length) return 'Sahi ID likho (/status me list hai), ya scalp / all';
    for (const id of list) state.enabledStrategies[id] = cmd === '/on';
    return `${list.length > 4 ? `${list.length} strategies` : list.join(', ')}: ${cmd === '/on' ? 'ON ✅' : 'OFF ❌'}`;
  }
  return 'Command samajh nahi aaya. /help';
}

async function poll(state) {
  try {
    const updates = await tg('getUpdates', { offset: state.tgOffset, timeout: 0 });
    for (const u of updates) {
      state.tgOffset = u.update_id + 1;
      if (String(u.message?.chat?.id) === CHAT && u.message.text) queue(state, command(state, u.message.text));
    }
  } catch (e) {
    console.error('[TG POLL]', e.message);
    process.exitCode = 1;
  }
}

async function fetchBars(interval = '5m', range = '1mo', min = 800) {
  let lastErr;
  for (const host of ['query1', 'query2']) {
    try {
      const res = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(rules.data_symbol)}?interval=${interval}&range=${range}`,
        { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
      const r = (await res.json()).chart.result[0];
      const q = r.indicators.quote[0];
      const bars = [];
      (r.timestamp || []).forEach((t, i) => {
        if ([q.open[i], q.high[i], q.low[i], q.close[i]].some((v) => v == null)) return;
        bars.push({ ts: t * 1000, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i], v: q.volume?.[i] || 0 });
      });
      if (bars.length < min) throw new Error(`Yahoo returned only ${bars.length} candles`);
      return bars;
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

const ema = (v, p) => { const k = 2 / (p + 1); const out = [v[0]]; for (let i = 1; i < v.length; i++) out.push(v[i] * k + out[i - 1] * (1 - k)); return out; };

function atrRsi(bars, period = 14) {
  let atr = 0, g = 0, l = 0;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], p = bars[i - 1], d = b.c - p.c;
    const tr = Math.max(b.h - b.l, Math.abs(b.h - p.c), Math.abs(b.l - p.c));
    const w = Math.min(i, period);
    atr += (tr - atr) / w; g += (Math.max(0, d) - g) / w; l += (Math.max(0, -d) - l) / w;
  }
  return { atr, rsi: l === 0 ? 100 : 100 - 100 / (1 + g / l) };
}

// 1h candles built from CLOSED 5m candles; the unfinished hour is never used.
function hourly(bars, asOf) {
  const out = [];
  for (const b of bars) {
    const k = Math.floor(b.ts / H1) * H1;
    if (k + H1 > asOf) break;
    const c = out[out.length - 1];
    if (!c || c.ts !== k) out.push({ ts: k, c: b.c }); else c.c = b.c;
  }
  return out;
}

function evaluate(bars) {
  const b = bars[bars.length - 1], p = bars[bars.length - 2];
  const hc = hourly(bars, b.ts + M5).map((x) => x.c);
  if (hc.length < 60) return null;
  const e21 = ema(hc, 21).at(-1), e50 = ema(hc, 50).at(-1);
  const e12 = ema(hc, 12), e26 = ema(hc, 26);
  const macd = e12.map((v, i) => v - e26[i]);
  const hist = macd.at(-1) - ema(macd, 9).at(-1);
  const close = hc.at(-1);
  const trend = e21 > e50 && close > e21 ? 1 : e21 < e50 && close < e21 ? -1 : 0;

  // Levels come from the 20 candles BEFORE the previous candle, so a sweep by the previous candle can count.
  const w = bars.slice(-22, -2);
  const hi = Math.max(...w.map((x) => x.h)), lo = Math.min(...w.map((x) => x.l));
  const hiB = Math.max(hi, p.h), loB = Math.min(lo, p.l);
  const { atr, rsi } = atrRsi(bars.slice(-100));
  const m21 = ema(bars.slice(-150).map((x) => x.c), 21).at(-1);
  const range = b.h - b.l || 1e-9, body = Math.abs(b.c - b.o);
  const hr = new Date(b.ts).getUTCHours();
  const kz = hr >= rules.killzone_utc[0] && hr < rules.killzone_utc[1];

  const checks = (d) => {
    const up = d === 1;
    const sweep = up ? (b.l < lo || p.l < lo) && b.c > lo : (b.h > hi || p.h > hi) && b.c < hi;
    const reject = up ? b.l <= lo * 1.0005 && (Math.min(b.o, b.c) - b.l) / range > 0.35
      : b.h >= hi * 0.9995 && (b.h - Math.max(b.o, b.c)) / range > 0.35;
    const candle = up ? b.c > b.o && (b.c > p.h || body / range > 0.55) : b.c < b.o && (b.c < p.l || body / range > 0.55);
    const t = trend === d, m = up ? hist > 0 : hist < 0;
    const pull = up ? b.l <= m21 && b.c > m21 && b.c > b.o : b.h >= m21 && b.c < m21 && b.c < b.o;
    const brk = up ? b.c > hiB && p.c <= hiB : b.c < loB && p.c >= loB;
    return {
      CORE: { '1hTrend': t, '1hMACD': m, Sweep: sweep },
      SNIPER: { '1hTrend': t, '1hMACD': m, Sweep: sweep, Rejection: reject, RSI: rsi >= 35 && rsi <= 65, Candle: candle, Killzone: kz },
      PULLBACK: { '1hTrend': t, Pullback: pull, Killzone: kz },
      BREAKOUT: { '1hTrend': t, '1hMACD': m, Breakout: brk, Body: body / range > 0.55 },
    };
  };
  return { atr, sides: { BUY: checks(1), SELL: checks(-1) }, trend };
}

function closeTrade(state, t, result, price, when) {
  const s = state.byStrategy[t.sid];
  const r = (t.dir === 'BUY' ? price - t.entry : t.entry - price) / t.risk - rules.spread_usd / t.risk;
  for (const x of [s, state.stats]) {
    x.total++;
    if (result === 'WIN') x.wins++; else if (result === 'LOSS') x.losses++; else if (result === 'CTC') x.be++; else x.timed++;
    if (t.hit05) x.hit05++;
    x.netR = +(x.netR + r).toFixed(3);
  }
  if (result === 'LOSS') { const k = `${istDay(when)}|${t.sid}`; state.slDay[k] = (state.slDay[k] || 0) + 1; }
  state.closedTrades.unshift({ ...t, result, exit: price, netR: +r.toFixed(3), closedAt: when });
  state.closedTrades.length = Math.min(state.closedTrades.length, 1000);
  state.openTrades[t.sid] = null;
  queue(state, `<b>[PAPER CLOSE] #${t.id} ${t.dir} — ${result}</b>\nStrategy: ${t.sid} — ${esc(nameOf(t.sid))}\nEntry ${f2(t.entry)} → Exit ${f2(price)} | ${f2(r)}R (spread ke baad)\n${statLine(s)}\nOverall: ${statLine(state.stats)}\nTime: ${istStr(when + (cfgOf(t.sid)?.scalp ? M1 : M5))}`);
}

// Walks every closed candle since entry, so nothing is lost when a run is late.
function manage(state, bars, list = OLD) {
  const dur = bars.length > 1 ? bars.at(-1).ts - bars.at(-2).ts : M5;
  for (const cfg of list) {
    const t = state.openTrades[cfg.id];
    if (!t) continue;
    const up = t.dir === 'BUY';
    for (const b of bars) {
      if (b.ts < t.nextTs) continue;
      t.nextTs = b.ts + (cfg.scalp ? M1 : M5);
      // session break / weekend: a scalp is closed at the last price before the gap
      if (cfg.scalp && t.prevTs && b.ts - t.prevTs > 1800000) { closeTrade(state, t, 'TIME', t.prevClose, t.prevTs); break; }
      t.prevTs = b.ts; t.prevClose = b.c;
      const gapSl = up ? b.o <= t.sl : b.o >= t.sl;
      if (gapSl || (up ? b.l <= t.sl : b.h >= t.sl)) { closeTrade(state, t, t.ctc ? 'CTC' : 'LOSS', gapSl ? b.o : t.sl, b.ts); break; }
      if (!t.hit05 && (up ? b.h >= t.tp05 : b.l <= t.tp05)) {
        t.hit05 = true;
        if (cfg.scalp || !rules.ctc_usd) { t.ctc = true; t.sl = t.entry; }
        queue(state, `🎯 T1 (1:0.50) HIT — Serial #${t.id}\n${t.dir} XAUUSD | ${t.sid} — ${esc(nameOf(t.sid))}\nPrice ${f2(t.tp05)}\n` +
          `${t.ctc ? '🛡️ SL moved to CTC (Entry)' : 'SL'}: ${f2(t.sl)}\nHolding for T2 1:1: ${f2(t.tp1)}\nTime: ${istStr(b.ts + (cfg.scalp ? M1 : M5))}`);
      }
      if (up ? b.h >= t.tp1 : b.l <= t.tp1) { closeTrade(state, t, 'WIN', t.tp1, b.ts); break; }
      if (!cfg.scalp && !t.ctc && rules.ctc_usd > 0 && (up ? b.h - t.entry : t.entry - b.l) >= rules.ctc_usd) {
        t.ctc = true; t.sl = t.entry;
        queue(state, `🔒 #${t.id} [${t.sid}] +$${rules.ctc_usd} mila: SL ko entry ${f2(t.entry)} par lao (CTC). Target ${f2(t.tp1)}`);
      }
      if (b.ts - t.openedAt >= (cfg.scalp ? SC.max_hold_min * 60000 : rules.max_hold_hours * H1)) { closeTrade(state, t, 'TIME', b.c, b.ts); break; }
    }
  }
}

const blackout = (now) => (rules.news_events_utc || []).find((e) => Math.abs(now - Date.parse(e.utc)) <= rules.news_window_min * 60000);

const backtestLine = (id) => { const x = cfgOf(id).bt; return `T1 ${x.t1}% | T2 ${x.t2}% | ${x.n} trades | avg ${x.avg_r}R (2010-26)`; };
const backtestFull = (c) => { const x = c.bt; return `${x.n} trades | ${x.per_day}/din\nT1 1:0.50 ${x.t1}% | T2 1:1 ${x.t2}%\nW ${x.win} L ${x.loss} CTC ${x.ctc} Time ${x.time}\nNet R ${x.net_r} | avg ${x.avg_r}R | 2023-26 avg ${x.recent_avg_r}R` + (x.max_dd_r ? `\nMax DD ${x.max_dd_r}R | Best ${x.best} | Worst ${x.worst} session` : ''); };

function signals(state, closed, raw, now) {
  const bar = closed.at(-1);
  if (!bar) return;
  const ev = evaluate(closed.slice(-WINDOW));
  if (!ev) return;
  const age = (now - (bar.ts + M5)) / 60000;
  const price = raw.at(-1).c;
  for (const cfg of OLD) {
    const id = cfg.id;
    let dir = null;
    const lines = [];
    for (const side of ['BUY', 'SELL']) {
      const checks = Object.entries(ev.sides[side][id] || {});
      if (checks.length && checks.every(([, ok]) => ok)) dir = side;
      lines.push(`${side}: ` + checks.map(([n, ok]) => `${ok ? '✅' : '❌'}${n}`).join(' '));
    }
    const news = blackout(now);
    const block = !dir ? 'conditions poori nahi'
      : !state.enabledStrategies[id] ? 'strategy OFF'
      : state.paused ? 'bot paused'
      : state.openTrades[id] ? 'is strategy ka trade pehle se open'
      : age > rules.max_signal_age_min ? 'candle purani'
      : news ? `news blackout (${news.name})`
      : bar.ts - (state.lastSignalTs[id] || 0) < rules.cooldown_min * 60000 ? 'cooldown'
      : (state.slDay[`${istDay(now)}|${id}`] || 0) >= rules.daily_sl_cap ? 'daily SL cap'
      : '';
    state.why[id] = `${lines.join('\n')}\nNateeja: ${block || dir + ' signal bana'} (${istStr(bar.ts + M5)})`;
    if (block) continue;

    const up = dir === 'BUY', sign = up ? 1 : -1;
    const risk = cfg.sl_atr * ev.atr;
    const t = {
      id: ++state.serial, sid: id, dir, entry: price, risk, sl: price - sign * risk,
      tp05: price + sign * risk * 0.5, tp1: price + sign * risk, hit05: false, ctc: false,
      openedAt: now, nextTs: raw.at(-1).ts + M5,
    };
    state.openTrades[id] = t;
    state.lastSignalTs[id] = bar.ts;
    queue(state, `<b>[PAPER TRADE] ${up ? '🟢' : '🔴'} #${t.id} ${dir} XAUUSD</b>\nStrategy: ${id} — ${esc(cfg.name)}\n` +
      `Entry ${f2(t.entry)} (GC futures)\nSL ${f2(t.sl)} (${f2(risk)} pts / ${(100 * risk / price).toFixed(2)}%)\n` +
      `T1 1:0.50 ${f2(t.tp05)} (${f2(risk / 2)} pts)\nT2 1:1 ${f2(t.tp1)} (${f2(risk)} pts)\n` +
      `CTC: ${rules.ctc_usd ? `+$${rules.ctc_usd} par` : 'T1 hit par'} SL = entry\n` +
      `Live: ${statLine(state.byStrategy[id])}\nBacktest: ${backtestLine(id)}\nSignal time: ${istStr(now)}\nCandle close: ${istStr(bar.ts + M5)} | Data ${Math.round(age)} min purana`);
  }
}

function scalpSignals(state, m1, m5, now) {
  const price = m1.at(-1).c, last1 = m1.at(-1).ts;
  const base = { 1: m1.filter((b) => b.ts % M1 === 0 && b.ts + M1 <= now), 5: m5.filter((b) => b.ts % M5 === 0 && b.ts + M5 <= now) };
  const series = { 1: fromBars(base[1]), 5: fromBars(base[5]) };
  const asOf = { 1: base[1].at(-1).ts + M1, 5: base[5].at(-1).ts + M5 };
  const htfs = {};
  const news = blackout(now);
  for (const tf of [...new Set(SCALPS.map((x) => x.tf))]) {
    const src = tf < 5 ? 1 : 5;
    const s = tf === src ? series[src] : resample(series[src], tf, asOf[src]);
    const i = s.n - 1;
    if (i < MIN_BARS) continue;
    const barTs = s.t[i], closeTs = barTs + tf * M1;
    if (barTs <= (state.tfSeen[tf] || 0)) continue; // this candle was already checked
    state.tfSeen[tf] = barTs;
    const x = prepare(s), age = (now - closeTs) / 60000;
    for (const cfg of SCALPS.filter((c) => c.tf === tf)) {
      const id = cfg.id;
      const d = signalAt(cfg.setup, s, x, i);
      let trendOk = true;
      if (d && cfg.htf) {
        htfs[cfg.htf] ||= htfTrend(series[5], cfg.htf, asOf[5]);
        trendOk = trendAt(htfs[cfg.htf], closeTs, { j: -1 }) === d;
      }
      const block = !d ? 'setup nahi bana (ya market dead / ATR low)'
        : !trendOk ? `${cfg.htf}m trend saath nahi`
        : !state.enabledStrategies[id] ? 'strategy OFF'
        : state.paused ? 'bot paused'
        : state.openTrades[id] ? 'is strategy ka trade pehle se open'
        : age > SC.max_signal_age_min ? 'candle purani'
        : news ? `news blackout (${news.name})`
        : state.lastSignalTs[id] === barTs ? 'is candle par signal ho chuka'
        : '';
      state.why[id] = `${d ? `✅ setup ${d === 1 ? 'BUY' : 'SELL'}` : '❌ setup'}${d && cfg.htf ? ` | ${trendOk ? '✅' : '❌'} ${cfg.htf}m trend` : ''}\nNateeja: ${block || 'signal bana'} (${istStr(closeTs)})`;
      if (block) continue;
      const t = {
        id: ++state.serial, sid: id, dir: d === 1 ? 'BUY' : 'SELL', entry: price, risk: SC.sl_usd, sl: price - d * SC.sl_usd,
        tp05: price + d * SC.t1_usd, tp1: price + d * SC.t2_usd, hit05: false, ctc: false, openedAt: now, nextTs: last1 + M1,
      };
      state.openTrades[id] = t;
      state.lastSignalTs[id] = barTs;
      queue(state, `<b>[PAPER TRADE] ${d === 1 ? '🟢' : '🔴'} #${t.id} ${t.dir} XAUUSD</b>\nStrategy: ${id} — ${esc(cfg.name)}\n` +
        `Entry ${f2(t.entry)} (GC futures)\nSL ${f2(t.sl)} ($${SC.sl_usd} / ${(100 * SC.sl_usd / price).toFixed(2)}%)\n` +
        `T1 1:0.50 ${f2(t.tp05)} → SL = entry\nT2 1:1 ${f2(t.tp1)}\nLive: ${statLine(state.byStrategy[id])}\n` +
        `Backtest: ${backtestLine(id)}\nSignal: ${istStr(now)} | Data ${Math.round(age)} min purana`);
    }
  }
}

// COMEX gold: closed Saturday, Friday after 17:00 NY, Sunday before 18:00 NY, daily 17:00-18:00 NY.
function marketShouldBeOpen(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  const h = +p.hour;
  if (p.weekday === 'Sat') return false;
  if (p.weekday === 'Sun') return h >= 19;
  if (p.weekday === 'Fri') return h < 17;
  return h < 17 || h >= 19;
}

function heartbeat(state, now) {
  const hr = new Date(now + IST).getUTCHours();
  if (hr < rules.heartbeat_hour_ist || state.lastDailyReportDate === istDay(now)) return;
  state.lastDailyReportDate = istDay(now);
  const day = state.closedTrades.filter((t) => now - t.closedAt < 86400000);
  queue(state, `💓 <b>Engine 2 zinda hai</b> — ${istStr(now)}\nPichhle 24h: ${day.length} closed, Net R ${f2(day.reduce((a, t) => a + t.netR, 0))}\n` +
    `Strategies ON: ${STRATS.filter((x) => state.enabledStrategies[x.id]).length}/${STRATS.length}\nDetail: /stats`);
}

async function main() {
  if (!TOKEN || !CHAT) throw new Error('TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID secret missing');
  const state = loadState();
  const now = Date.now();
  try {
    if (process.env.TEST_PING === 'true') queue(state, `🧪 Engine 2 test OK — ${istStr(now)}`);
    await poll(state);
    // Commands are answered on every call; Yahoo is asked at most once per scan_sec.
    if (now - state.lastScanAt >= SC.scan_sec * 1000) try {
      state.lastScanAt = now;
      const [raw, m1] = await Promise.all([fetchBars(), fetchBars('1m', '5d', 300)]);
      const closed = raw.filter((b) => b.ts % M5 === 0 && b.ts + M5 <= now);
      const last = closed.at(-1);
      state.lastPrice = m1.at(-1).c;
      manage(state, closed, OLD);
      manage(state, m1.filter((b) => b.ts % M1 === 0 && b.ts + M1 <= now), SCALPS);
      if (last.ts > state.lastBarTs) {
        signals(state, closed, raw, now);
        state.lastBarTs = last.ts;
      }
      scalpSignals(state, m1, raw, now);
      const ageMin = (now - last.ts - M5) / 60000;
      if (ageMin > 40 && marketShouldBeOpen(now) && now - state.lastStaleAlert > 6 * H1) {
        state.lastStaleAlert = now;
        queue(state, `⚠️ Data purana hai: last candle ${istStr(last.ts)}. Holiday ya Yahoo problem.`);
      }
    } catch (e) {
      console.error('[DATA]', e.message);
      process.exitCode = 1;
      if (now - state.lastErrorAlert > H1) { state.lastErrorAlert = now; queue(state, `⚠️ Engine 2 data error: ${esc(e.message)}`); }
    }
    heartbeat(state, now);
    if (!(rules.news_events_utc || []).some((e) => Date.parse(e.utc) > now) && state.lastNewsWarn !== istDay(now)) {
      state.lastNewsWarn = istDay(now);
      queue(state, '⚠️ News blackout list me koi aane wali date nahi bachi (engine2-rules.json).');
    }
    for (const k of Object.keys(state.slDay)) if (!k.startsWith(istDay(now)) && !k.startsWith(istDay(now - 86400000))) delete state.slDay[k];
    state.lastRunAt = now;
    await flush(state);
  } finally {
    saveState(state);
  }
  console.log(`[OK] bar=${state.lastBarTs ? istStr(state.lastBarTs) : 'n/a'} price=${state.lastPrice} serial=${state.serial}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
