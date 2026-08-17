require('dotenv').config();
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const crypto = require('crypto');
const path = require('path');
const db = require('./db');
const bot = require('./bot');

const app = express();
const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// ─── Security Headers ───────────────────────────────────────────
app.disable('x-powered-by'); // Don't leak Express version to attackers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=()');
  next();
});

// ─── Rate Limiting (simple in-memory) ──────────────────────────
const rateLimitMap = new Map();
function rateLimit(maxRequests, windowMs) {
  return (req, res, next) => {
    const key = req.ip + req.path;
    const now = Date.now();
    const entry = rateLimitMap.get(key) || { count: 0, resetAt: now + windowMs };
    if (now > entry.resetAt) { entry.count = 0; entry.resetAt = now + windowMs; }
    entry.count++;
    rateLimitMap.set(key, entry);
    if (entry.count > maxRequests) {
      return res.status(429).json({ message: 'Too many requests. Please wait and try again.' });
    }
    next();
  };
}

// ─── Validation Helpers ─────────────────────────────────────────
const ALLOWED_REDIRECT_PROTOCOLS = ['http:', 'https:'];
function isSafeUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    return ALLOWED_REDIRECT_PROTOCOLS.includes(u.protocol);
  } catch { return false; }
}
function isSafeWebhookUrl(urlStr) {
  if (!urlStr) return true; // empty is fine
  try {
    const u = new URL(urlStr);
    if (!ALLOWED_REDIRECT_PROTOCOLS.includes(u.protocol)) return false;
    // Block internal IPs / localhost SSRF
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0') return false;
    if (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
    return true;
  } catch { return false; }
}
const MAX_AMOUNT = 10000; // USD cap per transaction


// Body Parsers
app.use(express.json({ limit: '50kb' }));
app.use(express.urlencoded({ extended: true, limit: '50kb' }));

// Session Middleware
app.use(session({
  secret: process.env.SESSION_SECRET || 'f0b219b2430785f50464125ade7a6675aec792fe38df50dec3ccec0769a33ad3',
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: IS_PROD,
    httpOnly: true,
    maxAge: 24 * 60 * 60 * 1000
  }
}));

// Clean URLs: Redirect any request ending with .html to its extensionless version
app.use((req, res, next) => {
  if (req.path.endsWith('.html')) {
    let newPath = req.path.slice(0, -5);
    if (newPath === '/index') newPath = '/';
    const query = req.url.substring(req.path.length);
    return res.redirect(301, newPath + query);
  }
  next();
});

// Intercept and disable Web UI pages, returning a fake 404 / maintenance page
app.get(['/', '/login', '/register', '/dashboard', '/admin', '/index.html', '/login.html', '/register.html', '/dashboard.html', '/admin.html', '/docs.html', '/docs'], (req, res) => {
  res.status(404).send(`
    <html>
    <head><title>404 Not Found</title></head>
    <body>
    <center><h1>404 Not Found</h1></center>
    <center>Server currently undergoing scheduled maintenance. Please try again later.</center>
    <hr><center>nginx</center>
    </body>
    </html>
  `);
});

// Serve static files from built React SPA
app.use(express.static(path.join(__dirname, 'frontend', 'dist')));

// ── Trust Nginx reverse proxy ───────────────────────────────
// CRITICAL: Without this, Express sees HTTP (not HTTPS) because Nginx
// terminates SSL. cookie.secure would then refuse to set the cookie.
app.set('trust proxy', 1);

// ── Session & Auth endpoints removed. All management has migrated to Telegram. ──

// -------------------------------------------------------------
// 4. PAYMENT GATEWAY REQUEST & CHECKOUT API
// -------------------------------------------------------------

// Helper: build the encoded checkout URL
function buildCheckoutUrl(baseUrl, profile_id, params) {
  const profileB64 = Buffer.from(profile_id).toString('base64');
  const paramsStr = new URLSearchParams(params).toString();
  const paramsB64 = Buffer.from(paramsStr).toString('base64');
  return `${baseUrl}/payment/ahnajakpay/${profileB64}/${paramsB64}`;
}

