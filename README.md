# Solana Subscription dApp
### Master Thesis Project

A decentralized subscription application built on the Solana blockchain (Devnet).
Demonstrates the complete transaction lifecycle: unsigned transaction creation,
client-side signing via Phantom wallet, on-chain submission, and confirmation.

---

## Architecture

```
Frontend (Vanilla JS)
  └─ Phantom Wallet Extension (window.solana)
  └─ HTTP calls to Backend

Backend (Node.js + Express)
  └─ @solana/web3.js  → Solana Devnet RPC
  └─ better-sqlite3   → subscriptions.db (local SQLite file)
```

### Transaction Flow (matches thesis diagram)

```
1. Frontend → Backend   POST /api/subscription/create-transaction
   Backend builds an UNSIGNED SOL transfer transaction, returns it as base64.

2. Backend  → Frontend  { transaction: "<base64>" }
   Frontend deserializes and passes to Phantom for signing.

3. Frontend → Backend   POST /api/subscription/submit
   Frontend sends the SIGNED transaction (base64). Backend:
     a. Submits it to Solana → gets a signature
     b. Saves a pending DB record
     c. Waits for on-chain confirmation
     d. Verifies payment (amount + destination)
     e. Activates subscription in DB

4. Solana   → Backend   Confirmation + verification
   Backend returns the confirmed subscription to the frontend.
```

---

## Setup

### Prerequisites

- Node.js 18+
- [Phantom wallet](https://phantom.app) browser extension
- Solana CLI (optional, for generating merchant wallet)

```bash
# Install Solana CLI (optional)
sh -c "$(curl -sSfL https://release.solana.com/stable/install)"
```

### 1. Generate a Merchant Wallet

This is the wallet that receives subscription payments.

```bash
# Generate a new keypair
solana-keygen new --outfile merchant-wallet.json

# Get the public key (this goes in .env)
solana-keygen pubkey merchant-wallet.json

# Optional: fund it to check balance (not needed — it only receives)
solana airdrop 1 <MERCHANT_PUBLIC_KEY> --url devnet
```

Alternatively, use any Phantom wallet address on Devnet for the merchant.

### 2. Configure Environment

```bash
cd backend
cp .env.example .env
```

Edit `.env` and set:
```
MERCHANT_WALLET_ADDRESS=<your merchant public key>
```

Everything else can stay as default for thesis/dev purposes.

### 3. Install Dependencies and Start

```bash
cd backend
npm install
npm run dev        # uses nodemon for auto-reload during development
# or
npm start          # production start
```

The server starts at **http://localhost:3001**
The frontend is served from the same port automatically.

### 4. Configure Phantom for Devnet

1. Open Phantom extension
2. Click the gear icon (Settings)
3. Go to Developer Settings → Change Network → Devnet

### 5. Get Test SOL

Your user wallet needs SOL to pay for subscriptions and transaction fees.

Option A — Solana CLI:
```bash
solana airdrop 2 <YOUR_WALLET_ADDRESS> --url devnet
```

Option B — Web faucet:
Visit https://faucet.solana.com, paste your wallet address, select Devnet.

Note: Devnet airdrops are free and have no real value. You can request multiple times.

---

## API Reference

### POST /api/subscription/create-transaction
Creates an unsigned transaction for a given wallet.

**Body:**
```json
{ "walletAddress": "7xKq...mP3z" }
```

**Response:**
```json
{
  "transaction": "<base64 encoded unsigned transaction>",
  "priceSOL": 0.01,
  "durationDays": 30
}
```

---

### POST /api/subscription/submit
Submits a signed transaction and activates the subscription.

**Body:**
```json
{
  "signedTransaction": "<base64 encoded signed transaction>",
  "walletAddress": "7xKq...mP3z"
}
```

**Response:**
```json
{
  "success": true,
  "signature": "<on-chain transaction signature>",
  "subscription": { "id": 1, "status": "active", "expires_at": "..." },
  "explorerUrl": "https://explorer.solana.com/tx/...?cluster=devnet"
}
```

---

### GET /api/subscription/status/:walletAddress

**Response:**
```json
{
  "active": true,
  "daysRemaining": 30,
  "subscription": { ... },
  "explorerUrl": "..."
}
```

---

### GET /api/subscription/history/:walletAddress

Returns all subscription records for a wallet (all statuses).

---

### POST /api/subscription/expire

Admin utility — marks all expired subscriptions. Call this to simulate expiry during demo.

---

### GET /api/health

Returns server status and current config.

---

## Project Structure

```
solana-subscription-app/
├── backend/
│   ├── src/
│   │   ├── db/
│   │   │   └── database.js           # SQLite init + schema
│   │   ├── services/
│   │   │   ├── solanaService.js      # Solana tx creation, submission, confirmation
│   │   │   └── subscriptionService.js # DB operations, business logic
│   │   ├── routes/
│   │   │   └── subscription.js       # Express route handlers
│   │   └── index.js                  # App entry point
│   ├── data/                         # Auto-created, holds subscriptions.db
│   ├── .env.example
│   └── package.json
├── frontend/
│   ├── index.html                    # Single page app
│   ├── app.js                        # Wallet + subscription logic
│   └── style.css
└── README.md
```

---