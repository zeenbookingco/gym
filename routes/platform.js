// The platform owner's page: add gyms (and their first admin), open any gym's desk to help, set the platform fee,
// see emails that couldn't be sent, and the offsite backup.
const express = require('express');
const { one, all, run, getSetting, setSetting } = require('../lib/db');
const auth = require('../lib/auth');
const { inviteStaff } = require('../lib/accounts');
const { stripeMode } = require('../lib/stripe');
const mailer = require('../lib/mailer');
const backup = require('../lib/cloud-backup');
const { render, esc, backWith } = require('../lib/views');
const { prettyStamp } = require('../lib/time');

const router = express.Router();
router.use(auth.requirePlatform);

router.get('/', (req, res) => {
  const gyms = all(`SELECT g.*, (SELECT COUNT(*) FROM members m WHERE m.gym_id=g.id AND m.active=1) members,
    (SELECT COUNT(*) FROM memberships ms WHERE ms.gym_id=g.id AND ms.status IN ('active','past_due')) paying FROM gyms g ORDER BY g.name`);
  const out = all('SELECT * FROM outbox ORDER BY id DESC LIMIT 25');
  const b = { configured: backup.isConfigured(), ...backup.readStatus() };
  render(req, res, 'Platform', `<h1>Zeen Gym platform</h1>
  <div class="stats"><div class="card"><span class="muted small">Gyms</span><b>${gyms.length}</b></div>
    <div class="card"><span class="muted small">Stripe</span><b class="small-b">${esc(stripeMode())}</b></div>
    <div class="card"><span class="muted small">Email</span><b class="small-b">${mailer.isEnabled() ? 'HonkIO on' : 'Not set up (outbox only)'}</b></div></div>
  <section class="card"><h2>Gyms</h2>
    <table class="table"><thead><tr><th>Gym</th><th>Members</th><th>Paying</th><th>Stripe</th><th></th></tr></thead><tbody>
    ${gyms.map(g => `<tr><td><b>${esc(g.name)}</b><div class="muted small">${esc(g.timezone)}${g.active ? '' : ' · switched off'}</div></td><td>${g.members}</td><td>${g.paying}</td><td>${g.stripe_charges_enabled ? 'Connected' : g.stripe_account_id ? 'Started' : '–'}</td>
      <td class="row"><form method="post" action="/platform/open/${g.id}"><button class="btn tiny">Open desk</button></form>
        <form method="post" action="/platform/gym/${g.id}/${g.active ? 'off' : 'on'}" ${g.active ? 'data-confirm="Switch this gym off? Nobody there can sign in until you switch it back on."' : ''}><button class="btn tiny ghost">${g.active ? 'Switch off' : 'Switch on'}</button></form></td></tr>`).join('') || '<tr><td colspan="5" class="muted">No gyms yet.</td></tr>'}
    </tbody></table></section>
  <section class="card"><h2>Add a gym</h2>
    <form method="post" action="/platform/gyms" class="plan-form">
      <label>Gym name <input name="name" required></label>
      <label>Admin’s name <input name="admin_name" required></label>
      <label>Admin’s email <input type="email" name="admin_email" required></label>
      <label>Time zone <input name="timezone" value="America/Vancouver"></label>
      <button class="btn">Create gym and email the admin</button></form></section>
  <section class="card"><h2>Platform fee</h2>
    <form method="post" action="/platform/fee" class="row"><label class="grow">Percent of each membership payment kept by Zeen Gym (Stripe application fee) <input type="number" step="0.1" min="0" max="20" name="fee" value="${esc(getSetting('app_fee_percent', '0'))}"></label><button class="btn">Save</button></form>
    <p class="muted small">Applies to new memberships. 0 = no fee (bill gyms separately).</p></section>
  <section class="card"><h2>Offsite backup</h2>
    ${b ? `<p>${b.configured ? `Last success: ${esc(b.lastSuccessAt || 'never')}${b.lastError ? ` · <span class="neg">Last error: ${esc(b.lastError)}</span>` : ''}` : 'Not set up (BACKUP_S3_* variables).'}</p>` : ''}
    <form method="post" action="/platform/backup"><button class="btn ghost">Back up now</button></form></section>
  <section class="card"><h2>Outbox</h2><p class="muted small">Every email the app sends. Without HonkIO keys nothing is delivered, so invite links can be copied from here while testing.</p>
    <ul class="list">${out.map(o => `<li><details class="grow"><summary><b>${esc(o.subject)}</b> → ${esc(o.to_email)} <span class="tag">${esc(o.status)}</span> <span class="muted small">${esc(prettyStamp(o.created_at, 'America/Vancouver'))}</span></summary><pre class="pre">${esc(o.body)}</pre></details></li>`).join('') || '<li class="muted">Empty.</li>'}</ul></section>`);
});

router.post('/gyms', async (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.redirect(backWith('/platform', 'err', 'Enter the gym name.'));
  if (one('SELECT 1 FROM users WHERE email=?', req.body.admin_email)) return res.redirect(backWith('/platform', 'err', 'That admin email already has a login.'));
  let tz = String(req.body.timezone || '').trim() || 'America/Vancouver';
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { tz = 'America/Vancouver'; }
  const id = run('INSERT INTO gyms (name, timezone, email) VALUES (?,?,?)', name, tz, req.body.admin_email).lastInsertRowid;
  const gym = one('SELECT * FROM gyms WHERE id=?', id);
  try { await inviteStaff(req, gym, { name: req.body.admin_name, email: req.body.admin_email, role: 'admin', title: 'Owner' }); }
  catch (e) { return res.redirect(backWith('/platform', 'err', e.message)); }
  res.redirect(backWith('/platform', 'ok', `${name} created. The admin’s login link was emailed (also in the Outbox).`));
});

router.post('/open/:id', (req, res) => {
  const g = one('SELECT id FROM gyms WHERE id=?', Number(req.params.id));
  if (!g) return res.redirect('/platform');
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `zg_gym=${g.id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200${secure}`);
  res.redirect('/desk');
});

router.post('/gym/:id/:act(on|off)', (req, res) => {
  run('UPDATE gyms SET active=? WHERE id=?', req.params.act === 'on' ? 1 : 0, Number(req.params.id));
  res.redirect('/platform');
});

router.post('/fee', (req, res) => {
  const f = Math.max(0, Math.min(20, Number(req.body.fee) || 0));
  setSetting('app_fee_percent', f);
  res.redirect(backWith('/platform', 'ok', 'Fee saved.'));
});

router.post('/backup', async (req, res) => {
  try { await backup.runBackup(); res.redirect(backWith('/platform', 'ok', 'Backup uploaded.')); }
  catch (e) { res.redirect(backWith('/platform', 'err', e.message)); }
});

module.exports = router;
