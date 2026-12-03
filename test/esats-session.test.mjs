import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { fetchMaintainingOrganizations } from '../src/js/esats-api.js';

const background = await fs.readFile(new URL('../src/background.js', import.meta.url), 'utf8');
const content = await fs.readFile(new URL('../src/esats-content.js', import.meta.url), 'utf8');
const extension = 'chrome-extension://test-extension/';
function sessionHost(saved = {}) {
  let listener;
  const api = {
    action: { onClicked: { addListener() {} } },
    runtime: { getURL: (file) => extension + file, onMessage: { addListener(fn) { listener = fn; } } },
    tabs: { query() { throw new Error('Token reads must not require website tabs.'); }, sendMessage() { throw new Error('No website tab available.'); } },
    storage: { local: {
      async get(key) { return { [key]: saved[key] }; },
      async set(values) { Object.assign(saved, values); },
      async remove(key) { delete saved[key]; },
    } },
  };
  vm.runInNewContext(background, { chrome: api, URL });
  return { saved, send(message, url = extension + 'esats-dashboard.html?embedded=1') {
    return new Promise((resolve) => listener(message, { url }, resolve));
  } };
}
const save = (token) => ({ source: 'aca-esats-session', type: 'save-esats-token', token });
const get = { source: 'aca-central-hub', type: 'get-esats-token' };
const website = 'https://esats.web.boeing.com/applications';

test('saved esatsToken survives background restart and authorizes direct plugin requests without website tabs', async () => {
  const host = sessionHost();
  assert.equal((await host.send(save('Bearer sample-esats-token'), website)).ok, true);
  const restarted = sessionHost(host.saved);
  const result = await restarted.send(get);
  assert.equal(result.ok, true);
  assert.equal(result.token, 'sample-esats-token');
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(new URL(url).origin, 'https://service-gateway.tas-phx.apps.boeing.com');
      assert.equal(options.headers.Authorization, 'Bearer sample-esats-token');
      return new Response('[]', { status: 200 });
    };
    await fetchMaintainingOrganizations({ token: result.token });
  } finally { globalThis.fetch = originalFetch; }
});

test('only ESATS can capture tokens and only extension dashboards can read them', async () => {
  const host = sessionHost({ esatsToken: 'saved-token' });
  assert.equal((await host.send(save('attacker'), 'https://boeing.service-now.com/')).ok, false);
  assert.equal((await host.send(get, website)).ok, false);
  assert.equal((await host.send(get, 'https://example.com/hub.html')).ok, false);
  assert.equal((await host.send(get, extension + 'hub.html')).token, 'saved-token');
  assert.equal((await host.send(save('renewed'), website)).ok, true);
  assert.equal((await host.send(get)).token, 'renewed');
  await host.send(save(''), website);
  assert.equal((await host.send(get)).ok, false);
  assert.equal(host.saved.esatsToken, undefined);
});

test('ESATS content captures the exact localStorage key and follows same-tab renewal and logout', async () => {
  const host = sessionHost();
  let token = 'initial-token';
  let tick;
  const localStorage = { getItem(key) { assert.equal(key, 'esatsToken'); return token; } };
  vm.runInNewContext(content, {
    chrome: { runtime: { sendMessage: (message) => host.send(message, website) } },
    document: { documentElement: { dataset: {} }, getElementById() { return null; }, querySelector() { return null; } },
    localStorage, addEventListener() {},
    MutationObserver: class { observe() {} },
    setInterval(fn) { tick = fn; },
  });
  await new Promise(setImmediate);
  assert.equal(host.saved.esatsToken, 'initial-token');
  token = 'Bearer renewed-token';
  await tick();
  assert.equal(host.saved.esatsToken, 'renewed-token');
  token = null;
  await tick();
  assert.equal(host.saved.esatsToken, undefined);
});
