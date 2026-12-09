const fs = require('node:fs');
const path = require('node:path');
if (fs.existsSync(path.join(__dirname, '.env'))) process.loadEnvFile(path.join(__dirname, '.env'));

const express = require('express');
const { one, all } = require('./lib/db');
const auth = require('./lib/auth');
const G = require('./lib/gyms');
const C = require('./lib/classes');
const { render, APP_NAME } = require('./lib/views');
const { filePath } = require('./lib/uploads');
const { kioskFromReq } = require('./routes/kiosk');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  // The camera is for member photos at the desk and scanning cards at the kiosk.
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  next();
});

// Stripe needs the raw body to verify its signature, so webhooks mount before the body parsers.
app.use('/webhooks', require('./routes/webhooks'));

// Photos and signatures arrive as data: URLs (shrunk in the browser first).
app.use(express.urlencoded({ extended: true, limit: '8mb' }));
app.use(express.json({ limit: '8mb' }));
app.use('/static', express.static(path.join(__dirname, 'public'), { maxAge: 0 }));
// The service worker must come from the site root so it covers every page (it makes the app installable).
app.get('/sw.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'sw.js'));
});
app.get('/healthz', (req, res) => res.send('ok'));

app.use(auth.loadUser);
app.use(auth.sameOrigin);
app.use(G.loadGym);

// Member photos, logos and waiver signatures: staff of that gym, the member themself, or that gym's kiosk.
app.get('/uploads/:gym/:file', (req, res) => {
  const gymId = Number(req.params.gym);
  const file = req.params.file;
  let ok = req.user?.role === 'platform' || (req.gym?.id === gymId && G.isStaff(req));
  if (!ok) {
    const g = one('SELECT logo_file FROM gyms WHERE id=?', gymId);
    if (g?.logo_file === file) ok = true; // logos aren't private
  }
  if (!ok && req.member && req.gym.id === gymId) ok = req.member.photo_file === file;
  if (!ok) { const k = kioskFromReq(req); ok = k && k.gym_id === gymId && Boolean(one('SELECT 1 FROM members WHERE gym_id=? AND photo_file=?', gymId, file)); }
  const p = ok && filePath(gymId, file);
  if (!p) return res.status(404).end();
  res.setHeader('Cache-Control', 'private, max-age=604800');
  res.sendFile(p);
});

app.use('/', require('./routes/public'));
app.use('/kiosk', require('./routes/kiosk').router);
app.use('/platform', require('./routes/platform'));
app.use('/desk', G.requireStaff, require('./routes/desk'));
app.use('/desk/members', G.requireStaff, require('./routes/members'));
app.use('/desk/classes', G.requireStaff, require('./routes/classes'));
app.use('/desk/schedule', G.requireStaff, require('./routes/schedule'));
app.use('/desk/courts', G.requireStaff, require('./routes/courts'));
app.use('/desk/settings', G.requireAdmin, require('./routes/settings'));
app.use('/desk/reports', G.requireAdmin, require('./routes/reports'));
app.use('/me', require('./routes/me'));

app.use((req, res) => render(req, res, 'Not found', '<section class="card narrow"><h1>Page not found</h1><p><a href="/">Go home</a></p></section>', { status: 404 }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error(err);
  if (err.type === 'entity.too.large') return res.status(413).send('That upload is too big.');
  const msg = err.type === 'StripeInvalidRequestError' || err.raw ? `Stripe said: ${err.message}` : 'Something went wrong. Please try again.';
  if (auth.wantsJson(req)) return res.status(500).json({ error: msg });
  render(req, res, 'Error', `<section class="card narrow"><h1>Something went wrong</h1><p>${require('./lib/views').esc(msg)}</p></section>`, { status: 500 });
});

// Hourly housekeeping: memberships (ends, freezes, simulated renewals), class sessions ahead, no-shows.
function housekeeping() {
  for (const gym of all('SELECT * FROM gyms WHERE active=1')) {
    try { G.sweepGym(gym); C.generate(gym); C.markNoShows(gym); } catch (e) { console.error('[housekeeping]', gym.id, e); }
  }
}

// Every 5 minutes: court holds that lapsed, courts nobody checked in for, waitlist offers.
function courtSweep() {
  for (const gym of all('SELECT g.* FROM gyms g WHERE g.active=1 AND EXISTS (SELECT 1 FROM courts c WHERE c.gym_id=g.id)')) {
    try { require('./lib/courts').sweep(gym); } catch (e) { console.error('[courts]', gym.id, e); }
  }
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3600;
  app.listen(PORT, () => console.log(`${APP_NAME} listening on http://localhost:${PORT}`));
  housekeeping();
  setInterval(housekeeping, 3600_000).unref();
  courtSweep();
  setInterval(courtSweep, 300_000).unref();
  require('./lib/cloud-backup').startSchedule();
}

module.exports = app;
