// Email through HonkIO's REST API (plain fetch, no SDK), the same provider as the other Zeen apps.
// Without HONKIO_API_KEY and HONKIO_EMAIL_FROM nothing is sent, but every message is still written to the outbox
// (Platform › Outbox) so invites, payment links and resets can be copied by hand while testing.
const { run } = require('./db');

const env = (k) => (process.env[k] || '').trim();
const isEnabled = () => Boolean(env('HONKIO_API_KEY') && env('HONKIO_EMAIL_FROM'));

function sender(name) {
  const clean = String(name || '').replace(/["\\<>\r\n]/g, '').trim();
  return clean ? `"${clean}" <${env('HONKIO_EMAIL_FROM')}>` : env('HONKIO_EMAIL_FROM');
}

// Never throws: a failed email shouldn't break the page that sent it.
async function send({ to, subject, text, fromName, replyTo }) {
  if (!to) return false;
  if (!isEnabled()) {
    run('INSERT INTO outbox (to_email, subject, body, status) VALUES (?,?,?,?)', to, subject, text, 'not_configured');
    return false;
  }
  try {
    const r = await fetch('https://api.honkio.ca/v1/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env('HONKIO_API_KEY')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: sender(fromName), to, subject, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`HonkIO ${r.status}: ${(await r.text()).slice(0, 300)}`);
    run('INSERT INTO outbox (to_email, subject, body, status) VALUES (?,?,?,?)', to, subject, text, 'sent');
    return true;
  } catch (e) {
    console.error('[mail]', e.message);
    run('INSERT INTO outbox (to_email, subject, body, status, error) VALUES (?,?,?,?,?)', to, subject, text, 'failed', e.message);
    return false;
  }
}

module.exports = { send, isEnabled };
