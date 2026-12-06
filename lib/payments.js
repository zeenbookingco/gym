// Membership payments. Each gym connects its own Stripe account (Connect, Standard) and members pay the gym
// directly: monthly or yearly subscriptions by credit card or by bank account (pre-authorized debit in Canada,
// ACH in the US), or one-off passes. Staff can also take cash at the desk or comp a membership.
// With no STRIPE_SECRET_KEY on the server, card and bank payments are simulated (method "sim") so the app can be
// demonstrated end to end; the daily sweep "charges" them on each renewal date.
const { one, run, tx, getSetting } = require('./db');
const { stripe, baseUrl } = require('./stripe');
const { today, addDays, localMidnightTs } = require('./time');
const G = require('./gyms');
const mailer = require('./mailer');
const { money } = require('./views');

const appFeePercent = () => Number(getSetting('app_fee_percent', '0')) || 0;
const stripeReady = (gym) => Boolean(stripe && gym.stripe_account_id && gym.stripe_charges_enabled);
const opts = (gym) => ({ stripeAccount: gym.stripe_account_id });
const ymdFromTs = (ts, tz) => new Date(ts * 1000).toLocaleDateString('en-CA', { timeZone: tz });

function bankTypes(gym, plan) {
  if (gym.currency === 'usd') return { types: ['us_bank_account'], options: {} };
  const schedule = plan.interval === 'once' ? { payment_schedule: 'sporadic', transaction_type: 'personal' }
    : { payment_schedule: 'interval', interval_description: plan.interval === 'year' ? 'Yearly gym membership' : 'Monthly gym membership', transaction_type: 'personal' };
  return { types: ['acss_debit'], options: { acss_debit: { currency: 'cad', mandate_options: schedule, verification_method: 'automatic' } } };
}

async function customerFor(gym, member) {
  const prev = one('SELECT stripe_customer_id FROM memberships WHERE member_id=? AND stripe_customer_id IS NOT NULL ORDER BY id DESC LIMIT 1', member.id);
  if (prev) return prev.stripe_customer_id;
  const c = await stripe.customers.create({
    name: `${member.first_name} ${member.last_name}`.trim(), email: member.email || undefined, phone: member.phone || undefined,
    metadata: { member_id: String(member.id), gym_id: String(gym.id) },
  }, opts(gym));
  return c.id;
}

// Creates the membership. Returns { ms, url } where url is a Stripe Checkout link to finish paying (card/bank).
async function startMembership({ req, gym, member, plan, method, by }) {
  if (!['card', 'bank', 'cash', 'comp'].includes(method)) throw new Error('Choose how they will pay.');
  const d = today(gym.timezone);
  const live = currentLive(member.id);
  if (live) throw new Error(`They already have a membership (${live.plan_name}, ${G.STATUS_LABEL[live.status].toLowerCase()}). End it first or change it.`);
  const firstCents = plan.price_cents + (plan.signup_fee_cents || 0);

  if (method === 'cash' || method === 'comp' || ((method === 'card' || method === 'bank') && !stripe)) {
    const m = method === 'cash' || method === 'comp' ? method : 'sim';
    const through = method === 'comp' && plan.interval !== 'once' ? null : G.periodEnd(plan, d);
    const ms = tx(() => {
      const r = run(`INSERT INTO memberships (gym_id, member_id, plan_id, status, method, price_cents, start_date, paid_through, created_by)
        VALUES (?,?,?,?,?,?,?,?,?)`, gym.id, member.id, plan.id, 'active', m, plan.price_cents, d, through, by);
      const row = one('SELECT * FROM memberships WHERE id=?', r.lastInsertRowid);
      if (m !== 'comp' && firstCents > 0) G.recordPayment({ gym, ms: row, cents: firstCents, method: m, description: `${plan.name}${plan.signup_fee_cents ? ' + sign-up fee' : ''} (${d} to ${through})`, by });
      return row;
    });
    return { ms, url: null };
  }

  if (!stripeReady(gym)) throw new Error('Card and bank payments need the gym’s Stripe account connected (Settings › Payments). You can take payment at the desk for now.');
  const r = run(`INSERT INTO memberships (gym_id, member_id, plan_id, status, method, price_cents, start_date, created_by) VALUES (?,?,?,?,?,?,?,?)`,
    gym.id, member.id, plan.id, 'pending', method, plan.price_cents, d, by);
  const ms = one('SELECT * FROM memberships WHERE id=?', r.lastInsertRowid);
  try {
    const url = await checkoutFor(req, gym, member, plan, ms);
    return { ms: one('SELECT * FROM memberships WHERE id=?', ms.id), url };
  } catch (e) {
    run('DELETE FROM memberships WHERE id=?', ms.id);
    throw e;
  }
}

