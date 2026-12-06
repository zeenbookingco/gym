// Stripe webhooks. Add ONE endpoint in the platform's Stripe dashboard pointing at /webhooks/stripe that listens to
// events on *connected accounts* (the gyms): checkout.session.completed, checkout.session.async_payment_succeeded,
// invoice.paid, invoice.payment_failed, customer.subscription.updated, customer.subscription.deleted, account.updated.
const express = require('express');
const { one, run } = require('../lib/db');
const { stripe, WEBHOOK_SECRET } = require('../lib/stripe');
const P = require('../lib/payments');

const router = express.Router();

router.post('/stripe', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
  if (!stripe || !WEBHOOK_SECRET) return res.status(400).send('Stripe not configured');
  let event;
  try { event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], WEBHOOK_SECRET); }
  catch (e) { return res.status(400).send(`Bad signature: ${e.message}`); }
  if (one('SELECT id FROM stripe_events WHERE id=?', event.id)) return res.json({ received: true, duplicate: true });
  try { await P.handleEvent(event); }
  catch (e) { console.error('[stripe webhook]', e); return res.status(500).send('Handler failed'); }
  run('INSERT INTO stripe_events (id) VALUES (?)', event.id);
  res.json({ received: true });
});

module.exports = router;
