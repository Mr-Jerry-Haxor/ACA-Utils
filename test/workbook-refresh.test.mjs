import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyWorkbook, mergeSourcePage, finishActiveRefresh, mergeClosedHistory, removeSourceRows, pageWindow } from '../src/js/workbook-refresh.js';

function fixture() {
  return { ...emptyWorkbook(), columns: [{ key: 'state' }, { key: 'u_service' }],
    custom: [{ key: 'custom-notes', label: 'Notes' }],
    rows: [{ id: 'one', values: { state: 'Open', u_service: 'old' } }, { id: 'two', values: { state: 'Pending' } }],
    edits: { one: { state: 'old edit', u_service: 'old override', 'custom-notes': 'keep me' }, two: { 'custom-notes': 'closed notes' } },
    hiddenRows: ['two'], rowAddresses: ['one', 'two'],
  };
}
const data = (rows, next = null) => ({ rows, columns: [{ key: 'state' }, { key: 'u_service' }], total: 1, next });

test('fresh source values replace standard and prefixed overrides while preserving custom values', () => {
  const book = fixture();
  mergeSourcePage(book, data([{ id: 'one', values: { state: 'Work in Progress', u_service: 'new' } }]));
  assert.deepEqual(book.rows[0].values, { state: 'Work in Progress', u_service: 'new' });
  assert.deepEqual(book.edits.one, { 'custom-notes': 'keep me' });
});

test('partial refresh keeps unseen rows; only completing the active snapshot prunes missing rows and storage metadata', () => {
  const book = fixture();
  const seen = new Set(mergeSourcePage(book, data([{ id: 'one', values: { state: 'Open' } }], 51)));
  assert.equal(book.rows.length, 2);
  assert.ok(book.edits.two);
  const retired = finishActiveRefresh(book, seen);
  assert.deepEqual(book.rows.map(({ id }) => id), ['one']);
  assert.equal(book.edits.two, undefined);
  assert.deepEqual(book.hiddenRows, []);
  assert.deepEqual(book.rowAddresses, ['one', null]);
  assert.equal(retired[0].edits['custom-notes'], 'closed notes');
  assert.equal(JSON.stringify(book).includes('two'), false);
});

test('confirmed closed rows are immediately excluded from the active source', () => {
  const book = fixture();
  mergeSourcePage(book, data([{ id: 'one', values: { state: 'Closed Complete' } }]));
  assert.deepEqual(book.rows.map(({ id }) => id), ['two']);
  assert.equal(book.edits.one, undefined);
});

test('closed history retains custom notes separately and excludes reopened active tickets', () => {
  const book = fixture();
  const retired = removeSourceRows(book, new Set(['two']));
  const history = emptyWorkbook();
  mergeClosedHistory(history, data([{ id: 'two', values: { state: 'Closed Complete', u_service: 'latest closed data' } }]), book, retired);
  assert.equal(history.rows[0].values.state, 'Closed Complete');
  assert.equal(history.edits.two['custom-notes'], 'closed notes');
  assert.equal(history.edits.two.state, undefined);
  assert.deepEqual(book.rows.map(({ id }) => id), ['one']);
  book.rows.push({ id: 'two', values: { state: 'Open' } });
  mergeClosedHistory(history, data([]), book);
  assert.deepEqual(history.rows, []);
  assert.equal(history.edits.two, undefined);
});

test('page windows never exceed the chosen limit and clamp the last page after deletions', () => {
  for (const size of [10, 25, 50, 100, 250]) {
    for (const total of [0, 1, 24, 25, 26, 149, 920]) {
      for (let requested = 0; requested < 40; requested++) {
        const window = pageWindow(total, requested, String(size));
        assert.ok(window.end - window.start <= size);
        assert.ok(window.end <= total);
        assert.ok(window.page <= window.last);
      }
    }
  }
  assert.deepEqual(pageWindow(51, 2, '25'), { size: 25, page: 2, last: 2, start: 50, end: 51 });
  assert.equal(pageWindow(24, 2, '25').page, 0);
});
