// This service handles all communication with the Solana blockchain.
//
// IMPORTANT - understand the transaction lifecycle here:
//
//   1. createSubscriptionTransaction()
//      Backend builds an UNSIGNED transaction and serializes it to base64.
//      It is unsigned because the backend does NOT have the user's private key.
//      The transaction is essentially just a "payment order" at this point.
//
//   2. The unsigned tx is sent to the frontend, where Phantom wallet signs it.
//      The signed tx comes back as a base64 string.
//
//   3. submitTransaction()
//      Backend deserializes the signed transaction and sends it to Solana.
//      Solana returns a signature (think of it as a transaction hash/ID).
//
//   4. confirmTransaction()
//      We poll Solana until the transaction reaches 'confirmed' commitment level.
//      'confirmed' means 2/3 of validators have voted on the block containing the tx.
//      'finalized' would be safer but takes longer — for subscriptions 'confirmed' is fine.

const {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  LAMPORTS_PER_SOL,
} = require('@solana/web3.js');

require('dotenv').config();

// -------------------------------------------------------------------
// Connection setup
// -------------------------------------------------------------------
// We create one connection instance and reuse it — opening a new
// WebSocket connection per request would be wasteful.
const RPC_URL = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
const connection = new Connection(RPC_URL, 'confirmed');

console.log(`[Solana] Connected to: ${RPC_URL}`);

// -------------------------------------------------------------------
// createSubscriptionTransaction
// -------------------------------------------------------------------
// Builds an unsigned SOL transfer transaction from the user's wallet
// to the merchant wallet.
//
// @param {string} payerAddress   - User's wallet public key (base58 string)
// @param {number} amountSol      - Amount to transfer in SOL (e.g. 0.01)
// @returns {string}              - Base64 encoded unsigned transaction

async function createSubscriptionTransaction(payerAddress, amountSol) {
  const merchantAddress = process.env.MERCHANT_WALLET_ADDRESS;

  if (!merchantAddress || merchantAddress === 'YOUR_MERCHANT_WALLET_PUBLIC_KEY_HERE') {
    throw new Error('MERCHANT_WALLET_ADDRESS is not configured in .env');
  }

  const payerPublicKey = new PublicKey(payerAddress);
  const merchantPublicKey = new PublicKey(merchantAddress);

  // Convert SOL to lamports (1 SOL = 1,000,000,000 lamports)
  // We work in lamports because that's what the protocol actually uses.
  const lamports = Math.round(amountSol * LAMPORTS_PER_SOL);

  // Get the latest blockhash — this is required for every transaction.
  // The blockhash acts as a timestamp: the transaction will be rejected
  // if it's submitted more than ~90 seconds after this blockhash was fetched.
  // This prevents replay attacks (same transaction being submitted twice).
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();

  const transaction = new Transaction();

  // Set blockhash metadata on the transaction
  transaction.recentBlockhash = blockhash;
  transaction.lastValidBlockHeight = lastValidBlockHeight;

  // Set the fee payer — the user's wallet will pay the ~0.000005 SOL network fee
  transaction.feePayer = payerPublicKey;

  // Add the transfer instruction: move lamports from payer → merchant
  transaction.add(
    SystemProgram.transfer({
      fromPubkey: payerPublicKey,
      toPubkey: merchantPublicKey,
      lamports,
    })
  );

  // Serialize WITHOUT requiring signatures (since it's unsigned at this point).
  // The 'requireAllSignatures: false' option is essential here.
  const serialized = transaction.serialize({
    requireAllSignatures: false,
    verifySignatures: false,
  });

  return serialized.toString('base64');
}

// -------------------------------------------------------------------
// submitTransaction
// -------------------------------------------------------------------
// Takes a signed transaction (base64) from the frontend and broadcasts it.
//
// @param {string} signedTransactionBase64 - Signed transaction from Phantom
// @returns {string}                        - Transaction signature (on-chain ID)

async function submitTransaction(signedTransactionBase64) {
  // Decode from base64 back to a Buffer
  const transactionBuffer = Buffer.from(signedTransactionBase64, 'base64');

  // sendRawTransaction broadcasts the already-signed transaction buffer.
  // skipPreflight: false means the RPC will do a quick simulation first
  // to catch obvious errors before sending (saves fees on failed txs).
  const signature = await connection.sendRawTransaction(transactionBuffer, {
    skipPreflight: false,
    preflightCommitment: 'confirmed',
  });

  console.log(`[Solana] Transaction submitted. Signature: ${signature}`);
  return signature;
}

// -------------------------------------------------------------------
// confirmTransaction
// -------------------------------------------------------------------
// Waits for a transaction to reach 'confirmed' status.
// Uses the blockhash-based confirmation strategy which is the recommended
// approach in modern @solana/web3.js — it avoids the deprecated
// confirmTransaction(signature) which could timeout silently.
//
// @param {string} signature            - Transaction signature
// @param {string} blockhash            - Blockhash from when the tx was created
// @param {number} lastValidBlockHeight - Block height deadline
// @returns {boolean}                   - true if confirmed, throws on failure

