// Classes from the staff side: the week's timetable, each class's roster (attendance, waitlist, adding someone),
// and for admins the class types (Spin, HIIT…) and the weekly timetable they repeat on.
const express = require('express');
const { one, all, run } = require('../lib/db');
const G = require('../lib/gyms');
const C = require('../lib/classes');
const { render, esc, avatar, backWith, options, safeColor } = require('../lib/views');
const { today, nowLocal, addDays, prettyTime, prettyWhen, prettyDate, isYmd, isHm, isLocalStamp } = require('../lib/time');

const router = express.Router();
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const weekStart = (ymd) => { const dow = new Date(`${ymd}T12:00:00Z`).getUTCDay(); return addDays(ymd, -((dow + 6) % 7)); }; // Monday
const staffOf = (gym) => all(`SELECT id, name FROM users WHERE gym_id=? AND role IN ('admin','staff') AND active=1 ORDER BY name`, gym.id);

router.get('/', (req, res) => {
  const g = req.gym;
  C.generate(g);
  const start = weekStart(isYmd(req.query.week) ? req.query.week : today(g.timezone));
  const end = addDays(start, 7);
  const sessions = C.sessionsBetween(g, `${start}T00:00`, `${end}T00:00`);
  const days = [...Array(7)].map((_, i) => addDays(start, i));
  const d = today(g.timezone);
  render(req, res, 'Classes', `
  <div class="page-head"><h1>Classes</h1>
    <div class="row">${G.isAdmin(req) ? '<a class="btn ghost" href="/desk/classes/types">Class types</a><a class="btn ghost" href="/desk/classes/timetable">Weekly timetable</a>' : ''}<a class="btn" href="/desk/classes/new">+ One-off class</a></div></div>
  <div class="week-nav"><a class="btn ghost small" href="?week=${addDays(start, -7)}">‹ Previous</a><b>${esc(prettyDate(start, { month: 'short', day: 'numeric' }))} – ${esc(prettyDate(addDays(start, 6), { month: 'short', day: 'numeric', year: 'numeric' }))}</b><a class="btn ghost small" href="?week=${addDays(start, 7)}">Next ›</a></div>
  <div class="week-grid">${days.map(day => `<div class="wg-day ${day === d ? 'today' : ''}"><h3>${esc(prettyDate(day))}</h3>
    ${sessions.filter(s => s.starts_at.startsWith(day)).map(s => `<a class="wg-class ${s.canceled ? 'struck' : ''}" href="/desk/classes/session/${s.id}" style="--c:${esc(safeColor(s.color))}">
      <b>${esc(prettyTime(s.starts_at))}</b> ${esc(s.name)}<span class="small">${esc(s.instructor || '')}</span>
      <span class="small">${s.canceled ? 'Cancelled' : `${s.booked}/${s.capacity}${s.waiting ? ` · ${s.waiting} waiting` : ''}`}</span></a>`).join('') || '<p class="muted small">–</p>'}</div>`).join('')}</div>
  ${!sessions.length && G.isAdmin(req) ? '<p class="muted">No classes this week. Start with <a href="/desk/classes/types">class types</a>, then put them on the <a href="/desk/classes/timetable">weekly timetable</a>.</p>' : ''}`);
});

