import { fetchTaskPage, pivotTasks, closedSinceDate } from './workbook-data.js';
import { workbookStorage } from './workbook-store.js';
import { assignWorksheetSlots } from './workbook-addresses.js';
import { applyCellCommand, recordCellChanges } from './workbook-history.js';
import { calculateWorksheet, columnAddress } from './workbook-formulas.js';
import { exportExcel } from './export.js';
import { applyTableState, nextSort, uniqueColumnValues } from './table-state.js';

const $ = (id) => document.getElementById(id);
const pageSize = 25;
const formats = [
  ['', 'General'], ['integer', 'Whole number'], ['decimal', 'Two decimal places'], ['percent', 'Percentage'],
];
let scope = 'true';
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
let preferenceWrites = Promise.resolve();
let editingColumnKey = null;
let pivotFields = { 'pivot-row': 'assignment_group', 'pivot-column': 'state', 'pivot-value': '', aggregation: 'Count', 'chart-column': '' };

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

function persist() {
  worksheetSlots();
  const snapshot = structuredClone(book);
  const key = scope;
  const write = writes.catch(() => {}).then(() => workbookStorage(key, snapshot));
  writes = write;
  write.catch((error) => report(`Workbook changes could not be stored: ${error.message}`));
  return write;
}

async function run(action) {
  if (busy) return;
  busy = true;
  $('scope').disabled = true;
  $('sheet').inert = true;
  $('pivot').inert = $('charts').inert = true;
  $('fetch').disabled = $('more').disabled = $('fetch-remaining').disabled = true;
  try { await action(); } catch (error) { report(error.message); }
  finally {
    busy = false;
    $('scope').disabled = false;
    $('scope').value = scope;
    $('sheet').inert = false;
    $('pivot').inert = $('charts').inert = false;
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
  return [...book.columns, ...book.custom].filter(({ key }) => !book.hidden?.includes(key));
}

function rememberView() {
  const columns = visibleColumns();
  const key = `view:${scope}`;
  const settings = {
    view, pivotFields: { ...pivotFields }, search: $('search').value,
    sort: sort.flatMap(({ columnIndex, direction }) => columns[columnIndex] ? [{ key: columns[columnIndex].key, direction }] : []),
    filters: columns.map(({ key }, index) => ({
      key,
      text: columnSearches[index] ?? '',
      values: Object.hasOwn(selections, index) ? [...selections[index]] : null,
    })),
  };
  preferenceWrites = preferenceWrites.catch(() => {}).then(() => workbookStorage(key, settings));
  preferenceWrites.catch((error) => report(`View settings could not be saved: ${error.message}`));
}

function restoreView(settings) {
  resetFilters();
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
  pivotFields = { 'pivot-row': 'assignment_group', 'pivot-column': 'state', 'pivot-value': '', aggregation: 'Count', 'chart-column': '', ...settings?.pivotFields };
  $('aggregation').value = pivotFields.aggregation;
  $('chart-aggregation').value = pivotFields['chart-aggregation'] ?? 'Count';
  selectView(settings?.view ?? 'sheet');
}

function loadScope() {
  return run(loadScopeData);
}

async function loadScopeData() {
  await Promise.allSettled([writes, preferenceWrites]);
  const selectedScope = $('scope').value;
  const [savedBook, settings] = await Promise.all([workbookStorage(selectedScope), workbookStorage(`view:${selectedScope}`)]);
  book = savedBook ?? { columns: [], rows: [], custom: [], manual: [], edits: {}, next: null, total: null };
  scope = selectedScope;
  undoStack.length = redoStack.length = 0;
  restoreView(settings);
  showCoverage();
  render();
}

async function refreshBothTaskLists(taskScopes = ['true', 'false']) {
  if (fetchController || busy) return;
  fetchController = new AbortController();
  const { signal } = fetchController;
  $('stop-fetch').hidden = false;
  $('inactive-range').disabled = true;
  render();
  let failure;
  try {
    for (const taskScope of taskScopes) {
      const since = taskScope === 'false' ? ($('inactive-range').value === 'all' ? null : closedSinceDate()) : null;
      let next = 1;
      let first = true;
      try {
      while (next != null && !signal.aborted) {
        report(`Loading ${taskScope === 'true' ? 'active' : 'inactive'} tickets at row ${next}…`);
        const data = await fetchTaskPage(taskScope === 'true', next, AbortSignal.any([signal, AbortSignal.timeout(45000)]), since);
        if (data.next != null && data.next <= next) throw new Error('ServiceNow pagination did not advance.');
        // Use the current worksheet so edits made during loading are retained.
        const target = taskScope === scope ? book : await workbookStorage(taskScope)
          ?? { columns: [], rows: [], custom: [], manual: [], edits: {} };
        const rows = new Map((first ? [] : target.rows).map((row) => [row.id, row]));
        for (const row of data.rows) rows.set(row.id, row);
        Object.assign(target, { rows: [...rows.values()], columns: data.columns, total: data.total,
          next: data.next, closedSince: since, refreshedAt: new Date().toISOString() });
        await workbookStorage(taskScope, structuredClone(target));
        if (taskScope === scope) { book = target; render(); }
        next = data.next;
        first = false;
      }
      } catch (error) {
        if (!signal.aborted) failure = error.message;
      }
      if (signal.aborted) break;
    }
  } catch (error) {
    if (!signal.aborted) failure = error.message;
  } finally {
    fetchController = undefined;
    $('inactive-range').disabled = false;
    $('stop-fetch').hidden = true;
    showCoverage();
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
        for (const row of data.rows) merged.set(row.id, row);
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

function preparePivotSelectors(columns) {
  for (const id of ['pivot-row', 'pivot-column', 'pivot-value']) {
    const select = $(id);
    const current = pivotFields[id];
    select.replaceChildren(option('', id === 'pivot-row' ? 'All tasks' : 'None'), ...columns.map(({ key, label }) => option(key, label)));
    select.value = columns.some(({ key }) => key === current) ? current : '';
  }
}

function render() {
  if (!book) return;
  updateHistoryButtons();
  $('fetch').disabled = busy || !!fetchController;
  $('more').disabled = $('fetch-remaining').disabled = busy || !!fetchController || book.next === null;
  const columns = visibleColumns()
    .map((column) => ({ ...column, numberFormat: book.formats?.[column.key] }));
  const rows = evaluatedRows();
  const filtered = applyTableState(rows, columns, { globalSearch: $('search').value, columnSearches, columnSelections: selections, sort });
  $('export').onclick = () => exportExcel(applyTableState(evaluatedRows(), columns, {
    globalSearch: $('search').value, columnSearches, columnSelections: selections, sort,
  }), columns.map((column) => ({
    ...column,
    value: (row) => formattedNumber(row[column.key], column.numberFormat) ?? row[column.key],
  })), 'gsep-workbook');
  preparePivotSelectors(columns);
  for (const id of ['chart-column', 'chart-value']) {
    const select = $(id);
    select.replaceChildren(option('', 'None'), ...columns.map(({ key, label }) => option(key, label)));
    select.value = columns.some(({ key }) => key === pivotFields[id]) ? pivotFields[id] : '';
  }
  $('chart-value').disabled = $('chart-aggregation').value === 'Count';
  if (view === 'sheet') renderSheet(columns, filtered);
  if (view === 'pivot') renderPivot(filtered, columns);
  if (view === 'charts') renderCharts(filtered);
}

function updateHistoryButtons() {
  $('undo-edit').disabled = !undoStack.length;
  $('redo-edit').disabled = !redoStack.length;
}

function editCells(changes) {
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
  const command = stack.pop();
  if (!command) return;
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
  const maxPage = Math.max(0, Math.ceil(filtered.length / pageSize) - 1);
  page = Math.min(page, maxPage);
  $('previous').disabled = page === 0;
  $('next').disabled = page === maxPage;
  $('page').textContent = `Page ${page + 1} of ${maxPage + 1} · ${filtered.length} matching rows`;
  const grid = $('grid');
  const active = document.activeElement?.dataset.columnSearch;
  const caret = active === undefined ? null : document.activeElement.selectionStart;
  const left = grid.scrollLeft;
  const table = el('table');
  table.className = book.freezeFirstColumn ? 'worksheet-table freeze-first-column' : 'worksheet-table';
  const head = table.createTHead().insertRow();
  head.append(el('th', 'Row actions'));
  columns.forEach((column, index) => {
    const th = el('th');
    th.style.setProperty('--column-width', columnWidth(column.key) + 'px');
    th.scope = 'col';
    const priority = sort.findIndex(({ columnIndex }) => columnIndex === index);
    const direction = sort[priority]?.direction;
    if (priority === 0) th.setAttribute('aria-sort', direction === 'asc' ? 'ascending' : 'descending');
    const address = columnAddress(book.columnAddresses.indexOf(column.key));
    const marker = priority >= 0 ? ` ${direction === 'asc' ? '↑' : '↓'}${priority + 1}` : '';
    const button = el('button', `${address} · ${column.label}${marker}`);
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
    th.append(button, search, picker);
    head.append(th);
  });
  const body = table.createTBody();
  const visibleRows = filtered.slice(page * pageSize, (page + 1) * pageSize);
  for (const [rowIndex, row] of visibleRows.entries()) {
    const tr = body.insertRow();
    const hide = el('button', 'Hide row');
    hide.onclick = () => {
      (book.hiddenRows ??= []).push(row._id);
      persist();
      render();
    };
    tr.insertCell().append(el('span', `${row._sheetRow} `), hide);
    for (const [columnIndex, column] of columns.entries()) {
      const cell = tr.insertCell();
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
            if (!targets[r] || !field || (entry && field.options?.length && !field.options.includes(entry))) {
              report('Paste exceeds the visible columns or matching rows, or contains a value outside the column’s allowed options.');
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
    empty.textContent = 'No matching rows.';
  }
  grid.replaceChildren(table);
  grid.scrollLeft = left;
  if (active !== undefined) {
    const search = grid.querySelector(`[data-column-search="${active}"]`);
    search?.focus({ preventScroll: true });
    if (caret != null) search?.setSelectionRange(caret, caret);
  }
}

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
    list.replaceChildren(...matches.slice(offset, offset + limit).map(({ key, label }) => {
      const row = el('label');
      const checkbox = el('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selected.has(key);
      checkbox.onchange = () => {
        if (checkbox.checked) selected.add(key);
        else selected.delete(key);
        updateCount();
      };
      row.append(checkbox, el('span', label));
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

function renderPivot(rows, columns) {
  const rowKey = $('pivot-row').value;
  const columnKey = $('pivot-column').value;
  const valueKey = $('pivot-value').value;
  const aggregation = $('aggregation').value;
  let data;
  try {
    data = pivotTasks(rows, rowKey, columnKey, valueKey, aggregation, {
      totals: true, maxCells: 20000,
    });
  } catch (error) {
    $('pivot-grid').replaceChildren(el('p', error.message));
    $('export-pivot').disabled = true;
    return;
  }
  const headers = [columns.find(({ key }) => key === $('pivot-row').value)?.label ?? 'Tasks', ...data.columns];
  if (columnKey) headers.push('Grand total');
  const table = el('table');
  table.createTHead().insertRow().append(...headers.map((label) => el('th', label)));
  const body = table.createTBody();
  const detailCell = (value, rowLabel, columnLabel) => {
    if (value === '' || (aggregation === 'Count' && value === 0)) return el('td', value);
    const cell = el('td');
    const button = el('button', value);
    button.type = 'button';
    button.className = 'pivot-drill';
    button.setAttribute('aria-label', `Show contributing tasks for ${[rowLabel, columnLabel].filter((label) => label != null).join(' / ') || 'grand total'}`);
    button.onclick = () => {
      const matches = rows.filter((row) => {
        if (rowLabel != null && rowKey && (String(row[rowKey] ?? '') || '(Blank)') !== rowLabel) return false;
        if (columnLabel != null && columnKey && (String(row[columnKey] ?? '') || '(Blank)') !== columnLabel) return false;
        const value = String(row[valueKey] ?? '').trim();
        return aggregation === 'Count' || (value !== '' && Number.isFinite(Number(value)));
      });
      openPivotDetail(matches, columns, [rowLabel, columnLabel].filter((label) => label != null).join(' / ') || 'Grand total');
    };
    cell.append(button);
    return cell;
  };
  const records = data.values.map(({ label, cells, total }) => [label, ...cells, ...(columnKey ? [total] : [])]);
  for (const [label, ...cells] of records) {
    body.insertRow().append(el('th', label), ...cells.map((value, index) => detailCell(value, label, data.columns[index])));
  }
  if (records.length) {
    const totals = [...data.columnTotals, ...(columnKey ? [data.grandTotal] : [])];
    table.createTFoot().insertRow().append(el('th', 'Grand total'), ...totals.map((value, index) => detailCell(value, null, data.columns[index])));
    records.push(['Grand total', ...totals]);
  }
  $('pivot-grid').replaceChildren(table);
  $('export-pivot').disabled = !records.length;
  $('export-pivot').onclick = () => exportExcel(
    records,
    headers.map((label, key) => ({ label, key })),
    'gsep-pivot',
  );
}

function openPivotDetail(rows, columns, label) {
  let detailPage = 0;
  $('pivot-detail-title').textContent = `Pivot detail · ${label}`;
  function draw() {
    const table = el('table');
    table.createTHead().insertRow().append(...columns.map((column) => el('th', column.label)));
    const body = table.createTBody();
    const start = detailPage * pageSize;
    const end = Math.min(start + pageSize, rows.length);
    for (const row of rows.slice(start, end)) {
      body.insertRow().append(...columns.map(({ key }) => el('td', row[key] ?? '')));
    }
    $('pivot-detail-grid').replaceChildren(table);
    $('pivot-detail-count').textContent = `${start + 1}–${end} of ${rows.length} contributing rows`;
    $('pivot-detail-prev').disabled = detailPage === 0;
    $('pivot-detail-next').disabled = end === rows.length;
  }
  $('pivot-detail-prev').onclick = () => { detailPage--; draw(); };
  $('pivot-detail-next').onclick = () => { detailPage++; draw(); };
  $('pivot-detail-export').onclick = () => exportExcel(rows, columns, 'gsep-pivot-detail');
  draw();
  $('pivot-detail-dialog').showModal();
}

function renderCharts(rows) {
  const overview = el('article');
  overview.className = 'workbook-chart';
  const overdue = rows.filter((row) => row.due_date && Date.parse(row.due_date) < Date.now());
  overview.append(el('h2', 'Worksheet metrics'), el('p', `${rows.length} matching tasks`), el('p', `${overdue.length} with a past due date`));
  const dated = rows.map((row) => ({
    ...row,
    openedMonth: monthLabel(row.opened_at),
    updatedMonth: monthLabel(row.sys_updated_on),
    dueMonth: monthLabel(row.due_date),
  }));
  const definitions = [
    ['state', 'Tasks by state'], ['assignment_group', 'Tasks by assignment group'],
    ['assigned_to', 'Tasks by assignee'], ['cmdb_ci', 'Tasks by configuration item'],
    ['openedMonth', 'Opened by month'], ['updatedMonth', 'Updated by month'], ['dueMonth', 'Due by month'],
  ];
  const charts = definitions.map(([key, title]) => {
    const chart = el('article');
    chart.className = 'workbook-chart';
    chart.append(el('h2', title));
    const data = pivotTasks(dated, key, '', '', 'Count');
    if (!key.endsWith('Month')) data.values.sort((a, b) => b.cells[0] - a.cells[0]);
    for (const { label, cells: [count] } of data.values.slice(0, 25)) {
      const bar = el('div');
      bar.className = 'workbook-bar';
      const meter = el('meter');
      meter.max = Math.max(1, rows.length);
      meter.value = count;
      meter.setAttribute('aria-label', label);
      bar.append(el('span', label), el('strong', count), meter);
      chart.append(bar);
    }
    if (data.values.length > 25) chart.append(el('p', `Showing 25 of ${data.values.length} groups. Use the pivot table for the full breakdown.`));
    return chart;
  });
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
    const values = pivotTasks(rows, group.value, '', measure?.value, aggregation).values
      .filter(({ cells }) => Number.isFinite(cells[0]))
      .sort((a, b) => Math.abs(b.cells[0]) - Math.abs(a.cells[0]));
    const maximum = Math.max(1, Math.abs(values[0]?.cells[0] ?? 0));
    const numberFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 4 });
    for (const { label, cells: [value] } of values.slice(0, 25)) {
      const bar = el('div');
      bar.className = 'workbook-bar';
      const meter = el('meter');
      meter.max = maximum;
      meter.value = Math.abs(value);
      meter.classList.toggle('negative', value < 0);
      meter.setAttribute('aria-label', `${label}, ${numberFormat.format(value)}`);
      bar.append(el('span', label), el('strong', numberFormat.format(value)), meter);
      custom.append(bar);
    }
    if (!values.length) custom.append(el('p', 'No matching values for this chart.'));
    if (values.length > 25) custom.append(el('p', `Showing the 25 largest values by magnitude out of ${values.length} groups.`));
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
bind('fetch', 'click', () => refreshBothTaskLists([scope]));
bind('more', 'click', () => fetchPage(false));
bind('fetch-remaining', 'click', () => fetchPage(false, true));
bind('stop-fetch', 'click', () => fetchController?.abort());
bind('search', 'input', () => { page = 0; rememberView(); render(); });
bind('clear', 'click', () => { resetFilters(); rememberView(); render(); });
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
function renderColumnSettings() {
  const list = $('column-list');
  list.replaceChildren();
  $('freeze-first-column').checked = Boolean(book.freezeFirstColumn);
  for (const column of [...book.columns, ...book.custom]) {
    const label = el('label');
    const checkbox = el('input');
    checkbox.type = 'checkbox';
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
    row.append(label, format);
    const widthLabel = el('label', 'Width (px) ');
    const width = el('input');
    width.type = 'number';
    width.min = '90';
    width.max = '600';
    width.value = columnWidth(column.key);
    width.setAttribute('aria-label', `Width for ${column.label}`);
    width.onchange = () => {
      const value = width.valueAsNumber;
      if (!Number.isFinite(value)) { width.value = columnWidth(column.key); return; }
      book.widths ??= {};
      book.widths[column.key] = Math.min(600, Math.max(90, Math.round(value)));
      width.value = columnWidth(column.key);
      persist();
      render();
    };
    widthLabel.append(width);
    row.append(widthLabel);
    if (book.custom.includes(column)) {
      const edit = el('button', 'Edit');
      edit.type = 'button';
      edit.className = 'button';
      edit.setAttribute('aria-label', `Edit ${column.label}`);
      edit.onclick = () => openColumnEditor(column);
      row.append(edit);
    }
    list.append(row);
  }
}
function columnWidth(key) {
  return book.widths?.[key] ?? 160;
}
bind('freeze-first-column', 'change', () => {
  book.freezeFirstColumn = $('freeze-first-column').checked;
  persist();
  render();
});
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
for (const id of ['pivot-row', 'pivot-column', 'pivot-value', 'aggregation', 'chart-column', 'chart-value', 'chart-aggregation']) {
  bind(id, 'change', () => {
    pivotFields[id] = $(id).value;
    rememberView();
    render();
  });
}
function selectView(next) {
  view = ['sheet', 'pivot', 'charts'].includes(next) ? next : 'sheet';
  for (const tab of document.querySelectorAll('[data-view]')) {
    const selected = tab.dataset.view === view;
    $(tab.dataset.view).hidden = !selected;
    tab.setAttribute('aria-pressed', String(selected));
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
