import { mountForexPaperTradeSidebar } from './paperTradeNavHook.js';

export function bootForexPaperTrade({
  cssHref = './paperTradeStyles.css',
  sidebarSelector = '#sidebar',
  panelSelector = '#paperTradePanel',
  apiBase = '',
  onNavigate,
} = {}) {
  if (cssHref && !document.querySelector(`link[data-pt-css="1"]`)) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = cssHref;
    link.dataset.ptCss = '1';
    document.head.appendChild(link);
  }

  const sidebarNavEl = document.querySelector(sidebarSelector);
  let panelEl = document.querySelector(panelSelector);

  if (!panelEl && sidebarNavEl?.parentElement) {
    panelEl = document.createElement('section');
    panelEl.id = panelSelector.replace(/^#/, '');
    panelEl.className = 'tab-panel';
    panelEl.hidden = true;
    sidebarNavEl.parentElement.appendChild(panelEl);
  }

  const hook = mountForexPaperTradeSidebar({
    sidebarNavEl,
    panelEl,
    apiBase,
    onNavigate,
  });

  const syncFromHash = () => {
    const m = /^#forex\/paper-trade(?:\/(BTCUSD|ETHUSD|XAUUSD))?$/i.exec(window.location.hash || '');
    if (!m) return;
    hook?.open(m[1] ? m[1].toUpperCase() : null, 1);
  };

  window.addEventListener('hashchange', syncFromHash);
  syncFromHash();

  return {
    ...hook,
    panelEl,
    destroy: () => window.removeEventListener('hashchange', syncFromHash),
  };
}
