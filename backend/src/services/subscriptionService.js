// This service handles all subscription business logic and database operations.
// It sits between the route handlers and the database — routes call this,
// this calls the DB. Keep Solana logic in solanaService, DB logic here.

const { getDb } = require('../db/database');

require('dotenv').config();

const DURATION_DAYS = parseInt(process.env.SUBSCRIPTION_DURATION_DAYS || '30', 10);
const PRICE_SOL = parseFloat(process.env.SUBSCRIPTION_PRICE_SOL || '0.01');

// -------------------------------------------------------------------
// createPendingSubscription
// -------------------------------------------------------------------
// Called right after the user initiates a subscribe request.
// We store a 'pending' record immediately — this way if something
// crashes between submission and confirmation, we can still recover.
//
// @param {string} walletAddress  - User's Solana public key
// @param {string} txSignature    - On-chain transaction signature
// @returns {object}              - The created subscription record

function createPendingSubscription(walletAddress, txSignature) {
  const db = getDb();

  // Calculate expiry based on current time + configured duration
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + DURATION_DAYS);

  const stmt = db.prepare(`
    INSERT INTO subscriptions (wallet_address, tx_signature, amount_sol, status, expires_at)
    VALUES (?, ?, ?, 'pending', ?)
  `);

  const result = stmt.run(
    walletAddress,
    txSignature,
    PRICE_SOL,
    expiresAt.toISOString()
  );

  return getSubscriptionById(result.lastInsertRowid);
}

// -------------------------------------------------------------------
// activateSubscription
// -------------------------------------------------------------------
// Called after on-chain confirmation is successful.
// Updates status from 'pending' → 'active' and records the confirmation time.
//
// @param {string} txSignature - The signature to look up and activate

function activateSubscription(txSignature) {
  const db = getDb();

  const stmt = db.prepare(`
    UPDATE subscriptions
    SET status = 'active', confirmed_at = datetime('now')
    WHERE tx_signature = ? AND status = 'pending'
  `);

  const result = stmt.run(txSignature);

  if (result.changes === 0) {
    // Either already active, or signature not found
    console.warn(`[SubscriptionService] No pending subscription found for signature: ${txSignature}`);
  }

  return getSubscriptionBySignature(txSignature);
}

// -------------------------------------------------------------------
// getActiveSubscription
// -------------------------------------------------------------------
// Returns the currently active subscription for a wallet, if any.
// We check both status = 'active' AND expires_at > now to be safe.
// The 'expired' status cleanup could be handled by a cron job in production.
//
// @param {string} walletAddress
// @returns {object|null}

function getActiveSubscription(walletAddress) {
  const db = getDb();

  const stmt = db.prepare(`
    SELECT *
    FROM subscriptions
    WHERE wallet_address = ?
      AND status = 'active'
      AND expires_at > datetime('now')
    ORDER BY expires_at DESC
    LIMIT 1
  `);

  return stmt.get(walletAddress) || null;
}

// -------------------------------------------------------------------
// getAllSubscriptionsForWallet
// -------------------------------------------------------------------
// Returns full history of subscriptions for a wallet.
// Useful for the thesis demo — shows all past transactions.

function getAllSubscriptionsForWallet(walletAddress) {
  const db = getDb();

  const stmt = db.prepare(`
    SELECT *
    FROM subscriptions
    WHERE wallet_address = ?
    ORDER BY created_at DESC
  `);

  return stmt.all(walletAddress);
}

// -------------------------------------------------------------------
// markExpiredSubscriptions
// -------------------------------------------------------------------
// A utility to bulk-expire subscriptions that have passed their expiry date.
// In production you'd run this as a cron job (e.g. every hour).
// For the thesis demo you can call it manually via an admin endpoint.

function markExpiredSubscriptions() {
  const db = getDb();

  const stmt = db.prepare(`
    UPDATE subscriptions
    SET status = 'expired'
    WHERE status = 'active'
      AND expires_at <= datetime('now')
  `);

  const result = stmt.run();
  console.log(`[SubscriptionService] Marked ${result.changes} subscription(s) as expired.`);
  return result.changes;
}

// -------------------------------------------------------------------
// checkForDuplicateSignature
// -------------------------------------------------------------------
// Prevents the same transaction signature from being used twice.
// Without this, someone could resubmit an old confirmed signature.

function checkForDuplicateSignature(txSignature) {
  const db = getDb();
  const stmt = db.prepare('SELECT id FROM subscriptions WHERE tx_signature = ?');
  return stmt.get(txSignature) !== undefined;
}

// -------------------------------------------------------------------
// Internal helpers
// -------------------------------------------------------------------

function getSubscriptionById(id) {
  const db = getDb();
  return db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(id);
}

function getSubscriptionBySignature(txSignature) {
  const db = getDb();
  return db.prepare('SELECT * FROM subscriptions WHERE tx_signature = ?').get(txSignature);
}

module.exports = {
  PRICE_SOL,
  DURATION_DAYS,
  createPendingSubscription,
  activateSubscription,
  getSubscriptionBySignature,
  getActiveSubscription,
  getAllSubscriptionsForWallet,
  markExpiredSubscriptions,
  checkForDuplicateSignature,
};