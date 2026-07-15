require('dotenv').config();
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const Stripe = require('stripe');

const app = express();
const stripe = Stripe(process.env.STRIPE_SECRET_KEY);

app.use(cors());
app.use(express.json());

const products = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'products.json'), 'utf-8')
);

// Health check
app.get('/', (req, res) => res.send('Topsy Luxury API is running.'));

// Get all products
app.get('/api/products', (req, res) => {
  res.json(products);
});

// Get one product
app.get('/api/products/:id', (req, res) => {
  const product = products.find((p) => p.id === req.params.id);
  if (!product) return res.status(404).json({ error: 'Product not found' });
  res.json(product);
});

// Create a Stripe Checkout session from the cart
app.post('/api/create-checkout-session', async (req, res) => {
  try {
    const { items } = req.body; // [{ id, qty, size }]
    if (!items || !items.length) {
      return res.status(400).json({ error: 'Cart is empty' });
    }

    const line_items = items.map((item) => {
      const product = products.find((p) => p.id === item.id);
      if (!product) throw new Error(`Unknown product: ${item.id}`);
      return {
        price_data: {
          currency: 'usd',
          product_data: {
            name: item.size ? `${product.name} — Size ${item.size}` : product.name,
          },
          unit_amount: Math.round(product.price * 100),
        },
        quantity: item.qty || 1,
      };
    });

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      line_items,
      success_url: `${process.env.FRONTEND_URL}/success.html`,
      cancel_url: `${process.env.FRONTEND_URL}/index.html`,
    });

    res.json({ url: session.url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 4242;
app.listen(PORT, () => console.log(`Topsy Luxury API running on port ${PORT}`));
