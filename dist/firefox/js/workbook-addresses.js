// Keep an address reserved even while its task or field is absent from the source.
export function assignWorksheetSlots(records, keys, keyOf) {
  const positions = new Map(keys.map((key, index) => [key, index]));
  const slots = new Array(keys.length);
  for (const record of records) {
    const key = keyOf(record);
    let index = positions.get(key);
    if (index === undefined) {
      index = keys.length;
      keys.push(key);
      positions.set(key, index);
    }
    slots[index] = record;
  }
  return slots;
}
