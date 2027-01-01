// App shell only. Market data and the /api/ server are never cached.
const CACHE = 'legend-pro-ec82036808';
const FILES = ["./","chunk-3RNHDNP5.js","chunk-44ZIGY3D.js","chunk-4YSKKC3V.js","chunk-5AAWDIPU.js","chunk-FB7ZW2PG.js","chunk-KXOVW7MA.js","chunk-LCX6BQLT.js","chunk-LQOCV6SZ.js","chunk-Q7SGHH6E.js","chunk-UNYUS6TG.js","chunk-VBHO6WWT.js","chunk-WWY7H6W2.js","demo-nav.js","icon-192.png","icon-512.png","icon.svg","index.html","main-FOPSVBRX.js","main-OJSFNFGG.css","manifest.webmanifest","scan.worker-LZ3NGN4T.js"];

self.addEventListener('install', e =>
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
  )
);

// A new version waits until the user taps "Update", so a running session is never broken.
self.addEventListener('message', e => {
  if (e.data === 'activate') self.skipWaiting();
});

self.addEventListener('activate', e =>
  e.waitUntil(
    caches.keys()
      .then(k => Promise.all(k.filter(n => n.startsWith('legend-pro-') && n !== CACHE).map(n => caches.delete(n))))
      .then(() => self.clients.claim())
  )
);

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (
    e.request.method !== 'GET' ||
    u.origin !== location.origin ||
    u.pathname.includes('/api/') ||
    u.pathname.endsWith('/sw.js')
  ) {
    return;
  }

  const p = u.pathname.toLowerCase();
  const isNav = e.request.mode === 'navigate';
  const isFresh =
    isNav ||
    p.endsWith('.html') ||
    p.endsWith('/fo_mktlots.csv') ||
    p.endsWith('/fut_symbols.csv') ||
    p.endsWith('.csv') ||
    p.endsWith('manifest.webmanifest');

  if (isFresh) {
    e.respondWith(
      caches.open(CACHE).then(async c => {
        try {
          const res = await fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' });
          if (res && res.ok && res.type === 'basic' && !res.redirected) {
            c.put(e.request, res.clone());
          }
          return res;
        } catch {
          const cached = await c.match(e.request);
          if (cached) return cached;
          if (isNav && !p.includes('/futures-backtest') && !p.includes('/backtest/')) {
            const shell = await c.match('./');
            if (shell) return shell;
          }
          return Response.error();
        }
      })
    );
    return;
  }

  e.respondWith(
    caches.open(CACHE).then(async c => (await c.match(e.request)) || fetch(e.request))
  );
});
