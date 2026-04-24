// Frontend application logic for the Solana Subscription dApp.
//
// This file handles:
//  - Phantom wallet connection / disconnection
//  - Fetching subscription status from backend
//  - The full subscribe flow (create tx → sign → submit → confirm)
//  - History display
//  - API console utility
//
// Note: We use window.solana to interact with Phantom.
// Phantom injects window.solana into the browser automatically
// when the extension is installed.

// -------------------------------------------------------------------
// Configuration
// -------------------------------------------------------------------
// If backend is on a different host/port, change this.
// When served from the same Express server, empty string works fine.
const BACKEND_URL = '';

// -------------------------------------------------------------------
// State
// -------------------------------------------------------------------
let connectedWallet = null; // stores the PublicKey string once connected

// -------------------------------------------------------------------
// Utility: API helper
// -------------------------------------------------------------------
async function fetchAPI(method, path, body = null) {
  const options = {
    method,
    headers: { 'Content-Type': 'application/json' },
  };
  if (body) options.body = JSON.stringify(body);

  const res = await fetch(`${BACKEND_URL}${path}`, options);
  const data = await res.json();

  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }

  return data;
}

// -------------------------------------------------------------------
// Utility: Shorten a public key for display
// e.g. "7xKq...mP3z"
// -------------------------------------------------------------------
function shortenAddress(address) {
  return `${address.slice(0, 4)}...${address.slice(-4)}`;
}

// -------------------------------------------------------------------
// Utility: Format a date string nicely
// -------------------------------------------------------------------
function formatDate(isoString) {
  return new Date(isoString).toLocaleString();
}

// -------------------------------------------------------------------
// Progress indicator helpers for the subscribe flow
// -------------------------------------------------------------------
function setStep(stepId, state) {
  // state: 'pending' | 'active' | 'done' | 'error'
  const el = document.getElementById(stepId);
  if (!el) return;
  el.className = `progress-step ${state}`;
  const icon = el.querySelector('.progress-icon');
  const icons = { pending: '◌', active: '◎', done: '●', error: '✕' };
  icon.textContent = icons[state] || '○';
}

function resetSteps() {
  ['step-create', 'step-sign', 'step-submit', 'step-confirm', 'step-activate']
    .forEach(id => setStep(id, 'pending'));
}

function showResult(html, isError = false) {
  const el = document.getElementById('txResult');
  el.style.display = 'block';
  el.className = `result-box ${isError ? 'result-error' : 'result-success'}`;
  el.innerHTML = html;
}

// -------------------------------------------------------------------
// WALLET CONNECTION
// -------------------------------------------------------------------

async function connectWallet() {
  // Check if Phantom is installed
  if (!window.solana || !window.solana.isPhantom) {
    alert(
      'Phantom wallet not found.\n\n' +
      'Please install the Phantom browser extension from phantom.app, ' +
      'then reload this page.'
    );
    return;
  }

  try {
    // This pops up the Phantom connection dialog in the browser
    const response = await window.solana.connect();
    connectedWallet = response.publicKey.toString();

    console.log('[Wallet] Connected:', connectedWallet);
    updateWalletUI(true);
    await loadWalletBalance();
    await refreshSubscriptionStatus();
    enableSections();

  } catch (err) {
    console.error('[Wallet] Connection error:', err);
    alert(`Failed to connect wallet: ${err.message}`);
  }
}

function disconnectWallet() {
  if (window.solana) {
    window.solana.disconnect();
  }
  connectedWallet = null;
  updateWalletUI(false);
  disableSections();
  console.log('[Wallet] Disconnected');
}

function updateWalletUI(connected) {
  const statusDot = document.querySelector('.status-dot');
  const statusText = document.getElementById('walletStatusText');
  const connectBtn = document.getElementById('connectWalletBtn');
  const disconnectBtn = document.getElementById('disconnectWalletBtn');
  const walletInfo = document.getElementById('walletInfo');
  const walletAddressEl = document.getElementById('walletAddress');

  if (connected) {
    statusDot.className = 'status-dot connected';
    statusText.textContent = 'Connected';
    connectBtn.style.display = 'none';
    disconnectBtn.style.display = 'inline-block';
    walletInfo.style.display = 'block';
    walletAddressEl.textContent = connectedWallet;
    walletAddressEl.title = connectedWallet; // full address on hover
  } else {
    statusDot.className = 'status-dot disconnected';
    statusText.textContent = 'Not connected';
    connectBtn.style.display = 'inline-block';
    disconnectBtn.style.display = 'none';
    walletInfo.style.display = 'none';
  }
}