// Helper: call ABA and create transaction (shared by both routes)
async function createABATransaction(profile, txParams) {
  // Enforce dynamic plan daily limits
  if (profile.profile_id !== 'SYSTEM_BILLING') {
    let planId = profile.plan_id || 'free';
    const planExpiresAt = profile.plan_expires_at;

    if (planId !== 'free' && planExpiresAt && new Date(planExpiresAt) < new Date()) {
      planId = 'free';
      await db.saveProfile({ ...profile, user_id: profile.user_id, plan_id: 'free', plan_expires_at: null });
    }

    let limit = 10;
    if (planId !== 'free') {
      const plan = await db.getPlanById(planId);
      if (plan) {
        limit = parseInt(plan.limit) || 1000;
      }
    }

    const countToday = await db.getTodayTransactionCount(profile.profile_id);
    if (countToday >= limit) {
      throw new Error(`Daily transaction quota exceeded (${countToday}/${limit}). Please upgrade your plan.`);
    }
  }

  const { transaction_id, amount, success_url, remark, merchant_name_override } = txParams;

  // Check if already exists to prevent duplicates
  const existing = await db.getTransactionByClientTxId(transaction_id, profile.profile_id);
  if (existing) return existing;

  const htmlRes = await fetch(profile.aba_pay_link);
  if (!htmlRes.ok) throw new Error('Failed to retrieve ABA Pay Link page.');
  const html = await htmlRes.text();

  const nuxtMatch = html.match(/<script>\s*window\.__NUXT__\s*=\s*([\s\S]+?);\s*<\/script>/);
  if (!nuxtMatch) throw new Error('Could not parse Nuxt state from ABA page.');
  const nuxtContent = nuxtMatch[1];
  const abaDataMatch = nuxtContent.match(/aba_data="([^"]+)"/);
  const reqTimeMatch = nuxtContent.match(/request_time:"([^"]+)"/);
  if (!abaDataMatch || !reqTimeMatch) throw new Error('Failed to extract ABA session tokens.');

  const aba_data = abaDataMatch[1].replace(/\\u002F/g, '/');
  const request_time = reqTimeMatch[1];
  const additional_fields = JSON.stringify({ amount: parseFloat(amount).toFixed(2) });
  const rawListHash = request_time + aba_data + additional_fields;
  const computedListHash = crypto.createHash('sha512').update(rawListHash).digest('hex');

  const optRes = await fetch('https://pwapp.ababank.com/api/pw-app/v1/payment/gateway/list-payment-options', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'language': 'en' },
    body: JSON.stringify({ additional_fields, request_time, aba_data, hash: computedListHash })
  });
  if (!optRes.ok) throw new Error('ABA Gateway rejected the payment request.');
  const optJson = await optRes.json();
  if (!optJson.token || !optJson.client_id) throw new Error('ABA did not return a valid session token.');

  return await db.createTransaction({
    profile_id: profile.profile_id,
    client_transaction_id: transaction_id,
    amount: parseFloat(amount).toFixed(2),
    currency: 'USD',
    remark: remark || '',
    success_url: success_url || '',
    aba_token: optJson.token,
    aba_client_id: optJson.client_id,
    aba_qr_string: optJson.qr_string,
    aba_request_time: request_time,
    aba_deeplink: `abamobilebank://ababank.com?type=payway&qrcode=${encodeURIComponent(optJson.qr_string)}`,
    show_deeplink: profile.show_deeplink,
    show_timer: profile.show_timer,
    merchant_name: merchant_name_override || profile.merchant_name || optJson.transaction_summary?.merchant?.company || 'Ahnajak Merchant',
    merchant_logo: optJson.transaction_summary?.merchant?.company_logo || ''
  });
}

