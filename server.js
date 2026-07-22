const express = require('express');
const cors = require('cors');
const axios = require('axios');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.post('/create-order', async (req, res) => {
    try {
        const response = await axios.post('https://sandbox.cashfree.com/pg/orders', {
            order_id: 'ORDER_' + Date.now(),
            order_amount: req.body.orderAmount,
            order_currency: "INR",
            customer_details: {
                customer_id: 'CUST_' + Date.now(),
                customer_name: "Test User",
                customer_email: "test@example.com",
                customer_phone: "9999999999"
            },
            order_meta: { 
                // This dynamically uses your live Render URL
                return_url: `https://${req.get('host')}/success.html?order_id={order_id}` 
            }
        }, {
            headers: {
                'x-client-id': process.env.CASHFREE_APP_ID,
                'x-client-secret': process.env.CASHFREE_SECRET_KEY,
                'x-api-version': '2023-08-01', 
                'Content-Type': 'application/json'
            }
        });
        res.json({ payment_session_id: response.data.payment_session_id });
    } catch (error) {
        console.error('Error:', error.response ? error.response.data : error.message);
        res.status(500).json({ error: 'Order failed' });
    }
});

app.listen(process.env.PORT || 3000, () => console.log('Server is running!'));
