// recoveryService.js
//
// ---------------------------------------------------------------
// WHY THIS EXISTS — THE FUNDAMENTAL PROBLEM
// ---------------------------------------------------------------
// Every subscription payment involves two separate, non-atomic systems:
// the PostgreSQL database and the Solana blockchain. There is no way to
// wrap both a "write to DB" and a "broadcast to Solana" inside a single
// transaction that either fully succeeds or fully rolls back.
//
// The normal happy path is:
//   1. Frontend signs and broadcasts the transaction via Phantom
//   2. Backend receives the signature, creates a 'pending' DB record
//   3. Backend polls Solana until the transaction is confirmed
//   4. Backend activates the subscription in the DB
//
// If the backend crashes, loses network connectivity, or times out
// between steps 2 and 4, the DB row stays 'pending' forever even
// though the transaction may have succeeded on-chain. These rows are
// called "orphaned pending" records.
//
// ---------------------------------------------------------------
// HOW RECONCILIATION WORKS
// ---------------------------------------------------------------
// When runRecoveryCycle() is called, it fetches all pending records
// older than PENDING_GRACE_PERIOD_SEC seconds (allowing normal flows
// to complete before the worker touches them) and calls reconcileOne()
// for each.
//
// For each record, reconcileOne() queries Solana for the transaction
// status and applies one of three outcomes:
//
//   'activated' — Transaction succeeded on-chain, payment verified,
//                 subscription promoted to 'active'.
//
//   'failed'    — Transaction definitively failed: not found on chain,
//                 rejected by validators, or exceeded retry limit.
//                 Status set to 'failed' so the record is never
//                 retried again.
//
//   'pending'   — Transaction is still being processed by Solana
//                 (status is 'processed' but not yet 'confirmed').
//                 Leave for the next cycle.
//
//   'skipped'   — Unexpected error (RPC failure, etc.). Logged but
//                 not counted as a failure so the record is retried.
//
// ---------------------------------------------------------------
// WHY WE INCREMENT THE COUNTER BEFORE THE WORK
// ---------------------------------------------------------------
// incrementRecoveryAttempt() is called at the start of reconcileOne(),
// before any Solana RPC call. If the process crashes mid-attempt, the
// counter is already incremented. This ensures that a record stuck in
// an error state cannot cause infinite retries — it will eventually
// reach MAX_RECOVERY_ATTEMPTS and be permanently failed.
//
// If we incremented AFTER the work, a crash would leave the counter
// unchanged and the same record would be retried indefinitely.
//
// ---------------------------------------------------------------
// WHY THERE IS A MAX ATTEMPT LIMIT
// ---------------------------------------------------------------
// Without a cap, a record whose signature was never indexed by the RPC
// node (e.g., it was broadcast but immediately dropped) would be checked
// forever. MAX_RECOVERY_ATTEMPTS bounds the number of Solana RPC calls
// per orphaned record and ensures the worker always terminates.
//
// ---------------------------------------------------------------
// WHY SCHEDULING IS OUT OF SCOPE
// ---------------------------------------------------------------
// Scheduling (cron, setInterval, Kubernetes CronJob) is an operational
// concern that depends on the deployment environment. For this thesis
// the worker is deliberately invoked manually via POST /api/subscription/recover.
// This makes the recovery mechanism fully observable and testable without
// requiring an external scheduler.
// ---------------------------------------------------------------

const repo                  = require('../db/subscriptionRepository');
const solanaService         = require('./solanaService');
const subscriptionService   = require('./subscriptionService');

const PENDING_GRACE_PERIOD_SEC = 90;   // seconds a pending record must age before recovery touches it
const MAX_RECOVERY_ATTEMPTS    = 5;    // after this many attempts a record is permanently failed
const CYCLE_BATCH_LIMIT        = 100;  // max records processed in one cycle

// -------------------------------------------------------------------
// runRecoveryCycle
// -------------------------------------------------------------------
// Entry point for the recovery worker. Fetches all stale pending records
// and attempts to resolve each one.
//
// Returns a summary object: { checked, activated, failed, pending, skipped }
// Returns null if a cycle-level error prevents the batch query from running.

async function runRecoveryCycle() {
  try {
    const records = await repo.findStalePendingRecords(
      PENDING_GRACE_PERIOD_SEC,
      CYCLE_BATCH_LIMIT
    );

    const summary = { checked: records.length, activated: 0, failed: 0, pending: 0, skipped: 0 };

    for (const record of records) {
      const outcome = await reconcileOne(record);
      summary[outcome] += 1;
    }

    console.log(
      `[Recovery] Cycle complete — checked: ${summary.checked}, ` +
      `activated: ${summary.activated}, failed: ${summary.failed}, ` +
      `pending: ${summary.pending}, skipped: ${summary.skipped}`
    );

    return summary;

  } catch (err) {
    console.error('[Recovery] Cycle-level failure:', err.message);
    return null;
  }
}

// -------------------------------------------------------------------
// activateAndAnnotate  (private helper)
// -------------------------------------------------------------------
// Shared activation path used by both stages of reconcileOne.
// Verifies the payment on-chain, promotes the record to 'active',
// and writes a recovery note so the history table shows how the
// subscription was activated.

async function activateAndAnnotate(record) {
  await solanaService.verifyPayment(
    record.tx_signature,
    record.wallet_address,
    subscriptionService.PRICE_SOL
  );
  await subscriptionService.activateSubscription(record.tx_signature);
  await repo.annotateRecovery(record.id, 'Activated by recovery worker');
  console.log(`[Recovery] Record ${record.id} — successfully activated`);
  return 'activated';
}

