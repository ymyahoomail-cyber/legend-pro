(function () {
  function mountDemoButton() {
    var aside = document.querySelector('#root aside');
    if (!aside || aside.querySelector('[data-tab="demo-trading"]')) return;

    var ptBtn = aside.querySelector('[data-tab="paper-trade"]');
    if (!ptBtn) {
      var btns = aside.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        if ((btns[i].textContent || '').trim() === 'Paper Trade') {
          ptBtn = btns[i];
          break;
        }
      }
    }
    if (!ptBtn) return;

    var demoBtn = document.createElement('button');
    demoBtn.type = 'button';
    demoBtn.className = ptBtn.className || 'nav-item sub-item';
    demoBtn.setAttribute('data-tab', 'demo-trading');
    demoBtn.textContent = 'Demo Trading';

    demoBtn.addEventListener('click', function () {
      var panel = document.querySelector('#paperTradePanel');
      if (!panel && aside.parentElement) {
        panel = document.createElement('section');
        panel.id = 'paperTradePanel';
        panel.className = 'tab-panel';
        aside.parentElement.appendChild(panel);
      }
      aside.querySelectorAll('[data-tab]').forEach(function (el) {
        el.classList.toggle('is-active', el === demoBtn);
      });
      document.querySelectorAll('#root .page, #root .chat').forEach(function (el) {
        if (el.id !== 'paperTradePanel') el.hidden = true;
      });
      if (panel) {
        panel.hidden = false;
        panel.innerHTML = '<iframe src="/forex-demo-trading/index.html" style="width:100%;height:88vh;border:0;border-radius:14px;background:transparent;" title="Forex Demo Trading"></iframe>';
      }
      window.location.hash = '#forex/demo-trading';
    });

    ptBtn.insertAdjacentElement('afterend', demoBtn);
  }

  mountDemoButton();
  setInterval(mountDemoButton, 600);
})();
