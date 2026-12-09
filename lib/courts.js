// Court booking. A split court ("both") is one tennis court or two pickleball courts (halves 1 and 2): tennis takes
// the whole court, each pickleball game takes one half, so twice as many people can play. Everyone playing must be
// named. The booker's court tier decides how many bookings a week they get, how far ahead they can book, which
// sports and how long. Bookings come from the member app, the desk (in person) or staff taking a phone call.
const { one, all, run, tx } = require('./db');
const G = require('./gyms');
const mailer = require('./mailer');
const realtime = require('./realtime');
const { today, nowLocal, addDays, addMinutes, prettyWhen, prettyTime } = require('./time');

const SPORTS = { tennis: 'Tennis', pickleball: 'Pickleball' };
const KIND_LABEL = { both: 'Tennis or 2 pickleball', tennis: 'Tennis only', pickleball: 'Pickleball only' };
const DURATIONS = [60, 90, 120, 180];

const courtsOf = (gym, includeInactive = false) => all(`SELECT * FROM courts WHERE gym_id=? ${includeInactive ? '' : 'AND active=1'} ORDER BY sort, name`, gym.id);
const hasCourts = (gym) => Boolean(one('SELECT 1 FROM courts WHERE gym_id=? AND active=1', gym.id));
const allowsSport = (court, sport) => court.kind === 'both' || court.kind === sport;
// Where on a court a game of this sport can go: [0] whole court, or [1, 2] the two pickleball halves.
const spotsFor = (court, sport) => (sport === 'pickleball' && court.kind === 'both' ? [1, 2] : [0]);
const spotName = (court, half) => (half ? `${court.name} ${half === 1 ? 'A' : 'B'}` : court.name);
const mins = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
const weekStart = (ymd) => addDays(ymd, -((new Date(`${ymd}T12:00:00Z`).getUTCDay() + 6) % 7));
const playersFor = (format) => (format === 'singles' ? 2 : 4);

// Bookings on a court that overlap a time. Half 0 clashes with everything on the court; a half clashes with 0 and itself.
function clashes(courtId, half, start, end, exceptId = 0) {
  return all(`SELECT * FROM court_bookings WHERE court_id=? AND status='booked' AND id<>? AND starts_at < ? AND ends_at > ?
    AND (? = 0 OR half = 0 OR half = ?)`, courtId, exceptId, end, start, half, half);
}

// Counts toward a member's week: bookings they made (or, if the gym counts every player, ones they're named on),
// including late cancels.
function usedThisWeek(gym, memberId, ymd) {
  const from = `${weekStart(ymd)}T00:00`, to = `${addDays(weekStart(ymd), 7)}T00:00`;
  const sql = gym.court_count_all
    ? `SELECT COUNT(DISTINCT b.id) n FROM court_bookings b JOIN court_players p ON p.booking_id=b.id WHERE p.member_id=? AND b.starts_at>=? AND b.starts_at<? AND (b.status='booked' OR b.late_cancel=1)`
    : `SELECT COUNT(*) n FROM court_bookings b WHERE b.member_id=? AND b.starts_at>=? AND b.starts_at<? AND (b.status='booked' OR b.late_cancel=1)`;
  return one(sql, memberId, from, to).n;
}

// What a member's tier lets them do, for showing in the app.
function allowance(gym, member, ymd = today(gym.timezone)) {
  const ms = G.currentMembership(member.id);
  if (!G.hasCourts(ms)) return { ok: false, ms, reason: 'Your membership doesn’t include courts.' };
  const a = G.access(gym, member, ms);
  if (a.level === 'deny') return { ok: false, ms, reason: `You can’t book right now: ${a.reason.toLowerCase()}.` };
  const limit = ms.court_bookings_per_week;
  const used = usedThisWeek(gym, member.id, ymd);
  return {
    ok: true, ms, limit, used, left: limit === null ? null : Math.max(0, limit - used),
    lastDay: addDays(today(gym.timezone), ms.court_advance_days), maxMinutes: ms.court_max_minutes,
    sports: ms.court_sports === 'both' ? ['tennis', 'pickleball'] : [ms.court_sports],
  };
}

