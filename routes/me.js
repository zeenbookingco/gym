// The member app (installable on the phone's home screen): check-in code, class booking, membership and payments
// (upcoming charges, history, update card, cancel) and their profile.
const express = require('express');
const { one, all, run, tx } = require('../lib/db');
const G = require('../lib/gyms');
const C = require('../lib/classes');
const P = require('../lib/payments');
const { qrSvg, code128Svg } = require('../lib/codes');
const { render, esc, money, avatar, backWith, richText, icon, ICONS } = require('../lib/views');
const { today, nowLocal, addDays, addMinutes, prettyTime, prettyWhen, prettyDate, prettyStamp } = require('../lib/time');

const router = express.Router();

router.use((req, res, next) => {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  if (req.user.role !== 'member') return res.redirect(req.user.role === 'platform' ? '/platform' : '/desk');
  if (!req.member) return res.status(403).send('Your membership record couldn’t be found. Please talk to the front desk.');
  next();
});

const busyWord = (n, cap) => {
  if (!cap) return n <= 5 ? 'Quiet' : n <= 20 ? 'Steady' : 'Busy';
  const r = n / cap;
  return r < 0.3 ? 'Quiet' : r < 0.7 ? 'Steady' : 'Busy';
};

router.get('/', (req, res) => {
  const g = req.gym, m = req.member, d = today(g.timezone);
  const ms = G.currentMembership(m.id);
  const a = G.access(g, m, ms);
  const inNow = one(`SELECT COUNT(DISTINCT member_id) n FROM checkins WHERE gym_id=? AND allowed=1 AND at > datetime('now','-90 minutes')`, g.id).n;
  const monthVisits = one(`SELECT COUNT(DISTINCT substr(local_at,1,10)) n FROM checkins WHERE member_id=? AND allowed=1 AND substr(local_at,1,7)=?`, m.id, d.slice(0, 7)).n;
  const total = one('SELECT COUNT(*) n FROM checkins WHERE member_id=? AND allowed=1', m.id).n;
  // Streak: consecutive weeks (Mon–Sun) with at least one visit, counting this week if they've been.
  const weeks = new Set(all(`SELECT DISTINCT date(substr(local_at,1,10), 'weekday 0', '-6 days') wk FROM checkins WHERE member_id=? AND allowed=1`, m.id).map(r => r.wk));
  let streak = 0;
  const thisMon = addDays(d, -((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7));
  for (let wk = weeks.has(thisMon) ? thisMon : addDays(thisMon, -7); weeks.has(wk); wk = addDays(wk, -7)) streak++;
  const next = all(`SELECT b.status, s.id, s.starts_at, t.name, t.color FROM bookings b JOIN class_sessions s ON s.id=b.session_id JOIN class_types t ON t.id=s.class_type_id
    WHERE b.member_id=? AND b.status IN ('booked','waitlist') AND s.canceled=0 AND s.starts_at>=? ORDER BY s.starts_at LIMIT 3`, m.id, nowLocal(g.timezone));
  const anns = all('SELECT body FROM announcements WHERE gym_id=? AND (until IS NULL OR until>=?) ORDER BY id DESC LIMIT 3', g.id, d);

  render(req, res, 'Home', `
  ${req.query.welcome ? '<div class="flash ok">Welcome! You’re signed in.</div>' : ''}
  <h1 class="hey">Hey ${esc(m.first_name)}!</h1>
  ${anns.map(x => `<div class="ann">${richText(x.body)}</div>`).join('')}
  <section class="member-card" style="--accent:${esc(g.color)}">
    <div class="mc-top"><span>${esc(g.name)}</span>${ms ? `<span class="status s-${esc(ms.status)}">${esc(G.STATUS_LABEL[ms.status])}</span>` : ''}</div>
    <div class="mc-code" id="mc-code">${qrSvg(m.code, { px: 7, label: 'Your check-in code' })}</div>
    <div class="mc-bar">${code128Svg(m.code, { height: 46 })}</div>
    <div class="mc-foot"><b>${esc(m.first_name)} ${esc(m.last_name)}</b><span>${esc(m.code)}</span></div>
  </section>
  <p class="muted small center">Hold this up to the kiosk camera. Turn your screen brightness up if it doesn’t read.</p>
  ${a.level === 'deny' ? `<div class="flash err">You can’t check in right now: ${esc(a.reason)}. ${ms?.status === 'pending' && ms.checkout_url ? `<a href="${esc(ms.checkout_url)}">Set up payment</a>` : 'Please see the front desk.'}</div>` : ''}
  ${a.level === 'warn' && ms?.status === 'past_due' ? '<div class="flash err">Your last payment didn’t go through. <a href="/me/payments">Update your payment method</a>.</div>' : ''}
  <div class="stats three">
    <div class="card"><span class="muted small">In now</span><b>${inNow}</b><span class="small">${busyWord(inNow, g.capacity)}</span></div>
    <div class="card"><span class="muted small">This month</span><b>${monthVisits}</b><span class="small">${total} all time</span></div>
    <div class="card"><span class="muted small">Week streak</span><b>${streak}</b><span class="small">${streak ? '🔥 keep it going' : 'Come in this week!'}</span></div>
  </div>
  <section class="card"><div class="row spread"><h2>Your classes</h2><a href="/me/classes" class="small">Book a class ›</a></div>
    ${next.length ? `<ul class="list">${next.map(s => `<li><span class="dot" style="background:${esc(s.color)}"></span><span class="grow"><b>${esc(s.name)}</b><div class="small muted">${esc(prettyWhen(s.starts_at))}</div></span>${s.status === 'waitlist' ? `<span class="tag warn">Waitlist #${C.waitlistPosition(s.id, m.id)}</span>` : '<span class="tag ok">Booked</span>'}</li>`).join('')}</ul>` : '<p class="muted">Nothing booked. <a href="/me/classes">See what’s on</a>.</p>'}
  </section>`, { scripts: ['me.js'] });
});

// ---------- classes ----------
router.get('/classes', (req, res) => {
  const g = req.gym, m = req.member, d = today(g.timezone);
  C.generate(g);
  const days = [...Array(g.booking_window_days + 1)].map((_, i) => addDays(d, i));
  const day = days.includes(req.query.day) ? req.query.day : d;
  const now = nowLocal(g.timezone);
  const sessions = C.sessionsBetween(g, `${day}T00:00`, `${day}T23:59`).filter(s => addMinutes(s.starts_at, s.duration_min) > now);
  const mine = new Map(all(`SELECT b.session_id, b.status FROM bookings b JOIN class_sessions s ON s.id=b.session_id WHERE b.member_id=? AND s.starts_at BETWEEN ? AND ?`,
    m.id, `${day}T00:00`, `${day}T23:59`).map(b => [b.session_id, b.status]));
  const ms = G.currentMembership(m.id);
  const allow = G.classAllowance(m, ms, day);
  const counts = new Map(all(`SELECT substr(starts_at,1,10) d, COUNT(*) n FROM class_sessions WHERE gym_id=? AND canceled=0 AND starts_at BETWEEN ? AND ? GROUP BY d`, g.id, `${d}T00:00`, `${days.at(-1)}T23:59`).map(r => [r.d, r.n]));

  render(req, res, 'Classes', `<h1>Classes</h1>
  ${allow.limit !== null ? `<p class="muted">${allow.left} of ${allow.limit} classes left in ${esc(prettyDate(day, { month: 'long' }))}.</p>` : ''}
  ${ms?.classes_per_month === 0 ? '<div class="flash">Your membership is for the gym floor. Ask the front desk about adding classes.</div>' : ''}
  <nav class="day-strip">${days.map(x => `<a href="?day=${x}" class="${x === day ? 'on' : ''}"><span>${x === d ? 'Today' : esc(prettyDate(x, { weekday: 'short' }))}</span><b>${Number(x.slice(8))}</b>${counts.get(x) ? '<i></i>' : ''}</a>`).join('')}</nav>
  <ul class="class-list">${sessions.map(s => {
    const st = mine.get(s.id);
    const full = s.booked >= s.capacity;
    const left = s.capacity - s.booked;
    let btn;
    if (s.canceled) btn = '<span class="tag">Cancelled</span>';
    else if (st === 'booked' || st === 'attended') btn = `<form method="post" action="/me/classes/${s.id}/cancel" data-confirm="Cancel your spot in ${esc(s.name)}?${addMinutes(s.starts_at, -60 * g.cancel_cutoff_hours) < now ? ' It’s within ' + g.cancel_cutoff_hours + ' hours, so it counts as a late cancel.' : ''}"><button class="btn small ghost">Booked ✓ · Cancel</button></form>`;
    else if (st === 'waitlist') btn = `<form method="post" action="/me/classes/${s.id}/cancel"><button class="btn small ghost">Waitlist #${C.waitlistPosition(s.id, m.id)} · Leave</button></form>`;
    else btn = `<form method="post" action="/me/classes/${s.id}/book"><button class="btn small${full ? ' ghost' : ''}">${full ? 'Join waitlist' : 'Book'}</button></form>`;
    return `<li class="cl ${s.canceled ? 'struck' : ''}" style="--c:${esc(s.color)}">
      <div class="cl-time"><b>${esc(prettyTime(s.starts_at))}</b><span>${s.duration_min} min</span></div>
      <div class="grow"><b>${esc(s.name)}</b><div class="small muted">${esc(s.instructor || '')}${s.room ? ` · ${esc(s.room)}` : ''}</div>
        <div class="small ${full ? 'neg' : ''}">${s.canceled ? esc(s.note || '') : full ? `Full${s.waiting ? ` · ${s.waiting} waiting` : ''}` : `${left} spot${left === 1 ? '' : 's'} left`}</div>
        ${s.note && !s.canceled ? `<div class="small">${esc(s.note)}</div>` : ''}</div>
      ${btn}</li>`;
  }).join('') || '<li class="muted card">No classes this day.</li>'}</ul>`);
});

router.post('/classes/:id/book', (req, res) => {
  const back = (s) => `/me/classes?day=${s ? s.starts_at.slice(0, 10) : ''}`;
  const s = C.sessionRow(req.gym, Number(req.params.id));
  try {
    const st = C.book(req.gym, req.member, Number(req.params.id));
    res.redirect(backWith(back(s), 'ok', st === 'waitlist' ? 'You’re on the waitlist. We’ll email you if a spot opens.' : `Booked! See you at ${s.name}.`));
  } catch (e) { res.redirect(backWith(back(s), 'err', e.message)); }
});

router.post('/classes/:id/cancel', (req, res) => {
  const s = C.sessionRow(req.gym, Number(req.params.id));
  const r = C.cancelBooking(req.gym, req.member, Number(req.params.id));
  res.redirect(backWith(`/me/classes?day=${s ? s.starts_at.slice(0, 10) : ''}`, 'ok', r.late ? 'Cancelled (late cancel: it counts as one of your classes).' : 'Cancelled.'));
});

// ---------- payments ----------
router.get('/payments', (req, res) => {
  const g = req.gym, m = req.member;
  const ms = G.currentMembership(m.id);
  const nc = G.nextCharge(ms);
  const pays = all('SELECT * FROM payments WHERE member_id=? ORDER BY id DESC LIMIT 24', m.id);
  // The next few charges, so nobody is surprised.
  const upcoming = [];
  if (nc && !nc.manual) {
    let date = nc.date;
    for (let i = 0; i < (ms.interval === 'year' ? 1 : 3); i++) {
      if (ms.end_date && date > ms.end_date) break;
      upcoming.push(date);
      date = addDays(G.periodEnd(ms, date), 1);
    }
  }
  render(req, res, 'Payments', `<h1>Membership &amp; payments</h1>
  ${ms ? `<section class="card">
    <div class="row spread"><h2>${esc(ms.plan_name)}</h2><span class="status s-${esc(ms.status)}">${esc(G.STATUS_LABEL[ms.status])}</span></div>
    <dl class="dl">
      <dt>Price</dt><dd>${money(ms.price_cents, g.currency)}${ms.interval === 'month' ? ' a month' : ms.interval === 'year' ? ' a year' : ''}</dd>
      <dt>Pays by</dt><dd>${esc(G.METHOD_LABEL[ms.method])}</dd>
      <dt>Member since</dt><dd>${esc(prettyDate(ms.start_date, { month: 'long', day: 'numeric', year: 'numeric' }))}</dd>
      ${ms.paid_through ? `<dt>Paid through</dt><dd>${esc(prettyDate(ms.paid_through, { month: 'long', day: 'numeric', year: 'numeric' }))}</dd>` : ''}
      ${ms.classes_per_month !== null ? `<dt>Classes</dt><dd>${ms.classes_per_month === 0 ? 'Gym floor only' : `${ms.classes_per_month} a month`}</dd>` : '<dt>Classes</dt><dd>Unlimited</dd>'}
    </dl>
    ${ms.status === 'pending' && ms.checkout_url ? `<a class="btn big full" href="${esc(ms.checkout_url)}">Set up payment</a>` : ''}
    ${ms.status === 'past_due' ? '<div class="flash err">Your last payment didn’t go through. Update your payment method below and we’ll try again.</div>' : ''}
    ${ms.status === 'frozen' ? `<div class="flash">Your membership is frozen${ms.frozen_until ? ` until ${esc(prettyDate(ms.frozen_until, { month: 'long', day: 'numeric' }))}` : ''}. No payments are taken while it’s frozen.</div>` : ''}
    ${ms.status === 'canceled' ? `<div class="flash">Cancelled. You can come in until the end of <b>${esc(prettyDate(ms.end_date, { weekday: 'long', month: 'long', day: 'numeric' }))}</b>, and no more payments will be taken.</div>
      <form method="post" action="/me/payments/keep"><button class="btn full">Keep my membership</button></form>` : ''}
  </section>
  ${upcoming.length ? `<section class="card"><h2>Coming up</h2><ul class="list">${upcoming.map(dt => `<li><span class="grow">${esc(prettyDate(dt, { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' }))}</span><b>${money(ms.price_cents, g.currency)}</b></li>`).join('')}</ul>
    <p class="muted small">Taken automatically from your ${ms.method === 'bank' ? 'bank account' : 'card'}.</p></section>` : nc?.manual ? `<section class="card"><h2>Coming up</h2><p>${money(nc.cents, g.currency)} due ${esc(prettyDate(nc.date))}. Pay at the front desk.</p></section>` : ''}
  ${ms.stripe_subscription_id && ['active', 'past_due', 'canceled'].includes(ms.status) ? `<form method="post" action="/me/payments/method"><button class="btn ghost full">Update payment method</button></form>` : ''}
  ` : '<section class="card"><p>You don’t have a membership right now. Talk to the front desk to start one.</p></section>'}
  <section class="card"><h2>Payment history</h2>
    ${pays.length ? `<ul class="list">${pays.map(p => `<li><span class="grow">${esc(p.description || 'Payment')}<div class="small muted">${esc(prettyStamp(p.created_at, g.timezone))}</div></span><span class="${p.status === 'failed' ? 'neg' : ''}">${money(p.amount_cents, g.currency)}${p.status === 'failed' ? ' failed' : ''}</span></li>`).join('')}</ul>` : '<p class="muted">No payments yet.</p>'}
  </section>
  ${ms && ['active', 'past_due', 'frozen'].includes(ms.status) && ms.interval !== 'once' ? `<details class="card cancel-box"><summary>Cancel membership</summary>
    <p>We’re sorry to see you go. ${g.cancel_notice_days ? `We need ${g.cancel_notice_days} days’ notice; ` : ''}you can keep coming in until the end of what you’ve paid for${ms.paid_through ? ` (${esc(prettyDate(ms.paid_through, { month: 'long', day: 'numeric' }))}${g.cancel_notice_days ? ' or the end of the notice period, whichever is later' : ''})` : ''}.</p>
    <form method="post" action="/me/payments/cancel" class="stack" data-confirm="Cancel your membership?">
      <label>Mind telling us why? <select name="reason"><option value="">Rather not say</option><option>Moving away</option><option>Too expensive</option><option>Not using it enough</option><option>Injury or health</option><option>Switching gyms</option><option>Other</option></select></label>
      <button class="btn danger">Cancel my membership</button></form>
    <p class="muted small">Just need a break? Ask the front desk to freeze your membership instead.</p></details>` : ''}`);
});

router.post('/payments/cancel', async (req, res) => {
  const ms = G.currentMembership(req.member.id);
  if (!ms || !['active', 'past_due', 'frozen'].includes(ms.status)) return res.redirect('/me/payments');
  try { const end = await P.cancel(req.gym, ms, { reason: String(req.body.reason || '').slice(0, 60) || 'Cancelled in the app' }); res.redirect(backWith('/me/payments', 'ok', `Cancelled. You can come in until ${prettyDate(end, { month: 'long', day: 'numeric' })}.`)); }
  catch (e) { res.redirect(backWith('/me/payments', 'err', e.message)); }
});

router.post('/payments/keep', async (req, res) => {
  const ms = G.currentMembership(req.member.id);
  try { if (ms) await P.undoCancel(req.gym, ms); res.redirect(backWith('/me/payments', 'ok', 'Great, your membership carries on!')); }
  catch (e) { res.redirect(backWith('/me/payments', 'err', e.message)); }
});

router.post('/payments/method', async (req, res) => {
  const ms = G.currentMembership(req.member.id);
  try { res.redirect(303, await P.updateMethodUrl(req, req.gym, ms)); }
  catch (e) { res.redirect(backWith('/me/payments', 'err', e.message)); }
});

// ---------- profile ----------
router.get('/profile', (req, res) => {
  const g = req.gym, m = req.member;
  const contacts = all('SELECT * FROM emergency_contacts WHERE member_id=? ORDER BY sort', m.id);
  const c = [...contacts, {}, {}].slice(0, Math.max(2, contacts.length));
  const visits = all('SELECT local_at FROM checkins WHERE member_id=? AND allowed=1 ORDER BY id DESC LIMIT 10', m.id);
  render(req, res, 'Profile', `
  <div class="profile-mini">${avatar(g.id, m.photo_file, `${m.first_name} ${m.last_name}`, 'avatar xl')}<div><h1>${esc(m.first_name)} ${esc(m.last_name)}</h1><p class="muted small">${esc(m.email || '')}</p></div></div>
  <form method="post" class="stack">
    <section class="card"><h2>Contact</h2>
      <label>Phone <input type="tel" name="phone" value="${esc(m.phone || '')}"></label>
      <label>Address <input name="address" value="${esc(m.address || '')}"></label></section>
    <section class="card"><h2>Emergency contacts</h2>
      ${c.map((x, i) => `<div class="grid3"><label>Name <input name="ec_name_${i}" value="${esc(x.name || '')}"></label><label>Relationship <input name="ec_rel_${i}" value="${esc(x.relationship || '')}"></label><label>Phone <input type="tel" name="ec_phone_${i}" value="${esc(x.phone || '')}"></label></div>`).join('')}</section>
    <section class="card"><h2>${icon(ICONS.medical, 18)} Health</h2><p class="muted small">Only gym staff can see this. Keep it up to date so trainers can look after you.</p>
      <label>Injuries <textarea name="injuries" rows="2">${esc(m.injuries || '')}</textarea></label>
      <label>Medical conditions <textarea name="medical_conditions" rows="2">${esc(m.medical_conditions || '')}</textarea></label>
      <label>Medications <input name="medications" value="${esc(m.medications || '')}"></label>
      <label>Allergies <input name="allergies" value="${esc(m.allergies || '')}"></label></section>
    <button class="btn big">Save</button>
  </form>
  <section class="card"><h2>Recent visits</h2>${visits.length ? `<ul class="list">${visits.map(v => `<li>${esc(prettyWhen(v.local_at))}</li>`).join('')}</ul>` : '<p class="muted">No visits yet.</p>'}</section>
  <section class="card"><ul class="list">
    <li><a href="/me/install">Put the app on your home screen ›</a></li>
    <li><a href="/account">Change password ›</a></li>
    ${m.waiver_signed_at ? `<li><span class="muted">Waiver signed ${esc(prettyStamp(m.waiver_signed_at, g.timezone))}</span></li>` : ''}
    ${g.phone || g.email ? `<li><span class="grow">${esc(g.name)}</span>${g.phone ? `<a href="tel:${esc(g.phone)}">${esc(g.phone)}</a>` : `<a href="mailto:${esc(g.email)}">${esc(g.email)}</a>`}</li>` : ''}
  </ul><form method="post" action="/logout"><button class="btn ghost full">Sign out</button></form></section>`);
});

router.post('/profile', (req, res) => {
  const b = req.body, m = req.member;
  const s = (k, n = 500) => String(b[k] ?? '').trim().slice(0, n) || null;
  const contacts = [];
  for (let i = 0; i < 4; i++) { const name = s(`ec_name_${i}`, 120), phone = s(`ec_phone_${i}`, 40); if (name && phone) contacts.push({ name, phone, rel: s(`ec_rel_${i}`, 60) }); }
  if (!contacts.length) return res.redirect(backWith('/me/profile', 'err', 'Please keep at least one emergency contact with a phone number.'));
  tx(() => {
    run('UPDATE members SET phone=?, address=?, injuries=?, medical_conditions=?, medications=?, allergies=? WHERE id=?', s('phone', 40), s('address', 300), s('injuries', 2000), s('medical_conditions', 2000), s('medications'), s('allergies'), m.id);
    run('DELETE FROM emergency_contacts WHERE member_id=?', m.id);
    contacts.forEach((c, i) => run('INSERT INTO emergency_contacts (member_id, name, relationship, phone, sort) VALUES (?,?,?,?,?)', m.id, c.name, c.rel, c.phone, i));
    run('UPDATE users SET phone=? WHERE id=?', s('phone', 40), req.user.id);
  });
  res.redirect(backWith('/me/profile', 'ok', 'Saved.'));
});

router.get('/install', (req, res) => {
  render(req, res, 'Get the app', `<section class="card narrow center">
    ${req.query.welcome ? `<h1>Welcome to ${esc(req.gym.name)}!</h1>` : '<h1>Put the app on your phone</h1>'}
    <p>Add it to your home screen so it opens like any other app, with your check-in code one tap away.</p>
    <button class="btn big" id="install-btn" hidden>Install the app</button>
    <div class="install-steps">
      <div><h2>iPhone</h2><ol><li>Open this page in <b>Safari</b></li><li>Tap the <b>Share</b> button (square with an arrow)</li><li>Tap <b>Add to Home Screen</b>, then <b>Add</b></li></ol></div>
      <div><h2>Android</h2><ol><li>Open this page in <b>Chrome</b></li><li>Tap <b>⋮</b> (top right)</li><li>Tap <b>Install app</b> or <b>Add to Home screen</b></li></ol></div>
    </div>
    <p><a class="btn ghost" href="/me">Go to my card</a></p>
  </section>`, { scripts: ['me.js'] });
});

module.exports = router;
