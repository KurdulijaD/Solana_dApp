// subscriptionRepository.js
//
// All SQL for the subscriptions table lives here — nothing else.
// No business logic, no logging, no error translation.
// Service layer calls these functions; this layer calls the DB.

const { query } = require('./database');

// -------------------------------------------------------------------
// findById
// -------------------------------------------------------------------

async function findById(id) {
  const { rows } = await query(
    'SELECT * FROM subscriptions WHERE id = $1',
    [id]
  );
  return rows[0] || null;
}

// -------------------------------------------------------------------
// findBySignature
// -------------------------------------------------------------------

async function findBySignature(txSignature) {
  const { rows } = await query(
    'SELECT * FROM subscriptions WHERE tx_signature = $1',
    [txSignature]
  );
  return rows[0] || null;
}

// -------------------------------------------------------------------
// findActiveByWallet
// -------------------------------------------------------------------
// Returns the active, non-expired subscription with the latest expiry.
// Excludes cancelled and expired records.

async function findActiveByWallet(walletAddress) {
  const { rows } = await query(
    `SELECT *
     FROM subscriptions
     WHERE wallet_address = $1
       AND status = 'active'
       AND expires_at > NOW()
     ORDER BY expires_at DESC
     LIMIT 1`,
    [walletAddress]
  );
  return rows[0] || null;
}

// -------------------------------------------------------------------
// findAllByWallet
// -------------------------------------------------------------------
// Returns every subscription record for a wallet, all statuses,
// newest first.

async function findAllByWallet(walletAddress) {
  const { rows } = await query(
    `SELECT *
     FROM subscriptions
     WHERE wallet_address = $1
     ORDER BY created_at DESC`,
    [walletAddress]
  );
  return rows;
}

// -------------------------------------------------------------------
// existsBySignature
// -------------------------------------------------------------------
// Returns true if a record with this signature already exists.

async function existsBySignature(txSignature) {
  const { rows } = await query(
    'SELECT id FROM subscriptions WHERE tx_signature = $1',
    [txSignature]
  );
  return rows.length > 0;
}

// -------------------------------------------------------------------
// create
// -------------------------------------------------------------------
// Inserts a new subscription row and returns the created record.

async function create({ walletAddress, txSignature, amountSol, expiresAt, parentSubscriptionId }) {
  const { rows } = await query(
    `INSERT INTO subscriptions
       (wallet_address, tx_signature, amount_sol, status, expires_at, parent_subscription_id)
     VALUES ($1, $2, $3, 'pending', $4, $5)
     RETURNING *`,
    [walletAddress, txSignature, amountSol, expiresAt, parentSubscriptionId]
  );
  return rows[0];
}

// -------------------------------------------------------------------
// activate
// -------------------------------------------------------------------
// Transitions status from 'pending' → 'active'.
// Returns the updated row, or null if no matching pending row was found.

async function activate(txSignature) {
  const { rows } = await query(
    `UPDATE subscriptions
     SET status = 'active', confirmed_at = NOW()
     WHERE tx_signature = $1 AND status = 'pending'
     RETURNING *`,
    [txSignature]
  );
  return rows[0] || null;
}

// -------------------------------------------------------------------
// cancel
// -------------------------------------------------------------------
// Transitions status from 'active' → 'cancelled' for a given wallet.
// Returns the updated row, or null if no matching active row was found.

async function cancel(walletAddress) {
  const { rows } = await query(
    `UPDATE subscriptions
     SET status = 'cancelled', cancelled_at = NOW()
     WHERE wallet_address = $1
       AND status = 'active'
       AND expires_at > NOW()
     RETURNING *`,
    [walletAddress]
  );
  return rows[0] || null;
}

// -------------------------------------------------------------------
// markExpired
// -------------------------------------------------------------------
// Bulk-transitions all overdue active subscriptions to 'expired'.
// Returns the number of rows updated.

async function markExpired() {
  const { rowCount } = await query(
    `UPDATE subscriptions
     SET status = 'expired'
     WHERE status = 'active'
       AND expires_at <= NOW()`
  );
  return rowCount;
}

module.exports = {
  findById,
  findBySignature,
  findActiveByWallet,
  findAllByWallet,
  existsBySignature,
  create,
  activate,
  cancel,
  markExpired,
};
