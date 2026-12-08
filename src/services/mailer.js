'use strict';

const nodemailer = require('nodemailer');
const config = require('../config');

const escapeHtml = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );

const chunk = (items, size) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, i * size + size),
  );

const SIGNATURE = '|| Ambadnya || Nathsamvidh ||';
const NO_VENUE = 'To be announced';

/** '18:30' -> '6:30 pm'. */
function formatClock(time) {
  const [hours, minutes] = time.split(':').map(Number);
  const hour12 = hours % 12 || 12;
  return `${hour12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'am' : 'pm'}`;
}

/** '2026-11-08' + '18:30' -> 'Sunday, 8 November 2026, 6:30 pm' (no timezone shifting). */
function formatEventDate(date, time) {
  const day = new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  return time ? `${day}, ${formatClock(time)}` : day;
}

/** One day, a day with an end time, or a range of days: what the "Date:" line says. */
function formatEventWhen(event) {
  const start = formatEventDate(event.date, event.time);
  if (event.end_date) {
    return `${start} to ${formatEventDate(event.end_date, event.end_time)}`;
  }
  return event.time && event.end_time ? `${start} to ${formatClock(event.end_time)}` : start;
}

/** The three values shown in the email, with sensible fallbacks. */
function reminderDetails(event) {
  return {
    title: String(event.title ?? '').trim(),
    date: formatEventWhen(event),
    venue: String(event.location ?? '').trim() || NO_VENUE,
  };
}

function renderReminderText(event) {
  const { title, date, venue } = reminderDetails(event);
  return [
    'Hari Om,',
    '',
    `This is a gentle reminder regarding the upcoming ${title} scheduled as per the following details:`,
    '',
    `Event: ${title}`,
    `Date: ${date}`,
    `Venue: ${venue}`,
    '',
    'Kindly take note of the above details.',
    '',
    '',
    'Regards,',
    'Utsav Calendar',
    '',
    '',
    SIGNATURE,
  ].join('\n');
}

function renderReminderHtml(event) {
  const { title, date, venue } = reminderDetails(event);
  const row = (label, value) =>
    `<tr><td style="padding:4px 14px 4px 0;color:#6b6885;vertical-align:top">${label}</td>` +
    `<td style="padding:4px 0;font-weight:600">${escapeHtml(value)}</td></tr>`;

  return `
    <div style="font-family:Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.6;color:#2a2745;max-width:520px">
      <p style="margin:0 0 14px">Hari Om,</p>
      <p style="margin:0 0 14px">This is a gentle reminder regarding the upcoming
        <b>${escapeHtml(title)}</b> scheduled as per the following details:</p>
      <table style="border-collapse:collapse;margin:0 0 14px">
        ${row('Event:', title)}${row('Date:', date)}${row('Venue:', venue)}
      </table>
      <p style="margin:0 0 22px">Kindly take note of the above details.</p>
      <p style="margin:0 0 22px">Regards,<br>Utsav Calendar</p>
      <p style="margin:0;color:#8a4b08;letter-spacing:.02em">${escapeHtml(SIGNATURE)}</p>
    </div>`;
}

/**
 * Resend sender. Supports `sendAt`: the email is queued ahead of time and Resend delivers it at
 * that exact moment, independent of how often our own job runs.
 *
 * Every recipient gets their own email addressed to them (no BCC, no shared "To"), which looks
 * like a normal personal message to Gmail/Outlook and is far less likely to be filtered. An
 * Idempotency-Key per reminder + recipient means a retry can never send anyone a duplicate.
 */
function createResendMailer(smtp) {
  if (!smtp.from) throw new Error('MAIL_FROM is required when using RESEND_API_KEY');

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function post(payload, idempotencyKey) {
    for (let attempt = 1; ; attempt += 1) {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.resendApiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });
      if (response.ok) return;

      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt >= 4) {
        throw new Error(`Resend ${response.status}: ${(await response.text()).slice(0, 300)}`);
      }
      const retryAfter = Number(response.headers.get('retry-after')) || attempt;
      await wait(Math.min(retryAfter, 5) * 1000);
    }
  }

  return {
    supportsScheduling: true,
    async sendReminder(event, emails, sendAt) {
      const text = renderReminderText(event);
      const html = renderReminderHtml(event);
      const scheduled = sendAt && new Date(sendAt).getTime() - Date.now() > 15000;
      const when = new Date(sendAt).getTime();

      const queue = [...emails];
      const failures = [];
      const worker = async () => {
        while (queue.length) {
          const email = queue.shift();
          try {
            await post(
              {
                from: smtp.from,
                to: [email],
                subject: `Reminder: ${event.title}`,
                text,
                html,
                headers: { 'X-Entity-Ref-ID': `reminder-${event.id}-${when}` },
                ...(scheduled ? { scheduled_at: new Date(sendAt).toISOString() } : {}),
              },
              `reminder-${event.id}-${when}-${email}`,
            );
          } catch (err) {
            failures.push(`${email}: ${err.message}`);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(5, queue.length) }, worker));

      if (failures.length) {
        throw new Error(`${failures.length}/${emails.length} failed - ${failures[0]}`);
      }
    },
  };
}

/**
 * Create the email sender, or return null when SMTP is not configured.
 * `sendReminder(event, emails)` BCCs recipients in batches so nobody sees each other's address.
 */
function createMailer(smtp) {
  if (config.resendApiKey) return createResendMailer(smtp);
  if (!smtp.host || !smtp.user || !smtp.pass) return null;

  const transport = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.port === 465, // 465 = implicit TLS, 587 = STARTTLS
    auth: { user: smtp.user, pass: smtp.pass },
    // Fail fast instead of hanging until the serverless function is killed.
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    pool: true,
  });

  return {
    // Open the SMTP connection before the wait, so the send itself is instant.
    warmUp: () => transport.verify().catch(() => {}),
    async sendReminder(event, emails) {
      const text = renderReminderText(event);
      const html = renderReminderHtml(event);
      for (const batch of chunk(emails, config.reminders.recipientsPerEmail)) {
        await transport.sendMail({
          from: smtp.from,
          bcc: batch,
          subject: `Reminder: ${event.title}`,
          text,
          html,
        });
      }
    },
  };
}

module.exports = {
  createMailer,
  escapeHtml,
  formatEventDate,
  formatEventWhen,
  renderReminderText,
  renderReminderHtml,
};
