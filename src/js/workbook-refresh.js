export function emptyWorkbook() {
  return { columns: [], rows: [], custom: [], manual: [], edits: {}, next: null, total: null };
}

export function isClosedTask(row) {
  const values = row.values ?? {};
  return values.active === false || values.active === 'false'
    || /^(closed\b|cancelled\b|canceled\b)/i.test(String(values.state ?? '').trim())
    || ['3', '4', '7'].includes(String(values.state ?? '').trim());
}

export function mergeSourcePage(book, data, { active = true } = {}) {
  if (active) removeSourceRows(book, new Set(data.rows.filter(isClosedTask).map(({ id }) => id)));
  const custom = new Set(book.custom.map(({ key }) => key));
  const rows = new Map(book.rows.map((row) => [row.id, row]));
  const incoming = [];
  for (const row of data.rows) {
    if (active && isClosedTask(row)) continue;
    const previous = rows.get(row.id);
    // Source fields are authoritative. Only user-added columns survive refresh.
    const localValues = Object.fromEntries(Object.entries(previous?.values ?? {}).filter(([key]) => custom.has(key)));
    rows.set(row.id, { ...row, values: { ...localValues, ...row.values } });
    if (book.edits[row.id]) {
      const edits = Object.fromEntries(Object.entries(book.edits[row.id]).filter(([key]) => custom.has(key)));
      if (Object.keys(edits).length) book.edits[row.id] = edits;
      else delete book.edits[row.id];
    }
    incoming.push(row.id);
  }
  book.rows = [...rows.values()];
  book.columns = data.columns;
  book.total = data.total;
  book.next = data.next;
  return incoming;
}

export function removeSourceRows(book, ids) {
  const removed = [];
  book.rows = book.rows.filter((row) => {
    if (!ids.has(row.id)) return true;
    removed.push({ row, edits: book.edits[row.id] ?? {} });
    delete book.edits[row.id];
    return false;
  });
  book.hiddenRows = (book.hiddenRows ?? []).filter((id) => !ids.has(id));
  // Tombstones preserve formula addresses without retaining deleted ticket IDs.
  book.rowAddresses = (book.rowAddresses ?? []).map((id) => ids.has(id) ? null : id);
  return removed;
}

export function finishActiveRefresh(book, seen) {
  return removeSourceRows(book, new Set(book.rows.filter((row) => !seen.has(row.id)).map(({ id }) => id)));
}

export function mergeClosedHistory(history, data, activeBook, retired = []) {
  history.custom = [...new Map([...history.custom, ...activeBook.custom].map((column) => [column.key, column])).values()];
  const custom = new Set(history.custom.map(({ key }) => key));
  const prior = new Map(retired.map((record) => [record.row.id, record]));
  for (const row of data.rows) {
    const previous = prior.get(row.id);
    if (!previous) continue;
    const edits = { ...previous.row.values, ...previous.edits };
    history.edits[row.id] = Object.fromEntries(Object.entries(edits).filter(([key]) => custom.has(key)));
  }
  mergeSourcePage(history, data, { active: false });
  // Reopened tickets belong only to the active table.
  removeSourceRows(history, new Set(activeBook.rows.map(({ id }) => id)));
}

export function pageWindow(total, requestedPage, requestedSize) {
  const sizes = [10, 25, 50, 100, 250];
  const size = sizes.includes(Number(requestedSize)) ? Number(requestedSize) : 25;
  const last = Math.max(0, Math.ceil(total / size) - 1);
  const page = Math.min(last, Math.max(0, Number.isSafeInteger(requestedPage) ? requestedPage : 0));
  return { size, page, last, start: page * size, end: Math.min(total, (page + 1) * size) };
}
