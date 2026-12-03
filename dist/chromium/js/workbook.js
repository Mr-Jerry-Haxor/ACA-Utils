import { columnResizeHandle, normalizeColumnWidth } from './workbook-table.js';
import { installCellTooltips } from './workbook-cell-tooltip.js';
import { orderedColumns, moveColumn, isColumnReadOnly, frozenColumnKeys } from './workbook-columns.js';
import { emptyWorkbook, isClosedTask, mergeSourcePage, finishActiveRefresh, removeSourceRows, mergeClosedHistory, pageWindow } from './workbook-refresh.js';
import { chartSeries, weekLabel, drawGraph } from './workbook-charts.js';
import { fetchTaskPage, pivotTasks, closedSinceDate } from './workbook-data.js';
import { workbookStorage, workbookStorageBatch } from './workbook-store.js';
import { assignWorksheetSlots } from './workbook-addresses.js';
import { applyCellCommand, recordCellChanges } from './workbook-history.js';
import { calculateWorksheet, columnAddress } from './workbook-formulas.js';
import { exportExcel } from './export.js';
import { applyTableState, nextSort, uniqueColumnValues } from './table-state.js';

const $ = (id) => document.getElementById(id);
let pageSize = 25;
const pageSizes = [10, 25, 50, 100, 250];
const formats = [
  ['', 'General'], ['integer', 'Whole number'], ['decimal', 'Two decimal places'], ['percent', 'Percentage'],
];
let scope = 'true';
let keepClosedHistory = false;
let historyBook = emptyWorkbook();
let historyPage = 0;
let retiredRows = [];
let book;
let busy = false;
let page = 0;
const undoStack = [];
const redoStack = [];
let sort = [];
let selections = {};
let columnSearches = {};
let view = 'sheet';
let writes = Promise.resolve();
let fetchController;
let loadError = "";
let preferenceWrites = Promise.resolve();
let editingColumnKey = null;
let resizingColumn = false;
let renderAfterResize = false;
const hideCellTooltip = installCellTooltips([$('grid'), $('history-grid')]);
let chartSettings = { 'chart-column': '' };

function el(tag, content) {
  const element = document.createElement(tag);
  if (content != null) element.textContent = content;
  return element;
}

function bind(id, event, handler) {
  $(id).addEventListener(event, handler);
}

function report(message) {
  $('workbook-status').textContent = message;
}

function queueUpdates(entries) {
  const snapshot = structuredClone(entries);
  const write = writes.catch(() => {}).then(() => workbookStorageBatch(snapshot));
  writes = write;
  write.catch((error) => report(`Workbook changes could not be stored: ${error.message}`));
  return write;
}

function persist() {
  worksheetSlots();
  return queueUpdates([[scope, book]]);
}

function trimUndoHistory() {
  const custom = new Set(book.custom.map(({ key }) => key));
  const source = new Set(book.rows.map(({ id }) => id));
  const manual = new Set(book.manual.map(({ id }) => id));
  for (const stack of [undoStack, redoStack]) {
    const valid = stack.map((command) => command.filter(({ row, key }) => manual.has(row) || (source.has(row) && custom.has(key)))).filter((command) => command.length);
    stack.splice(0, stack.length, ...valid);
  }
}

async function run(action) {
  if (busy) return;
  busy = true;
  $('scope').disabled = true;
  $('sheet').inert = true;
  $('charts').inert = true;
  $('fetch').disabled = $('more').disabled = $('fetch-remaining').disabled = true;
  try { await action(); } catch (error) { report(error.message); }
  finally {
    busy = false;
    $('scope').disabled = false;
    $('scope').value = scope;
    $('sheet').inert = false;
    $('charts').inert = false;
    render();
  }
}

function resetFilters() {
  page = 0;
  selections = {};
  columnSearches = {};
  sort = [];
  $('search').value = '';
}

function visibleColumns() {
  return orderedColumns([...book.columns, ...book.custom], book.columnOrder).filter(({ key }) => !book.hidden?.includes(key));
}

function currentViewSettings() {
  const columns = visibleColumns();
  return {
    view, pageSize, chartSettings: { ...chartSettings }, search: $('search').value,
    sort: sort.flatMap(({ columnIndex, direction }) => columns[columnIndex] ? [{ key: columns[columnIndex].key, direction }] : []),
    filters: columns.map(({ key }, index) => ({
      key,
      text: columnSearches[index] ?? '',
      values: Object.hasOwn(selections, index) ? [...selections[index]] : null,
    })),
  };
}

function rememberView() {
  const key = `view:${scope}`;
  const settings = currentViewSettings();
  preferenceWrites = preferenceWrites.catch(() => {}).then(() => workbookStorage(key, settings));
  preferenceWrites.catch((error) => report(`View settings could not be saved: ${error.message}`));
}

function restoreView(settings) {
  resetFilters();
  pageSize = pageSizes.includes(settings?.pageSize) ? settings.pageSize : 25;
  $('page-size').value = String(pageSize);
  const byKey = new Map((settings?.filters ?? []).map((filter) => [filter.key, filter]));
  visibleColumns().forEach(({ key }, index) => {
    const filter = byKey.get(key);
    if (filter?.text) columnSearches[index] = filter.text;
    if (Array.isArray(filter?.values)) selections[index] = new Set(filter.values);
  });
  const savedSort = Array.isArray(settings?.sort) ? settings.sort : settings?.sort ? [settings.sort] : [];
  sort = savedSort.flatMap(({ key, direction }) => {
    const columnIndex = visibleColumns().findIndex((column) => column.key === key);
    return columnIndex >= 0 && ['asc', 'desc'].includes(direction) ? [{ columnIndex, direction }] : [];
  });
  $('search').value = settings?.search ?? '';
  chartSettings = { 'chart-column': '', ...(settings?.chartSettings ?? settings?.pivotFields) };
  $('chart-aggregation').value = chartSettings['chart-aggregation'] ?? 'Count';
  $('chart-type').value = chartSettings['chart-type'] ?? 'column';
  selectView(settings?.view ?? 'sheet');
}

function loadScope() {
  return run(loadScopeData);
}

