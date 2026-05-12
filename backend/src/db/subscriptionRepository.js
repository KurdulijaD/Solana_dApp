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

// -------------------------------------------------------------------
// findStalePendingRecords
// -------------------------------------------------------------------
// Returns pending records whose created_at is older than gracePeriodSeconds.
// Ordered oldest-first so the worker processes the most-delayed records
// first. Limited to avoid a single cycle overwhelming the RPC endpoint.

async function findStalePendingRecords(gracePeriodSeconds, limit) {
  const { rows } = await query(
    `SELECT *
     FROM subscriptions
     WHERE status = 'pending'
       AND created_at < NOW() - ($1 * INTERVAL '1 second')
     ORDER BY created_at ASC
     LIMIT $2`,
    [gracePeriodSeconds, limit]
  );
  return rows;
}

// -------------------------------------------------------------------
// incrementRecoveryAttempt
// -------------------------------------------------------------------
// Bumps the attempt counter and records the timestamp of this attempt.
// Called BEFORE doing any external work in the recovery cycle — see
// recoveryService.js for the reasoning.

async function incrementRecoveryAttempt(id) {
  await query(
    `UPDATE subscriptions
     SET recovery_attempts          = recovery_attempts + 1,
         last_recovery_attempt_at   = NOW()
     WHERE id = $1`,
    [id]
  );
}

// -------------------------------------------------------------------
// markAsFailed
// -------------------------------------------------------------------
// Transitions status to 'failed' and stores the failure reason.
// The WHERE clause guards against overwriting a non-pending row in
// case of a concurrent recovery cycle or manual DB intervention.
// Returns true if a row was actually updated, false otherwise.

async function markAsFailed(id, reason) {
  const { rowCount } = await query(
    `UPDATE subscriptions
     SET status = 'failed', recovery_notes = $2
     WHERE id = $1 AND status = 'pending'`,
    [id, reason]
  );
  return rowCount > 0;
}

// -------------------------------------------------------------------
// annotateRecovery
// -------------------------------------------------------------------
// Sets recovery_notes on a record after successful recovery.
// No status filter — the row will already be 'active' at this point.

async function annotateRecovery(id, note) {
  await query(
    `UPDATE subscriptions
     SET recovery_notes = $2
     WHERE id = $1`,
    [id, note]
  );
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
  findStalePendingRecords,
  incrementRecoveryAttempt,
  markAsFailed,
  annotateRecovery,
};
