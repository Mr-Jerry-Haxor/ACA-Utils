const taskOrigin = 'https://boeing.service-now.com';
const groups = ['ed3d24101b84f0d01c13da03b24bcb97', 'ae81d8021bb5b9101c13da03b24bcb90'];

export function closedSinceDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: 'numeric',
  }).formatToParts(now);
  const year = Number(parts.find(({ type }) => type === 'year').value);
  const month = Number(parts.find(({ type }) => type === 'month').value);
  // Include the current calendar month and the three complete months before it.
  return new Date(Date.UTC(year, month - 1 - 3, 1)).toISOString().slice(0, 10);
}

export function taskQuery(active, closedSince = null) {
  return `active=${active}^assignment_group=${groups[0]}^ORassignment_group=${groups[1]}`
    + (!active && closedSince ? `^closed_at>=${closedSince} 00:00:00` : '');
}

export function isGsepTaskQuery(query, active, closedSince = null) {
  return query === taskQuery(String(active) === 'true', closedSince);
}

export async function fetchTaskPage(active, firstRow, signal, closedSince = null) {
  const url = new URL('/task_list.do', taskOrigin);
  const params = new URLSearchParams({
    sysparm_query: taskQuery(active, closedSince),
    sysparm_first_row: String(firstRow),
    sysparm_view: 'catalog',
  });
  url.search = params;
  const options = { credentials: 'include', cache: 'no-store', signal };
  const response = await fetch(url, options);
  const html = await taskResponseText(response);
  let page = parseTaskPage(html);
  if (!isGsepTaskQuery(page.query, active, closedSince)) {
    throw new Error('ServiceNow returned a different task filter. The response was not imported.');
  }
  if (page.total > 0 && page.first !== firstRow && firstRow > 1) {
    // Some list sessions serve the first page for a GET offset. The native
    // list refresh uses a form POST with the current session's CSRF token.
    const token = html.match(/\bg_ck\s*=\s*["']([A-Za-z0-9_-]{16,512})["']/)?.[1];
    if (!token) throw new Error('ServiceNow ignored the page offset. Reopen the native task list and try again.');
    const body = new URLSearchParams(params);
    body.set('sysparm_scope', 'global');
    body.set('sysparm_want_session_messages', 'true');
    body.set('sysparm_refresh', 'true');
    body.set('sysparm_ck', token);
    const refreshed = await fetch(new URL('/task_list.do', taskOrigin), {
      ...options, method: 'POST', redirect: 'error', body,
    });
    page = parseTaskPage(await taskResponseText(refreshed), firstRow);
    if (!isGsepTaskQuery(page.query, active, closedSince)) throw new Error('ServiceNow returned a different task filter after refreshing the list.');
  } else if (page.total > 0 && page.first !== firstRow) {
    throw new Error('ServiceNow did not return the requested first page.');
  }
  return page;
}

async function taskResponseText(response) {
  if (!response.ok) throw new Error(`ServiceNow task request failed with HTTP ${response.status}.`);
  if (new URL(response.url).origin !== taskOrigin) throw new Error('ServiceNow redirected the task request. Sign in to ServiceNow and retry.');
  return response.text();
}

export function parseTaskPage(html, expectedFirst) {
  // Template contents remain inert. Only field names and plain cell text leave the template.
  const template = document.createElement('template');
  template.innerHTML = html;
  const table = template.content.querySelector('#task_table');
  if (!table) throw new Error('The task list was unavailable. Check your ServiceNow session and permissions.');
  const columns = [...table.querySelectorAll('thead th[name]')]
    .filter((cell) => /^[a-z][a-z0-9_]*$/i.test(cell.getAttribute('name')) && cell.getAttribute('name') !== 'search')
    .map((cell) => ({ key: cell.getAttribute('name'), label: cell.querySelector('a')?.textContent.trim() || cell.getAttribute('name').replaceAll('_', ' ') }));
  const rows = [...table.querySelectorAll('tbody tr[data-type="list2_row"][sys_id]')].map((tr) => {
    const cells = [...tr.cells].filter((cell) => !cell.classList.contains('list_decoration_cell'));
    if (cells.length !== columns.length) throw new Error('The ServiceNow column layout changed. Existing workbook data was kept.');
    return { id: tr.getAttribute('sys_id'), values: Object.fromEntries(columns.map((column, index) => [
      column.key, cells[index].textContent.replace(/\s+/g, ' ').trim(),
    ])) };
  });
  const [total, first, last] = ['total_rows', 'first_row', 'last_row'].map((name) => {
    const value = table.getAttribute(name);
    return /^\d+$/.test(value ?? '') ? Number(value) : NaN;
  });
  if (!columns.length || ![total, first, last].every(Number.isSafeInteger)
    || (total > 0 && (!rows.length || first < 1 || (expectedFirst != null && first !== expectedFirst) || last < first || last > total))
    || (total === 0 && rows.length)) {
    throw new Error('ServiceNow did not return the requested page. Existing workbook data was kept.');
  }
  return { columns, rows, total, first, next: last < total ? last + 1 : null, query: table.getAttribute('query') ?? '' };
}

export function readTaskCapture(har, active) {
  const pages = new Map();
  for (const entry of har?.log?.entries ?? []) {
    let url;
    try { url = new URL(entry.request.url); } catch { continue; }
    if (url.origin !== taskOrigin || url.pathname !== '/task_list.do' || entry.response?.status !== 200) continue;
    const { text, encoding } = entry.response.content ?? {};
    if (!text) continue;
    const html = encoding === 'base64' ? new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0))) : text;
    const page = parseTaskPage(html);
    if (!isGsepTaskQuery(page.query, active, closedSince)) continue;
    pages.set(page.first, page);
  }
  const initial = pages.get(1);
  if (!initial) throw new Error('This capture does not contain the first page of the selected GSEP task list.');
  const rows = new Map();
  const columns = new Map();
  let current = initial;
  while (current) {
    for (const column of current.columns) columns.set(column.key, column);
    for (const row of current.rows) rows.set(row.id, row);
    if (!current.next || current.next <= current.first || !pages.has(current.next)) break;
    current = pages.get(current.next);
  }
  return { columns: [...columns.values()], rows: [...rows.values()], total: initial.total, next: current.next };
}