async function loadWalletBalance() {
  if (!connectedWallet) return;

  try {
    // Connect directly to devnet RPC to get balance
    // solanaWeb3 is the global exposed by the CDN-loaded @solana/web3.js
    const connection = new solanaWeb3.Connection(
      'https://api.devnet.solana.com',
      'confirmed'
    );
    const publicKey = new solanaWeb3.PublicKey(connectedWallet);
    const lamports = await connection.getBalance(publicKey);
    const sol = (lamports / solanaWeb3.LAMPORTS_PER_SOL).toFixed(4);

    document.getElementById('walletBalance').textContent = `${sol} SOL`;
  } catch (err) {
    document.getElementById('walletBalance').textContent = 'Error fetching balance';
    console.error('[Balance] Error:', err);
  }
}

function enableSections() {
  ['statusSection', 'subscribeSection', 'historySection'].forEach(id => {
    document.getElementById(id).classList.remove('disabled');
  });
  document.getElementById('refreshStatusBtn').disabled = false;
  document.getElementById('subscribeBtn').disabled = false;
  document.getElementById('loadHistoryBtn').disabled = false;
}

function disableSections() {
  ['statusSection', 'subscribeSection', 'historySection'].forEach(id => {
    document.getElementById(id).classList.add('disabled');
  });
  document.getElementById('refreshStatusBtn').disabled = true;
  document.getElementById('subscribeBtn').disabled = true;
  document.getElementById('loadHistoryBtn').disabled = true;
}

// -------------------------------------------------------------------
// SUBSCRIPTION STATUS
// -------------------------------------------------------------------

async function refreshSubscriptionStatus() {
  if (!connectedWallet) return;

  const container = document.getElementById('subscriptionStatus');
  container.innerHTML = '<div class="status-placeholder">Loading...</div>';

  try {
    const data = await fetchAPI('GET', `/api/subscription/status/${connectedWallet}`);

    if (data.active) {
      container.innerHTML = `
        <div class="sub-active">
          <div class="sub-badge active">ACTIVE</div>
          <div class="info-box">
            <div class="info-row">
              <span class="info-label">Expires</span>
              <span class="info-value">${formatDate(data.subscription.expires_at)}</span>
            </div>
            <div class="info-row">
              <span class="info-label">Days remaining</span>
              <span class="info-value">${data.daysRemaining} days</span>
            </div>
            <div class="info-row">
              <span class="info-label">TX Signature</span>
              <span class="info-value mono small">
                <a href="${data.explorerUrl}" target="_blank" rel="noopener">
                  ${shortenAddress(data.subscription.tx_signature)}
                </a>
              </span>
            </div>
          </div>
        </div>
      `;
      // Disable subscribe button if already active
      document.getElementById('subscribeBtn').disabled = true;
      document.getElementById('subscribeBtn').textContent = 'Already Subscribed';
    } else {
      container.innerHTML = `
        <div class="sub-inactive">
          <div class="sub-badge inactive">INACTIVE</div>
          <p>No active subscription found for this wallet.</p>
        </div>
      `;
      document.getElementById('subscribeBtn').disabled = false;
      document.getElementById('subscribeBtn').textContent = 'Subscribe Now';
    }

    // Load price info from the first create-transaction attempt or hardcode
    await loadSubscriptionDetails();

  } catch (err) {
    container.innerHTML = `<div class="error-text">Error: ${err.message}</div>`;
  }
}

async function loadSubscriptionDetails() {
  // Fetch health to confirm backend is up, pricing is in .env
  // We'll display the defaults (configurable in .env)
  document.getElementById('subscriptionPrice').textContent = '0.01 SOL';
  document.getElementById('subscriptionDuration').textContent = '30 days';
}

// -------------------------------------------------------------------
// SUBSCRIBE FLOW
// -------------------------------------------------------------------
// This is the core of the application. Follows your 4-step diagram exactly.

