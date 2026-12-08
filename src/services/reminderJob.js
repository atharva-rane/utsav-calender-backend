'use strict';

const cron = require('node-cron');
const config = require('../config');
const { query } = require('../db');

const { timezone } = config.reminders;
const MAX_PER_RUN = 200;
const STALE_AFTER = '2 days'; // a reminder this overdue is dropped instead of sent late

/**
 * `lookaheadSeconds` > 0 also picks up reminders due in the next few seconds. A mailer that can
 * schedule (Resend) queues them for their exact time; otherwise this waits until that moment and
 * then sends, so the email goes out on time even though the job only runs once a minute.
 */
async function sendDueReminders(mailer, { lookaheadSeconds = 0 } = {}) {
  // Drop reminders that were due long ago (e.g. the server was off, or the owner had no recipients).
  await query(
    `UPDATE reminders SET status = 'skipped'
     WHERE status = 'pending'
       AND (remind_date + remind_time) < (now() AT TIME ZONE $1) - $2::interval`,
    [timezone, STALE_AFTER],
  );

  // Reminder dates and times are wall-clock values in the configured timezone.
  const due = await query(
    `SELECT r.id, r.user_id,
            ((r.remind_date + r.remind_time) AT TIME ZONE $1) AS send_at,
            e.title, e.date, e.end_date, to_char(e.time, 'HH24:MI') AS time,
            to_char(e.end_time, 'HH24:MI') AS end_time, e.location
     FROM reminders r
     JOIN events e ON e.id = r.event_id
     WHERE r.status = 'pending'
       AND (r.remind_date + r.remind_time) <= (now() AT TIME ZONE $1) + make_interval(secs => $2)
     ORDER BY r.remind_date, r.remind_time, r.id
     LIMIT ${MAX_PER_RUN}`,
    [timezone, lookaheadSeconds],
  );
  const result = { due: due.length, sent: 0, failed: 0, waitingForRecipients: 0 };
  if (!due.length) return result;

  // Each reminder goes only to the recipients of the user who set it.
  const recipientsByUser = new Map();
  const recipientsOf = async (userId) => {
    if (!recipientsByUser.has(userId)) {
      const rows = await query('SELECT email FROM recipients WHERE user_id = $1', [userId]);
      recipientsByUser.set(
        userId,
        rows.map((row) => row.email),
      );
    }
    return recipientsByUser.get(userId);
  };

  for (const reminder of due) {
    const emails = await recipientsOf(reminder.user_id);
    if (!emails.length) {
      result.waitingForRecipients += 1;
      continue; // stays pending until the user adds someone (or it goes stale)
    }

    if (!mailer.supportsScheduling) {
      const waitMs = new Date(reminder.send_at).getTime() - Date.now();
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    }

    // Claim the reminder first so two overlapping runs (cron pings, retries) never email twice.
    const claimed = await query(
      `UPDATE reminders SET status = 'sent', sent_at = now()
       WHERE id = $1 AND status = 'pending' RETURNING id`,
      [reminder.id],
    );
    if (!claimed.length) continue;

    try {
      await mailer.sendReminder(reminder, emails, reminder.send_at);
      result.sent += 1;
    } catch (err) {
      result.failed += 1;
      console.error(`[reminders] could not send "${reminder.title}":`, err.message);
      // Hand it back so the next run retries.
      await query(`UPDATE reminders SET status = 'pending', sent_at = NULL WHERE id = $1`, [
        reminder.id,
      ]);
    }
  }
  return result;
}

/** Check every minute. Anything missed while the server was down is sent one minute at a time. */
function startReminderJob(mailer) {
  let running = false; // never let two runs overlap

  cron.schedule('* * * * *', async () => {
    if (running) return;
    running = true;
    try {
      await sendDueReminders(mailer);
    } catch (err) {
      console.error('[reminders] job failed:', err.message);
    } finally {
      running = false;
    }
  });
}

module.exports = { startReminderJob, sendDueReminders };
