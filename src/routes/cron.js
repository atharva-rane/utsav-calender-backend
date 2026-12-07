'use strict';

const crypto = require('crypto');
const { Router } = require('express');
const config = require('../config');
const { createMailer } = require('../services/mailer');
const { sendDueReminders } = require('../services/reminderJob');
const { HttpError, asyncHandler } = require('../utils/errors');

const router = Router();

const safeEqual = (a, b) => {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
};

/**
 * Vercel functions are not long-running, so node-cron (used by server.js) never fires there.
 * Instead, something calls this endpoint every minute (Vercel Cron on a Pro plan, or a free
 * external pinger such as cron-job.org) and it sends whatever reminders are due.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>` (what Vercel Cron sends) or `?key=<CRON_SECRET>`
 * for pingers that cannot set headers.
 */
router.all(
  '/reminders',
  asyncHandler(async (req, res) => {
    const secret = process.env.CRON_SECRET;
    if (!secret) throw new HttpError(503, 'CRON_SECRET is not configured');

    const bearer = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const provided = bearer || String(req.query.key || '');
    if (!provided || !safeEqual(provided, secret)) throw new HttpError(401, 'Unauthorized');

    const mailer = createMailer(config.smtp);
    if (!mailer) throw new HttpError(503, 'Email is not configured (RESEND_API_KEY, or SMTP_HOST/SMTP_USER/SMTP_PASS)');

    if (mailer.warmUp) await mailer.warmUp();
    const result = await sendDueReminders(mailer, {
      // Resend queues ahead of time for an exact send. With SMTP, send as soon as a reminder is due
      // (no waiting), so the request finishes in seconds and fits cron-job.org's 30 s timeout.
      lookaheadSeconds: mailer.supportsScheduling ? 150 : 0,
    });
    res.json({ status: 'OK', ...result });
  }),
);

module.exports = router;
