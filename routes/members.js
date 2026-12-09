// Members, from the staff side: the list, signing someone up at the desk (photo, details, health, emergency
// contacts, waiver signature, plan and payment), their profile with check-in card, and membership actions.
const express = require('express');
const { one, all, run, tx } = require('../lib/db');
const G = require('../lib/gyms');
const K = require('../lib/courts');
const P = require('../lib/payments');
const { newCode } = require('../lib/codes');
const { qrSvg, code128Svg } = require('../lib/codes');
const { saveDataUrl, removeFile } = require('../lib/uploads');
const { inviteMember } = require('../lib/accounts');
const mailer = require('../lib/mailer');
const { render, esc, money, avatar, backWith, options, icon, ICONS, richText, jsonForScript } = require('../lib/views');
const { today, prettyStamp, prettyWhen, prettyDate, isYmd, addDays, nowLocal } = require('../lib/time');

const router = express.Router();

const memberOf = (req) => one('SELECT * FROM members WHERE id=? AND gym_id=?', Number(req.params.id), req.gym.id);
const plansOf = (gym, includeInactive = false) => all(`SELECT * FROM plans WHERE gym_id=? ${includeInactive ? '' : 'AND active=1'} ORDER BY sort, price_cents`, gym.id);
const planLabel = (p, cur) => `${p.name}${p.access && p.access !== 'gym' ? ` (${G.ACCESS_LABEL[p.access]})` : ''}: ${money(p.price_cents, cur)}${p.interval === 'month' ? '/month' : p.interval === 'year' ? '/year' : ` for ${p.pass_days || 1} day${p.pass_days === 1 ? '' : 's'}`}${p.signup_fee_cents ? ` + ${money(p.signup_fee_cents, cur)} sign-up` : ''}`;
const fullName = (m) => `${m.first_name} ${m.last_name}`.trim();
const statusTag = (ms) => (ms ? `<span class="status s-${esc(ms.status)}">${esc(G.STATUS_LABEL[ms.status])}</span>` : '<span class="status s-none">No membership</span>');

// ---------- list ----------
router.get('/', (req, res) => {
  const g = req.gym;
  const q = String(req.query.q || '').trim();
  const filter = String(req.query.filter || 'all');
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const rows = all(`SELECT m.*, (SELECT MAX(local_at) FROM checkins c WHERE c.member_id=m.id AND c.allowed=1) last_visit
    FROM members m WHERE m.gym_id=? AND m.active=? ${q ? `AND (m.first_name || ' ' || m.last_name LIKE ? OR m.email LIKE ? OR m.phone LIKE ? OR m.code=?)` : ''}
    ORDER BY m.first_name COLLATE NOCASE, m.last_name COLLATE NOCASE`, g.id, filter === 'archived' ? 0 : 1, ...(q ? [like, like, like, q.toUpperCase()] : []));
  const list = rows.map(m => ({ m, ms: G.currentMembership(m.id) })).filter(({ ms }) =>
    filter === 'active' ? ms && ['active', 'canceled'].includes(ms.status)
      : filter === 'attention' ? ms && ['pending', 'past_due'].includes(ms.status)
        : filter === 'none' ? !ms : true);
  const tab = (f, label) => `<a href="?filter=${f}${q ? `&q=${encodeURIComponent(q)}` : ''}" class="chip ${filter === f ? 'on' : ''}">${label}</a>`;
  render(req, res, 'Members', `
  <div class="page-head"><h1>Members</h1><div class="row"><a class="btn" href="/desk/members/new">+ New member</a>${G.isAdmin(req) ? '<a class="btn ghost" href="/desk/members/export.csv">Export CSV</a>' : ''}</div></div>
  <form class="row search"><input name="q" value="${esc(q)}" placeholder="Search name, email, phone or code"><input type="hidden" name="filter" value="${esc(filter)}"><button class="btn ghost">Search</button></form>
  <div class="row chips">${tab('all', 'All')}${tab('active', 'Active')}${tab('attention', 'Needs attention')}${tab('none', 'No membership')}${tab('archived', 'Archived')}</div>
  <section class="card flush">
    <table class="table members-table"><thead><tr><th></th><th>Name</th><th>Plan</th><th>Status</th><th class="hide-sm">Last visit</th></tr></thead><tbody>
    ${list.map(({ m, ms }) => `<tr data-href="/desk/members/${m.id}">
      <td>${avatar(g.id, m.photo_file, fullName(m), 'avatar sm')}</td>
      <td><a href="/desk/members/${m.id}"><b>${esc(fullName(m))}</b></a>${(m.injuries || m.medical_conditions) ? ` <span class="med" title="Medical notes">${icon(ICONS.medical, 14)}</span>` : ''}<div class="muted small">${esc(m.phone || m.email || '')}</div></td>
      <td>${esc(ms?.plan_name || '–')}</td><td>${statusTag(ms)}</td>
      <td class="hide-sm small">${m.last_visit ? esc(prettyWhen(m.last_visit)) : '<span class="muted">Never</span>'}</td></tr>`).join('') || `<tr><td colspan="5" class="muted">No members${q ? ' match that search' : ' yet. Add your first one!'}.</td></tr>`}
    </tbody></table>
  </section>
  <p class="muted small">${list.length} shown</p>`);
});

