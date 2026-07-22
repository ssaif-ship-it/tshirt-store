const express = require('express');
const cors = require('cors');
const axios = require('axios');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const APP_ID = process.env.CASHFREE_APP_ID;
const SECRET_KEY = process.env.CASHFREE_SECRET_KEY;

// 1. ONE-TIME PAYMENT ENDPOINT (Standard Checkout)
app.post('/create-order', async (req, res) => {
    try {
        const response = await axios.post('https://sandbox.cashfree.com/pg/orders', {
            order_id: 'ORD_' + Date.now(),
            order_amount: req.body.orderAmount,
            order_currency: "INR",
            customer_details: {
                customer_id: 'CUST_' + Date.now(),
                customer_name: req.body.customerName,
                customer_email: req.body.customerEmail,
                customer_phone: req.body.customerPhone
            },
            order_meta: { return_url: `https://${req.get('host')}/success.html?order_id={order_id}` }
        }, {
            headers: {
                'x-client-id': APP_ID,
                'x-client-secret': SECRET_KEY,
                'x-api-version': '2023-08-01', 
                'Content-Type': 'application/json'
            }
        });
        res.json({ payment_session_id: response.data.payment_session_id });
    } catch (error) {
        console.error('Order Error:', error.response ? error.response.data : error.message);
        res.status(500).json({ error: 'Order failed' });
    }
});

// 2. SUBSCRIPTION ENDPOINT (Recurring Mandates)
app.post('/create-subscription', async (req, res) => {
    try {
        const response = await axios.post('https://sandbox.cashfree.com/api/v2/subscriptions', {
            subscriptionId: 'SUB_' + Date.now(),
            planId: req.body.planId,
            customerName: req.body.customerName,
            customerEmail: req.body.customerEmail,
            customerPhone: req.body.customerPhone,
            returnUrl: `https://${req.get('host')}/success.html?sub_id={subscription_id}`,
        }, {
            headers: {
                'x-client-id': APP_ID,
                'x-client-secret': SECRET_KEY,
                'Content-Type': 'application/json'
            }
        });
        res.json({ authLink: response.data.authLink });
    } catch (error) {
        console.error('Subscription Error:', error.response ? error.response.data : error.message);
        res.status(500).json({ error: 'Subscription failed' });
    }
});

app.listen(process.env.PORT || 3000, () => console.log('Server is running!'));