// ---------- one class ----------
router.get('/session/:id', (req, res) => {
  const g = req.gym;
  const s = C.sessionRow(g, Number(req.params.id));
  if (!s) return res.redirect('/desk/classes');
  const people = all(`SELECT b.*, m.first_name, m.last_name, m.photo_file, m.injuries, m.medical_conditions FROM bookings b JOIN members m ON m.id=b.member_id
    WHERE b.session_id=? AND b.status<>'canceled' ORDER BY CASE b.status WHEN 'waitlist' THEN 1 ELSE 0 END, b.id`, s.id);
  const cancels = all(`SELECT b.*, m.first_name, m.last_name FROM bookings b JOIN members m ON m.id=b.member_id WHERE b.session_id=? AND b.status='canceled' ORDER BY b.updated_at DESC`, s.id);
  const started = s.starts_at <= nowLocal(g.timezone);
  const row = (b) => `<li>
    ${avatar(g.id, b.photo_file, `${b.first_name} ${b.last_name}`, 'avatar sm')}
    <a class="grow" href="/desk/members/${b.member_id}">${esc(b.first_name)} ${esc(b.last_name)}${(b.injuries || b.medical_conditions) ? ' <span class="med" title="Has injuries or conditions: check before class">✚</span>' : ''}</a>
    ${b.status === 'waitlist' ? '<span class="tag warn">Waitlist</span>' : `<span class="seg small-seg">
      ${['booked', 'attended', 'no_show'].map(st => `<form method="post" action="/desk/classes/session/${s.id}/mark"><input type="hidden" name="member_id" value="${b.member_id}"><input type="hidden" name="status" value="${st}"><button class="${b.status === st ? 'on' : ''}">${{ booked: 'Booked', attended: 'Here', no_show: 'No-show' }[st]}</button></form>`).join('')}</span>`}
    <form method="post" action="/desk/classes/session/${s.id}/remove"><input type="hidden" name="member_id" value="${b.member_id}"><button class="btn tiny ghost" title="Remove from class">✕</button></form></li>`;
  render(req, res, s.name, `
  <p><a href="/desk/classes?week=${weekStart(s.starts_at.slice(0, 10))}">‹ Classes</a></p>
  <div class="page-head"><div><h1><span class="dot big" style="background:${esc(safeColor(s.color))}"></span>${esc(s.name)} ${s.canceled ? '<span class="tag warn">Cancelled</span>' : ''}</h1>
    <p class="muted">${esc(prettyWhen(s.starts_at))} · ${s.duration_min} min${s.instructor ? ` · ${esc(s.instructor)}` : ''}${s.room ? ` · ${esc(s.room)}` : ''}</p></div>
    <div class="cap-big"><b>${s.booked}</b>/${s.capacity}<span class="small">${s.waiting ? `${s.waiting} waiting` : 'booked'}</span></div></div>
  ${s.note ? `<p class="flash">${esc(s.note)}</p>` : ''}
  <div class="home-grid">
    <section class="card"><h2>Roster</h2>
      <ul class="list roster">${people.map(row).join('') || '<li class="muted">No one booked yet.</li>'}</ul>
      ${!s.canceled ? `<form class="quick" id="add-member" data-session="${s.id}" autocomplete="off"><input id="quick-q" placeholder="Add a member by name…"><ul id="quick-results" class="quick-results" hidden></ul></form>` : ''}
      ${cancels.length ? `<details><summary class="small">${cancels.length} cancelled</summary><ul class="list small">${cancels.map(b => `<li>${esc(b.first_name)} ${esc(b.last_name)}${b.late_cancel ? ' <span class="tag warn">Late cancel</span>' : ''}</li>`).join('')}</ul></details>` : ''}
    </section>
    <section class="card"><h2>This class</h2>
      <form method="post" action="/desk/classes/session/${s.id}/edit" class="stack">
        <label>Instructor <select name="instructor_id">${options(staffOf(g), s.instructor_id, 'No one yet')}</select></label>
        <div class="grid2"><label>Spots <input type="number" name="capacity" min="1" max="500" value="${s.capacity}"></label><label>Room <input name="room" value="${esc(s.room || '')}"></label></div>
        <label>Note for members <input name="note" value="${esc(s.note || '')}" placeholder="e.g. Bring a towel"></label>
        <button class="btn">Save</button>
      </form>
      ${!s.canceled && !started ? `<hr><form method="post" action="/desk/classes/session/${s.id}/cancel" class="stack" data-confirm="Cancel this class? Everyone booked gets an email.">
        <label>Reason (emailed to members) <input name="note" placeholder="e.g. Instructor is sick"></label><button class="btn ghost danger-text">Cancel this class</button></form>` : ''}
      ${s.canceled ? `<form method="post" action="/desk/classes/session/${s.id}/restore"><button class="btn ghost">Run it after all</button></form>` : ''}
    </section>
  </div>`, { scripts: ['desk.js'] });
});

const sessionOf = (req) => C.sessionRow(req.gym, Number(req.params.id));
const memberIn = (req, id) => one('SELECT * FROM members WHERE id=? AND gym_id=?', Number(id), req.gym.id);

