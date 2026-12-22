// Runs the real server against a MOCK Angel One. No real account or market data is involved.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { rm } from 'node:fs/promises';
import { WebSocketServer } from 'ws';
import { createApp, parseTick, nextMidnightIST } from '../server/server.mjs';

const seen = { candles: 0, wsHeaders: null, subs: [], logout: 0 };
let mode = 'ok', mock, wss, app, base, cookie = '', sockets = [];
const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
function packet(token, ltp) {
  const b = Buffer.alloc(123); b[0] = 2; b[1] = 1; b.write(token, 2);
  const put = (v, o) => b.writeBigInt64LE(BigInt(v), o);
  put(1700000000000, 35); put(ltp, 43); put(5000, 67); put(10000, 91); put(10500, 99); put(9900, 107); put(10100, 115);
  return b;
}
before(async () => {
  mock = http.createServer((req, res) => {
    let s = ''; req.on('data', d => s += d); req.on('end', () => {
      const send = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/master') return send([{ token: '2885', symbol: 'RELIANCE-EQ', name: 'RELIANCE', exch_seg: 'NSE', instrumenttype: '' }, { token: '500325', symbol: 'RELIANCE', name: 'RELIANCE', exch_seg: 'BSE', instrumenttype: '' }, { token: '9', symbol: 'RELIANCE26DECFUT', name: 'RELIANCE', exch_seg: 'NFO', instrumenttype: 'FUTSTK' }]);
      if (req.url.endsWith('getProfile')) return send({ status: true, data: { clientcode: req.headers.authorization.includes('other') ? 'X999' : 'A123' } });
      if (req.url.endsWith('logout')) { seen.logout++; return send({ status: true, data: null }); }
      if (req.url.endsWith('getCandleData')) {
        seen.candles++;
        if (mode === 'rate') { mode = 'ok'; return send({ message: 'Access denied because of exceeding access rate' }, 403); }
        if (mode === 'expired') return send({ status: false, message: 'Invalid Token', errorcode: 'AG8001' });
        const q = JSON.parse(s);
        return send({ status: true, data: q.todate.startsWith('2026-01') ? [['2026-01-05T00:00:00+05:30', 1, 2, 1, 2, 10], ['2026-01-06T00:00:00+05:30', 2, 3, 2, 3, 11]] : [] });
      }
      send({ message: 'nope' }, 404);
    });
  });
  const port = await listen(mock);
  wss = new WebSocketServer({ port: 0 });
  wss.on('connection', (ws, req) => { sockets.push(ws); seen.wsHeaders = req.headers; ws.on('message', m => { if (String(m) === 'ping') return ws.send('pong'); const j = JSON.parse(m); seen.subs.push(j); if (j.action === 1) ws.send(packet(j.params.tokenList[0].tokens[0], 10234)); }); });
  await rm('/tmp/legend-pro-test.enc', { force: true });
  app = createApp({ APP_PASSWORD: 'correct-horse-battery', ANGEL_API_KEY: 'key1', ANGEL_CLIENT_CODE: 'a123', ANGEL_BASE: `http://127.0.0.1:${port}`, ANGEL_MASTER: `http://127.0.0.1:${port}/master`,
    ANGEL_LOGIN: 'https://login.example/publisher-login', ANGEL_WS: `ws://127.0.0.1:${wss.address().port}`, SESSION_FILE: '/tmp/legend-pro-test.enc', REQUEST_GAP_MS: '5', APP_DIR: 'public' });
  base = `http://127.0.0.1:${await listen(app.server)}`;
});
after(async () => { app.server.closeAllConnections(); app.server.close(); mock.closeAllConnections(); mock.close(); for (const s of wss.clients) s.terminate(); wss.close(); await rm('/tmp/legend-pro-test.enc', { force: true }); });
const call = (path, o = {}) => fetch(base + path, { redirect: 'manual', ...o, headers: { cookie, ...(o.method === 'POST' ? { 'x-legend-pro': '1' } : {}), ...o.headers } });
const connect = async (jwt = 'jwt-mine') => { await call('/api/angel/login'); return call(`/api/angel/callback?auth_token=${jwt}&feed_token=feed1&refresh_token=r`); };