async function subscribe() {
  if (!connectedWallet) {
    alert('Please connect your wallet first.');
    return;
  }

  const btn = document.getElementById('subscribeBtn');
  btn.disabled = true;
  btn.textContent = 'Processing...';

  const progressEl = document.getElementById('txProgress');
  progressEl.style.display = 'block';
  document.getElementById('txResult').style.display = 'none';

  resetSteps();

  try {

    // =================================================================
    // STEP 1: Create unsigned transaction on backend
    // Backend builds a SystemProgram.transfer instruction and returns
    // it serialized as base64. At this point nothing has happened on-chain.
    // =================================================================
    setStep('step-create', 'active');
    console.log('[Subscribe] Step 1: Requesting unsigned transaction from backend...');

    const { transaction: unsignedTxBase64, priceSOL, durationDays } =
      await fetchAPI('POST', '/api/subscription/create-transaction', {
        walletAddress: connectedWallet,
      });

    setStep('step-create', 'done');
    console.log('[Subscribe] Step 1 done. Unsigned tx received.');

    // =================================================================
    // STEP 2: Sign the transaction with Phantom wallet
    // We deserialize the base64 transaction back into a Transaction object,
    // then pass it to Phantom for signing.
    // The user will see the Phantom popup asking for approval.
    // =================================================================
    setStep('step-sign', 'active');
    console.log('[Subscribe] Step 2: Requesting wallet signature...');

    // Decode base64 → Uint8Array → Transaction object (browser-safe, no Buffer needed)
    const binaryString = atob(unsignedTxBase64);
    const txBuffer = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      txBuffer[i] = binaryString.charCodeAt(i);
    }
    const transaction = solanaWeb3.Transaction.from(txBuffer);

    // Phantom signs AND submits the transaction in one step.
    // This avoids the race condition where Phantom auto-submits
    // before our backend can submit. Phantom returns the signature
    // once the transaction is in Solana's network.
    const { signature } = await window.solana.signAndSendTransaction(transaction);
    console.log('[Subscribe] Signed and submitted. Signature:', signature);

    setStep('step-sign', 'done');
    setStep('step-submit', 'done');
    setStep('step-confirm', 'active');

    // Now send the signature to the backend.
    // The backend just needs to wait for confirmation and record it.
    const result = await fetchAPI('POST', '/api/subscription/confirm', {
      signature,
      walletAddress: connectedWallet,
    });

    setStep('step-confirm', 'done');
    setStep('step-activate', 'done');

    console.log('[Subscribe] All steps complete. Signature:', result.signature);

    // Show success result
    showResult(`
      <div class="result-title">Subscription Activated!</div>
      <div class="result-details" style="margin-bottom:16px">
        <div class="info-row">
          <span class="info-label">Signature</span>
          <span class="info-value mono small">
            <a href="${result.explorerUrl}" target="_blank" rel="noopener">
              ${shortenAddress(result.signature)}
            </a>
          </span>
        </div>
        <div class="info-row">
          <span class="info-label">Expires</span>
          <span class="info-value">${formatDate(result.subscription.expires_at)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Amount paid</span>
          <span class="info-value">${priceSOL} SOL</span>
        </div>
      </div>
      <a href="${result.explorerUrl}" target="_blank" class="btn btn-ghost" style="margin-top:0">
        View on Solana Explorer
      </a>
    `);

    // Refresh status and balance
    await refreshSubscriptionStatus();
    await loadWalletBalance();

  } catch (err) {
    console.error('[Subscribe] Error:', err);

    // Mark which step failed
    ['step-create', 'step-sign', 'step-submit', 'step-confirm', 'step-activate']
      .forEach(id => {
        const el = document.getElementById(id);
        if (el && el.classList.contains('active')) {
          setStep(id, 'error');
        }
      });

    showResult(`
      <div class="result-title">Error</div>
      <p>${err.message}</p>
      <p class="small">Check the browser console and backend logs for details.</p>
    `, true);

    btn.disabled = false;
    btn.textContent = 'Subscribe Now';
  }
}

// -------------------------------------------------------------------
// HISTORY
// -------------------------------------------------------------------

