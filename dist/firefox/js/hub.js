const labels = { scorecard: 'Scorecard', esats: 'ESATS', gsep: 'GSEP Workbook' };
const files = { scorecard: 'dashboard.html', esats: 'esats-dashboard.html', gsep: 'workbook.html' };
const body = document.querySelector('.hub-body');
const loading = document.getElementById('hub-loading');
const frames = new Map();
const loaded = new Set();
let selected = '';

for (const button of document.querySelectorAll('[data-dashboard]')) button.addEventListener('click', () => select(button.dataset.dashboard));
addEventListener('message', async (event) => {
  if (event.data?.source === 'aca-dashboard' && event.data.type === 'close' && event.source === frames.get('scorecard')?.contentWindow) {
    frames.get('scorecard').hidden = true;
    return;
  }
  if (event.data?.source === 'aca-gsep-workbook' && event.data.type === 'close' && event.source === frames.get('gsep')?.contentWindow) {
    frames.get('gsep').hidden = true;
    return;
  }
  const frame = frames.get('esats');
  if (!frame || event.source !== frame.contentWindow || event.data?.source !== 'aca-esats-dashboard') return;
  if (event.data.type === 'request-auth-token' && event.data.version === 1) {
    const response = await (globalThis.browser ?? globalThis.chrome).runtime.sendMessage({ source: 'aca-central-hub', type: 'get-esats-token' });
    frame.contentWindow.postMessage({
      source: 'aca-central-hub', type: 'esats-token', requestId: event.data.requestId,
      token: response?.token ?? '', error: response?.ok ? '' : response?.error ?? 'Sign in to ESATS to continue.',
    }, location.origin);
    document.getElementById('hub-auth-status').textContent = response?.ok ? 'ESATS session connected' : 'Sign in to ESATS in another tab';
  }
});

function select(key) {
  if (!files[key]) return;
  selected = key;
  for (const button of document.querySelectorAll('[data-dashboard]')) button.setAttribute('aria-selected', String(button.dataset.dashboard === key));
  loading.textContent = `Loading ${labels[key]}…`;
  loading.hidden = !(!frames.has(key) || !loaded.has(key));
  for (const [name, frame] of frames) frame.hidden = name !== key;
  let frame = frames.get(key);
  if (!frame) {
    frame = document.createElement('iframe');
    frame.className = 'hub-frame';
    frame.title = `${labels[key]} dashboard`;
    frame.src = `${files[key]}?embedded=1`;
    frame.hidden = true;
    frame.addEventListener('load', () => {
      loaded.add(key);
      if (selected === key) loading.hidden = true;
    });
    body.append(frame);
    frames.set(key, frame);
  }
  frame.hidden = false;
}

select('scorecard');
