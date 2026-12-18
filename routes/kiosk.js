// The check-in kiosk: a tablet by the door. Staff turn a device into a kiosk once; it then holds a kiosk token
// (not a staff login, so members can't wander into the desk from it). Members scan the QR code in their app or on
// their card with the tablet camera, or with a USB/Bluetooth scanner, and get greeted by name with their photo.
const crypto = require('node:crypto');
const express = require('express');
const { one, all, run } = require('../lib/db');
const auth = require('../lib/auth');
const G = require('../lib/gyms');
const { checkIn } = require('../lib/checkin');
const { normalizeCode } = require('../lib/codes');
const { render, esc, backWith, jsonForScript } = require('../lib/views');
const { today } = require('../lib/time');

const router = express.Router();
const COOKIE = 'zg_kiosk';

function kioskFromReq(req) {
  const t = auth.parseCookies(req)[COOKIE];
  if (!t) return null;
  return one('SELECT k.*, g.name gym_name FROM kiosks k JOIN gyms g ON g.id=k.gym_id WHERE k.token=? AND k.revoked=0 AND g.active=1', t) || null;
}

function setKioskCookie(res, value, maxAge) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  const prev = res.getHeader('Set-Cookie');
  const c = `${COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
  res.setHeader('Set-Cookie', prev ? [].concat(prev, c) : c);
}

router.get('/', (req, res) => {
  const k = kioskFromReq(req);
  if (k) return kioskPage(req, res, k);
  if (!G.isStaff(req)) return res.redirect('/login?next=/kiosk');
  const kiosks = all('SELECT * FROM kiosks WHERE gym_id=? AND revoked=0 ORDER BY id', req.gym.id);
  render(req, res, 'Check-in kiosk', `<section class="card narrow">
    <h1>Set up a check-in kiosk</h1>
    <p>Do this on the tablet that will sit by the door. Members scan the QR code in their app or on their card with its camera, or with a plugged-in barcode scanner.</p>
    <p class="muted small">Setting it up signs you out on this device, so members can’t reach the staff pages from it. To leave kiosk mode later, tap the small “Staff” button in the corner and sign in.</p>
    <form method="post" action="/kiosk/setup" class="stack">
      <label>Name for this kiosk <input name="name" value="Front door" required></label>
      <button class="btn big">Turn this device into a kiosk</button>
    </form>
    ${kiosks.length ? `<h2>Kiosks</h2><ul class="list">${kiosks.map(x => `<li><span class="grow">${esc(x.name)} <span class="muted small">last used ${esc(x.last_seen || 'never')}</span></span>
      <form method="post" action="/kiosk/${x.id}/revoke" data-confirm="Switch off this kiosk? It will need setting up again."><button class="btn tiny ghost">Switch off</button></form></li>`).join('')}</ul>` : ''}
  </section>`);
});

router.post('/setup', (req, res) => {
  if (!G.isStaff(req)) return res.redirect('/login?next=/kiosk');
  const token = crypto.randomBytes(32).toString('hex');
  run('INSERT INTO kiosks (gym_id, token, name, created_by) VALUES (?,?,?,?)', req.gym.id, token, String(req.body.name || 'Kiosk').slice(0, 60), req.user.id);
  if (req.user.role !== 'platform') auth.endSession(req, res);
  setKioskCookie(res, token, 400 * 86400);
  res.redirect('/kiosk');
});

router.post('/:id/revoke', G.requireStaff, (req, res) => {
  run('UPDATE kiosks SET revoked=1 WHERE id=? AND gym_id=?', Number(req.params.id), req.gym.id);
  res.redirect(backWith('/kiosk', 'ok', 'Kiosk switched off.'));
});

// Leaving kiosk mode needs a staff sign-in.
router.get('/exit', (req, res) => {
  if (!G.isStaff(req)) return res.redirect('/login?next=/kiosk/exit');
  setKioskCookie(res, '', 0);
  res.redirect(backWith('/desk', 'ok', 'This device is no longer a kiosk.'));
});

router.post('/scan', (req, res) => {
  const k = kioskFromReq(req);
  if (!k) return res.status(401).json({ error: 'This kiosk has been switched off. Ask staff to set it up again.' });
  if (auth.limited(`kiosk:${k.id}`, 120, 60_000)) return res.status(429).json({ error: 'Slow down a moment.' });
  run(`UPDATE kiosks SET last_seen=datetime('now') WHERE id=?`, k.id);
  const gym = one('SELECT * FROM gyms WHERE id=?', k.gym_id);
  const code = normalizeCode(req.body.code);
  const member = code && one('SELECT * FROM members WHERE gym_id=? AND code=?', gym.id, code);
  if (!member) return res.json({ level: 'unknown', message: 'We don’t recognise that code. Please see the front desk.' });
  res.json(checkIn(gym, member, { method: 'kiosk' }));
});

// Clock, announcements and how busy it is, refreshed every minute.
router.get('/info', (req, res) => {
  const k = kioskFromReq(req);
  if (!k) return res.status(401).json({});
  res.json(kioskInfo(one('SELECT * FROM gyms WHERE id=?', k.gym_id)));
});

function kioskInfo(gym) {
  const d = today(gym.timezone);
  return {
    announcements: all('SELECT body FROM announcements WHERE gym_id=? AND (until IS NULL OR until>=?) ORDER BY id DESC LIMIT 3', gym.id, d).map(a => a.body),
    inNow: one(`SELECT COUNT(DISTINCT member_id) n FROM checkins WHERE gym_id=? AND allowed=1 AND at > datetime('now','-90 minutes')`, gym.id).n,
    today: one(`SELECT COUNT(DISTINCT member_id) n FROM checkins WHERE gym_id=? AND allowed=1 AND substr(local_at,1,10)=?`, gym.id, d).n,
  };
}

function kioskPage(req, res, k) {
  const gym = one('SELECT * FROM gyms WHERE id=?', k.gym_id);
  req.gym = gym;
  render(req, res, 'Check in', `
  <div class="kiosk" id="kiosk" data-tz="${esc(gym.timezone)}">
    <section class="k-sleep" id="k-sleep">
      <div class="k-sleep-clock"><div class="k-digits"><span id="k-time">--:--</span><small id="k-ampm"></small></div><div class="k-date" id="k-date"></div></div>
      <div class="k-sleep-btn"><button type="button" id="k-wake">Press me to scan in</button></div>
      <a href="/kiosk/exit" class="k-staff k-staff-corner">Staff</a>
    </section>
    <header class="k-top">
      <div class="k-brand">${gym.logo_file ? `<img src="/uploads/${gym.id}/${esc(gym.logo_file)}" alt="">` : ''}<span>${esc(gym.name)}</span></div>
      <div class="k-clock" id="k-clock"></div>
    </header>
    <section class="k-idle" id="k-idle">
      <h1>Welcome!</h1>
      <p class="k-lead">Hold your code up to the camera</p>
      <div class="k-cam-wrap" id="k-cam-wrap" hidden><video id="k-video" playsinline muted></video><div class="k-frame"></div></div>
      <p class="k-cam-msg" id="k-cam-msg" hidden></p>
      <div class="row center-row">
        <button class="btn big ghost" id="k-type-btn" type="button">Type my code</button>
        <button class="btn big ghost" id="k-back" type="button">Back</button>
      </div>
      <form id="k-type" class="k-type" hidden autocomplete="off"><input id="k-type-input" placeholder="Code on your card, e.g. ZGAB23CD45" autocapitalize="characters"><button class="btn big">Check in</button></form>
      <p class="k-hint">Open the gym app on your phone, or use your card.</p>
      <ul class="k-ann" id="k-ann"></ul>
    </section>
    <section class="k-result" id="k-result" hidden aria-live="assertive">
      <div class="k-photo" id="k-photo"></div>
      <h1 id="k-msg"></h1>
      <ul id="k-extras" class="k-extras"></ul>
    </section>
    <footer class="k-foot"><span id="k-busy"></span><a href="/kiosk/exit" class="k-staff">Staff</a></footer>
    <input id="k-wedge" class="k-wedge" aria-hidden="true" tabindex="-1" autocomplete="off">
  </div>
  <script>window.KIOSK = ${jsonForScript({ info: kioskInfo(gym) })};</script>`, { area: 'kiosk', scripts: ['vendor/jsQR.js', 'kiosk.js'] });
}

module.exports = { router, kioskFromReq };
