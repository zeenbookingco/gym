// Admin settings: the gym itself (look, greeting, waiver, booking rules), membership plans, staff logins and
// connecting the gym's Stripe account.
const express = require('express');
const { one, all, run } = require('../lib/db');
const { stripe, baseUrl, stripeMode } = require('../lib/stripe');
const { inviteStaff, resetLink, PALETTE } = require('../lib/accounts');
const { saveDataUrl, removeFile } = require('../lib/uploads');
const mailer = require('../lib/mailer');
const G = require('../lib/gyms');
const { render, esc, money, toCents, backWith, safeColor, checked } = require('../lib/views');

const router = express.Router();

const sub = (path) => `<nav class="subnav">${[['/desk/settings', 'Gym'], ['/desk/settings/plans', 'Membership plans'], ['/desk/courts/setup', 'Courts'], ['/desk/settings/staff', 'Staff'], ['/desk/settings/payments', 'Payments'], ['/kiosk', 'Kiosks']]
  .map(([h, l]) => `<a href="${h}"${h === path ? ' class="on"' : ''}>${l}</a>`).join('')}</nav>`;

const ZONES = ['America/Vancouver', 'America/Edmonton', 'America/Regina', 'America/Winnipeg', 'America/Toronto', 'America/Halifax', 'America/St_Johns',
  'America/Los_Angeles', 'America/Denver', 'America/Phoenix', 'America/Chicago', 'America/New_York', 'Pacific/Honolulu', 'America/Anchorage'];

router.get('/', (req, res) => {
  const g = req.gym;
  render(req, res, 'Settings', `<h1>Settings</h1>${sub('/desk/settings')}
  <form method="post" class="stack">
    <section class="card"><h2>Your gym</h2>
      <div class="logo-row" data-logo>
        ${g.logo_file ? `<img src="/uploads/${g.id}/${esc(g.logo_file)}" alt="" class="logo-preview">` : '<span class="mark large">Z</span>'}
        <label class="btn ghost file-btn">${g.logo_file ? 'Change logo' : 'Upload logo'}<input type="file" accept="image/*" hidden data-logo-file></label>
        <input type="hidden" name="logo" data-logo-out>
      </div>
      <div class="grid2">
        <label>Name <input name="name" value="${esc(g.name)}" required></label>
        <label>Brand colour <input type="color" name="color" value="${esc(safeColor(g.color))}"></label>
        <label>Email <input type="email" name="email" value="${esc(g.email || '')}"></label>
        <label>Phone <input name="phone" value="${esc(g.phone || '')}"></label>
        <label>Address <input name="address" value="${esc(g.address || '')}"></label>
        <label>Time zone <select name="timezone">${ZONES.map(z => `<option${z === g.timezone ? ' selected' : ''}>${z}</option>`).join('')}</select></label>
        <label>Currency <select name="currency"><option value="cad"${g.currency === 'cad' ? ' selected' : ''}>CAD</option><option value="usd"${g.currency === 'usd' ? ' selected' : ''}>USD</option></select></label>
        <label>People allowed in at once <input type="number" name="capacity" min="1" value="${g.capacity || ''}" placeholder="For the “how busy” meter"></label>
      </div>
    </section>
    <section class="card"><h2>Check-in greeting</h2>
      <label>What the kiosk says <input name="welcome_msg" value="${esc(g.welcome_msg)}" maxlength="120"><span class="hint">{first} becomes their first name</span></label>
      <label class="check"><input type="checkbox" name="past_due_entry" value="1"${checked(g.past_due_entry)}> Let members whose payment failed check in (staff see an alert)</label>
    </section>
    <section class="card"><h2>Classes and cancelling</h2>
      <div class="grid3">
        <label>Booking opens (days ahead) <input type="number" name="booking_window_days" min="1" max="60" value="${g.booking_window_days}"></label>
        <label>Late cancel within (hours) <input type="number" name="cancel_cutoff_hours" min="0" max="72" value="${g.cancel_cutoff_hours}"><span class="hint">A late cancel uses up a class</span></label>
        <label>Membership notice (days) <input type="number" name="cancel_notice_days" min="0" max="120" value="${g.cancel_notice_days}"><span class="hint">0 = runs to the end of the paid month</span></label>
      </div>
    </section>
    <section class="card"><h2>Waiver</h2>
      <label>Waiver new members sign at the desk <textarea name="waiver_text" rows="8" placeholder="Paste your liability waiver here. Leave blank for no waiver.">${esc(g.waiver_text || '')}</textarea></label>
      <p class="hint">Each member’s signature is saved with the exact wording they signed. Have a lawyer check the wording.</p>
    </section>
    <button class="btn big">Save settings</button>
  </form>`, { scripts: ['camera.js'] });
});

