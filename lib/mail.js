'use strict';
/**
 * Sends account emails (password reset codes) through Brevo's free transactional email API.
 * Brevo lets you send from a single verified address (no domain needed), e.g. mavericktech.pk@gmail.com.
 *
 * Environment:
 *   BREVO_API_KEY   API key from Brevo → SMTP & API → API keys
 *   MAIL_FROM       the verified sender address (default mavericktech.pk@gmail.com)
 *   MAIL_FROM_NAME  sender name (default "Sasta Dawa")
 * Without BREVO_API_KEY, configured() is false and nothing is sent.
 */
let override = null; // tests inject a fake sender

function configured() {
  return !!(override || process.env.BREVO_API_KEY);
}

async function send({ to, subject, text, html }) {
  if (override) return override({ to, subject, text, html });
  const key = process.env.BREVO_API_KEY;
  if (!key) throw new Error('Email is not set up.');
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': key, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      sender: { email: process.env.MAIL_FROM || 'mavericktech.pk@gmail.com', name: process.env.MAIL_FROM_NAME || 'Sasta Dawa' },
      to: [{ email: to }],
      subject,
      textContent: text,
      htmlContent: html || undefined,
    }),
  });
  if (!r.ok) throw new Error('Email could not be sent (' + r.status + ').');
  return true;
}

module.exports = { configured, send, _setSender: (f) => (override = f) };
