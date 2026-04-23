const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = path.join(__dirname, '../../data/subscriptions.db');

let db;

function getDb() {
  if (!db) {
    // Create the data directory if it doesn't exist
    const fs = require('fs');
    const dataDir = path.dirname(DB_PATH);
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    db = new Database(DB_PATH);

    // Enable WAL mode for better performance and concurrency
    db.pragma('journal_mode = WAL');

    initializeSchema(db);
    console.log(`[DB] SQLite database initialized at: ${DB_PATH}`);
  }

  return db;
}

function initializeSchema(db) {
  // subscriptions table:
  // - wallet_address: the user's Solana public key (primary identifier)
  // - tx_signature:   the on-chain transaction signature (proof of payment)
  // - amount_sol:     how much SOL was paid (stored for auditing)
  // - status:         'pending' → waiting for on-chain confirmation
  //                   'active'  → confirmed on chain, subscription is live
  //                   'expired' → past the expiry date
  // - created_at / expires_at: ISO 8601 timestamps

  db.exec(`
    CREATE TABLE IF NOT EXISTS subscriptions (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      wallet_address  TEXT NOT NULL,
      tx_signature    TEXT NOT NULL UNIQUE,
      amount_sol      REAL NOT NULL,
      status          TEXT NOT NULL DEFAULT 'pending',
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at      TEXT NOT NULL,
      confirmed_at    TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_subscriptions_wallet
      ON subscriptions(wallet_address);

    CREATE INDEX IF NOT EXISTS idx_subscriptions_signature
      ON subscriptions(tx_signature);
  `);
}

module.exports = { getDb };