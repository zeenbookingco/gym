// Court booking rules: tennis vs pickleball halves, naming every player, weekly limits and how far ahead.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zeengym-courts-'));
delete process.env.STRIPE_SECRET_KEY;
const { one, run } = require('../lib/db');
const K = require('../lib/courts');
const { today, addDays } = require('../lib/time');

const gymId = run(`INSERT INTO gyms (name, timezone, court_open, court_close) VALUES ('Court Club', 'America/Vancouver', '06:00', '22:00')`).lastInsertRowid;
const gym = () => one('SELECT * FROM gyms WHERE id=?', gymId);
const court = (name, kind) => run('INSERT INTO courts (gym_id, name, kind) VALUES (?,?,?)', gymId, name, kind).lastInsertRowid;
const split = court('Court 1', 'both');
const tennisOnly = court('Court 2', 'tennis');
const plan = (o) => run(`INSERT INTO plans (gym_id, name, price_cents, interval, access, court_sports, court_bookings_per_week, court_advance_days, court_max_minutes) VALUES (?,?,?,?,?,?,?,?,?)`,
  gymId, o.name, 5000, 'month', o.access || 'court', o.sports || 'both', o.perWeek === undefined ? 2 : o.perWeek, o.ahead ?? 3, o.max ?? 90).lastInsertRowid;
let n = 0;
const member = (first, planId) => {
  const id = run('INSERT INTO members (gym_id, first_name, last_name, code) VALUES (?,?,?,?)', gymId, first, 'Test', `ZGC${++n}`).lastInsertRowid;
  if (planId) run(`INSERT INTO memberships (gym_id, member_id, plan_id, status, method, price_cents, start_date, paid_through) VALUES (?,?,?,?,?,?,?,?)`,
    gymId, id, planId, 'active', 'sim', 5000, addDays(today('America/Vancouver'), -5), addDays(today('America/Vancouver'), 25));
  return id;
};
const basic = plan({ name: 'Court Basic', perWeek: 1, ahead: 2 });
const plus = plan({ name: 'Court Plus', perWeek: null, ahead: 7, max: 120 });
const pickleOnly = plan({ name: 'Pickle', sports: 'pickleball' });
const gymOnly = plan({ name: 'Gym', access: 'gym' });
const tomorrow = addDays(today('America/Vancouver'), 1);
const at = (hm, d = tomorrow) => `${d}T${hm}`;

const a = member('Ann', plus), b = member('Ben', plus), c = member('Cat', basic), d = member('Dan', plus), e = member('Eve', pickleOnly), f = member('Flo', gymOnly);
const doubles = (booker, ...rest) => [{ memberId: booker }, ...rest];

test('two pickleball games fit side by side on a split court; tennis then can’t', () => {
  K.book(gym(), { courtId: split, half: 1, sport: 'pickleball', start: at('10:00'), duration: 60, bookerId: a, players: doubles(a, { memberId: b }, { guest: 'Gus' }, { guest: 'Hal' }) });
  K.book(gym(), { courtId: split, half: 2, sport: 'pickleball', start: at('10:00'), duration: 60, bookerId: d, players: doubles(d, { guest: 'Ivy' }, { guest: 'Jo' }, { guest: 'Kim' }) });
  assert.throws(() => K.book(gym(), { courtId: split, half: 0, sport: 'tennis', start: at('10:30'), duration: 60, format: 'singles', bookerId: c, players: [{ memberId: c }, { guest: 'Lu' }] }), /taken/);
  assert.equal(K.openTimes(gym(), tomorrow, 'pickleball', 60).find(x => x.time === at('10:00')), undefined);
  assert.ok(K.openTimes(gym(), tomorrow, 'tennis', 60).find(x => x.time === at('10:00')).spots.some(s => s.court === tennisOnly));
});

test('every player must be named, the booker plays, nobody double-booked', () => {
  assert.throws(() => K.book(gym(), { courtId: tennisOnly, sport: 'tennis', start: at('12:00'), duration: 60, bookerId: a, players: doubles(a, { memberId: b }, { guest: '' }, { guest: 'X' }) }), /Name all 4/);
  assert.throws(() => K.book(gym(), { courtId: tennisOnly, sport: 'tennis', start: at('12:00'), duration: 60, format: 'singles', bookerId: a, players: [{ memberId: b }, { guest: 'Y' }] }), /has to be one of the players/);
  assert.throws(() => K.book(gym(), { courtId: tennisOnly, sport: 'tennis', start: at('10:30'), duration: 60, format: 'singles', bookerId: b, players: [{ memberId: b }, { guest: 'Z' }] }), /Ben is already playing/);
  assert.throws(() => K.book(gym(), { courtId: tennisOnly, sport: 'pickleball', start: at('12:00'), duration: 60, format: 'singles', bookerId: a, players: [{ memberId: a }, { guest: 'Z' }] }), /isn’t set up/);
});

