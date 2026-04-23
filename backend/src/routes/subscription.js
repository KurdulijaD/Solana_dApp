// API Endpoints:
//
//   POST /api/subscription/create-transaction
//     Step 1 of the flow. Frontend sends wallet address,
//     backend returns an unsigned transaction (base64).
//
//   POST /api/subscription/submit
//     Step 3 of the flow. Frontend sends the signed transaction (base64),
//     backend submits it to Solana, waits for confirmation,
//     then activates the subscription in the DB.
//
//   GET  /api/subscription/status/:walletAddress
//     Check if a wallet has an active subscription. Used by frontend
//     on page load and after subscription is complete.
//
//   GET  /api/subscription/history/:walletAddress
//     Returns all subscription records for a wallet (for demo purposes).
//
//   POST /api/subscription/expire (admin utility)
//     Manually triggers expiry check. Useful during thesis demo.

const express = require('express');
const router = express.Router();

const solanaService = require('../services/solanaService');
const subscriptionService = require('../services/subscriptionService');

// -------------------------------------------------------------------
// POST /api/subscription/create-transaction
// -------------------------------------------------------------------
// Body: { walletAddress: string }
// Response: { transaction: string (base64), blockhash: string, lastValidBlockHeight: number }

router.post('/create-transaction', async (req, res) => {
  try {
    const { walletAddress } = req.body;

    if (!walletAddress) {
      return res.status(400).json({ error: 'walletAddress is required' });
    }

    // Check if wallet already has an active subscription
    const existing = subscriptionService.getActiveSubscription(walletAddress);
    if (existing) {
      return res.status(409).json({
        error: 'Wallet already has an active subscription',
        subscription: existing,
      });
    }

    // Verify the wallet has enough SOL before building the transaction
    await solanaService.checkSufficientBalance(walletAddress, subscriptionService.PRICE_SOL);

    // Build the unsigned transaction
    const transactionBase64 = await solanaService.createSubscriptionTransaction(
      walletAddress,
      subscriptionService.PRICE_SOL
    );

    // We need to return the blockhash + lastValidBlockHeight so we can use
    // them later in confirmTransaction(). We'll re-fetch them from the
    // deserialized transaction. Actually, simpler: let's decode and read back.
    //
    // Note: we decode just to extract metadata for the confirm step.
    // The frontend doesn't need blockhash/lastValidBlockHeight — only the
    // backend does when confirming. So we'll store them temporarily.
    //
    // For simplicity in this thesis project, we re-fetch blockhash at
    // confirm time. This is slightly less efficient but much simpler.

    console.log(`[Route] Created transaction for wallet: ${walletAddress}`);

    res.json({
      transaction: transactionBase64,
      priceSOL: subscriptionService.PRICE_SOL,
      durationDays: subscriptionService.DURATION_DAYS,
    });
  } catch (err) {
    console.error('[Route] create-transaction error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------------
// POST /api/subscription/submit
// -------------------------------------------------------------------
// Body: { signedTransaction: string (base64), walletAddress: string }
// Response: { success: boolean, signature: string, subscription: object }
//
// This is the most critical endpoint. Here's what happens:
//  1. Deserialize and submit the signed transaction to Solana
//  2. Save a 'pending' subscription record immediately
//  3. Wait for on-chain confirmation (this can take 5-30 seconds on devnet)
//  4. Verify the payment details match what we expect
//  5. Activate the subscription in the DB

router.post('/submit', async (req, res) => {
  const { signedTransaction, walletAddress } = req.body;

  if (!signedTransaction || !walletAddress) {
    return res.status(400).json({ error: 'signedTransaction and walletAddress are required' });
  }

  let signature;

  try {
    // Deserialize the signed tx to extract its blockhash.
    // We need the ORIGINAL blockhash for correct confirmation,
    // not a freshly-fetched one.
    const { Transaction } = require('@solana/web3.js');
    const txBuffer = Buffer.from(signedTransaction, 'base64');
    const deserializedTx = Transaction.from(txBuffer);
    const txBlockhash = deserializedTx.recentBlockhash;
    const txLastValidBlockHeight = deserializedTx.lastValidBlockHeight;

    console.log(`[Route] Submitting tx with blockhash: ${txBlockhash}`);

    // Submit to Solana
    signature = await solanaService.submitTransaction(signedTransaction);
    console.log(`[Route] Got signature: ${signature}`);

    // Check for duplicate AFTER we have the signature
    if (subscriptionService.checkForDuplicateSignature(signature)) {
      console.log(`[Route] Duplicate signature detected, returning existing record`);
      const existing = subscriptionService.getSubscriptionBySignature(signature);
      return res.status(200).json({
        success: true,
        signature,
        subscription: existing,
        note: 'Transaction was already processed',
        explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
      });
    }

    // Save pending record
    subscriptionService.createPendingSubscription(walletAddress, signature);

    // Confirm using the ORIGINAL blockhash
    await solanaService.confirmTransaction(signature, txBlockhash, txLastValidBlockHeight);

    // Verify the payment
    await solanaService.verifyPayment(signature, walletAddress, subscriptionService.PRICE_SOL);

    // Activate
    const subscription = subscriptionService.activateSubscription(signature);

    res.json({
      success: true,
      signature,
      subscription,
      explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
    });

  } catch (err) {
    console.error('[Route] submit error:', err.message);

    // Special handling for "already processed" error.
    // If we have a signature, look it up on-chain and try to recover.
    if (err.message.includes('already been processed') && signature) {
      try {
        const existing = await solanaService.getTransactionDetails(signature);
        if (existing && !existing.meta?.err) {
          // The tx actually succeeded. Try to activate the subscription.
          if (!subscriptionService.checkForDuplicateSignature(signature)) {
            subscriptionService.createPendingSubscription(walletAddress, signature);
          }
          await solanaService.verifyPayment(signature, walletAddress, subscriptionService.PRICE_SOL);
          const subscription = subscriptionService.activateSubscription(signature);
          return res.json({
            success: true,
            signature,
            subscription,
            recovered: true,
            explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
          });
        }
      } catch (recoverErr) {
        console.error('[Route] Recovery failed:', recoverErr.message);
      }
    }

    res.status(500).json({
      error: err.message,
      signature: signature || null,
    });
  }
});

// -------------------------------------------------------------------
// GET /api/subscription/status/:walletAddress
// -------------------------------------------------------------------

router.get('/status/:walletAddress', (req, res) => {
  try {
    const { walletAddress } = req.params;
    const subscription = subscriptionService.getActiveSubscription(walletAddress);

    if (!subscription) {
      return res.json({
        active: false,
        subscription: null,
      });
    }

    const expiresAt = new Date(subscription.expires_at);
    const now = new Date();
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

router.get('/history/:walletAddress', (req, res) => {
  try {
    const { walletAddress } = req.params;
    const history = subscriptionService.getAllSubscriptionsForWallet(walletAddress);

    res.json({ walletAddress, history });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------------
// POST /api/subscription/confirm
// -------------------------------------------------------------------
// Used when the frontend uses Phantom's signAndSendTransaction.
// In this flow, the wallet already submitted the tx to Solana and
// we just need to wait for confirmation, verify it, and record it.

router.post('/confirm', async (req, res) => {
  const { signature, walletAddress } = req.body;

  if (!signature || !walletAddress) {
    return res.status(400).json({ error: 'signature and walletAddress are required' });
  }

  try {
    // Check for duplicate first
    if (subscriptionService.checkForDuplicateSignature(signature)) {
      const existing = subscriptionService.getSubscriptionBySignature(signature);
      return res.json({
        success: true,
        signature,
        subscription: existing,
        note: 'Already recorded',
        explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
      });
    }

    // Save pending record
    subscriptionService.createPendingSubscription(walletAddress, signature);
    console.log(`[Route] Pending record created for signature: ${signature}`);

    // Wait for the tx to be confirmed on-chain.
    // We poll getSignatureStatuses rather than using confirmTransaction
    // because we don't have the original blockhash here.
    const confirmed = await solanaService.waitForConfirmation(signature);

    if (!confirmed) {
      throw new Error('Transaction was not confirmed within timeout window');
    }

    // Verify the payment matches our expectations
    await solanaService.verifyPayment(signature, walletAddress, subscriptionService.PRICE_SOL);

    // Activate
    const subscription = subscriptionService.activateSubscription(signature);
    console.log(`[Route] Subscription activated for ${walletAddress}`);

    res.json({
      success: true,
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
// POST /api/subscription/expire  (admin utility for demo purposes)
// -------------------------------------------------------------------

router.post('/expire', (req, res) => {
  try {
    const count = subscriptionService.markExpiredSubscriptions();
    res.json({ message: `Marked ${count} subscription(s) as expired.` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;