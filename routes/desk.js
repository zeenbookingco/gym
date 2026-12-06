// The staff desk's Today page: who's in, live check-ins with alerts, today's classes and shifts, quick check-in by
// name, and announcements (shown on the kiosk and in the member app).
const express = require('express');
const { one, all, run } = require('../lib/db');
const realtime = require('../lib/realtime');
const { checkIn, hasMedical } = require('../lib/checkin');
const C = require('../lib/classes');
const G = require('../lib/gyms');
const { render, esc, avatar, backWith, icon, ICONS } = require('../lib/views');
const { today, prettyTime } = require('../lib/time');

const router = express.Router();

router.get('/', (req, res) => {
  const g = req.gym, d = today(g.timezone);
  C.generate(g);
  const checkins = all(`SELECT c.*, m.first_name, m.last_name, m.photo_file, m.injuries, m.medical_conditions, m.allergies, m.medications
    FROM checkins c JOIN members m ON m.id=c.member_id WHERE c.gym_id=? AND substr(c.local_at,1,10)=? ORDER BY c.id DESC LIMIT 60`, g.id, d);
  const inNow = one(`SELECT COUNT(DISTINCT member_id) n FROM checkins WHERE gym_id=? AND allowed=1 AND at > datetime('now','-90 minutes')`, g.id).n;
  const classes = C.sessionsBetween(g, `${d}T00:00`, `${d}T23:59`);
  const shifts = all('SELECT s.*, u.name, u.color FROM shifts s JOIN users u ON u.id=s.user_id WHERE s.gym_id=? AND s.date=? ORDER BY s.start_hm', g.id, d);
  const anns = all('SELECT * FROM announcements WHERE gym_id=? AND (until IS NULL OR until>=?) ORDER BY id DESC', g.id, d);
  const pending = one(`SELECT COUNT(*) n FROM memberships WHERE gym_id=? AND status='pending'`, g.id).n;
  const pastDue = one(`SELECT COUNT(*) n FROM memberships WHERE gym_id=? AND status='past_due'`, g.id).n;

  const row = (c) => {
    const level = !c.allowed ? 'deny' : c.reason && !c.reason.startsWith('Cancelled') ? 'warn' : 'ok';
    return `<li class="ci ${level}">
      <a href="/desk/members/${c.member_id}">${avatar(g.id, c.photo_file, `${c.first_name} ${c.last_name}`, 'avatar')}</a>
      <div class="grow"><a href="/desk/members/${c.member_id}" class="ci-name">${esc(c.first_name)} ${esc(c.last_name)}</a>
        ${hasMedical(c) ? `<span class="med" title="Has medical notes">${icon(ICONS.medical, 14)}</span>` : ''}
        ${c.reason ? `<div class="ci-reason">${esc(c.reason)}</div>` : ''}</div>
      <span class="muted small">${esc(prettyTime(c.local_at))}</span></li>`;
  };

  render(req, res, 'Today', `
  <div class="page-head"><h1>Today</h1>
    <form class="quick" id="quick" autocomplete="off" role="search">
      <input id="quick-q" placeholder="Check someone in by name…" aria-label="Find a member">
      <ul id="quick-results" class="quick-results" hidden></ul>
    </form>
  </div>
  <div class="stats">
    <div class="card"><span class="muted small">In the gym now</span><b id="stat-in">${inNow}</b></div>
    <div class="card"><span class="muted small">Check-ins today</span><b id="stat-today">${checkins.filter(c => c.allowed).length}</b></div>
    <div class="card"><span class="muted small">Classes today</span><b>${classes.filter(c => !c.canceled).length}</b></div>
    ${pending || pastDue ? `<a class="card warn-card" href="/desk/members?filter=attention"><span class="small">Needs attention</span><b>${pending + pastDue}</b><span class="small">${pastDue} payment failed · ${pending} not paid yet</span></a>` : ''}
  </div>
  <div class="home-grid">
    <section class="card">
      <h2>Check-ins <span class="live-dot" title="Updates live"></span></h2>
      <ul class="list checkins" id="checkins">${checkins.map(row).join('') || '<li class="muted empty">No one yet today.</li>'}</ul>
    </section>
    <div>
      <section class="card">
        <h2>Classes today</h2>
        ${classes.length ? `<ul class="list">${classes.map(c => `<li class="${c.canceled ? 'struck' : ''}">
          <span class="dot" style="background:${esc(c.color)}"></span>
          <a href="/desk/classes/session/${c.id}"><b>${esc(prettyTime(c.starts_at))}</b> ${esc(c.name)} <span class="muted small">${esc(c.instructor || '')}</span></a>
          <span class="tag ${c.booked >= c.capacity ? 'warn' : ''}">${c.canceled ? 'Cancelled' : `${c.booked}/${c.capacity}${c.waiting ? ` +${c.waiting} waiting` : ''}`}</span></li>`).join('')}</ul>` : '<p class="muted">No classes today.</p>'}
      </section>
      <section class="card">
        <h2>On shift</h2>
        ${shifts.length ? `<ul class="list">${shifts.map(s => `<li><span class="dot" style="background:${esc(s.color || '#888')}"></span><span class="grow">${esc(s.name)}${s.label ? ` <span class="muted small">${esc(s.label)}</span>` : ''}</span><span class="small">${esc(s.start_hm)}–${esc(s.end_hm)}</span></li>`).join('')}</ul>` : '<p class="muted">No shifts scheduled today.</p>'}
      </section>
      <section class="card">
        <h2>Announcements</h2>
        <p class="muted small">Shown on the kiosk and in the member app.</p>
        <ul class="list">${anns.map(a => `<li><span class="grow">${esc(a.body)}${a.until ? ` <span class="muted small">until ${esc(a.until)}</span>` : ''}</span>
          <form method="post" action="/desk/announcements/${a.id}/delete"><button class="btn tiny ghost">Remove</button></form></li>`).join('')}</ul>
        <form method="post" action="/desk/announcements" class="stack">
          <textarea name="body" rows="2" maxlength="300" placeholder="e.g. Pool closed Saturday for maintenance" required></textarea>
          <div class="row"><label class="grow">Show until (optional) <input type="date" name="until"></label><button class="btn">Post</button></div>
        </form>
      </section>
    </div>
  </div>`, { scripts: ['desk.js'] });
});