// Open start times for a day: [{ time, spots: [{ court, half, label }] }]
function openTimes(gym, day, sport, duration) {
  const courts = courtsOf(gym).filter(c => allowsSport(c, sport));
  const now = nowLocal(gym.timezone);
  const step = gym.court_slot_minutes || 30;
  const out = [];
  for (let m = mins(gym.court_open); m + duration <= mins(gym.court_close); m += step) {
    const start = `${day}T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    if (start <= now) continue;
    const end = addMinutes(start, duration);
    const spots = [];
    for (const c of courts) for (const h of spotsFor(c, sport)) if (!clashes(c.id, h, start, end).length) spots.push({ court: c.id, half: h, label: spotName(c, h) });
    if (spots.length) out.push({ time: start, spots });
  }
  return out;
}

// players: [{ memberId } | { guest: 'Name' }] — the booker first. staff: true lets the desk book anyone in;
// override: true (staff only) also skips the tier limits (weekly count, days ahead, length).
function book(gym, { courtId, half = 0, sport, start, duration, format = 'doubles', bookerId, players, source = 'app', userId, note, staff = false, override = false }) {
  const court = one('SELECT * FROM courts WHERE id=? AND gym_id=? AND active=1', Number(courtId), gym.id);
  if (!court) throw new Error('Choose a court.');
  if (!SPORTS[sport] || !allowsSport(court, sport)) throw new Error(`${court.name} isn’t set up for ${SPORTS[sport] || 'that'}.`);
  half = Number(half) || 0;
  if (!spotsFor(court, sport).includes(half)) throw new Error('Choose which half of the court.');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(start))) throw new Error('Choose a time.');
  duration = Number(duration);
  if (!DURATIONS.includes(duration)) throw new Error('Choose how long.');
  const end = addMinutes(start, duration);
  if (start <= nowLocal(gym.timezone)) throw new Error('That time has passed.');
  const startM = mins(start.slice(11)), endM = startM + duration;
  if (!override && (startM < mins(gym.court_open) || endM > mins(gym.court_close) || end.slice(0, 10) !== start.slice(0, 10))) throw new Error(`Courts are open ${gym.court_open} to ${gym.court_close}.`);

  // Everyone playing, named.
  const need = playersFor(format);
  const list = (players || []).slice(0, need).map(p => (p.memberId ? { memberId: Number(p.memberId) } : { guest: String(p.guest || '').trim().slice(0, 80) }));
  if (list.length < need || list.some(p => !p.memberId && !p.guest)) throw new Error(`Name all ${need} players.`);
  const ids = list.filter(p => p.memberId).map(p => p.memberId);
  if (new Set(ids).size !== ids.length) throw new Error('The same person is named twice.');
  if (!staff && !gym.court_guests && list.some(p => p.guest)) throw new Error('Every player must be a member here.');
  const booker = one('SELECT * FROM members WHERE id=? AND gym_id=?', Number(bookerId), gym.id);
  if (!booker) throw new Error('Choose who is booking.');
  if (!ids.includes(booker.id)) throw new Error('The person booking has to be one of the players.');
  const members = ids.map(id => one('SELECT * FROM members WHERE id=? AND gym_id=? AND active=1', id, gym.id));
  if (members.some(m => !m)) throw new Error('One of the players isn’t a member here.');

  // Tier rules, checked against the booker (and every member named, if the gym counts everyone).
  if (!override) {
    for (const m of members) {
      const isBooker = m.id === booker.id;
      if (!isBooker && !gym.court_count_all) {
        const ms = G.currentMembership(m.id);
        if (!G.hasCourts(ms) || G.access(gym, m, ms).level === 'deny') {
          if (!gym.court_guests && !staff) throw new Error(`${m.first_name}’s membership doesn’t include courts.`);
        }
        continue;
      }
      const a = allowance(gym, m, start.slice(0, 10));
      const you = isBooker && !staff; // the member booking for themselves reads "you"; staff read the name
      const who = you ? 'You' : m.first_name, whose = you ? 'Your' : `${m.first_name}’s`;
      if (!a.ok) throw new Error(you ? a.reason : !G.hasCourts(a.ms) ? `${whose} membership doesn’t include courts.` : `${whose} membership doesn’t allow court bookings right now.`);
      if (!a.sports.includes(sport)) throw new Error(`${whose} membership is for ${SPORTS[a.sports[0]].toLowerCase()} only.`);
      if (start.slice(0, 10) > a.lastDay) throw new Error(`${who} can book up to ${a.ms.court_advance_days} day${a.ms.court_advance_days === 1 ? '' : 's'} ahead.`);
      if (duration > a.maxMinutes) throw new Error(`Bookings on ${whose.toLowerCase() === 'your' ? 'your' : whose} membership can be up to ${a.maxMinutes / 60} hour${a.maxMinutes === 60 ? '' : 's'}.`);
      if (a.left === 0) throw new Error(`${you ? 'You’ve' : `${who} has`} used all ${a.limit} court booking${a.limit === 1 ? '' : 's'} for that week.`);
    }
  }

  return tx(() => {
    if (clashes(court.id, half, start, end).length) throw new Error(`${spotName(court, half)} was just taken at that time. Pick another.`);
    for (const m of members) {
      const busy = one(`SELECT b.*, c.name court FROM court_bookings b JOIN court_players p ON p.booking_id=b.id JOIN courts c ON c.id=b.court_id
        WHERE p.member_id=? AND b.status='booked' AND b.starts_at < ? AND b.ends_at > ?`, m.id, end, start);
      if (busy) throw new Error(`${m.first_name} is already playing on ${busy.court} at ${prettyTime(busy.starts_at)}`);
    }
    const id = run(`INSERT INTO court_bookings (gym_id, court_id, sport, half, starts_at, ends_at, member_id, booked_by, source, note) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      gym.id, court.id, sport, half, start, end, booker.id, userId || null, ['app', 'desk', 'phone'].includes(source) ? source : 'app', note ? String(note).slice(0, 200) : null).lastInsertRowid;
    list.forEach((p, i) => run('INSERT INTO court_players (booking_id, member_id, guest_name, sort) VALUES (?,?,?,?)', id, p.memberId || null, p.guest || null, i));
    const b = bookingRow(gym, id);
    realtime.publish(gym.id, 'court', { id });
    // Let the other members named know they're playing.
    for (const m of members) if (m.id !== booker.id && m.email) mailer.send({ to: m.email, fromName: gym.name, subject: `You're playing ${SPORTS[sport].toLowerCase()}: ${prettyWhen(start)}`,
      text: `Hi ${m.first_name},\n\n${booker.first_name} ${booker.last_name} booked ${spotName(court, half)} for ${SPORTS[sport].toLowerCase()} on ${prettyWhen(start)} (${duration} minutes) and named you as a player.\n\nPlayers: ${b.players.map(p => p.name).join(', ')}\n\n${gym.name}` });
    return b;
  });
}

