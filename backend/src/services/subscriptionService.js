// subscriptionService.js
//
// Subscription business logic lives here.
// This layer decides WHAT to do; subscriptionRepository decides HOW to store it.
// No SQL here — all DB access goes through the repository.

const repo = require('../db/subscriptionRepository');

require('dotenv').config();

const DURATION_DAYS = parseInt(process.env.SUBSCRIPTION_DURATION_DAYS || '30', 10);
const PRICE_SOL     = parseFloat(process.env.SUBSCRIPTION_PRICE_SOL   || '0.01');

// -------------------------------------------------------------------
// createPendingSubscription
// -------------------------------------------------------------------
// Stores a 'pending' record right after the user initiates a payment.
// Saving it immediately means we can recover if the server crashes
// between transaction submission and on-chain confirmation.
//
// For renewals, pass the parent subscription's id so the expiry date
// is calculated from the parent's expires_at rather than from NOW().
// This ensures the user does not lose any remaining days.
//
// @param {string}      walletAddress        - User's Solana public key
// @param {string}      txSignature          - On-chain transaction signature
// @param {number|null} parentSubscriptionId - Set for renewals; null otherwise
// @returns {object}                         - The created subscription record

async function createPendingSubscription(walletAddress, txSignature, parentSubscriptionId = null) {
  let expiresAt;

  if (parentSubscriptionId !== null) {
    // Renewal — extend from the parent's expiry, not from today
    const parent = await repo.findById(parentSubscriptionId);
    if (!parent) {
      throw new Error(`Parent subscription ${parentSubscriptionId} not found`);
    }
    expiresAt = new Date(parent.expires_at);
    expiresAt.setDate(expiresAt.getDate() + DURATION_DAYS);
  } else {
    // New subscription — start the clock from now
    expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + DURATION_DAYS);
  }

  return repo.create({
    walletAddress,
    txSignature,
    amountSol: PRICE_SOL,
    expiresAt: expiresAt.toISOString(),
    parentSubscriptionId,
  });
}

// -------------------------------------------------------------------
// activateSubscription
// -------------------------------------------------------------------
// Called after on-chain confirmation succeeds.
// Transitions status from 'pending' → 'active'.
//
// @param {string} txSignature
// @returns {object} - The updated subscription record

async function activateSubscription(txSignature) {
  const subscription = await repo.activate(txSignature);

  if (!subscription) {
    // Already active (e.g. duplicate confirm call) — return the existing row
    console.warn(`[SubscriptionService] No pending row for signature: ${txSignature}`);
    return repo.findBySignature(txSignature);
  }

  return subscription;
}

// -------------------------------------------------------------------
// cancelSubscription
// -------------------------------------------------------------------
// Marks the wallet's active subscription as 'cancelled'.
// Access is revoked immediately — no SOL refund is issued.
//
// @param {string} walletAddress
// @returns {object} - The cancelled subscription record

async function cancelSubscription(walletAddress) {
  const subscription = await repo.cancel(walletAddress);

  if (!subscription) {
    throw new Error('No active subscription found for this wallet');
  }

  console.log(`[SubscriptionService] Subscription cancelled for wallet: ${walletAddress}`);
  return subscription;
}

// -------------------------------------------------------------------
// getActiveSubscription
// -------------------------------------------------------------------
// Returns the currently active, non-expired subscription for a wallet.
//
// @param {string} walletAddress
// @returns {object|null}

async function getActiveSubscription(walletAddress) {
  return repo.findActiveByWallet(walletAddress);
}

// -------------------------------------------------------------------
// getAllSubscriptionsForWallet
// -------------------------------------------------------------------
// Returns every subscription record for a wallet (all statuses).
// Useful for the thesis demo — shows the full payment history.

async function getAllSubscriptionsForWallet(walletAddress) {
  return repo.findAllByWallet(walletAddress);
}

// -------------------------------------------------------------------
// markExpiredSubscriptions
// -------------------------------------------------------------------
// Bulk-expires subscriptions that have passed their expiry date.
// In production you'd run this as a cron job (e.g. every hour).
// For the thesis demo, call it manually via the admin endpoint.

async function markExpiredSubscriptions() {
  const count = await repo.markExpired();
  console.log(`[SubscriptionService] Marked ${count} subscription(s) as expired.`);
  return count;
}

// -------------------------------------------------------------------
// checkForDuplicateSignature
// -------------------------------------------------------------------
// Prevents the same on-chain signature from being recorded twice.

async function checkForDuplicateSignature(txSignature) {
  return repo.existsBySignature(txSignature);
}

// -------------------------------------------------------------------
// getSubscriptionBySignature
// -------------------------------------------------------------------

async function getSubscriptionBySignature(txSignature) {
  return repo.findBySignature(txSignature);
}

module.exports = {
  PRICE_SOL,
  DURATION_DAYS,
  createPendingSubscription,
  activateSubscription,
  cancelSubscription,
  getSubscriptionBySignature,
  getActiveSubscription,
  getAllSubscriptionsForWallet,
  markExpiredSubscriptions,
  checkForDuplicateSignature,
};
