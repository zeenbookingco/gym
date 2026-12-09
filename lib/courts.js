// Court booking. A split court ("both") is one tennis court or two pickleball courts (halves 1 and 2): tennis takes
// the whole court, each pickleball game takes one half, so twice as many people can play. Everyone playing must be
// named. The booker's court tier decides how many bookings a week they get, how far ahead they can book, which
// sports and how long. Bookings come from the member app, the desk (in person) or staff taking a phone call.
const { one, all, run, tx } = require('./db');
const G = require('./gyms');
const mailer = require('./mailer');
const realtime = require('./realtime');
const { today, nowLocal, addDays, addMinutes, prettyWhen, prettyTime, prettyDate } = require('./time');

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
  return all(`SELECT * FROM court_bookings WHERE court_id=? AND status IN ('booked','held') AND id<>? AND starts_at < ? AND ends_at > ?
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
  const st = strikes(gym, member);
  if (st.suspendedUntil) return { ok: false, ms, strikes: st, reason: `Court booking is paused until ${prettyDate(st.suspendedUntil, { weekday: 'short', month: 'short', day: 'numeric' })} after ${st.count} no-shows. Talk to the front desk.` };
  const limit = ms.court_bookings_per_week;
  const used = usedThisWeek(gym, member.id, ymd);
  return {
    ok: true, ms, limit, used, left: limit === null ? null : Math.max(0, limit - used),
    lastDay: addDays(today(gym.timezone), ms.court_advance_days), maxMinutes: ms.court_max_minutes,
    sports: ms.court_sports === 'both' ? ['tennis', 'pickleball'] : [ms.court_sports], strikes: st,
  };
}

// No-shows (bookings they made that nobody checked in for) within the gym's window, since staff last cleared them.
function strikes(gym, member) {
  const t = today(gym.timezone);
  const since = [`${addDays(t, -(gym.court_strike_days || 30))}T00:00`, member.court_strikes_cleared_at || ''].sort().pop();
  const rows = all(`SELECT starts_at FROM court_bookings WHERE member_id=? AND no_show=1 AND starts_at>? ORDER BY starts_at DESC`, member.id, since);
  const out = { count: rows.length, limit: gym.court_strikes, suspendedUntil: null };
  if (gym.court_strikes && rows.length >= gym.court_strikes) {
    const until = addDays(rows[0].starts_at.slice(0, 10), gym.court_suspend_days || 7);
    if (until > t) out.suspendedUntil = until;
  }
  return out;
}

// Open start times for a day: [{ time, spots: [{ court, half, label }] }]
function openTimes(gym, day, sport, duration, includeFull = false) {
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
    if (spots.length || includeFull) out.push({ time: start, spots });
  }
  return out;
}

// One free spot for this sport and time, or null.
function freeSpot(gym, sport, start, duration) {
  const end = addMinutes(start, duration);
  for (const c of courtsOf(gym).filter(c => allowsSport(c, sport))) for (const h of spotsFor(c, sport)) if (!clashes(c.id, h, start, end).length) return { court: c, half: h };
  return null;
}

// players: [{ memberId } | { guest: 'Name' }] — the booker first. staff: true lets the desk book anyone in;
// override: true (staff only) also skips the tier limits (weekly count, days ahead, length).
function book(gym, { courtId, half = 0, sport, start, duration, format = 'doubles', bookerId, players, source = 'app', userId, note, staff = false, override = false, holdId = 0 }) {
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
    const hold = holdId ? one(`SELECT * FROM court_bookings WHERE id=? AND gym_id=? AND status='held' AND member_id=?`, Number(holdId), gym.id, booker.id) : null;
    if (holdId && !hold) throw new Error('That hold has run out. The court went to the next person waiting.');
    if (clashes(court.id, half, start, end, hold ? hold.id : 0).length) throw new Error(`${spotName(court, half)} was just taken at that time. Pick another.`);
    for (const m of members) {
      const busy = one(`SELECT b.*, c.name court FROM court_bookings b JOIN court_players p ON p.booking_id=b.id JOIN courts c ON c.id=b.court_id
        WHERE p.member_id=? AND b.status='booked' AND b.starts_at < ? AND b.ends_at > ?`, m.id, end, start);
      if (busy) throw new Error(`${m.first_name} is already playing on ${busy.court} at ${prettyTime(busy.starts_at)}`);
    }
    const id = run(`INSERT INTO court_bookings (gym_id, court_id, sport, half, starts_at, ends_at, member_id, booked_by, source, note) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      gym.id, court.id, sport, half, start, end, booker.id, userId || null, ['app', 'desk', 'phone'].includes(source) ? source : 'app', note ? String(note).slice(0, 200) : null).lastInsertRowid;
    list.forEach((p, i) => run('INSERT INTO court_players (booking_id, member_id, guest_name, sort) VALUES (?,?,?,?)', id, p.memberId || null, p.guest || null, i));
    if (hold) {
      run(`UPDATE court_bookings SET status='claimed' WHERE id=?`, hold.id);
      run(`UPDATE court_waitlist SET status='booked', booking_id=? WHERE booking_id=?`, id, hold.id);
    }
    // Anyone waiting for this exact time who now has a booking doesn't need to wait.
    run(`UPDATE court_waitlist SET status='booked', booking_id=? WHERE gym_id=? AND member_id=? AND status='waiting' AND sport=? AND starts_at=?`, id, gym.id, booker.id, sport, start);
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
  offerFreed(gym);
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