router.get('/stream', (req, res) => realtime.subscribe(req, res, req.gym.id, req.user.id));

router.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json([]);
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const rows = all(`SELECT id, first_name, last_name, photo_file, phone, email, code FROM members WHERE gym_id=? AND active=1 AND
    (first_name || ' ' || last_name LIKE ? OR phone LIKE ? OR email LIKE ? OR code = ?) ORDER BY first_name, last_name LIMIT 8`, req.gym.id, like, like, like, q.toUpperCase());
  res.json(rows.map(m => {
    const ms = G.currentMembership(m.id);
    return { id: m.id, name: `${m.first_name} ${m.last_name}`.trim(), photo: m.photo_file ? `/uploads/${req.gym.id}/${m.photo_file}` : null, status: ms ? G.STATUS_LABEL[ms.status] : 'No membership', plan: ms?.plan_name || '' };
  }));
});

router.post('/checkin/:id', (req, res) => {
  const m = one('SELECT * FROM members WHERE id=? AND gym_id=?', Number(req.params.id), req.gym.id);
  if (!m) return res.status(404).json({ error: 'Member not found.' });
  const r = checkIn(req.gym, m, { method: 'desk', by: req.user.id });
  if (req.is('application/json')) return res.json(r);
  res.redirect(backWith(`/desk/members/${m.id}`, r.level === 'deny' ? 'err' : 'ok', r.level === 'deny' ? `Not checked in: ${G.access(req.gym, m).reason}` : `${m.first_name} is checked in.`));
});

router.post('/announcements', (req, res) => {
  const body = String(req.body.body || '').trim().slice(0, 300);
  if (body) run('INSERT INTO announcements (gym_id, body, until, created_by) VALUES (?,?,?,?)', req.gym.id, body, /^\d{4}-\d{2}-\d{2}$/.test(req.body.until) ? req.body.until : null, req.user.id);
  res.redirect('/desk');
});

router.post('/announcements/:id/delete', (req, res) => {
  run('DELETE FROM announcements WHERE id=? AND gym_id=?', Number(req.params.id), req.gym.id);
  res.redirect('/desk');
});

module.exports = router;
