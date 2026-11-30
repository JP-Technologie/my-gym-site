require('dotenv').config();

const express = require('express');
const Stripe = require('stripe');

const app = express();
const port = Number(process.env.PORT) || 3000;
const baseUrl = (process.env.BASE_URL || `http://localhost:${port}`).replace(/\/$/, '');
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

const plans = {
  'Floor Access': { monthly: 2900, annual: 27900 },
  'Premium Coaching': { monthly: 7900, annual: 75900 },
  'Elite 1-on-1': { monthly: 19900, annual: 190800 }
};

app.use('/api', function(req, res, next){
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(express.json({ limit: '10kb' }));
app.use(express.static(__dirname));

app.post('/api/create-checkout-session', async function(req, res){
  if (!stripe) {
    return res.status(503).json({ error: 'Payments are not configured. Add your Stripe test key to the server environment.' });
  }

  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const planName = req.body.plan;
  const billing = req.body.billing;
  const plan = plans[planName];

  if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !plan || !['monthly', 'annual'].includes(billing)) {
    return res.status(400).json({ error: 'Enter valid account details and choose a membership plan.' });
  }

  try {
    const metadata = { memberName: name, plan: planName, billing };
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      managed_payments: { enabled: false },
      customer_email: email,
      client_reference_id: email,
      line_items: [{
        price_data: {
          currency: 'usd',
          product_data: { name: `Iron District — ${planName}` },
          unit_amount: plan[billing],
          recurring: { interval: billing === 'annual' ? 'year' : 'month' }
        },
        quantity: 1
      }],
      metadata,
      subscription_data: { metadata },
      success_url: `${baseUrl}/dashboard.html?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl}/signup.html?payment=cancelled`
    });

    return res.json({ url: session.url });
  } catch (error) {
    console.error('Unable to create Stripe Checkout session:', error.type || error.name || 'Stripe error');
    if (error.type === 'StripeAuthenticationError') {
      return res.status(503).json({ error: 'Stripe rejected the configured secret key. Check that .env contains a valid sk_test_ key, then restart the server.' });
    }
    if (error.type === 'StripeConnectionError') {
      return res.status(502).json({ error: 'Could not reach Stripe. Check your internet connection and try again.' });
    }
    return res.status(502).json({ error: 'Could not start secure checkout. Please try again.' });
  }
});

app.get('/api/verify-checkout-session', async function(req, res){
  if (!stripe) {
    return res.status(503).json({ error: 'Payments are not configured on this server.' });
  }

  const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id : '';
  if (!sessionId.startsWith('cs_')) {
    return res.status(400).json({ error: 'A valid Checkout session is required.' });
  }

  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session.mode !== 'subscription' || session.status !== 'complete' || session.payment_status !== 'paid' || !session.subscription) {
      return res.status(402).json({ error: 'This membership payment is not complete.' });
    }

    const subscription = typeof session.subscription === 'string'
      ? await stripe.subscriptions.retrieve(session.subscription)
      : session.subscription;
    if (!['active', 'trialing'].includes(subscription.status)) {
      return res.status(402).json({ error: 'This membership is not active.' });
    }

    const metadata = session.metadata || {};
    if (!plans[metadata.plan] || !['monthly', 'annual'].includes(metadata.billing)) {
      return res.status(400).json({ error: 'The Checkout session does not match a membership plan.' });
    }

    return res.json({
      paid: true,
      email: session.customer_details && session.customer_details.email || session.customer_email,
      subscription: {
        name: metadata.plan,
        billing: metadata.billing,
        amount: (session.amount_total / 100).toFixed(2)
      }
    });
  } catch (error) {
    console.error('Unable to verify Stripe Checkout session:', error.message);
    return res.status(400).json({ error: 'Could not verify this payment. Please contact the gym if you were charged.' });
  }
});

app.listen(port, function(){
  console.log(`Iron District is running at ${baseUrl}`);
  if (!stripe) console.warn('Stripe is not configured. Add STRIPE_SECRET_KEY to your environment before testing checkout.');
});