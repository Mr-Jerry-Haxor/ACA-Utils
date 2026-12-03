(() => {
  'use strict';
  const api = globalThis.browser ?? globalThis.chrome;
  const buttonId = 'aca-gsep-workbook-launch';
  const overlayId = 'aca-gsep-workbook-overlay';

  let launcher;
  let navbar;
  const observed = new WeakSet();
  const observer = new MutationObserver(schedule);
  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; addButton(); });
  }
  function roots(root = document) {
    const found = [root];
    if (!observed.has(root)) {
      observed.add(root);
      observer.observe(root, { childList: true, subtree: true });
    }
    for (const element of root.querySelectorAll('*')) {
      if (element.shadowRoot) found.push(...roots(element.shadowRoot));
    }
    return found;
  }
  function polarisHeader(element) {
    while (element) {
      const header = element.closest('sn-polaris-header, .sn-polaris-header');
      if (header) return header;
      element = element.getRootNode()?.host;
    }
    return null;
  }
  function addButton() {
    if (launcher?.isConnected) return;
    let search;
    for (const root of roots()) {
      // Search only within the Polaris header, including its nested shadow roots.
      // Task-list and application navigation searches are separate controls.
      search = [...root.querySelectorAll('.sn-polaris-search, sn-polaris-search, [role="search"], input[type="search"]')]
        .find((element) => polarisHeader(element));
      if (search) break;
    }
    if (!search) return;
    navbar = polarisHeader(search);
    launcher = document.createElement('button');
    launcher.id = buttonId;
    launcher.type = 'button';
    launcher.title = 'Open ACA workbook';
    launcher.setAttribute('aria-label', 'Open ACA workbook');
    // Inline styling also works inside ServiceNow's shadow-root navigation.
    launcher.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;gap:6px;margin-right:8px;padding:7px 10px;border:1px solid #829eae;border-radius:4px;background:#fff;color:#174e6c;cursor:pointer;font:600 13px sans-serif;white-space:nowrap';
    launcher.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 3v18M15 9v12M3 15h18"/></svg><span>ACA workbook</span>';
    launcher.addEventListener('click', openWorkbook);
    search.before(launcher);
  }
  function positionWorkbook() {
    const overlay = document.getElementById(overlayId);
    if (!overlay || overlay.hidden) return;
    let bottom = navbar?.getBoundingClientRect().bottom || 0;
    // Shadow-root headers can have an inner search element shorter than the shell.
    let host = navbar?.getRootNode()?.host;
    while (host) {
      const rect = host.getBoundingClientRect();
      if (rect.height < innerHeight / 2) bottom = Math.max(bottom, rect.bottom);
      host = host.getRootNode()?.host;
    }
    overlay.style.top = `${Math.max(0, bottom)}px`;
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
    positionWorkbook();
  }

  addEventListener('message', (event) => {
    const frame = document.querySelector(`#${overlayId} iframe`);
    if (event.source === frame?.contentWindow && event.data?.source === 'aca-gsep-workbook' && event.data.type === 'close') {
      document.getElementById(overlayId).hidden = true;
    }
  });

  addButton();
  addEventListener('resize', positionWorkbook);
  // Custom elements may attach their shadow root after the initial DOM mutation.
  setInterval(() => { addButton(); positionWorkbook(); }, 1500);
})();
