// Landing page, sign in/out, password links, account, the app manifest and the page Stripe returns to.
const express = require('express');
const { one, run } = require('../lib/db');
const auth = require('../lib/auth');
const { render, esc, APP_NAME, safeColor, backWith } = require('../lib/views');
const { resetLink } = require('../lib/accounts');
const mailer = require('../lib/mailer');

const router = express.Router();

const homeFor = (u) => (u.role === 'member' ? '/me' : u.role === 'platform' ? '/platform' : '/desk');

router.get('/', (req, res) => {
  if (req.user) return res.redirect(homeFor(req.user));
  render(req, res, '', `
  <section class="hero">
    <span class="mark xl">Z</span>
    <h1>${esc(APP_NAME)}</h1>
    <p class="lead">Check-ins, memberships, class bookings and staff scheduling for your gym, with an app your members keep on their phone.</p>
    <p><a class="btn big" href="/login">Sign in</a></p>
  </section>
  <section class="features">
    <div class="card"><h2>Scan in</h2><p class="muted">Members scan the QR code on their phone or card. “Hey Sam, have a great workout!” appears with their photo.</p></div>
    <div class="card"><h2>Memberships that pay themselves</h2><p class="muted">Monthly or yearly by credit card or bank account through Stripe, straight to the gym.</p></div>
    <div class="card"><h2>Classes</h2><p class="muted">Spin, HIIT, yoga: members book from the app, waitlists fill themselves.</p></div>
    <div class="card"><h2>Staff schedule</h2><p class="muted">A week at a glance, every shift and every hour.</p></div>
  </section>`);
});

router.get('/login', (req, res) => {
  if (req.user) return res.redirect(homeFor(req.user));
  render(req, res, 'Sign in', `<section class="card narrow">
    <h1>Sign in</h1>
    <form method="post" action="/login" class="stack">
      <input type="hidden" name="next" value="${esc(req.query.next || '')}">
      <label>Email <input type="email" name="email" autocomplete="username" required autofocus></label>
      <label>Password <input type="password" name="password" autocomplete="current-password" required></label>
      <button class="btn big">Sign in</button>
    </form>
    <p class="small"><a href="/forgot">Forgot your password?</a></p>
  </section>`);
});

router.post('/login', (req, res) => {
  const email = String(req.body.email || '').trim();
  if (auth.limited(`login:${req.ip}`, 20, 15 * 60_000) || auth.limited(`login:${email.toLowerCase()}`, 10, 15 * 60_000)) {
    return res.redirect(backWith('/login', 'err', 'Too many tries. Wait 15 minutes and try again.'));
  }
  const u = one('SELECT * FROM users WHERE email=? AND active=1', email);
  if (!u || !auth.verifyPassword(req.body.password, u.password_hash)) return res.redirect(backWith(`/login?next=${encodeURIComponent(req.body.next || '')}`, 'err', 'That email and password don’t match.'));
  auth.startSession(res, u);
  res.redirect(auth.safeNext(req.body.next, homeFor(u)));
});

router.post('/logout', (req, res) => { auth.endSession(req, res); res.redirect('/'); });

router.get('/forgot', (req, res) => render(req, res, 'Forgot password', `<section class="card narrow">
  <h1>Forgot your password?</h1><p class="muted">We’ll email you a link to set a new one.</p>
  <form method="post" class="stack"><label>Email <input type="email" name="email" required autofocus></label><button class="btn">Email me a link</button></form>
</section>`));

router.post('/forgot', async (req, res) => {
  const email = String(req.body.email || '').trim();
  if (!auth.limited(`forgot:${req.ip}`, 5, 15 * 60_000)) {
    const u = one('SELECT * FROM users WHERE email=? AND active=1', email);
    if (u) await mailer.send({ to: u.email, subject: 'Reset your password', text: `Hi ${u.name.split(' ')[0]},\n\nSet a new password here (the link works for 2 hours):\n\n${resetLink(req, u.id, 2)}\n\nIf you didn’t ask for this, ignore this email.` });
  }
  res.redirect(backWith('/login', 'ok', 'If that email has a login, a link is on its way.'));
});

const validReset = (t) => one('SELECT r.*, u.name, u.email FROM password_resets r JOIN users u ON u.id=r.user_id WHERE r.token=? AND r.used=0 AND r.expires_at>? AND u.active=1', t, Date.now());

router.get('/reset/:token', (req, res) => {
  const r = validReset(req.params.token);
  if (!r) return render(req, res, 'Link expired', '<section class="card narrow"><h1>That link has expired</h1><p>Ask the gym to send a new one, or use <a href="/forgot">Forgot password</a>.</p></section>');
  render(req, res, 'Set your password', `<section class="card narrow">
    <h1>Hi ${esc(r.name.split(' ')[0])}</h1><p class="muted">Choose a password for ${esc(r.email)}.</p>
    <form method="post" class="stack">
      <label>New password <input type="password" name="password" minlength="8" autocomplete="new-password" required autofocus></label>
      <button class="btn big">Save and sign in</button>
    </form></section>`);
});

