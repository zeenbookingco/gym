// Courts from the desk: the day sheet (every court and pickleball half, tap a gap to book), booking for someone in
// person or on the phone, booking details and cancelling, and for admins the court setup and rules.
const express = require('express');
const { one, all, run } = require('../lib/db');
const G = require('../lib/gyms');
const K = require('../lib/courts');
const { render, esc, backWith, checked, jsonForScript } = require('../lib/views');
const { today, addDays, prettyDate, prettyTime, prettyWhen, isYmd, isHm, prettyStamp } = require('../lib/time');

const router = express.Router();
const PX = 1.4; // pixels per minute on the day sheet
const SOURCE = { app: 'Member app', desk: 'In person', phone: 'Phone call' };

router.get('/', (req, res) => {
  const g = req.gym;
  const courts = K.courtsOf(g);
  if (!courts.length) return res.redirect(G.isAdmin(req) ? backWith('/desk/courts/setup', 'ok', 'Add your courts to start taking bookings.') : '/desk');
  const day = isYmd(req.query.date) ? req.query.date : today(g.timezone);
  const open = K.mins(g.court_open), close = K.mins(g.court_close);
  const bookings = K.dayBookings(g, day);
  const hours = [];
  for (let m = Math.ceil(open / 60) * 60; m < close; m += 60) hours.push(m);
  const top = (stamp) => (K.mins(stamp.slice(11)) - open) * PX;

  const col = (c) => `<div class="cs-col${c.kind === 'both' ? ' split' : ''}" data-court="${c.id}" data-kind="${c.kind}" style="height:${(close - open) * PX}px">
    ${hours.map(m => `<div class="cs-line" style="top:${(m - open) * PX}px"></div>`).join('')}
    ${bookings.filter(b => b.court_id === c.id).map(b => `<a class="cs-b ${b.sport} h${b.half}" href="/desk/courts/b/${b.id}" style="top:${top(b.starts_at)}px;height:${(K.mins(b.ends_at.slice(11)) - K.mins(b.starts_at.slice(11))) * PX - 2}px">
      <b>${esc(prettyTime(b.starts_at))} ${b.half ? (b.half === 1 ? 'A' : 'B') : esc(K.SPORTS[b.sport])}</b>
      <span>${esc(b.players.map(p => p.name.split(' ')[0]).join(', '))}</span></a>`).join('')}
  </div>`;

  render(req, res, 'Courts', `
  <div class="page-head"><h1>Courts</h1>
    <div class="row"><a class="btn" href="/desk/courts/book?date=${day}">+ Book a court</a>${G.isAdmin(req) ? '<a class="btn ghost" href="/desk/courts/setup">Courts &amp; rules</a>' : ''}</div></div>
  <div class="week-nav"><a class="btn ghost small" href="?date=${addDays(day, -1)}">‹</a><b>${esc(prettyDate(day, { weekday: 'long', month: 'long', day: 'numeric' }))}</b><a class="btn ghost small" href="?date=${addDays(day, 1)}">›</a>
    ${day !== today(g.timezone) ? '<a class="small" href="?">Today</a>' : ''}<input type="date" value="${day}" onchange="location='?date='+this.value" aria-label="Go to date" class="date-jump">
    <span class="legend"><i class="tennis"></i>Tennis <i class="pickleball"></i>Pickleball</span></div>
  <div class="cs-wrap"><div class="court-sheet" style="--cols:${courts.length}" data-day="${day}" data-open="${open}" data-px="${PX}" data-step="${g.court_slot_minutes}">
    <div class="cs-head cs-times"></div>${courts.map(c => `<div class="cs-head"><b>${esc(c.name)}</b><span>${esc(K.KIND_LABEL[c.kind])}</span>${c.kind === 'both' ? '<span class="halves"><i>A</i><i>B</i></span>' : ''}</div>`).join('')}
    <div class="cs-times" style="height:${(close - open) * PX}px">${hours.map(m => `<span style="top:${(m - open) * PX}px">${esc(prettyTime(`2000-01-01T${String(m / 60).padStart(2, '0')}:00`))}</span>`).join('')}</div>
    ${courts.map(col).join('')}
  </div></div>
  <p class="muted small">Tap an empty spot to book it. On split courts the left half is pickleball court A and the right half is B; a tennis booking fills the whole court.</p>
  <section class="card"><h2>Bookings today (${bookings.length})</h2>
    ${bookings.length ? `<ul class="list">${bookings.map(b => `<li><a href="/desk/courts/b/${b.id}" class="grow"><b>${esc(prettyTime(b.starts_at))}–${esc(prettyTime(b.ends_at))}</b> ${esc(b.spot)} · ${esc(K.SPORTS[b.sport])}<div class="small muted">${esc(b.players.map(p => p.name + (p.guest ? ' (guest)' : '')).join(', '))}</div></a><span class="tag">${esc(SOURCE[b.source])}</span></li>`).join('')}</ul>` : '<p class="muted">No bookings.</p>'}
  </section>`, { scripts: ['courts.js'] });
});