test('locked until the app password is entered; wrong password rejected', async () => {
  assert.equal((await call('/api/instruments?q=REL')).status, 401);
  assert.equal((await call('/api/unlock', { method: 'POST', body: '{"password":"wrong"}' })).status, 401);
  const r = await call('/api/unlock', { method: 'POST', body: '{"password":"correct-horse-battery"}' });
  const c = r.headers.get('set-cookie'); assert.match(c, /HttpOnly/); assert.match(c, /Secure/); cookie = c.split(';')[0];
});
test('callback refused unless login was started here', async () => {
  assert.equal((await call('/api/angel/callback?auth_token=x&feed_token=y')).headers.get('location'), '/#angel=not-started');
});
test('a different Angel One account is rejected', async () => {
  assert.equal((await connect('other')).headers.get('location'), '/#angel=wrong-account');
});
test('login, status, and no token ever sent to the browser', async () => {
  const r = await call('/api/angel/login'); assert.match(r.headers.get('location'), /publisher-login\?api_key=key1/);
  assert.equal((await connect()).headers.get('location'), '/#angel=connected');
  const text = await (await call('/api/status')).text();
  assert.equal(JSON.parse(text).connected, true); assert.doesNotMatch(text, /jwt-mine|feed1|key1/);
});
test('instrument search returns NSE and BSE equities only', async () => {
  const { items } = await (await call('/api/instruments?q=reliance')).json();
  assert.deepEqual(items.map(i => i.exchange), ['NSE', 'BSE']);
});
test('history is returned; rate limit is retried', async () => {
  mode = 'rate';
  const r = await (await call('/api/candles?exchange=NSE&token=2885&tf=1d&from=2025-12-01&to=2026-01-10')).json();
  assert.equal(r.candles.length, 2); assert.equal(seen.candles, 2);
  assert.equal((await call('/api/candles?exchange=NSE&token=2885&tf=9m&from=2025-12-01&to=2026-01-10')).status, 400);
});
test('live stream relays parsed ticks and reconnects after a drop', async () => {
  const ctl = new AbortController();
  const res = await call('/api/stream?exchange=NSE&token=2885', { signal: ctl.signal });
  const reader = res.body.getReader(), dec = new TextDecoder(); let text = '';
  const until = async re => { while (!re.test(text)) { const { value, done } = await reader.read(); if (done) throw new Error('closed'); text += dec.decode(value); } };
  await until(/"ltp":102.34/);
  assert.match(text, /"prevClose":101/); assert.equal(seen.wsHeaders['x-feed-token'], 'feed1');
  text = ''; sockets.at(-1).terminate();
  await until(/reconnecting[\s\S]*"ltp":102.34/);
  ctl.abort();
});
test('tick parser and midnight IST expiry', () => {
  assert.equal(parseTick(packet('2885', 250)).ltp, 2.5);
  assert.equal(parseTick(Buffer.alloc(10)), null);
  assert.equal(new Date(nextMidnightIST(Date.parse('2026-12-18T10:00:00+05:30'))).toISOString(), '2026-12-18T18:30:00.000Z');
});
test('expired token from provider disconnects and reports it', async () => {
  mode = 'expired';
  const r = await call('/api/candles?exchange=NSE&token=2885&tf=1d&from=2026-01-01&to=2026-01-10');
  assert.equal(r.status, 401); assert.equal((await r.json()).code, 'angel_expired');
  assert.equal((await (await call('/api/status')).json()).connected, false); mode = 'ok';
});
test('time expiry, then reconnect and disconnect', async () => {
  await connect(); app.expire();
  const s = await (await call('/api/status')).json(); assert.equal(s.expired, true); assert.equal(s.connected, false);
  await connect();
  assert.equal((await call('/api/angel/disconnect', { method: 'POST' })).status, 200);
  assert.equal(seen.logout, 1);
  assert.equal((await (await call('/api/status')).json()).connected, false);
});
test('cross-site POST without the app header is blocked; files outside the app are not served', async () => {
  assert.equal((await fetch(base + '/api/angel/disconnect', { method: 'POST', headers: { cookie } })).status, 403);
  assert.equal((await call('/..%2fserver%2fserver.mjs')).status, 404);
});
