// API Endpoints:
//
//   POST /api/subscription/create-transaction
//     Step 1 of the subscribe flow. Frontend sends wallet address,
//     backend returns an unsigned transaction (base64).
//
//   POST /api/subscription/confirm
//     Used after Phantom's signAndSendTransaction. Frontend sends the
//     on-chain signature; backend polls for confirmation, verifies the
//     payment, and activates (or renews) the subscription.
//     Pass parentSubscriptionId in the body to indicate a renewal.
//
//   POST /api/subscription/create-renewal-transaction
//     Same as create-transaction but only works when the wallet already
//     has an active subscription. Returns parentSubscriptionId so the
//     frontend can pass it to /confirm.
//
//   POST /api/subscription/cancel
//     Cancels the active subscription immediately. No refund is issued.
//
//   GET  /api/subscription/status/:walletAddress
//     Returns current subscription state for a wallet.
//
//   GET  /api/subscription/history/:walletAddress
//     Returns all subscription records for a wallet (all statuses).
//
//   POST /api/subscription/expire (admin utility)
//     Manually triggers expiry check. Useful during thesis demo.
//
//   POST /api/subscription/submit (legacy — kept for reference)
//     Original submit endpoint from the backend-submission flow.
//     No longer called by the frontend after moving to signAndSendTransaction,
//     but left in place so the old flow can be tested if needed.

const express = require('express');
const router  = express.Router();

const solanaService       = require('../services/solanaService');
const subscriptionService = require('../services/subscriptionService');
const recoveryService     = require('../services/recoveryService');

// -------------------------------------------------------------------
// POST /api/subscription/create-transaction
// -------------------------------------------------------------------
// Body:     { walletAddress: string }
// Response: { transaction: string (base64), priceSOL, durationDays }