router.get('/export.csv', G.requireAdmin, (req, res) => {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['First name', 'Last name', 'Email', 'Phone', 'Birthdate', 'Code', 'Plan', 'Status', 'Paid through', 'Joined'].map(cell).join(',')];
  for (const m of all('SELECT * FROM members WHERE gym_id=? AND active=1 ORDER BY last_name, first_name', req.gym.id)) {
    const ms = G.currentMembership(m.id);
    lines.push([m.first_name, m.last_name, m.email, m.phone, m.birthdate, m.code, ms?.plan_name, ms ? G.STATUS_LABEL[ms.status] : 'None', ms?.paid_through, m.created_at.slice(0, 10)].map(cell).join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="members-${today(req.gym.timezone)}.csv"`);
  res.send('﻿' + lines.join('\r\n'));
});

// ---------- the member form (new and edit) ----------
function memberFields(m = {}, contacts = []) {
  const c = [...contacts, {}, {}].slice(0, Math.max(2, contacts.length));
  return `
  <fieldset class="mini"><legend>About them</legend>
    <div class="grid2">
      <label>First name <input name="first_name" value="${esc(m.first_name || '')}" required autocomplete="off"></label>
      <label>Last name <input name="last_name" value="${esc(m.last_name || '')}" autocomplete="off"></label>
      <label>Email <input type="email" name="email" value="${esc(m.email || '')}" autocomplete="off"><span class="hint">Needed for the phone app and receipts</span></label>
      <label>Phone <input type="tel" name="phone" value="${esc(m.phone || '')}" autocomplete="off"></label>
      <label>Birthday <input type="date" name="birthdate" value="${esc(m.birthdate || '')}"></label>
      <label>Address <input name="address" value="${esc(m.address || '')}" autocomplete="off"></label>
    </div>
  </fieldset>
  <fieldset class="mini"><legend>Emergency contacts</legend>
    ${c.map((x, i) => `<div class="grid3">
      <label>Name <input name="ec_name_${i}" value="${esc(x.name || '')}" ${i === 0 ? 'required' : ''}></label>
      <label>Relationship <input name="ec_rel_${i}" value="${esc(x.relationship || '')}" placeholder="Partner, parent…"></label>
      <label>Phone <input type="tel" name="ec_phone_${i}" value="${esc(x.phone || '')}" ${i === 0 ? 'required' : ''}></label></div>`).join('')}
  </fieldset>
  <fieldset class="mini med-fields"><legend>${icon(ICONS.medical, 16)} Health (staff and the member only)</legend>
    <label>Injuries <textarea name="injuries" rows="2" placeholder="e.g. Left knee ACL repair 2024, avoid deep squats">${esc(m.injuries || '')}</textarea></label>
    <label>Medical conditions <textarea name="medical_conditions" rows="2" placeholder="e.g. Asthma (inhaler in bag), type 1 diabetes">${esc(m.medical_conditions || '')}</textarea></label>
    <div class="grid2">
      <label>Medications <input name="medications" value="${esc(m.medications || '')}"></label>
      <label>Allergies <input name="allergies" value="${esc(m.allergies || '')}"></label>
    </div>
  </fieldset>
  <label>Staff notes <span class="hint">Never shown to the member</span><textarea name="staff_notes" rows="2">${esc(m.staff_notes || '')}</textarea></label>`;
}

function readMember(body) {
  const s = (k, n = 500) => String(body[k] ?? '').trim().slice(0, n) || null;
  const m = {
    first_name: s('first_name', 80), last_name: s('last_name', 80) || '', email: s('email', 200), phone: s('phone', 40),
    birthdate: isYmd(body.birthdate) ? body.birthdate : null, address: s('address', 300), injuries: s('injuries', 2000),
    medical_conditions: s('medical_conditions', 2000), medications: s('medications'), allergies: s('allergies'), staff_notes: s('staff_notes', 2000),
  };
  if (!m.first_name) throw new Error('Enter their first name.');
  if (m.email && !/^\S+@\S+\.\S+$/.test(m.email)) throw new Error('That email doesn’t look right.');
  const contacts = [];
  for (let i = 0; i < 4; i++) {
    const name = s(`ec_name_${i}`, 120), phone = s(`ec_phone_${i}`, 40);
    if (name && phone) contacts.push({ name, phone, relationship: s(`ec_rel_${i}`, 60) });
  }
  return { m, contacts };
}

function saveContacts(memberId, contacts) {
  run('DELETE FROM emergency_contacts WHERE member_id=?', memberId);
  contacts.forEach((c, i) => run('INSERT INTO emergency_contacts (member_id, name, relationship, phone, sort) VALUES (?,?,?,?,?)', memberId, c.name, c.relationship, c.phone, i));
}

function waiverBlock(gym) {
  if (!gym.waiver_text) return '';
  return `<fieldset class="mini"><legend>Waiver</legend>
    <div class="waiver-text">${richText(gym.waiver_text)}</div>
    <label class="check"><input type="checkbox" name="waiver_agree" value="1"> I have read and agree to the waiver above</label>
    <div class="sig-wrap"><canvas class="sig" id="sig" width="600" height="160" aria-label="Sign here"></canvas><button type="button" class="btn tiny ghost" id="sig-clear">Clear</button></div>
    <input type="hidden" name="waiver_sig" id="sig-data">
    <p class="hint">Hand them the tablet to sign with a finger. You can also leave this for later.</p>
  </fieldset>`;
}

function saveWaiver(gym, memberId, body) {
  if (!gym.waiver_text || body.waiver_agree !== '1' || !String(body.waiver_sig || '').startsWith('data:image/png')) return false;
  const file = saveDataUrl(gym.id, body.waiver_sig);
  run(`UPDATE members SET waiver_signed_at=datetime('now'), waiver_file=?, waiver_text=? WHERE id=?`, file, gym.waiver_text, memberId);
  return true;
}

router.get('/new', (req, res) => {
  const g = req.gym;
  const plans = plansOf(g);
  render(req, res, 'New member', `
  <h1>New member</h1>
  <form method="post" class="member-form stack" id="member-form">
    <section class="card">
      <h2>Photo</h2>
      <div class="photo-capture" data-photo-capture>
        <div class="pc-view"><video playsinline muted hidden></video><img alt="" hidden><span class="pc-empty">${icon(ICONS.profile, 48)}</span></div>
        <div class="row"><button type="button" class="btn" data-start>Open camera</button><button type="button" class="btn" data-snap hidden>Take photo</button>
          <label class="btn ghost file-btn">Upload<input type="file" accept="image/*" capture="user" hidden data-file></label></div>
        <input type="hidden" name="photo" data-out>
      </div>
    </section>
    <section class="card">${memberFields()}</section>
    ${g.waiver_text ? `<section class="card">${waiverBlock(g)}</section>` : ''}
    <section class="card">
      <h2>Membership</h2>
      ${plans.length ? `<div class="grid2">
        <label>Plan <select name="plan_id">${options(plans.map(p => ({ id: p.id, name: planLabel(p, g.currency) })), '', 'Decide later')}</select></label>
        <label>How they’ll pay <select name="method">
          <option value="card">Credit card (monthly, automatic)</option><option value="bank">Bank account (pre-authorized debit)</option>
          <option value="cash">Paid at the desk (cash / debit terminal)</option><option value="comp">Complimentary (no charge)</option></select></label>
      </div>
      ${!P.stripeReady(g) ? `<p class="hint">${require('../lib/stripe').stripe ? 'Stripe isn’t connected for this gym yet (Settings › Payments), so card and bank won’t work until it is.' : 'This server has no Stripe key, so card and bank payments are simulated: they renew by themselves on the due date.'}</p>` : ''}`
        : `<p class="muted">No plans yet. ${G.isAdmin(req) ? '<a href="/desk/settings/plans">Add your membership plans</a>.' : 'Ask an admin to add the membership plans.'}</p>`}
      <label class="check"><input type="checkbox" name="invite" value="1" checked> Email them the member app (needs their email)</label>
    </section>
    <button class="btn big">Save member</button>
  </form>`, { scripts: ['camera.js', 'signature.js'] });
});

router.post('/new', async (req, res) => {
  const g = req.gym;
  try {
    const { m, contacts } = readMember(req.body);
    const photo = req.body.photo ? saveDataUrl(g.id, req.body.photo) : null;
    let code;
    do { code = newCode(); } while (one('SELECT 1 FROM members WHERE code=?', code));
    const id = tx(() => {
      const r = run(`INSERT INTO members (gym_id, first_name, last_name, email, phone, birthdate, address, photo_file, code, injuries, medical_conditions, medications, allergies, staff_notes, created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, g.id, m.first_name, m.last_name, m.email, m.phone, m.birthdate, m.address, photo, code, m.injuries, m.medical_conditions, m.medications, m.allergies, m.staff_notes, req.user.id);
      saveContacts(r.lastInsertRowid, contacts);
      return r.lastInsertRowid;
    });
    const member = one('SELECT * FROM members WHERE id=?', id);
    saveWaiver(g, id, req.body);
    const notes = [];
    if (req.body.invite === '1' && member.email) {
      try { await inviteMember(req, g, member); notes.push('App invite emailed.'); } catch (e) { notes.push(e.message); }
    }
    const plan = req.body.plan_id && one('SELECT * FROM plans WHERE id=? AND gym_id=? AND active=1', Number(req.body.plan_id), g.id);
    if (plan) {
      try {
        const { url } = await P.startMembership({ req, gym: g, member, plan, method: req.body.method, by: req.user.id });
        notes.push(url ? 'Now finish the payment below.' : 'Membership is active.');
      } catch (e) { return res.redirect(backWith(`/desk/members/${id}`, 'err', `Member saved, but the membership wasn’t: ${e.message}`)); }
    }
    res.redirect(backWith(`/desk/members/${id}`, 'ok', `${m.first_name} is signed up. ${notes.join(' ')}`.trim()));
  } catch (e) {
    console.error('[new member]', e);
    res.redirect(backWith('/desk/members/new', 'err', e.message || 'Something went wrong.'));
  }
});