// -------------------------------------------------------------------
// reconcileOne
// -------------------------------------------------------------------
// Attempts to resolve a single orphaned pending record.
// Returns one of: 'activated' | 'failed' | 'pending' | 'skipped'
// Never throws — errors are caught and returned as 'skipped' so one
// bad record cannot abort the rest of the cycle.
//
// ---------------------------------------------------------------
// WHY THIS USES A TWO-STAGE LOOKUP
// ---------------------------------------------------------------
// Stage 1 calls getSignatureStatuses, which queries Solana's recent
// status cache. That cache retains entries for approximately 150 slots
// (~60-90 seconds at Solana's ~400ms slot time). For transactions still
// within that window this call is fast and cheap.
//
// However, the recovery worker by definition only processes records
// older than PENDING_GRACE_PERIOD_SEC (90 seconds). This means every
// record the worker handles is at or beyond the cache retention window.
// getSignatureStatuses returning null therefore does NOT mean the
// transaction was never broadcast — it may simply mean the transaction
// is too old to appear in the cache.
//
// Stage 2 falls back to getTransaction, which queries the full
// transaction ledger and can find permanently recorded transactions
// regardless of age.
//
// This two-stage approach was introduced after a real bug discovered
// during testing: a transaction finalized at 00:13:09 was checked by
// the recovery worker at 00:24:43 (11+ minutes later). Stage 1 returned
// null; the original single-stage code incorrectly marked the record as
// failed. The on-chain explorer showed the transaction as FINALIZED with
// MAX confirmations. Stage 2 correctly finds such transactions.
// ---------------------------------------------------------------

async function reconcileOne(record) {
  // ---- Guard: exceeded retry limit ---------------------------------
  // Check this BEFORE incrementing — if the record is already at the
  // limit, we should fail it without burning another attempt.
  if (record.recovery_attempts >= MAX_RECOVERY_ATTEMPTS) {
    await repo.markAsFailed(record.id, 'Exceeded maximum recovery attempts');
    console.log(`[Recovery] Record ${record.id} — exceeded max attempts, marked as failed`);
    return 'failed';
  }

  // ---- Increment attempt counter BEFORE external work --------------
  // See module header for the reasoning.
  await repo.incrementRecoveryAttempt(record.id);
  console.log(
    `[Recovery] Reconciling record ${record.id} ` +
    `(wallet: ${record.wallet_address.slice(0, 8)}…, ` +
    `attempt: ${record.recovery_attempts + 1})`
  );

  try {

    // ================================================================
    // STAGE 1 — Recent status cache
    // Fast and cheap. Covers transactions submitted within the last
    // ~60-90 seconds. searchTransactionHistory: false keeps this call
    // scoped to the cache only; the full ledger query is Stage 2.
    // ================================================================
    const { value } = await solanaService.connection.getSignatureStatuses(
      [record.tx_signature],
      { searchTransactionHistory: false }
    );
    const status = value[0];

    if (status) {
      // ---- Found in cache: check for on-chain failure --------------
      if (status.err) {
        const reason = `Transaction failed on-chain: ${JSON.stringify(status.err)}`;
        await repo.markAsFailed(record.id, reason);
        console.log(`[Recovery] Record ${record.id} — ${reason}`);
        return 'failed';
      }

      // ---- Found in cache: still processing -----------------------
      if (
        status.confirmationStatus !== 'confirmed' &&
        status.confirmationStatus !== 'finalized'
      ) {
        console.log(
          `[Recovery] Record ${record.id} — still processing ` +
          `(confirmationStatus: ${status.confirmationStatus})`
        );
        return 'pending';
      }

      // ---- Found in cache: confirmed → activate -------------------
      return activateAndAnnotate(record);
    }

    // ================================================================
    // STAGE 2 — Full ledger lookup
    // Reached when Stage 1 returned null, meaning the transaction is
    // either older than the status cache window or was never broadcast.
    // getTransaction queries the permanent ledger, so age is irrelevant.
    // ================================================================
    console.log(`[Recovery] Record ${record.id} — not in recent cache, checking ledger history`);

    const tx = await solanaService.connection.getTransaction(
      record.tx_signature,
      { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }
    );

    // ---- Not in ledger either: genuinely never broadcast ------------
    if (!tx) {
      const reason = 'Signature not found in ledger (never broadcast or blockhash expired)';
      await repo.markAsFailed(record.id, reason);
      console.log(`[Recovery] Record ${record.id} — ${reason}`);
      return 'failed';
    }

    // ---- In ledger but failed on-chain ------------------------------
    if (tx.meta?.err) {
      const reason = `Transaction failed on-chain: ${JSON.stringify(tx.meta.err)}`;
      await repo.markAsFailed(record.id, reason);
      console.log(`[Recovery] Record ${record.id} — ${reason}`);
      return 'failed';
    }

    // ---- In ledger and succeeded → activate -------------------------
    return activateAndAnnotate(record);

  } catch (err) {
    // Unexpected error (RPC timeout, verification failure, etc.).
    // Log it but don't mark as failed — the record will be retried
    // on the next cycle until MAX_RECOVERY_ATTEMPTS is reached.
    console.error(`[Recovery] Record ${record.id} — unexpected error:`, err.message);
    return 'skipped';
  }
}

module.exports = {
  runRecoveryCycle,
  reconcileOne,
};