router.post('/create-transaction', async (req, res) => {
  try {
    const { walletAddress } = req.body;

    if (!walletAddress) {
      return res.status(400).json({ error: 'walletAddress is required' });
    }

    // Reject if wallet already has an active subscription
    const existing = await subscriptionService.getActiveSubscription(walletAddress);
    if (existing) {
      return res.status(409).json({
        error: 'Wallet already has an active subscription',
        subscription: existing,
      });
    }

    // Verify the wallet has enough SOL before building the transaction
    await solanaService.checkSufficientBalance(walletAddress, subscriptionService.PRICE_SOL);

    const transactionBase64 = await solanaService.createSubscriptionTransaction(
      walletAddress,
      subscriptionService.PRICE_SOL
    );

    console.log(`[Route] Created transaction for wallet: ${walletAddress}`);

    res.json({
      transaction:  transactionBase64,
      priceSOL:     subscriptionService.PRICE_SOL,
      durationDays: subscriptionService.DURATION_DAYS,
    });
  } catch (err) {
    console.error('[Route] create-transaction error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------------
// POST /api/subscription/create-renewal-transaction
// -------------------------------------------------------------------
// Identical to create-transaction, but requires an active subscription.
// Returns parentSubscriptionId so /confirm knows to calculate the new
// expiry from the parent's expires_at rather than from NOW().
//
// Body:     { walletAddress: string }
// Response: { transaction, priceSOL, durationDays,
//             parentSubscriptionId, currentExpiresAt, newExpiresAt }

router.post('/create-renewal-transaction', async (req, res) => {
  try {
    const { walletAddress } = req.body;

    if (!walletAddress) {
      return res.status(400).json({ error: 'walletAddress is required' });
    }

    // Must have an active subscription to renew
    const active = await subscriptionService.getActiveSubscription(walletAddress);
    if (!active) {
      return res.status(409).json({ error: 'No active subscription found to renew' });
    }

    await solanaService.checkSufficientBalance(walletAddress, subscriptionService.PRICE_SOL);

    const transactionBase64 = await solanaService.createSubscriptionTransaction(
      walletAddress,
      subscriptionService.PRICE_SOL
    );

    // Pre-calculate the new expiry so the frontend can show it to the user
    const currentExpiresAt = new Date(active.expires_at);
    const newExpiresAt = new Date(currentExpiresAt);
    newExpiresAt.setDate(newExpiresAt.getDate() + subscriptionService.DURATION_DAYS);

    console.log(`[Route] Created renewal transaction for wallet: ${walletAddress}`);

    res.json({
      transaction:           transactionBase64,
      priceSOL:              subscriptionService.PRICE_SOL,
      durationDays:          subscriptionService.DURATION_DAYS,
      parentSubscriptionId:  active.id,
      currentExpiresAt:      currentExpiresAt.toISOString(),
      newExpiresAt:          newExpiresAt.toISOString(),
    });
  } catch (err) {
    console.error('[Route] create-renewal-transaction error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------------
// POST /api/subscription/confirm
// -------------------------------------------------------------------
// Used when the frontend uses Phantom's signAndSendTransaction.
// The wallet already submitted the tx to Solana; we poll for
// confirmation, verify the payment, and activate the subscription.
//
// For renewals, include parentSubscriptionId in the body so the
// pending record is linked to the parent and gets the correct expiry.
//
// Body:     { signature, walletAddress, parentSubscriptionId? }
// Response: { success, signature, subscription, explorerUrl }

router.post('/confirm', async (req, res) => {
  const { signature, walletAddress, parentSubscriptionId = null } = req.body;

  if (!signature || !walletAddress) {
    return res.status(400).json({ error: 'signature and walletAddress are required' });
  }

  try {
    // Check for duplicate — the user may have double-clicked
    if (await subscriptionService.checkForDuplicateSignature(signature)) {
      const existing = await subscriptionService.getSubscriptionBySignature(signature);
      return res.json({
        success:     true,
        signature,
        subscription: existing,
        note:        'Already recorded',
        explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
      });
    }

    // Save a pending record immediately so we can recover if we crash
    // between now and when confirmation arrives.
    await subscriptionService.createPendingSubscription(walletAddress, signature, parentSubscriptionId);
    console.log(`[Route] Pending record created for signature: ${signature}`);

    // Poll getSignatureStatuses — we don't have the original blockhash here
    // because Phantom submitted the transaction with its own fresh blockhash.
    const confirmed = await solanaService.waitForConfirmation(signature);

    if (!confirmed) {
      throw new Error('Transaction was not confirmed within the timeout window');
    }

    // Verify the payment amount and destination match what we expect
    await solanaService.verifyPayment(signature, walletAddress, subscriptionService.PRICE_SOL);

    // Transition pending → active
    const subscription = await subscriptionService.activateSubscription(signature);
    const isRenewal = parentSubscriptionId !== null;
    console.log(`[Route] Subscription ${isRenewal ? 'renewed' : 'activated'} for ${walletAddress}`);

    res.json({
      success:     true,
      signature,
      subscription,
      explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
    });

  } catch (err) {
    console.error('[Route] confirm error:', err.message);
    res.status(500).json({ error: err.message, signature });
  }
});

// -------------------------------------------------------------------
// POST /api/subscription/cancel
// -------------------------------------------------------------------
// Cancels the active subscription for a wallet immediately.
// Access is revoked right away — no SOL refund is issued.
//
// Body:     { walletAddress: string }
// Response: { success, subscription }

router.post('/cancel', async (req, res) => {
  const { walletAddress } = req.body;

  if (!walletAddress) {
    return res.status(400).json({ error: 'walletAddress is required' });
  }

  try {
    const subscription = await subscriptionService.cancelSubscription(walletAddress);
    console.log(`[Route] Subscription cancelled for wallet: ${walletAddress}`);

    res.json({ success: true, subscription });
  } catch (err) {
    console.error('[Route] cancel error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------------
// GET /api/subscription/status/:walletAddress
// -------------------------------------------------------------------

router.get('/status/:walletAddress', async (req, res) => {
  try {
    const { walletAddress } = req.params;
    const subscription = await subscriptionService.getActiveSubscription(walletAddress);

    if (!subscription) {
      return res.json({ active: false, subscription: null });
    }

    const expiresAt     = new Date(subscription.expires_at);
    const now           = new Date();
    const daysRemaining = Math.ceil((expiresAt - now) / (1000 * 60 * 60 * 24));

    res.json({
      active: true,
      daysRemaining,
      subscription,
      explorerUrl: `https://explorer.solana.com/tx/${subscription.tx_signature}?cluster=devnet`,
    });
  } catch (err) {
    console.error('[Route] status error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------------
// GET /api/subscription/history/:walletAddress
// -------------------------------------------------------------------

router.get('/history/:walletAddress', async (req, res) => {
  try {
    const { walletAddress } = req.params;
    const history = await subscriptionService.getAllSubscriptionsForWallet(walletAddress);

    res.json({ walletAddress, history });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------------
// POST /api/subscription/expire  (admin utility for demo purposes)
// -------------------------------------------------------------------

router.post('/expire', async (req, res) => {
  try {
    const count = await subscriptionService.markExpiredSubscriptions();
    res.json({ message: `Marked ${count} subscription(s) as expired.` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------------
// POST /api/subscription/submit  (legacy — no longer called by frontend)
// -------------------------------------------------------------------
// Kept for reference and manual testing via the API console.
// The current frontend uses signAndSendTransaction + /confirm instead.

router.post('/submit', async (req, res) => {
  const { signedTransaction, walletAddress } = req.body;

  if (!signedTransaction || !walletAddress) {
    return res.status(400).json({ error: 'signedTransaction and walletAddress are required' });
  }

  let signature;

  try {
    const { Transaction } = require('@solana/web3.js');
    const txBuffer            = Buffer.from(signedTransaction, 'base64');
    const deserializedTx      = Transaction.from(txBuffer);
    const txBlockhash         = deserializedTx.recentBlockhash;
    const txLastValidBlockHeight = deserializedTx.lastValidBlockHeight;

    console.log(`[Route] Submitting tx with blockhash: ${txBlockhash}`);

    signature = await solanaService.submitTransaction(signedTransaction);
    console.log(`[Route] Got signature: ${signature}`);

    if (await subscriptionService.checkForDuplicateSignature(signature)) {
      console.log('[Route] Duplicate signature detected, returning existing record');
      const existing = await subscriptionService.getSubscriptionBySignature(signature);
      return res.status(200).json({
        success:     true,
        signature,
        subscription: existing,
        note:        'Transaction was already processed',
        explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
      });
    }

    await subscriptionService.createPendingSubscription(walletAddress, signature);
    await solanaService.confirmTransaction(signature, txBlockhash, txLastValidBlockHeight);
    await solanaService.verifyPayment(signature, walletAddress, subscriptionService.PRICE_SOL);
    const subscription = await subscriptionService.activateSubscription(signature);

    res.json({
      success:     true,
      signature,
      subscription,
      explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
    });

  } catch (err) {
    console.error('[Route] submit error:', err.message);

    if (err.message.includes('already been processed') && signature) {
      try {
        const existing = await solanaService.getTransactionDetails(signature);
        if (existing && !existing.meta?.err) {
          if (!(await subscriptionService.checkForDuplicateSignature(signature))) {
            await subscriptionService.createPendingSubscription(walletAddress, signature);
          }
          await solanaService.verifyPayment(signature, walletAddress, subscriptionService.PRICE_SOL);
          const subscription = await subscriptionService.activateSubscription(signature);
          return res.json({
            success:     true,
            signature,
            subscription,
            recovered:   true,
            explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
          });
        }
      } catch (recoverErr) {
        console.error('[Route] Recovery failed:', recoverErr.message);
      }
    }

    res.status(500).json({ error: err.message, signature: signature || null });
  }
});

// -------------------------------------------------------------------
// POST /api/subscription/recover  (admin utility)
// -------------------------------------------------------------------
// Manually triggers one reconciliation cycle. The worker inspects all
// 'pending' records older than 90 seconds, queries their on-chain status,
// and either activates or permanently fails them.
//
// In production this endpoint would typically be:
//   a) restricted behind authentication middleware, OR
//   b) not exposed via HTTP at all — invoked exclusively by a scheduler
//      (cron job, Kubernetes CronJob, etc.)
// For this thesis project it is publicly exposed for demonstration purposes.
//
// Response: { success: true, summary: { checked, activated, failed, pending, skipped } }

router.post('/recover', async (req, res) => {
  try {
    console.log('[Route] Recovery cycle triggered manually');
    const summary = await recoveryService.runRecoveryCycle();

    if (!summary) {
      return res.status(500).json({ error: 'Recovery cycle failed — see server logs for details' });
    }

    res.json({ success: true, summary });
  } catch (err) {
    console.error('[Route] recover error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