async function loadScopeData() {
  await Promise.allSettled([writes, preferenceWrites]);
  scope = 'true';
  const [savedBook, settings, historyOptions] = await Promise.all([
    workbookStorage(scope), workbookStorage(`view:${scope}`), workbookStorage('history-options'),
  ]);
  book = savedBook ?? emptyWorkbook();
  keepClosedHistory = historyOptions?.enabled === true;
  $('keep-closed-history').checked = keepClosedHistory;
  historyBook = keepClosedHistory ? await workbookStorage('false') ?? emptyWorkbook() : emptyWorkbook();
  if (!keepClosedHistory) await queueUpdates([['false', null], ['view:false', null]]);
  const knownClosed = removeSourceRows(book, new Set(book.rows.filter(isClosedTask).map(({ id }) => id)));
  if (keepClosedHistory) retiredRows.push(...knownClosed);
  if (knownClosed.length) await persist();
  undoStack.length = redoStack.length = 0;
  restoreView(settings);
  showCoverage();
  render();
}

async function refreshBothTaskLists(taskScopes = ['true', 'false']) {
  if (fetchController || busy) return;
  fetchController = new AbortController();
  loadError = '';
  const { signal } = fetchController;
  $('stop-fetch').hidden = false;
  $('inactive-range').disabled = true;
  render();
  let failure;
  try {
    for (const taskScope of taskScopes.filter((value) => value === 'true' || keepClosedHistory)) {
      const since = taskScope === 'false' ? ($('inactive-range').value === 'all' ? null : closedSinceDate()) : null;
      const seen = new Set();
      const fetchedIds = new Set();
      let next = 1;
      let complete = false;
      try {
        while (next != null && !signal.aborted) {
          report(`Loading ${taskScope === 'true' ? 'active tickets' : 'closed-ticket history'} at row ${next}…`);
          const data = await fetchTaskPage(taskScope === 'true', next, AbortSignal.any([signal, AbortSignal.timeout(45000)]), since);
          if (signal.aborted) break;
          if (data.next != null && data.next <= next) throw new Error('ServiceNow pagination did not advance.');
          for (const { id } of data.rows) fetchedIds.add(id);
          if (taskScope === 'true') {
            const closed = removeSourceRows(book, new Set(data.rows.filter(isClosedTask).map(({ id }) => id)));
            for (const id of mergeSourcePage(book, data)) seen.add(id);
            if (keepClosedHistory) retiredRows.push(...closed);
            trimUndoHistory();
            await persist();
          } else {
            const confirmedClosed = removeSourceRows(book, new Set(data.rows.map(({ id }) => id)));
            retiredRows.push(...confirmedClosed);
            trimUndoHistory();
            mergeClosedHistory(historyBook, data, book, retiredRows);
            historyBook.closedSince = since;
            historyBook.refreshedAt = new Date().toISOString();
            await queueUpdates([['true', book], ['false', historyBook]]);
          }
          render();
          next = data.next;
          complete = next === null;
        }
        if (taskScope === 'true' && complete && !signal.aborted) {
          if (fetchedIds.size !== book.total) throw new Error('The ticket list changed while loading. Refresh again to finish reconciling removed tickets.');
          const removed = finishActiveRefresh(book, seen);
          book.refreshedAt = new Date().toISOString();
          if (keepClosedHistory) {
            retiredRows.push(...removed);
            removeSourceRows(historyBook, seen);
          } else retiredRows = [];
          trimUndoHistory();
          await queueUpdates([['true', book], ['false', keepClosedHistory ? historyBook : null]]);
          render();
        }
      } catch (error) {
        if (!signal.aborted) failure = error.message;
      }
      if (signal.aborted) break;
    }
  } finally {
    fetchController = undefined;
    $('inactive-range').disabled = false;
    $('stop-fetch').hidden = true;
    showCoverage();
    loadError = failure ?? '';
    if (failure) report(`${$('workbook-status').textContent} · Loading stopped: ${failure}`);
    render();
  }
}

function showCoverage() {
  const coverage = book.total === null
    ? 'Fetch the first page from ServiceNow to load tasks.'
    : `${book.rows.length.toLocaleString()} of ${book.total.toLocaleString()} source tasks loaded`;
  report(`${coverage} · ${book.manual.length} local rows`);
}

function fetchPage(replace, remaining = false) {
  if (fetchController) return;
  return run(async () => {
    if (!book) throw new Error('Open a worksheet before fetching tasks.');
    fetchController = new AbortController();
    $('stop-fetch').hidden = false;
    const { signal } = fetchController;
    const merged = new Map((replace ? [] : book.rows).map((row) => [row.id, row]));
    const columns = new Map((replace ? [] : book.columns).map((column) => [column.key, column]));
    let next = replace ? 1 : book.next;
    let pending = 0;
    const checkpoint = async () => {
      book.rows = [...merged.values()];
      const before = visibleColumns().map(({ key }) => key);
      book.columns = [...columns.values()];
      const after = visibleColumns().map(({ key }) => key);
      if (replace || before.some((key, index) => key !== after[index])) {
        resetFilters();
        rememberView();
      }
      await persist();
      pending = 0;
    };
    try {
      while (next != null && !signal.aborted) {
        report(`Fetching ServiceNow tasks at row ${next.toLocaleString()}…`);
        const data = await fetchTaskPage(scope === 'true', next, AbortSignal.any([signal, AbortSignal.timeout(45000)]), book.closedSince);
        if (data.next != null && data.next <= next) throw new Error('ServiceNow pagination did not advance.');
        mergeSourcePage(book, data);
        trimUndoHistory();
        const refreshed = new Map(book.rows.map((row) => [row.id, row]));
        for (const row of data.rows) {
          if (isClosedTask(row)) merged.delete(row.id);
          else merged.set(row.id, refreshed.get(row.id));
        }
        for (const column of data.columns) columns.set(column.key, column);
        next = book.next = data.next;
        book.total = data.total;
        pending++;
        if (pending >= 5 || !remaining) await checkpoint();
        if (!remaining) break;
        if (!signal.aborted && next != null) await new Promise((resolve) => setTimeout(resolve, 200));
      }
      if (pending) await checkpoint();
      showCoverage();
    } catch (error) {
      if (pending) await checkpoint();
      if (!signal.aborted) throw error;
      showCoverage();
    } finally {
      fetchController = undefined;
      $('stop-fetch').hidden = true;
    }
  });
}

