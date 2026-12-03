import { taskQuery, closedSinceDate } from '../src/js/workbook-data.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { isGsepTaskQuery, pivotTasks } from '../src/js/workbook-data.js';
import { calculateWorksheet, columnAddress } from '../src/js/workbook-formulas.js';
import { assignWorksheetSlots } from '../src/js/workbook-addresses.js';

test('formula addresses remain bound to task IDs and column keys after source refresh', () => {
  const rowKeys = ['task-1', 'task-2'];
  const columnKeys = ['hours', 'cost', 'formula'];
  const current = [{ id: 'task-2', hours: 5, formula: '=A1+A2' }, { id: 'task-1', hours: 3 }];
  const fields = [{ key: 'formula' }, { key: 'hours' }];
  const columns = assignWorksheetSlots(fields, columnKeys, ({ key }) => key);
  let rows = assignWorksheetSlots(current, rowKeys, ({ id }) => id);
  assert.equal(calculateWorksheet(rows, columns)[1].formula, 8);
  rows = assignWorksheetSlots(current.slice(0, 1), rowKeys, ({ id }) => id);
  assert.equal(calculateWorksheet(rows, columns)[1].formula, '#REF!');
  assert.deepEqual(rowKeys, ['task-1', 'task-2']);
});
import { applyCellCommand, recordCellChanges } from '../src/js/workbook-history.js';

test('one undo reverses a pasted block and restores the underlying source for untouched cells', () => {
  const edits = { row1: { status: 'Review' } };
  const command = recordCellChanges(edits, [['row1', 'status', 'Ready'], ['row2', 'status', '']]);
  assert.deepEqual(edits, { row1: { status: 'Ready' }, row2: { status: '' } });
  applyCellCommand(edits, command, true);
  assert.deepEqual(edits, { row1: { status: 'Review' } });
  applyCellCommand(edits, command, false);
  assert.deepEqual(edits, { row1: { status: 'Ready' }, row2: { status: '' } });
});

test('GSEP imports require the requested activity state and exact assignment-group conditions', () => {
  const query = 'active=true^assignment_group=ed3d24101b84f0d01c13da03b24bcb97^ORassignment_group=ae81d8021bb5b9101c13da03b24bcb90';
  assert.equal(isGsepTaskQuery(query, true), true);
  assert.equal(isGsepTaskQuery(query, 'true'), true);
  assert.equal(isGsepTaskQuery(query, false), false);
  assert.equal(isGsepTaskQuery(query + '^NQactive=false', true), false);
  assert.equal(isGsepTaskQuery(query.replace('^OR', '^'), true), false);
});

test('pivot grand totals use all underlying values for weighted averages', () => {
  const rows = [
    { team: 'A', state: 'Open', value: 0 },
    { team: 'A', state: 'Open', value: 2 },
    { team: 'B', state: 'Closed', value: 10 },
  ];
  const pivot = pivotTasks(rows, 'team', 'state', 'value', 'Average', { totals: true });
  assert.deepEqual(pivot.columnTotals, [10, 1]);
  assert.deepEqual(pivot.values.map(({ total }) => total), [1, 10]);
  assert.equal(pivot.grandTotal, 4);
  assert.throws(() => pivotTasks(rows, 'team', 'state', 'value', 'Count', { maxCells: 3 }), /too many cells/);
});

test('worksheet evaluates ranges and dependencies without changing stored formulas', () => {
  const columns = [{ key: 'effort' }, { key: 'result' }];
  const rows = [
    { effort: '2', result: '=SUM(A1:A3)*2' },
    { effort: '3', result: '=B1+A2' },
    { effort: '', result: '=AVERAGE(A1:A3)' },
  ];
  assert.deepEqual(calculateWorksheet(rows, columns).map(({ result }) => result), [10, 13, 2.5]);
  assert.equal(rows[0].result, '=SUM(A1:A3)*2');
  assert.equal(columnAddress(26), 'AA');
});

test('worksheet reports invalid references, circular formulas, and division by zero', () => {
  const columns = [{ key: 'a' }, { key: 'b' }];
  const rows = [{ a: '=B1', b: '=A1+1' }, { a: '=A100', b: '=1/0' }];
  assert.deepEqual(calculateWorksheet(rows, columns), [
    { a: '#CYCLE!', b: '#CYCLE!' }, { a: '#REF!', b: '#DIV/0!' },
  ]);
});

test('workbook pivot groups along both axes and preserves zero and blank values', () => {
  const rows = [
    { group: 'A', state: 'Open', effort: '0' },
    { group: 'A', state: 'Open', effort: '4' },
    { group: 'A', state: 'Open', effort: '' },
    { group: 'A', state: 'Closed', effort: '8' },
    { group: 'B', state: 'Open', effort: '6' },
  ];
  assert.deepEqual(pivotTasks(rows, 'group', 'state', 'effort', 'Average'), {
    columns: ['Closed', 'Open'],
    values: [{ label: 'A', cells: [8, 2] }, { label: 'B', cells: ['', 6] }],
  });
  assert.deepEqual(pivotTasks(rows, '', '', '', 'Count').values, [{ label: 'All tasks', cells: [5] }]);
});


test('inactive queries constrain closed date without broadening group or activity conditions', () => {
  const since = closedSinceDate(new Date('2026-08-31T12:00:00Z'));
  assert.equal(since, '2026-05-01');
  assert.equal(closedSinceDate(new Date('2026-12-04T12:00:00Z')), '2026-09-01');
  assert.equal(closedSinceDate(new Date('2026-01-15T12:00:00Z')), '2025-10-01');
  assert.equal(closedSinceDate(new Date('2026-11-30T19:00:00Z')), '2026-09-01');
  const query = taskQuery(false, since);
  assert.equal(isGsepTaskQuery(query, false, since), true);
  assert.equal(isGsepTaskQuery(query, false), false);
  assert.equal(isGsepTaskQuery(query + '^NQactive=true', false, since), false);
  assert.equal(taskQuery(true, since).includes('closed_at'), false);
});