router.post('/reset/:token', (req, res) => {
  const r = validReset(req.params.token);
  if (!r) return res.redirect(req.originalUrl);
  const pw = String(req.body.password || '');
  if (pw.length < 8) return res.redirect(backWith(req.originalUrl, 'err', 'Use at least 8 characters.'));
  run('UPDATE users SET password_hash=? WHERE id=?', auth.hashPassword(pw), r.user_id);
  run('UPDATE password_resets SET used=1 WHERE user_id=?', r.user_id);
  run('DELETE FROM sessions WHERE user_id=?', r.user_id);
  const u = one('SELECT * FROM users WHERE id=?', r.user_id);
  auth.startSession(res, u);
  res.redirect(u.role === 'member' ? '/me/install?welcome=1' : homeFor(u));
});

router.get('/account', auth.requireUser, (req, res) => {
  const u = req.user;
  render(req, res, 'Your account', `<section class="card narrow">
    <h1>Your account</h1>
    <form method="post" class="stack">
      <label>Name <input name="name" value="${esc(u.name)}" required></label>
      <label>Phone <input name="phone" type="tel" value="${esc(u.phone || '')}"></label>
      <p class="muted small">Email: ${esc(u.email)}</p>
      <fieldset class="mini"><legend>Change password (optional)</legend>
        <label>Current password <input type="password" name="current" autocomplete="current-password"></label>
        <label>New password <input type="password" name="password" minlength="8" autocomplete="new-password"></label>
      </fieldset>
      <button class="btn">Save</button>
    </form>
    <form method="post" action="/logout"><button class="btn ghost full">Sign out</button></form>
  </section>`);
});

router.post('/account', auth.requireUser, (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.redirect(backWith('/account', 'err', 'Enter your name.'));
  run('UPDATE users SET name=?, phone=? WHERE id=?', name, String(req.body.phone || '').trim() || null, req.user.id);
  if (req.body.password) {
    if (!auth.verifyPassword(req.body.current, req.user.password_hash)) return res.redirect(backWith('/account', 'err', 'Your current password isn’t right.'));
    if (String(req.body.password).length < 8) return res.redirect(backWith('/account', 'err', 'Use at least 8 characters.'));
    run('UPDATE users SET password_hash=? WHERE id=?', auth.hashPassword(req.body.password), req.user.id);
    run('DELETE FROM sessions WHERE user_id=? AND token<>?', req.user.id, req.sessionToken);
  }
  res.redirect(backWith('/account', 'ok', 'Saved.'));
});

// The installable app takes the gym's name and colour once a member is signed in.
router.get('/manifest.webmanifest', (req, res) => {
  const g = req.gym;
  const icons = [
    { src: '/static/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/static/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/static/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ];
  res.type('application/manifest+json').setHeader('Cache-Control', 'no-cache');
  res.send(JSON.stringify({
    id: '/', name: g ? g.name : APP_NAME, short_name: (g ? g.name : APP_NAME).slice(0, 14),
    description: 'Book classes, check your membership and scan in.',
    start_url: req.user?.role === 'member' || !req.user ? '/me?source=app' : '/?source=app', scope: '/', display: 'standalone',
    background_color: '#f4f5f7', theme_color: safeColor(g?.color), icons,
  }));
});

// Where Stripe sends people after paying. It may be the gym's tablet, so it shows nothing private.
router.get('/pay/done', (req, res) => {
  const ms = one('SELECT ms.status, g.name gym, p.name plan FROM memberships ms JOIN gyms g ON g.id=ms.gym_id JOIN plans p ON p.id=ms.plan_id WHERE ms.id=?', Number(req.query.m));
  if (!ms) return res.redirect('/');
  const canceled = req.query.canceled;
  render(req, res, 'Payment', `<section class="card narrow center">
    <h1>${canceled ? 'Payment not finished' : 'You’re all set!'}</h1>
    <p>${canceled ? `The ${esc(ms.plan)} membership at ${esc(ms.gym)} isn’t paid yet. The front desk can send you a new link.` : `Thanks! Your ${esc(ms.plan)} membership at ${esc(ms.gym)} is set up. Bank payments can take a few days to clear; you can come in meanwhile.`}</p>
    ${req.user && req.user.role !== 'member' ? '<p><a class="btn" href="/desk/members">Back to members</a></p>' : '<p><a class="btn" href="/me">Open the app</a></p>'}
  </section>`);
});

module.exports = router;
