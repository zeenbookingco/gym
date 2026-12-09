// Fills a "Demo Fitness" gym with plans, classes, staff, members, two months of check-ins and a staff schedule,
// so every page has something to show. Run: npm run demo   (refuses to run twice)
//
// Demo logins (password for all: demo1234)
//   admin   owner@demo.zeengym.test
//   staff   desk@demo.zeengym.test
//   member  sam@demo.zeengym.test
const { one, run, tx } = require('../lib/db');
const { hashPassword } = require('../lib/auth');
const { newCode } = require('../lib/codes');
const { today, addDays, nowLocal } = require('../lib/time');
const G = require('../lib/gyms');
const C = require('../lib/classes');

if (one(`SELECT 1 FROM gyms WHERE name='Demo Fitness'`)) { console.log('Demo Fitness already exists.'); process.exit(0); }
const TZ = 'America/Vancouver';
const pw = hashPassword('demo1234');
const d0 = today(TZ);
let seed = 7;
const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const pick = (a) => a[Math.floor(rand() * a.length)];
const later = []; // court bookings run their own transaction, so they go after the main one

tx(() => {
  const gymId = run(`INSERT INTO gyms (name, email, phone, address, timezone, color, capacity, waiver_text) VALUES (?,?,?,?,?,?,?,?)`,
    'Demo Fitness', 'hello@demo.zeengym.test', '250-555-0142', '1234 Water St, Kelowna BC', TZ, '#d9480f', 80,
    'I understand that exercise carries a risk of injury. I confirm I am in good health and will tell staff about any medical condition or injury. I agree to follow the gym rules and staff instructions, and I accept responsibility for my own safety while using the facility.\n\n(Sample wording only: have a lawyer write your real waiver.)').lastInsertRowid;
  const gym = one('SELECT * FROM gyms WHERE id=?', gymId);
  const user = (email, name, role, title, color) => run('INSERT INTO users (gym_id, email, name, password_hash, role, title, color) VALUES (?,?,?,?,?,?,?)', gymId, email, name, pw, role, title, color).lastInsertRowid;
  const owner = user('owner@demo.zeengym.test', 'Jordan Reyes', 'admin', 'Owner', '#2563eb');
  const desk = user('desk@demo.zeengym.test', 'Priya Shah', 'staff', 'Front desk', '#16a34a');
  const coachA = user('coach.mia@demo.zeengym.test', 'Mia Laurent', 'staff', 'Trainer', '#9333ea');
  const coachB = user('coach.dev@demo.zeengym.test', 'Dev Okafor', 'staff', 'Trainer', '#db2777');
  const staff = [owner, desk, coachA, coachB];

  const plan = (name, cents, interval, cpm, extra = {}) => run('INSERT INTO plans (gym_id, name, price_cents, interval, classes_per_month, pass_days, signup_fee_cents, description, sort) VALUES (?,?,?,?,?,?,?,?,?)',
    gymId, name, cents, interval, cpm, extra.days || null, extra.fee || 0, extra.desc || null, extra.sort || 0).lastInsertRowid;
  const unlimited = plan('Unlimited', 6999, 'month', null, { fee: 4900, desc: 'Gym floor and every class', sort: 1 });
  const floor = plan('Gym floor', 4499, 'month', 0, { desc: 'Weights and cardio, no classes', sort: 2 });
  const eight = plan('8 classes', 5499, 'month', 8, { desc: 'Gym floor + 8 classes a month', sort: 3 });
  const annual = plan('Annual unlimited', 69900, 'year', null, { desc: 'Two months free', sort: 4 });
  plan('Day pass', 1800, 'once', null, { days: 1, sort: 5 });
  // Court tiers
  const courtPlan = (name, cents, access, perWeek, ahead, max, sports, desc, sort) => {
    const id = plan(name, cents, 'month', access === 'court' ? 0 : null, { desc, sort });
    run('UPDATE plans SET access=?, court_bookings_per_week=?, court_advance_days=?, court_max_minutes=?, court_sports=? WHERE id=?', access, perWeek, ahead, max, sports, id);
    return id;
  };
  const pickle = courtPlan('Pickleball', 3999, 'court', 2, 3, 90, 'pickleball', '2 pickleball bookings a week, 3 days ahead', 6);
  const courtBasic = courtPlan('Court Basic', 4999, 'court', 2, 3, 90, 'both', 'Tennis or pickleball, 2 bookings a week', 7);
  const courtPlus = courtPlan('Court Plus', 7999, 'court', 5, 7, 120, 'both', '5 bookings a week, book a week ahead', 8);
  const allIn = courtPlan('Gym + courts', 9999, 'both', null, 7, 120, 'both', 'Everything: gym, classes and unlimited court bookings', 9);
  const plans = { [unlimited]: 6999, [floor]: 4499, [eight]: 5499, [annual]: 69900, [pickle]: 3999, [courtBasic]: 4999, [courtPlus]: 7999, [allIn]: 9999 };
  ['Court 1', 'Court 2'].forEach((n, i) => run('INSERT INTO courts (gym_id, name, kind, sort) VALUES (?,?,?,?)', gymId, n, 'both', i + 1));
  run('INSERT INTO courts (gym_id, name, kind, sort) VALUES (?,?,?,?)', gymId, 'Court 3', 'tennis', 3);
  run('INSERT INTO courts (gym_id, name, kind, sort) VALUES (?,?,?,?)', gymId, 'Pickle 4', 'pickleball', 4);

  const type = (name, color, min, cap, desc) => run('INSERT INTO class_types (gym_id, name, color, duration_min, capacity, description) VALUES (?,?,?,?,?,?)', gymId, name, color, min, cap, desc).lastInsertRowid;
  const spin = type('Spin', '#e11d48', 45, 16, 'Rhythm ride on the bikes. Bring water.');
  const hiit = type('HIIT', '#f59e0b', 40, 20, 'Intervals: work hard, rest, repeat.');
  const yoga = type('Yoga', '#10b981', 60, 18, 'Flow and stretch, all levels.');
  const boot = type('Bootcamp', '#6366f1', 50, 24, 'Outdoor-style circuit, indoors.');
  const start = addDays(d0, -63);
  const series = (t, wd, hm, coach) => run('INSERT INTO class_series (gym_id, class_type_id, weekday, start_hm, instructor_id, starts_on) VALUES (?,?,?,?,?,?)', gymId, t, wd, hm, coach, start);
  for (const wd of [1, 3, 5]) { series(spin, wd, '06:00', coachA); series(hiit, wd, '17:30', coachB); }
  for (const wd of [2, 4]) { series(boot, wd, '06:30', coachB); series(yoga, wd, '18:00', coachA); series(spin, wd, '12:00', coachA); }
  series(yoga, 6, '09:00', coachA); series(hiit, 6, '10:30', coachB); series(spin, 0, '09:30', coachA);

  // Past sessions too, so reports have history: generate() only looks ahead, so build the last 9 weeks here.
  for (let d = start; d < d0; d = addDays(d, 1)) {
    const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
    for (const s of require('../lib/db').all('SELECT s.*, t.duration_min, t.capacity FROM class_series s JOIN class_types t ON t.id=s.class_type_id WHERE s.gym_id=? AND s.weekday=?', gymId, wd)) {
      run('INSERT OR IGNORE INTO class_sessions (gym_id, class_type_id, series_id, starts_at, duration_min, instructor_id, capacity) VALUES (?,?,?,?,?,?,?)', gymId, s.class_type_id, s.id, `${d}T${s.start_hm}`, s.duration_min, s.instructor_id, s.capacity);
    }
  }
  C.generate(gym);

  const FIRST = ['Sam', 'Alex', 'Taylor', 'Morgan', 'Jamie', 'Riley', 'Casey', 'Avery', 'Quinn', 'Rowan', 'Harper', 'Emerson', 'Kai', 'Noor', 'Mateo', 'Leah', 'Owen', 'Zara', 'Eli', 'Maya', 'Liam', 'Aria', 'Noah', 'Chloe', 'Ben', 'Isla', 'Theo', 'Ruby'];
  const LAST = ['Chen', 'Patel', 'Nguyen', 'Martin', 'Roy', 'Wilson', 'Tremblay', 'Singh', 'Brown', 'Gagnon', 'Lee', 'Campbell', 'Kowalski', 'Haddad', 'Silva', 'Ito'];
  const INJ = [null, null, null, 'Left knee: ACL repair 2024, no deep squats', 'Lower back strain, avoid heavy deadlifts', 'Right shoulder impingement'];
  const MED = [null, null, null, null, 'Asthma: inhaler in locker', 'Type 1 diabetes: glucose tabs at desk'];
  const memberIds = [];
  FIRST.forEach((first, i) => {
    const last = LAST[i % LAST.length];
    const email = i === 0 ? 'sam@demo.zeengym.test' : `${first.toLowerCase()}.${last.toLowerCase()}@demo.zeengym.test`;
    const joined = addDays(d0, -Math.floor(rand() * 300) - 10);
    const bday = i === 1 ? `1990-${d0.slice(5)}` : `${1970 + Math.floor(rand() * 35)}-${String(1 + Math.floor(rand() * 12)).padStart(2, '0')}-${String(1 + Math.floor(rand() * 28)).padStart(2, '0')}`;
    const mid = run(`INSERT INTO members (gym_id, first_name, last_name, email, phone, birthdate, code, injuries, medical_conditions, allergies, waiver_signed_at, waiver_text, created_by, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,datetime('now','-30 days'),?,?,?)`, gymId, first, last, email, `250-555-${String(1000 + i * 37).slice(-4)}`, bday, i === 0 ? 'ZGSAMDEMO1' : newCode(),
    pick(INJ), pick(MED), i % 9 === 4 ? 'Peanuts' : null, gym.waiver_text, desk, `${joined} 12:00:00`).lastInsertRowid;
    run('INSERT INTO emergency_contacts (member_id, name, relationship, phone) VALUES (?,?,?,?)', mid, `${pick(FIRST)} ${last}`, pick(['Partner', 'Parent', 'Sibling', 'Friend']), '250-555-0199');
    memberIds.push(mid);
    if (i === 0) {
      const uid = run('INSERT INTO users (gym_id, email, name, password_hash, role) VALUES (?,?,?,?,?)', gymId, email, `${first} ${last}`, pw, 'member').lastInsertRowid;
      run('UPDATE members SET user_id=? WHERE id=?', uid, mid);
    }
    if (i === FIRST.length - 1) return; // one person with no membership yet
    const planId = i === 0 ? allIn : i % 5 === 1 ? pick([pickle, courtBasic, courtPlus, allIn]) : pick([unlimited, unlimited, floor, eight, eight, annual]);
    const p = one('SELECT * FROM plans WHERE id=?', planId);
    const status = i === 3 ? 'past_due' : i === 5 ? 'frozen' : i === 7 ? 'canceled' : 'active';
    const method = i % 6 === 2 ? 'cash' : 'sim';
    const paidThrough = G.periodEnd(p, addDays(d0, -Math.floor(rand() * 25)));
    const msId = run(`INSERT INTO memberships (gym_id, member_id, plan_id, status, method, price_cents, start_date, paid_through, end_date, frozen_until) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      gymId, mid, planId, status, method, plans[planId], joined, paidThrough, status === 'canceled' ? paidThrough : null, status === 'frozen' ? addDays(d0, 10) : null).lastInsertRowid;
    for (let k = 0; k < 3; k++) run('INSERT INTO payments (gym_id, member_id, membership_id, amount_cents, status, method, description, created_at) VALUES (?,?,?,?,?,?,?,?)',
      gymId, mid, msId, plans[planId], 'paid', method, p.name, `${addDays(d0, -k * 30 - 3)} 09:00:00`);
    if (status === 'past_due') run('INSERT INTO payments (gym_id, member_id, membership_id, amount_cents, status, method, description) VALUES (?,?,?,?,?,?,?)', gymId, mid, msId, plans[planId], 'failed', 'card', `${p.name}: payment failed`);
  });

  // Check-ins: regulars come 3–5 times a week, others less; two people stopped coming a few weeks ago.
  const peaks = ['06:', '07:', '12:', '17:', '18:', '19:'];
  memberIds.forEach((mid, i) => {
    const perWeek = i % 5 === 0 ? 1 : 2 + (i % 4);
    const stopAfter = i === 9 || i === 14 ? -20 : 1;
    for (let d = addDays(d0, -56); d <= addDays(d0, Math.min(0, stopAfter)); d = addDays(d, 1)) {
      if (rand() > perWeek / 7) continue;
      const hm = d === d0 ? null : `${pick(peaks)}${String(Math.floor(rand() * 60)).padStart(2, '0')}`;
      if (!hm) continue;
      run(`INSERT INTO checkins (gym_id, member_id, at, local_at, method) VALUES (?,?,?,?,?)`, gymId, mid, `${d} ${hm}:00`, `${d}T${hm}`, 'kiosk');
    }
  });
  // A few people in right now.
  const now = nowLocal(TZ);
  memberIds.slice(1, 7).forEach((mid, i) => run(`INSERT INTO checkins (gym_id, member_id, at, local_at, method) VALUES (?,?,datetime('now', ?),?,?)`, gymId, mid, `-${10 + i * 9} minutes`, now, 'kiosk'));

  // Bookings: past classes mostly attended, upcoming ones partly full.
  const sessions = require('../lib/db').all('SELECT * FROM class_sessions WHERE gym_id=? ORDER BY starts_at', gymId);
  for (const s of sessions) {
    const past = s.starts_at < now;
    const n = Math.floor(s.capacity * (0.35 + rand() * (past ? 0.6 : 0.7)));
    const people = [...memberIds].sort(() => rand() - 0.5).slice(0, n);
    for (const mid of people) run('INSERT OR IGNORE INTO bookings (session_id, member_id, status) VALUES (?,?,?)', s.id, mid, past ? (rand() < 0.9 ? 'attended' : 'no_show') : 'booked');
  }

  // This week's staff schedule.
  const mon = addDays(d0, -((new Date(`${d0}T12:00:00Z`).getUTCDay() + 6) % 7));
  for (let i = 0; i < 7; i++) {
    const day = addDays(mon, i);
    run('INSERT INTO shifts (gym_id, user_id, date, start_hm, end_hm, label) VALUES (?,?,?,?,?,?)', gymId, desk, day, i < 5 ? '05:30' : '07:00', i < 5 ? '13:30' : '15:00', i < 5 ? 'Opening' : 'Front desk');
    if (i < 5) run('INSERT INTO shifts (gym_id, user_id, date, start_hm, end_hm, label) VALUES (?,?,?,?,?,?)', gymId, owner, day, '13:00', '21:00', 'Closing');
    if (i % 2 === 0) run('INSERT INTO shifts (gym_id, user_id, date, start_hm, end_hm, label) VALUES (?,?,?,?,?,?)', gymId, coachA, day, '05:45', '12:45', 'Trainer');
    if (i % 2 === 1 || i === 5) run('INSERT INTO shifts (gym_id, user_id, date, start_hm, end_hm, label) VALUES (?,?,?,?,?,?)', gymId, coachB, day, '15:00', '20:00', 'Personal training');
  }
  run('INSERT INTO announcements (gym_id, body, created_by) VALUES (?,?,?)', gymId, 'New: Saturday 10:30 HIIT with Dev. Book in the app!', owner);
  // A few court bookings tomorrow.
  const K = require('../lib/courts');
  const g2 = one('SELECT * FROM gyms WHERE id=?', gymId);
  const cs = K.courtsOf(g2);
  const t1 = addDays(d0, 1);
  const tryBook = (o) => later.push(() => { try { K.book(g2, { staff: true, override: true, source: 'desk', ...o }); } catch (e) { console.log('demo booking skipped:', e.message); } });
  tryBook({ courtId: cs[0].id, half: 1, sport: 'pickleball', start: `${t1}T09:00`, duration: 90, bookerId: memberIds[0], players: [{ memberId: memberIds[0] }, { memberId: memberIds[1] }, { guest: 'Pat Guest' }, { memberId: memberIds[6] }] });
  tryBook({ courtId: cs[0].id, half: 2, sport: 'pickleball', start: `${t1}T09:00`, duration: 60, bookerId: memberIds[11], players: [{ memberId: memberIds[11] }, { memberId: memberIds[16] }, { guest: 'Lee Park' }, { guest: 'Jo Park' }], source: 'phone' });
  tryBook({ courtId: cs[1].id, half: 0, sport: 'tennis', start: `${t1}T18:00`, duration: 60, format: 'singles', bookerId: memberIds[21], players: [{ memberId: memberIds[21] }, { memberId: memberIds[26] }] });
  tryBook({ courtId: cs[2].id, half: 0, sport: 'tennis', start: `${t1}T07:00`, duration: 120, bookerId: memberIds[0], players: [{ memberId: memberIds[0] }, { guest: 'Chris Lee' }, { guest: 'Dana Fox' }, { guest: 'Robin Ash' }] });
  void staff;
});
later.forEach(f => f());
console.log('Demo Fitness is ready. Logins are at the top of scripts/demo-seed.js (password demo1234).');
