// Deriv App Configuration
const DERIV_APP_ID = '35erQ12d6tVweDi9VWqYQ';
const DERIV_AUTH_URL = 'https://auth.deriv.com/oauth2/auth';
const DERIV_TOKEN_URL = 'https://auth.deriv.com/oauth2/token';
const REDIRECT_URI = 'https://deriv-trading-platform-eafr.onrender.com/';
const OAUTH_SCOPE = 'trade';

const state = {
  balance: 0,
  currency: 'USD',
  loginId: null,
  activeSymbol: 'R_100',
  activeName: 'Volatility 100 Index',
  markets: {
    R_100: { name: 'Volatility 100 Index', price: 0, history: [] },
    R_75: { name: 'Volatility 75 Index', price: 0, history: [] },
    R_50: { name: 'Volatility 50 Index', price: 0, history: [] },
    '1HZ10V': { name: 'Volatility 10 (1s) Index', price: 0, history: [] }
  }
};

let ws = null;
let reconnectTimer = null;
let reconnectAttempts = 0;

// DOM Elements (guarded so standalone or partial pages never throw)
const balanceDisplay = document.getElementById('balanceDisplay');
const apiStatus = document.getElementById('apiStatus');
const connectApiBtn = document.getElementById('connectApiBtn');
const activeMarketName = document.getElementById('activeMarketName');
const activeMarketSymbol = document.getElementById('activeMarketSymbol');
const spotPriceEl = document.getElementById('spotPrice');
const stakeInput = document.getElementById('stakeInput');
const payoutDisplay = document.getElementById('payoutDisplay');
const profitDisplay = document.getElementById('profitDisplay');
const tradeHistoryBody = document.getElementById('tradeHistoryBody');
const canvas = document.getElementById('tickChart');
const ctx = canvas ? canvas.getContext('2d') : null;