function bookingRow(gym, id) {
  const b = one(`SELECT b.*, c.name court_name, c.kind, m.first_name booker_first, m.last_name booker_last FROM court_bookings b JOIN courts c ON c.id=b.court_id
    LEFT JOIN members m ON m.id=b.member_id WHERE b.id=? AND b.gym_id=?`, id, gym.id);
  if (!b) return null;
  b.players = all(`SELECT p.*, m.first_name, m.last_name FROM court_players p LEFT JOIN members m ON m.id=p.member_id WHERE p.booking_id=? ORDER BY p.sort`, id)
    .map(p => ({ memberId: p.member_id, name: p.member_id ? `${p.first_name} ${p.last_name}`.trim() : p.guest_name, guest: !p.member_id }));
  b.spot = spotName({ name: b.court_name }, b.half);
  return b;
}

function cancel(gym, bookingId, { staff = false } = {}) {
  const b = bookingRow(gym, bookingId);
  if (!b || b.status !== 'booked') return { late: false };
  const late = !staff && addMinutes(b.starts_at, -60 * gym.court_cancel_hours) < nowLocal(gym.timezone);
  run(`UPDATE court_bookings SET status='canceled', late_cancel=?, canceled_at=datetime('now') WHERE id=?`, late ? 1 : 0, b.id);
  realtime.publish(gym.id, 'court', { id: b.id });
  for (const p of b.players) {
    if (!p.memberId || p.memberId === b.member_id) continue;
    const m = one('SELECT first_name, email FROM members WHERE id=?', p.memberId);
    if (m?.email) mailer.send({ to: m.email, fromName: gym.name, subject: `Cancelled: ${SPORTS[b.sport].toLowerCase()} ${prettyWhen(b.starts_at)}`,
      text: `Hi ${m.first_name},\n\nThe ${SPORTS[b.sport].toLowerCase()} booking on ${b.spot}, ${prettyWhen(b.starts_at)}, has been cancelled.\n\n${gym.name}` });
  }
  return { late };
}

// Bookings a member made or is playing in, from now on.
function upcomingFor(gym, memberId, limit = 10) {
  return all(`SELECT DISTINCT b.id FROM court_bookings b JOIN court_players p ON p.booking_id=b.id WHERE p.member_id=? AND b.gym_id=? AND b.status='booked' AND b.ends_at > ?
    ORDER BY b.starts_at LIMIT ?`, memberId, gym.id, nowLocal(gym.timezone), limit).map(r => bookingRow(gym, r.id));
}

const dayBookings = (gym, day) => all(`SELECT id FROM court_bookings WHERE gym_id=? AND status='booked' AND starts_at>=? AND starts_at<? ORDER BY starts_at`,
  gym.id, `${day}T00:00`, `${addDays(day, 1)}T00:00`).map(r => bookingRow(gym, r.id));

module.exports = { SPORTS, KIND_LABEL, DURATIONS, courtsOf, hasCourts, allowsSport, spotsFor, spotName, playersFor, clashes, usedThisWeek, allowance, openTimes, book, bookingRow, cancel, upcomingFor, dayBookings, weekStart, mins };
