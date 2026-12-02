const api = globalThis.browser ?? globalThis.chrome;
const pending = new Map();

api.action.onClicked.addListener(() => api.tabs.create({ url: api.runtime.getURL('hub.html') }));

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.source !== 'aca-central-hub' || message.type !== 'get-esats-token') return undefined;
  if (sender.url !== api.runtime.getURL('hub.html')) {
    sendResponse({ ok: false, error: 'The central dashboard must request the ESATS session.' });
    return false;
  }
  const requestId = message.requestId;
  if (typeof requestId !== 'string' || !requestId || pending.has(requestId)) {
    sendResponse({ ok: false, error: 'Invalid ESATS token request.' });
    return false;
  }
  pending.set(requestId, { tabId: sender.tab?.id, sendResponse });
  api.tabs.query({ url: 'https://esats.web.boeing.com/*' }).then(async (tabs) => {
    for (const tab of tabs) {
      if (!Number.isInteger(tab.id)) continue;
      try {
        const result = await api.tabs.sendMessage(tab.id, { source: 'aca-central-hub', type: 'read-esats-token' });
        const token = String(result?.token ?? '').trim().replace(/^Bearer\s+/i, '');
        if (token) return finish(requestId, { ok: true, token });
      } catch { /* Try another open ESATS tab. */ }
    }
    finish(requestId, { ok: false, token: '', error: 'Open ESATS and sign in in another tab to load its dashboard.' });
  }).catch((error) => finish(requestId, { ok: false, token: '', error: error.message }));
  return true;
});

function finish(requestId, result) {
  const request = pending.get(requestId);
  if (!request) return;
  pending.delete(requestId);
  request.sendResponse(result);
}