async function confirmTransaction(signature, blockhash, lastValidBlockHeight) {
  console.log(`[Solana] Waiting for confirmation: ${signature}`);

  const result = await connection.confirmTransaction(
    {
      signature,
      blockhash,
      lastValidBlockHeight,
    },
    'confirmed' // commitment level
  );

  if (result.value.err) {
    // The transaction landed on chain but FAILED (e.g. insufficient funds)
    throw new Error(`Transaction failed on-chain: ${JSON.stringify(result.value.err)}`);
  }

  console.log(`[Solana] Transaction confirmed: ${signature}`);
  return true;
}

// -------------------------------------------------------------------
// getTransactionDetails
// -------------------------------------------------------------------
// Fetches a confirmed transaction by signature.
// Used as a secondary verification — we check that the correct amount
// was actually transferred to the correct merchant wallet.
//
// @param {string} signature - Transaction signature
// @returns {object|null}    - Parsed transaction or null

async function getTransactionDetails(signature) {
  const tx = await connection.getParsedTransaction(signature, {
    commitment: 'confirmed',
    maxSupportedTransactionVersion: 0,
  });

  return tx;
}

// -------------------------------------------------------------------
// verifyPayment
// -------------------------------------------------------------------
// Cross-checks an on-chain transaction against what we expect.
// This is important: a malicious user could craft a transaction that
// sends 0 SOL but still has a valid signature. We verify the amount
// and destination before activating any subscription.
//
// @param {string} signature     - On-chain signature to verify
// @param {string} payerAddress  - Expected sender wallet
// @param {number} expectedSol   - Expected SOL amount
// @returns {boolean}

async function verifyPayment(signature, payerAddress, expectedSol) {
  const tx = await getTransactionDetails(signature);

  if (!tx || !tx.meta || tx.meta.err) {
    throw new Error('Transaction not found or failed on chain');
  }

  const merchantAddress = process.env.MERCHANT_WALLET_ADDRESS;
  const expectedLamports = Math.round(expectedSol * LAMPORTS_PER_SOL);

  // Walk through the parsed instructions to find a SOL transfer
  // matching our expected payer, recipient, and amount
  const instructions = tx.transaction.message.instructions;

  for (const ix of instructions) {
    if (
      ix.program === 'system' &&
      ix.parsed?.type === 'transfer' &&
      ix.parsed.info.source === payerAddress &&
      ix.parsed.info.destination === merchantAddress &&
      ix.parsed.info.lamports >= expectedLamports
    ) {
      return true;
    }
  }

  throw new Error(
    `Payment verification failed. Expected ${expectedSol} SOL from ${payerAddress} to ${merchantAddress}`
  );
}

// -------------------------------------------------------------------
// waitForConfirmation
// -------------------------------------------------------------------
// Polls for transaction confirmation using getSignatureStatuses.
// This approach is used when we don't have the original blockhash
// (which confirmTransaction requires). We poll for up to 60 seconds,
// checking every 2 seconds.
//
// Includes a small initial delay to give Solana time to index the
// transaction before we start polling — prevents "signature not found"
// errors on the first few polls.

async function waitForConfirmation(signature, maxAttempts = 30, intervalMs = 2000) {
  // Initial delay — give Solana time to index the transaction
  // before we start polling. This prevents "signature not found"
  // errors on the first few polls.
  await new Promise(resolve => setTimeout(resolve, 1500));

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const status = value[0];

    if (status) {
      if (status.err) {
        throw new Error(`Transaction failed on-chain: ${JSON.stringify(status.err)}`);
      }

      if (
        status.confirmationStatus === 'confirmed' ||
        status.confirmationStatus === 'finalized'
      ) {
        console.log(`[Solana] Transaction confirmed after ${attempt} polls`);
        return true;
      }
    }

    // Wait before next poll
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }

  return false;
}

// -------------------------------------------------------------------
// checkSufficientBalance
// -------------------------------------------------------------------
// Check balance of wallet before creating transaction.

async function checkSufficientBalance(walletAddress, requiredSol) {
  const publicKey = new PublicKey(walletAddress);
  const balanceLamports = await connection.getBalance(publicKey);
  const balanceSol = balanceLamports / LAMPORTS_PER_SOL;

  // Need subscription price + ~0.00001 SOL buffer for transaction fee
  const requiredWithFee = requiredSol + 0.00001;

  if (balanceSol < requiredWithFee) {
    throw new Error(
      `Insufficient balance. Wallet has ${balanceSol.toFixed(6)} SOL ` +
      `but needs at least ${requiredWithFee} SOL. ` +
      `Get Devnet SOL from https://faucet.solana.com`
    );
  }

  return balanceSol;
}

module.exports = {
  connection,
  createSubscriptionTransaction,
  submitTransaction,
  confirmTransaction,
  verifyPayment,
  waitForConfirmation,
  checkSufficientBalance,
};