async function checkoutFor(req, gym, member, plan, ms) {
  const customer = await customerFor(gym, member);
  const meta = { membership_id: String(ms.id), member_id: String(member.id), gym_id: String(gym.id) };
  const recurring = plan.interval !== 'once';
  const pm = ms.method === 'bank' ? bankTypes(gym, plan) : { types: ['card'], options: {} };
  const line = { price_data: { currency: gym.currency, product_data: { name: `${gym.name}: ${plan.name}` }, unit_amount: plan.price_cents, ...(recurring ? { recurring: { interval: plan.interval } } : {}) }, quantity: 1 };
  const items = [line];
  if (plan.signup_fee_cents > 0) items.push({ price_data: { currency: gym.currency, product_data: { name: 'Sign-up fee' }, unit_amount: plan.signup_fee_cents }, quantity: 1 });
  const fee = appFeePercent();
  const params = {
    mode: recurring ? 'subscription' : 'payment',
    customer,
    line_items: items,
    payment_method_types: pm.types,
    payment_method_options: pm.options,
    metadata: meta,
    success_url: `${baseUrl(req)}/pay/done?m=${ms.id}`,
    cancel_url: `${baseUrl(req)}/pay/done?m=${ms.id}&canceled=1`,
  };
  if (recurring) params.subscription_data = { metadata: meta, ...(fee ? { application_fee_percent: fee } : {}) };
  else params.payment_intent_data = { metadata: meta, ...(fee ? { application_fee_amount: Math.round(plan.price_cents * fee / 100) } : {}) };
  const s = await stripe.checkout.sessions.create(params, opts(gym));
  run('UPDATE memberships SET stripe_customer_id=?, checkout_url=? WHERE id=?', customer, s.url, ms.id);
  return s.url;
}

// A fresh payment link for a membership still waiting for its first payment (links expire after 24 hours).
async function renewLink(req, gym, ms) {
  const member = one('SELECT * FROM members WHERE id=?', ms.member_id);
  const plan = one('SELECT * FROM plans WHERE id=?', ms.plan_id);
  if (!stripeReady(gym)) throw new Error('Stripe isn’t connected.');
  return checkoutFor(req, gym, member, plan, ms);
}

const currentLive = (memberId) => one(`SELECT ms.*, p.name plan_name FROM memberships ms JOIN plans p ON p.id=ms.plan_id
  WHERE ms.member_id=? AND ms.status IN ('pending','active','past_due','frozen','canceled') ORDER BY ms.id DESC LIMIT 1`, memberId);

// Cancel: the last day is the later of the end of what they've paid for and the gym's notice period.
async function cancel(gym, ms, { reason, by } = {}) {
  const d = today(gym.timezone);
  if (ms.status === 'pending') { run(`UPDATE memberships SET status='ended', canceled_at=datetime('now'), cancel_reason=? WHERE id=?`, reason, ms.id); return null; }
  const notice = addDays(d, gym.cancel_notice_days || 0);
  let end = ms.paid_through && ms.paid_through > notice ? ms.paid_through : (gym.cancel_notice_days ? notice : (ms.paid_through || d));
  if (end < d) end = d;
  if (ms.stripe_subscription_id && stripe) {
    await stripe.subscriptions.update(ms.stripe_subscription_id, { cancel_at: localMidnightTs(addDays(end, 1), gym.timezone), proration_behavior: 'none' }, opts(gym));
  }
  run(`UPDATE memberships SET status='canceled', end_date=?, canceled_at=datetime('now'), cancel_reason=? WHERE id=?`, end, reason || null, ms.id);
  const member = one('SELECT * FROM members WHERE id=?', ms.member_id);
  if (member.email) mailer.send({ to: member.email, fromName: gym.name, subject: `Your ${gym.name} membership is cancelled`,
    text: `Hi ${member.first_name},\n\nYour membership has been cancelled. You can keep coming in until the end of ${end}, and no more payments will be taken.\n\nChanged your mind? Open the app (Payments) and tap "Keep my membership" before then.\n\n${gym.name}` });
  return end;
}

async function undoCancel(gym, ms) {
  if (ms.status !== 'canceled') return;
  if (ms.stripe_subscription_id && stripe) await stripe.subscriptions.update(ms.stripe_subscription_id, { cancel_at: '' }, opts(gym));
  run(`UPDATE memberships SET status='active', end_date=NULL, canceled_at=NULL, cancel_reason=NULL WHERE id=?`, ms.id);
}

