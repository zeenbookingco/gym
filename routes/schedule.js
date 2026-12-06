// Staff schedule: a week grid with every staff member down the side and the days across. Admins add, change,
// delete and copy shifts; everyone else sees the schedule with their own row highlighted. Classes someone teaches
// show in their row too, so a trainer's whole week is in one place.
const express = require('express');
const { one, all, run, tx } = require('../lib/db');
const G = require('../lib/gyms');
const { render, esc, backWith, safeColor, jsonForScript } = require('../lib/views');
const { today, addDays, prettyDate, prettyTime, isYmd, isHm } = require('../lib/time');

const router = express.Router();
const weekStart = (ymd) => { const dow = new Date(`${ymd}T12:00:00Z`).getUTCDay(); return addDays(ymd, -((dow + 6) % 7)); };
const mins = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
const shiftHours = (s) => { let m = mins(s.end_hm) - mins(s.start_hm); if (m <= 0) m += 1440; return m / 60; }; // overnight shifts wrap
const hrs = (h) => (Math.round(h * 4) / 4).toString().replace(/\.0+$/, '');
const LABELS = ['Front desk', 'Opening', 'Closing', 'Trainer', 'Personal training', 'Cleaning', 'Manager'];

router.get('/', (req, res) => {
  const g = req.gym, admin = G.isAdmin(req);
  const start = weekStart(isYmd(req.query.week) ? req.query.week : today(g.timezone));
  const end = addDays(start, 6);
  const days = [...Array(7)].map((_, i) => addDays(start, i));
  const staff = all(`SELECT id, name, title, color, role FROM users WHERE gym_id=? AND role IN ('admin','staff') AND active=1 ORDER BY name`, g.id);
  const shifts = all('SELECT * FROM shifts WHERE gym_id=? AND date BETWEEN ? AND ? ORDER BY start_hm', g.id, start, end);
  const classes = all(`SELECT s.starts_at, s.instructor_id, t.name FROM class_sessions s JOIN class_types t ON t.id=s.class_type_id
    WHERE s.gym_id=? AND s.canceled=0 AND s.instructor_id IS NOT NULL AND s.starts_at BETWEEN ? AND ?`, g.id, `${start}T00:00`, `${end}T23:59`);
  const d = today(g.timezone);
  const mine = all('SELECT * FROM shifts WHERE gym_id=? AND user_id=? AND date>=? ORDER BY date, start_hm LIMIT 10', g.id, req.user.id, d);

  const cell = (u, day) => {
    const list = shifts.filter(s => s.user_id === u.id && s.date === day);
    const cls = classes.filter(c => c.instructor_id === u.id && c.starts_at.startsWith(day));
    return `<td class="sg-cell${day === d ? ' today' : ''}"${admin ? ` data-add data-user="${u.id}" data-date="${day}"` : ''}>
      ${list.map(s => `<button type="button" class="shift" style="--c:${esc(safeColor(u.color, '#2563eb'))}"${admin ? ` data-shift='${esc(JSON.stringify({ id: s.id, user_id: s.user_id, date: s.date, start_hm: s.start_hm, end_hm: s.end_hm, label: s.label || '', note: s.note || '' }))}'` : ' disabled'}>
        <b>${esc(s.start_hm)}–${esc(s.end_hm)}</b>${s.label ? `<span>${esc(s.label)}</span>` : ''}${s.note ? `<span class="note">${esc(s.note)}</span>` : ''}</button>`).join('')}
      ${cls.map(c => `<span class="teach">${esc(prettyTime(c.starts_at))} ${esc(c.name)}</span>`).join('')}
      ${admin ? '<span class="add-hint" aria-hidden="true">+</span>' : ''}</td>`;
  };

  const userHours = (u) => shifts.filter(s => s.user_id === u.id).reduce((a, s) => a + shiftHours(s), 0);
  const dayHours = (day) => shifts.filter(s => s.date === day).reduce((a, s) => a + shiftHours(s), 0);
  const total = shifts.reduce((a, s) => a + shiftHours(s), 0);

  render(req, res, 'Staff schedule', `
  <div class="page-head"><h1>Staff schedule</h1>
    <div class="row">${admin ? `<form method="post" action="/desk/schedule/copy" data-confirm="Copy last week's shifts into this week? Shifts already here stay."><input type="hidden" name="week" value="${start}"><button class="btn ghost">Copy last week</button></form>
      <a class="btn ghost" href="/desk/settings/staff">Staff list</a>` : ''}
      <button class="btn ghost" onclick="print()">Print</button></div></div>
  <div class="week-nav"><a class="btn ghost small" href="?week=${addDays(start, -7)}">‹ Previous</a><b>${esc(prettyDate(start, { month: 'short', day: 'numeric' }))} – ${esc(prettyDate(end, { month: 'short', day: 'numeric', year: 'numeric' }))}</b><a class="btn ghost small" href="?week=${addDays(start, 7)}">Next ›</a>${start !== weekStart(d) ? `<a class="small" href="?">This week</a>` : ''}</div>
  ${staff.length ? `<div class="sg-wrap"><table class="sg${admin ? ' editable' : ''}">
    <thead><tr><th class="sg-name">Staff</th>${days.map(day => `<th class="${day === d ? 'today' : ''}">${esc(prettyDate(day, { weekday: 'short' }))}<span>${esc(prettyDate(day, { month: 'short', day: 'numeric' }))}</span></th>`).join('')}<th>Hours</th></tr></thead>
    <tbody>${staff.map(u => `<tr class="${u.id === req.user.id ? 'me' : ''}"><th class="sg-name"><span class="dot" style="background:${esc(safeColor(u.color, '#2563eb'))}"></span>${esc(u.name)}<span class="small muted">${esc(u.title || (u.role === 'admin' ? 'Admin' : 'Staff'))}</span></th>
      ${days.map(day => cell(u, day)).join('')}<td class="sg-hours">${hrs(userHours(u))}</td></tr>`).join('')}</tbody>
    <tfoot><tr><th class="sg-name">Hours</th>${days.map(day => `<td class="sg-hours">${hrs(dayHours(day))}</td>`).join('')}<td class="sg-hours"><b>${hrs(total)}</b></td></tr></tfoot>
  </table></div>` : `<p class="muted">No staff yet. ${admin ? '<a href="/desk/settings/staff">Add your staff</a>.' : ''}</p>`}
  ${admin ? '<p class="muted small no-print">Tap an empty spot to add a shift, or a shift to change it.</p>' : ''}
  <section class="card no-print"><h2>Your next shifts</h2>
    ${mine.length ? `<ul class="list">${mine.map(s => `<li><span class="grow"><b>${esc(prettyDate(s.date))}</b> ${esc(s.start_hm)}–${esc(s.end_hm)} ${esc(s.label || '')}</span>${s.note ? `<span class="muted small">${esc(s.note)}</span>` : ''}</li>`).join('')}</ul>` : '<p class="muted">Nothing scheduled.</p>'}
  </section>
  ${admin ? `<dialog id="shift-dialog" class="dialog"><form method="post" action="/desk/schedule/shift" class="stack">
    <h2 data-title>Add shift</h2>
    <input type="hidden" name="id"><input type="hidden" name="week" value="${start}">
    <label>Who <select name="user_id">${staff.map(u => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></label>
    <label>Day <input type="date" name="date" required></label>
    <div class="grid2"><label>Start <input type="time" name="start_hm" value="09:00" required></label><label>End <input type="time" name="end_hm" value="17:00" required></label></div>
    <label>Job <input name="label" list="shift-labels" placeholder="Front desk"></label>
    <datalist id="shift-labels">${LABELS.map(l => `<option value="${esc(l)}">`).join('')}</datalist>
    <label>Note <input name="note" placeholder="Optional"></label>
    <div class="row spread"><button class="btn">Save</button><button type="button" class="btn ghost" data-close>Close</button>
      <button type="submit" class="btn ghost danger-text" data-delete formaction="/desk/schedule/shift/delete" hidden>Delete</button></div>
  </form></dialog>
  <script>window.SCHEDULE=${jsonForScript({ week: start })}</script>` : ''}`, { scripts: admin ? ['schedule.js'] : [] });
});

function readShift(req) {
  const b = req.body;
  const u = one(`SELECT id FROM users WHERE id=? AND gym_id=? AND role IN ('admin','staff')`, Number(b.user_id), req.gym.id);
  if (!u || !isYmd(b.date) || !isHm(b.start_hm) || !isHm(b.end_hm) || b.start_hm === b.end_hm) throw new Error('Choose who, the day, and a start and end time.');
  return [u.id, b.date, b.start_hm, b.end_hm, String(b.label || '').trim().slice(0, 40) || null, String(b.note || '').trim().slice(0, 200) || null];
}

router.post('/shift', G.requireAdmin, (req, res) => {
  const back = `/desk/schedule?week=${isYmd(req.body.week) ? req.body.week : ''}`;
  try {
    const v = readShift(req);
    const id = Number(req.body.id);
    if (id) run('UPDATE shifts SET user_id=?, date=?, start_hm=?, end_hm=?, label=?, note=? WHERE id=? AND gym_id=?', ...v, id, req.gym.id);
    else run('INSERT INTO shifts (user_id, date, start_hm, end_hm, label, note, gym_id) VALUES (?,?,?,?,?,?,?)', ...v, req.gym.id);
    res.redirect(back);
  } catch (e) { res.redirect(backWith(back, 'err', e.message)); }
});

router.post('/shift/delete', G.requireAdmin, (req, res) => {
  run('DELETE FROM shifts WHERE id=? AND gym_id=?', Number(req.body.id), req.gym.id);
  res.redirect(`/desk/schedule?week=${isYmd(req.body.week) ? req.body.week : ''}`);
});

router.post('/copy', G.requireAdmin, (req, res) => {
  const start = weekStart(isYmd(req.body.week) ? req.body.week : today(req.gym.timezone));
  const prev = all('SELECT * FROM shifts WHERE gym_id=? AND date BETWEEN ? AND ?', req.gym.id, addDays(start, -7), addDays(start, -1));
  let n = 0;
  tx(() => {
    for (const s of prev) {
      const date = addDays(s.date, 7);
      if (one('SELECT 1 FROM shifts WHERE gym_id=? AND user_id=? AND date=? AND start_hm=?', req.gym.id, s.user_id, date, s.start_hm)) continue;
      run('INSERT INTO shifts (gym_id, user_id, date, start_hm, end_hm, label, note) VALUES (?,?,?,?,?,?,?)', req.gym.id, s.user_id, date, s.start_hm, s.end_hm, s.label, s.note);
      n++;
    }
  });
  res.redirect(backWith(`/desk/schedule?week=${start}`, 'ok', n ? `Copied ${n} shift${n === 1 ? '' : 's'} from last week.` : 'Nothing new to copy.'));
});

module.exports = router;