function option(value, label = value) {
  const node = el('option', label);
  node.value = value;
  return node;
}

function render() {
  if (!book) return;
  if (resizingColumn) { renderAfterResize = true; return; }
  hideCellTooltip();
  updateHistoryButtons();
  $('fetch').disabled = busy || !!fetchController;
  $('more').disabled = $('fetch-remaining').disabled = busy || !!fetchController || book.next === null;
  const columns = visibleColumns()
    .map((column) => ({ ...column, numberFormat: book.formats?.[column.key] }));
  const rows = evaluatedRows();
  const filtered = applyTableState(rows, columns, { globalSearch: $('search').value, columnSearches, columnSelections: selections, sort });
  $('loaded-count').textContent = book.rows.length.toLocaleString();
  $('matching-count').textContent = filtered.length.toLocaleString();
  $('local-count').textContent = book.manual.length.toLocaleString();
  $('history-control').hidden = !keepClosedHistory;
  $('keep-closed-history').disabled = busy || !!fetchController;
  $('sync-state').textContent = fetchController ? 'Loading tickets…' : loadError ? 'Refresh incomplete' : book.total == null ? 'Ready to connect' : book.next == null ? 'Up to date' : 'More tickets available';
  $('load-progress').hidden = !fetchController;
  $('load-progress').max = Math.max(1, book.total ?? 1);
  $('load-progress').value = book.rows.length;
  $('clear').disabled = !$('search').value && !Object.keys(selections).length && !Object.values(columnSearches).some(Boolean);
  $('restore-rows').disabled = !(book.hiddenRows?.length);
  $('export').disabled = !filtered.length;
  $('export').onclick = () => exportExcel(applyTableState(evaluatedRows(), columns, {
    globalSearch: $('search').value, columnSearches, columnSelections: selections, sort,
  }), columns.map((column) => ({
    ...column,
    value: (row) => formattedNumber(row[column.key], column.numberFormat) ?? row[column.key],
  })), 'gsep-workbook');
  for (const id of ['chart-column', 'chart-value', 'chart-stack']) {
    const select = $(id);
    select.replaceChildren(option('', 'None'), ...columns.map(({ key, label }) => option(key, label)));
    select.value = columns.some(({ key }) => key === chartSettings[id]) ? chartSettings[id] : '';
  }
  $('chart-value').disabled = $('chart-aggregation').value === 'Count';
  if (view === 'sheet') { renderSheet(columns, filtered); renderClosedHistory(); }
  if (view === 'charts') renderCharts(filtered);
}

function updateHistoryButtons() {
  const editable = (stack) => stack.length && stack.at(-1).every(({ key }) => !isColumnReadOnly(book, key));
  $('undo-edit').disabled = !editable(undoStack);
  $('redo-edit').disabled = !editable(redoStack);
}

function editCells(changes) {
  if (changes.some(([, key]) => isColumnReadOnly(book, key))) {
    report('This column is read only. Change its setting in Column settings to edit it.');
    return;
  }
  const command = recordCellChanges(book.edits, changes);
  if (!command.length) return;
  undoStack.push(command);
  if (undoStack.length > 50) undoStack.shift();
  redoStack.length = 0;
  persist();
  updateHistoryButtons();
}

function replayEdit(undo) {
  const stack = undo ? undoStack : redoStack;
  const opposite = undo ? redoStack : undoStack;
  const command = stack.at(-1);
  if (!command || command.some(({ key }) => isColumnReadOnly(book, key))) return;
  stack.pop();
  applyCellCommand(book.edits, command, undo);
  opposite.push(command);
  persist();
  render();
}

