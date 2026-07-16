require('dotenv').config();
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const Stripe = require('stripe');
const app = express();
const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
 
app.use(cors());
app.use(express.json());
 
const PRODUCTS_FILE = path.join(__dirname, 'products.json');
const ORDERS_FILE = path.join(__dirname, 'orders.json');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
 
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR);
if (!fs.existsSync(ORDERS_FILE)) fs.writeFileSync(ORDERS_FILE, '[]');
 
app.use('/uploads', express.static(UPLOADS_DIR));
 
let products = JSON.parse(fs.readFileSync(PRODUCTS_FILE, 'utf-8'));
 
function saveProducts() {
  fs.writeFileSync(PRODUCTS_FILE, JSON.stringify(products, null, 2));
}
 
// ---------- Image upload setup ----------
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, unique + path.extname(file.originalname));
  },
});
const upload = multer({ storage });
 
// ---------- Admin auth middleware ----------
function requireAdmin(req, res, next) {
  const password = req.headers['x-admin-password'];
  if (!password || password !== process.env.ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}
 
// Health check
app.get('/', (req, res) => res.send('Topsy Luxury API is running.'));
 
// ---------- Public product routes ----------
app.get('/api/products', (req, res) => res.json(products));
 
app.get('/api/products/:id', (req, res) => {
  const product = products.find((p) => p.id === req.params.id);
  if (!product) return res.status(404).json({ error: 'Product not found' });
  res.json(product);
});
 
// ---------- Admin: login ----------
app.post('/api/admin/login', (req, res) => {
  const { password } = req.body;
  if (password === process.env.ADMIN_PASSWORD) {
    res.json({ success: true });
  } else {
    res.status(401).json({ success: false, error: 'Wrong password' });
  }
});
 
// ---------- Admin: add product ----------
app.post('/api/admin/products', requireAdmin, upload.single('image'), (req, res) => {
  try {
    const { name, price, sizes, tag, description } = req.body;
    if (!name || !price) return res.status(400).json({ error: 'Name and price are required' });
 
    const id = name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const imageUrl = req.file
      ? `${req.protocol}://${req.get('host')}/uploads/${req.file.filename}`
      : '';
 
    const newProduct = {
      id,
      name,
      price: parseFloat(price),
      image: imageUrl,
      sizes: sizes ? sizes.split(',').map((s) => s.trim()).filter(Boolean) : [],
      tag: tag || '',
      description: description || '',
    };
 
    products.push(newProduct);
    saveProducts();
    res.json({ success: true, product: newProduct });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});
 
// ---------- Admin: delete product ----------
app.delete('/api/admin/products/:id', requireAdmin, (req, res) => {
  const before = products.length;
  products = products.filter((p) => p.id !== req.params.id);
  if (products.length === before) return res.status(404).json({ error: 'Product not found' });
  saveProducts();
  res.json({ success: true });
});
 
// ---------- Stripe checkout ----------
app.post('/api/create-checkout-session', async (req, res) => {
  try {
    const { items, customer } = req.body;
    if (!items || !items.length) return res.status(400).json({ error: 'Cart is empty' });
 
    const line_items = items.map((item) => {
      const product = products.find((p) => p.id === item.id);
      if (!product) throw new Error(`Unknown product: ${item.id}`);
      return {
        price_data: {
          currency: 'ngn',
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
      customer_email: customer && customer.email ? customer.email : undefined,
      success_url: `${process.env.FRONTEND_URL}/success.html`,
      cancel_url: `${process.env.FRONTEND_URL}/index.html`,
    });
 
    res.json({ url: session.url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});
 
// ---------- Bank transfer order ----------
app.post('/api/orders/bank-transfer', (req, res) => {
  try {
    const { items, customer } = req.body;
    if (!items || !items.length) return res.status(400).json({ error: 'Cart is empty' });
    if (!customer || !customer.name || !customer.email || !customer.whatsapp) {
      return res.status(400).json({ error: 'Name, email, and WhatsApp number are required' });
    }
 
    let total = 0;
    const orderItems = items.map((item) => {
      const product = products.find((p) => p.id === item.id);
      if (!product) throw new Error(`Unknown product: ${item.id}`);
      total += product.price * (item.qty || 1);
      return { name: product.name, size: item.size, qty: item.qty || 1, price: product.price };
    });
 
    const orders = JSON.parse(fs.readFileSync(ORDERS_FILE, 'utf-8'));
    const order = {
      id: Date.now().toString(),
      customer,
      items: orderItems,
      total,
      status: 'pending_payment',
      createdAt: new Date().toISOString(),
    };
    orders.push(order);
    fs.writeFileSync(ORDERS_FILE, JSON.stringify(orders, null, 2));
 
    res.json({
      success: true,
      order,
      bankDetails: {
        accountName: process.env.BANK_ACCOUNT_NAME,
        accountNumber: process.env.BANK_ACCOUNT_NUMBER,
        bankName: process.env.BANK_NAME,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});
 
// ---------- Admin: view orders ----------
app.get('/api/admin/orders', requireAdmin, (req, res) => {
  const orders = JSON.parse(fs.readFileSync(ORDERS_FILE, 'utf-8'));
  res.json(orders.reverse());
});
 
const PORT = process.env.PORT || 4242;
app.listen(PORT, () => console.log(`Topsy Luxury API running on port ${PORT}`));
 
