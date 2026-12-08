'use strict';

const XLSX = require('xlsx');
const { isIsoDate, isTime } = require('../utils/validation');

const MAX_EVENT_DAYS = 366;

const EXCEL_EPOCH_OFFSET_DAYS = 25569; // days from 1899-12-30 (Excel) to 1970-01-01 (Unix)
const MS_PER_DAY = 86_400_000;
const MINUTES_PER_DAY = 1440;

/**
 * Excel stores real date cells as numbers (days since 1899-12-30).
 * Text cells (e.g. "2026-11-08") are passed through unchanged.
 */
function toIsoDate(value) {
  if (typeof value === 'number') {
    const ms = Math.round((Math.floor(value) - EXCEL_EPOCH_OFFSET_DAYS) * MS_PER_DAY);
    return new Date(ms).toISOString().slice(0, 10);
  }
  return String(value ?? '')
    .trim()
    .slice(0, 10);
}

/** Excel stores time cells as a fraction of a day (0.5 = 12:00). Text is passed through. */
function toTime(value) {
  if (typeof value === 'number') {
    const totalMinutes = Math.round((value % 1) * MINUTES_PER_DAY) % MINUTES_PER_DAY;
    const hours = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
    const minutes = String(totalMinutes % 60).padStart(2, '0');
    return `${hours}:${minutes}`;
  }
  return String(value ?? '').trim();
}

/** First non-empty value among several accepted header spellings. */
const pick = (row, ...names) => {
  for (const name of names) if (row[name] !== undefined && row[name] !== '') return row[name];
  return '';
};

const minutes = (time) => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};

/** Turn one spreadsheet row into an event, or null if it is not usable. */
function toEvent(rawRow) {
  // Headers are matched case-insensitively: "Title", " DATE " ... all work.
  const row = {};
  for (const [header, value] of Object.entries(rawRow)) {
    row[header.trim().toLowerCase()] = value;
  }

  const event = {
    title: String(row.title ?? '').trim(),
    date: toIsoDate(row.date),
    end_date: '',
    time: toTime(row.time),
    end_time: '',
    description: String(row.description ?? '').trim(),
    location: String(row.location ?? '').trim(),
    category: String(row.category ?? '').trim().replace(/\s+/g, ' '),
  };

  const rawEndDate = pick(row, 'end date', 'end_date', 'enddate', 'to', 'to date');
  const rawEndTime = pick(row, 'end time', 'end_time', 'endtime');
  const endDate = rawEndDate === '' ? '' : toIsoDate(rawEndDate);
  const endTime = rawEndTime === '' ? '' : toTime(rawEndTime);

  const hasValidTime = event.time === '' || isTime(event.time);
  if (!event.title || !isIsoDate(event.date) || !hasValidTime) return null;

  // Optional end date: must be a real date on/after the start, and not absurdly long.
  if (endDate !== '') {
    if (!isIsoDate(endDate) || endDate < event.date) return null;
    const days = (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${event.date}T00:00:00Z`)) / MS_PER_DAY;
    if (days >= MAX_EVENT_DAYS) return null;
    if (endDate !== event.date) event.end_date = endDate;
  }

  // Optional end time: only for timed events; on a one-day event it must be after the start.
  if (endTime !== '' && event.time !== '') {
    if (!isTime(endTime)) return null;
    if (!event.end_date && minutes(endTime) <= minutes(event.time)) return null;
    event.end_time = endTime;
  }
  return event;
}

/**
 * Read the first sheet of an .xlsx / .xls / .csv file.
 * Expected columns: title | date | time | description | location
 * Optional columns: end date | end time | category (the name of an existing category)
 * @returns {{ rows: object[], skipped: number }}
 */
function parseEventsWorkbook(buffer) {
  const workbook = XLSX.read(buffer);
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rawRows = sheet ? XLSX.utils.sheet_to_json(sheet, { defval: '' }) : [];

  const rows = rawRows.map(toEvent).filter(Boolean);
  return { rows, skipped: rawRows.length - rows.length };
}

module.exports = { parseEventsWorkbook, toIsoDate, toTime };