// ─────────────────────────────────────────────────────────────────
// PRIMARY CHECKOUT URL (stateless, client-generated)
// GET /payment/khqrcc/:profile_b64/:params_b64
//
// Decode params: transaction_id, amount, hash, success_url, ts, m
// hash = sha256(profile_id + transaction_id + amount + secret_key)
// ─────────────────────────────────────────────────────────────────
app.get(['/payment/khqrcc/:profile_b64/:params_b64', '/payment/ahnajakpay/:profile_b64/:params_b64'], async (req, res) => {
  try {
    const profile_id = Buffer.from(req.params.profile_b64, 'base64').toString('utf8');
    const paramsStr  = Buffer.from(req.params.params_b64,  'base64').toString('utf8');
    const params     = new URLSearchParams(paramsStr);

    const transaction_id = params.get('transaction_id');
    const amount         = params.get('amount');
    const hash           = params.get('hash');
    const success_url    = params.get('success_url') || '';
    const remark         = params.get('remark') || params.get('m') || '';

    if (!transaction_id || !amount || !hash) {
      return res.status(400).send('<h2>Invalid checkout URL — missing required parameters.</h2>');
    }

    const parsedAmount = parseFloat(amount);
    if (isNaN(parsedAmount) || parsedAmount <= 0 || parsedAmount > MAX_AMOUNT) {
      return res.status(400).send(`<h2>Invalid amount. Must be between $0.01 and $${MAX_AMOUNT}.</h2>`);
    }

    // Validate success_url to prevent open redirect to malicious sites
    if (success_url && !isSafeUrl(success_url)) {
      return res.status(400).send('<h2>Invalid success_url: only http/https URLs are allowed.</h2>');
    }

    const profile = await db.getProfileByProfileId(profile_id);
    if (!profile) return res.status(404).send('<h2>Merchant not found.</h2>');

    // Verify HMAC: sha1(secret_key + transaction_id + amount + success_url + remark)
    const plainHash = profile.secret_key + transaction_id + amount + success_url + (remark || '');
    const expectedHash = crypto.createHash('sha1')
      .update(plainHash)
      .digest('hex');
    if (hash !== expectedHash) {
      return res.status(400).send('<h2>Authentication failed: invalid signature.</h2>');
    }

    if (!profile.aba_pay_link) {
      return res.status(400).send('<h2>Merchant has not configured their ABA Pay Link.</h2>');
    }

    // Create ABA transaction (idempotent — returns existing if duplicate)
    const tx = await createABATransaction(profile, {
      transaction_id,
      amount,
      success_url,
      remark,
      merchant_name_override: params.get('m') || ''
    });

    // Store internal tx id in session so checkout.html can fetch details
    req.session.checkoutTxId = tx.id;
    // Redirect to the single-id checkout URL (serves the HTML)
    res.redirect(`/payment/checkout/${tx.id}`);
  } catch (err) {
    console.error('Encoded checkout error:', err);
    res.status(500).send('Checkout error: ' + err.message);
  }
});

// ─────────────────────────────────────────────────────────────────
// LEGACY API — requestv2 (validates hash, builds encoded URL, redirects)
// GET /api/payment/requestv2/:profile_id?transaction_id=&amount=&hash=&success_url=
// ─────────────────────────────────────────────────────────────────
app.get('/api/payment/requestv2/:profile_id', async (req, res) => {
  const { profile_id } = req.params;
  const { transaction_id, amount, success_url, remark, hash } = req.query;

  if (!transaction_id || !amount || !hash) {
    return res.status(400).send('Missing required parameters: transaction_id, amount, hash');
  }

  try {
    const profile = await db.getProfileByProfileId(profile_id);
    if (!profile) return res.status(404).send('Merchant profile not found.');

    // Verify hash (SHA-1 to match client)
    const plainHash = profile.secret_key + transaction_id + amount + success_url + (remark || '');
    const expectedHash = crypto.createHash('sha1')
      .update(plainHash)
      .digest('hex');
    if (hash !== expectedHash) return res.status(400).send('Authentication failed: invalid signature hash.');

    if (!profile.aba_pay_link) return res.status(400).send('Merchant has not configured their ABA Pay Link.');

    // Build the encoded checkout URL and redirect
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const checkoutUrl = buildCheckoutUrl(baseUrl, profile_id, {
      transaction_id,
      amount,
      hash,
      success_url: success_url || '',
      remark: remark || '',
      ts: Math.floor(Date.now() / 1000),
      m: profile.merchant_name || ''
    });
    res.redirect(checkoutUrl);
  } catch (err) {
    console.error('requestv2 error:', err);
    res.status(500).send('Request failed: ' + err.message);
  }
});

