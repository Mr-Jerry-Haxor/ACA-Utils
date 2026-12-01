import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExcelFilename, createXlsxBlob } from '../src/js/export.js';

test('Excel export retains dropdown choices in a hidden list sheet', async () => {
  const blob = createXlsxBlob([{ status: 'Ready' }], [
    { key: 'status', label: 'Status', options: ['Ready', 'Needs review, owner approval', 'A & B'] },
  ]);
  const text = new TextDecoder().decode(await blob.arrayBuffer());
  assert.match(text, /name="Workbook choices" sheetId="2" state="hidden"/);
  assert.match(text, /'Workbook choices'!\$A\$1:\$A\$3/);
  assert.match(text, /sqref="A2:A2"><formula1>WorkbookChoices_1<\/formula1>/);
  assert.match(text, /Needs review, owner approval/);
  assert.match(text, /A &amp; B/);
});

test('Excel export creates an XLSX package with worksheet, filters, and frozen header', async () => {
  const blob = createXlsxBlob(
    [{ application: 'Example & Test', count: 12 }],
    [{ key: 'application', label: 'Application' }, { key: 'count', label: 'Count' }],
    new Date('2026-10-30T00:00:00Z'),
  );
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  assert.equal(blob.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.deepEqual([...bytes.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  assert.match(text, /xl\/worksheets\/sheet1\.xml/);
  assert.match(text, /state="frozen"/);
  assert.match(text, /<autoFilter ref="A1:B2"\/>/);
  assert.match(text, /Example &amp; Test/);
});

test('Excel filenames contain the IST export date and time', () => {
  assert.equal(
    buildExcelFilename('All Non-Compliant Records', new Date('2026-10-30T00:00:00Z')),
    'All-Non-Compliant-Records-2026-10-30_05-30-00_IST.xlsx',
  );
});

test('Excel export stores formatted workbook percentages as numbers', async () => {
  const blob = createXlsxBlob([{ ratio: 0.25 }], [{ key: 'ratio', label: 'Ratio', numberFormat: 'percent' }]);
  const text = new TextDecoder().decode(await blob.arrayBuffer());
  assert.match(text, /<cellXfs count="5">/);
  assert.match(text, /<xf numFmtId="10"[^>]*applyNumberFormat="1"/);
  assert.match(text, /<c r="A2" s="4"><v>0\.25<\/v><\/c>/);
});
