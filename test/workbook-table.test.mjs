import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeColumnWidth } from '../src/js/workbook-table.js';

test('resized column widths remain usable and reject invalid saved values', () => {
  assert.equal(normalizeColumnWidth(241.6), 242);
  assert.equal(normalizeColumnWidth(-100), 90);
  assert.equal(normalizeColumnWidth(5000), 1200);
  assert.equal(normalizeColumnWidth('corrupt'), 160);
});