// ---------- waitlist ----------
const MAX_WAITING = 3;
function joinWaitlist(gym, member, { sport, start, duration }) {
  duration = Number(duration);
  if (!SPORTS[sport] || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(start)) || !DURATIONS.includes(duration)) throw new Error('Choose a time.');
  if (start <= nowLocal(gym.timezone)) throw new Error('That time has passed.');
  const a = allowance(gym, member, start.slice(0, 10));
  if (!a.ok) throw new Error(a.reason);
  if (!a.sports.includes(sport)) throw new Error(`Your membership is for ${SPORTS[a.sports[0]].toLowerCase()} only.`);
  if (start.slice(0, 10) > a.lastDay) throw new Error(`You can book up to ${a.ms.court_advance_days} days ahead.`);
  if (duration > a.maxMinutes) throw new Error(`Bookings on your membership can be up to ${a.maxMinutes / 60} hours.`);
  if (a.left === 0) throw new Error('You’ve used this week’s court bookings.');
  if (one(`SELECT 1 FROM court_waitlist WHERE member_id=? AND status IN ('waiting','offered') AND sport=? AND starts_at=?`, member.id, sport, start)) throw new Error('You’re already on the waitlist for that time.');
  if (one(`SELECT COUNT(*) n FROM court_waitlist WHERE member_id=? AND status='waiting' AND starts_at>?`, member.id, nowLocal(gym.timezone)).n >= MAX_WAITING) throw new Error(`You can be on ${MAX_WAITING} waitlists at a time.`);
  const id = run('INSERT INTO court_waitlist (gym_id, member_id, sport, starts_at, duration) VALUES (?,?,?,?,?)', gym.id, member.id, sport, start, duration).lastInsertRowid;
  offerFreed(gym);
  return one('SELECT * FROM court_waitlist WHERE id=?', id);
}
const waitPosition = (w) => one(`SELECT COUNT(*) n FROM court_waitlist WHERE gym_id=? AND status='waiting' AND sport=? AND starts_at=? AND id<=?`, w.gym_id, w.sport, w.starts_at, w.id).n;
const waitingFor = (gym, memberId) => all(`SELECT * FROM court_waitlist WHERE gym_id=? AND member_id=? AND status IN ('waiting','offered') AND starts_at>? ORDER BY starts_at`, gym.id, memberId, nowLocal(gym.timezone));
function leaveWaitlist(gym, id, memberId = null) {
  const w = one(`SELECT * FROM court_waitlist WHERE id=? AND gym_id=? ${memberId ? 'AND member_id=?' : ''}`, ...[id, gym.id, memberId].filter(x => x !== null));
  if (!w) return;
  if (w.status === 'offered' && w.booking_id) { run(`UPDATE court_bookings SET status='expired' WHERE id=? AND status='held'`, w.booking_id); }
  run(`UPDATE court_waitlist SET status='removed' WHERE id=?`, w.id);
  if (w.status === 'offered') offerFreed(gym);
}

