// Password hashing (scrypt), cookie sessions stored in SQLite, a same-origin check for posts, and a small
// in-memory rate limiter. Gym roles live in lib/gyms.js.
const crypto = require('node:crypto');
const { one, run } = require('./db');

const COOKIE = 'zg_session';
const SESSION_DAYS = 60; // members stay signed in on their phones

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
}

function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const a = crypto.scryptSync(String(pw), salt, 64);
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const token = () => crypto.randomBytes(24).toString('hex');

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore a malformed cookie */ } }
  }
  return out;
}

function setCookie(res, name, value, maxAgeSec) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  const prev = res.getHeader('Set-Cookie');
  const c = `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secure}`;
  res.setHeader('Set-Cookie', prev ? [].concat(prev, c) : c);
}

function startSession(res, user) {
  const t = crypto.randomBytes(32).toString('hex');
  const ms = SESSION_DAYS * 864e5;
  run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)', t, user.id, Date.now() + ms);
  setCookie(res, COOKIE, t, Math.round(ms / 1000));
}

function endSession(req, res) {
  const t = parseCookies(req)[COOKIE];
  if (t) run('DELETE FROM sessions WHERE token=?', t);
  setCookie(res, COOKIE, '', 0);
}

function loadUser(req, res, next) {
  const t = parseCookies(req)[COOKIE];
  if (t) {
    const u = one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>? AND u.active=1', t, Date.now());
    if (u) { req.user = u; req.sessionToken = t; }
  }
  next();
}

// Blocks cross-site form posts: SameSite=Lax covers most of this, the Origin check covers the rest.
function sameOrigin(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin) {
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    try { if (new URL(req.headers.origin).host !== host) return res.status(403).send('Bad origin'); }
    catch { return res.status(403).send('Bad origin'); }
  }
  next();
}

const wantsJson = (req) => req.xhr || (req.get('accept') || '').includes('application/json') || req.is('application/json');

function requireUser(req, res, next) {
  if (req.user) return next();
  if (wantsJson(req)) return res.status(401).json({ error: 'Please sign in again.' });
  res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
}

function requirePlatform(req, res, next) {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  if (req.user.role !== 'platform') return res.status(404).send('Not found');
  next();
}

// Fixed-window limiter per key; resets on restart, which is fine for slowing down guessing.
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const h = hits.get(key);
  if (!h || h.resetAt < now) { hits.set(key, { n: 1, resetAt: now + windowMs }); return false; }
  h.n += 1;
  return h.n > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, h] of hits) if (h.resetAt < now) hits.delete(k);
  run('DELETE FROM sessions WHERE expires_at < ?', now);
  run('DELETE FROM password_resets WHERE expires_at < ?', now);
}, 3600_000).unref();

const safeNext = (next, fallback = '/') => {
  const n = String(next || '');
  return n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/\\') ? n : fallback;
};

module.exports = {
  hashPassword, verifyPassword, token, startSession, endSession, loadUser, sameOrigin, requireUser, requirePlatform,
  limited, safeNext, wantsJson, parseCookies,
};