function formattedNumber(value, format) {
  if (!format || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(String(value ?? '').trim())) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function formatCell(value, format, formula) {
  const number = formattedNumber(value, format);
  if (number === undefined) return formula ? value : '';
  const digits = format === 'integer' ? 0 : 2;
  return new Intl.NumberFormat('en-IN', {
    style: format === 'percent' ? 'percent' : 'decimal',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    useGrouping: false,
  }).format(number);
}

function evaluatedRows() {
  const { rows, columns } = worksheetSlots();
  const hidden = new Set(book.hiddenRows);
  return calculateWorksheet(rows.map(({ id, values }, index) => ({
    ...values, ...book.edits[id], _id: id, _sheetRow: index + 1,
  })), columns).filter(({ _id }) => !hidden.has(_id));
}

function worksheetSlots() {
  return {
    rows: assignWorksheetSlots([...book.rows, ...book.manual], book.rowAddresses ??= [], ({ id }) => id),
    columns: assignWorksheetSlots([...book.columns, ...book.custom], book.columnAddresses ??= [], ({ key }) => key),
  };
}

function renderSheet(columns, filtered) {
  const window = pageWindow(filtered.length, page, $('page-size').value);
  pageSize = window.size;
  page = window.page;
  $('page-size').value = String(pageSize);
  $('previous').disabled = page === 0;
  $('next').disabled = page === window.last;
  $('page').textContent = `Showing ${filtered.length ? window.start + 1 : 0}–${window.end} of ${filtered.length} matching rows · Page ${page + 1} of ${window.last + 1}`;
  const grid = $('grid');
  const active = document.activeElement?.dataset.columnSearch;
  const caret = active === undefined ? null : document.activeElement.selectionStart;
  const left = grid.scrollLeft;
  const table = el('table');
  table.className = 'worksheet-table';
  const head = table.createTHead().insertRow();
  const rowHeading = el('th', 'Worksheet row');
  rowHeading.title = 'Stable worksheet addresses for formulas; the footer shows the number of visible rows.';
  head.append(rowHeading);
  columns.forEach((column, index) => {
    const th = el('th');
    th.dataset.columnKey = column.key;
    th.style.setProperty('--column-width', columnWidth(column.key) + 'px');
    th.scope = 'col';
    const priority = sort.findIndex(({ columnIndex }) => columnIndex === index);
    const direction = sort[priority]?.direction;
    if (priority === 0) th.setAttribute('aria-sort', direction === 'asc' ? 'ascending' : 'descending');
    const address = columnAddress(book.columnAddresses.indexOf(column.key));
    const marker = priority >= 0 ? ` ${direction === 'asc' ? '↑' : '↓'}${priority + 1}` : '';
    const button = el('button', `${address} · ${column.label}${marker}`);
    button.className = 'column-sort';
    button.title = 'Click to sort. Shift-click to add or change this sort level.';
    button.onclick = (event) => {
      const next = nextSort(event.shiftKey ? sort[priority] : sort[0], index);
      if (!event.shiftKey) sort = next ? [next] : [];
      else if (priority < 0) sort.push(next);
      else if (next) sort[priority] = next;
      else sort.splice(priority, 1);
      page = 0;
      rememberView();
      render();
      grid.querySelector('thead')?.rows[0]?.cells[index + 1]?.querySelector('button')?.focus();
    };
    const search = el('input');
    search.placeholder = 'Contains…';
    search.setAttribute('aria-label', `Search ${column.label}`);
    search.dataset.columnSearch = index;
    search.value = columnSearches[index] ?? '';
    search.oninput = () => { columnSearches[index] = search.value; page = 0; rememberView(); render(); };
    const selectedCount = selections[index]?.size ?? 0;
    const picker = el('button', Object.hasOwn(selections, index) ? `Values (${selectedCount})` : 'Filter values');
    picker.className = 'workbook-value-picker';
    picker.setAttribute('aria-haspopup', 'dialog');
    picker.setAttribute('aria-label', `Filter ${column.label} values`);
    picker.onclick = () => openValueFilter(evaluatedRows(), column, index);
    th.append(button, search, picker, makeResizeHandle(column));
    head.append(th);
  });
  const body = table.createTBody();
  const visibleRows = filtered.slice(window.start, window.end);
  for (const [rowIndex, row] of visibleRows.entries()) {
    const tr = body.insertRow();
    const hide = el('button', 'Hide');
    hide.className = 'row-hide';
    hide.title = 'Hide row from this worksheet';
    hide.setAttribute('aria-label', `Hide worksheet row ${row._sheetRow}`);
    hide.onclick = () => {
      (book.hiddenRows ??= []).push(row._id);
      persist();
      render();
    };
    tr.insertCell().append(el('span', `${row._sheetRow} `), hide);
    for (const [columnIndex, column] of columns.entries()) {
      const cell = tr.insertCell();
      cell.dataset.columnKey = column.key;
      cell.style.setProperty('--column-width', columnWidth(column.key) + 'px');
      const value = row[column.key] ?? '';
      const input = el(column.options?.length ? 'select' : 'input');
      if (column.options?.length) input.append(option('', '—'), ...column.options.map((entry) => option(entry)));
      const source = book.edits[row._id]?.[column.key] ?? value;
      if (column.options?.length && source !== '' && !column.options.includes(source)) {
        input.append(option(source, `${source} (previous value)`));
      }
      input.value = source;
      input.setAttribute('aria-label', column.label);
      const readOnly = isColumnReadOnly(book, column.key);
      if (input.tagName === 'SELECT') input.disabled = readOnly;
      else input.readOnly = readOnly;
      input.setAttribute('aria-readonly', String(readOnly));
      cell.classList.toggle('readonly-cell', readOnly);
      if (readOnly) input.setAttribute('aria-description', 'Read only. Change in Column settings to edit.');
      input.dataset.sheetCell = '';
      input.onkeydown = (event) => {
        if (event.isComposing || event.ctrlKey || event.metaKey) return;
        const currentRow = page * pageSize + rowIndex;
        let nextRow = currentRow;
        let nextColumn = columnIndex;
        if (event.key === 'Enter' && input.tagName === 'INPUT') {
          nextRow += event.shiftKey ? -1 : 1;
        } else if (event.key === 'Tab') {
          nextColumn += event.shiftKey ? -1 : 1;
          if (nextColumn === columns.length) { nextColumn = 0; nextRow++; }
          if (nextColumn < 0) { nextColumn = columns.length - 1; nextRow--; }
        } else if (event.altKey && input.tagName === 'INPUT' && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
          nextRow += event.key === 'ArrowUp' ? -1 : 1;
        } else {
          return;
        }
        // Disabled dropdowns cannot receive focus. Skip them without trapping Tab.
        while (nextRow >= 0 && nextRow < filtered.length && columns[nextColumn]?.options?.length && isColumnReadOnly(book, columns[nextColumn].key)) {
          if (event.key === 'Tab') {
            nextColumn += event.shiftKey ? -1 : 1;
            if (nextColumn === columns.length) { nextColumn = 0; nextRow++; }
            if (nextColumn < 0) { nextColumn = columns.length - 1; nextRow--; }
          } else nextRow += event.shiftKey || event.key === 'ArrowUp' ? -1 : 1;
        }
        if (nextRow < 0 || nextRow >= filtered.length) return;
        event.preventDefault();
        const nextPage = Math.floor(nextRow / pageSize);
        if (nextPage !== page) {
          input.blur();
          page = nextPage;
          render();
        }
        const nextCell = grid.querySelector('tbody').rows[nextRow % pageSize]?.cells[nextColumn + 1];
        const editor = nextCell?.querySelector('[data-sheet-cell]');
        editor?.focus();
        if (editor?.tagName === 'INPUT') editor.select();
      };
      input.onchange = () => {
        if (isColumnReadOnly(book, column.key)) { input.value = source; return; }
        editCells([[row._id, column.key, input.value]]);
        const byId = new Map(evaluatedRows().map((entry) => [entry._id, entry]));
        for (const output of $('grid').querySelectorAll('output[data-field]')) {
          output.textContent = formatCell(
            byId.get(output.dataset.row)?.[output.dataset.field] ?? '',
            book.formats?.[output.dataset.field],
            output.previousElementSibling.value.startsWith('='),
          );
        }
      };
      input.onpaste = (event) => {
        const text = event.clipboardData?.getData('text/plain');
        if (!text || !/[\t\r\n]/.test(text)) return;
        event.preventDefault();
        const block = text.replace(/\r?\n$/, '').split(/\r?\n/).map((line) => line.split('\t'));
        const targets = filtered.slice(page * pageSize + rowIndex);
        const changes = [];
        for (const [r, cells] of block.entries()) {
          for (const [c, entry] of cells.entries()) {
            const field = columns[columnIndex + c];
            if (!targets[r] || !field || isColumnReadOnly(book, field.key) || (entry && field.options?.length && !field.options.includes(entry))) {
              report('Paste exceeds the visible columns or matching rows, includes a read-only column, or contains a value outside the column’s allowed options.');
              return;
            }
            changes.push([targets[r]._id, field.key, entry]);
          }
        }
        editCells(changes);
        showCoverage();
        render();
      };
      cell.append(input);
      if (!column.options?.length) {
        const output = el('output', formatCell(value, column.numberFormat, String(source).startsWith('=')));
        output.dataset.row = row._id;
        output.dataset.field = column.key;
        cell.append(output);
      }
    }
  }
  if (!filtered.length) {
    const empty = body.insertRow().insertCell();
    empty.colSpan = columns.length + 1;
    empty.textContent = book.total == null ? 'Your tickets will appear here as they load. Sign in to GSEP, then select Refresh tickets if loading does not start.' : filtered.length === 0 && (book.rows.length + book.manual.length > 0) ? 'No tickets match your filters. Clear filters or try a different search.' : 'No tickets in this task list.';
  }
  grid.replaceChildren(table);
  applyFrozenColumns();
  grid.scrollLeft = left;
  if (active !== undefined) {
    const search = grid.querySelector(`[data-column-search="${active}"]`);
    search?.focus({ preventScroll: true });
    if (caret != null) search?.setSelectionRange(caret, caret);
  }
}

function applyFrozenColumns() {
  const table = $('grid').querySelector('table');
  if (!table?.tHead) return;
  const columns = visibleColumns();
  const frozen = new Set(frozenColumnKeys(book, columns[0]?.key));
  let left = 0;
  columns.forEach(({ key }, index) => {
    const header = table.tHead.rows[0]?.cells[index + 1];
    if (!header) return;
    const cells = [header, ...[...table.tBodies[0].rows].map((row) => row.cells[index + 1]).filter(Boolean)];
    for (const cell of cells) {
      cell.classList.toggle('frozen-column', frozen.has(key));
      if (frozen.has(key)) cell.style.left = `${left}px`;
      else cell.style.removeProperty('left');
    }
    if (frozen.has(key)) left += header.getBoundingClientRect().width;
  });
}
new ResizeObserver(() => { if (book && view === 'sheet') applyFrozenColumns(); }).observe($('grid'));

function renderClosedHistory() {
  $('closed-history').hidden = !keepClosedHistory;
  if (!keepClosedHistory) { $('history-grid').replaceChildren(); return; }
  const columns = orderedColumns([...historyBook.columns, ...historyBook.custom], book.columnOrder).filter(({ key }) => !book.hidden?.includes(key));
  const rows = historyBook.rows.map(({ id, values }) => ({ ...values, ...historyBook.edits[id] }));
  const filtered = applyTableState(rows, columns, { globalSearch: $('search').value });
  const window = pageWindow(filtered.length, historyPage, pageSize);
  historyPage = window.page;
  const table = el('table');
  table.className = 'history-table';
  const header = table.createTHead().insertRow();
  for (const column of columns) {
    const th = el('th');
    th.dataset.columnKey = column.key;
    th.style.setProperty('--column-width', columnWidth(column.key) + 'px');
    const label = el('span', column.label);
    label.className = 'history-column-label';
    th.append(label, makeResizeHandle(column));
    header.append(th);
  }
  const body = table.createTBody();
  for (const row of filtered.slice(window.start, window.end)) {
    const tr = body.insertRow();
    for (const { key } of columns) {
      const cell = tr.insertCell();
      cell.dataset.columnKey = key;
      cell.style.setProperty('--column-width', columnWidth(key) + 'px');
      const content = el('span', row[key] ?? '');
      content.className = 'history-cell-content';
      cell.append(content);
    }
  }
  if (!filtered.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = Math.max(1, columns.length);
    cell.textContent = 'No closed tickets in saved history. Refresh tickets to load history from GSEP.';
  }
  $('history-grid').replaceChildren(table);
  $('history-page').textContent = `Showing ${filtered.length ? window.start + 1 : 0}–${window.end} of ${filtered.length} closed rows · Page ${historyPage + 1} of ${window.last + 1}`;
  $('history-previous').disabled = historyPage === 0;
  $('history-next').disabled = historyPage === window.last;
}

bind('history-previous', 'click', () => { historyPage--; renderClosedHistory(); });
bind('history-next', 'click', () => { historyPage++; renderClosedHistory(); });
bind('keep-closed-history', 'change', async () => {
  if (fetchController || busy) { $('keep-closed-history').checked = keepClosedHistory; return; }
  const enabled = $('keep-closed-history').checked;
  await run(async () => {
    const nextHistory = enabled ? historyBook : emptyWorkbook();
    await queueUpdates([['history-options', { enabled }], ['false', enabled ? nextHistory : null], ['view:false', null]]);
    keepClosedHistory = enabled;
    historyBook = nextHistory;
    historyPage = 0;
    if (!enabled) retiredRows = [];
  });
  $('keep-closed-history').checked = keepClosedHistory;
  if (enabled && keepClosedHistory) refreshBothTaskLists();
});

function openValueFilter(rows, column, index) {
  const items = uniqueColumnValues(rows, column);
  const selected = new Set(selections[index] ?? items.map(({ key }) => key));
  const dialog = $('value-filter-dialog');
  const search = $('value-filter-search');
  const list = $('value-filter-list');
  const limit = 100;
  let offset = 0;
  let matches = items;
  $('value-filter-title').textContent = `Filter ${column.label}`;
  search.value = '';

  function updateCount() {
    $('value-filter-count').textContent = `${selected.size.toLocaleString()} selected · ${matches.length.toLocaleString()} matching values`;
  }
  function draw() {
    list.replaceChildren(...matches.slice(offset, offset + limit).map(({ key, label, count }) => {
      const row = el('label');
      const checkbox = el('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selected.has(key);
      checkbox.onchange = () => {
        if (checkbox.checked) selected.add(key);
        else selected.delete(key);
        updateCount();
      };
      row.append(checkbox, el('span', `${label} (${count.toLocaleString()} ${count === 1 ? 'row' : 'rows'})`));
      return row;
    }));
    $('value-filter-prev').disabled = offset === 0;
    $('value-filter-next').disabled = offset + limit >= matches.length;
    updateCount();
  }
  function apply(clear) {
    if (clear || items.every(({ key }) => selected.has(key))) delete selections[index];
    else selections[index] = selected;
    dialog.close();
    page = 0;
    rememberView();
    render();
    $('grid').querySelectorAll('.workbook-value-picker')[index]?.focus();
  }
  search.oninput = () => {
    const term = search.value.trim().toLowerCase();
    matches = items.filter(({ label }) => label.toLowerCase().includes(term));
    offset = 0;
    draw();
  };
  $('select-values').onclick = () => { for (const { key } of matches) selected.add(key); draw(); };
  $('unselect-values').onclick = () => { for (const { key } of matches) selected.delete(key); draw(); };
  $('value-filter-prev').onclick = () => { offset -= limit; draw(); };
  $('value-filter-next').onclick = () => { offset += limit; draw(); };
  $('apply-values').onclick = () => apply(false);
  $('clear-values').onclick = () => apply(true);
  $('cancel-values').onclick = () => dialog.close();
  draw();
  dialog.showModal();
  search.focus();
}

function renderCharts(rows) {
  const columns = visibleColumns();
  const allColumns = [...book.columns, ...book.custom];
  const findField = (keys, label) => allColumns.find((column) => keys.includes(column.key) || label.test(column.label))?.key;
  const service = findField(['services_requested', 'u_services_requested', 'u_service_requested'], /^services? requested$/i);
  const closed = findField(['closed_at'], /^closed(?: at)?$/i);
  const substate = findField(['u_substate', 'substate', 'sub_state'], /^sub[ -]?state$/i);
  const now = new Date();
  const stamp = (value) => value ? Date.parse(value) : NaN;
  const state = (row) => String(row.state ?? '').trim().toLowerCase();
  const isClosed = (row) => /closed|complete|cancel/.test(state(row)) || ['3', '4', '7'].includes(state(row));
  const isPending = (row) => /pending|on hold/.test(state(row)) || state(row) === '-5';
  const isWork = (row) => /work in progress|in work/.test(state(row)) || state(row) === '2';
  const isOpen = (row) => /^(open|new)$/.test(state(row)) || state(row) === '1';
  const overdue = (row) => !isClosed(row) && stamp(row.due_date) < now.getTime();
  const dated = rows.map((row) => ({ ...row,
    openedMonth: monthLabel(row.opened_at), updatedMonth: monthLabel(row.sys_updated_on),
    dueMonth: monthLabel(row.due_date), closedWeek: closed ? weekLabel(row[closed]) : '',
  }));
  const derivedColumns = [
    { key: 'openedMonth', label: 'Opened month' }, { key: 'updatedMonth', label: 'Updated month' },
    { key: 'dueMonth', label: 'Due month' }, { key: 'closedWeek', label: 'Closed week (Monday)' },
  ];
  function card(id, title, data, group, type = 'column', stack = '', missing = '') {
    const article = el('article');
    article.className = 'workbook-chart';
    article.append(el('h2', title));
    article.append(el('p', `${data.length.toLocaleString()} matching tasks`));
    if (missing) { article.append(el('p', missing)); return article; }
    const controls = el('div');
    controls.className = 'graph-controls';
    const settings = [
      ['group', 'Group by', [...columns, ...derivedColumns], group],
      ['stack', 'Stacked by', [{ key: '', label: 'None' }, ...columns], stack],
      ['type', 'Graph', [{ key: 'column', label: 'Columns' }, { key: 'stacked', label: 'Stacked columns' }, { key: 'grouped', label: 'Grouped columns' }, { key: 'doughnut', label: 'Doughnut' }], type],
    ];
    const selected = {};
    for (const [key, label, choices, fallback] of settings) {
      const setting = `graph:${id}:${key}`;
      const value = chartSettings[setting] ?? fallback;
      selected[key] = choices.some((choice) => choice.key === value) ? value : fallback;
      const select = el('select');
      select.setAttribute('aria-label', `${title}: ${label}`);
      select.append(...choices.map(({ key, label }) => option(key, label)));
      select.value = selected[key];
      select.onchange = () => { chartSettings[setting] = select.value; rememberView(); render(); };
      const wrapper = el('label', label + ' ');
      wrapper.append(select);
      controls.append(wrapper);
    }
    drawGraph(article, chartSeries(data, selected.group, selected.stack), selected.type, title);
    article.append(controls);
    return article;
  }
  const overview = el('article');
  overview.className = 'workbook-chart chart-overview';
  overview.append(el('h2', 'Worksheet metrics'), el('p', `${rows.length} matching tasks`),
    el('p', `${dated.filter(overdue).length} with a past due date`),
    el('p', 'Graphs include every loaded matching row across all worksheet pages. Worksheet filters apply. Weekly groups start on Monday.'));
  const missingService = service ? '' : 'Services Requested is not included in this task list. Add that column in GSEP and refresh to populate this graph.';
  const missingClosed = closed ? '' : 'Closed at is not included in this task list. Add that column in GSEP and refresh to populate this graph.';
  const charts = [
    card('all', 'All Tasks', dated, 'state', 'doughnut'),
    card('created', 'Service Requests Created This Month', dated.filter((row) => monthLabel(row.opened_at) === monthLabel(now)), 'state', 'doughnut'),
    card('stale', 'WIP Tasks with No Updates in 7 Days', dated.filter((row) => isWork(row) && stamp(row.sys_updated_on) < now.getTime() - 7 * 86400000), service, 'column', '', missingService),
    card('weekly', 'Total Closed - Weekly', dated.filter((row) => isClosed(row) && row.closedWeek), 'closedWeek', 'column', '', missingClosed),
    card('deliverable', 'Deliverable Type', dated, service, 'column', '', missingService),
    card('pastdue', 'Past Dues', dated.filter(overdue), 'state', 'doughnut'),
    card('pastdue-service', 'Past Dues - Deliverable Type', dated.filter(overdue), service, 'column', '', missingService),
    card('pending-substate', 'Pending - Sub States', dated.filter(isPending), substate, 'doughnut', '', substate ? '' : 'Sub State is not included in this task list. Add that column in GSEP and refresh to populate this graph.'),
    card('pending-service', 'Pending - Deliverable Type', dated.filter(isPending), service, 'column', '', missingService),
  ];
  for (const [id, title, predicate] of [['pending', 'Pending', isPending], ['work', 'In Work', isWork], ['open', 'Open', isOpen], ['closed', 'Closed', isClosed]]) {
    charts.push(card(`${id}-team`, `${title} - Team`, dated.filter(predicate), 'assigned_to', 'stacked', service, missingService));
    if (id !== 'closed') charts.push(card(`${id}-team-overdue`, `${title} - Team - Past Due`, dated.filter((row) => predicate(row) && overdue(row)), 'assigned_to', 'stacked', service, missingService));
  }
  charts.push(card('closed-team-two-weeks', 'Closed - Team - Last Two Weeks', dated.filter((row) => isClosed(row) && stamp(row[closed]) >= now.getTime() - 14 * 86400000), 'closedWeek', 'grouped', 'assigned_to', missingClosed));
  for (const [key, title] of [['assignment_group', 'Tasks by assignment group'], ['assigned_to', 'Tasks by assignee'], ['cmdb_ci', 'Tasks by configuration item'], ['openedMonth', 'Opened by month'], ['updatedMonth', 'Updated by month'], ['dueMonth', 'Due by month']]) {
    charts.push(card(key, title, dated, key));
  }
  const group = $('chart-column').selectedOptions[0];
  const measure = $('chart-value').selectedOptions[0];
  const aggregation = $('chart-aggregation').value;
  const custom = el('article');
  custom.className = 'workbook-chart';
  if (!group?.value || (aggregation !== 'Count' && !measure?.value)) {
    custom.append(el('h2', 'Custom chart'), el('p', 'Choose a group and, for numeric summaries, a value field.'));
  } else {
    const title = aggregation === 'Count' ? `Task count by ${group.textContent}` : `${aggregation} of ${measure.textContent} by ${group.textContent}`;
    custom.append(el('h2', title));
    const stackedBy = $('chart-stack').value;
    const data = pivotTasks(rows, group.value, stackedBy, measure?.value, aggregation);
    const values = data.values.map(({ label, cells }) => ({ label, cells: cells.map((value) => Number.isFinite(value) ? value : 0) }));
    drawGraph(custom, { names: data.columns, values }, $('chart-type').value, title);
  }
  $('chart-grid').replaceChildren(overview, custom, ...charts);
}

function monthLabel(value) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).formatToParts(date);
  return `${parts.find(({ type }) => type === 'year').value}-${parts.find(({ type }) => type === 'month').value}`;
}