// Freeze (holiday, injury): no payments and no entry until the date, then it carries on by itself.
async function freeze(gym, ms, until) {
  if (ms.stripe_subscription_id && stripe) {
    await stripe.subscriptions.update(ms.stripe_subscription_id, { pause_collection: { behavior: 'void', resumes_at: localMidnightTs(addDays(until, 1), gym.timezone) } }, opts(gym));
  }
  // Paid time not used while frozen is added back on (simulated/cash memberships; Stripe skips the frozen invoices).
  run(`UPDATE memberships SET status='frozen', frozen_until=? WHERE id=?`, until, ms.id);
}

async function unfreeze(gym, ms) {
  if (ms.stripe_subscription_id && stripe) await stripe.subscriptions.update(ms.stripe_subscription_id, { pause_collection: '' }, opts(gym));
  run(`UPDATE memberships SET status='active', frozen_until=NULL WHERE id=?`, ms.id);
}

// Cash at the desk: pays the next period.
function recordCash(gym, ms, by) {
  const plan = one('SELECT * FROM plans WHERE id=?', ms.plan_id);
  const d = today(gym.timezone);
  const from = ms.paid_through && ms.paid_through >= d ? addDays(ms.paid_through, 1) : d;
  const through = G.periodEnd(plan, from);
  tx(() => {
    run(`UPDATE memberships SET paid_through=?, status=CASE WHEN status='past_due' THEN 'active' ELSE status END WHERE id=?`, through, ms.id);
    G.recordPayment({ gym, ms, cents: ms.price_cents, method: 'cash', description: `${plan.name} (${from} to ${through})`, by });
  });
  return through;
}

// Stripe Checkout in setup mode lets a member swap their card or bank account without staff.
async function updateMethodUrl(req, gym, ms) {
  if (!ms.stripe_subscription_id || !stripe) throw new Error('This membership isn’t paid through Stripe.');
  const plan = one('SELECT * FROM plans WHERE id=?', ms.plan_id);
  const pm = ms.method === 'bank' ? bankTypes(gym, plan) : { types: ['card'], options: {} };
  const s = await stripe.checkout.sessions.create({
    mode: 'setup', customer: ms.stripe_customer_id, currency: gym.currency, payment_method_types: pm.types, payment_method_options: pm.options,
    setup_intent_data: { metadata: { membership_id: String(ms.id) } }, metadata: { membership_id: String(ms.id), gym_id: String(gym.id), purpose: 'update_method' },
    success_url: `${baseUrl(req)}/me/payments?ok=${encodeURIComponent('Payment method updated.')}`, cancel_url: `${baseUrl(req)}/me/payments`,
  }, opts(gym));
  return s.url;
}

// ---------- webhooks from connected accounts ----------
function msForEvent(gym, o) {
  const id = Number(o?.metadata?.membership_id || o?.subscription_details?.metadata?.membership_id || o?.parent?.subscription_details?.metadata?.membership_id);
  if (id) { const ms = one('SELECT * FROM memberships WHERE id=? AND gym_id=?', id, gym.id); if (ms) return ms; }
  const sub = typeof o?.subscription === 'string' ? o.subscription : o?.parent?.subscription_details?.subscription || (o?.object === 'subscription' ? o.id : null);
  return sub ? one('SELECT * FROM memberships WHERE stripe_subscription_id=? AND gym_id=?', sub, gym.id) : null;
}

