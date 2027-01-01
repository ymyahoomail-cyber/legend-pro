(() => {
  const TARGET_URL = '/forex-demo-trading/';
  const ID = 'lp-demo-trading-btn';

  function findPaperTradeBtn(aside) {
    const els = aside.querySelectorAll('button, a');
    for (const el of els) {
      if (el.id === ID) continue;
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (/^paper\s*trade$/i.test(txt)) return el;
    }
    return null;
  }

  function createBtn(refBtn) {
    const btn = document.createElement('button');
    btn.id = ID;
    btn.type = 'button';
    if (refBtn && refBtn.className) {
      btn.className = refBtn.className;
    } else {
      btn.style.cssText = 'width:100%;display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:14px;border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;cursor:pointer;text-align:left;';
    }
    btn.innerHTML = '<span aria-hidden="true">🧪</span><span>Demo Trading</span>';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.location.href = TARGET_URL;
    });
    return btn;
  }

  function placeButton() {
    const aside = document.querySelector('aside');
    if (!aside) return;

    const paperBtn = findPaperTradeBtn(aside);
    let demoBtn = document.getElementById(ID);

    if (paperBtn) {
      if (!demoBtn) {
        demoBtn = createBtn(paperBtn);
      } else if (paperBtn.className && demoBtn.className !== paperBtn.className) {
        demoBtn.className = paperBtn.className;
      }

      // Check agar pehle se Paper Trade ke theek baad nahi laga hai
      if (paperBtn.nextElementSibling !== demoBtn) {
        paperBtn.insertAdjacentElement('afterend', demoBtn);
      }
    }
  }

  // Initial + React render ke baad automatically sahi jagah par rakhne ke liye
  placeButton();
  const obs = new MutationObserver(() => placeButton());
  obs.observe(document.documentElement, { childList: true, subtree: true });
})();