bind('scope', 'change', loadScope);
document.getElementById('close-workbook').addEventListener('click', () => {
  if (new URLSearchParams(location.search).has('embedded')) parent.postMessage({ source: 'aca-gsep-workbook', type: 'close' }, '*');
  else location.assign('dashboard.html');
});
bind('undo-edit', 'click', () => replayEdit(true));
bind('redo-edit', 'click', () => replayEdit(false));
bind('fetch', 'click', () => refreshBothTaskLists());
bind('more', 'click', () => fetchPage(false));
bind('fetch-remaining', 'click', () => fetchPage(false, true));
bind('stop-fetch', 'click', () => fetchController?.abort());
bind('search', 'input', () => { page = 0; rememberView(); render(); });
bind('clear', 'click', () => { resetFilters(); rememberView(); render(); });
function changePageSize() {
  const selected = Number($('page-size').value);
  pageSize = pageSizes.includes(selected) ? selected : 25;
  page = 0;
  rememberView();
  historyPage = 0;
  render();
}
bind('page-size', 'input', changePageSize);
bind('page-size', 'change', changePageSize);
bind('previous', 'click', () => { page--; render(); });
bind('next', 'click', () => { page++; render(); });
bind('add-row', 'click', () => {
  book.manual.push({ id: `local-${crypto.randomUUID()}`, values: {} });
  resetFilters();
  rememberView();
  page = Math.max(0, Math.floor((book.rows.length + book.manual.length - (book.hiddenRows?.length ?? 0) - 1) / pageSize));
  persist();
  showCoverage();
  render();
});
function openColumnEditor(column) {
  editingColumnKey = column?.key ?? null;
  $('column-dialog-title').textContent = column ? 'Edit custom column' : 'Add column';
  $('save-column').textContent = column ? 'Save column' : 'Add column';
  $('column-name').value = column?.label ?? '';
  $('column-options').value = column?.options?.join('\n') ?? '';
  $('column-dialog').showModal();
}
bind('add-column', 'click', () => openColumnEditor());
bind('restore-rows', 'click', () => {
  book.hiddenRows = [];
  persist();
  render();
});
function setColumnOrder(order, key, focusControl = 'position') {
  const settings = currentViewSettings();
  book.columnOrder = order;
  // Filters and sorting belong to field keys, even when display positions move.
  restoreView(settings);
  persist();
  rememberView();
  render();
  renderColumnSettings();
  const columns = orderedColumns([...book.columns, ...book.custom], book.columnOrder);
  const index = columns.findIndex((column) => column.key === key);
  const column = columns[index];
  $('column-order-status').textContent = column ? `${column.label} moved to position ${index + 1} of ${columns.length}.` : 'Default column order restored.';
  const row = [...$('column-list').children].find((row) => row.dataset.columnKey === key);
  const control = row?.querySelector(`[data-order-control="${focusControl}"]`);
  (control?.disabled ? row?.querySelector('[data-order-control="position"]') : control)?.focus();
  row?.scrollIntoView({ block: 'nearest' });
}

