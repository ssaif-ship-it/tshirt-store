require('dotenv').config();
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Cashfree Subscriptions API Endpoint
const CF_SUBSCRIPTION_URL = 'https://sandbox.cashfree.com/api/v2/subscriptions';

app.post('/create-subscription', async (req, res) => {
    try {
        const { planId, customerName, customerEmail, customerPhone } = req.body;
        const subscriptionId = 'SUB_' + Date.now();

        const response = await axios.post(CF_SUBSCRIPTION_URL, {
            subscriptionId: subscriptionId,
            planId: planId, // e.g., "PLAN_MONTHLY" (Must match a plan in your dashboard)
            customerName: customerName,
            customerEmail: customerEmail,
            customerPhone: customerPhone,
            // Where Cashfree redirects after the mandate is approved
            returnUrl: `http://localhost:3000/success.html?sub_id={subscription_id}`,
        }, {
            headers: {
                'x-client-id': process.env.CASHFREE_APP_ID,
                'x-client-secret': process.env.CASHFREE_SECRET_KEY,
                'Content-Type': 'application/json'
            }
        });

        // The Subscriptions API returns an 'authLink' instead of a payment session
        res.json({ authLink: response.data.authLink });

    } catch (error) {
        console.error('Subscription Error:', error.response ? error.response.data : error.message);
        res.status(500).json({ error: 'Failed to create subscription' });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Subscription Server running on http://localhost:${PORT}`));