// ---------- booking form (in person or phone) ----------
router.get('/book', (req, res) => {
  const g = req.gym;
  const courts = K.courtsOf(g);
  if (!courts.length) return res.redirect('/desk/courts');
  const q = req.query;
  const court = courts.find(c => c.id === Number(q.court)) || courts[0];
  const sport = K.SPORTS[q.sport] ? q.sport : Number(q.half) ? 'pickleball' : court.kind === 'pickleball' ? 'pickleball' : 'tennis';
  const day = isYmd(q.date) ? q.date : today(g.timezone);
  const time = isHm(q.time) ? q.time : '18:00';
  let prefill = [];
  if (q.member) { const m = one('SELECT id, first_name, last_name FROM members WHERE id=? AND gym_id=?', Number(q.member), g.id); if (m) prefill = [{ memberId: m.id, name: `${m.first_name} ${m.last_name}` }]; }
  render(req, res, 'Book a court', `<p><a href="/desk/courts?date=${day}">‹ Courts</a></p>
  <section class="card narrow-wide"><h1>Book a court</h1>
  <form method="post" action="/desk/courts/book" class="stack court-form" id="court-form">
    <div class="grid3">
      <label>Sport <select name="sport" data-sport>${Object.entries(K.SPORTS).map(([v, l]) => `<option value="${v}"${v === sport ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Court <select name="spot" data-spot>${courts.map(c => [0, 1, 2].filter(h => (h === 0 && c.kind !== 'both') || (h === 0 && c.kind === 'both') || (h && c.kind === 'both')).map(h =>
        `<option value="${c.id}:${h}" data-kind="${c.kind}" data-half="${h}"${c.id === court.id && h === (Number(q.half) || 0) ? ' selected' : ''}>${esc(K.spotName(c, h))}${h ? ' (pickleball half)' : ''}</option>`).join('')).join('')}</select></label>
      <label>How booked <select name="source"><option value="desk">In person</option><option value="phone"${q.source === 'phone' ? ' selected' : ''}>Phone call</option></select></label>
      <label>Date <input type="date" name="date" value="${day}" required></label>
      <label>Start <input type="time" name="time" value="${time}" step="${g.court_slot_minutes * 60}" required></label>
      <label>Length <select name="duration">${K.DURATIONS.map(d => `<option value="${d}"${d === 60 ? ' selected' : ''}>${d / 60} hour${d === 60 ? '' : 's'}</option>`).join('')}</select></label>
    </div>
    <fieldset class="mini"><legend>Players</legend>
      <div class="seg-radio"><label><input type="radio" name="format" value="singles"> Singles (2)</label><label><input type="radio" name="format" value="doubles" checked> Doubles (4)</label></div>
      <div class="players" data-players data-search="/desk/courts/people"></div>
      <p class="hint">Player 1 is the person booking: it counts against their membership. Start typing a member’s name; anyone not found is added as a guest.</p>
    </fieldset>
    <label>Note <input name="note" maxlength="200" placeholder="Optional, e.g. lesson, ball machine"></label>
    <label class="check"><input type="checkbox" name="override" value="1"> Skip the membership limits for this booking (weekly count, days ahead, length)</label>
    <button class="btn big">Book it</button>
  </form></section>
  <script>window.COURT_PREFILL=${jsonForScript(prefill)}</script>`, { scripts: ['courts.js'] });
});

function readPlayers(body, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const id = Number(body[`p${i}_id`]);
    const name = String(body[`p${i}_name`] || '').trim();
    out.push(id ? { memberId: id } : { guest: name });
  }
  return out;
}

router.post('/book', (req, res) => {
  const b = req.body;
  const [courtId, half] = String(b.spot || '').split(':').map(Number);
  const format = b.format === 'singles' ? 'singles' : 'doubles';
  const players = readPlayers(b, K.playersFor(format));
  const back = `/desk/courts/book?date=${encodeURIComponent(b.date || '')}&time=${encodeURIComponent(b.time || '')}&court=${courtId}&half=${half}&sport=${encodeURIComponent(b.sport || '')}`;
  try {
    const booking = K.book(req.gym, {
      courtId, half, sport: b.sport, start: `${b.date}T${b.time}`, duration: b.duration, format, bookerId: players[0]?.memberId, players,
      source: b.source === 'phone' ? 'phone' : 'desk', userId: req.user.id, note: b.note, staff: true, override: b.override === '1',
    });
    res.redirect(backWith(`/desk/courts?date=${b.date}`, 'ok', `Booked: ${booking.spot}, ${prettyWhen(booking.starts_at)}`));
  } catch (e) { res.redirect(backWith(back, 'err', e.message)); }
});

// Player name lookup for the booking form: members, and whether their membership includes courts.
router.get('/people', (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json([]);
  const like = `%${q.replace(/[%_]/g, '')}%`;
  res.json(all(`SELECT * FROM members WHERE gym_id=? AND active=1 AND (first_name || ' ' || last_name LIKE ? OR phone LIKE ? OR code=?)
    ORDER BY first_name LIMIT 8`, req.gym.id, like, like, q.toUpperCase()).map(m => {
    const ms = G.currentMembership(m.id);
    const a = K.allowance(req.gym, m);
    return { id: m.id, name: `${m.first_name} ${m.last_name}`.trim(), note: !G.hasCourts(ms) ? 'No court membership' : a.ok ? `${ms.plan_name}${a.limit !== null ? ` · ${a.left}/${a.limit} left this week` : ''}` : a.reason };
  }));
});

// ---------- one booking ----------
router.get('/b/:id', (req, res) => {
  const b = K.bookingRow(req.gym, Number(req.params.id));
  if (!b) return res.redirect('/desk/courts');
  const by = b.booked_by && one('SELECT name, role FROM users WHERE id=?', b.booked_by);
  render(req, res, 'Court booking', `<p><a href="/desk/courts?date=${b.starts_at.slice(0, 10)}">‹ Courts</a></p>
  <section class="card narrow-wide">
    <h1>${esc(b.spot)} · ${esc(K.SPORTS[b.sport])} ${b.status === 'canceled' ? '<span class="tag warn">Cancelled</span>' : ''}</h1>
    <p class="when">${esc(prettyWhen(b.starts_at))} – ${esc(prettyTime(b.ends_at))}</p>
    <h2>Players</h2><ul class="list">${b.players.map((p, i) => `<li>${p.memberId ? `<a href="/desk/members/${p.memberId}" class="grow">${esc(p.name)}</a>` : `<span class="grow">${esc(p.name)}</span><span class="tag">Guest</span>`}${i === 0 ? '<span class="tag ok">Booked it</span>' : ''}</li>`).join('')}</ul>
    <dl class="dl"><dt>Booked</dt><dd>${esc(SOURCE[b.source])}${by ? ` by ${esc(by.name)}` : ''}, ${esc(prettyStamp(b.created_at, req.gym.timezone))}</dd>${b.note ? `<dt>Note</dt><dd>${esc(b.note)}</dd>` : ''}${b.late_cancel ? '<dt>Cancel</dt><dd>Late cancel (counts toward their week)</dd>' : ''}</dl>
    ${b.status === 'booked' ? `<form method="post" action="/desk/courts/b/${b.id}/cancel" data-confirm="Cancel this booking? The other members named get an email."><button class="btn ghost danger-text">Cancel booking</button></form>` : ''}
  </section>`);
});

router.post('/b/:id/cancel', (req, res) => {
  const b = K.bookingRow(req.gym, Number(req.params.id));
  if (b) K.cancel(req.gym, b.id, { staff: true });
  res.redirect(backWith(`/desk/courts?date=${b ? b.starts_at.slice(0, 10) : ''}`, 'ok', 'Booking cancelled.'));
});

// ---------- admin: courts and rules ----------
router.get('/setup', G.requireAdmin, (req, res) => {
  const g = req.gym;
  const courts = K.courtsOf(g, true);
  const kindSel = (v) => `<select name="kind" aria-label="Type">${Object.entries(K.KIND_LABEL).map(([k, l]) => `<option value="${k}"${k === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
  render(req, res, 'Courts', `<h1>Settings</h1>
  <nav class="subnav"><a href="/desk/settings">Gym</a><a href="/desk/settings/plans">Membership plans</a><a href="/desk/courts/setup" class="on">Courts</a><a href="/desk/settings/staff">Staff</a><a href="/desk/settings/payments">Payments</a><a href="/kiosk">Kiosks</a></nav>
  <section class="card"><h2>Your courts</h2>
    <p class="muted small">“Tennis or 2 pickleball” is a tennis court with pickleball lines: one tennis game, or two pickleball games side by side (A and B).</p>
    ${courts.map(c => `<form method="post" action="/desk/courts/setup/court/${c.id}" class="type-form type-row ${c.active ? '' : 'faded'}">
      <input name="name" value="${esc(c.name)}" required aria-label="Name">${kindSel(c.kind)}
      <label class="check"><input type="checkbox" name="indoor" value="1"${checked(c.indoor)}> Indoor</label>
      <label class="check"><input type="checkbox" name="active" value="1"${checked(c.active)}> Open for booking</label>
      <input type="number" name="sort" value="${c.sort}" aria-label="Order" class="narrow-num" title="Order">
      <button class="btn small">Save</button></form>`).join('')}
    <form method="post" action="/desk/courts/setup/court" class="type-form"><input name="name" placeholder="e.g. Court ${courts.length + 1}" required aria-label="New court name">${kindSel('both')}
      <label class="check"><input type="checkbox" name="indoor" value="1" checked> Indoor</label><button class="btn small">Add court</button></form>
  </section>
  <form method="post" action="/desk/courts/setup/rules" class="card stack"><h2>Booking rules</h2>
    <div class="grid3">
      <label>Courts open <input type="time" name="court_open" value="${esc(g.court_open)}"></label>
      <label>Courts close <input type="time" name="court_close" value="${esc(g.court_close)}"></label>
      <label>Bookings start every <select name="court_slot_minutes">${[15, 30, 60].map(m => `<option value="${m}"${g.court_slot_minutes === m ? ' selected' : ''}>${m} minutes</option>`).join('')}</select></label>
      <label>Late cancel within (hours) <input type="number" name="court_cancel_hours" min="0" max="72" value="${g.court_cancel_hours}"><span class="hint">A late cancel still counts toward their week</span></label>
    </div>
    <label class="check"><input type="checkbox" name="court_guests" value="1"${checked(g.court_guests)}> Members can name guests (non-members) as players</label>
    <label class="check"><input type="checkbox" name="court_count_all" value="1"${checked(g.court_count_all)}> A booking counts toward the week of every member named, not just the person who booked</label>
    <label class="check"><input type="checkbox" name="court_directory" value="1"${checked(g.court_directory)}> Members can find other court members by name in the app (first name and last initial only)</label>
    <p class="hint">How many bookings a week, how far ahead and which sports are set per membership plan (Membership plans › Court tier).</p>
    <button class="btn">Save rules</button>
  </form>`);
});

const readCourt = (b) => [String(b.name || '').trim().slice(0, 40), Object.keys(K.KIND_LABEL).includes(b.kind) ? b.kind : 'both', b.indoor ? 1 : 0];
router.post('/setup/court', G.requireAdmin, (req, res) => {
  const v = readCourt(req.body);
  if (v[0]) run('INSERT INTO courts (gym_id, name, kind, indoor, sort) VALUES (?,?,?,?,?)', req.gym.id, ...v, K.courtsOf(req.gym, true).length + 1);
  res.redirect(backWith('/desk/courts/setup', 'ok', 'Court added.'));
});
router.post('/setup/court/:id', G.requireAdmin, (req, res) => {
  const v = readCourt(req.body);
  if (v[0]) run('UPDATE courts SET name=?, kind=?, indoor=?, active=?, sort=? WHERE id=? AND gym_id=?', ...v, req.body.active ? 1 : 0, Number(req.body.sort) || 0, Number(req.params.id), req.gym.id);
  res.redirect(backWith('/desk/courts/setup', 'ok', 'Saved.'));
});
router.post('/setup/rules', G.requireAdmin, (req, res) => {
  const b = req.body;
  const open = isHm(b.court_open) ? b.court_open : req.gym.court_open, close = isHm(b.court_close) ? b.court_close : req.gym.court_close;
  if (open >= close) return res.redirect(backWith('/desk/courts/setup', 'err', 'Closing time must be after opening time.'));
  run('UPDATE gyms SET court_open=?, court_close=?, court_slot_minutes=?, court_cancel_hours=?, court_guests=?, court_count_all=?, court_directory=? WHERE id=?',
    open, close, [15, 30, 60].includes(Number(b.court_slot_minutes)) ? Number(b.court_slot_minutes) : 30, Math.max(0, Math.min(72, Number(b.court_cancel_hours) || 0)),
    b.court_guests ? 1 : 0, b.court_count_all ? 1 : 0, b.court_directory ? 1 : 0, req.gym.id);
  res.redirect(backWith('/desk/courts/setup', 'ok', 'Rules saved.'));
});

module.exports = router;
