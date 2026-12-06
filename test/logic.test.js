// Membership, class-booking and check-in rules against a throwaway database.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zeengym-test-'));
delete process.env.STRIPE_SECRET_KEY;
const { one, run } = require('../lib/db');
const G = require('../lib/gyms');
const C = require('../lib/classes');
const P = require('../lib/payments');
const { checkIn } = require('../lib/checkin');
const { today, addDays, nowLocal } = require('../lib/time');

const gymId = run(`INSERT INTO gyms (name, timezone) VALUES ('Test Gym', 'America/Vancouver')`).lastInsertRowid;
const gym = () => one('SELECT * FROM gyms WHERE id=?', gymId);
let n = 0;
const member = (first = 'Pat') => one('SELECT * FROM members WHERE id=?', run('INSERT INTO members (gym_id, first_name, code) VALUES (?,?,?)', gymId, first, `ZGT${++n}`).lastInsertRowid);
const plan = (extra = {}) => one('SELECT * FROM plans WHERE id=?', run('INSERT INTO plans (gym_id, name, price_cents, interval, classes_per_month, pass_days) VALUES (?,?,?,?,?,?)',
  gymId, extra.name || 'Monthly', extra.price ?? 5000, extra.interval || 'month', extra.cpm === undefined ? null : extra.cpm, extra.days || null).lastInsertRowid);
const fakeReq = { protocol: 'http', get: () => 'localhost' };

