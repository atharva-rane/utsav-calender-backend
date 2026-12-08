'use strict';

const { HttpError } = require('./errors');

const MAX_EVENT_DAYS = 366;
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

/** True for real calendar dates written as YYYY-MM-DD (rejects e.g. 2026-02-30). */
function isIsoDate(value) {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** True for H:MM, HH:MM or HH:MM:SS. */
const isTime = (value) => typeof value === 'string' && TIME_PATTERN.test(value);

const toMinutes = (value) => {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
};

/** Validate and normalise an event payload coming from the client. */
function parseEventBody(body = {}) {
  const title = String(body.title ?? '').trim();
  const date = String(body.date ?? '').trim();
  const time = String(body.time ?? '').trim();

  if (!title) throw new HttpError(400, 'Title is required');
  if (title.length > 200) throw new HttpError(400, 'Title is too long (max 200 characters)');
  if (!isIsoDate(date)) throw new HttpError(400, 'Date must be a valid YYYY-MM-DD date');
  if (time && !isTime(time)) throw new HttpError(400, 'Time must look like HH:MM');

  // Optional end of a multi-day event. Same day as the start (or empty) means a one-day event.
  let endDate = String(body.end_date ?? '').trim();
  if (endDate && !isIsoDate(endDate)) {
    throw new HttpError(400, 'End date must be a valid YYYY-MM-DD date');
  }
  if (endDate && endDate < date) throw new HttpError(400, 'End date cannot be before the start date');
  if (endDate === date) endDate = '';
  if (endDate) {
    const days = (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000;
    if (days >= MAX_EVENT_DAYS) {
      throw new HttpError(400, `An event can last at most ${MAX_EVENT_DAYS} days`);
    }
  }

  // Optional end time (only meaningful for timed events).
  let endTime = time ? String(body.end_time ?? '').trim() : '';
  if (endTime && !isTime(endTime)) throw new HttpError(400, 'End time must look like HH:MM');
  if (endTime && !endDate && toMinutes(endTime) <= toMinutes(time)) {
    throw new HttpError(400, 'End time must be after the start time');
  }
  if (endTime && toMinutes(endTime) === toMinutes(time) && !endDate) endTime = '';

  const categoryId =
    body.category_id === null || body.category_id === undefined || body.category_id === ''
      ? null
      : parseId(body.category_id);

  return {
    title,
    date,
    time, // '' means "all day"; SQL turns it into NULL
    end_date: endDate, // '' means "one day"
    end_time: endTime,
    category_id: categoryId,
    location: String(body.location ?? '').trim(),
    description: String(body.description ?? '').trim(),
  };
}

/** A category name and its colour (#RRGGBB, stored lower-case). */
function parseCategoryBody(body = {}) {
  const name = String(body.name ?? '').trim().replace(/\s+/g, ' ');
  const color = String(body.color ?? '').trim().toLowerCase();
  if (!name) throw new HttpError(400, 'Category name is required');
  if (name.length > 40) throw new HttpError(400, 'Category name is too long (max 40 characters)');
  if (!COLOR_PATTERN.test(color)) throw new HttpError(400, 'Choose a colour for the category');
  return { name, color };
}

const USERNAME_PATTERN = /^[a-z0-9._@+-]{3,64}$/;

/** Validate and normalise a username (stored lower-case, so logins are not case sensitive). */
function parseUsername(value) {
  const username = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!USERNAME_PATTERN.test(username)) {
    throw new HttpError(
      400,
      'Username must be 3-64 characters: letters, numbers and . _ - @ + only',
    );
  }
  return username;
}

function parsePassword(value) {
  const password = String(value ?? '');
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  if (password.length > 200) throw new HttpError(400, 'Password is too long');
  return password;
}

function parseFullName(value) {
  const name = String(value ?? '').trim();
  if (name.length > 100) throw new HttpError(400, 'Name is too long (max 100 characters)');
  return name;
}

/** Parse a numeric route/body id or fail with 400. */
function parseId(value) {
  const id = Number.parseInt(value, 10);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Invalid id');
  return id;
}

module.exports = {
  isIsoDate,
  isTime,
  parseEventBody,
  parseCategoryBody,
  parseId,
  parseUsername,
  parsePassword,
  parseFullName,
};