router.post('/', (req, res) => {
  const g = req.gym, b = req.body;
  const int = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  const name = String(b.name || '').trim().slice(0, 80);
  if (!name) return res.redirect(backWith('/desk/settings', 'err', 'Enter the gym’s name.'));
  let logo = g.logo_file;
  if (b.logo) { try { logo = saveDataUrl(g.id, b.logo); removeFile(g.id, g.logo_file); } catch (e) { return res.redirect(backWith('/desk/settings', 'err', e.message)); } }
  run(`UPDATE gyms SET name=?, color=?, email=?, phone=?, address=?, timezone=?, currency=?, capacity=?, welcome_msg=?, past_due_entry=?, booking_window_days=?,
    cancel_cutoff_hours=?, cancel_notice_days=?, waiver_text=?, logo_file=? WHERE id=?`,
  name, safeColor(b.color), String(b.email || '').trim() || null, String(b.phone || '').trim() || null, String(b.address || '').trim() || null,
  ZONES.includes(b.timezone) ? b.timezone : g.timezone, b.currency === 'usd' ? 'usd' : 'cad', int(b.capacity, 1, 5000, null) || null,
  String(b.welcome_msg || '').trim().slice(0, 120) || 'Hey {first}, have a great workout!', b.past_due_entry ? 1 : 0,
  int(b.booking_window_days, 1, 60, 7), int(b.cancel_cutoff_hours, 0, 72, 2), int(b.cancel_notice_days, 0, 120, 0), String(b.waiver_text || '').trim() || null, logo, g.id);
  res.redirect(backWith('/desk/settings', 'ok', 'Settings saved.'));
});