// Gives freed courts to the people waiting, first come first served: each gets a held court to confirm in the app.
function offerFreed(gym) {
  const now = nowLocal(gym.timezone);
  const waiting = all(`SELECT * FROM court_waitlist WHERE gym_id=? AND status='waiting' AND starts_at>? ORDER BY created_at, id`, gym.id, now);
  for (const w of waiting) {
    const spot = freeSpot(gym, w.sport, w.starts_at, w.duration);
    if (!spot) continue;
    const m = one('SELECT * FROM members WHERE id=? AND active=1', w.member_id);
    const a = m && allowance(gym, m, w.starts_at.slice(0, 10));
    const busy = m && one(`SELECT 1 FROM court_bookings b JOIN court_players p ON p.booking_id=b.id WHERE p.member_id=? AND b.status='booked' AND b.starts_at < ? AND b.ends_at > ?`, m.id, addMinutes(w.starts_at, w.duration), w.starts_at);
    if (!a || !a.ok || a.left === 0 || busy) { run(`UPDATE court_waitlist SET status='expired' WHERE id=?`, w.id); continue; }
    const expires = [addMinutes(now, gym.court_hold_minutes || 30), w.starts_at].sort()[0];
    const bid = run(`INSERT INTO court_bookings (gym_id, court_id, sport, half, starts_at, ends_at, member_id, source, status, hold_expires) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      gym.id, spot.court.id, w.sport, spot.half, w.starts_at, addMinutes(w.starts_at, w.duration), m.id, 'app', 'held', expires).lastInsertRowid;
    run('INSERT INTO court_players (booking_id, member_id, sort) VALUES (?,?,0)', bid, m.id);
    run(`UPDATE court_waitlist SET status='offered', booking_id=? WHERE id=?`, bid, w.id);
    realtime.publish(gym.id, 'court', { id: bid });
    if (m.email) mailer.send({ to: m.email, fromName: gym.name, subject: `A court opened up: ${SPORTS[w.sport].toLowerCase()} ${prettyWhen(w.starts_at)}`,
      text: `Hi ${m.first_name},\n\n${spotName(spot.court, spot.half)} is free for ${SPORTS[w.sport].toLowerCase()} on ${prettyWhen(w.starts_at)}, and it’s being held for you until ${prettyTime(expires)}.\n\nOpen the app to name your players and confirm: Courts tab.\n\nIf you don’t confirm by then, it goes to the next person waiting.\n\n${gym.name}` });
  }
}

// ---------- check-in and no-shows ----------
// Scanning in marks any court they're playing on that starts within 30 minutes (or is under way).
function checkInCourts(gym, memberId, by = 'scan') {
  const now = nowLocal(gym.timezone);
  const rows = all(`SELECT DISTINCT b.id FROM court_bookings b JOIN court_players p ON p.booking_id=b.id WHERE p.member_id=? AND b.gym_id=? AND b.status='booked'
    AND b.starts_at <= ? AND b.ends_at > ?`, memberId, gym.id, addMinutes(now, 30), now).map(r => bookingRow(gym, r.id));
  for (const b of rows) if (!b.checked_in_at) { run('UPDATE court_bookings SET checked_in_at=? WHERE id=?', now, b.id); realtime.publish(gym.id, 'court', { id: b.id }); }
  void by;
  return rows;
}
function staffCheckIn(gym, bookingId) {
  run(`UPDATE court_bookings SET checked_in_at=COALESCE(checked_in_at, ?) WHERE id=? AND gym_id=? AND status='booked'`, nowLocal(gym.timezone), bookingId, gym.id);
  realtime.publish(gym.id, 'court', { id: bookingId });
}

// Every few minutes: lapse holds nobody confirmed, release courts nobody showed up for, then offer what's free.
function sweep(gym) {
  const now = nowLocal(gym.timezone);
  const lapsed = all(`SELECT id FROM court_bookings WHERE gym_id=? AND status='held' AND hold_expires<=?`, gym.id, now);
  for (const h of lapsed) {
    run(`UPDATE court_bookings SET status='expired' WHERE id=?`, h.id);
    run(`UPDATE court_waitlist SET status='expired' WHERE booking_id=? AND status='offered'`, h.id);
  }
  run(`UPDATE court_waitlist SET status='expired' WHERE gym_id=? AND status='waiting' AND starts_at<=?`, gym.id, now);
  if (gym.court_release_minutes) {
    // Only recent ones, so turning this on never punishes old bookings.
    const late = all(`SELECT id, member_id, starts_at FROM court_bookings WHERE gym_id=? AND status='booked' AND checked_in_at IS NULL AND starts_at<=? AND starts_at>=?`,
      gym.id, addMinutes(now, -gym.court_release_minutes), addMinutes(now, -gym.court_release_minutes - 180));
    for (const b of late) {
      run(`UPDATE court_bookings SET status='canceled', no_show=1, late_cancel=1, canceled_at=datetime('now'), note=COALESCE(note || ' · ', '') || 'Released: nobody checked in' WHERE id=?`, b.id);
      realtime.publish(gym.id, 'court', { id: b.id });
      const m = b.member_id && one('SELECT * FROM members WHERE id=?', b.member_id);
      if (m?.email) {
        const st = strikes(gym, m);
        mailer.send({ to: m.email, fromName: gym.name, subject: 'Your court was released',
          text: `Hi ${m.first_name},\n\nNobody checked in for your court at ${prettyTime(b.starts_at)}, so it was released ${gym.court_release_minutes} minutes after the start and counted as a no-show.${gym.court_strikes ? `\n\nThat’s ${st.count} of ${gym.court_strikes} no-shows in ${gym.court_strike_days} days.${st.suspendedUntil ? ` Court booking is paused until ${prettyDate(st.suspendedUntil)}.` : ` At ${gym.court_strikes}, court booking is paused for ${gym.court_suspend_days} days.`}` : ''}\n\nRemember to scan in at the front when you arrive.\n\n${gym.name}` });
      }
    }
  }
  offerFreed(gym);
}

const dayBookings = (gym, day) => all(`SELECT id FROM court_bookings WHERE gym_id=? AND status IN ('booked','held') AND starts_at>=? AND starts_at<? ORDER BY starts_at`,
  gym.id, `${day}T00:00`, `${addDays(day, 1)}T00:00`).map(r => bookingRow(gym, r.id));

module.exports = { strikes, freeSpot, joinWaitlist, leaveWaitlist, waitPosition, waitingFor, offerFreed, checkInCourts, staffCheckIn, sweep, SPORTS, KIND_LABEL, DURATIONS, courtsOf, hasCourts, allowsSport, spotsFor, spotName, playersFor, clashes, usedThisWeek, allowance, openTimes, book, bookingRow, cancel, upcomingFor, dayBookings, weekStart, mins };
