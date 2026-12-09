// Classes: weekly series become dated sessions a few weeks ahead; members book, join the waitlist or cancel.
// When a spot opens the first person on the waitlist gets it automatically and an email.
const { one, all, run, tx } = require('./db');
const { today, nowLocal, addDays, addMinutes, prettyWhen } = require('./time');
const G = require('./gyms');
const mailer = require('./mailer');
const realtime = require('./realtime');

const WEEKS_AHEAD = 6;

// Creates any missing sessions for the next few weeks. Cheap enough to run whenever a schedule page opens.
function generate(gym) {
  const start = today(gym.timezone), end = addDays(start, WEEKS_AHEAD * 7);
  const series = all(`SELECT s.*, t.duration_min, t.capacity type_capacity FROM class_series s JOIN class_types t ON t.id=s.class_type_id
    WHERE s.gym_id=? AND s.active=1 AND t.active=1`, gym.id);
  for (const s of series) {
    for (let d = start; d <= end; d = addDays(d, 1)) {
      if (new Date(`${d}T12:00:00Z`).getUTCDay() !== s.weekday) continue;
      if (d < s.starts_on || (s.ends_on && d > s.ends_on)) continue;
      run(`INSERT OR IGNORE INTO class_sessions (gym_id, class_type_id, series_id, starts_at, duration_min, instructor_id, room, capacity)
        VALUES (?,?,?,?,?,?,?,?)`, gym.id, s.class_type_id, s.id, `${d}T${s.start_hm}`, s.duration_min, s.instructor_id, s.room, s.capacity || s.type_capacity);
    }
  }
}

// When a series changes, future sessions without bookings are rebuilt; ones with bookings keep their time.
function resetFuture(gym, seriesId) {
  run(`DELETE FROM class_sessions WHERE series_id=? AND starts_at>=? AND id NOT IN (SELECT session_id FROM bookings WHERE status IN ('booked','waitlist'))`, seriesId, nowLocal(gym.timezone));
}

const sessionRow = (gym, id) => one(`SELECT s.*, t.name, t.color, t.description, u.name instructor,
    (SELECT COUNT(*) FROM bookings b WHERE b.session_id=s.id AND b.status IN ('booked','attended')) booked,
    (SELECT COUNT(*) FROM bookings b WHERE b.session_id=s.id AND b.status='waitlist') waiting
  FROM class_sessions s JOIN class_types t ON t.id=s.class_type_id LEFT JOIN users u ON u.id=s.instructor_id WHERE s.id=? AND s.gym_id=?`, id, gym.id);

function sessionsBetween(gym, from, to) {
  return all(`SELECT s.*, t.name, t.color, u.name instructor,
      (SELECT COUNT(*) FROM bookings b WHERE b.session_id=s.id AND b.status IN ('booked','attended')) booked,
      (SELECT COUNT(*) FROM bookings b WHERE b.session_id=s.id AND b.status='waitlist') waiting
    FROM class_sessions s JOIN class_types t ON t.id=s.class_type_id LEFT JOIN users u ON u.id=s.instructor_id
    WHERE s.gym_id=? AND s.starts_at>=? AND s.starts_at<? ORDER BY s.starts_at`, gym.id, from, to);
}

const waitlistPosition = (sessionId, memberId) => {
  const b = one('SELECT id FROM bookings WHERE session_id=? AND member_id=? AND status=?', sessionId, memberId, 'waitlist');
  return b ? one(`SELECT COUNT(*) n FROM bookings WHERE session_id=? AND status='waitlist' AND id<=?`, sessionId, b.id).n : null;
};

