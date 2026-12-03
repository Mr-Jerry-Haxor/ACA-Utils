export function orderedColumns(columns, savedOrder = []) {
  const remaining = new Map(columns.map((column) => [column.key, column]));
  const ordered = [];
  for (const key of savedOrder) {
    if (!remaining.has(key)) continue;
    ordered.push(remaining.get(key));
    remaining.delete(key);
  }
  return [...ordered, ...remaining.values()];
}

export function moveColumn(columns, key, position) {
  const keys = columns.map((column) => column.key);
  const from = keys.indexOf(key);
  if (from < 0 || !Number.isInteger(position)) return keys;
  keys.splice(from, 1);
  keys.splice(Math.max(0, Math.min(keys.length, position)), 0, key);
  return keys;
}


export function isColumnReadOnly(book, key) {
  if (Object.hasOwn(book.columnReadOnly ?? {}, key)) return book.columnReadOnly[key] === true;
  return !book.custom.some((column) => column.key === key);
}

export function frozenColumnKeys(book, firstKey) {
  if (Array.isArray(book.frozenColumns)) return book.frozenColumns;
  return [...new Set([...(book.freezeFirstColumn && firstKey ? [firstKey] : []), 'short_description'])];
}