// ---------- profile ----------
router.get('/:id', (req, res) => {
  const g = req.gym, m = memberOf(req);
  if (!m) return res.redirect('/desk/members');
  const ms = G.currentMembership(m.id);
  const a = G.access(g, m, ms);
  const contacts = all('SELECT * FROM emergency_contacts WHERE member_id=? ORDER BY sort', m.id);
  const visits = all('SELECT * FROM checkins WHERE member_id=? ORDER BY id DESC LIMIT 12', m.id);
  const visitCount = one('SELECT COUNT(*) n FROM checkins WHERE member_id=? AND allowed=1', m.id).n;
  const payments = all('SELECT * FROM payments WHERE member_id=? ORDER BY id DESC LIMIT 12', m.id);
  const bookings = all(`SELECT b.*, s.starts_at, t.name FROM bookings b JOIN class_sessions s ON s.id=b.session_id JOIN class_types t ON t.id=s.class_type_id
    WHERE b.member_id=? AND b.status IN ('booked','waitlist') AND s.starts_at>=? ORDER BY s.starts_at LIMIT 8`, m.id, today(g.timezone));
  const plans = plansOf(g);
  const nc = G.nextCharge(ms);
  const user = m.user_id && one('SELECT id, password_hash FROM users WHERE id=?', m.user_id);
  const d = today(g.timezone);

  let msBlock;
  if (!ms) {
    msBlock = plans.length ? `<form method="post" action="/desk/members/${m.id}/membership" class="stack">
      <label>Plan <select name="plan_id" required>${options(plans.map(p => ({ id: p.id, name: planLabel(p, g.currency) })), '', 'Choose a plan')}</select></label>
      <label>How they’ll pay <select name="method"><option value="card">Credit card</option><option value="bank">Bank account (pre-authorized debit)</option><option value="cash">Paid at the desk</option><option value="comp">Complimentary</option></select></label>
      <button class="btn">Start membership</button></form>` : '<p class="muted">Add membership plans in Settings first.</p>';
  } else {
    const act = (path, label, cls = 'ghost', confirm = '') => `<form method="post" action="/desk/members/${m.id}/membership/${ms.id}/${path}"${confirm ? ` data-confirm="${esc(confirm)}"` : ''}><button class="btn small ${cls}">${label}</button></form>`;
    msBlock = `<dl class="dl">
      <dt>Plan</dt><dd><b>${esc(ms.plan_name)}</b> · ${money(ms.price_cents, g.currency)}${ms.interval === 'month' ? '/month' : ms.interval === 'year' ? '/year' : ''}</dd>
      <dt>Status</dt><dd>${statusTag(ms)}${ms.status === 'frozen' && ms.frozen_until ? ` until ${esc(prettyDate(ms.frozen_until))}` : ''}${ms.status === 'canceled' ? ` · last day ${esc(prettyDate(ms.end_date))}` : ''}</dd>
      <dt>Type</dt><dd>${esc(G.ACCESS_LABEL[ms.access] || 'Gym')}${G.hasCourts(ms) ? ` · ${ms.court_bookings_per_week ?? 'unlimited'} court booking${ms.court_bookings_per_week === 1 ? '' : 's'}/week, ${ms.court_advance_days} days ahead` : ''}</dd>
      <dt>Pays by</dt><dd>${esc(G.METHOD_LABEL[ms.method])}</dd>
      <dt>Since</dt><dd>${esc(prettyDate(ms.start_date, { month: 'short', day: 'numeric', year: 'numeric' }))}</dd>
      ${ms.paid_through ? `<dt>Paid through</dt><dd>${esc(prettyDate(ms.paid_through, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }))}</dd>` : ''}
      ${nc ? `<dt>Next payment</dt><dd>${money(nc.cents, g.currency)} on ${esc(prettyDate(nc.date))}${nc.manual ? ' (at the desk)' : ''}</dd>` : ''}
    </dl>
    ${ms.status === 'pending' ? `<div class="pay-box">
      <p><b>Waiting for the first payment.</b> Hand them the tablet, or email the link so they can pay on their phone.</p>
      <div class="row">${ms.checkout_url ? `<a class="btn" href="${esc(ms.checkout_url)}">Pay on this device</a>` : ''}
        ${act('email-link', 'Email the payment link', '')}${act('link', 'New payment link')}</div></div>` : ''}
    <div class="row actions">
      ${ms.method === 'cash' && ['active', 'past_due'].includes(ms.status) ? act('cash', `Record ${money(ms.price_cents, g.currency)} paid`, '') : ''}
      ${['active', 'past_due'].includes(ms.status) ? `<form method="post" action="/desk/members/${m.id}/membership/${ms.id}/freeze" class="row inline-form"><input type="date" name="until" min="${d}" value="${addDays(d, 14)}" required aria-label="Freeze until"><button class="btn small ghost">Freeze until</button></form>` : ''}
      ${ms.status === 'frozen' ? act('unfreeze', 'Unfreeze now', '') : ''}
      ${ms.status === 'canceled' ? act('undo-cancel', 'Undo cancellation', '') : ''}
      ${['active', 'past_due', 'frozen'].includes(ms.status) ? act('cancel', 'Cancel membership', 'ghost danger-text', `Cancel ${m.first_name}'s membership? They keep access until the end of what they've paid for${g.cancel_notice_days ? ` (or ${g.cancel_notice_days} days' notice)` : ''}.`) : ''}
      ${act('end', ms.status === 'pending' ? 'Discard' : 'End now', 'ghost danger-text', 'End this membership immediately? No refund is made automatically.')}
    </div>`;
  }

  render(req, res, fullName(m), `
  <div class="profile-head">
    <div class="ph-photo" data-photo-capture data-member="${m.id}">
      ${avatar(g.id, m.photo_file, fullName(m), 'avatar xxl')}
      <button type="button" class="btn tiny ghost" data-retake>${m.photo_file ? 'Retake photo' : 'Add photo'}</button>
    </div>
    <div class="grow">
      <h1>${esc(fullName(m))} ${m.active ? '' : '<span class="tag">Archived</span>'}</h1>
      <p>${statusTag(ms)} ${ms ? `<span class="muted">${esc(ms.plan_name)}</span>` : ''}</p>
      <p class="access a-${a.level}">${a.level === 'ok' ? 'Can check in' : a.level === 'warn' ? `Can check in · ${esc(a.reason)}` : `Can’t check in: ${esc(a.reason)}`}${a.note ? ` · ${esc(a.note)}` : ''}</p>
      <div class="row">
        <form method="post" action="/desk/checkin/${m.id}"><button class="btn">Check in now</button></form>
        <a class="btn ghost" href="/desk/members/${m.id}/edit">Edit details</a>
        <a class="btn ghost" href="/desk/members/${m.id}/card" target="_blank">Print card</a>
        ${m.email ? `<form method="post" action="/desk/members/${m.id}/invite"><button class="btn ghost">${user?.password_hash ? 'Resend app link' : user ? 'Resend app invite' : 'Send app invite'}</button></form>` : ''}
      </div>
    </div>
    <div class="code-box">${qrSvg(m.code, { px: 4 })}<div class="code-text">${esc(m.code)}</div></div>
  </div>

  <div class="home-grid">
    <div>
      ${(m.injuries || m.medical_conditions || m.medications || m.allergies) ? `<section class="card med-card"><h2>${icon(ICONS.medical, 18)} Health</h2><dl class="dl">
        ${m.injuries ? `<dt>Injuries</dt><dd>${richText(m.injuries)}</dd>` : ''}${m.medical_conditions ? `<dt>Conditions</dt><dd>${richText(m.medical_conditions)}</dd>` : ''}
        ${m.medications ? `<dt>Medications</dt><dd>${esc(m.medications)}</dd>` : ''}${m.allergies ? `<dt>Allergies</dt><dd>${esc(m.allergies)}</dd>` : ''}</dl></section>` : ''}
      <section class="card"><h2>Membership</h2>${msBlock}</section>
      <section class="card"><h2>Payments</h2>
        ${payments.length ? `<table class="table"><tbody>${payments.map(p => `<tr><td class="small">${esc(prettyStamp(p.created_at, g.timezone))}</td><td>${esc(p.description || '')}<div class="muted small">${esc(G.METHOD_LABEL[p.method] || p.method || '')}</div></td><td class="${p.status === 'failed' ? 'neg' : ''}">${money(p.amount_cents, g.currency)}${p.status !== 'paid' ? ` <span class="tag">${esc(p.status)}</span>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No payments yet.</p>'}
      </section>
    </div>
    <div>
      <section class="card"><h2>Contact</h2><dl class="dl">
        ${m.email ? `<dt>Email</dt><dd><a href="mailto:${esc(m.email)}">${esc(m.email)}</a></dd>` : ''}${m.phone ? `<dt>Phone</dt><dd><a href="tel:${esc(m.phone)}">${esc(m.phone)}</a></dd>` : ''}
        ${m.birthdate ? `<dt>Birthday</dt><dd>${esc(prettyDate(m.birthdate, { month: 'long', day: 'numeric', year: 'numeric' }))}</dd>` : ''}${m.address ? `<dt>Address</dt><dd>${esc(m.address)}</dd>` : ''}
        <dt>App</dt><dd>${user?.password_hash ? 'Using the app' : user ? 'Invited, not signed in yet' : 'Not invited'}</dd></dl>
        <h3>Emergency contacts</h3>
        ${contacts.length ? `<ul class="list">${contacts.map(c => `<li><span class="grow"><b>${esc(c.name)}</b> <span class="muted small">${esc(c.relationship || '')}</span></span><a href="tel:${esc(c.phone)}">${esc(c.phone)}</a></li>`).join('')}</ul>` : '<p class="neg">None on file.</p>'}
      </section>
      ${m.staff_notes ? `<section class="card"><h2>Staff notes</h2><p>${richText(m.staff_notes)}</p></section>` : ''}
      <section class="card"><h2>Waiver</h2>
        ${m.waiver_signed_at ? `<p>Signed ${esc(prettyStamp(m.waiver_signed_at, g.timezone))}</p>${m.waiver_file ? `<img class="sig-img" src="/uploads/${g.id}/${esc(m.waiver_file)}" alt="Signature">` : ''}<details><summary>Waiver text they signed</summary><div class="waiver-text">${richText(m.waiver_text || '')}</div></details>`
          : g.waiver_text ? `<form method="post" action="/desk/members/${m.id}/waiver" class="stack" id="member-form">${waiverBlock(g)}<button class="btn">Save signature</button></form>` : '<p class="muted">No waiver set up (Settings › Gym).</p>'}
      </section>
      <section class="card"><h2>Booked classes</h2>
        ${bookings.length ? `<ul class="list">${bookings.map(b => `<li><span class="grow">${esc(prettyWhen(b.starts_at))} · ${esc(b.name)}</span>${b.status === 'waitlist' ? '<span class="tag warn">Waitlist</span>' : ''}</li>`).join('')}</ul>` : '<p class="muted">None booked.</p>'}
      </section>
      ${G.hasCourts(ms) || K.upcomingFor(g, m.id, 1).length ? (() => { const cb = K.upcomingFor(g, m.id, 8); const ca = K.allowance(g, m); return `<section class="card"><div class="row spread"><h2>Courts</h2><a class="btn small" href="/desk/courts/book?member=${m.id}">Book a court</a></div>
        ${ca.strikes?.count || ca.strikes?.suspendedUntil || (!ca.ok && /paused/.test(ca.reason || '')) ? (() => { const st = K.strikes(g, m); return `<p class="small ${st.suspendedUntil ? 'neg' : ''}">${st.count} no-show${st.count === 1 ? '' : 's'} in the last ${g.court_strike_days} days${st.suspendedUntil ? ` · booking paused until ${esc(st.suspendedUntil)}` : ''}</p>
          <form method="post" action="/desk/members/${m.id}/court-strikes" data-confirm="Clear ${esc(m.first_name)}’s no-shows${st.suspendedUntil ? ' and let them book again' : ''}?"><button class="btn small ghost">Clear no-shows</button></form>`; })() : ''}
        ${ca.ok ? `<p class="small muted">${ca.limit === null ? 'Unlimited bookings' : `${ca.left} of ${ca.limit} bookings left this week`} · ${ca.sports.map(x => K.SPORTS[x]).join(' & ')} · ${ca.ms.court_advance_days} days ahead</p>` : ''}
        ${cb.length ? `<ul class="list">${cb.map(b => `<li><a href="/desk/courts/b/${b.id}" class="grow">${esc(prettyWhen(b.starts_at))} · ${esc(b.spot)} · ${esc(K.SPORTS[b.sport])}</a>${b.member_id === m.id ? '' : '<span class="tag">Player</span>'}</li>`).join('')}</ul>` : '<p class="muted">No courts booked.</p>'}
      </section>`; })() : ''}
      <section class="card"><h2>Visits <span class="muted small">${visitCount} total</span></h2>
        ${visits.length ? `<ul class="list">${visits.map(v => `<li><span class="grow">${esc(prettyWhen(v.local_at))}</span>${v.allowed ? '' : `<span class="tag warn">Turned away: ${esc(v.reason || '')}</span>`}</li>`).join('')}</ul>` : '<p class="muted">No visits yet.</p>'}
      </section>
      <form method="post" action="/desk/members/${m.id}/${m.active ? 'archive' : 'restore'}" ${m.active ? 'data-confirm="Archive this member? They disappear from the list and can’t check in. You can restore them later."' : ''}><button class="btn ghost small">${m.active ? 'Archive member' : 'Restore member'}</button></form>
    </div>
  </div>
  <script>window.MEMBER_ID=${jsonForScript(m.id)}</script>`, { scripts: ['camera.js', 'signature.js'] });
});

router.get('/:id/edit', (req, res) => {
  const m = memberOf(req);
  if (!m) return res.redirect('/desk/members');
  const contacts = all('SELECT * FROM emergency_contacts WHERE member_id=? ORDER BY sort', m.id);
  render(req, res, `Edit ${fullName(m)}`, `<h1>Edit ${esc(fullName(m))}</h1>
    <form method="post" class="stack"><section class="card">${memberFields(m, contacts)}</section>
    <div class="row"><button class="btn big">Save</button><a class="btn ghost" href="/desk/members/${m.id}">Cancel</a></div></form>`);
});

router.post('/:id/edit', (req, res) => {
  const m0 = memberOf(req);
  if (!m0) return res.redirect('/desk/members');
  try {
    const { m, contacts } = readMember(req.body);
    tx(() => {
      run(`UPDATE members SET first_name=?, last_name=?, email=?, phone=?, birthdate=?, address=?, injuries=?, medical_conditions=?, medications=?, allergies=?, staff_notes=? WHERE id=?`,
        m.first_name, m.last_name, m.email, m.phone, m.birthdate, m.address, m.injuries, m.medical_conditions, m.medications, m.allergies, m.staff_notes, m0.id);
      saveContacts(m0.id, contacts);
      if (m0.user_id) run('UPDATE users SET name=?, phone=? WHERE id=?', `${m.first_name} ${m.last_name}`.trim(), m.phone, m0.user_id);
      if (m0.user_id && m.email && m.email !== m0.email && !one('SELECT 1 FROM users WHERE email=? AND id<>?', m.email, m0.user_id)) run('UPDATE users SET email=? WHERE id=?', m.email, m0.user_id);
    });
    res.redirect(backWith(`/desk/members/${m0.id}`, 'ok', 'Saved.'));
  } catch (e) { res.redirect(backWith(`/desk/members/${m0.id}/edit`, 'err', e.message)); }
});

router.post('/:id/photo', (req, res) => {
  const m = memberOf(req);
  if (!m) return res.status(404).json({ error: 'Not found' });
  try {
    const file = saveDataUrl(req.gym.id, req.body.photo);
    run('UPDATE members SET photo_file=? WHERE id=?', file, m.id);
    removeFile(req.gym.id, m.photo_file);
    res.json({ ok: true, url: `/uploads/${req.gym.id}/${file}` });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

router.post('/:id/waiver', (req, res) => {
  const m = memberOf(req);
  if (!m) return res.redirect('/desk/members');
  const ok = saveWaiver(req.gym, m.id, req.body);
  res.redirect(backWith(`/desk/members/${m.id}`, ok ? 'ok' : 'err', ok ? 'Waiver signed.' : 'Tick the box and sign first.'));
});

router.post('/:id/invite', async (req, res) => {
  const m = memberOf(req);
  if (!m) return res.redirect('/desk/members');
  try { await inviteMember(req, req.gym, m); res.redirect(backWith(`/desk/members/${m.id}`, 'ok', `App link emailed to ${m.email}.`)); }
  catch (e) { res.redirect(backWith(`/desk/members/${m.id}`, 'err', e.message)); }
});

router.post('/:id/archive', (req, res) => { run('UPDATE members SET active=0 WHERE id=? AND gym_id=?', Number(req.params.id), req.gym.id); res.redirect(backWith('/desk/members', 'ok', 'Member archived.')); });
router.post('/:id/restore', (req, res) => { run('UPDATE members SET active=1 WHERE id=? AND gym_id=?', Number(req.params.id), req.gym.id); res.redirect(backWith(`/desk/members/${req.params.id}`, 'ok', 'Member restored.')); });

// Printable wallet card (CR80 size) with the QR code and barcode.
router.get('/:id/card', (req, res) => {
  const g = req.gym, m = memberOf(req);
  if (!m) return res.redirect('/desk/members');
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Card · ${esc(fullName(m))}</title><link rel="stylesheet" href="/static/style.css"></head>
  <body class="print-page" style="--accent:${esc(g.color)}"><div class="print-card">
    <div class="pc-top">${g.logo_file ? `<img src="/uploads/${g.id}/${esc(g.logo_file)}" alt="">` : ''}<b>${esc(g.name)}</b></div>
    <div class="pc-body">${avatar(g.id, m.photo_file, fullName(m), 'avatar')}<div><b>${esc(fullName(m))}</b><div class="small">Member since ${esc(m.created_at.slice(0, 4))}</div></div>${qrSvg(m.code, { px: 2 })}</div>
    <div class="pc-bar">${code128Svg(m.code, { height: 34 })}<div class="small">${esc(m.code)}</div></div>
  </div><p class="no-print"><button onclick="print()" class="btn">Print</button></p></body></html>`);
});

// ---------- membership actions ----------
router.post('/:id/membership', async (req, res) => {
  const g = req.gym, m = memberOf(req);
  const plan = m && one('SELECT * FROM plans WHERE id=? AND gym_id=? AND active=1', Number(req.body.plan_id), g.id);
  if (!plan) return res.redirect(backWith(`/desk/members/${req.params.id}`, 'err', 'Choose a plan.'));
  try {
    const { url } = await P.startMembership({ req, gym: g, member: m, plan, method: req.body.method, by: req.user.id });
    res.redirect(backWith(`/desk/members/${m.id}`, 'ok', url ? 'Membership created. Now take the first payment.' : 'Membership is active.'));
  } catch (e) { res.redirect(backWith(`/desk/members/${m.id}`, 'err', e.message)); }
});

router.post('/:id/membership/:ms/:action', async (req, res) => {
  const g = req.gym, m = memberOf(req);
  const ms = m && one('SELECT * FROM memberships WHERE id=? AND member_id=? AND gym_id=?', Number(req.params.ms), m.id, g.id);
  const back = `/desk/members/${req.params.id}`;
  if (!ms) return res.redirect(back);
  try {
    let msg = 'Done.';
    switch (req.params.action) {
      case 'cash': msg = `Payment recorded. Paid through ${P.recordCash(g, ms, req.user.id)}.`; break;
      case 'freeze':
        if (!isYmd(req.body.until) || req.body.until < today(g.timezone)) throw new Error('Choose a date in the future.');
        await P.freeze(g, ms, req.body.until); msg = `Frozen until ${req.body.until}. No payments or entry until then.`; break;
      case 'unfreeze': await P.unfreeze(g, ms); msg = 'Unfrozen.'; break;
      case 'cancel': { const end = await P.cancel(g, ms, { reason: 'Cancelled at the desk', by: req.user.id }); msg = end ? `Cancelled. Last day: ${end}.` : 'Cancelled.'; break; }
      case 'undo-cancel': await P.undoCancel(g, ms); msg = 'Cancellation undone.'; break;
      case 'end':
        if (ms.stripe_subscription_id && require('../lib/stripe').stripe) await require('../lib/stripe').stripe.subscriptions.cancel(ms.stripe_subscription_id, {}, { stripeAccount: g.stripe_account_id }).catch(e => { if (e.code !== 'resource_missing') throw e; });
        run(`UPDATE memberships SET status='ended', end_date=?, canceled_at=COALESCE(canceled_at, datetime('now')) WHERE id=?`, today(g.timezone), ms.id);
        msg = 'Membership ended.'; break;
      case 'link': await P.renewLink(req, g, ms); msg = 'New payment link ready.'; break;
      case 'email-link': {
        if (!m.email) throw new Error('Add their email first.');
        const fresh = one('SELECT checkout_url FROM memberships WHERE id=?', ms.id).checkout_url || await P.renewLink(req, g, ms);
        await mailer.send({ to: m.email, fromName: g.name, subject: `Set up your ${g.name} membership payment`,
          text: `Hi ${m.first_name},\n\nTap this link to set up your membership payment:\n\n${fresh}\n\nThe link works for 24 hours.\n\n${g.name}` });
        msg = `Payment link emailed to ${m.email}.`; break;
      }
      default: return res.redirect(back);
    }
    res.redirect(backWith(back, 'ok', msg));
  } catch (e) { res.redirect(backWith(back, 'err', e.message)); }
});

router.post('/:id/court-strikes', (req, res) => {
  const m = one('SELECT id FROM members WHERE id=? AND gym_id=?', Number(req.params.id), req.gym.id);
  if (m) run('UPDATE members SET court_strikes_cleared_at=? WHERE id=?', nowLocal(req.gym.timezone), m.id);
  res.redirect(backWith(`/desk/members/${req.params.id}`, 'ok', 'No-shows cleared.'));
});

module.exports = router;