async function handleEvent(event) {
  const gym = event.account && one('SELECT * FROM gyms WHERE stripe_account_id=?', event.account);
  const o = event.data.object;
  if (event.type === 'account.updated') {
    run('UPDATE gyms SET stripe_charges_enabled=? WHERE stripe_account_id=?', o.charges_enabled ? 1 : 0, o.id);
    return;
  }
  if (!gym) return;
  const ms = msForEvent(gym, o);
  if (!ms) return;
  const plan = one('SELECT * FROM plans WHERE id=?', ms.plan_id);
  const member = one('SELECT * FROM members WHERE id=?', ms.member_id);
  const d = today(gym.timezone);
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      if (o.mode === 'setup') {
        const si = await stripe.setupIntents.retrieve(o.setup_intent, opts(gym));
        if (ms.stripe_subscription_id) await stripe.subscriptions.update(ms.stripe_subscription_id, { default_payment_method: si.payment_method }, opts(gym));
        await stripe.customers.update(ms.stripe_customer_id, { invoice_settings: { default_payment_method: si.payment_method } }, opts(gym));
        if (ms.status === 'past_due' && ms.stripe_subscription_id) {
          // Try the unpaid invoice again straight away with the new card.
          const inv = await stripe.invoices.list({ subscription: ms.stripe_subscription_id, status: 'open', limit: 1 }, opts(gym));
          if (inv.data[0]) await stripe.invoices.pay(inv.data[0].id, {}, opts(gym)).catch(e => console.error('[retry invoice]', e.message));
        }
        break;
      }
      if (o.mode === 'subscription') {
        run(`UPDATE memberships SET stripe_subscription_id=?, stripe_customer_id=?, status=CASE WHEN status='pending' THEN 'active' ELSE status END,
          paid_through=COALESCE(paid_through, ?), checkout_url=NULL WHERE id=?`, o.subscription, o.customer, G.periodEnd(plan, d), ms.id);
      } else if (o.mode === 'payment' && o.payment_status === 'paid') {
        run(`UPDATE memberships SET status='active', paid_through=?, checkout_url=NULL WHERE id=? AND status='pending'`, G.periodEnd(plan, d), ms.id);
        G.recordPayment({ gym, ms, cents: o.amount_total, method: ms.method, description: plan.name, invoiceId: `cs_${o.id}` });
      }
      break;
    }
    case 'invoice.paid': {
      if (!(o.amount_paid > 0)) break;
      const line = o.lines?.data?.find(l => l.period?.end && (l.price?.recurring || l.pricing?.price_details || l.type === 'subscription')) || o.lines?.data?.[0];
      const through = line?.period?.end ? addDays(ymdFromTs(line.period.end, gym.timezone), -1) : G.periodEnd(plan, d);
      run(`UPDATE memberships SET paid_through=?, status=CASE WHEN status IN ('pending','past_due') THEN 'active' ELSE status END WHERE id=?`, through, ms.id);
      G.recordPayment({ gym, ms, cents: o.amount_paid, method: ms.method, description: `${plan.name} (to ${through})`, invoiceId: o.id });
      break;
    }
    case 'invoice.payment_failed': {
      run(`UPDATE memberships SET status='past_due' WHERE id=? AND status IN ('active','pending')`, ms.id);
      run('INSERT OR IGNORE INTO payments (gym_id, member_id, membership_id, amount_cents, status, method, description, stripe_invoice_id) VALUES (?,?,?,?,?,?,?,?)',
        gym.id, ms.member_id, ms.id, o.amount_due, 'failed', ms.method, `${plan.name}: payment failed`, `${o.id}_failed_${o.attempt_count || 1}`);
      if (member.email) mailer.send({ to: member.email, fromName: gym.name, subject: `Your ${gym.name} payment didn’t go through`,
        text: `Hi ${member.first_name},\n\nWe couldn’t collect your membership payment of ${money(o.amount_due, gym.currency)}. Please update your payment method in the app (Payments › Update payment method), or talk to us at the front desk.\n\n${gym.name}` });
      break;
    }
    case 'customer.subscription.updated': {
      if (o.pause_collection) run(`UPDATE memberships SET status='frozen', frozen_until=COALESCE(frozen_until, ?) WHERE id=?`, o.pause_collection.resumes_at ? addDays(ymdFromTs(o.pause_collection.resumes_at, gym.timezone), -1) : null, ms.id);
      else if (o.cancel_at) run(`UPDATE memberships SET status='canceled', end_date=?, canceled_at=COALESCE(canceled_at, datetime('now')) WHERE id=?`, addDays(ymdFromTs(o.cancel_at, gym.timezone), -1), ms.id);
      else if (['past_due', 'unpaid'].includes(o.status)) run(`UPDATE memberships SET status='past_due' WHERE id=?`, ms.id);
      else if (o.status === 'active' && ['frozen', 'canceled', 'past_due'].includes(ms.status)) run(`UPDATE memberships SET status='active', frozen_until=NULL, end_date=NULL WHERE id=?`, ms.id);
      break;
    }
    case 'customer.subscription.deleted':
      run(`UPDATE memberships SET status=CASE WHEN end_date IS NOT NULL AND end_date >= ? THEN 'canceled' ELSE 'ended' END, end_date=COALESCE(end_date, ?) WHERE id=?`, d, d, ms.id);
      break;
    default:
  }
}

module.exports = { stripeReady, startMembership, renewLink, cancel, undoCancel, freeze, unfreeze, recordCash, updateMethodUrl, handleEvent, currentLive, appFeePercent };
