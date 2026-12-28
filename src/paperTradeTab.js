export function createPaperTradeTab({ apiBase = '', mountEl, onSelectAsset }) {
  const ASSETS = ['BTCUSD', 'ETHUSD', 'XAUUSD'];
  let activeAsset = null;
  let page = 1;

  const fmtNum = (v, d = 2) => (v == null || Number.isNaN(Number(v)) ? '-' : Number(v).toFixed(d));
  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  async function load(sym = activeAsset, nextPage = page) {
    activeAsset = sym;
    page = nextPage;
    const qs = new URLSearchParams({ page: String(page), pageSize: '20' });
    if (sym) qs.set('sym', sym);

    const res = await fetch(`${apiBase}/api/forex/paper-trades?${qs.toString()}`, {
      credentials: 'include',
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      mountEl.innerHTML = `<div class="pt-err">Paper Trade load nahi hua: ${esc(data.error || res.status)}</div>`;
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
      </div>`;

    mountEl.querySelectorAll('.pt-card').forEach(btn => {
      btn.onclick = () => {
        const sym = btn.dataset.sym;
        onSelectAsset?.(sym);
        load(sym, 1);
      };
    });
    mountEl.querySelector('#ptBackBtn')?.addEventListener('click', () => load(null, 1));
    mountEl.querySelector('#ptRefreshBtn')?.addEventListener('click', () => load(activeAsset, page));
    mountEl.querySelector('#ptPrev')?.addEventListener('click', () => load(activeAsset, Math.max(1, page - 1)));
    mountEl.querySelector('#ptNext')?.addEventListener('click', () => load(activeAsset, Math.min(data.totalPages || 1, page + 1)));
  }

  return { load };
}
