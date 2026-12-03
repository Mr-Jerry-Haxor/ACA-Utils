import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { isGsepTaskQuery } from '../src/js/workbook-data.js';

const directory = 'research data';
const captures = existsSync(directory) ? await fs.readdir(directory) : [];
const name = process.argv[2] ?? captures.find((file) => /^GSEP.*\.har$/i.test(file));
if (!name) {
  console.log('GSEP capture absent. Browser replay skipped.');
  process.exit(0);
}
const browser = process.env.ACA_TEST_BROWSER ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
if (!existsSync(browser)) throw new Error('Set ACA_TEST_BROWSER to a Chromium browser executable for GSEP replay.');
const har = JSON.parse(await fs.readFile(path.join(directory, name), 'utf8'));
const entries = har.log.entries.filter(({ request, response }) => {
  const url = new URL(request.url);
  return url.origin === 'https://boeing.service-now.com' && url.pathname === '/task_list.do' && response.status === 200;
}).map(({ request, response }) => ({
  request: { url: 'https://boeing.service-now.com/task_list.do' },
  response: { status: response.status, content: { text: response.content.text, encoding: response.content.encoding } },
}));
const replayPages = new Map();
for (const entry of entries) {
  const { text, encoding } = entry.response.content;
  if (!text) continue;
  const html = encoding === 'base64' ? Buffer.from(text, 'base64').toString('utf8') : text;
  const table = html.match(/<table\b[^>]*\bid="task_table"[^>]*>/i)?.[0];
  const query = table?.match(/\bquery="([^"]*)"/)?.[1];
  const first = table?.match(/\bfirst_row="(\d+)"/)?.[1];
  for (const scope of ['true', 'false']) {
    if (first && isGsepTaskQuery(query, scope)) replayPages.set(`/replay/${scope}/${first}`, html);
  }
}
// Bound the fixture to captured rows; live pagination still uses ServiceNow's full total.
for (const [key, html] of replayPages) {
  const scope = key.split('/')[2];
  const count = [...replayPages.keys()].filter((key) => key.startsWith(`/replay/${scope}/`)).length * 50;
  replayPages.set(key, html.replace(/total_rows="\d+"/g, `total_rows="${count}"`));
}
const content = new Map([
  ['/replay-coverage', ['application/json', JSON.stringify(Object.fromEntries(['true', 'false'].map((scope) => {
    const page = replayPages.get(`/replay/${scope}/1`) ?? '';
    const table = page.match(/<table\b[^>]*\bid="task_table"[^>]*>/i)?.[0] ?? '';
    return [scope, {
      loaded: [...replayPages.keys()].filter((key) => key.startsWith(`/replay/${scope}/`)).length * 50,
      total: Number(table.match(/\btotal_rows="(\d+)"/)?.[1] ?? 0),
    }];
  }))) ]],
  ['/workbook-data.js', ['text/javascript', await fs.readFile('src/js/workbook-data.js')]],
  ['/workbook-store.js', ['text/javascript', await fs.readFile('src/js/workbook-store.js')]],
  ['/', ['text/html', `<!doctype html><output>WAITING</output><script type="module">
    import { workbookStorage, workbookStorageBatch } from '/workbook-store.js';
    import { parseTaskPage } from '/workbook-data.js';
    import { chartSeries, drawGraph } from '/js/workbook-charts.js';
    const output = document.querySelector('output');
    async function waitFor(predicate, message) {
      for (let attempt = 0; attempt < 120; attempt++) {
        if (await predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(message);
    }
    async function exerciseRefreshReconciliation(activeCount) {
      const activePage = parseTaskPage(await (await fetch('/replay/true/1')).text());
      const inactivePage = parseTaskPage(await (await fetch('/replay/false/1')).text());
      const first = activePage.rows[0];
      const closed = inactivePage.rows.find((row) => !activePage.rows.some((active) => active.id === row.id));
      if (!closed) throw new Error('Fixture needs a distinct closed ticket.');
      const field = activePage.columns[0].key;
      const seed = {
        columns: activePage.columns, rows: [{ ...first, values: { ...first.values, [field]: 'STALE_SOURCE' } }, { ...closed, values: { ...closed.values, state: 'Open' } }],
        custom: [{ key: 'custom-sync-note', label: 'Sync note' }], manual: [],
        edits: { [first.id]: { [field]: 'STALE_OVERRIDE', 'custom-sync-note': 'Keep active note' }, [closed.id]: { 'custom-sync-note': 'Keep closed note' } },
        rowAddresses: [first.id, closed.id], hiddenRows: [closed.id], next: null, total: 2,
      };
      await workbookStorageBatch([['true', seed], ['false', { ...seed, rows: [closed] }], ['history-options', null], ['view:true', null]]);
      const frame = document.createElement('iframe');
      frame.style.width = '1200px';
      frame.src = '/workbook.html';
      document.body.append(frame);
      const element = (id) => frame.contentDocument?.getElementById(id);
      await waitFor(async () => element('stop-fetch')?.hidden === true && (await workbookStorage('true'))?.rows.length === activeCount, 'Default active refresh did not complete.');
      let saved = await workbookStorage('true');
      if (saved.rows.find((row) => row.id === first.id)?.values[field] !== first.values[field] || saved.edits[first.id]?.[field] != null) throw new Error('Standard source data stayed stale after refresh.');
      if (saved.edits[first.id]?.['custom-sync-note'] !== 'Keep active note') throw new Error('Refresh lost custom-column data.');
      if (JSON.stringify(saved).includes(closed.id) || await workbookStorage('false') != null) throw new Error('Closed ticket remains in IndexedDB with history disabled.');
      if (!element('closed-history').hidden || element('keep-closed-history').checked) throw new Error('Closed history is enabled by default.');
      if (element('grid').querySelectorAll('tbody tr').length !== 25) throw new Error('Background loading exceeded 25 visible rows.');
      if (frame.contentWindow.__taskRequests.some((scope) => scope === 'false')) throw new Error('Default refresh persisted or requested inactive tickets without history enabled.');
      frame.remove();
      // Seed a previously active ticket that is now confirmed in the inactive list.
      saved.rows.push({ ...closed, values: { ...closed.values, state: 'Open' } });
      saved.edits[closed.id] = { 'custom-sync-note': 'Archive this note' };
      await workbookStorageBatch([['true', saved], ['history-options', { enabled: true }]]);
      const enabledFrame = document.createElement('iframe');
      enabledFrame.src = '/workbook.html';
      document.body.append(enabledFrame);
      const enabled = (id) => enabledFrame.contentDocument?.getElementById(id);
      await waitFor(async () => enabled('stop-fetch')?.hidden === true && (await workbookStorage('false'))?.rows.some((row) => row.id === closed.id), 'Opt-in closed history did not load.');
      const archived = await workbookStorage('false');
      if (archived.edits[closed.id]?.['custom-sync-note'] !== 'Archive this note') throw new Error('Closed-history migration lost custom notes.');
      if ((await workbookStorage('true')).rows.some((row) => row.id === closed.id)) throw new Error('Closed ticket appears in the main table storage.');
      if (enabled('closed-history').hidden || !enabled('history-grid').querySelector('table')) throw new Error('History was not shown below the main table.');
      enabled('keep-closed-history').click();
      await waitFor(async () => enabled('closed-history').hidden && await workbookStorage('false') == null, 'Turning history off did not delete its saved table.');
      enabledFrame.remove();
    }
    async function exerciseWorkbook(activeCount, inactiveCount) {
      await workbookStorage('history-options', { enabled: true });
      await workbookStorage('view:true', { view: 'pivot', pivotFields: { 'chart-type': 'grouped' } });
      const frame = document.createElement('iframe');
      frame.src = '/workbook.html';
      document.body.append(frame);
      function element(id) { return frame.contentDocument?.getElementById(id); }
      async function ready() {
        await waitFor(() => element('workbook-status')?.textContent.includes('source tasks loaded'), 'Workbook did not load saved task data. Status: ' + element('workbook-status')?.textContent);
      }
      await ready();
      const coverage = await (await fetch('/replay-coverage')).json();
      await waitFor(async () => (await workbookStorage('true'))?.rows.length === activeCount
        && (await workbookStorage('false'))?.rows.length === inactiveCount
        && element('stop-fetch').hidden, 'Automatic background pagination did not complete. Status: ' + element('workbook-status')?.textContent);
      if (element('grid').querySelectorAll('tbody tr').length === 0) throw new Error('Fetched tickets did not render.');
      if (!(await workbookStorage('false')).closedSince) throw new Error('Inactive fetch did not persist its previous-three-months-plus-current-month filter.');
      if (element('sheet').hidden || element('chart-type').value !== 'grouped') throw new Error('Old pivot preference did not migrate to Tickets with chart settings retained.');
      if (element('loaded-count').textContent !== String(activeCount)) throw new Error('Loaded-ticket summary is incorrect.');
      frame.style.width = '390px';
      if (frame.contentDocument.documentElement.scrollWidth > frame.contentWindow.innerWidth) throw new Error('Workbook overflows at a narrow viewport.');
      frame.style.width = '1200px';
      if (![...element('grid').querySelectorAll('tbody input[data-sheet-cell]')].filter((input) => input.getAttribute('aria-label') !== 'Sync note').every((input) => input.readOnly)) throw new Error('Fetched columns are not read only by default.');
      const win = frame.contentWindow;
      element('page-size').value = '50';
      element('page-size').dispatchEvent(new win.Event('change'));
      if (element('grid').querySelectorAll('tbody tr').length !== 50) throw new Error('Rows-per-page selection did not resize the table.');
      element('next').click();
      if (!element('page').textContent.includes('Page 2 of')) throw new Error('Pagination did not advance with selected page size.');
      element('previous').click();
      element('page-size').value = '25';
      element('page-size').dispatchEvent(new win.Event('input'));
      if (element('grid').querySelectorAll('tbody tr').length !== 25 || !element('page').textContent.includes('Showing 1–25')) throw new Error('Selecting 25 does not limit the main table to exactly 25 rows. ' + JSON.stringify({rows:element('grid').querySelectorAll('tbody tr').length,footer:element('page').textContent,size:element('page-size').value}));
      element('page-size').value = '50';
      element('page-size').dispatchEvent(new win.Event('change'));
      if (element('history-grid').querySelectorAll('tbody tr').length !== 50) throw new Error('Closed history is not separately paginated.');
      element('add-column').click();
      element('column-name').value = 'QA status';
      element('column-options').value = 'Ready' + String.fromCharCode(10) + 'Review';
      element('column-form').requestSubmit();
      element('manage-columns').click();
      if (frame.contentDocument.querySelector('input[aria-label^="Width for"]')) throw new Error('Column settings still contains width inputs.');
      if (!frame.contentDocument.querySelector('input[aria-label="Freeze Short description"]')?.checked) throw new Error('Short description is not frozen by default.');
      frame.contentDocument.querySelector('input[aria-label="Freeze Number"]').click();
      element('columns-dialog').close();
      const handle = element('grid').querySelector('[aria-label="Resize QA status"]');
      const startX = handle.getBoundingClientRect().left;
      handle.dispatchEvent(new win.PointerEvent('pointerdown', {button:0,pointerId:1,clientX:startX,bubbles:true}));
      frame.contentDocument.dispatchEvent(new win.PointerEvent('pointermove', {pointerId:1,clientX:startX+80,bubbles:true}));
      frame.contentDocument.dispatchEvent(new win.PointerEvent('pointerup', {pointerId:1,clientX:startX+80,bubbles:true}));
      await waitFor(async () => (await workbookStorage('true'))?.widths?.[element('grid').querySelector('[aria-label="Resize QA status"]').closest('th').dataset.columnKey] === 240, 'Dragged column width did not save in the background.');
      const resized = frame.contentDocument.querySelector('td select[aria-label="QA status"]');
      if (resized.getBoundingClientRect().width !== 240 || element('grid').querySelectorAll('th.frozen-column').length !== 2) {
        throw new Error('Column width or freeze settings did not apply.');
      }
      element('grid').scrollLeft = 800;
      const frozenNumber = element('grid').querySelector('input[aria-label="Search Number"]').closest('th').getBoundingClientRect();
      const frozenDescription = element('grid').querySelector('input[aria-label="Search Short description"]').closest('th').getBoundingClientRect();
      if (Math.abs(frozenNumber.right - frozenDescription.left) > 2) throw new Error('Frozen columns overlap or drift while horizontally scrolling.');
      element('grid').scrollLeft = 0;
      const cell = frame.contentDocument.querySelector('td select[aria-label="QA status"]');
      if (!cell || cell.options.length !== 3) throw new Error('Custom dropdown choices did not render.');
      cell.focus();
      cell.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      const nextRow = cell.closest('tr').nextElementSibling;
      if (frame.contentDocument.activeElement !== nextRow.querySelector('[data-sheet-cell]')) throw new Error('Tab navigation did not wrap to the next row.');
      cell.value = 'Ready';
      cell.dispatchEvent(new win.Event('change'));
      element('undo-edit').click();
      if (frame.contentDocument.querySelector('td select[aria-label="QA status"]').value !== '') throw new Error('Undo did not restore the original cell.');
      element('redo-edit').click();
      if (frame.contentDocument.querySelector('td select[aria-label="QA status"]').value !== 'Ready') throw new Error('Redo did not restore the edit.');
      frame.contentDocument.querySelector('button[aria-label="Filter QA status values"]').click();
      if (![...element('value-filter-list').querySelectorAll('label')].some((label) => label.textContent === 'Ready (1 row)')) throw new Error('Category row count missing.');
      element('unselect-values').click();
      const search = element('value-filter-search');
      search.value = 'Ready';
      search.dispatchEvent(new win.Event('input'));
      element('select-values').click();
      element('apply-values').click();
      if (element('matching-count').textContent !== '1') throw new Error('Matching-row summary did not follow filters.');
      if (!element('page').textContent.includes('1 matching rows')) throw new Error('Value filter did not isolate the edited task.');
      if (frame.contentDocument.querySelector('[data-view="pivot"], #pivot, #pivot-detail-dialog')) throw new Error('Removed pivot view remains in workbook.');
      element('add-column').click();
      element('column-name').value = 'QA effort';
      element('column-form').requestSubmit();
      const effort = frame.contentDocument.querySelector('td input[aria-label="QA effort"]');
      effort.value = '=2+3';
      effort.dispatchEvent(new win.Event('change'));
      const longValue = 'Full cell value: ' + 'This content extends beyond the column width. '.repeat(12);
      effort.value = longValue;
      effort.dispatchEvent(new win.Event('change'));
      const hoverCell = effort.closest('td');
      hoverCell.dispatchEvent(new win.PointerEvent('pointerover', { bubbles:true }));
      if (element('workbook-cell-tooltip').hidden || element('workbook-cell-tooltip').textContent !== longValue) throw new Error('Hover does not show the full overflowing cell value.');
      hoverCell.dispatchEvent(new win.PointerEvent('pointerout', { bubbles:true }));
      effort.value = '=2+3';
      effort.dispatchEvent(new win.Event('change'));
      const effortHandle = element('grid').querySelector('[aria-label="Resize QA effort"]');
      effortHandle.dispatchEvent(new win.KeyboardEvent('keydown', { key:'ArrowRight', bubbles:true,cancelable:true }));
      if (effortHandle.getAttribute('aria-valuenow') !== '170') throw new Error('Keyboard column resizing failed.');
      element('manage-columns').click();
      const findSetting = (label) => frame.contentDocument.querySelector('[aria-label="' + label + '"]');
      const originalLetter = findSetting('Filter QA status values').closest('th').querySelector('button').textContent.split(' · ')[0];
      const moveStatus = () => {
        const position = findSetting('Position for QA status');
        position.value = '2';
        position.dispatchEvent(new win.Event('change'));
      };
      moveStatus();
      if (!element('grid').querySelector('thead').rows[0].cells[3].textContent.includes('QA status')) throw new Error('Custom column did not move to third position.');
      if (element('matching-count').textContent !== '1') throw new Error('Column ordering lost value filters.');
      if (frame.contentDocument.activeElement !== findSetting('Position for QA status')) throw new Error('Position control lost keyboard focus after moving.');
      findSetting('Move QA status up').click();
      if (!element('grid').querySelector('thead').rows[0].cells[2].textContent.includes('QA status')) throw new Error('Move up did not reorder the column.');
      findSetting('Move QA status down').click();
      element('reset-column-order').click();
      const header = element('grid').querySelector('thead').rows[0];
      if (!header.cells[header.cells.length - 2].textContent.includes('QA status')) throw new Error('Reset did not restore the default column order.');
      moveStatus();
      if (!element('grid').querySelector('thead').rows[0].cells[3].textContent.startsWith(originalLetter + ' · ')) throw new Error('Reordering changed formula column letters.');
      findSetting('Read only Number').click();
      if (element('grid').querySelector('input[aria-label="Number"]').readOnly) throw new Error('Cannot unlock a fetched column.');
      findSetting('Read only QA status').click();
      const locked = element('grid').querySelector('select[aria-label="QA status"]');
      if (!locked.disabled) throw new Error('Custom dropdown did not become read only.');
      element('columns-dialog').close();
      const beforeLocked = locked.closest('tr').cells[2].querySelector('[data-sheet-cell]');
      beforeLocked.focus();
      beforeLocked.dispatchEvent(new win.KeyboardEvent('keydown', {key:'Tab',bubbles:true,cancelable:true}));
      if (frame.contentDocument.activeElement !== locked.closest('tr').cells[4].querySelector('[data-sheet-cell]')) throw new Error('Keyboard navigation gets trapped by a read-only dropdown.');
      element('manage-columns').click();
      locked.value = 'Review';
      locked.dispatchEvent(new win.Event('change'));
      if (locked.value !== 'Ready') throw new Error('Read-only custom column accepted an edit.');
      findSetting('Read only QA status').click();
      findSetting('Read only QA effort').click();
      element('columns-dialog').close();
      frame.contentDocument.querySelector('[data-view="charts"]').click();
      if (!element('chart-grid').textContent.includes('1 matching tasks')) throw new Error('Charts ignored the worksheet filter.');
      for (const [id, label] of [['chart-column', 'QA status'], ['chart-value', 'QA effort'], ['chart-aggregation', 'Sum']]) {
        const select = element(id);
        select.value = [...select.options].find((option) => option.textContent === label).value;
        select.dispatchEvent(new win.Event('change'));
      }
      const chart = [...element('chart-grid').querySelectorAll('article')]
        .find((article) => article.querySelector('h2')?.textContent === 'Sum of QA effort by QA status');
      if (![...chart?.querySelectorAll('svg rect title') ?? []].some((title) => title.textContent.endsWith(': 5'))) throw new Error('Custom graph did not aggregate the formula value.');
      if (!element('chart-grid').querySelector('svg circle')) throw new Error('Doughnut graphs were not rendered.');
      element('chart-type').value = 'stacked';
      element('chart-type').dispatchEvent(new win.Event('change'));
      element('chart-stack').value = 'state';
      element('chart-stack').dispatchEvent(new win.Event('change'));
      for (let attempt = 0; attempt < 120; attempt++) {
        const settings = await workbookStorage('view:true');
        const saved = await workbookStorage('true');
        if (settings?.view === 'charts' && Object.values(saved.edits ?? {}).some((edit) => Object.values(edit).includes('Ready'))) break;
        if (attempt === 119) throw new Error('Workbook edits and view were not persisted.');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const reloaded = new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
      frame.contentWindow.location.reload();
      await reloaded;
      await ready();
      if ((await workbookStorage('true')).columnOrder?.[2] !== (await workbookStorage('true')).custom.find((column) => column.label === 'QA status')?.key) throw new Error('Column order did not survive refresh and reload.');
      if (element('chart-type').value !== 'stacked' || element('chart-stack').value !== 'state') throw new Error('Chart type or stack settings did not survive reload.');
      if (element('page-size').value !== '50') throw new Error('Rows-per-page preference did not survive reload.');
      if (element('charts').hidden || !element('chart-grid').textContent.includes('1 matching tasks')) {
        throw new Error('The filtered chart view did not survive a reload.');
      }
      frame.contentDocument.querySelector('[data-view="sheet"]').click();
      if (!element('grid').querySelector('thead').rows[0].cells[3].textContent.includes('QA status')) throw new Error('Saved display order was not applied on reload.');
      if (element('grid').querySelector('input[aria-label="Number"]').readOnly || !element('grid').querySelector('input[aria-label="QA effort"]').readOnly) throw new Error('Read-only choices did not survive reload.');
      if (element('grid').querySelector('select[aria-label="QA status"]').getBoundingClientRect().width !== 240) throw new Error('Dragged width did not survive reload.');
      if (element('grid').querySelectorAll('th.frozen-column').length !== 2) throw new Error('Frozen columns did not survive reload.');
    }
    try {
      const graphTest = document.createElement('div');
      const allCategories = Array.from({ length: 40 }, (_, index) => ({ category: 'Category ' + index, team: index % 2 ? 'A' : 'B' }));
      drawGraph(graphTest, chartSeries(allCategories, 'category', 'team'), 'stacked', 'All categories');
      if (graphTest.querySelectorAll('details tbody tr').length !== 40 || graphTest.querySelectorAll('svg rect title').length !== 80) throw new Error('Graphs omitted categories beyond 25.');
      const launcherFrame = document.createElement('iframe');
      launcherFrame.style.width = '1000px';
      launcherFrame.src = '/launcher-test';
      document.body.append(launcherFrame);
      await waitFor(() => launcherFrame.contentDocument?.getElementById('shell')?.shadowRoot?.querySelector('button'), 'Shadow navigation launcher missing.');
      const doc = launcherFrame.contentDocument;
      const root = doc.getElementById('shell').shadowRoot;
      const button = root.querySelector('button');
      if (doc.querySelector('#aca-gsep-workbook-launch')) throw new Error('Launcher was added outside the Polaris header.');
      const searchContainer = root.querySelector('.search-container');
      const controls = root.querySelector('.polaris-header-controls');
      if (button.parentElement !== controls || button.nextElementSibling !== searchContainer) throw new Error('Launcher must be a header-controls sibling immediately before search-container.');
      const buttonRect = button.getBoundingClientRect();
      const searchRect = searchContainer.getBoundingClientRect();
      const controlsRect = controls.getBoundingClientRect();
      if (Math.abs((buttonRect.top + buttonRect.bottom) / 2 - (controlsRect.top + controlsRect.bottom) / 2) > 1 || buttonRect.right > searchRect.left || buttonRect.height !== 32) throw new Error('Launcher is misaligned or overlaps Polaris search. ' + JSON.stringify({button: buttonRect.toJSON(), search: searchRect.toJSON(), controls: controlsRect.toJSON()}));
      // ServiceNow can rerender its search wrapper without replacing the button.
      const replacement = searchContainer.cloneNode(true);
      searchContainer.remove();
      controls.prepend(replacement);
      await waitFor(() => button.nextElementSibling === replacement, 'Launcher did not realign after search rerender.');
      if (root.querySelectorAll('#aca-gsep-workbook-launch').length !== 1) throw new Error('Duplicate launchers after rerender.');
      if (launcherFrame.contentWindow.getComputedStyle(doc.querySelector('.hub-loading')).display !== 'none') throw new Error('Hub loading panel hides completed dashboards.');
      button.click();
      const overlay = doc.getElementById('aca-gsep-workbook-overlay');
      if (!overlay || overlay.getBoundingClientRect().top < controls.getBoundingClientRect().bottom) throw new Error('Workbook covers native navbar.');
      launcherFrame.remove();
      const coverage = await (await fetch('/replay-coverage')).json();
      await exerciseRefreshReconciliation(coverage.true.loaded);
      await exerciseWorkbook(coverage.true.loaded, coverage.false.total);
      output.textContent = 'GSEP_REPLAY_PASS ' + coverage.true.loaded + '/' + coverage.true.total + ' ' + coverage.false.loaded + '/' + coverage.false.total;
    } catch (error) {
      output.textContent = 'GSEP_REPLAY_FAIL ' + error.message;
    }
    await fetch('/result', { method: 'POST', body: output.textContent });
  </script>`]],
]);
content.set('/launcher.js', ['text/javascript', await fs.readFile('src/workbook-content.js')]);
content.set('/workbook-host.css', ['text/css', await fs.readFile('src/workbook-host.css')]);
const hub = await fs.readFile('src/hub.html', 'utf8');
content.set('/launcher-test', ['text/html', `<!doctype html><head><link rel="stylesheet" href="/workbook-host.css"><style>${hub.match(/<style>([\s\S]*?)<\/style>/)[1]}</style></head><body>
<div class="hub-loading" hidden>Loading</div><nav><div role="search">Other search</div></nav><div id="list_nav_task"><div role="search">Task search</div></div><sn-polaris-header id="shell" style="display:block;height:60px"></sn-polaris-header>
<script>
window.chrome = {runtime:{getURL: () => '/blank'}};
const root = document.getElementById('shell').attachShadow({mode:'open'});
root.innerHTML = '<style>.polaris-header-controls{display:flex;align-items:center;height:60px}.search-container{display:flex;align-items:center;flex:1;height:40px}.polaris-search{width:100%}.utility-menu{display:flex;align-items:center}.contextual-zone-button{display:inline-flex;width:32px;height:32px;align-items:center;justify-content:center}sn-search-input-wrapper{display:block;height:32px}</style><div class="polaris-header-controls can-animate"><div class="search-container"><div class="polaris-search polaris-enabled"><sn-search-input-wrapper></sn-search-input-wrapper></div></div><div class="utility-menu-container"><div class="utility-menu can-animate"><span role="button" class="contextual-zone-button" aria-label="Sidebar discussions">C</span><span role="button" class="contextual-zone-button" aria-label="Show help">?</span><span role="button" class="contextual-zone-button" aria-label="Show notifications">N</span><div role="button" class="contextual-zone-button user-menu" aria-label="User menu">U</div></div></div></div>';
root.querySelector('sn-search-input-wrapper').attachShadow({mode:'open'}).innerHTML = '<input type="search" aria-label="Polaris search" style="box-sizing:border-box;height:32px;width:100%">';
</script><script src="/launcher.js"></script></body>`]);
content.set('/blank', ['text/html', '<!doctype html><title>Workbook frame</title>']);
for (const file of ['workbook.html', 'workbook.css', 'styles.css']) {
  let body = await fs.readFile('src/' + file, 'utf8');
  if (file === 'workbook.html') body = body.replace('<head>', '<head><script src="/replay-fetch.js"></script>');
  content.set('/' + file, [file.endsWith('.html') ? 'text/html' : 'text/css', body]);
}
content.set('/replay-fetch.js', ['text/javascript', `
  const originalFetch = window.fetch.bind(window);
  window.__taskRequests = [];
  window.fetch = async (target, options) => {
    const url = new URL(target, location.href);
    if (url.origin !== 'https://boeing.service-now.com') return originalFetch(target, options);
    const post = options.method === 'POST';
    const params = post ? options.body : url.searchParams;
    const scope = params.get('sysparm_query')?.match(/^active=(true|false)/)?.[1];
    const first = params.get('sysparm_first_row');
    window.__taskRequests.push(scope);
    if (url.pathname !== '/task_list.do' || !scope || !first || params.get('sysparm_view') !== 'catalog') {
      throw new Error('Unexpected task request.');
    }
    if (options.credentials !== 'include') throw new Error('Missing session credentials mode.');
    if (post && (params.get('sysparm_ck') !== 'local-replay-token-000' || params.get('sysparm_refresh') !== 'true' || options.redirect !== 'error')) {
      throw new Error('The native-list refresh did not use the current test-session token.');
    }
    const ignoredOffset = !post && Number(first) > 1;
    const result = await originalFetch('/replay/' + scope + '/' + (ignoredOffset ? '1' : first), { signal: options.signal });
    if (!result.ok) throw new Error('Capture replay page missing for ' + scope + '/' + first + (post ? ' POST' : ' GET'));
    return {
      ok: result.ok, status: result.status, url: url.href,
      text: async () => {
        let html = await result.text();
        if (scope === 'false') {
          const query = params.get('sysparm_query');
          if (!query.includes('^closed_at>=')) throw new Error('Missing previous-three-months-plus-current-month closed-date filter.');
          html = html.replace(/(query=")active=false[^"]*(")/, '$1' + query + '$2');
        }
        return (ignoredOffset ? '<script>var g_ck = "local-replay-token-000";</script>' : '') + html;
      },
    };
  };
`]);
for (const file of await fs.readdir('src/js')) {
  if (file.endsWith('.js')) content.set('/js/' + file, ['text/javascript', await fs.readFile('src/js/' + file)]);
}
let receiveResult;
const replayResult = new Promise((resolve) => { receiveResult = resolve; });
const server = http.createServer((request, response) => {
  if (request.method === 'POST' && request.url === '/result') {
    let result = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => { if (result.length < 1024) result += chunk; });
    request.on('end', () => { response.writeHead(204).end(); receiveResult(result); });
    return;
  }
  const route = content.get(request.url) ?? (replayPages.has(request.url) ? ['text/plain', replayPages.get(request.url)] : null);
  if (!route) { response.writeHead(404).end(); return; }
  response.writeHead(200, {
    'Content-Type': route[0] + '; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; object-src 'none'",
  }).end(route[1]);
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
// An isolated profile keeps replay data out of the user's browser profile.
const profile = await fs.mkdtemp(path.resolve('.tmp/gsep-replay-'));
try {
  const child = spawn(browser, [
      '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking',
      `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/`,
  ], { windowsHide: true, stdio: 'ignore' });
  const closed = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve(`Browser exited with code ${code} before replay completed.`));
  });
  let timer;
  let result;
  try {
    result = await Promise.race([replayResult, closed, new Promise((resolve) => {
      timer = setTimeout(() => resolve('Browser replay timed out.'), 35000);
    })]);
  } finally {
    clearTimeout(timer);
    child.kill();
    await closed.catch(() => {});
  }
  const passed = result.match(/^GSEP_REPLAY_PASS ([\d/ ]+)$/);
  if (!passed) throw new Error(result);
  console.log(`GSEP browser replay verified active and inactive coverage: ${passed[1]}.`);
} finally {
  server.close();
  const resolved = path.resolve(profile);
  if (path.dirname(resolved) === path.resolve('.tmp') && path.basename(resolved).startsWith('gsep-replay-')) {
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}