bind('reset-column-order', 'click', () => {
  setColumnOrder([], null);
  $('reset-column-order').focus();
});

function renderColumnSettings() {
  const list = $('column-list');
  list.replaceChildren();
  const columns = orderedColumns([...book.columns, ...book.custom], book.columnOrder);
  for (const [index, column] of columns.entries()) {
    const label = el('label');
    const checkbox = el('input');
    checkbox.type = 'checkbox';
    checkbox.setAttribute('aria-label', `Show ${column.label}`);
    checkbox.checked = !book.hidden?.includes(column.key);
    checkbox.onchange = () => {
      const hidden = new Set(book.hidden);
      if (checkbox.checked) hidden.delete(column.key);
      else hidden.add(column.key);
      book.hidden = [...hidden];
      resetFilters();
      rememberView();
      persist();
      render();
      row.classList.toggle('column-is-hidden', !checkbox.checked);
    };
    label.append(checkbox, document.createTextNode(column.label));
    const format = el('select');
    format.setAttribute('aria-label', `Number format for ${column.label}`);
    format.append(...formats.map(([key, name]) => option(key, name)));
    format.value = book.formats?.[column.key] ?? '';
    format.disabled = Boolean(column.options?.length);
    format.onchange = () => {
      (book.formats ??= {})[column.key] = format.value;
      persist();
      render();
    };
    const row = el('div');
    row.className = 'workbook-column-setting';
    row.classList.toggle('column-is-hidden', !checkbox.checked);
    row.dataset.columnKey = column.key;
    const identity = el('div');
    identity.className = 'column-identity';
    const kind = el('span', book.custom.includes(column) ? 'Custom column' : 'ServiceNow column');
    kind.className = 'column-kind';
    identity.append(label, kind);
    const ordering = el('div');
    ordering.className = 'column-order-controls';
    const position = el('select');
    position.setAttribute('aria-label', `Position for ${column.label}`);
    position.dataset.orderControl = 'position';
    position.append(...columns.map((_, i) => option(String(i), String(i + 1))));
    position.value = String(index);
    position.onchange = () => setColumnOrder(moveColumn(columns, column.key, Number(position.value)), column.key);
    const positionLabel = el('label', 'Position ');
    positionLabel.append(position);
    ordering.append(positionLabel);
    for (const [direction, delta, symbol] of [['up', -1, '↑'], ['down', 1, '↓']]) {
      const move = el('button', symbol);
      move.type = 'button';
      move.className = 'button column-move';
      move.dataset.orderControl = direction;
      move.setAttribute('aria-label', `Move ${column.label} ${direction}`);
      move.title = `Move ${direction}`;
      move.disabled = index + delta < 0 || index + delta >= columns.length;
      move.onclick = () => setColumnOrder(moveColumn(columns, column.key, index + delta), column.key, direction);
      ordering.append(move);
    }
    const formatLabel = el('label', 'Format ');
    formatLabel.append(format);
    const behavior = el('div');
    behavior.className = 'column-behavior';
    for (const [setting, text] of [['freeze', 'Freeze'], ['readonly', 'Read only']]) {
      const toggle = el('input');
      toggle.type = 'checkbox';
      toggle.setAttribute('aria-label', `${text} ${column.label}`);
      toggle.checked = setting === 'freeze'
        ? frozenColumnKeys(book, visibleColumns()[0]?.key).includes(column.key)
        : isColumnReadOnly(book, column.key);
      toggle.onchange = () => {
        if (setting === 'freeze') {
          const frozen = new Set(frozenColumnKeys(book, visibleColumns()[0]?.key));
          if (toggle.checked) frozen.add(column.key); else frozen.delete(column.key);
          book.frozenColumns = [...frozen];
          delete book.freezeFirstColumn;
        } else (book.columnReadOnly ??= {})[column.key] = toggle.checked;
        persist();
        render();
      };
      const toggleLabel = el('label');
      toggleLabel.append(toggle, document.createTextNode(text));
      behavior.append(toggleLabel);
    }
    row.append(ordering, identity, behavior, formatLabel);
    if (book.custom.includes(column)) {
      const edit = el('button', 'Edit');
      edit.type = 'button';
      edit.className = 'button';
      edit.setAttribute('aria-label', `Edit ${column.label}`);
      edit.onclick = () => openColumnEditor(column);
      row.append(edit);
    } else {
      const placeholder = el('span');
      placeholder.className = 'column-edit-placeholder';
      placeholder.setAttribute('aria-hidden', 'true');
      row.append(placeholder);
    }
    list.append(row);
  }
}
function columnWidth(key) {
  return normalizeColumnWidth(book.widths?.[key] ?? 160);
}