function formatMoney(num, currency = state.currency) {
  return `${currency} ${Number(num).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

function updatePayout() {
  if (!stakeInput) return;
  const stake = parseFloat(stakeInput.value) || 0;
  const payout = stake * 1.95;
  if (payoutDisplay) payoutDisplay.textContent = formatMoney(payout);
  if (profitDisplay) profitDisplay.textContent = '+' + formatMoney(payout - stake);
}
if (stakeInput) stakeInput.addEventListener('input', updatePayout);

function generateRandomString(length = 64) {
  const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const randomValues = new Uint8Array(length);
  crypto.getRandomValues(randomValues);
  return Array.from(randomValues, (v) => charset[v % charset.length]).join('');
}

async function generateCodeChallenge(codeVerifier) {
  const encoder = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(codeVerifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

// 1. OAuth 2.0 PKCE Redirect Login
async function loginWithDeriv() {
  const oauthState = generateRandomString(32);
  const codeVerifier = generateRandomString(64);
  const codeChallenge = await generateCodeChallenge(codeVerifier);

  sessionStorage.setItem('deriv_oauth_state', oauthState);
  sessionStorage.setItem('deriv_code_verifier', codeVerifier);

  const authUrl = new URL(DERIV_AUTH_URL);
  authUrl.searchParams.set('client_id', DERIV_APP_ID);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
  authUrl.searchParams.set('scope', OAUTH_SCOPE);
  authUrl.searchParams.set('state', oauthState);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');

  window.location.href = authUrl.toString();
}

// 2. Capture OAuth 2.0 Code on Return, Exchange for Token, & Clean URL
async function captureOAuthToken() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const returnedState = params.get('state');
  const oauthError = params.get('error_description') || params.get('error');

  if (oauthError) {
    window.history.replaceState({}, document.title, REDIRECT_URI);
    alert(`Deriv OAuth Error: ${oauthError}`);
    return;
  }

  if (!code) return;

  const savedState = sessionStorage.getItem('deriv_oauth_state');
  const codeVerifier = sessionStorage.getItem('deriv_code_verifier');

  sessionStorage.removeItem('deriv_oauth_state');
  sessionStorage.removeItem('deriv_code_verifier');
  window.history.replaceState({}, document.title, REDIRECT_URI);

  if (!returnedState || returnedState !== savedState || !codeVerifier) {
    alert('OAuth state or PKCE verifier check failed. Please click Connect Deriv API again.');
    return;
  }

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: DERIV_APP_ID,
    code: code,
    redirect_uri: REDIRECT_URI,
    code_verifier: codeVerifier
  });

  try {
    const response = await fetch(DERIV_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    });
    const tokenData = await response.json();

    if (!response.ok || !tokenData.access_token) {
      const errMsg = tokenData.error_description || tokenData.error || 'Token exchange failed';
      alert(`Deriv Token Error: ${errMsg}`);
      return;
    }

    sessionStorage.setItem('deriv_token', tokenData.access_token);
    if (tokenData.refresh_token) {
      sessionStorage.setItem('deriv_refresh_token', tokenData.refresh_token);
    }
  } catch (err) {
    alert(`Network error during Deriv token exchange: ${err.message}`);
  }
}

// 3. Connect to Deriv Live WebSocket API
function connectWebSocket() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    ws.close(1000, 'Reconnecting');
  }

  ws = new WebSocket(`wss://ws.derivws.com/websockets/v3?app_id=${DERIV_APP_ID}`);

  ws.onopen = () => {
    reconnectAttempts = 0;
    if (apiStatus) apiStatus.innerHTML = `<span class="dot online"></span> Live Feed Connected`;

    const savedToken = sessionStorage.getItem('deriv_token');
    if (savedToken) {
      ws.send(JSON.stringify({ authorize: savedToken }));
    }

    Object.keys(state.markets).forEach((sym) => {
      ws.send(JSON.stringify({ ticks: sym, subscribe: 1 }));
    });
  };

  ws.onmessage = (event) => {
    const data = JSON.parse(event.data);

    if (data.error) {
      console.error('Deriv API Error:', data.error.message);
      sessionStorage.removeItem('deriv_token');
      state.loginId = null;
      if (apiStatus) apiStatus.innerHTML = `<span class="dot offline"></span> Authorization Failed`;
      return;
    }

    if (data.msg_type === 'authorize') {
      const { balance, currency, loginid } = data.authorize;
      state.balance = parseFloat(balance);
      state.currency = currency;
      state.loginId = loginid;

      if (balanceDisplay) balanceDisplay.textContent = formatMoney(state.balance, currency);
      if (apiStatus) apiStatus.innerHTML = `<span class="dot online"></span> ${loginid}`;
      if (connectApiBtn) connectApiBtn.textContent = 'Switch Account';
      updatePayout();

      ws.send(JSON.stringify({ balance: 1, subscribe: 1 }));
    }

    if (data.msg_type === 'balance') {
      state.balance = parseFloat(data.balance.balance);
      if (balanceDisplay) balanceDisplay.textContent = formatMoney(state.balance, data.balance.currency);
    }

    if (data.msg_type === 'tick') {
      const sym = data.tick.symbol;
      const price = Number(data.tick.quote);
      const market = state.markets[sym];
      if (!market) return;

      const prevPrice = market.price || price;
      market.price = price;
      market.history.push(price);
      if (market.history.length > 50) market.history.shift();

      const priceEl = document.getElementById(`price-${sym}`);
      if (priceEl) {
        priceEl.textContent = price.toFixed(2);
        priceEl.className = `price ${price >= prevPrice ? 'up' : 'down'}`;
      }

      if (sym === state.activeSymbol && spotPriceEl) {
        spotPriceEl.textContent = price.toFixed(2);
        spotPriceEl.style.color = price >= prevPrice ? '#00c805' : '#ff3b30';
        drawChart();
      }
    }

    if (data.msg_type === 'buy') {
      const contractId = data.buy.contract_id;
      const buyPrice = data.buy.buy_price;
      logTradeRow(contractId, data.echo_req.parameters.symbol, data.echo_req.parameters.contract_type, buyPrice);
      ws.send(JSON.stringify({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1 }));
    }

    if (data.msg_type === 'proposal_open_contract') {
      const poc = data.proposal_open_contract;
      if (poc.is_sold) {
        const statusCell = document.getElementById(`status-${poc.contract_id}`);
        if (statusCell) {
          const profit = Number(poc.profit);
          statusCell.innerHTML =
            profit >= 0
              ? `<span class="badge-win">WON (+${formatMoney(profit)})</span>`
              : `<span class="badge-loss">LOST (${formatMoney(profit)})</span>`;
        }
      }
    }
  };

  ws.onclose = (event) => {
    if (event.code === 1000) return;
    if (reconnectAttempts >= 3) {
      if (apiStatus) apiStatus.innerHTML = `<span class="dot offline"></span> Disconnected (Retry limit reached)`;
      return;
    }
    reconnectAttempts += 1;
    if (apiStatus) apiStatus.innerHTML = `<span class="dot offline"></span> Disconnected — Reconnecting...`;
    reconnectTimer = setTimeout(connectWebSocket, 6000);
  };
}