// Books a member in (or onto the waitlist). staff=true skips the booking window and class limits.
function book(gym, member, sessionId, { staff = false } = {}) {
  const s = sessionRow(gym, sessionId);
  if (!s || s.canceled) throw new Error('That class isn’t running.');
  const now = nowLocal(gym.timezone);
  if (addMinutes(s.starts_at, s.duration_min) <= now) throw new Error('That class has finished.');
  if (!staff) {
    if (s.starts_at > `${addDays(now.slice(0, 10), gym.booking_window_days)}T23:59`) throw new Error(`Classes open for booking ${gym.booking_window_days} days ahead.`);
    const ms = G.currentMembership(member.id);
    const a = G.access(gym, member, ms);
    if (a.level === 'deny') throw new Error(`You can’t book right now: ${a.reason.toLowerCase()}. Please see the front desk.`);
    if (ms.access === 'court') throw new Error('Your membership is for the courts. Ask the front desk about adding the gym and classes.');
    if (ms.classes_per_month === 0) throw new Error('Your membership doesn’t include classes. Ask the front desk about upgrading.');
    const left = G.classAllowance(member, ms, s.starts_at).left;
    if (left === 0) throw new Error('You’ve used all your classes for that month.');
  }
  return tx(() => {
    const existing = one('SELECT * FROM bookings WHERE session_id=? AND member_id=?', sessionId, member.id);
    if (existing && ['booked', 'attended', 'waitlist'].includes(existing.status)) return existing.status;
    const status = s.booked < s.capacity ? 'booked' : 'waitlist';
    if (existing) run(`UPDATE bookings SET status=?, late_cancel=0, created_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, status, existing.id);
    else run('INSERT INTO bookings (session_id, member_id, status) VALUES (?,?,?)', sessionId, member.id, status);
    realtime.publish(gym.id, 'class', { id: sessionId });
    return status;
  });
}

function cancelBooking(gym, member, sessionId, { staff = false } = {}) {
  const s = sessionRow(gym, sessionId);
  const b = s && one('SELECT * FROM bookings WHERE session_id=? AND member_id=?', sessionId, member.id);
  if (!b || !['booked', 'waitlist'].includes(b.status)) return { late: false };
  const now = nowLocal(gym.timezone);
  const late = !staff && b.status === 'booked' && addMinutes(s.starts_at, -60 * gym.cancel_cutoff_hours) < now;
  run(`UPDATE bookings SET status='canceled', late_cancel=?, updated_at=datetime('now') WHERE id=?`, late ? 1 : 0, b.id);
  if (b.status === 'booked') promote(gym, sessionId);
  realtime.publish(gym.id, 'class', { id: sessionId });
  return { late };
}

// Moves the first person on the waitlist into an open spot and lets them know.
function promote(gym, sessionId) {
  const s = sessionRow(gym, sessionId);
  if (!s || s.canceled || s.booked >= s.capacity) return;
  const next = one(`SELECT b.*, m.first_name, m.email FROM bookings b JOIN members m ON m.id=b.member_id
    WHERE b.session_id=? AND b.status='waitlist' ORDER BY b.id LIMIT 1`, sessionId);
  if (!next) return;
  run(`UPDATE bookings SET status='booked', updated_at=datetime('now') WHERE id=?`, next.id);
  if (next.email) mailer.send({ to: next.email, fromName: gym.name, subject: `You're in: ${s.name}, ${prettyWhen(s.starts_at)}`,
    text: `Hi ${next.first_name},\n\nA spot opened up and you’ve moved off the waitlist. You’re booked into ${s.name} on ${prettyWhen(s.starts_at)}.\n\nCan’t make it now? Cancel in the app so someone else can have the spot.\n\n${gym.name}` });
}

function cancelSession(gym, sessionId, note) {
  const s = sessionRow(gym, sessionId);
  if (!s) return;
  run('UPDATE class_sessions SET canceled=1, note=? WHERE id=?', note || null, sessionId);
  const people = all(`SELECT m.first_name, m.email FROM bookings b JOIN members m ON m.id=b.member_id WHERE b.session_id=? AND b.status IN ('booked','waitlist')`, sessionId);
  run(`UPDATE bookings SET status='canceled', updated_at=datetime('now') WHERE session_id=? AND status IN ('booked','waitlist')`, sessionId);
  for (const p of people) if (p.email) mailer.send({ to: p.email, fromName: gym.name, subject: `Cancelled: ${s.name}, ${prettyWhen(s.starts_at)}`,
    text: `Hi ${p.first_name},\n\nSorry, ${s.name} on ${prettyWhen(s.starts_at)} has been cancelled.${note ? `\n\n${note}` : ''}\n\nIt won’t count against your classes. Book another in the app.\n\n${gym.name}` });
}

// Checking in marks today's booked classes that start within the next hour (or started in the last 30 minutes) as attended.
function markAttendanceOnCheckin(gym, memberId) {
  const now = nowLocal(gym.timezone);
  const rows = all(`SELECT b.id, t.name, s.starts_at FROM bookings b JOIN class_sessions s ON s.id=b.session_id JOIN class_types t ON t.id=s.class_type_id
    WHERE b.member_id=? AND b.status='booked' AND s.gym_id=? AND s.starts_at BETWEEN ? AND ?`, memberId, gym.id, addMinutes(now, -30), addMinutes(now, 60));
  for (const r of rows) run(`UPDATE bookings SET status='attended', updated_at=datetime('now') WHERE id=?`, r.id);
  return rows;
}

// After a class ends, anyone still "booked" is a no-show.
function markNoShows(gym) {
  const now = nowLocal(gym.timezone);
  run(`UPDATE bookings SET status='no_show', updated_at=datetime('now') WHERE status='booked' AND session_id IN
    (SELECT id FROM class_sessions WHERE gym_id=? AND canceled=0 AND datetime(starts_at, '+' || duration_min || ' minutes') < datetime(?))`, gym.id, now);
}

module.exports = { generate, resetFuture, sessionRow, sessionsBetween, waitlistPosition, book, cancelBooking, promote, cancelSession, markAttendanceOnCheckin, markNoShows, WEEKS_AHEAD };
