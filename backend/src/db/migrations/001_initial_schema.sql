-- ---------------------------------------------------------------
-- 001_initial_schema.sql
-- Initial PostgreSQL schema for the Solana Subscription dApp.
-- Applied automatically on first startup if the table is absent.
-- ---------------------------------------------------------------

-- subscriptions table:
--   wallet_address         : user's Solana public key (primary identifier)
--   tx_signature           : on-chain transaction signature (proof of payment)
--   amount_sol             : SOL paid — stored for auditing
--   status                 : lifecycle state —
--                              'pending'   → waiting for on-chain confirmation
--                              'active'    → confirmed, subscription is live
--                              'expired'   → past the expiry date
--                              'cancelled' → manually cancelled by user
--   created_at / expires_at: full timestamps with timezone
--   confirmed_at           : set when on-chain confirmation succeeds
--   cancelled_at           : set when the user cancels
--   parent_subscription_id : links a renewal to the subscription it extends;
--                            NULL for first-time subscriptions

CREATE TABLE IF NOT EXISTS subscriptions (
  id                     SERIAL PRIMARY KEY,
  wallet_address         TEXT         NOT NULL,
  tx_signature           TEXT         NOT NULL UNIQUE,
  amount_sol             NUMERIC(12, 9) NOT NULL,
  status                 TEXT         NOT NULL DEFAULT 'pending',
  created_at             TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  expires_at             TIMESTAMPTZ  NOT NULL,
  confirmed_at           TIMESTAMPTZ,
  cancelled_at           TIMESTAMPTZ,
  parent_subscription_id INTEGER REFERENCES subscriptions(id)
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_wallet
  ON subscriptions(wallet_address);

CREATE INDEX IF NOT EXISTS idx_subscriptions_signature
  ON subscriptions(tx_signature);