document.querySelectorAll('.market-item').forEach((item) => {
  item.addEventListener('click', () => {
    document.querySelectorAll('.market-item').forEach((el) => el.classList.remove('active'));
    item.classList.add('active');

    state.activeSymbol = item.dataset.symbol;
    state.activeName = item.dataset.name;
    if (activeMarketName) activeMarketName.textContent = state.activeName;
    if (activeMarketSymbol) activeMarketSymbol.textContent = state.activeSymbol;

    const currentPrice = state.markets[state.activeSymbol].price;
    if (spotPriceEl) spotPriceEl.textContent = currentPrice ? currentPrice.toFixed(2) : 'Loading...';
    drawChart();
  });
});

function executeDerivTrade(direction) {
  if (!state.loginId) {
    alert('Click "Connect Deriv API" to log in with your Deriv account first.');
    return;
  }

  const stake = parseFloat(stakeInput ? stakeInput.value : 0);
  const durationEl = document.getElementById('durationInput');
  const typeEl = document.getElementById('contractType');
  const duration = durationEl ? parseInt(durationEl.value, 10) || 5 : 5;
  const selectedType = typeEl ? typeEl.value : 'CALL';

  let contractType = selectedType;
  let barrier = undefined;

  if (selectedType === 'DIGITOVER') barrier = '2';
  if (selectedType === 'DIGITUNDER') barrier = '7';
  if (selectedType === 'CALL' && direction === 'DOWN') contractType = 'PUT';

  const parameters = {
    amount: stake,
    basis: 'stake',
    contract_type: contractType,
    currency: state.currency,
    duration: duration,
    duration_unit: 't',
    symbol: state.activeSymbol
  };

  if (barrier !== undefined) parameters.barrier = barrier;

  ws.send(
    JSON.stringify({
      buy: 1,
      price: stake,
      parameters
    })
  );
}

function logTradeRow(contractId, symbol, type, stake) {
  if (!tradeHistoryBody) return;
  const emptyRow = tradeHistoryBody.querySelector('.empty-row');
  if (emptyRow) emptyRow.remove();

  const row = document.createElement('tr');
  row.innerHTML = `
    <td>${new Date().toLocaleTimeString()}</td>
    <td>${symbol}</td>
    <td>${type}</td>
    <td>${formatMoney(stake)}</td>
    <td>${state.markets[symbol].price.toFixed(2)}</td>
    <td id="status-${contractId}"><em>Open...</em></td>
  `;
  tradeHistoryBody.prepend(row);
}

function drawChart() {
  if (!canvas || !ctx) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  ctx.scale(dpr, dpr);

  const data = state.markets[state.activeSymbol].history;
  const width = rect.width;
  const height = rect.height;
  ctx.clearRect(0, 0, width, height);

  if (data.length < 2) return;

  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const pad = 20;

  ctx.strokeStyle = '#1e222d';
  ctx.lineWidth = 1;
  for (let i = 1; i <= 4; i++) {
    const y = (height / 5) * i;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.strokeStyle = '#ff444f';
  ctx.lineWidth = 2.5;
  data.forEach((val, idx) => {
    const x = (idx / (data.length - 1)) * (width - pad * 2) + pad;
    const y = height - pad - ((val - min) / range) * (height - pad * 2);
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

if (connectApiBtn) connectApiBtn.addEventListener('click', loginWithDeriv);
const buyUpBtn = document.getElementById('buyUpBtn');
const buyDownBtn = document.getElementById('buyDownBtn');
const clearHistoryBtn = document.getElementById('clearHistoryBtn');
if (buyUpBtn) buyUpBtn.addEventListener('click', () => executeDerivTrade('UP'));
if (buyDownBtn) buyDownBtn.addEventListener('click', () => executeDerivTrade('DOWN'));
if (clearHistoryBtn && tradeHistoryBody) {
  clearHistoryBtn.addEventListener('click', () => {
    tradeHistoryBody.innerHTML = `<tr class="empty-row"><td colspan="6">No trades executed yet.</td></tr>`;
  });
}
window.addEventListener('resize', drawChart);

(async () => {
  await captureOAuthToken();
  connectWebSocket();
})();
