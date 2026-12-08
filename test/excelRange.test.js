'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');

Object.assign(process.env, {
  DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  JWT_SECRET: 'test-secret',
  ADMIN_EMAIL: 'admin@test.com',
  ADMIN_PASSWORD: 'test',
});

const { parseEventsWorkbook } = require('../src/services/excelParser');

const workbookFrom = (rows) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Sheet1');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
};
const HEAD = ['title', 'date', 'time', 'end date', 'end time', 'category', 'location'];

test('end date, end time and category columns are read', () => {
  const { rows, skipped } = parseEventsWorkbook(
    workbookFrom([
      HEAD,
      ['Diwali', '2026-11-08', '', '2026-11-12', '', 'Festival', 'Hall'],
      ['Aarti', '2026-11-08', '18:00', '', '20:30', '  holiday ', ''],
    ]),
  );
  assert.equal(skipped, 0);
  assert.equal(rows[0].end_date, '2026-11-12');
  assert.equal(rows[0].category, 'Festival');
  assert.equal(rows[1].end_time, '20:30');
  assert.equal(rows[1].category, 'holiday');
});

test('files without the new columns still import (single-day, no category)', () => {
  const { rows } = parseEventsWorkbook(workbookFrom([['title', 'date'], ['Puja', '2026-11-08']]));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].end_date, '');
  assert.equal(rows[0].category, '');
});

test('bad ranges are skipped; same-day end date becomes a one-day event', () => {
  const { rows, skipped } = parseEventsWorkbook(
    workbookFrom([
      HEAD,
      ['Backwards', '2026-11-08', '', '2026-11-01', '', '', ''],
      ['Not a date', '2026-11-08', '', 'soon', '', '', ''],
      ['Too long', '2026-01-01', '', '2028-01-01', '', '', ''],
      ['End before start', '2026-11-08', '18:00', '', '17:00', '', ''],
      ['Same day', '2026-11-09', '', '2026-11-09', '', '', ''],
    ]),
  );
  assert.equal(skipped, 4);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].end_date, '');
});
