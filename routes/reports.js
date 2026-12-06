// Admin reports: money, members, busy times, class fill and the members who've stopped coming (worth a call).
const express = require('express');
const { one, all } = require('../lib/db');
const G = require('../lib/gyms');
const { render, esc, money, avatar } = require('../lib/views');
const { today, addDays, prettyDate } = require('../lib/time');

const router = express.Router();

router.get('/', (req, res) => {
  const g = req.gym, d = today(g.timezone), month = d.slice(0, 7), from30 = addDays(d, -29);
  const live = all(`SELECT ms.*, p.interval, p.name plan_name FROM memberships ms JOIN plans p ON p.id=ms.plan_id WHERE ms.gym_id=? AND ms.status IN ('active','past_due','canceled','frozen')`, g.id);
  const mrr = live.filter(x => ['active', 'past_due'].includes(x.status) && x.method !== 'comp').reduce((a, x) => a + G.monthlyEquivalent(x.price_cents, x.interval), 0);
  const revenue30 = one(`SELECT COALESCE(SUM(amount_cents),0) n FROM payments WHERE gym_id=? AND status='paid' AND date(created_at) >= ?`, g.id, from30).n;
  const joined = one(`SELECT COUNT(*) n FROM members WHERE gym_id=? AND substr(created_at,1,7)=?`, g.id, month).n;
  const cancels = one(`SELECT COUNT(*) n FROM memberships WHERE gym_id=? AND substr(canceled_at,1,7)=?`, g.id, month).n;
  const visits30 = one(`SELECT COUNT(*) n FROM checkins WHERE gym_id=? AND allowed=1 AND substr(local_at,1,10) >= ?`, g.id, from30).n;
  const active = live.filter(x => x.status !== 'frozen').length;

  // Busy times: average check-ins per weekday and hour over the last 8 weeks.
  const heat = all(`SELECT CAST(strftime('%w', local_at) AS INTEGER) wd, CAST(substr(local_at,12,2) AS INTEGER) hr, COUNT(*) n FROM checkins
    WHERE gym_id=? AND allowed=1 AND substr(local_at,1,10) >= ? GROUP BY wd, hr`, g.id, addDays(d, -56));
  const max = Math.max(1, ...heat.map(h => h.n));
  const hours = [...Array(18)].map((_, i) => i + 5); // 5 am to 10 pm
  const cellN = (wd, hr) => heat.find(h => h.wd === wd && h.hr === hr)?.n || 0;

  const daily = all(`SELECT substr(local_at,1,10) day, COUNT(*) n FROM checkins WHERE gym_id=? AND allowed=1 AND substr(local_at,1,10) >= ? GROUP BY day`, g.id, from30);
  const dmax = Math.max(1, ...daily.map(x => x.n));
  const days = [...Array(30)].map((_, i) => addDays(from30, i));

  const fill = all(`SELECT t.name, t.color, COUNT(DISTINCT s.id) classes, SUM(s.capacity) cap,
      (SELECT COUNT(*) FROM bookings b JOIN class_sessions s2 ON s2.id=b.session_id WHERE s2.class_type_id=t.id AND s2.canceled=0 AND s2.starts_at BETWEEN ? AND ? AND b.status IN ('attended','booked','no_show')) booked,
      (SELECT COUNT(*) FROM bookings b JOIN class_sessions s2 ON s2.id=b.session_id WHERE s2.class_type_id=t.id AND s2.starts_at BETWEEN ? AND ? AND b.status='no_show') noshow
    FROM class_types t JOIN class_sessions s ON s.class_type_id=t.id AND s.canceled=0 AND s.starts_at BETWEEN ? AND ?
    WHERE t.gym_id=? GROUP BY t.id ORDER BY booked DESC`, `${from30}T00:00`, `${d}T23:59`, `${from30}T00:00`, `${d}T23:59`, `${from30}T00:00`, `${d}T23:59`, g.id);

  const atRisk = all(`SELECT m.id, m.first_name, m.last_name, m.photo_file, m.phone, (SELECT MAX(local_at) FROM checkins c WHERE c.member_id=m.id AND c.allowed=1) last_visit
    FROM members m JOIN memberships ms ON ms.member_id=m.id AND ms.status IN ('active','past_due') WHERE m.gym_id=? AND m.active=1
    GROUP BY m.id HAVING last_visit IS NULL OR substr(last_visit,1,10) < ? ORDER BY last_visit LIMIT 30`, g.id, addDays(d, -14));
  const failed = all(`SELECT m.id, m.first_name, m.last_name, ms.price_cents FROM memberships ms JOIN members m ON m.id=ms.member_id WHERE ms.gym_id=? AND ms.status='past_due'`, g.id);
  const bdays = all(`SELECT id, first_name, last_name, birthdate FROM members WHERE gym_id=? AND active=1 AND birthdate IS NOT NULL`, g.id)
    .map(m => ({ ...m, next: [0, 1, 2, 3, 4, 5, 6].map(i => addDays(d, i)).find(x => x.slice(5) === m.birthdate.slice(5)) })).filter(m => m.next).sort((a, b) => a.next.localeCompare(b.next));
  const byPlan = {};
  for (const x of live) byPlan[x.plan_name] = (byPlan[x.plan_name] || 0) + 1;

  render(req, res, 'Reports', `<h1>Reports</h1>
  <div class="stats">
    <div class="card"><span class="muted small">Members (active)</span><b>${active}</b></div>
    <div class="card"><span class="muted small">Monthly recurring revenue</span><b>${money(mrr, g.currency)}</b></div>
    <div class="card"><span class="muted small">Collected, last 30 days</span><b>${money(revenue30, g.currency)}</b></div>
    <div class="card"><span class="muted small">Joined this month</span><b>${joined}</b></div>
    <div class="card"><span class="muted small">Cancelled this month</span><b>${cancels}</b></div>
    <div class="card"><span class="muted small">Visits, last 30 days</span><b>${visits30}</b><span class="small muted">${active ? (visits30 / active).toFixed(1) : 0} per member</span></div>
  </div>
  <div class="home-grid">
    <section class="card"><h2>Busy times <span class="muted small">last 8 weeks</span></h2>
      <div class="heat-wrap"><table class="heat"><thead><tr><th></th>${hours.map(h => `<th>${h % 12 || 12}${h < 12 ? 'a' : 'p'}</th>`).join('')}</tr></thead><tbody>
      ${[1, 2, 3, 4, 5, 6, 0].map(wd => `<tr><th>${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][wd]}</th>${hours.map(hr => { const n = cellN(wd, hr); return `<td style="--v:${(n / max).toFixed(2)}" title="${n} check-ins">${n || ''}</td>`; }).join('')}</tr>`).join('')}
      </tbody></table></div>
      <h3>Check-ins per day</h3>
      <div class="bars">${days.map(day => { const n = daily.find(x => x.day === day)?.n || 0; return `<span style="--h:${(n / dmax * 100).toFixed(0)}%" title="${esc(prettyDate(day))}: ${n}"></span>`; }).join('')}</div>
    </section>
    <div>
      <section class="card"><h2>Haven’t been in for 2+ weeks</h2><p class="muted small">A friendly call or text keeps people from cancelling.</p>
        ${atRisk.length ? `<ul class="list">${atRisk.map(m => `<li>${avatar(g.id, m.photo_file, `${m.first_name} ${m.last_name}`, 'avatar sm')}<a class="grow" href="/desk/members/${m.id}">${esc(m.first_name)} ${esc(m.last_name)}</a><span class="small muted">${m.last_visit ? `last ${esc(prettyDate(m.last_visit.slice(0, 10)))}` : 'never been'}</span></li>`).join('')}</ul>` : '<p class="muted">Everyone’s been in. 💪</p>'}</section>
      <section class="card"><h2>Payment failed</h2>${failed.length ? `<ul class="list">${failed.map(m => `<li><a class="grow" href="/desk/members/${m.id}">${esc(m.first_name)} ${esc(m.last_name)}</a>${money(m.price_cents, g.currency)}</li>`).join('')}</ul>` : '<p class="muted">None.</p>'}</section>
      <section class="card"><h2>Birthdays this week</h2>${bdays.length ? `<ul class="list">${bdays.map(m => `<li><a class="grow" href="/desk/members/${m.id}">${esc(m.first_name)} ${esc(m.last_name)}</a>${esc(prettyDate(m.next))}</li>`).join('')}</ul>` : '<p class="muted">None this week.</p>'}</section>
    </div>
  </div>
  <div class="home-grid">
    <section class="card"><h2>Classes <span class="muted small">last 30 days</span></h2>
      ${fill.length ? `<table class="table"><thead><tr><th>Class</th><th>Run</th><th>Full</th><th>No-shows</th></tr></thead><tbody>${fill.map(f => `<tr><td><span class="dot" style="background:${esc(f.color)}"></span> ${esc(f.name)}</td><td>${f.classes}</td>
        <td><div class="meter"><span style="width:${Math.min(100, Math.round(f.booked / Math.max(1, f.cap) * 100))}%"></span></div>${Math.round(f.booked / Math.max(1, f.cap) * 100)}%</td><td>${f.noshow}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No classes yet.</p>'}
    </section>
    <section class="card"><h2>Members by plan</h2>${Object.keys(byPlan).length ? `<ul class="list">${Object.entries(byPlan).sort((a, b) => b[1] - a[1]).map(([p, n]) => `<li><span class="grow">${esc(p)}</span><b>${n}</b></li>`).join('')}</ul>` : '<p class="muted">No memberships yet.</p>'}</section>
  </div>`);
});

module.exports = router;
