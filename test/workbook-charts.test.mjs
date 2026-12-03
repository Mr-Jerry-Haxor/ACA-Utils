import test from 'node:test';
import assert from 'node:assert/strict';
import { chartSeries, weekLabel } from '../src/js/workbook-charts.js';

test('graphs retain all categories, blank values and every stacked record', () => {
  const rows = Array.from({ length: 40 }, (_, index) => ({ owner: `Team ${index}`, service: index % 2 ? 'ACP' : 'SCMP' }));
  rows.push({ owner: 'Team 0', service: 'ACP' }, { owner: '', service: '' });
  const data = chartSeries(rows, 'owner', 'service');
  assert.equal(data.values.length, 41);
  assert.equal(data.values.reduce((sum, { cells }) => sum + cells.reduce((a, b) => a + b, 0), 0), 42);
  assert.equal(data.values.find(({ label }) => label === 'Team 0').cells.reduce((a, b) => a + b, 0), 2);
  assert.ok(data.names.includes('(Blank)'));
});

test('weekly closed charts group dates by Monday including year boundaries', () => {
  assert.equal(weekLabel('2026-12-04 12:00:00'), '2026-11-30');
  assert.equal(weekLabel('2027-01-01T00:00:00Z'), '2026-12-28');
  assert.equal(weekLabel('2026-11-30T00:00:00Z'), '2026-11-30');
  assert.equal(weekLabel(''), '');
  assert.equal(weekLabel('invalid'), '');
});
