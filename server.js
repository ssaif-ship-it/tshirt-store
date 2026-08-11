const express = require('express');
const cors = require('cors');
const axios = require('axios');
const crypto = require('crypto');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json({
    verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); }
}));
app.use(express.static(path.join(__dirname, 'public')));

const APP_ID = process.env.CASHFREE_APP_ID;
const SECRET_KEY = process.env.CASHFREE_SECRET_KEY;
// Cashfree signs webhooks with your Client Secret — there's no separate
// webhook secret to configure. CASHFREE_WEBHOOK_SECRET is only an optional
// override, for the rare setup that does issue a distinct one.
const WEBHOOK_SECRET = process.env.CASHFREE_WEBHOOK_SECRET || SECRET_KEY;
const API_VERSION = '2023-08-01';
const SUBSCRIPTIONS_API_VERSION = '2026-01-01';
const CF_ENVIRONMENT = process.env.CASHFREE_API_BASE_URL;
if (!CF_ENVIRONMENT) {
    console.error('FATAL: CASHFREE_API_BASE_URL environment variable not set.');
    process.exit(1);
}

// In-memory order/subscription status cache, keyed by id.
// Fine for a demo/single-instance app; swap for a real DB in production.
const orderStore = new Map();
const subscriptionStore = new Map();

// Maps the store's logical plan keys (sent by the frontend) to the actual
// plan_ids created in the Cashfree dashboard, so the frontend/API contract
// doesn't depend on Cashfree's auto-generated ids.
const PLAN_ID_MAP = {
    PLAN_MONTHLY: 'plan_1786452678918_4i5wio',
    PLAN_QUARTERLY: 'plan_1786452997665_yoce7o'
};

const subscriptionsHeaders = {
    'x-client-id': APP_ID,
    'x-client-secret': SECRET_KEY,
    'x-api-version': SUBSCRIPTIONS_API_VERSION,
    'Content-Type': 'application/json'
};

// 1. ONE-TIME PAYMENT ENDPOINT (Standard Checkout)
app.post('/create-order', async (req, res) => {
    try {
       const orderId = 'ORD_' + Date.now();
const response = await axios.post(`${CF_ENVIRONMENT}/pg/orders`, {
            order_id: orderId,
            order_amount: req.body.orderAmount,
            order_currency: "INR",
            customer_details: {
                customer_id: 'CUST_' + Date.now(),
                customer_name: req.body.customerName,
                customer_email: req.body.customerEmail,
                customer_phone: req.body.customerPhone
            },
            order_meta: { return_url: `https://${req.get('host')}/?order_id={order_id}` }
        }, {
            headers: {
                'x-client-id': APP_ID,
                'x-client-secret': SECRET_KEY,
                'x-api-version': API_VERSION,
                'Content-Type': 'application/json'
            }
        });
        console.log('Cashfree order response:', response.data);
        orderStore.set(orderId, { status: 'PENDING', amount: req.body.orderAmount, currency: 'INR', updatedAt: new Date().toISOString() });
        res.json({ payment_session_id: response.data.payment_session_id });
    } catch (error) {
        console.error('Order Error:', error.response ? error.response.data : error.message);
        res.status(500).json({ error: 'Order failed' });
    }
});

// 2. SUBSCRIPTION ENDPOINT (Recurring Mandates)
app.post('/create-subscription', async (req, res) => {
    const planId = PLAN_ID_MAP[req.body.planId];
    if (!planId) {
        return res.status(400).json({ error: 'Unknown plan' });
    }
    try {
        const response = await axios.post(`${CF_ENVIRONMENT}/pg/subscriptions`, {
            subscription_id: 'SUB_' + Date.now(),
            customer_details: {
                customer_name: req.body.customerName,
                customer_email: req.body.customerEmail,
                customer_phone: req.body.customerPhone
            },
            plan_details: {
                plan_id: planId
            },
            subscription_meta: {
                return_url: `https://${req.get('host')}/?sub_id={subscription_id}`
            }
        }, { headers: subscriptionsHeaders });
        res.json({ subscriptionSessionId: response.data.subscription_session_id });
    } catch (error) {
        console.error('Subscription Error:', error.response ? error.response.data : error.message);
        res.status(500).json({ error: 'Subscription failed' });
    }
});