test('tier limits: bookings a week, days ahead, sport, length, no court membership', () => {
  assert.throws(() => K.book(gym(), { courtId: tennisOnly, sport: 'tennis', start: at('08:00', addDays(tomorrow, 3)), duration: 60, format: 'singles', bookerId: c, players: [{ memberId: c }, { guest: 'Q' }] }), /2 days ahead/);
  assert.throws(() => K.book(gym(), { courtId: tennisOnly, sport: 'tennis', start: at('08:00'), duration: 120, format: 'singles', bookerId: c, players: [{ memberId: c }, { guest: 'Q' }] }), /up to 1.5 hours/);
  K.book(gym(), { courtId: tennisOnly, sport: 'tennis', start: at('08:00'), duration: 60, format: 'singles', bookerId: c, players: [{ memberId: c }, { guest: 'Q' }] });
  assert.throws(() => K.book(gym(), { courtId: tennisOnly, sport: 'tennis', start: at('15:00'), duration: 60, format: 'singles', bookerId: c, players: [{ memberId: c }, { guest: 'Q' }] }), /used all 1/);
  // Staff can override the limits.
  K.book(gym(), { courtId: tennisOnly, sport: 'tennis', start: at('15:00'), duration: 60, format: 'singles', bookerId: c, players: [{ memberId: c }, { guest: 'Q' }], staff: true, override: true });
  assert.throws(() => K.book(gym(), { courtId: tennisOnly, sport: 'tennis', start: at('17:00'), duration: 60, format: 'singles', bookerId: e, players: [{ memberId: e }, { guest: 'Q' }] }), /pickleball only/);
  assert.throws(() => K.book(gym(), { courtId: tennisOnly, sport: 'tennis', start: at('17:00'), duration: 60, format: 'singles', bookerId: f, players: [{ memberId: f }, { guest: 'Q' }] }), /doesn’t include courts/);
  assert.equal(K.allowance(gym(), one('SELECT * FROM members WHERE id=?', a)).left, null);
});

test('late cancel still counts; on-time cancel gives the booking back', () => {
  const g = gym();
  const x = member('Max', basic);
  const bk = K.book(g, { courtId: split, half: 1, sport: 'pickleball', start: at('20:00'), duration: 60, format: 'singles', bookerId: x, players: [{ memberId: x }, { guest: 'R' }] });
  assert.equal(K.cancel(g, bk.id).late, false);
  assert.equal(K.usedThisWeek(g, x, tomorrow), 0);
  run('UPDATE gyms SET court_cancel_hours=48 WHERE id=?', gymId);
  const bk2 = K.book(gym(), { courtId: split, half: 1, sport: 'pickleball', start: at('20:00'), duration: 60, format: 'singles', bookerId: x, players: [{ memberId: x }, { guest: 'R' }] });
  assert.equal(K.cancel(gym(), bk2.id).late, true);
  assert.equal(K.usedThisWeek(gym(), x, tomorrow), 1);
});

