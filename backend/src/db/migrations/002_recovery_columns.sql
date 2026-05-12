-- ---------------------------------------------------------------
-- 002_recovery_columns.sql
-- Adds columns and an index to support the reconciliation worker.
--
-- The recovery worker inspects 'pending' subscriptions that have
-- been sitting unresolved longer than the grace period, queries
-- Solana for their on-chain status, and either activates or fails
-- them. These columns track that process.
--
-- Safe to run multiple times — all operations use IF NOT EXISTS.
-- ---------------------------------------------------------------

-- recovery_attempts: how many times the worker has checked this record.
--   Used to cap retries and prevent a broken record from looping forever.
ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS recovery_attempts INTEGER NOT NULL DEFAULT 0;

-- last_recovery_attempt_at: timestamp of the most recent worker check.
--   Useful for debugging and for understanding how long recovery took.
ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS last_recovery_attempt_at TIMESTAMPTZ;

-- recovery_notes: freeform text set by the worker to explain the outcome.
--   Examples: "Activated by recovery worker", "Signature not found on chain",
--   "Exceeded maximum recovery attempts".
--   Also shown as a tooltip in the history table during the thesis demo.
ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS recovery_notes TEXT;

-- Partial index on pending records only.
-- Because the worker only ever queries WHERE status = 'pending',
-- a partial index is much smaller and faster than a full index on (status).
-- Including created_at supports ORDER BY created_at ASC efficiently.
CREATE INDEX IF NOT EXISTS idx_subscriptions_pending_recovery
  ON subscriptions(status, created_at)
  WHERE status = 'pending';

-- Note: 'failed' is a new value for the status column.
-- The column is plain TEXT with no CHECK constraint, so no schema
-- change is required — the value is simply documented here.
-- Possible status values after this migration:
--   'pending'   → waiting for on-chain confirmation
--   'active'    → confirmed and live
--   'expired'   → past expiry date
--   'cancelled' → cancelled by the user
--   'failed'    → unrecoverable; set by the recovery worker
