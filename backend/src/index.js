// Express application entry point.
// Keeps this file as thin as possible — just wiring together
// middleware, routes, and startup logic.

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const path = require('path');

const { getDb } = require('./db/database');
const subscriptionRoutes = require('./routes/subscription');

const app = express();
const PORT = process.env.PORT || 3001;

// -------------------------------------------------------------------
// Middleware
// -------------------------------------------------------------------

// CORS: allow requests from the frontend (which runs on a different port or file://)
// In production you'd lock this down to your actual domain.
app.use(cors({
  origin: '*', // Fine for thesis/dev — restrict in production
  methods: ['GET', 'POST'],
}));

// Parse JSON request bodies
app.use(express.json());

// Serve static frontend files from /frontend directory
// This means you can access the UI at http://localhost:3001
app.use(express.static(path.join(__dirname, '../../frontend')));

// -------------------------------------------------------------------
// Request logging (simple, no library needed for thesis)
// -------------------------------------------------------------------
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  next();
});

// -------------------------------------------------------------------
// Routes
// -------------------------------------------------------------------
app.use('/api/subscription', subscriptionRoutes);

// Health check endpoint — useful to verify backend is running
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    network: process.env.SOLANA_NETWORK || 'devnet',
    timestamp: new Date().toISOString(),
  });
});

// Catch-all: serve index.html for any non-API route
// This allows the frontend to be served from the same origin.
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '../../frontend/index.html'));
});

// -------------------------------------------------------------------
// Startup
// -------------------------------------------------------------------
async function start() {
  try {
    // Initialize the database (creates file + schema if not exists)
    getDb();

    app.listen(PORT, () => {
      console.log('');
      console.log('  Solana Subscription dApp - Backend');
      console.log('  -----------------------------------');
      console.log(`  Server running at:  http://localhost:${PORT}`);
      console.log(`  Network:            ${process.env.SOLANA_NETWORK || 'devnet'}`);
      console.log(`  RPC endpoint:       ${process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com'}`);
      console.log(`  Subscription price: ${process.env.SUBSCRIPTION_PRICE_SOL || '0.01'} SOL`);
      console.log(`  Merchant wallet:    ${process.env.MERCHANT_WALLET_ADDRESS || 'NOT SET'}`);
      console.log('');
    });
  } catch (err) {
    console.error('[Startup] Fatal error:', err);
    process.exit(1);
  }
}

start();