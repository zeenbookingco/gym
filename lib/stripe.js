// Stripe client, or null when no key is set: membership payments are then simulated so the whole app can be tried.
// Gyms connect their own Stripe account (Connect, Standard), so members' money goes straight to the gym.
const Stripe = require('stripe');

const env = (k) => (process.env[k] || '').trim();
const SECRET = env('STRIPE_SECRET_KEY');
const WEBHOOK_SECRET = env('STRIPE_WEBHOOK_SECRET');

const stripe = SECRET ? new Stripe(SECRET) : null;
const baseUrl = (req) => env('BASE_URL').replace(/\/$/, '') || `${req.protocol}://${req.get('host')}`;
const stripeMode = () => (!SECRET ? 'demo (no key: payments are simulated)' : /^(sk|rk)_live_/.test(SECRET) ? 'LIVE' : 'test');

module.exports = { stripe, baseUrl, stripeMode, WEBHOOK_SECRET };