export function pivotTasks(rows, rowKey, columnKey, valueKey, aggregation, { totals = false, maxCells = Infinity } = {}) {
  const groups = new Map();
  const columnTotals = new Map();
  const rowTotals = new Map();
  const grandTotal = newAggregate();
  for (const row of rows) {
    const name = rowKey ? String(row[rowKey] ?? '') || '(Blank)' : 'All tasks';
    const columnName = columnKey ? String(row[columnKey] ?? '') || '(Blank)' : 'Total';
    if (!groups.has(name)) groups.set(name, new Map());
    const group = groups.get(name);
    if (!group.has(columnName)) group.set(columnName, newAggregate());
    if (!columnTotals.has(columnName)) columnTotals.set(columnName, newAggregate());
    if (groups.size * columnTotals.size > maxCells) throw new Error('This pivot has too many cells to display. Filter the worksheet or choose fields with fewer distinct values.');
    const value = String(row[valueKey] ?? '').trim();
    const number = value ? Number(value) : NaN;
    addValue(group.get(columnName), number);
    if (totals) {
      if (!rowTotals.has(name)) rowTotals.set(name, newAggregate());
      addValue(rowTotals.get(name), number);
      addValue(columnTotals.get(columnName), number);
      addValue(grandTotal, number);
    }
  }
  const columns = [...columnTotals.keys()].sort();
  function result(cell) {
    if (aggregation === 'Count') return cell?.count ?? 0;
    if (!cell?.numeric) return '';
    return { Sum: cell.sum, Average: cell.sum / cell.numeric, Minimum: cell.min, Maximum: cell.max }[aggregation];
  }
  const values = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([label, cells]) => ({
    label,
    cells: columns.map((name) => result(cells.get(name))),
    ...(totals ? { total: result(rowTotals.get(label)) } : {}),
  }));
  return { columns, values, ...(totals ? {
    columnTotals: columns.map((name) => result(columnTotals.get(name))),
    grandTotal: result(grandTotal),
  } : {}) };
}

function newAggregate() {
  return { count: 0, numeric: 0, sum: 0, min: Infinity, max: -Infinity };
}

function addValue(cell, number) {
  cell.count++;
  if (!Number.isFinite(number)) return;
  cell.numeric++;
  cell.sum += number;
  cell.min = Math.min(cell.min, number);
  cell.max = Math.max(cell.max, number);
}
