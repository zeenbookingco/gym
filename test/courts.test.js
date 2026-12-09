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
