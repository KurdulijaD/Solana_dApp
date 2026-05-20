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

#Linux/WSL
sh -c "$(curl -sSfL https://release.solana.com/stable/install)"

#Windows
cmd /c "curl https://release.anza.xyz/v3.1.9/agave-install-init-x86_64-pc-windows-msvc.exe --output C:\agave-install-tmp\agave-install-init.exe --create-dirs"

C:\agave-install-tmp\agave-install-init.exe v3.1.9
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

Edit `.env` and set:
```
MERCHANT_WALLET_ADDRESS=<your merchant public key>
```

Everything else stay as default for dev purposes.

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

### POST /api/subscription/recover

Manually triggers one reconciliation cycle for orphaned pending subscriptions.

**What it does:** Every subscription payment involves two systems that cannot be wrapped in a single atomic transaction — PostgreSQL and the Solana blockchain. If the backend crashes between saving the `pending` DB record and confirming the transaction on-chain, the record is left permanently stuck. This endpoint finds all such records (pending for more than 90 seconds), queries their on-chain status, and either activates or permanently fails them.

**When to call it:**
- After a backend crash or restart if you suspect pending records were orphaned
- During the thesis demo to show the recovery mechanism
- To clean up test data left in `pending` state

**Response:**
```json
{
  "success": true,
  "summary": {
    "checked": 3,
    "activated": 1,
    "failed": 1,
    "pending": 0,
    "skipped": 1
  }
}
```

**Outcomes per record:**
- `activated` — transaction confirmed on-chain, payment verified, subscription promoted to active
- `failed` — transaction definitively failed (not found on-chain, on-chain error, or exceeded 5 retry attempts); status set to `failed` permanently
- `pending` — transaction still processing (not yet `confirmed`); left for the next cycle
- `skipped` — unexpected RPC or verification error; will be retried on next call

**Note:** In production this endpoint would be restricted by authentication or invoked exclusively by a scheduler (cron, Kubernetes CronJob). It is publicly exposed in this thesis project for demonstration purposes.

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