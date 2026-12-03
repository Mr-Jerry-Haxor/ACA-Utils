const api = globalThis.browser ?? globalThis.chrome;

api.action.onClicked.addListener(() => api.tabs.create({ url: api.runtime.getURL('hub.html') }));

function isEsatsHost(sender) {
  try { return new URL(sender.url).origin === 'https://esats.web.boeing.com'; }
  catch { return false; }
}

function isDashboard(sender) {
  try {
    const url = new URL(sender.url);
    url.search = '';
    url.hash = '';
    return ['hub.html', 'esats-dashboard.html'].some((file) => url.href === api.runtime.getURL(file));
  } catch { return false; }
}

// Serialize reads and writes so a token renewal cannot be overwritten by an
// earlier capture or logout message. Data requests stay in the dashboard tab.
let sessionOperations = Promise.resolve();
api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const capture = message?.source === 'aca-esats-session' && message.type === 'save-esats-token';
  const read = message?.source === 'aca-central-hub' && message.type === 'get-esats-token';
  if (!capture && !read) return undefined;
  if (capture ? !isEsatsHost(sender) : !isDashboard(sender)) {
    sendResponse({ ok: false, error: 'The ESATS session request is not authorized.' });
    return false;
  }
  const operation = sessionOperations.catch(() => {}).then(async () => {
    if (capture) {
      if (typeof message.token !== 'string' || message.token.length > 32768) throw new Error('Invalid ESATS session token.');
      const token = message.token.trim().replace(/^Bearer\s+/i, '');
      if (token) await api.storage.local.set({ esatsToken: token });
      else await api.storage.local.remove('esatsToken');
      return { ok: true };
    }
    const saved = await api.storage.local.get('esatsToken');
    const token = String(saved.esatsToken ?? '').trim().replace(/^Bearer\s+/i, '');
    return token ? { ok: true, token } : { ok: false, token: '', error: 'No saved ESATS token. Open ESATS and sign in once, then refresh here. You can close ESATS after the token is saved.' };
  });
  sessionOperations = operation;
  operation.then(sendResponse, () => sendResponse({ ok: false, error: 'The saved ESATS session could not be accessed. Reload the extension and try again.' }));
  return true;
});