test('waitlist: a cancellation holds the court for the first person waiting, who confirms by naming players', () => {
  run('UPDATE gyms SET court_cancel_hours=0 WHERE id=?', gymId);
  const g = gym();
  const day = addDays(tomorrow, 1);
  // Fill every tennis spot at 11:00 (split court whole + tennis-only court).
  const p1 = member('Pia', plus), p2 = member('Quin', plus), w1 = member('Wes', plus), w2 = member('Xan', plus);
  const one1 = K.book(g, { courtId: split, half: 0, sport: 'tennis', start: at('11:00', day), duration: 60, format: 'singles', bookerId: p1, players: [{ memberId: p1 }, { guest: 'a' }] });
  K.book(g, { courtId: tennisOnly, sport: 'tennis', start: at('11:00', day), duration: 60, format: 'singles', bookerId: p2, players: [{ memberId: p2 }, { guest: 'b' }] });
  const mem = (id) => one('SELECT * FROM members WHERE id=?', id);
  const wa = K.joinWaitlist(g, mem(w1), { sport: 'tennis', start: at('11:00', day), duration: 60 });
  const wb = K.joinWaitlist(g, mem(w2), { sport: 'tennis', start: at('11:00', day), duration: 60 });
  assert.equal(K.waitPosition(wb), 2);
  assert.throws(() => K.joinWaitlist(g, mem(w1), { sport: 'tennis', start: at('11:00', day), duration: 60 }), /already on the waitlist/);
  K.cancel(g, one1.id);
  const offered = one('SELECT * FROM court_waitlist WHERE id=?', wa.id);
  assert.equal(offered.status, 'offered');
  assert.equal(one('SELECT status FROM court_waitlist WHERE id=?', wb.id).status, 'waiting');
  const hold = K.bookingRow(g, offered.booking_id);
  assert.equal(hold.status, 'held');
  // Nobody else can take the held court.
  assert.throws(() => K.book(g, { courtId: split, half: 0, sport: 'tennis', start: at('11:00', day), duration: 60, format: 'singles', bookerId: w2, players: [{ memberId: w2 }, { guest: 'c' }] }), /taken/);
  const bk = K.book(g, { courtId: split, half: 0, sport: 'tennis', start: at('11:00', day), duration: 60, format: 'singles', bookerId: w1, players: [{ memberId: w1 }, { guest: 'd' }], holdId: hold.id });
  assert.equal(bk.status, 'booked');
  assert.equal(one('SELECT status FROM court_waitlist WHERE id=?', wa.id).status, 'booked');
});

test('a hold nobody confirms lapses and passes to the next person', () => {
  const g = gym();
  const day = addDays(tomorrow, 1);
  const off = one(`SELECT * FROM court_waitlist WHERE status='waiting' ORDER BY id LIMIT 1`);
  const blocker = one(`SELECT id FROM court_bookings WHERE status='booked' AND court_id=? AND starts_at=?`, tennisOnly, at('11:00', day));
  K.cancel(g, blocker.id);
  const w = one('SELECT * FROM court_waitlist WHERE id=?', off.id);
  assert.equal(w.status, 'offered');
  run(`UPDATE court_bookings SET hold_expires='2000-01-01T00:00' WHERE id=?`, w.booking_id);
  K.sweep(g);
  assert.equal(one('SELECT status FROM court_waitlist WHERE id=?', w.id).status, 'expired');
  assert.equal(one('SELECT status FROM court_bookings WHERE id=?', w.booking_id).status, 'expired');
});

test('scanning in checks you in; nobody checking in releases the court and counts a strike; strikes pause booking', () => {
  const { nowLocal, addMinutes } = require('../lib/time');
  const { checkIn } = require('../lib/checkin');
  const g = gym();
  const now = nowLocal(g.timezone);
  const s1 = member('Sky', plus);
  const raw = (start, mid) => { const id = run(`INSERT INTO court_bookings (gym_id, court_id, sport, half, starts_at, ends_at, member_id) VALUES (?,?,?,?,?,?,?)`, gymId, tennisOnly, 'tennis', 0, start, addMinutes(start, 60), mid).lastInsertRowid; run('INSERT INTO court_players (booking_id, member_id) VALUES (?,?)', id, mid); return id; };
  const showed = raw(addMinutes(now, 10), s1);
  const r = checkIn(g, one('SELECT * FROM members WHERE id=?', s1));
  assert.ok(r.extras.some(x => /checked in: Court 2/.test(x)));
  assert.ok(one('SELECT checked_in_at FROM court_bookings WHERE id=?', showed).checked_in_at);

  const t1 = member('Tia', plus);
  const late = raw(addMinutes(now, -20), t1);
  K.sweep(gym());
  const lb = one('SELECT * FROM court_bookings WHERE id=?', late);
  assert.equal(lb.status, 'canceled'); assert.equal(lb.no_show, 1);
  // Two more no-shows → paused (gym default 3 in 30 days).
  run(`UPDATE court_bookings SET no_show=1 WHERE id IN (?, ?)`, raw(addMinutes(now, -2000), t1), raw(addMinutes(now, -3000), t1));
  const a = K.allowance(gym(), one('SELECT * FROM members WHERE id=?', t1));
  assert.equal(a.ok, false); assert.match(a.reason, /paused/);
  run('UPDATE members SET court_strikes_cleared_at=? WHERE id=?', now, t1);
  assert.equal(K.allowance(gym(), one('SELECT * FROM members WHERE id=?', t1)).ok, true);
});
