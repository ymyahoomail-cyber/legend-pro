import { createPaperTradeTab } from './paperTradeTab.js';

export function mountForexPaperTradeSidebar({
  sidebarNavEl,
  panelEl,
  apiBase = '',
  onNavigate,
}) {
  if (!sidebarNavEl || !panelEl) return null;

  const group =
    sidebarNavEl.querySelector('[data-group="forex"]') ||
    sidebarNavEl.querySelector('.forex-group') ||
    sidebarNavEl;

  let btn = sidebarNavEl.querySelector('[data-tab="paper-trade"]');
  if (!btn) {
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'nav-item sub-item';
    btn.dataset.tab = 'paper-trade';
    btn.textContent = 'Paper Trade';
    group.appendChild(btn);
  }

  let demoBtn = sidebarNavEl.querySelector('[data-tab="demo-trading"]');
  if (!demoBtn) {
    demoBtn = document.createElement('button');
    demoBtn.type = 'button';
    demoBtn.className = 'nav-item sub-item';
    demoBtn.dataset.tab = 'demo-trading';
    demoBtn.textContent = 'Demo Trading';
    group.appendChild(demoBtn);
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

  const openDemo = () => {
    sidebarNavEl
      .querySelectorAll('[data-tab]')
      .forEach(el => el.classList.toggle('is-active', el === demoBtn));
    panelEl.hidden = false;
    panelEl.innerHTML = `<iframe src="/forex-demo-trading/index.html" style="width:100%;height:88vh;border:0;border-radius:14px;background:transparent;" title="Forex Demo Trading"></iframe>`;
    onNavigate?.('demo-trading', null);
  };

  btn.addEventListener('click', () => {
    const hash = '#forex/paper-trade';
    if (window.location.hash !== hash) window.location.hash = hash;
    open(null, 1);
  });

  demoBtn.addEventListener('click', () => {
    const hash = '#forex/demo-trading';
    if (window.location.hash !== hash) window.location.hash = hash;
    openDemo();
  });

  return { button: btn, demoButton: demoBtn, open, openDemo, reload: tab.load };
}
