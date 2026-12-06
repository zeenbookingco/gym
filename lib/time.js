// Event times are stored as the gym's local wall-clock time ("2026-11-29T10:00") in the gym's time zone, so
// everyone at the gym sees the same time no matter where the server runs.

function nowLocal(tz, d = new Date()) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

const isLocalStamp = (s) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}:00Z`));
const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const isHm = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));

// Works on the wall-clock value without any time zone conversion.
const asUtc = (stamp) => new Date(`${stamp}:00Z`);
const fromUtc = (d) => d.toISOString().slice(0, 16);
const addMinutes = (stamp, n) => fromUtc(new Date(asUtc(stamp).getTime() + n * 60_000));
const addDays = (ymd, n) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const fmt = (stamp, opts) => asUtc(stamp).toLocaleString('en-CA', { timeZone: 'UTC', ...opts });

// "10:00 a.m."
const prettyTime = (stamp) => (stamp ? fmt(stamp, { hour: 'numeric', minute: '2-digit' }) : '');
// "Sat, Nov 29"
const prettyDay = (stamp) => (stamp ? fmt(stamp, { weekday: 'short', month: 'short', day: 'numeric' }) : '');
// "Sat, Nov 29 · 10:00 a.m."
const prettyWhen = (stamp) => (stamp ? `${prettyDay(stamp)} · ${prettyTime(stamp)}` : '');
const monthTitle = (ymd) => new Date(`${ymd.slice(0, 7)}-01T12:00:00Z`).toLocaleDateString('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' });

// SQLite datetime('now') text (UTC) -> local "Nov 8, 9:41 p.m."
function prettyStamp(sqlUtc, tz) {
  if (!sqlUtc) return '';
  const d = new Date(String(sqlUtc).replace(' ', 'T') + 'Z');
  return d.toLocaleString('en-CA', { timeZone: tz, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function today(tz) { return nowLocal(tz).slice(0, 10); }

module.exports = { nowLocal, isLocalStamp, isYmd, isHm, addMinutes, addDays, prettyTime, prettyDay, prettyWhen, monthTitle, prettyStamp, today };

// Unix seconds for midnight at the start of a local date in a time zone (for telling Stripe when to cancel).
function localMidnightTs(ymd, tz) {
  const guess = Date.parse(`${ymd}T00:00:00Z`);
  const shown = Date.parse(`${nowLocal(tz, new Date(guess))}:00Z`); // what the wall clock reads at that instant
  return Math.round((guess - (shown - guess)) / 1000);
}
module.exports.localMidnightTs = localMidnightTs;
// "Mon, Dec 7" from YYYY-MM-DD
module.exports.prettyDate = (ymd, opts = { weekday: 'short', month: 'short', day: 'numeric' }) => (ymd ? new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-CA', { timeZone: 'UTC', ...opts }) : '');
