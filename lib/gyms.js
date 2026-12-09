// Who can do what, and the membership rules every page shares: whether someone may come in, what they pay next,
// and how many classes their plan still allows this month.
const { one, all, run, tx } = require('./db');
const { today, addDays } = require('./time');
const { wantsJson, parseCookies } = require('./auth');

// ---------- loading the gym and checking roles ----------
// Platform owners can open any gym's desk to help out; the chosen gym rides in a cookie.
function loadGym(req, res, next) {
  const u = req.user;
  if (u?.gym_id) req.gym = one('SELECT * FROM gyms WHERE id=? AND active=1', u.gym_id) || null;
  else if (u?.role === 'platform') {
    const id = Number(parseCookies(req).zg_gym);
    if (id) req.gym = one('SELECT * FROM gyms WHERE id=?', id) || null;
  }
  if (req.gym && u?.role === 'member') req.member = one('SELECT * FROM members WHERE gym_id=? AND user_id=? AND active=1', req.gym.id, u.id) || null;
  next();
}

const isStaff = (req) => Boolean(req.gym && req.user && (['admin', 'staff'].includes(req.user.role) || req.user.role === 'platform'));
const isAdmin = (req) => Boolean(req.gym && req.user && (req.user.role === 'admin' || req.user.role === 'platform'));

function deny(req, res, msg = 'That page is for gym staff.') {
  if (!req.user) return wantsJson(req) ? res.status(401).json({ error: 'Please sign in again.' }) : res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  return wantsJson(req) ? res.status(403).json({ error: msg }) : res.status(403).send(msg);
}
const requireStaff = (req, res, next) => (isStaff(req) ? next() : deny(req, res));
const requireAdmin = (req, res, next) => (isAdmin(req) ? next() : deny(req, res, 'That page is for the gym’s admin.'));
const requireMember = (req, res, next) => (req.member ? next() : deny(req, res, 'That page is for members.'));

// ---------- dates ----------
function addMonths(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}
// Last day covered by one payment that starts on `from`.
function periodEnd(plan, from) {
  if (plan.interval === 'once') return addDays(from, Math.max(1, plan.pass_days || 1) - 1);
  return addDays(addMonths(from, plan.interval === 'year' ? 12 : 1), -1);
}
const monthlyEquivalent = (price, interval) => (interval === 'year' ? Math.round(price / 12) : interval === 'once' ? 0 : price);

// ---------- memberships ----------
const ACCESS_LABEL = { gym: 'Gym', court: 'Courts', both: 'Gym + courts' };
const hasCourts = (ms) => Boolean(ms && (ms.access === 'court' || ms.access === 'both'));
const hasGym = (ms) => Boolean(ms && ms.access !== 'court');
const STATUS_LABEL = { pending: 'Waiting for payment', active: 'Active', past_due: 'Payment failed', frozen: 'Frozen', canceled: 'Cancelled', ended: 'Ended' };
const METHOD_LABEL = { card: 'Credit card', bank: 'Bank account (pre-authorized debit)', cash: 'Paid at the desk', comp: 'Complimentary', sim: 'Card (simulated, no Stripe key)' };

// The membership that matters now: anything not ended, newest first.
const currentMembership = (memberId) => one(`SELECT ms.*, p.name plan_name, p.interval, p.classes_per_month, p.pass_days, p.access,
  p.court_sports, p.court_bookings_per_week, p.court_advance_days, p.court_max_minutes
  FROM memberships ms JOIN plans p ON p.id=ms.plan_id WHERE ms.member_id=? AND ms.status<>'ended'
  ORDER BY CASE ms.status WHEN 'active' THEN 0 WHEN 'past_due' THEN 1 WHEN 'canceled' THEN 2 WHEN 'frozen' THEN 3 ELSE 4 END, ms.id DESC LIMIT 1`, memberId);