function makeResizeHandle(column) {
  return columnResizeHandle(column, {
    getWidth: () => columnWidth(column.key),
    resize: (width) => {
      (book.widths ??= {})[column.key] = width;
      for (const cell of document.querySelectorAll('.workbook-grid [data-column-key]')) {
        if (cell.dataset.columnKey !== column.key) continue;
        cell.style.setProperty('--column-width', width + 'px');
        cell.querySelector('.column-resize-handle')?.setAttribute('aria-valuenow', width);
      }
      applyFrozenColumns();
    },
    commit: () => { persist(); },
    start: () => {
      hideCellTooltip();
      resizingColumn = true;
      document.body.classList.add('resizing-column');
    },
    finish: () => {
      resizingColumn = false;
      document.body.classList.remove('resizing-column');
      if (renderAfterResize) { renderAfterResize = false; render(); }
    },
  });
}
bind('manage-columns', 'click', () => {
  renderColumnSettings();
  $('columns-dialog').showModal();
});
bind('cancel-column', 'click', () => $('column-dialog').close());
bind('column-form', 'submit', (event) => {
  event.preventDefault();
  const label = $('column-name').value.trim();
  if (!label) return;
  const options = [...new Set($('column-options').value.split(/\r?\n/).map((value) => value.trim()).filter(Boolean))];
  const existing = book.custom.find(({ key }) => key === editingColumnKey);
  if (existing) Object.assign(existing, { label, options });
  else book.custom.push({ key: `custom-${crypto.randomUUID()}`, label, options });
  $('column-dialog').close();
  event.target.reset();
  persist();
  render();
  if ($('columns-dialog').open) renderColumnSettings();
});
for (const id of ['chart-column', 'chart-value', 'chart-aggregation', 'chart-stack', 'chart-type']) {
  bind(id, 'change', () => {
    chartSettings[id] = $(id).value;
    rememberView();
    render();
  });
}
function selectView(next) {
  view = ['sheet', 'charts'].includes(next) ? next : 'sheet';
  for (const tab of document.querySelectorAll('[data-view]')) {
    const selected = tab.dataset.view === view;
    $(tab.dataset.view).hidden = !selected;
    tab.setAttribute('aria-pressed', String(selected));
    tab.setAttribute('aria-current', selected ? 'page' : 'false');
  }
}
for (const button of document.querySelectorAll('[data-view]')) {
  button.onclick = () => {
    if (!book || busy) return;
    selectView(button.dataset.view);
    rememberView();
    render();
  };
}
bind('inactive-range', 'change', () => refreshBothTaskLists(['false']));
await loadScope();
refreshBothTaskLists();