test('periods', () => {
  assert.equal(G.addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(G.periodEnd({ interval: 'month' }, '2026-03-15'), '2026-04-14');
  assert.equal(G.periodEnd({ interval: 'year' }, '2026-03-15'), '2027-03-14');
  assert.equal(G.periodEnd({ interval: 'once', pass_days: 1 }, '2026-03-15'), '2026-03-15');
});

test('no membership is turned away; a simulated card membership lets them in and greets them', async () => {
  const m = member('Sam');
  assert.equal(checkIn(gym(), m).level, 'deny');
  const { ms, url } = await P.startMembership({ req: fakeReq, gym: gym(), member: m, plan: plan(), method: 'card' });
  assert.equal(url, null);
  assert.equal(ms.method, 'sim');
  assert.equal(ms.status, 'active');
  const r = checkIn(gym(), m);
  assert.equal(r.level, 'ok');
  assert.equal(r.message, 'Hey Sam, have a great workout!');
  assert.ok(checkIn(gym(), m).repeat, 'second scan straight away is not a new visit');
  assert.equal(one('SELECT COUNT(*) n FROM payments WHERE member_id=?', m.id).n, 1);
});

test('freeze blocks entry, cancel keeps access to the end of the paid period, undo restores', async () => {
  const m = member();
  const { ms } = await P.startMembership({ req: fakeReq, gym: gym(), member: m, plan: plan(), method: 'cash' });
  await P.freeze(gym(), ms, addDays(today('America/Vancouver'), 7));
  assert.equal(G.access(gym(), m).level, 'deny');
  await P.unfreeze(gym(), ms);
  const end = await P.cancel(gym(), one('SELECT * FROM memberships WHERE id=?', ms.id), {});
  assert.equal(end, ms.paid_through);
  assert.equal(G.access(gym(), m).level, 'ok');
  await P.undoCancel(gym(), one('SELECT * FROM memberships WHERE id=?', ms.id));
  assert.equal(one('SELECT status FROM memberships WHERE id=?', ms.id).status, 'active');
});

test('notice period pushes the last day out', async () => {
  run('UPDATE gyms SET cancel_notice_days=60 WHERE id=?', gymId);
  const m = member();
  const { ms } = await P.startMembership({ req: fakeReq, gym: gym(), member: m, plan: plan(), method: 'cash' });
  assert.equal(await P.cancel(gym(), ms, {}), addDays(today('America/Vancouver'), 60));
  run('UPDATE gyms SET cancel_notice_days=0 WHERE id=?', gymId);
});

test('past-due members get in with a warning, or are turned away if the gym says so', () => {
  const m = member();
  run(`INSERT INTO memberships (gym_id, member_id, plan_id, status, method, price_cents, start_date) VALUES (?,?,?,?,?,?,?)`, gymId, m.id, plan().id, 'past_due', 'card', 5000, '2026-01-01');
  assert.equal(G.access(gym(), m).level, 'warn');
  run('UPDATE gyms SET past_due_entry=0 WHERE id=?', gymId);
  assert.equal(G.access(gym(), m).level, 'deny');
  run('UPDATE gyms SET past_due_entry=1 WHERE id=?', gymId);
});

test('simulated memberships renew on the due date', () => {
  const m = member();
  const p = plan();
  const old = addDays(today('America/Vancouver'), -40);
  const id = run(`INSERT INTO memberships (gym_id, member_id, plan_id, status, method, price_cents, start_date, paid_through) VALUES (?,?,?,?,?,?,?,?)`,
    gymId, m.id, p.id, 'active', 'sim', 5000, old, G.periodEnd(p, old)).lastInsertRowid;
  G.sweepGym(gym());
  assert.ok(one('SELECT paid_through FROM memberships WHERE id=?', id).paid_through >= today('America/Vancouver'));
  assert.equal(one('SELECT COUNT(*) n FROM payments WHERE membership_id=?', id).n, 1);
});

test('classes: capacity, waitlist, auto-promotion, class limits', async () => {
  const typeId = run(`INSERT INTO class_types (gym_id, name, capacity, duration_min) VALUES (?,?,?,?)`, gymId, 'Spin', 2, 45).lastInsertRowid;
  const when = `${addDays(today('America/Vancouver'), 2)}T18:00`;
  const sid = run('INSERT INTO class_sessions (gym_id, class_type_id, starts_at, duration_min, capacity) VALUES (?,?,?,?,?)', gymId, typeId, when, 45, 2).lastInsertRowid;
  const people = [];
  for (const name of ['A', 'B', 'C']) {
    const m = member(name);
    await P.startMembership({ req: fakeReq, gym: gym(), member: m, plan: plan(), method: 'comp' });
    people.push(m);
  }
  assert.equal(C.book(gym(), people[0], sid), 'booked');
  assert.equal(C.book(gym(), people[1], sid), 'booked');
  assert.equal(C.book(gym(), people[2], sid), 'waitlist');
  assert.equal(C.waitlistPosition(sid, people[2].id), 1);
  C.cancelBooking(gym(), people[0], sid);
  assert.equal(one('SELECT status FROM bookings WHERE session_id=? AND member_id=?', sid, people[2].id).status, 'booked');

  const floorOnly = member('Floor');
  await P.startMembership({ req: fakeReq, gym: gym(), member: floorOnly, plan: plan({ cpm: 0 }), method: 'comp' });
  assert.throws(() => C.book(gym(), floorOnly, sid), /doesn’t include classes/);

  const limited = member('Two');
  await P.startMembership({ req: fakeReq, gym: gym(), member: limited, plan: plan({ cpm: 1 }), method: 'comp' });
  const sid2 = run('INSERT INTO class_sessions (gym_id, class_type_id, starts_at, duration_min, capacity) VALUES (?,?,?,?,?)', gymId, typeId, when.replace('18:00', '19:00'), 45, 10).lastInsertRowid;
  const sid3 = run('INSERT INTO class_sessions (gym_id, class_type_id, starts_at, duration_min, capacity) VALUES (?,?,?,?,?)', gymId, typeId, when.replace('18:00', '20:00'), 45, 10).lastInsertRowid;
  C.book(gym(), limited, sid2);
  assert.throws(() => C.book(gym(), limited, sid3), /used all your classes/);
});

test('checking in marks a class starting soon as attended', async () => {
  const typeId = run(`INSERT INTO class_types (gym_id, name) VALUES (?,?)`, gymId, 'HIIT').lastInsertRowid;
  const now = nowLocal('America/Vancouver');
  const soon = now; // starts right now
  const sid = run('INSERT INTO class_sessions (gym_id, class_type_id, starts_at, duration_min, capacity) VALUES (?,?,?,?,?)', gymId, typeId, soon, 45, 10).lastInsertRowid;
  const m = member('Lee');
  await P.startMembership({ req: fakeReq, gym: gym(), member: m, plan: plan(), method: 'comp' });
  C.book(gym(), m, sid, { staff: true });
  const r = checkIn(gym(), m);
  assert.ok(r.extras.some(x => x.includes('HIIT')));
  assert.equal(one('SELECT status FROM bookings WHERE session_id=? AND member_id=?', sid, m.id).status, 'attended');
});