// ---------- plans ----------
router.get('/plans', (req, res) => {
  const g = req.gym;
  const plans = all(`SELECT p.*, (SELECT COUNT(*) FROM memberships ms WHERE ms.plan_id=p.id AND ms.status IN ('active','past_due','frozen','canceled')) members FROM plans p WHERE gym_id=? ORDER BY active DESC, sort, price_cents`, g.id);
  const form = (p = {}) => `<form method="post" action="/desk/settings/plans${p.id ? `/${p.id}` : ''}" class="plan-form">
    <label>Name <input name="name" value="${esc(p.name || '')}" placeholder="e.g. Unlimited monthly" required></label>
    <label>Price <input name="price" inputmode="decimal" value="${p.price_cents !== undefined ? (p.price_cents / 100).toFixed(2) : ''}" placeholder="59.99" required></label>
    <label>Billed <select name="interval">${[['month', 'Every month'], ['year', 'Every year'], ['once', 'Once (a pass)']].map(([v, l]) => `<option value="${v}"${(p.interval || 'month') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
    <label>Pass length (days) <input type="number" name="pass_days" min="1" value="${p.pass_days || ''}" placeholder="Passes only"></label>
    <label>Membership type <select name="access" data-access>${[['gym', 'Gym only'], ['court', 'Courts only'], ['both', 'Gym and courts']].map(([v, l]) => `<option value="${v}"${(p.access || 'gym') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
    <label data-gym-only>Classes a month <input type="number" name="classes_per_month" min="0" value="${p.classes_per_month ?? ''}" placeholder="Blank = unlimited"></label>
    <fieldset class="mini court-tier wide" data-court-only><legend>Court tier</legend><div class="plan-form">
      <label>Sports <select name="court_sports">${[['both', 'Tennis and pickleball'], ['tennis', 'Tennis only'], ['pickleball', 'Pickleball only']].map(([v, l]) => `<option value="${v}"${(p.court_sports || 'both') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Court bookings a week <input type="number" name="court_bookings_per_week" min="0" value="${p.court_bookings_per_week ?? ''}" placeholder="Blank = unlimited"></label>
      <label>Book how many days ahead <input type="number" name="court_advance_days" min="0" max="60" value="${p.court_advance_days ?? 3}"></label>
      <label>Longest booking <select name="court_max_minutes">${[60, 90, 120, 180].map(m => `<option value="${m}"${(p.court_max_minutes || 90) === m ? ' selected' : ''}>${m / 60} hour${m === 60 ? '' : 's'}</option>`).join('')}</select></label>
    </div></fieldset>
    <label>Sign-up fee <input name="signup_fee" inputmode="decimal" value="${p.signup_fee_cents ? (p.signup_fee_cents / 100).toFixed(2) : ''}" placeholder="0.00"></label>
    <label class="wide">Description <input name="description" value="${esc(p.description || '')}" placeholder="What’s included"></label>
    ${p.id ? `<label class="check"><input type="checkbox" name="active" value="1"${checked(p.active)}> For sale</label>` : ''}
    <button class="btn">${p.id ? 'Save' : 'Add plan'}</button></form>`;
  render(req, res, 'Membership plans', `<h1>Settings</h1>${sub('/desk/settings/plans')}
    <section class="card"><h2>Add a plan</h2>${form()}<p class="hint">Changing a price only affects new memberships; current members keep what they signed up for. Court tiers (bookings a week, how far ahead) apply to everyone on the plan straight away.</p></section>
    ${plans.map(p => `<section class="card ${p.active ? '' : 'faded'}"><div class="row spread"><h3>${esc(p.name)} <span class="tag">${esc(G.ACCESS_LABEL[p.access] || 'Gym')}</span> <span class="muted small">${money(p.price_cents, g.currency)}${p.interval === 'once' ? '' : `/${p.interval}`}</span></h3><span class="tag">${p.members} member${p.members === 1 ? '' : 's'}</span></div>${form(p)}</section>`).join('')}`);
});

function readPlan(b) {
  const price = toCents(b.price), fee = b.signup_fee ? toCents(b.signup_fee) : 0;
  const name = String(b.name || '').trim().slice(0, 80);
  const interval = ['month', 'year', 'once'].includes(b.interval) ? b.interval : 'month';
  if (!name || !(price >= 0) || !(fee >= 0)) throw new Error('Enter a name and a price.');
  const cpm = String(b.classes_per_month ?? '').trim() === '' ? null : Math.max(0, Math.round(Number(b.classes_per_month)) || 0);
  const days = interval === 'once' ? Math.max(1, Math.round(Number(b.pass_days)) || 1) : null;
  const access = ['gym', 'court', 'both'].includes(b.access) ? b.access : 'gym';
  const perWeek = String(b.court_bookings_per_week ?? '').trim() === '' ? null : Math.max(0, Math.round(Number(b.court_bookings_per_week)) || 0);
  return [name, price, interval, days, access === 'court' ? 0 : cpm, fee, String(b.description || '').trim().slice(0, 300) || null,
    access, ['both', 'tennis', 'pickleball'].includes(b.court_sports) ? b.court_sports : 'both', perWeek,
    Math.max(0, Math.min(60, Math.round(Number(b.court_advance_days)) || 0)), [60, 90, 120, 180].includes(Number(b.court_max_minutes)) ? Number(b.court_max_minutes) : 90];
}
const PLAN_COLS = 'name, price_cents, interval, pass_days, classes_per_month, signup_fee_cents, description, access, court_sports, court_bookings_per_week, court_advance_days, court_max_minutes';

router.post('/plans', (req, res) => {
  try { run(`INSERT INTO plans (${PLAN_COLS}, gym_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, ...readPlan(req.body), req.gym.id); res.redirect(backWith('/desk/settings/plans', 'ok', 'Plan added.')); }
  catch (e) { res.redirect(backWith('/desk/settings/plans', 'err', e.message)); }
});
router.post('/plans/:id', (req, res) => {
  try { run(`UPDATE plans SET ${PLAN_COLS.split(', ').map(c => `${c}=?`).join(', ')}, active=? WHERE id=? AND gym_id=?`, ...readPlan(req.body), req.body.active ? 1 : 0, Number(req.params.id), req.gym.id); res.redirect(backWith('/desk/settings/plans', 'ok', 'Saved.')); }
  catch (e) { res.redirect(backWith('/desk/settings/plans', 'err', e.message)); }
});

// ---------- staff ----------
router.get('/staff', (req, res) => {
  const staff = all(`SELECT * FROM users WHERE gym_id=? AND role IN ('admin','staff') ORDER BY active DESC, name`, req.gym.id);
  render(req, res, 'Staff', `<h1>Settings</h1>${sub('/desk/settings/staff')}
    <section class="card"><h2>Add a staff member</h2>
      <form method="post" action="/desk/settings/staff" class="plan-form">
        <label>Name <input name="name" required></label><label>Email <input type="email" name="email" required></label>
        <label>Phone <input name="phone" type="tel"></label><label>Job title <input name="title" placeholder="Front desk, Trainer…"></label>
        <label>Access <select name="role"><option value="staff">Staff: members, check-ins, classes</option><option value="admin">Admin: everything, incl. money and settings</option></select></label>
        <button class="btn">Add and email login</button></form></section>
    <section class="card"><table class="table"><thead><tr><th>Name</th><th>Title</th><th>Access</th><th>Colour</th><th></th></tr></thead><tbody>
    ${staff.map(u => `<tr class="${u.active ? '' : 'faded'}"><td><b>${esc(u.name)}</b><div class="muted small">${esc(u.email)}${u.password_hash ? '' : ' · hasn’t signed in yet'}</div></td>
      <td colspan="3"><form method="post" action="/desk/settings/staff/${u.id}" class="row">
        <input name="title" value="${esc(u.title || '')}" placeholder="Title" aria-label="Title">
        <select name="role" aria-label="Access"${u.id === req.user.id ? ' disabled' : ''}><option value="staff"${u.role === 'staff' ? ' selected' : ''}>Staff</option><option value="admin"${u.role === 'admin' ? ' selected' : ''}>Admin</option></select>
        <input type="color" name="color" value="${esc(safeColor(u.color, PALETTE[0]))}" aria-label="Colour on the schedule">
        <button class="btn tiny">Save</button></form></td>
      <td class="row">${u.id !== req.user.id ? `<form method="post" action="/desk/settings/staff/${u.id}/${u.active ? 'deactivate' : 'activate'}"><button class="btn tiny ghost">${u.active ? 'Remove access' : 'Give access back'}</button></form>` : ''}
        ${u.active && !u.password_hash ? `<form method="post" action="/desk/settings/staff/${u.id}/resend"><button class="btn tiny ghost">Resend</button></form>` : ''}</td></tr>`).join('')}
    </tbody></table></section>`);
});

router.post('/staff', async (req, res) => {
  try { await inviteStaff(req, req.gym, req.body); res.redirect(backWith('/desk/settings/staff', 'ok', `Added. A login link was emailed to ${req.body.email}.`)); }
  catch (e) { res.redirect(backWith('/desk/settings/staff', 'err', e.message)); }
});

const staffMember = (req) => one(`SELECT * FROM users WHERE id=? AND gym_id=? AND role IN ('admin','staff')`, Number(req.params.id), req.gym.id);
router.post('/staff/:id', (req, res) => {
  const u = staffMember(req);
  if (u) run('UPDATE users SET title=?, color=?, role=? WHERE id=?', String(req.body.title || '').trim().slice(0, 40) || null, safeColor(req.body.color, u.color), u.id === req.user.id ? u.role : (req.body.role === 'admin' ? 'admin' : 'staff'), u.id);
  res.redirect(backWith('/desk/settings/staff', 'ok', 'Saved.'));
});
router.post('/staff/:id/:act(deactivate|activate)', (req, res) => {
  const u = staffMember(req);
  if (u && u.id !== req.user.id) {
    run('UPDATE users SET active=? WHERE id=?', req.params.act === 'activate' ? 1 : 0, u.id);
    if (req.params.act === 'deactivate') run('DELETE FROM sessions WHERE user_id=?', u.id);
  }
  res.redirect('/desk/settings/staff');
});
router.post('/staff/:id/resend', async (req, res) => {
  const u = staffMember(req);
  if (u) await mailer.send({ to: u.email, fromName: req.gym.name, subject: `Your ${req.gym.name} staff login`, text: `Hi ${u.name.split(' ')[0]},\n\nSet your password here:\n\n${resetLink(req, u.id, 14 * 24)}\n\nThis link works for 14 days.` });
  res.redirect(backWith('/desk/settings/staff', 'ok', 'Login link sent again.'));
});

// ---------- payments (Stripe Connect) ----------
router.get('/payments', (req, res) => {
  const g = req.gym;
  let block;
  if (!stripe) block = '<p>This server has no Stripe key yet, so card and bank payments are <b>simulated</b>: memberships “renew” by themselves on their due date. Everything else works normally. The platform owner switches real payments on.</p>';
  else if (g.stripe_charges_enabled) block = `<p class="ok-text"><b>Stripe is connected.</b> Members pay ${esc(g.name)} directly by card or bank account. Payouts, refunds and disputes are in your own <a href="https://dashboard.stripe.com" target="_blank" rel="noopener">Stripe dashboard</a>.</p>`;
  else block = `<p>Connect your gym’s Stripe account so members can pay by credit card or straight from their bank account (pre-authorized debit). Money goes to your bank, not through us.</p>
    <form method="post" action="/desk/settings/payments/connect"><button class="btn big">${g.stripe_account_id ? 'Continue Stripe setup' : 'Connect with Stripe'}</button></form>`;
  render(req, res, 'Payments', `<h1>Settings</h1>${sub('/desk/settings/payments')}
    <section class="card"><h2>Stripe</h2>${block}<p class="muted small">Mode: ${esc(stripeMode())}</p></section>
    <section class="card"><h2>How members pay</h2><ul>
      <li><b>Credit card:</b> charged automatically each month or year.</li>
      <li><b>Bank account:</b> ${g.currency === 'usd' ? 'ACH debit' : 'pre-authorized debit (PAD)'}; the member agrees to a mandate when they set it up. It takes a few days to clear.</li>
      <li><b>At the desk:</b> cash or your own debit terminal; staff tap “Record payment”.</li>
      <li><b>Complimentary:</b> staff, partners, prizes.</li></ul>
      <p class="muted small">Failed payments email the member and flag them at check-in. Members can update their card, see upcoming payments and cancel in the app.</p></section>`);
});

router.post('/payments/connect', async (req, res, next) => {
  try {
    if (!stripe) return res.redirect(backWith('/desk/settings/payments', 'err', 'Card payments aren’t switched on for this server.'));
    const g = req.gym;
    let acct = g.stripe_account_id;
    if (!acct) {
      const a = await stripe.accounts.create({ type: 'standard', email: g.email || req.user.email, business_profile: { name: g.name }, metadata: { gym_id: String(g.id) } });
      acct = a.id;
      run('UPDATE gyms SET stripe_account_id=? WHERE id=?', acct, g.id);
    }
    const link = await stripe.accountLinks.create({ account: acct, type: 'account_onboarding', refresh_url: `${baseUrl(req)}/desk/settings/payments/return`, return_url: `${baseUrl(req)}/desk/settings/payments/return` });
    res.redirect(303, link.url);
  } catch (e) { next(e); }
});

router.get('/payments/return', async (req, res, next) => {
  try {
    if (stripe && req.gym.stripe_account_id) {
      const a = await stripe.accounts.retrieve(req.gym.stripe_account_id);
      run('UPDATE gyms SET stripe_charges_enabled=? WHERE id=?', a.charges_enabled ? 1 : 0, req.gym.id);
      if (a.charges_enabled) return res.redirect(backWith('/desk/settings/payments', 'ok', 'Stripe connected. Members can now pay by card or bank.'));
    }
    res.redirect(backWith('/desk/settings/payments', 'err', 'Stripe still needs more information. Click “Continue Stripe setup”.'));
  } catch (e) { next(e); }
});

module.exports = router;
