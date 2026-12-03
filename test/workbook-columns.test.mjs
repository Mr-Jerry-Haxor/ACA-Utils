import test from 'node:test';
import assert from 'node:assert/strict';
import { orderedColumns, moveColumn, isColumnReadOnly, frozenColumnKeys } from '../src/js/workbook-columns.js';
import { assignWorksheetSlots } from '../src/js/workbook-addresses.js';
import { calculateWorksheet } from '../src/js/workbook-formulas.js';

const columns = [{ key: 'state' }, { key: 'assignee' }, { key: 'due' }, { key: 'custom-notes' }];
test('a custom column can move directly to third position or step up and down', () => {
  const order = moveColumn(columns, 'custom-notes', 2);
  assert.deepEqual(order, ['state', 'assignee', 'custom-notes', 'due']);
  const reordered = orderedColumns(columns, order);
  assert.deepEqual(moveColumn(reordered, 'custom-notes', 1), ['state', 'custom-notes', 'assignee', 'due']);
  assert.deepEqual(columns.map(({ key }) => key), ['state', 'assignee', 'due', 'custom-notes']);
});
test('saved ordering tolerates removed fields and appends newly added fields once', () => {
  assert.deepEqual(orderedColumns(columns, ['custom-notes', 'missing', 'state', 'state']).map(({ key }) => key), ['custom-notes', 'state', 'assignee', 'due']);
  assert.deepEqual(orderedColumns(columns).map(({ key }) => key), columns.map(({ key }) => key));
});
test('display reordering keeps formula column addresses attached to their fields', () => {
  const original = [{ key: 'hours' }, { key: 'rate' }, { key: 'custom-total' }];
  const addresses = original.map(({ key }) => key);
  const display = orderedColumns(original, moveColumn(original, 'custom-total', 0));
  const formulaColumns = assignWorksheetSlots(display, addresses, ({ key }) => key);
  assert.equal(display[0].key, 'custom-total');
  assert.equal(calculateWorksheet([{ hours: 3, rate: 5, 'custom-total': '=A1*B1' }], formulaColumns)[0]['custom-total'], 15);
  assert.deepEqual(addresses, ['hours', 'rate', 'custom-total']);
});


test('short description freezes by default and explicit choices survive display reordering', () => {
  assert.deepEqual(frozenColumnKeys({}, 'number'), ['short_description']);
  assert.deepEqual(frozenColumnKeys({ frozenColumns: ['number', 'custom-total'] }, 'state'), ['number', 'custom-total']);
  assert.deepEqual(frozenColumnKeys({ frozenColumns: [] }, 'number'), []);
});
test('source columns default to read only while custom columns can be locked and source columns unlocked', () => {
  const book = { custom: [{ key: 'custom-total' }] };
  assert.equal(isColumnReadOnly(book, 'short_description'), true);
  assert.equal(isColumnReadOnly(book, 'custom-total'), false);
  book.columnReadOnly = { short_description: false, 'custom-total': true };
  assert.equal(isColumnReadOnly(book, 'short_description'), false);
  assert.equal(isColumnReadOnly(book, 'custom-total'), true);
});