// 3. WEBHOOK RECEIVER — Cashfree calls this server-to-server on payment events.
// Signature scheme: base64(HMAC_SHA256(secret, timestamp + rawBody)), per Cashfree PG webhook docs.
function verifyWebhookSignature(rawBody, timestamp, signature) {
    if (!WEBHOOK_SECRET) {
        console.warn('Webhook verify failed: CASHFREE_SECRET_KEY is not set on this server.');
        return false;
    }
    if (!timestamp || !signature) {
        console.warn('Webhook verify failed: missing x-webhook-timestamp or x-webhook-signature header.', {
            hasTimestamp: !!timestamp, hasSignature: !!signature,
        });
        return false;
    }
    if (!rawBody) {
        console.warn('Webhook verify failed: request body was empty/unparsed (check Content-Type sent by Cashfree).');
        return false;
    }

    const expected = crypto
        .createHmac('sha256', WEBHOOK_SECRET)
        .update(timestamp + rawBody)
        .digest('base64');

    let match = false;
    try {
        match = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
    } catch {
        match = false; // length mismatch etc.
    }

    if (!match) {
        console.warn('Webhook signature mismatch — secret or payload does not match Cashfree\'s.', {
            timestamp,
            rawBodyLength: rawBody.length,
            secretLength: WEBHOOK_SECRET.length,
            expectedSig: expected,
            receivedSig: signature,
        });
    }
    return match;
}

const ORDER_EVENT_STATUS = {
    PAYMENT_SUCCESS_WEBHOOK: 'PAID',
    PAYMENT_FAILED_WEBHOOK: 'FAILED',
    PAYMENT_USER_DROPPED_WEBHOOK: 'DROPPED',
};

app.post('/cashfree-webhook', (req, res) => {
    const signature = req.headers['x-webhook-signature'];
    const timestamp = req.headers['x-webhook-timestamp'];

    if (!verifyWebhookSignature(req.rawBody, timestamp, signature)) {
        console.warn('Webhook rejected: signature verification failed. Content-Type received:', req.headers['content-type']);
        return res.status(401).json({ error: 'Invalid signature' });
    }

    const event = req.body || {};
    const type = event.type || '';
    const data = event.data || {};
    console.log('Webhook verified:', type);

    if (ORDER_EVENT_STATUS[type]) {
        const orderId = data.order?.order_id;
        if (orderId) {
            orderStore.set(orderId, {
                status: ORDER_EVENT_STATUS[type],
                amount: data.payment?.payment_amount ?? data.order?.order_amount,
                currency: data.order?.order_currency,
                paymentMethod: data.payment?.payment_group,
                referenceId: data.payment?.cf_payment_id,
                updatedAt: new Date().toISOString(),
            });
        }
    } else if (type.startsWith('SUBSCRIPTION')) {
        // Best-effort: subscription webhook field names vary by API version.
        // Logged below so the payload shape can be confirmed from real traffic.
        const subId = data.subscription?.subscriptionId || data.subscription?.subReferenceId || data.subscription_id;
        if (subId) {
            subscriptionStore.set(subId, {
                status: data.subscription?.subscriptionStatus || type,
                updatedAt: new Date().toISOString(),
            });
        }
        console.log('Subscription webhook payload:', JSON.stringify(data));
    }

    res.status(200).json({ status: 'ok' });
});

// 4. STATUS CHECK — used by the frontend after redirect back from Cashfree.
// PAID is only ever reported once /cashfree-webhook has confirmed it — the
// return_url query params are never trusted, and the direct Cashfree API
// check below is only used to surface a decline sooner, never a success.
app.get('/order-status/:orderId', async (req, res) => {
    const { orderId } = req.params;
    const cached = orderStore.get(orderId);

    if (cached && cached.status !== 'PENDING') {
        return res.json({ source: 'webhook', ...cached });
    }

    try {
        const response = await axios.get(`${CF_ENVIRONMENT}/pg/orders/${orderId}`, {
            headers: {
                'x-client-id': APP_ID,
                'x-client-secret': SECRET_KEY,
                'x-api-version': API_VERSION,
            }
        });

        // Note: PAID is intentionally absent — success must come from the webhook.
        const statusMap = {
            EXPIRED: 'FAILED',
            TERMINATED: 'FAILED',
        };
        const status = statusMap[response.data.order_status] || 'PENDING';
        const result = {
            status,
            amount: response.data.order_amount,
            currency: response.data.order_currency,
            updatedAt: new Date().toISOString(),
        };
        if (status === 'FAILED') orderStore.set(orderId, result);
        res.json({ source: 'api', ...result });
    } catch (error) {
        console.error('Order status check failed:', error.response ? error.response.data : error.message);
        if (cached) return res.json({ source: 'webhook', ...cached });
        res.json({ status: 'PENDING' });
    }
});

app.get('/subscription-status/:subId', (req, res) => {
    const cached = subscriptionStore.get(req.params.subId);
    res.json(cached ? { source: 'webhook', ...cached } : { status: 'PENDING' });
});

// Lets the frontend Cashfree SDK match whichever environment this server is
// actually pointed at, instead of hardcoding "sandbox"/"production" separately
// in two places and risking them drifting apart.
app.get('/config', (req, res) => {
    res.json({ mode: CF_ENVIRONMENT.includes('sandbox') ? 'sandbox' : 'production' });
});

app.listen(process.env.PORT || 3000, () => console.log('Server is running!'));
