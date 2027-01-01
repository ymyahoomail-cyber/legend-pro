export function createPaperTradeTab({ apiBase = '', mountEl, onSelectAsset }) {
  const ASSETS = ['BTCUSD', 'ETHUSD', 'XAUUSD'];
  let activeAsset = null;
  let page = 1;
  let engine2Data = null;

  const fmtNum = (v, d = 2) => (v == null || Number.isNaN(Number(v)) ? '-' : Number(v).toFixed(d));
  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const istStr = ms => ms ? new Date(Number(ms) + 19800000).toISOString().slice(0, 16).replace('T', ' ') + ' IST' : '-';

  async function fetchEngine2State() {
    const urls = [
      `${apiBase}/gold/engine2-state.json`,
      `https://raw.githubusercontent.com/ymyahoomail-cyber/legend-pro/main/gold/engine2-state.json`,
    ];
    for (const url of urls) {
      try {
        const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) continue;
        const j = await res.json();
        if (j && typeof j === 'object') return j;
      } catch {}
    }
    return null;
  }

  function renderEngine2Box(e2) {
    if (!e2) {
      return `
        <div class="pt-wrap" style="margin-top:16px; border:1px solid rgba(232,69,107,0.35); border-radius:14px; padding:12px;">
          <div class="pt-head">
            <div>
              <h3>Engine 2 XAUUSD</h3>
              <div class="pt-sub">Live state load ho raha hai ya abhi available nahi hai.</div>
            </div>
          </div>
        </div>`;
    }

    const openObj = e2.openTrades || {};
    const openList = Object.values(openObj).filter(Boolean);
    const closedList = Array.isArray(e2.closedTrades) ? e2.closedTrades : [];
    const stats = e2.stats || { total: 0, wins: 0, losses: 0, be: 0, timed: 0, hit05: 0, netR: 0 };
    const price = e2.lastPrice ? '$' + fmtNum(e2.lastPrice) : 'n/a';
    const lastScan = e2.lastScanAt ? istStr(e2.lastScanAt) : 'n/a';
    const activeIds = Object.entries(e2.enabledStrategies || {}).filter(([, v]) => v).map(([k]) => k);

    const rows = [
      ...openList.map(t => `
        <tr>
          <td>#${esc(t.id)}</td>
          <td>${esc(t.sid)}</td>
          <td>${esc(t.dir)}</td>
          <td>OPEN</td>
          <td>$${fmtNum(t.entry)}</td>
          <td>$${fmtNum(t.sl)}${t.ctc ? ' (CTC)' : ''}</td>
          <td>$${fmtNum(t.tp05)}${t.hit05 ? ' ✅' : ''}</td>
          <td>$${fmtNum(t.tp1)}</td>
          <td>-</td>
          <td>${t.hit05 ? 'T1_HIT' : 'OPEN'}</td>
        </tr>`),
      ...closedList.slice(0, 20).map(t => `
        <tr>
          <td>#${esc(t.id)}</td>
          <td>${esc(t.sid)}</td>
          <td>${esc(t.dir)}</td>
          <td>CLOSED</td>
          <td>$${fmtNum(t.entry)}</td>
          <td>$${fmtNum(t.sl)}</td>
          <td>$${fmtNum(t.tp05)}${t.hit05 ? ' ✅' : ''}</td>
          <td>$${fmtNum(t.tp1)}</td>
          <td>${t.netR == null ? '-' : (t.netR >= 0 ? '+' : '') + fmtNum(t.netR) + 'R'}</td>
          <td>${esc(t.result || '-')}</td>
        </tr>`)
    ].join('') || `<tr><td colspan="10">Abhi Engine 2 mein koi trade nahi hai.</td></tr>`;

    return `
      <div class="pt-wrap" style="margin-top:16px; border:1px solid rgba(52,211,153,0.45); border-radius:14px; padding:12px;">
        <div class="pt-head">
          <div>
            <h3>Engine 2 XAUUSD (Live Auto-Track)</h3>
            <div class="pt-sub">
              Price: <strong>${price}</strong> · Serial #: <strong>${esc(e2.serial ?? 0)}</strong> ·
              Open: <strong>${openList.length}</strong> · Closed: <strong>${stats.total ?? 0}</strong> ·
              W:${stats.wins ?? 0} L:${stats.losses ?? 0} CTC:${stats.be ?? 0} ·
              Net R: <strong>${(stats.netR ?? 0) >= 0 ? '+' : ''}${fmtNum(stats.netR ?? 0)}R</strong>
            </div>
            <div class="pt-sub" style="margin-top:2px;">
              Active Strategies: ${esc(activeIds.join(', ') || 'None')} · Last Scan: ${esc(lastScan)}
            </div>
          </div>
          <div class="pt-actions">
            <button type="button" id="e2RefreshBtn">Refresh E2</button>
          </div>
        </div>
        <div class="pt-table-wrap">
          <table class="pt-table">
            <thead>
              <tr><th>#</th><th>Strategy</th><th>Side</th><th>Status</th><th>Entry</th><th>SL</th><th>T1 (0.5R)</th><th>T2 (1R)</th><th>P&amp;L</th><th>Result</th></tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>`;
  }

  async function load(sym = activeAsset, nextPage = page) {
    activeAsset = sym;
    page = nextPage;
    const qs = new URLSearchParams({ page: String(page), pageSize: '20' });
    if (sym) qs.set('sym', sym);

    const [res, e2] = await Promise.all([
      fetch(`${apiBase}/api/forex/paper-trades?${qs.toString()}`, {
        credentials: 'include',
        cache: 'no-store',
      }),
      fetchEngine2State(),
    ]);
    engine2Data = e2;
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      mountEl.innerHTML = `<div class="pt-err">Paper Trade load nahi hua: ${esc(data.error || res.status)}</div>` + renderEngine2Box(engine2Data);
      mountEl.querySelector('#e2RefreshBtn')?.addEventListener('click', () => load(activeAsset, page));
      return;
    }
    render(data);
  }

  function render(data) {
    const byAsset = data.byAsset || {};
    const overall = data.overall || {};

    const cardsHtml = ASSETS.map(sym => {
      const s = byAsset[sym] || { open: 0, closed: 0, wins: 0, losses: 0, totalR: 0, totalPct: 0 };
      const selected = activeAsset === sym ? 'is-active' : '';
      return `
        <button type="button" class="pt-card ${selected}" data-sym="${sym}">
          <div class="pt-card-top"><strong>${sym}</strong><span>Open: ${s.open}</span></div>
          <div class="pt-pnl">${s.totalR >= 0 ? '+' : ''}${fmtNum(s.totalR)}R (${s.totalPct >= 0 ? '+' : ''}${fmtNum(s.totalPct)}%)</div>
          <div class="pt-meta">Closed: ${s.closed} · W: ${s.wins} / L: ${s.losses}</div>
        </button>`;
    }).join('');

    const rowsHtml = (data.trades || []).map(t => `
      <tr>
        <td>#${esc(t.id ?? '-')}</td>
        <td>${esc(t.sym)}</td>
        <td>${esc((t.tf || '').toUpperCase())}</td>
        <td>${esc(t.side)}</td>
        <td>${esc(t.status)}</td>
        <td>$${fmtNum(t.entry)}</td>
        <td>$${fmtNum(t.sl)}</td>
        <td>${t.exit == null ? '-' : '$' + fmtNum(t.exit)}</td>
        <td>${t.pnlR == null ? '-' : (t.pnlR >= 0 ? '+' : '') + fmtNum(t.pnlR) + 'R'}</td>
        <td>${esc(t.outcome || (t.t1Hit ? 'T1_HIT' : 'OPEN'))}</td>
        <td title="${esc(t.logic || '-')}">${esc(t.logic || '-')}</td>
      </tr>`).join('') || `<tr><td colspan="11">No trades</td></tr>`;

    mountEl.innerHTML = `
      <div class="pt-wrap">
        <div class="pt-head">
          <div>
            <h3>Forex Paper Trade ${activeAsset ? `— ${activeAsset}` : '(All 3 Assets)'}</h3>
            <div class="pt-sub">Overall: Open ${overall.open ?? 0} · Closed ${overall.closed ?? 0} · ${overall.totalR >= 0 ? '+' : ''}${fmtNum(overall.totalR)}R</div>
          </div>
          <div class="pt-actions">
            ${activeAsset ? `<button type="button" id="ptBackBtn">All Assets</button>` : ''}
            <button type="button" id="ptRefreshBtn">Refresh</button>
          </div>
        </div>
        <div class="pt-cards">${cardsHtml}</div>
        <div class="pt-table-wrap">
          <table class="pt-table">
            <thead>
              <tr><th>#</th><th>Asset</th><th>TF</th><th>Side</th><th>Status</th><th>Entry</th><th>SL</th><th>Exit</th><th>P&amp;L</th><th>Outcome</th><th>Logic</th></tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <div class="pt-pager">
          <button type="button" id="ptPrev" ${data.page <= 1 ? 'disabled' : ''}>Prev</button>
          <span>Page ${data.page} / ${data.totalPages} (${data.totalTrades} trades)</span>
          <button type="button" id="ptNext" ${data.page >= data.totalPages ? 'disabled' : ''}>Next</button>
        </div>
      </div>
      ${renderEngine2Box(engine2Data)}`;

    mountEl.querySelectorAll('.pt-card').forEach(btn => {
      btn.onclick = () => {
        const sym = btn.dataset.sym;
        onSelectAsset?.(sym);
        load(sym, 1);
      };
    });
    mountEl.querySelector('#ptBackBtn')?.addEventListener('click', () => load(null, 1));
    mountEl.querySelector('#ptRefreshBtn')?.addEventListener('click', () => load(activeAsset, page));
    mountEl.querySelector('#e2RefreshBtn')?.addEventListener('click', () => load(activeAsset, page));
    mountEl.querySelector('#ptPrev')?.addEventListener('click', () => load(activeAsset, Math.max(1, page - 1)));
    mountEl.querySelector('#ptNext')?.addEventListener('click', () => load(activeAsset, Math.min(data.totalPages || 1, page + 1)));
  }

  return { load };
}
