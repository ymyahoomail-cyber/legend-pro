import { createPaperTradeTab } from './paperTradeTab.js';

export function mountForexPaperTradeSidebar({
  sidebarNavEl,
  panelEl,
  apiBase = '',
  onNavigate,
}) {
  if (!sidebarNavEl || !panelEl) return null;

  let btn = sidebarNavEl.querySelector('[data-tab="paper-trade"]');
  if (!btn) {
    const group =
      sidebarNavEl.querySelector('[data-group="forex"]') ||
      sidebarNavEl.querySelector('.forex-group') ||
      sidebarNavEl;

    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'nav-item sub-item';
    btn.dataset.tab = 'paper-trade';
    btn.textContent = 'Paper Trade';
    group.appendChild(btn);
  }

  const tab = createPaperTradeTab({
    apiBase,
    mountEl: panelEl,
    onSelectAsset: sym => {
      const hash = `#forex/paper-trade/${sym}`;
      if (window.location.hash !== hash) window.location.hash = hash;
      onNavigate?.('paper-trade', sym);
    },
  });

  const open = async (sym = null, page = 1) => {
    sidebarNavEl
      .querySelectorAll('[data-tab]')
      .forEach(el => el.classList.toggle('is-active', el === btn));
    panelEl.hidden = false;
    onNavigate?.('paper-trade', sym);
    await tab.load(sym, page);
  };

  btn.addEventListener('click', () => {
    const hash = '#forex/paper-trade';
    if (window.location.hash !== hash) window.location.hash = hash;
    open(null, 1);
  });

  return { button: btn, open, reload: tab.load };
}