// Whether a member may come in today. level: ok | warn (let in, tell staff) | deny (see the front desk).
function access(gym, member, ms = currentMembership(member.id)) {
  const d = today(gym.timezone);
  if (!member.active) return { level: 'deny', reason: 'Member record is archived' };
  if (!ms) return { level: 'deny', reason: 'No membership' };
  if (ms.status === 'pending') return { level: 'deny', reason: 'Payment not set up yet' };
  if (ms.status === 'frozen' && (!ms.frozen_until || ms.frozen_until >= d)) return { level: 'deny', reason: `Membership frozen${ms.frozen_until ? ` until ${ms.frozen_until}` : ''}` };
  if (ms.start_date > d) return { level: 'deny', reason: `Membership starts ${ms.start_date}` };
  if (ms.status === 'canceled') {
    if (ms.end_date && ms.end_date < d) return { level: 'deny', reason: 'Membership ended' };
    return { level: 'ok', note: `Cancelled: last day ${ms.end_date || 'soon'}` };
  }
  if (ms.status === 'past_due') return gym.past_due_entry ? { level: 'warn', reason: 'Payment failed: ask them to update their card' } : { level: 'deny', reason: 'Payment failed' };
  if (ms.interval === 'once' && ms.paid_through && ms.paid_through < d) return { level: 'deny', reason: 'Pass expired' };
  if (ms.method === 'cash' && ms.paid_through && ms.paid_through < d) return { level: 'warn', reason: `Payment due (paid through ${ms.paid_through})` };
  return ms.access === 'court' ? { level: 'ok', note: 'Courts only' } : { level: 'ok' };
}

// The next charge, worked out locally so it shows instantly (Stripe confirms it with each invoice).
function nextCharge(ms) {
  if (!ms || !['active', 'past_due'].includes(ms.status) || ms.interval === 'once' || ms.method === 'comp') return null;
  if (!ms.paid_through) return null;
  return { date: addDays(ms.paid_through, 1), cents: ms.price_cents, manual: ms.method === 'cash' };
}

// Classes left this month for the member's plan (null = unlimited). Late cancels count, like a no-show.
function classAllowance(member, ms, monthYmd) {
  if (!ms || ms.classes_per_month === null || ms.classes_per_month === undefined) return { limit: null, used: 0, left: null };
  const used = one(`SELECT COUNT(*) n FROM bookings b JOIN class_sessions s ON s.id=b.session_id
    WHERE b.member_id=? AND substr(s.starts_at,1,7)=? AND (b.status IN ('booked','attended','no_show') OR b.late_cancel=1)`, member.id, monthYmd.slice(0, 7)).n;
  return { limit: ms.classes_per_month, used, left: Math.max(0, ms.classes_per_month - used) };
}

function recordPayment({ gym, ms, cents, method, description, invoiceId, by }) {
  run('INSERT OR IGNORE INTO payments (gym_id, member_id, membership_id, amount_cents, status, method, description, stripe_invoice_id, recorded_by) VALUES (?,?,?,?,?,?,?,?,?)',
    gym.id, ms.member_id, ms.id, cents, 'paid', method, description, invoiceId, by);
}

// Daily housekeeping for one gym: end cancelled memberships, thaw freezes, renew simulated ones, end old passes.
function sweepGym(gym) {
  const d = today(gym.timezone);
  tx(() => {
    run(`UPDATE memberships SET status='ended' WHERE gym_id=? AND status='canceled' AND end_date IS NOT NULL AND end_date < ?`, gym.id, d);
    run(`UPDATE memberships SET status='active', frozen_until=NULL WHERE gym_id=? AND status='frozen' AND frozen_until IS NOT NULL AND frozen_until < ? AND stripe_subscription_id IS NULL`, gym.id, d);
    run(`UPDATE memberships SET status='ended' WHERE gym_id=? AND status='active' AND paid_through < ? AND plan_id IN (SELECT id FROM plans WHERE interval='once')`, gym.id, d);
    // Without Stripe the server pretends the card was charged on the renewal date, so the app behaves like it will live.
    for (const ms of all(`SELECT ms.*, p.interval, p.pass_days, p.name plan_name FROM memberships ms JOIN plans p ON p.id=ms.plan_id
      WHERE ms.gym_id=? AND ms.method='sim' AND ms.status='active' AND p.interval<>'once' AND ms.paid_through < ?`, gym.id, d)) {
      let through = ms.paid_through;
      while (through < d) {
        const from = addDays(through, 1);
        through = periodEnd(ms, from);
        recordPayment({ gym, ms, cents: ms.price_cents, method: 'sim', description: `${ms.plan_name} (${from} to ${through})` });
      }
      run('UPDATE memberships SET paid_through=? WHERE id=?', through, ms.id);
    }
  });
}

module.exports = {
  loadGym, isStaff, isAdmin, requireStaff, requireAdmin, requireMember, addMonths, periodEnd, monthlyEquivalent,
  ACCESS_LABEL, hasCourts, hasGym, STATUS_LABEL, METHOD_LABEL, currentMembership, access, nextCharge, classAllowance, recordPayment, sweepGym,
};