router.post('/session/:id/add', (req, res) => {
  const s = sessionOf(req), m = memberIn(req, req.body.member_id);
  if (!s || !m) return res.status(404).json({ error: 'Not found' });
  try { const status = C.book(req.gym, m, s.id, { staff: true }); res.json({ ok: true, status }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

router.post('/session/:id/mark', (req, res) => {
  const s = sessionOf(req);
  if (s && ['booked', 'attended', 'no_show'].includes(req.body.status)) {
    run(`UPDATE bookings SET status=?, updated_at=datetime('now') WHERE session_id=? AND member_id=? AND status IN ('booked','attended','no_show')`, req.body.status, s.id, Number(req.body.member_id));
  }
  res.redirect(`/desk/classes/session/${req.params.id}`);
});

router.post('/session/:id/remove', (req, res) => {
  const s = sessionOf(req), m = memberIn(req, req.body.member_id);
  if (s && m) {
    const b = one('SELECT * FROM bookings WHERE session_id=? AND member_id=?', s.id, m.id);
    if (b && ['attended', 'no_show'].includes(b.status)) run(`UPDATE bookings SET status='booked' WHERE id=?`, b.id);
    C.cancelBooking(req.gym, m, s.id, { staff: true });
  }
  res.redirect(`/desk/classes/session/${req.params.id}`);
});

router.post('/session/:id/edit', (req, res) => {
  const s = sessionOf(req);
  if (!s) return res.redirect('/desk/classes');
  const cap = Math.max(1, Math.min(500, Number(req.body.capacity) || s.capacity));
  const instr = req.body.instructor_id && staffOf(req.gym).find(u => u.id === Number(req.body.instructor_id));
  run('UPDATE class_sessions SET capacity=?, room=?, note=?, instructor_id=? WHERE id=?', cap, String(req.body.room || '').trim() || null, String(req.body.note || '').trim() || null, instr ? instr.id : null, s.id);
  for (let i = s.booked; i < cap; i++) C.promote(req.gym, s.id); // more spots: move people up from the waitlist
  res.redirect(backWith(`/desk/classes/session/${s.id}`, 'ok', 'Saved.'));
});

router.post('/session/:id/cancel', (req, res) => {
  C.cancelSession(req.gym, Number(req.params.id), String(req.body.note || '').trim());
  res.redirect(backWith(`/desk/classes/session/${req.params.id}`, 'ok', 'Class cancelled and members emailed.'));
});
router.post('/session/:id/restore', (req, res) => {
  run('UPDATE class_sessions SET canceled=0 WHERE id=? AND gym_id=?', Number(req.params.id), req.gym.id);
  res.redirect(backWith(`/desk/classes/session/${req.params.id}`, 'ok', 'The class is back on. People who were booked need to book again.'));
});

// ---------- one-off class ----------
router.get('/new', (req, res) => {
  const types = all('SELECT * FROM class_types WHERE gym_id=? AND active=1 ORDER BY name', req.gym.id);
  if (!types.length) return res.redirect(backWith(G.isAdmin(req) ? '/desk/classes/types' : '/desk/classes', 'err', 'Add a class type first.'));
  render(req, res, 'One-off class', `<section class="card narrow"><h1>One-off class</h1>
    <form method="post" class="stack">
      <label>Class <select name="class_type_id">${options(types, '')}</select></label>
      <label>When <input type="datetime-local" name="starts_at" required></label>
      <label>Instructor <select name="instructor_id">${options(staffOf(req.gym), '', 'No one yet')}</select></label>
      <div class="grid2"><label>Spots (blank = usual) <input type="number" name="capacity" min="1"></label><label>Room <input name="room"></label></div>
      <button class="btn">Add class</button></form></section>`);
});

router.post('/new', (req, res) => {
  const t = one('SELECT * FROM class_types WHERE id=? AND gym_id=?', Number(req.body.class_type_id), req.gym.id);
  if (!t || !isLocalStamp(req.body.starts_at)) return res.redirect(backWith('/desk/classes/new', 'err', 'Choose a class and a time.'));
  const instr = staffOf(req.gym).find(u => u.id === Number(req.body.instructor_id));
  const r = run('INSERT INTO class_sessions (gym_id, class_type_id, starts_at, duration_min, instructor_id, room, capacity) VALUES (?,?,?,?,?,?,?)',
    req.gym.id, t.id, req.body.starts_at, t.duration_min, instr?.id, String(req.body.room || '').trim() || null, Number(req.body.capacity) || t.capacity);
  res.redirect(backWith(`/desk/classes/session/${r.lastInsertRowid}`, 'ok', 'Class added.'));
});

// ---------- admin: class types ----------
router.get('/types', G.requireAdmin, (req, res) => {
  const types = all('SELECT * FROM class_types WHERE gym_id=? ORDER BY active DESC, name', req.gym.id);
  const form = (t = {}) => `<form method="post" action="/desk/classes/types${t.id ? `/${t.id}` : ''}" class="type-form">
    <input name="name" value="${esc(t.name || '')}" placeholder="e.g. Spin" required aria-label="Name">
    <input type="color" name="color" value="${esc(safeColor(t.color))}" aria-label="Colour">
    <label class="inline-label">Minutes <input type="number" name="duration_min" min="5" max="300" value="${t.duration_min || 45}"></label>
    <label class="inline-label">Spots <input type="number" name="capacity" min="1" max="500" value="${t.capacity || 20}"></label>
    <input name="description" value="${esc(t.description || '')}" placeholder="Short description for members" aria-label="Description" class="wide">
    ${t.id ? `<label class="check"><input type="checkbox" name="active" value="1"${t.active ? ' checked' : ''}> Offered</label>` : ''}
    <button class="btn small">${t.id ? 'Save' : 'Add'}</button></form>`;
  render(req, res, 'Class types', `<p><a href="/desk/classes">‹ Classes</a></p><h1>Class types</h1>
    <section class="card"><h2>Add a class type</h2>${form()}</section>
    <section class="card">${types.map(t => `<div class="type-row" style="border-left:5px solid ${esc(safeColor(t.color))}">${form(t)}</div>`).join('') || '<p class="muted">None yet. Try Spin, HIIT, Yoga, Bootcamp.</p>'}</section>`);
});

function readType(b) {
  return [String(b.name || '').trim().slice(0, 60), safeColor(b.color), Math.max(5, Math.min(300, Number(b.duration_min) || 45)), Math.max(1, Math.min(500, Number(b.capacity) || 20)), String(b.description || '').trim().slice(0, 300) || null];
}
router.post('/types', G.requireAdmin, (req, res) => {
  const v = readType(req.body);
  if (v[0]) run('INSERT INTO class_types (gym_id, name, color, duration_min, capacity, description) VALUES (?,?,?,?,?,?)', req.gym.id, ...v);
  res.redirect('/desk/classes/types');
});
router.post('/types/:id', G.requireAdmin, (req, res) => {
  const v = readType(req.body);
  if (v[0]) run('UPDATE class_types SET name=?, color=?, duration_min=?, capacity=?, description=?, active=? WHERE id=? AND gym_id=?', ...v, req.body.active ? 1 : 0, Number(req.params.id), req.gym.id);
  res.redirect(backWith('/desk/classes/types', 'ok', 'Saved.'));
});

// ---------- admin: weekly timetable ----------
router.get('/timetable', G.requireAdmin, (req, res) => {
  const g = req.gym;
  const types = all('SELECT * FROM class_types WHERE gym_id=? AND active=1 ORDER BY name', g.id);
  if (!types.length) return res.redirect(backWith('/desk/classes/types', 'err', 'Add a class type first.'));
  const series = all(`SELECT s.*, t.name, t.color, u.name instructor FROM class_series s JOIN class_types t ON t.id=s.class_type_id LEFT JOIN users u ON u.id=s.instructor_id
    WHERE s.gym_id=? AND s.active=1 ORDER BY s.weekday=0, s.weekday, s.start_hm`, g.id);
  const staff = staffOf(g);
  render(req, res, 'Weekly timetable', `<p><a href="/desk/classes">‹ Classes</a></p><h1>Weekly timetable</h1>
    <p class="muted">Classes here repeat every week. Members can book ${g.booking_window_days} days ahead (change it in Settings).</p>
    <section class="card"><h2>Add to the timetable</h2>
      <form method="post" action="/desk/classes/timetable" class="type-form">
        <select name="class_type_id" aria-label="Class">${options(types, '')}</select>
        <select name="weekday" aria-label="Day">${[1, 2, 3, 4, 5, 6, 0].map(i => `<option value="${i}">${DAYS[i]}</option>`).join('')}</select>
        <input type="time" name="start_hm" value="06:00" required aria-label="Start time">
        <select name="instructor_id" aria-label="Instructor">${options(staff, '', 'Instructor (optional)')}</select>
        <input name="room" placeholder="Room (optional)" aria-label="Room">
        <label class="inline-label">From <input type="date" name="starts_on" value="${today(g.timezone)}"></label>
        <button class="btn small">Add</button></form></section>
    <section class="card">${[1, 2, 3, 4, 5, 6, 0].map(wd => {
      const rows = series.filter(s => s.weekday === wd);
      return rows.length ? `<h3>${DAYS[wd]}</h3><ul class="list">${rows.map(s => `<li><span class="dot" style="background:${esc(safeColor(s.color))}"></span><span class="grow"><b>${esc(s.start_hm)}</b> ${esc(s.name)} <span class="muted small">${esc(s.instructor || '')}${s.room ? ` · ${esc(s.room)}` : ''}</span></span>
        <form method="post" action="/desk/classes/timetable/${s.id}/instructor" class="row"><select name="instructor_id" aria-label="Instructor" onchange="this.form.submit()">${options(staff, s.instructor_id, 'No instructor')}</select></form>
        <form method="post" action="/desk/classes/timetable/${s.id}/delete" data-confirm="Take this off the timetable? Classes already booked stay on."><button class="btn tiny ghost">Remove</button></form></li>`).join('')}</ul>` : '';
    }).join('') || '<p class="muted">Nothing on the timetable yet.</p>'}</section>`);
});

router.post('/timetable', G.requireAdmin, (req, res) => {
  const g = req.gym;
  const t = one('SELECT * FROM class_types WHERE id=? AND gym_id=?', Number(req.body.class_type_id), g.id);
  const wd = Number(req.body.weekday);
  if (!t || !(wd >= 0 && wd <= 6) || !isHm(req.body.start_hm)) return res.redirect(backWith('/desk/classes/timetable', 'err', 'Choose a class, day and time.'));
  const instr = staffOf(g).find(u => u.id === Number(req.body.instructor_id));
  run('INSERT INTO class_series (gym_id, class_type_id, weekday, start_hm, instructor_id, room, starts_on) VALUES (?,?,?,?,?,?,?)',
    g.id, t.id, wd, req.body.start_hm, instr?.id, String(req.body.room || '').trim() || null, isYmd(req.body.starts_on) ? req.body.starts_on : today(g.timezone));
  C.generate(g);
  res.redirect(backWith('/desk/classes/timetable', 'ok', `${t.name} added every ${DAYS[wd]}.`));
});

router.post('/timetable/:id/instructor', G.requireAdmin, (req, res) => {
  const s = one('SELECT * FROM class_series WHERE id=? AND gym_id=?', Number(req.params.id), req.gym.id);
  if (s) {
    const instr = staffOf(req.gym).find(u => u.id === Number(req.body.instructor_id));
    run('UPDATE class_series SET instructor_id=? WHERE id=?', instr?.id, s.id);
    run('UPDATE class_sessions SET instructor_id=? WHERE series_id=? AND starts_at>=?', instr?.id, s.id, nowLocal(req.gym.timezone));
  }
  res.redirect('/desk/classes/timetable');
});

router.post('/timetable/:id/delete', G.requireAdmin, (req, res) => {
  const s = one('SELECT * FROM class_series WHERE id=? AND gym_id=?', Number(req.params.id), req.gym.id);
  if (s) { run('UPDATE class_series SET active=0, ends_on=? WHERE id=?', addDays(today(req.gym.timezone), -1), s.id); C.resetFuture(req.gym, s.id); }
  res.redirect(backWith('/desk/classes/timetable', 'ok', 'Removed from the timetable.'));
});

module.exports = router;
