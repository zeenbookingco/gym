// Tiny HTML helpers: every page is a template literal wrapped in layout(). Three looks share one stylesheet:
// the staff desk (tabs across the top), the member app (phone first, tabs along the bottom) and the kiosk (bare).
const APP_NAME = process.env.APP_NAME || 'Zeen Gym';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (cents, currency = 'cad') => new Intl.NumberFormat('en-CA', { style: 'currency', currency: String(currency || 'cad').toUpperCase() }).format((cents || 0) / 100);
const toCents = (s) => { const n = Number(String(s ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) ? Math.round(n * 100) : NaN; };
const jsonForScript = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
const backWith = (url, kind, msg) => `${url}${url.includes('?') ? '&' : '?'}${kind}=${encodeURIComponent(msg)}`;
const safeColor = (c, d = '#d9480f') => (/^#[0-9a-f]{6}$/i.test(String(c || '')) ? c : d);
const richText = (s) => esc(s).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>').replace(/\n/g, '<br>');
const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();

const icon = (d, size = 22) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const ICONS = {
  home: 'M3 11l9-7 9 7v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z',
  today: 'M9 11l3 3 8-8M20 12v7a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1h11',
  members: 'M16 19v-1a4 4 0 00-4-4H7a4 4 0 00-4 4v1M9.5 10a3 3 0 100-6 3 3 0 000 6zM21 19v-1a4 4 0 00-3-3.9M15.5 4.1a3 3 0 010 5.8',
  classes: 'M6 7h12M4 12h16M7 17h10M3 4h18v16H3z',
  schedule: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  reports: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-2.8 1.2V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-2.9-1.2l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00-1.2-2.9H3a2 2 0 110-4h.1a1.7 1.7 0 001.2-2.9l-.1-.1a2 2 0 112.8-2.8l.1.1A1.7 1.7 0 0010 3.1V3a2 2 0 114 0v.1a1.7 1.7 0 002.9 1.2l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 001.2 2.9H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z',
  card: 'M3 6h18v12H3zM7 10h4M7 14h7M15 10h2',
  pay: 'M3 6h18v12H3zM3 10h18M7 15h3',
  profile: 'M20 21v-1a5 5 0 00-5-5H9a5 5 0 00-5 5v1M12 11a4 4 0 100-8 4 4 0 000 8z',
  kiosk: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2M18 14h2v2M14 18h2v2M18 18h2v2',
  medical: 'M10 3h4v7h7v4h-7v7h-4v-7H3v-4h7z',
  court: 'M3 5h18v14H3zM12 5v14M3 9h4v6H3M21 9h-4v6h4',
};

function avatar(gymId, file, name, cls = 'avatar') {
  if (file) return `<img class="${cls}" src="/uploads/${gymId}/${esc(file)}" alt="" loading="lazy">`;
  return `<span class="${cls} ph" aria-hidden="true">${esc(initials(name))}</span>`;
}

function deskNav(req, path) {
  const tabs = [
    ['/desk', 'Today', 'today', path === '/desk'],
    ['/desk/members', 'Members', 'members', path.startsWith('/desk/members')],
    ['/desk/classes', 'Classes', 'classes', path.startsWith('/desk/classes')],
    ['/desk/schedule', 'Staff schedule', 'schedule', path.startsWith('/desk/schedule')],
  ];
  if (req.gym && require('./db').one('SELECT 1 FROM courts WHERE gym_id=? AND active=1', req.gym.id)) tabs.splice(3, 0, ['/desk/courts', 'Courts', 'court', path.startsWith('/desk/courts')]);
  if (req.user.role === 'admin') {
    tabs.push(['/desk/reports', 'Reports', 'reports', path.startsWith('/desk/reports')]);
    tabs.push(['/desk/settings', 'Settings', 'settings', path.startsWith('/desk/settings')]);
  }
  return `<nav class="tabs desk-tabs" aria-label="Staff">${tabs.map(([href, label, ic, on]) =>
    `<a href="${href}"${on ? ' class="on" aria-current="page"' : ''}>${icon(ICONS[ic])}<span>${label}</span></a>`).join('')}</nav>`;
}

function appNav(req, path) {
  const ms = req.member && require('./gyms').currentMembership(req.member.id);
  const courts = ms && (ms.access === 'court' || ms.access === 'both');
  const tabs = [
    ['/me', 'Home', 'card', path === '/me'],
    ...(ms && ms.access === 'court' ? [] : [['/me/classes', 'Classes', 'classes', path.startsWith('/me/classes')]]),
    ...(courts ? [['/me/courts', 'Courts', 'court', path.startsWith('/me/courts')]] : []),
    ['/me/payments', 'Payments', 'pay', path.startsWith('/me/payments')],
    ['/me/profile', 'Profile', 'profile', path.startsWith('/me/profile')],
  ];
  return `<nav class="tabs app-tabs" aria-label="Member">${tabs.map(([href, label, ic, on]) =>
    `<a href="${href}"${on ? ' class="on" aria-current="page"' : ''}>${icon(ICONS[ic])}<span>${label}</span></a>`).join('')}</nav>`;
}

function header(req) {
  const u = req.user, g = req.gym;
  const home = !u ? '/' : u.role === 'member' ? '/me' : u.role === 'platform' ? '/platform' : '/desk';
  const brand = g
    ? `<a class="brand" href="${home}">${g.logo_file ? `<img src="/uploads/${g.id}/${esc(g.logo_file)}" alt="">` : `<span class="mark">${esc(initials(g.name))}</span>`}<span>${esc(g.name)}</span></a>`
    : `<a class="brand" href="${home}"><span class="mark">Z</span><span>${esc(APP_NAME)}</span></a>`;
  const staff = u && (u.role === 'admin' || u.role === 'staff');
  return `<header class="top">${brand}
    ${u ? `<div class="top-right">
      ${staff ? `<a href="/kiosk" class="small kiosk-link" title="Open the check-in kiosk">${icon(ICONS.kiosk, 18)}<span>Kiosk</span></a>` : ''}
      ${u.role === 'platform' && g ? '<a href="/platform" class="small">Platform</a>' : ''}
      <a href="/account" class="who" title="${esc(u.name)}: your account">${esc(initials(u.name))}</a>
    </div>` : '<div class="top-right"><a href="/login">Sign in</a></div>'}
  </header>`;
}

function layout(req, { title, body, path = '', flash, scripts = [], area = '' }) {
  const g = req.gym;
  const color = safeColor(g?.color);
  const nav = area === 'desk' ? deskNav(req, path) : area === 'app' ? appNav(req, path) : '';
  return `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="${esc(color)}">
<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials"><link rel="icon" href="/static/icon.svg">
<link rel="apple-touch-icon" href="/static/apple-touch-icon.png">
<meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${esc(g?.name || APP_NAME)}"><meta name="apple-mobile-web-app-status-bar-style" content="default">
<title>${esc(title ? `${title} · ` : '')}${esc(g ? g.name : APP_NAME)}</title>
<link rel="stylesheet" href="/static/style.css">
</head><body class="area-${esc(area || 'plain')}" style="--accent:${esc(color)}"${g ? ` data-gym="${g.id}" data-currency="${esc(g.currency)}"` : ''}${req.user ? ` data-user="${req.user.id}" data-role="${esc(req.user.role)}"` : ''}>
${area === 'kiosk' ? '' : header(req)}
${nav}
<main>${flash ? `<div class="flash ${esc(flash.type)}" role="status">${esc(flash.msg)}</div>` : ''}${body}</main>
<script src="/static/app.js"></script>
${scripts.map(s => `<script src="/static/${s}"></script>`).join('')}
</body></html>`;
}

function render(req, res, title, body, { status = 200, scripts = [], area } = {}) {
  const flash = req.query.ok ? { type: 'ok', msg: req.query.ok } : req.query.err ? { type: 'err', msg: req.query.err } : null;
  const role = req.user?.role;
  const a = area ?? (role === 'member' ? 'app' : (role === 'admin' || role === 'staff') ? 'desk' : '');
  res.status(status).send(layout(req, { title, body, path: req.originalUrl.split('?')[0], flash, scripts, area: a }));
}

const options = (rows, selected, blank) =>
  (blank !== undefined ? `<option value="">${esc(blank)}</option>` : '') +
  rows.map(r => `<option value="${esc(r.id)}"${String(r.id) === String(selected ?? '') ? ' selected' : ''}>${esc(r.name)}</option>`).join('');

const checked = (b) => (b ? ' checked' : '');

module.exports = { APP_NAME, esc, money, toCents, jsonForScript, backWith, safeColor, richText, icon, ICONS, initials, avatar, render, options, checked };