async function loadHistory() {
  if (!connectedWallet) return;

  const container = document.getElementById('historyTable');
  container.innerHTML = '<div class="status-placeholder">Loading...</div>';

  try {
    const data = await fetchAPI('GET', `/api/subscription/history/${connectedWallet}`);

    if (!data.history || data.history.length === 0) {
      container.innerHTML = '<div class="status-placeholder">No subscription history found.</div>';
      return;
    }

    const rows = data.history.map(sub => `
      <tr>
        <td>${sub.id}</td>
        <td>
          <span class="sub-badge ${sub.status}">${sub.status.toUpperCase()}</span>
        </td>
        <td>${sub.amount_sol} SOL</td>
        <td>${formatDate(sub.created_at)}</td>
        <td>${formatDate(sub.expires_at)}</td>
        <td class="mono small">
          <a href="https://explorer.solana.com/tx/${sub.tx_signature}?cluster=devnet"
             target="_blank" rel="noopener">
            ${shortenAddress(sub.tx_signature)}
          </a>
        </td>
      </tr>
    `).join('');

    container.innerHTML = `
      <table class="history-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Status</th>
            <th>Amount</th>
            <th>Created</th>
            <th>Expires</th>
            <th>Signature</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    `;
  } catch (err) {
    container.innerHTML = `<div class="error-text">Error: ${err.message}</div>`;
  }
}

// -------------------------------------------------------------------
// API CONSOLE (Swagger-like manual testing)
// -------------------------------------------------------------------

async function apiCall(method, path, body = null) {
  const output = document.getElementById('consoleOutput');
  output.innerHTML = '<span class="console-placeholder">Calling...</span>';

  try {
    const data = await fetchAPI(method, path, body);
    output.innerHTML = `<pre>${JSON.stringify(data, null, 2)}</pre>`;
  } catch (err) {
    output.innerHTML = `<pre class="error-text">Error: ${err.message}</pre>`;
  }
}

async function apiCallWithWallet(method, basePath) {
  if (!connectedWallet) {
    alert('Connect your wallet first to use this endpoint.');
    return;
  }
  await apiCall(method, `${basePath}${connectedWallet}`);
}

// Calls a POST endpoint that expects { walletAddress } in the body.
// Used by API console buttons for create-transaction, create-renewal-transaction, cancel.
async function apiCallWithBody(method, path) {
  if (!connectedWallet) {
    alert('Connect your wallet first to use this endpoint.');
    return;
  }
  await apiCall(method, path, { walletAddress: connectedWallet });
}

// -------------------------------------------------------------------
// Event Listeners
// -------------------------------------------------------------------

document.getElementById('connectWalletBtn').addEventListener('click', connectWallet);
document.getElementById('disconnectWalletBtn').addEventListener('click', disconnectWallet);
document.getElementById('refreshStatusBtn').addEventListener('click', refreshSubscriptionStatus);
document.getElementById('subscribeBtn').addEventListener('click', subscribe);
document.getElementById('loadHistoryBtn').addEventListener('click', loadHistory);

// If Phantom was already connected (e.g. user reloads the page),
// reconnect silently without showing the popup.
window.addEventListener('load', async () => {
  if (window.solana && window.solana.isPhantom) {
    try {
      const response = await window.solana.connect({ onlyIfTrusted: true });
      connectedWallet = response.publicKey.toString();
      updateWalletUI(true);
      await loadWalletBalance();
      await refreshSubscriptionStatus();
      enableSections();
      console.log('[Auto-connect] Reconnected to:', connectedWallet);
    } catch {
      // Wallet not trusted or not previously connected — that's fine, do nothing
    }
  }
});

// Listen for wallet account changes (user switches account in Phantom)
if (window.solana) {
  window.solana.on('accountChanged', (newPublicKey) => {
    if (newPublicKey) {
      connectedWallet = newPublicKey.toString();
      console.log('[Wallet] Account changed to:', connectedWallet);
      updateWalletUI(true);
      refreshSubscriptionStatus();
    } else {
      disconnectWallet();
    }
  });
}

// Export for inline onclick handlers in the HTML
window.App = {
  apiCall,
  apiCallWithWallet,
  apiCallWithBody,
};