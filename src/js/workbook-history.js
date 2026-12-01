export function recordCellChanges(edits, changes) {
  const command = [];
  for (const [row, key, value] of changes) {
    const previous = edits[row]?.[key];
    if (previous === value) continue;
    command.push({ row, key, previous, value });
    (edits[row] ??= {})[key] = value;
  }
  return command;
}

export function applyCellCommand(edits, command, undo) {
  const changes = undo ? [...command].reverse() : command;
  for (const { row, key, previous, value } of changes) {
    const next = undo ? previous : value;
    if (next === undefined) {
      if (!edits[row]) continue;
      delete edits[row][key];
      if (!Object.keys(edits[row]).length) delete edits[row];
    } else {
      (edits[row] ??= {})[key] = next;
    }
  }
}