// Serve index.html from React SPA for checkout URLs
app.get('/payment/checkout/:tx_id', (req, res) => {
  res.sendFile(path.join(__dirname, 'frontend', 'dist', 'index.html'));
});
// Legacy single-segment URL (backward compat)
app.get(['/payment/khqrcc/:tx_id', '/payment/ahnajakpay/:tx_id'], (req, res) => {
  res.sendFile(path.join(__dirname, 'frontend', 'dist', 'index.html'));
});


// Helper to retrieve cookie by name manually from headers (avoids extra dependency)
function getCookieValue(req, name) {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  const cookies = cookieHeader.split(';').map(c => c.trim());
  const target = cookies.find(c => c.startsWith(name + '='));
  return target ? decodeURIComponent(target.substring(name.length + 1)) : null;
}

// Return checkout session details
app.get('/api/payment/checkout-details/:tx_id', async (req, res) => {
  try {
    const tx = await db.getTransactionById(req.params.tx_id);
    if (!tx) {
      return res.status(404).json({ message: 'Transaction session not found' });
    }

    const cookieName = 'checkout_token_' + tx.id;
    const clientToken = getCookieValue(req, cookieName);

    // Enforce device lock if transaction is pending
    if (tx.status === 'PENDING') {
      if (!tx.device_token) {
        // First access: lock this session to the requesting browser/device via cookie
        const newToken = crypto.randomBytes(16).toString('hex');
        await db.updateTransaction(tx.id, { device_token: newToken });
        tx.device_token = newToken;
        
        // Set httpOnly cookie for validation
        res.cookie(cookieName, newToken, {
          httpOnly: true,
          maxAge: 15 * 60 * 1000, // 15 mins
          secure: 'auto',
          sameSite: 'lax'
        });
      } else if (tx.device_token !== clientToken) {
        return res.status(403).json({ message: 'This checkout page is locked to the original device. Link sharing is disabled.' });
      }
    }

    res.json({
      id: tx.id,
      client_transaction_id: tx.client_transaction_id,
      amount: tx.amount,
      currency: tx.currency,
      remark: tx.remark,
      success_url: tx.success_url,
      show_deeplink: tx.show_deeplink !== 0,
      show_timer: tx.show_timer !== 0,
      merchant_name: tx.merchant_name,
      merchant_logo: tx.merchant_logo,
      aba_deeplink: tx.aba_deeplink,
      created_at: tx.created_at,
      status: tx.status
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Generate and output the QR image for the transaction
app.get('/api/payment/qr/:tx_id', async (req, res) => {
  try {
    const tx = await db.getTransactionById(req.params.tx_id);
    if (!tx || !tx.aba_qr_string) {
      return res.status(404).send('QR code data not found');
    }

    // Verify lock token via cookie if transaction is pending and not a preview transaction
    if (tx.status === 'PENDING') {
      const isPreview = tx.client_transaction_id && tx.client_transaction_id.startsWith('PREVIEW_');
      if (!isPreview) {
        const clientToken = getCookieValue(req, 'checkout_token_' + tx.id);
        if (!tx.device_token || tx.device_token !== clientToken) {
          return res.status(403).send('Unauthorized. Checkout session is locked.');
        }
      }
    }

    res.setHeader('Content-Type', 'image/png');
    QRCode.toFileStream(res, tx.aba_qr_string);
  } catch (err) {
    res.status(500).send(err.message);
  }
});

// Expire transaction manually
app.post('/api/payment/expire/:tx_id', async (req, res) => {
  try {
    const tx = await db.getTransactionById(req.params.tx_id);
    if (tx && tx.status === 'PENDING') {
      await db.updateTransaction(req.params.tx_id, { status: 'EXPIRED' });
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// -------------------------------------------------------------
// 5. TRANSACTION STATUS CHECK & WEBHOOK DISPATCHER
// -------------------------------------------------------------

app.get('/api/payment/status/:tx_id', async (req, res) => {
  try {
    const tx = await db.getTransactionById(req.params.tx_id);
    if (!tx) {
      return res.status(404).json({ message: 'Transaction not found' });
    }

    // Verify lock token via cookie if transaction is pending and not a preview transaction
    if (tx.status === 'PENDING') {
      const isPreview = tx.client_transaction_id && tx.client_transaction_id.startsWith('PREVIEW_');
      if (!isPreview) {
        const clientToken = getCookieValue(req, 'checkout_token_' + tx.id);
        if (!tx.device_token || tx.device_token !== clientToken) {
          return res.status(403).json({ message: 'Unauthorized. Session locked.' });
        }
      }
    }

    if (tx.status === 'SUCCESS' || tx.status === 'EXPIRED') {
      return res.json({
        status: tx.status,
        client_transaction_id: tx.client_transaction_id,
        amount: tx.amount,
        currency: tx.currency,
        merchant_name: tx.merchant_name,
        success_url: tx.success_url
      });
    }

    // Check transaction status against ABA Payway and Bakong APIs
    const isPaid = await verifyPayment(tx);
    if (isPaid) {
      const updated = await db.updateTransaction(tx.id, { status: 'SUCCESS' });
      
      // Check if this is a subscription upgrade payment
      if (updated.remark && updated.remark.startsWith('Upgrade Plan: ')) {
        const match = updated.remark.match(/Upgrade Plan: (\S+) for user (\S+)/);
        if (match) {
          const targetPlanId = match[1];
          const targetUserId = match[2];
          const targetProfile = await db.getProfileByUserId(targetUserId);
          if (targetProfile) {
            const plan = await db.getPlanById(targetPlanId);
            const duration = plan && plan.duration ? plan.duration.toUpperCase() : '1MONTH';
            
            const expiryDate = new Date();
            if (duration === '1MONTH') {
              expiryDate.setMonth(expiryDate.getMonth() + 1);
            } else if (duration.endsWith('DAYS')) {
              const days = parseInt(duration.replace('DAYS', '')) || 30;
              expiryDate.setDate(expiryDate.getDate() + days);
            } else {
              expiryDate.setDate(expiryDate.getDate() + 30);
            }

            await db.saveProfile({
              ...targetProfile,
              user_id: targetUserId,
              plan_id: targetPlanId,
              plan_expires_at: expiryDate.toISOString()
            });
            console.log(`[Auto-Billing] Upgraded user ${targetUserId} to plan ${targetPlanId} until ${expiryDate.toISOString()} (Duration: ${duration})`);
          }
        }
      }

      // Fire client webhook in the background
      dispatchWebhook(updated);
      // Dispatch Telegram notifications
      bot.notifyPaymentSuccess(updated);

      return res.json({
        status: 'SUCCESS',
        client_transaction_id: tx.client_transaction_id,
        amount: tx.amount,
        currency: tx.currency,
        merchant_name: tx.merchant_name,
        success_url: tx.success_url
      });
    }

    res.json({ status: tx.status });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Core verification method
async function verifyPayment(tx) {
  // Check A: ABA check-payment-status API
  try {
    const device_id = getDeviceId(10);
    const raw = tx.aba_client_id + device_id + tx.aba_request_time;
    const computedHash = crypto.createHash('sha512').update(raw).digest('hex');

    const res = await fetch('https://pwapp.ababank.com/api/pw-app/v1/payment-link/check-payment-status', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'language': 'en',
        'token': tx.aba_token
      },
      body: JSON.stringify({
        device_id,
        request_time: tx.aba_request_time,
        client_id: tx.aba_client_id,
        hash: computedHash
      })
    });

    if (res.ok) {
      const data = await res.json();
      if (data.data && data.data.action === 'approved') {
        console.log(`ABA Payway status check approved for tx ${tx.id}`);
        return true;
      }
    }
  } catch (err) {
    console.error('ABA status check failed:', err);
  }

  // Check B: Bakong MD5 API (if credentials configured)
  const token = process.env.BAKONG_API_TOKEN;
  const baseUrl = process.env.BAKONG_API_URL || 'https://sit-api-bakong.nbc.gov.kh';
  
  if (token && tx.aba_qr_string) {
    try {
      const md5Hash = crypto.createHash('md5').update(tx.aba_qr_string).digest('hex');
      console.log(`Verifying Bakong MD5: ${md5Hash}`);
      
      const res = await fetch(`${baseUrl}/v1/check_transaction_by_md5`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ md5: md5Hash })
      });

      if (res.ok) {
        const data = await res.json();
        // responseCode 0 is success in Bakong Open API
        if (data.responseCode === 0 || (data.data && data.data.status === 'SUCCESS')) {
          console.log(`Bakong MD5 status check approved for tx ${tx.id}`);
          return true;
        }
      }
    } catch (err) {
      console.error('Bakong API status check failed:', err);
    }
  }

  return false;
}

// Generate device ID
function getDeviceId(length = 10) {
  const o = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let t = [];
  for (let r = 0; r < length; r++) {
    t.push(o.charAt(Math.floor(62 * Math.random())));
  }
  return t.join("");
}

// Webhook dispatcher
async function dispatchWebhook(tx) {
  try {
    const profile = await db.getProfileByProfileId(tx.profile_id);
    if (!profile || !profile.webhook_url) {
      console.log(`No webhook URL configured for profile ${tx.profile_id}. Skipping.`);
      return;
    }

    const secretKey = profile.secret_key;
    let payload = {};

    if (profile.custom_payload) {
      try {
        let temp = profile.custom_payload;
        temp = temp.replace(/\{\{transaction_id\}\}/g, tx.client_transaction_id);
        temp = temp.replace(/\{\{amount\}\}/g, tx.amount);
        temp = temp.replace(/\{\{status\}\}/g, tx.status);

        // Compute signature hash for the payload inside template
        const innerHashRaw = tx.client_transaction_id + tx.amount + secretKey;
        const innerHash = crypto.createHash('sha256').update(innerHashRaw).digest('hex');
        temp = temp.replace(/\{\{hash\}\}/g, innerHash);

        payload = JSON.parse(temp);
      } catch (err) {
        console.error('Failed to compile merchant custom payload template, using default:', err);
        payload = getDefaultWebhookPayload(tx, secretKey);
      }
    } else {
      payload = getDefaultWebhookPayload(tx, secretKey);
    }

    const rawBody = JSON.stringify(payload);
    const signature = crypto.createHmac('sha256', secretKey).update(rawBody).digest('hex');

    console.log(`Dispatching webhook to ${profile.webhook_url}...`);
    const res = await fetch(profile.webhook_url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ahnajak-Signature': signature
      },
      body: rawBody
    });

    console.log(`Webhook delivery status to ${profile.webhook_url}: ${res.status}`);
  } catch (err) {
    console.error('Webhook dispatch failed:', err.message);
  }
}

function getDefaultWebhookPayload(tx, secretKey) {
  const req_time = Math.floor(Date.now() / 1000).toString();
  const raw = secretKey + req_time + tx.client_transaction_id + tx.amount + tx.status;
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  return {
    transaction_id: tx.client_transaction_id,
    amount: tx.amount,
    status: tx.status,
    req_time: req_time,
    hash
  };
}

// Catch-all route to serve the React SPA index.html for client-side routing
app.get('*all', (req, res) => {
  res.sendFile(path.join(__dirname, 'frontend', 'dist', 'index.html'));
});

// Start Server
app.listen(PORT, () => {
  console.log(`Ahnajak Pay Server running on http://localhost:${PORT}`);
  bot.initBot();
});
