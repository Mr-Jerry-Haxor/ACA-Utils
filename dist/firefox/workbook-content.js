(() => {
  'use strict';
  const api = globalThis.browser ?? globalThis.chrome;
  const buttonId = 'aca-gsep-workbook-launch';
  const overlayId = 'aca-gsep-workbook-overlay';

  function addButton() {
    if (document.getElementById(buttonId)) return true;
    const toolbar = document.querySelector('#list_nav_task .navbar-header');
    if (!toolbar) return false;
    const button = document.createElement('button');
    button.id = buttonId;
    button.type = 'button';
    button.className = 'btn btn-default';
    button.title = 'Open GSEP Workbook';
    button.setAttribute('aria-label', 'Open GSEP Workbook and charts');
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 16v-4m5 4V8m5 8v-6M6 19h12"/></svg>';
    button.addEventListener('click', openWorkbook);
    toolbar.append(button);
    return true;
  }

  function openWorkbook() {
    let overlay = document.getElementById(overlayId);
    if (!overlay) {
      overlay = document.createElement('section');
      overlay.id = overlayId;
      const frame = document.createElement('iframe');
      frame.title = 'GSEP Workbook';
      frame.src = api.runtime.getURL('workbook.html?embedded=1');
      overlay.append(frame);
      document.body.append(overlay);
    }
    overlay.hidden = false;
  }

  addEventListener('message', (event) => {
    const frame = document.querySelector(`#${overlayId} iframe`);
    if (event.source === frame?.contentWindow && event.data?.source === 'aca-gsep-workbook' && event.data.type === 'close') {
      document.getElementById(overlayId).hidden = true;
    }
  });

  addButton();
  new MutationObserver(addButton).observe(document.documentElement, { childList: true, subtree: true });
})();
