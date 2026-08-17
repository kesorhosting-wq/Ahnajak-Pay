const { TelegramBot } = require('node-telegram-bot-api');
const db = require('./db');
const crypto = require('crypto');
const QRCode = require('qrcode');

let bot = null;
const userSessions = new Map(); // Store state for amount inputs

function initBot() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.warn('WARNING: TELEGRAM_BOT_TOKEN is not defined in .env. Telegram Bot will not start.');
    return null;
  }

  bot = new TelegramBot(token, {
    polling: {
      interval: 50,
      autoStart: true,
      params: {
        timeout: 10
      }
    }
  });
  console.log('Telegram Bot initialized and listening...');

  // Set Bot Commands Menu in Telegram
  bot.setMyCommands([
    { command: 'start', description: 'Start the bot & open interactive categories' },
    { command: 'menu', description: 'Open the main interactive dashboard categories' },
    { command: 'config', description: 'View credentials & configuration details' },
    { command: 'set_paylink', description: 'Set your ABA Pay Link (format: /set_paylink URL)' },
    { command: 'set_webhook', description: 'Set your Webhook URL (format: /set_webhook URL)' },
    { command: 'set_payload', description: 'Set custom payload template (format: /set_payload JSON)' },
    { command: 'set_merchant', description: 'Set merchant name (format: /set_merchant Name)' },
    { command: 'regen_keys', description: 'Regenerate Profile ID & Secret Key' },
    { command: 'transactions', description: 'View 10 recent transactions' },
    { command: 'docs', description: 'Read API documentation' },
    { command: 'home', description: 'View gateway description' }
  ]).catch(err => console.error('Failed to set bot commands:', err));

  // Helper to check if user is admin
  const isAdmin = (username) => {
    if (!username) return false;
    const adminUsername = (process.env.ADMIN_TELEGRAM_USERNAME || 'lengsonmeng').toLowerCase().trim();
    return username.toLowerCase() === adminUsername;
  };

  // Helper to find or create user profile based on Telegram user/group
  const getOrCreateUser = async (msg) => {
    const chat_id = msg.chat.id;
    const isPrivate = msg.chat.type === 'private';
    const from_id = msg.from ? msg.from.id : null;
    const tg_username = msg.from ? msg.from.username : null;

    let user = null;

    if (!isPrivate) {
      // GROUP CHAT: Find or create user representing the group itself
      user = await db.getUserByTelegramChatId(chat_id);
      
      if (!user) {
        const groupTitle = msg.chat.title || `Group_${chat_id}`;
        const username = `group_${chat_id}`.replace('-', 'neg_');
        const password_hash = crypto.randomBytes(20).toString('hex');
        
        user = await db.createUser({
          username,
          password_hash,
          role: 'client',
          telegram_chat_id: chat_id,
          telegram_username: username
        });

        // Create empty profile for this group
        await db.saveProfile({
          user_id: user.id,
          aba_pay_link: '',
          webhook_url: '',
          custom_payload: '',
          show_deeplink: 1,
          show_timer: 1,
          merchant_name: groupTitle
        });

        console.log(`Created new profile for Telegram Group: ${groupTitle} (ID: ${chat_id})`);
      }
    } else {
      // PRIVATE CHAT: Find or create user for the individual person
      if (from_id) {
        user = await db.getUserByTelegramChatId(from_id);
      }
      
      if (!user && tg_username) {
        user = await db.getUserByTelegramUsername(tg_username);
        if (user) {
          // Link their private chat ID
          await db.updateUser(user.id, { telegram_chat_id: chat_id });
        }
      }

      if (!user) {
        const username = tg_username || `tg_${chat_id}`;
        const password_hash = crypto.randomBytes(20).toString('hex');

        user = await db.createUser({
          username,
          password_hash,
          role: 'client',
          telegram_chat_id: chat_id,
          telegram_username: tg_username
        });

        await db.saveProfile({
          user_id: user.id,
          aba_pay_link: '',
          webhook_url: '',
          custom_payload: '',
          show_deeplink: 1,
          show_timer: 1
        });

        console.log(`Auto-registered user in private chat: ${username} (Chat ID: ${chat_id})`);
      }
    }

    const profile = await db.getProfileByUserId(user.id);
    return { user, profile };
  };

  // Helper function to send or edit Main Dashboard Categories
  async function sendMainDashboard(chatId, messageId = null, fromUsername = null) {
    const isUserAdmin = (chatId > 0) && isAdmin(fromUsername);
    
    let welcomeMsg = `📊 *Ahnajak Pay - Interactive Categories Dashboard*\n\n`;
    welcomeMsg += `Select a category below to manage configurations, view reports, run tests, or access documentation:`;

    const inlineKeyboard = [
      [
        { text: '⚙️ Gateway Settings', callback_data: 'cat_config' },
        { text: '📊 Transaction Reports', callback_data: 'cat_reports' }
      ],
      [
        { text: '🧪 Test & Previews', callback_data: 'cat_test' },
        { text: '📚 API & Docs', callback_data: 'cat_docs' }
      ]
    ];

    if (isUserAdmin) {
      inlineKeyboard.push([{ text: '👑 Admin Control Panel', callback_data: 'cat_admin' }]);
    }

    const options = {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: inlineKeyboard
      }
    };

    if (messageId) {
      await bot.editMessageText(welcomeMsg, { chat_id: chatId, message_id: messageId, ...options });
    } else {
      await bot.sendMessage(chatId, welcomeMsg, options);
    }
  }

  // ─── CLIENT / USER COMMANDS ───────────────────────────────────

  // /start command
  bot.onText(/\/start/, async (msg) => {
    try {
      await getOrCreateUser(msg);
      
      const clientKeyboard = {
        reply_markup: {
          keyboard: [
            [{ text: '🏠 Main Categories' }, { text: '⚙️ Quick Config' }],
            [{ text: '📚 Quick Docs' }, { text: '📊 Transactions' }],
            [{ text: '💳 Subscription Plans' }]
          ],
          resize_keyboard: true
        }
      };
      await bot.sendMessage(msg.chat.id, "👋 *Ahnajak Pay Bot initialized!*\nUse the persistent menu below or the categories dashboard to manage your gateway configurations.", { parse_mode: 'Markdown', ...clientKeyboard });
      
      await sendMainDashboard(msg.chat.id, null, msg.from ? msg.from.username : null);
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Failed to initialize user profile.');
    }
  });

  // /menu command
  bot.onText(/\/menu/, async (msg) => {
    try {
      await sendMainDashboard(msg.chat.id, null, msg.from ? msg.from.username : null);
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Failed to load main categories menu.');
    }
  });

  // /config command
  bot.onText(/\/config/, async (msg) => {
    try {
      const { profile } = await getOrCreateUser(msg);
      if (!profile) return bot.sendMessage(msg.chat.id, '❌ Profile not found.');

      let planName = 'Free Tier';
      if (profile.plan_id && profile.plan_id !== 'free') {
        const plan = await db.getPlanById(profile.plan_id);
        planName = plan ? plan.name : profile.plan_id.toUpperCase();
      }

      let configMsg = `⚙️ *Your Gateway Configuration:*\n\n`;
      configMsg += `*Subscription Plan:* \`${planName}\`\n`;
      configMsg += `*Profile ID:* \`${profile.profile_id}\`\n`;
      configMsg += `*Secret Key:* \`${profile.secret_key}\`\n\n`;
      configMsg += `*ABA Pay Link:* ${profile.aba_pay_link ? `\`${profile.aba_pay_link}\`` : '_Not configured_'}\n`;
      configMsg += `*Webhook URL:* ${profile.webhook_url ? `\`${profile.webhook_url}\`` : '_Not configured_'}\n`;
      configMsg += `*Custom Payload:* ${profile.custom_payload ? `\`${profile.custom_payload}\`` : '_None (default payload used)_'}\n`;
      configMsg += `*Merchant Display Name:* \`${profile.merchant_name || 'Ahnajak Merchant'}\`\n`;
      configMsg += `*Show Deep Link:* \`${profile.show_deeplink ? 'Yes (1)' : 'No (0)'}\`\n`;
      configMsg += `*Show Timer:* \`${profile.show_timer ? 'Yes (1)' : 'No (0)'}\`\n`;

      bot.sendMessage(msg.chat.id, configMsg, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error fetching configuration.');
    }
  });

  // /set_paylink URL
  bot.onText(/\/set_paylink\s+(.+)/, async (msg, match) => {
    try {
      const url = match[1].trim();
      if (!url.startsWith('http://') && !url.startsWith('https://')) {
        return bot.sendMessage(msg.chat.id, '❌ Invalid URL format. Must start with http:// or https://');
      }

      const { user, profile } = await getOrCreateUser(msg);
      await db.saveProfile({
        ...profile,
        user_id: user.id,
        aba_pay_link: url
      });

      bot.sendMessage(msg.chat.id, `✅ ABA Pay Link updated to:\n\`${url}\``, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error updating ABA Pay Link.');
    }
  });

  // /set_webhook URL
  bot.onText(/\/set_webhook\s+(.+)/, async (msg, match) => {
    try {
      const url = match[1].trim();
      if (!url.startsWith('http://') && !url.startsWith('https://')) {
        return bot.sendMessage(msg.chat.id, '❌ Invalid URL format. Must start with http:// or https://');
      }

      // Check for local IPs to prevent SSRF
      const lowerUrl = url.toLowerCase();
      if (lowerUrl.includes('localhost') || lowerUrl.includes('127.0.0.1') || lowerUrl.includes('0.0.0.0')) {
        return bot.sendMessage(msg.chat.id, '❌ Webhook URL contains a blocked host (localhost / private range).');
      }

      const { user, profile } = await getOrCreateUser(msg);
      await db.saveProfile({
        ...profile,
        user_id: user.id,
        webhook_url: url
      });

      bot.sendMessage(msg.chat.id, `✅ Webhook URL updated to:\n\`${url}\``, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error updating webhook URL.');
    }
  });

  // /set_payload JSON
  bot.onText(/\/set_payload\s+([\s\S]+)/, async (msg, match) => {
    try {
      const payloadStr = match[1].trim();
      
      // Validate JSON
      try {
        JSON.parse(payloadStr);
      } catch (e) {
        return bot.sendMessage(msg.chat.id, '❌ Invalid JSON format. Please verify syntax.');
      }

      const { user, profile } = await getOrCreateUser(msg);
      await db.saveProfile({
        ...profile,
        user_id: user.id,
        custom_payload: payloadStr
      });

      bot.sendMessage(msg.chat.id, `✅ Custom Webhook Payload updated successfully.`, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error updating custom payload.');
    }
  });

  // /set_merchant Name
  bot.onText(/\/set_merchant\s+(.+)/, async (msg, match) => {
    try {
      const name = match[1].trim();
      if (name.length > 100) {
        return bot.sendMessage(msg.chat.id, '❌ Merchant name must be under 100 characters.');
      }

      const { user, profile } = await getOrCreateUser(msg);
      await db.saveProfile({
        ...profile,
        user_id: user.id,
        merchant_name: name
      });

      bot.sendMessage(msg.chat.id, `✅ Merchant name updated to: \`${name}\``, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error updating merchant name.');
    }
  });

  // /toggle_deeplink
  bot.onText(/\/toggle_deeplink/, async (msg) => {
    try {
      const { user, profile } = await getOrCreateUser(msg);
      const val = profile.show_deeplink === 1 ? 0 : 1;
      await db.saveProfile({
        ...profile,
        user_id: user.id,
        show_deeplink: val
      });

      bot.sendMessage(msg.chat.id, `✅ Show Mobile Deep Links set to: \`${val === 1 ? 'ENABLED' : 'DISABLED'}\``, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error toggling deep link configuration.');
    }
  });

  // /toggle_timer
  bot.onText(/\/toggle_timer/, async (msg) => {
    try {
      const { user, profile } = await getOrCreateUser(msg);
      const val = profile.show_timer === 1 ? 0 : 1;
      await db.saveProfile({
        ...profile,
        user_id: user.id,
        show_timer: val
      });

      bot.sendMessage(msg.chat.id, `✅ Show Countdown Timer set to: \`${val === 1 ? 'ENABLED' : 'DISABLED'}\``, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error toggling timer configuration.');
    }
  });

  // /regen_keys
  bot.onText(/\/regen_keys/, async (msg) => {
    try {
      const { user, profile } = await getOrCreateUser(msg);
      const newProfileId = 'IZn' + crypto.randomBytes(16).toString('base64url');
      const newSecretKey = 'sk_live_' + crypto.randomBytes(24).toString('base64url');

      await db.saveProfile({
        ...profile,
        user_id: user.id,
        profile_id: newProfileId,
        secret_key: newSecretKey
      });

      let resMsg = `🔑 *API Keys Regenerated Successfully!*\n\n`;
      resMsg += `*New Profile ID:* \`${newProfileId}\`\n`;
      resMsg += `*New Secret Key:* \`${newSecretKey}\`\n\n`;
      resMsg += `⚠️ Update these keys immediately in your checkout plugin/environment config.`;

      bot.sendMessage(msg.chat.id, resMsg, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error regenerating keys.');
    }
  });

  // /transactions
  bot.onText(/\/transactions/, async (msg) => {
    try {
      const { user } = await getOrCreateUser(msg);
      const txs = await db.getTransactionsByUserId(user.id);
      
      if (!txs || txs.length === 0) {
        return bot.sendMessage(msg.chat.id, '📊 No transactions found in your profile.');
      }

      // Sort recent first and take 10
      const sorted = txs.sort((a,b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 10);
      
      let resMsg = `📊 *Your Recent Transactions (Last 10):*\n\n`;
      sorted.forEach((t, i) => {
        const dateStr = new Date(t.created_at).toLocaleString();
        const statusIcon = t.status === 'SUCCESS' ? '🟢' : t.status === 'EXPIRED' ? '🔴' : '🟡';
        resMsg += `${i+1}. *${t.amount} USD* - ${t.client_transaction_id}\n`;
        resMsg += `   Status: ${statusIcon} \`${t.status}\` | _${dateStr}_\n`;
        if (t.remark) resMsg += `   Remark: _${t.remark}_\n`;
        resMsg += `\n`;
      });

      bot.sendMessage(msg.chat.id, resMsg, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error fetching transactions.');
    }
  });

  // /docs
  bot.onText(/\/docs/, async (msg) => {
    try {
      const customDocs = await db.getSetting('api_docs');
      if (customDocs) {
        return bot.sendMessage(msg.chat.id, customDocs, { parse_mode: 'Markdown' });
      }

      // Fallback: Default static documentation format
      let docsMsg = `📚 *Ahnajak Pay - Complete API Integration Guide*\n\n`;
      docsMsg += `We support two checkout redirect integration flows:\n\n`;
      docsMsg += `1️⃣ *Standard Redirect Flow (Query Parameter API)*\n`;
      docsMsg += `Redirect your customers to the checkout initiation endpoint:\n`;
      docsMsg += `\`GET https://abapay.kesor.cam/api/payment/requestv2/{profile_id}\`\n\n`;
      docsMsg += `*Query Parameters:*\n`;
      docsMsg += `• \`transaction_id\` (required): Your unique order ID\n`;
      docsMsg += `• \`amount\` (required): Transaction amount (USD, e.g., \`10.50\`)\n`;
      docsMsg += `• \`success_url\` (optional): Redirect path after successful payment\n`;
      docsMsg += `• \`remark\` (optional): Notes/Description for receipt\n`;
      docsMsg += `• \`hash\` (required): SHA-1 signature computed as:\n`;
      docsMsg += `  \`sha1(secret_key + transaction_id + amount + success_url + remark)\`\n\n`;
      docsMsg += `---\n\n`;
      docsMsg += `2️⃣ *Base64-encoded Redirect Flow*\n`;
      docsMsg += `Redirect customers to our encoded checkout page:\n`;
      docsMsg += `\`GET https://abapay.kesor.cam/payment/ahnajakpay/{profile_id_base64}/{params_base64}\`\n\n`;
      docsMsg += `*Parameters inside Base64:*\n`;
      docsMsg += `• \`{profile_id_base64}\`: Base64 string of your Profile ID\n`;
      docsMsg += `• \`{params_base64}\`: Base64 string of query parameters:\n`;
      docsMsg += `  \`transaction_id={id}&amount={amount}&hash={hash}&success_url={url}&remark={remark}\`\n\n`;
      docsMsg += `---\n\n`;
      docsMsg += `3️⃣ *Payment Webhooks*\n`;
      docsMsg += `When payment completes, our server sends a POST request with transaction data to your configured Webhook URL.\n\n`;
      docsMsg += `*Header:* \`X-Ahnajak-Signature\` containing the HMAC-SHA256 signature of the payload signed with your \`secret_key\`.`;

      bot.sendMessage(msg.chat.id, docsMsg, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error loading documentation.');
    }
  });

  // /plan
  bot.onText(/\/plan/, async (msg) => {
    try {
      const { user, profile } = await getOrCreateUser(msg);
      const planId = profile.plan_id || 'free';
      const planExpiresAt = profile.plan_expires_at;

      let planName = 'Free Tier';
      let planLimit = 10;
      let expiryInfo = 'Lifetime';

      if (planId !== 'free') {
        const plan = await db.getPlanById(planId);
        if (plan) {
          planName = plan.name;
          planLimit = plan.limit;
        } else {
          planName = planId.toUpperCase();
        }
        if (planExpiresAt) {
          expiryInfo = new Date(planExpiresAt).toLocaleDateString();
        }
      }

      const countToday = await db.getTodayTransactionCount(profile.profile_id);

      let resMsg = `💳 *Your Subscription Plan Details*\n\n`;
      resMsg += `• *Plan Name:* \`${planName}\`\n`;
      resMsg += `• *Daily Limits:* \`${countToday} / ${planLimit}\` transactions today\n`;
      resMsg += `• *Expires On:* \`${expiryInfo}\`\n\n`;

      const plans = await db.getAllPlans();
      const inlineKeyboard = [];
      if (plans.length > 0) {
        inlineKeyboard.push([{ text: '🚀 Upgrade / Change Plan', callback_data: 'cat_upgrade' }]);
      }

      bot.sendMessage(msg.chat.id, resMsg, {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: inlineKeyboard }
      });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error displaying plan info.');
    }
  });

  // /home
  bot.onText(/\/home/, async (msg) => {
    try {
      const customHome = await db.getSetting('home_description');
      if (customHome) {
        return bot.sendMessage(msg.chat.id, customHome, { parse_mode: 'Markdown' });
      }

      // Fallback default
      let homeMsg = `ℹ️ *Ahnajak Pay payment gateway:*\n\n`;
      homeMsg += `We facilitate instant mobile payments via ABA Pay & KHQR standard without requiring heavy setup. Fully automated, instant webhook confirmations, and highly optimized for mobile devices.`;
      bot.sendMessage(msg.chat.id, homeMsg, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error loading description.');
    }
  });

  // ─── ADMIN COMMANDS ───────────────────────────────────────────

  // /admin_stats
  bot.onText(/\/admin_stats/, async (msg) => {
    if (!isAdmin(msg.from ? msg.from.username : null)) return bot.sendMessage(msg.chat.id, '❌ Access Denied.');

    try {
      const transactions = await db.getAllTransactions();
      const users = await db.getAllUsers();
      
      let volume = 0;
      let successCount = 0;
      let expiredCount = 0;
      let pendingCount = 0;

      transactions.forEach(t => {
        if (t.status === 'SUCCESS') {
          volume += parseFloat(t.amount);
          successCount++;
        } else if (t.status === 'EXPIRED') {
          expiredCount++;
        } else {
          pendingCount++;
        }
      });

      const txCount = transactions.length;
      const successRate = txCount > 0 ? Math.round((successCount / txCount) * 100) : 0;

      let adminMsg = `👑 *System Performance Stats:*\n\n`;
      adminMsg += `👥 *Total Users:* \`${users.length}\`\n`;
      adminMsg += `📊 *Total Transactions:* \`${txCount}\`\n`;
      adminMsg += `💰 *Successful Volume:* \`${volume.toFixed(2)} USD\`\n`;
      adminMsg += `📈 *Success Rate:* \`${successRate}%\`\n\n`;
      adminMsg += `🟢 Success: \`${successCount}\` | 🟡 Pending: \`${pendingCount}\` | 🔴 Expired: \`${expiredCount}\``;

      bot.sendMessage(msg.chat.id, adminMsg, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error fetching admin statistics.');
    }
  });

  // /admin_users
  bot.onText(/\/admin_users/, async (msg) => {
    if (!isAdmin(msg.from ? msg.from.username : null)) return bot.sendMessage(msg.chat.id, '❌ Access Denied.');

    try {
      const users = await db.getAllUsers();
      let resMsg = `👥 *Registered Gateway Users (${users.length}):*\n\n`;
      users.forEach((u, i) => {
        resMsg += `${i+1}. *${u.username}* (Role: \`${u.role}\`)\n`;
        if (u.telegram_username) resMsg += `   TG Username: @${u.telegram_username}\n`;
        if (u.aba_pay_link) resMsg += `   ABA Link: _Configured_\n`;
        resMsg += `\n`;
      });

      bot.sendMessage(msg.chat.id, resMsg, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error listing users.');
    }
  });

  // /admin_set_paylink <username> <URL>
  bot.onText(/\/admin_set_paylink\s+(\S+)\s+(\S+)/, async (msg, match) => {
    if (!isAdmin(msg.from ? msg.from.username : null)) return bot.sendMessage(msg.chat.id, '❌ Access Denied.');

    try {
      const targetUsername = match[1].trim();
      const url = match[2].trim();

      if (!url.startsWith('http://') && !url.startsWith('https://')) {
        return bot.sendMessage(msg.chat.id, '❌ Invalid URL format. Must start with http:// or https://');
      }

      // Find user
      const targetUser = await db.getUserByUsername(targetUsername);
      if (!targetUser) {
        return bot.sendMessage(msg.chat.id, `❌ User \`${targetUsername}\` not found.`);
      }

      // Get profile
      const profile = await db.getProfileByUserId(targetUser.id);
      if (!profile) {
        return bot.sendMessage(msg.chat.id, '❌ Profile not found for this user.');
      }

      // Save updated paylink
      await db.saveProfile({
        ...profile,
        user_id: targetUser.id,
        aba_pay_link: url
      });

      bot.sendMessage(msg.chat.id, `✅ Successfully updated ABA Pay Link for *@${targetUsername}* to:\n\`${url}\``, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error setting user paylink.');
    }
  });

  // /admin_set_billing_paylink <URL>
  bot.onText(/\/admin_set_billing_paylink\s+(.+)/, async (msg, match) => {
    if (!isAdmin(msg.from ? msg.from.username : null)) return bot.sendMessage(msg.chat.id, '❌ Access Denied.');
    try {
      const url = match[1].trim();
      await db.setSetting('admin_aba_pay_link', url);
      bot.sendMessage(msg.chat.id, `✅ Admin billing paylink updated to:\n\`${url}\``, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Failed to save billing paylink.');
    }
  });

  // /admin_set_billing_merchant <Name>
  bot.onText(/\/admin_set_billing_merchant\s+(.+)/, async (msg, match) => {
    if (!isAdmin(msg.from ? msg.from.username : null)) return bot.sendMessage(msg.chat.id, '❌ Access Denied.');
    try {
      const name = match[1].trim();
      await db.setSetting('admin_merchant_name', name);
      bot.sendMessage(msg.chat.id, `✅ Admin billing merchant name updated to: *${name}*`, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Failed to save billing merchant name.');
    }
  });

  // /admin_create_plan <id> <name> <price> <limit> <duration>
  bot.onText(/\/admin_create_plan\s+(\S+)\s+"([^"]+)"\s+(\S+)\s+(\S+)\s+(\S+)/, async (msg, match) => {
    if (!isAdmin(msg.from ? msg.from.username : null)) return bot.sendMessage(msg.chat.id, '❌ Access Denied.');
    try {
      const id = match[1].trim();
      const name = match[2].trim();
      const price = parseFloat(match[3]);
      const limit = parseInt(match[4]);
      const duration = match[5].trim();
      
      if (isNaN(price) || isNaN(limit)) {
        return bot.sendMessage(msg.chat.id, '❌ Price and Limit must be valid numbers.');
      }

      await db.savePlan({ id, name, price, limit, duration });
      bot.sendMessage(msg.chat.id, `✅ Plan *${name}* (${id}) created/updated:\n• Price: \`$${price.toFixed(2)}\`\n• Daily Limit: \`${limit}\` transactions\n• Duration: \`${duration}\``, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Failed to create plan.');
    }
  });

  // /admin_delete_plan <id>
  bot.onText(/\/admin_delete_plan\s+(\S+)/, async (msg, match) => {
    if (!isAdmin(msg.from ? msg.from.username : null)) return bot.sendMessage(msg.chat.id, '❌ Access Denied.');
    try {
      const id = match[1].trim();
      const deleted = await db.deletePlan(id);
      if (deleted) {
        bot.sendMessage(msg.chat.id, `✅ Plan \`${id}\` deleted successfully.`);
      } else {
        bot.sendMessage(msg.chat.id, `❌ Plan \`${id}\` not found.`);
      }
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Failed to delete plan.');
    }
  });

  // /admin_list_plans
  bot.onText(/\/admin_list_plans/, async (msg) => {
    if (!isAdmin(msg.from ? msg.from.username : null)) return bot.sendMessage(msg.chat.id, '❌ Access Denied.');
    try {
      const plans = await db.getAllPlans();
      if (plans.length === 0) {
        return bot.sendMessage(msg.chat.id, 'No plans configured yet. Use `/admin_create_plan` to add one.');
      }
      let resMsg = `📋 *Configured Subscription Plans:*\n\n`;
      plans.forEach(p => {
        resMsg += `• *${p.name}* (\`${p.id}\`):\n   Price: \`$${p.price.toFixed(2)}\` | Daily Limit: \`${p.limit}\` transactions\n\n`;
      });
      bot.sendMessage(msg.chat.id, resMsg, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Failed to list plans.');
    }
  });

  // /admin_create_user <username>
  bot.onText(/\/admin_create_user\s+(.+)/, async (msg, match) => {
    if (!isAdmin(msg.from ? msg.from.username : null)) return bot.sendMessage(msg.chat.id, '❌ Access Denied.');

    try {
      const username = match[1].trim();
      const existing = await db.getUserByUsername(username);
      if (existing) {
        return bot.sendMessage(msg.chat.id, `❌ Username \`${username}\` is already taken.`);
      }

      const password_hash = crypto.randomBytes(20).toString('hex');
      const newUser = await db.createUser({
        username,
        password_hash,
        role: 'client'
      });

      await db.saveProfile({
        user_id: newUser.id,
        aba_pay_link: '',
        webhook_url: '',
        custom_payload: '',
        show_deeplink: 1,
        show_timer: 1
      });

      bot.sendMessage(msg.chat.id, `✅ User \`${username}\` created successfully.`);
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error creating user.');
    }
  });

  // /admin_delete_user <username>
  bot.onText(/\/admin_delete_user\s+(.+)/, async (msg, match) => {
    if (!isAdmin(msg.from ? msg.from.username : null)) return bot.sendMessage(msg.chat.id, '❌ Access Denied.');

    try {
      const username = match[1].trim();
      const user = await db.getUserByUsername(username);
      if (!user) {
        return bot.sendMessage(msg.chat.id, `❌ User \`${username}\` not found.`);
      }

      await db.deleteUser(user.id);
      bot.sendMessage(msg.chat.id, `✅ User \`${username}\` has been deleted.`);
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error deleting user.');
    }
  });

  // /admin_set_home <text>
  bot.onText(/\/admin_set_home\s+([\s\S]+)/, async (msg, match) => {
    if (!isAdmin(msg.from ? msg.from.username : null)) return bot.sendMessage(msg.chat.id, '❌ Access Denied.');

    try {
      const text = match[1].trim();
      await db.setSetting('home_description', text);
      bot.sendMessage(msg.chat.id, `✅ Home Description updated successfully.`);
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error updating Home Description.');
    }
  });

  // /admin_set_docs <text>
  bot.onText(/\/admin_set_docs\s+([\s\S]+)/, async (msg, match) => {
    if (!isAdmin(msg.from ? msg.from.username : null)) return bot.sendMessage(msg.chat.id, '❌ Access Denied.');

    try {
      const text = match[1].trim();
      await db.setSetting('api_docs', text);
      bot.sendMessage(msg.chat.id, `✅ API Documentation updated successfully.`);
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error updating API Docs.');
    }
  });

  // /admin_broadcast <message>
  bot.onText(/\/admin_broadcast\s+([\s\S]+)/, async (msg, match) => {
    if (!isAdmin(msg.from ? msg.from.username : null)) return bot.sendMessage(msg.chat.id, '❌ Access Denied.');

    try {
      const text = match[1].trim();
      const users = await db.getAllUsers();
      let sentCount = 0;

      for (const u of users) {
        if (u.telegram_chat_id) {
          try {
            await bot.sendMessage(u.telegram_chat_id, `📢 *Broadcast Announcement:*\n\n${text}`, { parse_mode: 'Markdown' });
            sentCount++;
          } catch (e) {
            console.error(`Failed to send broadcast to ${u.username}:`, e.message);
          }
        }
      }

      bot.sendMessage(msg.chat.id, `✅ Broadcast sent to ${sentCount} users.`);
    } catch (err) {
      console.error(err);
      bot.sendMessage(msg.chat.id, '❌ Error running broadcast.');
    }
  });

  // /link_group command (run inside a group chat to link it to the sender's gateway profile)
  bot.onText(/\/link_group/, async (msg) => {
    const chat_id = msg.chat.id;
    
    // Ensure this is run in a group or supergroup
    if (msg.chat.type !== 'group' && msg.chat.type !== 'supergroup') {
      return bot.sendMessage(chat_id, '❌ This command can only be used inside a group or supergroup chat.');
    }

    try {
      const from_id = msg.from.id;
      const tg_username = msg.from.username;

      // Find user by telegram details
      let user = await db.getUserByTelegramChatId(from_id);
      if (!user && tg_username) {
        user = await db.getUserByTelegramUsername(tg_username);
      }

      if (!user) {
        return bot.sendMessage(chat_id, `❌ @${tg_username || 'User'}, you must first start the bot in a private chat to register before linking a group.`);
      }

      const profile = await db.getProfileByUserId(user.id);
      if (!profile) {
        return bot.sendMessage(chat_id, '❌ Profile configuration not found.');
      }

      // Save group chat ID into the profile
      await db.saveProfile({
        ...profile,
        user_id: user.id,
        telegram_group_chat_id: chat_id
      });

      bot.sendMessage(chat_id, `✅ *Success!* This group has been successfully linked to the payment gateway profile of *@${user.username}*.\n\nAll successful transaction notifications for this profile will be sent here.`, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(chat_id, '❌ Failed to link group chat.');
    }
  });

  // Listen for custom keyboard button clicks
  bot.on('message', async (msg) => {
    if (msg.text && msg.text.startsWith('/')) return;

    const chat_id = msg.chat.id;
    const text = msg.text ? msg.text.trim() : '';

    // Check if the user is in a state expecting input (private chats only)
    if (msg.chat.type === 'private') {
      const session = userSessions.get(chat_id);
      if (session) {
        if (session.state === 'WAIT_PREVIEW_AMOUNT') {
          userSessions.delete(chat_id);
          await runPaymentPreviewTest(chat_id, text, msg);
          return;
        }
        if (session.state === 'WAIT_CHECKOUT_AMOUNT') {
          userSessions.delete(chat_id);
          await runCheckoutReviewTest(chat_id, text, msg);
          return;
        }
      }
    }

    if (text.includes('Main Categories') || text.includes('Main Menu')) {
      await sendMainDashboard(chat_id, null, msg.from ? msg.from.username : null);
    } else if (text.includes('View Config') || text.includes('Quick Config')) {
      if (msg.chat.type !== 'private') {
        return bot.sendMessage(chat_id, '🔒 *Security Alert:* Gateway credentials and settings can only be displayed in a private chat with the bot.', { parse_mode: 'Markdown' });
      }
      bot.processUpdate({ message: { ...msg, text: '/config' } });
    } else if (text.includes('API Docs') || text.includes('Quick Docs')) {
      bot.processUpdate({ message: { ...msg, text: '/docs' } });
    } else if (text.includes('Transactions')) {
      bot.processUpdate({ message: { ...msg, text: '/transactions' } });
    } else if (text.includes('Home Info')) {
      bot.processUpdate({ message: { ...msg, text: '/home' } });
    } else if (text.includes('Subscription Plans')) {
      bot.processUpdate({ message: { ...msg, text: '/plan' } });
    } else if (text.includes('Regenerate Keys')) {
      if (msg.chat.type !== 'private') {
        return bot.sendMessage(chat_id, '🔒 *Security Alert:* API keys can only be regenerated in a private chat with the bot.', { parse_mode: 'Markdown' });
      }
      bot.processUpdate({ message: { ...msg, text: '/regen_keys' } });
    } else if (text.includes('Toggle Options')) {
      if (msg.chat.type !== 'private') {
        return bot.sendMessage(chat_id, '🔒 *Security Alert:* Gateway configuration can only be toggled in a private chat with the bot.', { parse_mode: 'Markdown' });
      }
      const inlineToggles = {
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'Toggle Deep Link', callback_data: 'click_toggle_deeplink' },
              { text: 'Toggle Timer', callback_data: 'click_toggle_timer' }
            ]
          ]
        }
      };
      bot.sendMessage(chat_id, '📲 *Configure Gateway Options:*', { parse_mode: 'Markdown', ...inlineToggles });
    }
  });

  // Helper for Payment Preview simulation
  async function runPaymentPreviewTest(chatId, textAmount, msg) {
    const amount = parseFloat(textAmount);
    if (isNaN(amount) || amount <= 0) {
      return bot.sendMessage(chatId, '❌ Invalid amount. Please enter a valid number greater than 0.');
    }

    bot.sendMessage(chatId, `⏳ *Processing Preview for ${amount.toFixed(2)} USD...*`, { parse_mode: 'Markdown' });

    try {
      const { profile } = await getOrCreateUser(msg);
      if (!profile || !profile.aba_pay_link) {
        return bot.sendMessage(chatId, '❌ ABA Pay Link is not configured in your profile. Please configure it under Gateway Setup first.');
      }

      // Fetch ABA Pay Link
      const htmlRes = await fetch(profile.aba_pay_link);
      if (!htmlRes.ok) throw new Error('Failed to retrieve the ABA Pay Link page.');
      const html = await htmlRes.text();

      const nuxtMatch = html.match(/<script>\s*window\.__NUXT__\s*=\s*([\s\S]+?);\s*<\/script>/);
      if (!nuxtMatch) throw new Error('Could not parse Nuxt state initialization from ABA page.');
      const nuxtContent = nuxtMatch[1];
      const abaDataMatch = nuxtContent.match(/aba_data="([^"]+)"/);
      const reqTimeMatch = nuxtContent.match(/request_time:"([^"]+)"/);

      if (!abaDataMatch || !reqTimeMatch) throw new Error('Failed to extract aba_data or request_time tokens.');
      const aba_data = abaDataMatch[1].replace(/\\u002F/g, '/');
      const request_time = reqTimeMatch[1];
      const additional_fields = JSON.stringify({ amount: amount.toFixed(2) });

      const rawListHash = request_time + aba_data + additional_fields;
      const computedListHash = crypto.createHash('sha512').update(rawListHash).digest('hex');

      const optRes = await fetch('https://pwapp.ababank.com/api/pw-app/v1/payment/gateway/list-payment-options', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'language': 'en' },
        body: JSON.stringify({ additional_fields, request_time, aba_data, hash: computedListHash })
      });

      if (!optRes.ok) throw new Error('ABA Gateway rejected options query.');
      const optJson = await optRes.json();
      if (!optJson.token || !optJson.client_id) throw new Error('No session token returned from ABA.');

      // Save Transaction
      const newTx = await db.createTransaction({
        profile_id: profile.profile_id,
        client_transaction_id: 'BOT_PREVIEW_' + Date.now(),
        amount: amount.toFixed(2),
        currency: 'USD',
        remark: 'Bot Payment Preview',
        success_url: '',
        aba_token: optJson.token,
        aba_client_id: optJson.client_id,
        aba_qr_string: optJson.qr_string,
        aba_request_time: request_time,
        aba_deeplink: `abamobilebank://ababank.com?type=payway&qrcode=${encodeURIComponent(optJson.qr_string)}`,
        show_deeplink: profile.show_deeplink,
        show_timer: profile.show_timer,
        merchant_name: profile.merchant_name || optJson.transaction_summary?.merchant?.company || 'Ahnajak Merchant',
        merchant_logo: optJson.transaction_summary?.merchant?.company_logo || ''
      });

      // Generate QR Code Buffer
      const qrBuffer = await QRCode.toBuffer(optJson.qr_string, { width: 300 });

      let previewMsg = `📱 <b>Payment Preview Session Created!</b> \n\n`;
      previewMsg += `<b>Merchant:</b> <code>${newTx.merchant_name}</code>\n`;
      previewMsg += `<b>Amount:</b> <code>${newTx.amount} USD</code>\n`;
      previewMsg += `<b>Tx ID:</b> <code>${newTx.id}</code>\n\n`;
      previewMsg += `🔗 <b>Mobile Deep Link:</b> \n<a href="${newTx.aba_deeplink}">Open in ABA Mobile App</a>`;

      await bot.sendPhoto(chatId, qrBuffer, { caption: previewMsg, parse_mode: 'HTML' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(chatId, `❌ Preview Test Failed: ${err.message}`);
    }
  }

  // Helper for Checkout Review simulation
  async function runCheckoutReviewTest(chatId, textAmount, msg) {
    const amount = parseFloat(textAmount);
    if (isNaN(amount) || amount <= 0) {
      return bot.sendMessage(chatId, '❌ Invalid amount. Please enter a valid number greater than 0.');
    }

    bot.sendMessage(chatId, `⏳ <b>Generating Checkout Review Link for ${amount.toFixed(2)} USD...</b>`, { parse_mode: 'HTML' });

    try {
      const { profile } = await getOrCreateUser(msg);
      if (!profile || !profile.aba_pay_link) {
        return bot.sendMessage(chatId, '❌ ABA Pay Link is not configured. Please configure it under Gateway Setup first.');
      }

      // Fetch ABA Pay Link
      const htmlRes = await fetch(profile.aba_pay_link);
      if (!htmlRes.ok) throw new Error('Failed to retrieve the ABA Pay Link page.');
      const html = await htmlRes.text();

      const nuxtMatch = html.match(/<script>\s*window\.__NUXT__\s*=\s*([\s\S]+?);\s*<\/script>/);
      if (!nuxtMatch) throw new Error('Could not parse Nuxt state from ABA page.');
      const nuxtContent = nuxtMatch[1];
      const abaDataMatch = nuxtContent.match(/aba_data="([^"]+)"/);
      const reqTimeMatch = nuxtContent.match(/request_time:"([^"]+)"/);

      if (!abaDataMatch || !reqTimeMatch) throw new Error('Failed to extract ABA session tokens.');
      const aba_data = abaDataMatch[1].replace(/\\u002F/g, '/');
      const request_time = reqTimeMatch[1];
      const additional_fields = JSON.stringify({ amount: amount.toFixed(2) });

      const rawListHash = request_time + aba_data + additional_fields;
      const computedListHash = crypto.createHash('sha512').update(rawListHash).digest('hex');

      const optRes = await fetch('https://pwapp.ababank.com/api/pw-app/v1/payment/gateway/list-payment-options', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'language': 'en' },
        body: JSON.stringify({ additional_fields, request_time, aba_data, hash: computedListHash })
      });

      if (!optRes.ok) throw new Error('ABA Gateway rejected request.');
      const optJson = await optRes.json();
      if (!optJson.token || !optJson.client_id) throw new Error('No session token returned from ABA.');

      // Save Transaction
      const newTx = await db.createTransaction({
        profile_id: profile.profile_id,
        client_transaction_id: 'BOT_REVIEW_' + Date.now(),
        amount: amount.toFixed(2),
        currency: 'USD',
        remark: 'Bot Checkout Review',
        success_url: '',
        aba_token: optJson.token,
        aba_client_id: optJson.client_id,
        aba_qr_string: optJson.qr_string,
        aba_request_time: request_time,
        aba_deeplink: `abamobilebank://ababank.com?type=payway&qrcode=${encodeURIComponent(optJson.qr_string)}`,
        show_deeplink: profile.show_deeplink,
        show_timer: profile.show_timer,
        merchant_name: profile.merchant_name || optJson.transaction_summary?.merchant?.company || 'Ahnajak Merchant',
        merchant_logo: optJson.transaction_summary?.merchant?.company_logo || ''
      });

      const checkoutUrl = `https://abapay.kesor.cam/payment/checkout/${newTx.id}`;

      let reviewMsg = `💻 <b>Checkout Review Page Generated!</b> \n\n`;
      reviewMsg += `Use this temporary link to test how the checkout page looks for your customers:\n\n`;
      reviewMsg += `🔗 <b>Checkout Link:</b> \n${checkoutUrl}`;

      bot.sendMessage(chatId, reviewMsg, { parse_mode: 'HTML' });
    } catch (err) {
      console.error(err);
      bot.sendMessage(chatId, `❌ Checkout Link Generation Failed: ${err.message}`);
    }
  }

  // Handle Callback Queries (Interactive Sub-menus and buttons)
  bot.on('callback_query', async (query) => {
    const chat_id = query.message.chat.id;
    const message_id = query.message.message_id;
    const data = query.data;
    const fromUsername = query.from ? query.from.username : null;

    try {
      const isPrivate = query.message && query.message.chat && query.message.chat.type === 'private';
      
      // Block settings modification callbacks in public groups for security
      if (!isPrivate && (data === 'cat_config' || (data.startsWith('action_') && data !== 'action_view_docs' && data !== 'action_view_home'))) {
        return bot.answerCallbackQuery(query.id, {
          text: '🔒 For security, settings can only be managed in a private chat with the bot.',
          show_alert: true
        });
      }

      const fromId = query.from ? query.from.id : null;
      let user = null;

      // 1. In group chats, PRIORITIZE finding the user account representing the group itself
      if (!isPrivate) {
        user = await db.getUserByTelegramChatId(chat_id);
      }

      // 2. Fallback: Find user by their individual Telegram ID / username
      if (!user && fromId) {
        user = await db.getUserByTelegramChatId(fromId);
      }
      if (!user && fromUsername) {
        user = await db.getUserByTelegramUsername(fromUsername);
      }

      // 1. HANDLE CATEGORY ROUTING
      if (data === 'menu_main') {
        await sendMainDashboard(chat_id, message_id, fromUsername);
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'cat_config') {
        if (!user) return bot.answerCallbackQuery(query.id, { text: '❌ Please use /start first.', show_alert: true });
        
        let configText = `⚙️ *Gateway Setup & Configurations*\n\n`;
        configText += `Select a parameter to view or change below. To update webhooks or pay links, select them and follow the format prompt:`;
        
        const configKeyboard = [
          [
            { text: '🔍 View Credentials', callback_data: 'action_view_config' },
            { text: '🔑 Regen API Keys', callback_data: 'action_regen_keys' }
          ],
          [
            { text: '🔗 Set ABA Pay Link', callback_data: 'action_set_paylink' },
            { text: '🌐 Set Webhook URL', callback_data: 'action_set_webhook' }
          ],
          [
            { text: '📝 Custom Payload', callback_data: 'action_set_payload' },
            { text: '🏢 Set Merchant Name', callback_data: 'action_set_merchant' }
          ],
          [
            { text: '📲 Toggle Deep Link', callback_data: 'action_toggle_deeplink' },
            { text: '⏱️ Toggle Timer', callback_data: 'action_toggle_timer' }
          ],
          [{ text: '🔙 Back to Categories', callback_data: 'menu_main' }]
        ];

        await bot.editMessageText(configText, {
          chat_id: chat_id,
          message_id: message_id,
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: configKeyboard }
        });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'cat_reports') {
        if (!user) return bot.answerCallbackQuery(query.id, { text: '❌ Please use /start first.', show_alert: true });
        
        let reportsText = `📊 *Transaction Reports & Statistics*\n\n`;
        reportsText += `Query recent reports and payment statistics directly:`;
        
        const reportsKeyboard = [
          [{ text: '📈 View Last 10 Transactions', callback_data: 'action_view_transactions' }],
          [{ text: '🔙 Back to Categories', callback_data: 'menu_main' }]
        ];

        await bot.editMessageText(reportsText, {
          chat_id: chat_id,
          message_id: message_id,
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: reportsKeyboard }
        });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'cat_test') {
        if (!user) return bot.answerCallbackQuery(query.id, { text: '❌ Please use /start first.', show_alert: true });

        let testText = `🧪 *Payment Tests & Previews*\n\n`;
        testText += `Select a preview mode to test your integration setup:`;

        const testKeyboard = [
          [
            { text: '📱 Test Payment Preview', callback_data: 'action_test_preview' },
            { text: '💻 Review Checkout Page', callback_data: 'action_review_checkout' }
          ],
          [{ text: '🔙 Back to Categories', callback_data: 'menu_main' }]
        ];

        await bot.editMessageText(testText, {
          chat_id: chat_id,
          message_id: message_id,
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: testKeyboard }
        });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'cat_docs') {
        let docsText = `📚 *API Integration & Documentation*\n\n`;
        docsText += `Read our full API standard definitions and dynamic description:`;

        const docsKeyboard = [
          [
            { text: '📖 Read API Docs', callback_data: 'action_view_docs' },
            { text: 'ℹ️ Service Info', callback_data: 'action_view_home' }
          ],
          [{ text: '🔙 Back to Categories', callback_data: 'menu_main' }]
        ];

        await bot.editMessageText(docsText, {
          chat_id: chat_id,
          message_id: message_id,
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: docsKeyboard }
        });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'cat_admin') {
        if (!isAdmin(fromUsername)) {
          return bot.answerCallbackQuery(query.id, { text: '❌ Access Denied: Admin role required.', show_alert: true });
        }

        let adminText = `👑 *Admin Management Panel*\n\n`;
        adminText += `Select a system administration action:`;

        const adminKeyboard = [
          [
            { text: '📈 System Stats', callback_data: 'action_admin_stats' },
            { text: '👥 List All Users', callback_data: 'action_admin_users' }
          ],
          [
            { text: '🔗 Set User Paylink', callback_data: 'action_admin_set_paylink' },
            { text: '📢 Broadcast Announcement', callback_data: 'action_admin_broadcast' }
          ],
          [
            { text: '💳 Billing Paylink', callback_data: 'action_admin_set_billing_paylink' },
            { text: '🏢 Billing Merchant', callback_data: 'action_admin_set_billing_merchant' }
          ],
          [
            { text: '➕ Create Plan', callback_data: 'action_admin_create_plan' },
            { text: '📋 List Plans', callback_data: 'action_admin_list_plans' }
          ],
          [
            { text: '🏠 Edit Home Info', callback_data: 'action_admin_home' },
            { text: '📖 Edit API Docs', callback_data: 'action_admin_docs' }
          ],
          [{ text: '🔙 Back to Categories', callback_data: 'menu_main' }]
        ];

        await bot.editMessageText(adminText, {
          chat_id: chat_id,
          message_id: message_id,
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: adminKeyboard }
        });
        return bot.answerCallbackQuery(query.id);
      }

      // 2. HANDLE SUB-ACTIONS
      if (!user && data.startsWith('action_') && data !== 'action_view_docs' && data !== 'action_view_home') {
        return bot.answerCallbackQuery(query.id, { text: '❌ Account not linked.', show_alert: true });
      }

      const profile = user ? await db.getProfileByUserId(user.id) : null;

      // Gateway Setup Sub-actions
      if (data === 'action_view_config') {
        bot.processUpdate({ message: { chat: { id: chat_id }, from: query.from, text: '/config' } });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_regen_keys') {
        bot.processUpdate({ message: { chat: { id: chat_id }, from: query.from, text: '/regen_keys' } });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_set_paylink') {
        bot.sendMessage(chat_id, `🔗 To update your ABA Pay Link, please send a message in this format:\n\n\`/set_paylink YOUR_PAYLINK_URL\``, { parse_mode: 'Markdown' });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_set_webhook') {
        bot.sendMessage(chat_id, `🌐 To update your Webhook URL, please send a message in this format:\n\n\`/set_webhook YOUR_WEBHOOK_URL\``, { parse_mode: 'Markdown' });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_set_payload') {
        bot.sendMessage(chat_id, `📝 To update your custom JSON payload, please send a message in this format:\n\n\`/set_payload YOUR_JSON_CONTENT\``, { parse_mode: 'Markdown' });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_set_merchant') {
        bot.sendMessage(chat_id, `🏢 To update your display merchant name, please send a message in this format:\n\n\`/set_merchant YOUR_MERCHANT_NAME\``, { parse_mode: 'Markdown' });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_toggle_deeplink') {
        const val = profile.show_deeplink === 1 ? 0 : 1;
        await db.saveProfile({ ...profile, user_id: user.id, show_deeplink: val });
        bot.answerCallbackQuery(query.id, { text: `Deep link set to: ${val === 1 ? 'ENABLED' : 'DISABLED'}` });
        bot.processUpdate({ callback_query: { ...query, data: 'cat_config' } });
      }

      if (data === 'action_toggle_timer') {
        const val = profile.show_timer === 1 ? 0 : 1;
        await db.saveProfile({ ...profile, user_id: user.id, show_timer: val });
        bot.answerCallbackQuery(query.id, { text: `Timer set to: ${val === 1 ? 'ENABLED' : 'DISABLED'}` });
        bot.processUpdate({ callback_query: { ...query, data: 'cat_config' } });
      }

      // Preview / Testing Sub-actions
      if (data === 'action_test_preview') {
        userSessions.set(chat_id, { state: 'WAIT_PREVIEW_AMOUNT' });
        bot.sendMessage(chat_id, '💵 Please enter the amount in USD for the test payment (e.g. `5.00` or `10.00`):', { parse_mode: 'Markdown' });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_review_checkout') {
        userSessions.set(chat_id, { state: 'WAIT_CHECKOUT_AMOUNT' });
        bot.sendMessage(chat_id, '💵 Please enter the amount in USD to generate the checkout review link (e.g. `20.00`):', { parse_mode: 'Markdown' });
        return bot.answerCallbackQuery(query.id);
      }

      // Reports Sub-actions
      if (data === 'action_view_transactions') {
        bot.processUpdate({ message: { chat: { id: chat_id }, from: query.from, text: '/transactions' } });
        return bot.answerCallbackQuery(query.id);
      }

      // Docs Sub-actions
      if (data === 'action_view_docs') {
        bot.processUpdate({ message: { chat: { id: chat_id }, from: query.from, text: '/docs' } });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_view_home') {
        bot.processUpdate({ message: { chat: { id: chat_id }, from: query.from, text: '/home' } });
        return bot.answerCallbackQuery(query.id);
      }

      // Admin Panel Sub-actions
      if (data === 'action_admin_stats') {
        bot.processUpdate({ message: { chat: { id: chat_id }, from: query.from, text: '/admin_stats' } });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_admin_users') {
        bot.processUpdate({ message: { chat: { id: chat_id }, from: query.from, text: '/admin_users' } });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_admin_set_paylink') {
        bot.sendMessage(chat_id, `🔗 To update a user's ABA Pay Link, please send a message in this format:\n\n\`/admin_set_paylink USERNAME URL\``, { parse_mode: 'Markdown' });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_admin_broadcast') {
        bot.sendMessage(chat_id, `📢 To broadcast an announcement, please send a message in this format:\n\n\`/admin_broadcast YOUR_BROADCAST_MESSAGE\``, { parse_mode: 'Markdown' });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_admin_home') {
        bot.sendMessage(chat_id, `🏠 To edit the Home description, please send a message in this format:\n\n\`/admin_set_home YOUR_DESCRIPTION_TEXT\``, { parse_mode: 'Markdown' });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_admin_docs') {
        bot.sendMessage(chat_id, `📖 To edit the API Docs, please send a message in this format:\n\n\`/admin_set_docs YOUR_DOCUMENTATION_TEXT\``, { parse_mode: 'Markdown' });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_admin_set_billing_paylink') {
        bot.sendMessage(chat_id, `💳 To set the Admin Billing Paylink, please send a message in this format:\n\n\`/admin_set_billing_paylink YOUR_PAY_LINK_URL\``, { parse_mode: 'Markdown' });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_admin_set_billing_merchant') {
        bot.sendMessage(chat_id, `🏢 To set the Admin Billing Merchant Name, please send a message in this format:\n\n\`/admin_set_billing_merchant YOUR_MERCHANT_NAME\``, { parse_mode: 'Markdown' });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_admin_create_plan') {
        bot.sendMessage(chat_id, `➕ To create or edit a plan, please send a message in this format:\n\n\`/admin_create_plan ID "Plan Name" PRICE DAILY_LIMIT DURATION\`\n\n*Example*:\n\`/admin_create_plan pro "Pro Plan" 5.00 1000 1MONTH\``, { parse_mode: 'Markdown' });
        return bot.answerCallbackQuery(query.id);
      }

      if (data === 'action_admin_list_plans') {
        bot.processUpdate({ message: { chat: { id: chat_id }, from: query.from, text: '/admin_list_plans' } });
        return bot.answerCallbackQuery(query.id);
      }
      if (data === 'cat_upgrade') {
        const plans = await db.getAllPlans();
        if (plans.length === 0) {
          return bot.answerCallbackQuery(query.id, { text: '❌ No plans are configured for purchase yet.', show_alert: true });
        }

        let upgradeText = `🚀 *Upgrade to a Premium Plan*\n\n`;
        upgradeText += `Select a plan below to upgrade. Payments are verified automatically:\n\n`;

        const upgradeKeyboard = [];
        plans.forEach(p => {
          upgradeKeyboard.push([{
            text: `🛒 Buy ${p.name} - $${p.price.toFixed(2)}/mo`,
            callback_data: `buy_plan_${p.id}`
          }]);
        });
        upgradeKeyboard.push([{ text: '🔙 Back', callback_data: 'menu_main' }]);

        await bot.editMessageText(upgradeText, {
          chat_id: chat_id,
          message_id: message_id,
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: upgradeKeyboard }
        });
        return bot.answerCallbackQuery(query.id);
      }

      if (data.startsWith('buy_plan_')) {
        const planId = data.replace('buy_plan_', '');
        const plan = await db.getPlanById(planId);
        if (!plan) return bot.answerCallbackQuery(query.id, { text: '❌ Plan not found.', show_alert: true });

        await generateBillingInvoice(chat_id, plan, user);
        return bot.answerCallbackQuery(query.id);
      }

    } catch (err) {
      console.error(err);
      bot.answerCallbackQuery(query.id, { text: '❌ Action failed.' });
    }
  });
}

// Function to send payment notifications to Telegram
async function notifyPaymentSuccess(tx) {
  if (!bot) return;

  try {
    if (tx.profile_id === 'SYSTEM_BILLING') {
      const match = tx.remark.match(/Upgrade Plan: (\S+) for user (\S+)/);
      if (match) {
        const planId = match[1];
        const userId = match[2];
        const user = await db.getUserById(userId);
        const plan = await db.getPlanById(planId);
        if (user && user.telegram_chat_id) {
          const successMsg = `🎉 *Subscription Plan Upgraded Successfully!*\n\n` +
            `• *Plan Purchased:* \`${plan ? plan.name : planId.toUpperCase()}\`\n` +
            `• *Amount Paid:* \`${tx.amount} ${tx.currency}\`\n` +
            `• *Duration:* \`${plan && plan.duration ? plan.duration : '30 Days'}\`\n\n` +
            `Your daily transaction limits have been successfully upgraded! Thank you for choosing Ahnajak Pay.`;
          
          await bot.sendMessage(user.telegram_chat_id, successMsg, { parse_mode: 'Markdown' });
        }
      }
      return;
    }

    const profile = await db.getProfileByProfileId(tx.profile_id);
    if (!profile) return;

    const user = await db.getUserById(profile.user_id);
    if (!user) return;

    const successMsg = `🟢 *Payment Success Notification!*\n\n` +
      `*Merchant:* ${tx.merchant_name || 'Ahnajak Pay'}\n` +
      `*Transaction ID:* \`${tx.client_transaction_id}\`\n` +
      `*Amount:* \`${tx.amount} USD\`\n` +
      `*Remark:* _${tx.remark || 'N/A'}_\n` +
      `*Status:* \`SUCCESS\`\n` +
      `*Time:* _${new Date(tx.created_at).toLocaleString()}_`;

    // 1. Send direct message to client if chat ID is linked
    if (user.telegram_chat_id) {
      try {
        await bot.sendMessage(user.telegram_chat_id, successMsg, { parse_mode: 'Markdown' });
      } catch (e) {
        console.error(`Failed to notify user direct chat:`, e.message);
      }
    }

    // 2. Send message to client's linked Telegram group chat (if configured)
    if (profile.telegram_group_chat_id) {
      try {
        await bot.sendMessage(profile.telegram_group_chat_id, successMsg, { parse_mode: 'Markdown' });
      } catch (e) {
        console.error(`Failed to notify client's linked group chat:`, e.message);
      }
    }

    // 3. Send message to configured global Support Group Chat (as backup/admin log)
    const globalGroupChatId = process.env.TELEGRAM_GROUP_CHAT_ID;
    if (globalGroupChatId && globalGroupChatId !== 'YOUR_TELEGRAM_GROUP_CHAT_ID_HERE') {
      try {
        await bot.sendMessage(globalGroupChatId, successMsg, { parse_mode: 'Markdown' });
      } catch (e) {
        console.error(`Failed to notify global group chat:`, e.message);
      }
    }
  } catch (err) {
    console.error('Failed to dispatch Telegram notifications:', err);
  }
}

// Helper to generate a subscription billing transaction
async function generateBillingInvoice(chatId, plan, user) {
  const billingPaylink = await db.getSetting('admin_aba_pay_link');
  const billingMerchant = await db.getSetting('admin_merchant_name') || 'Admin Billing';

  if (!billingPaylink) {
    return bot.sendMessage(chatId, '❌ *Upgrade Failed:* The administrator has not configured the billing gateway pay link yet. Please contact support.', { parse_mode: 'Markdown' });
  }

  const statusMsg = await bot.sendMessage(chatId, `⏳ *Generating payment invoice for ${plan.name} ($${plan.price.toFixed(2)})...*`, { parse_mode: 'Markdown' });

  try {
    const htmlRes = await fetch(billingPaylink);
    if (!htmlRes.ok) throw new Error('Failed to retrieve Admin Pay Link page.');
    const html = await htmlRes.text();

    const nuxtMatch = html.match(/<script>\s*window\.__NUXT__\s*=\s*([\s\S]+?);\s*<\/script>/);
    if (!nuxtMatch) throw new Error('Could not parse Nuxt state from Admin page.');
    const nuxtContent = nuxtMatch[1];
    const abaDataMatch = nuxtContent.match(/aba_data="([^"]+)"/);
    const reqTimeMatch = nuxtContent.match(/request_time:"([^"]+)"/);

    if (!abaDataMatch || !reqTimeMatch) throw new Error('Failed to extract admin aba_data or request_time.');
    const aba_data = abaDataMatch[1].replace(/\\u002F/g, '/');
    const request_time = reqTimeMatch[1];
    const additional_fields = JSON.stringify({ amount: plan.price.toFixed(2) });

    const rawListHash = request_time + aba_data + additional_fields;
    const computedListHash = crypto.createHash('sha512').update(rawListHash).digest('hex');

    const optRes = await fetch('https://pwapp.ababank.com/api/pw-app/v1/payment/gateway/list-payment-options', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'language': 'en' },
      body: JSON.stringify({ additional_fields, request_time, aba_data, hash: computedListHash })
    });

    if (!optRes.ok) {
      const errText = await optRes.text();
      throw new Error(`ABA Gateway rejected options query: ${errText}`);
    }
    const optJson = await optRes.json();
    if (!optJson.token || !optJson.client_id) {
      if (optJson.description) {
        throw new Error(`ABA Gateway Error: ${optJson.description}`);
      }
      throw new Error('No session token returned.');
    }

    const detectedCurrency = optJson.transaction_summary?.order_details?.currency || 'USD';

    // Save billing transaction under profile 'SYSTEM_BILLING'
    const newTx = await db.createTransaction({
      profile_id: 'SYSTEM_BILLING',
      client_transaction_id: 'BILL_' + Math.random().toString(36).substring(2, 15).toUpperCase(),
      amount: plan.price.toFixed(detectedCurrency === 'KHR' ? 0 : 2),
      currency: detectedCurrency,
      remark: `Upgrade Plan: ${plan.id} for user ${user.id}`,
      success_url: 'https://t.me/ahnajakpay_bot',
      aba_token: optJson.token,
      aba_client_id: optJson.client_id,
      aba_qr_string: optJson.qr_string,
      aba_request_time: request_time,
      aba_deeplink: `abamobilebank://ababank.com?type=payway&qrcode=${encodeURIComponent(optJson.qr_string)}`,
      show_deeplink: 1,
      show_timer: 1,
      merchant_name: billingMerchant,
      merchant_logo: ''
    });

    const baseUrl = `https://abapay.kesor.cam`;
    const checkoutUrl = `${baseUrl}/payment/checkout/${newTx.id}`;

    let invoiceMsg = `💳 *Payment Invoice Generated*\n\n`;
    invoiceMsg += `• *Upgrade Tier:* \`${plan.name}\`\n`;
    invoiceMsg += `• *Total Cost:* \`$${plan.price.toFixed(2)} USD\`\n`;
    invoiceMsg += `• *Status:* \`Pending Payment\`\n\n`;
    invoiceMsg += `Scan the QR or click below to check out. Your plan will activate automatically upon payment verification!`;

    const inlineInvoice = {
      reply_markup: {
        inline_keyboard: [
          [{ text: '💳 Pay Invoice Now', url: checkoutUrl }]
        ]
      }
    };

    const qrBuffer = await QRCode.toBuffer(optJson.qr_string, { margin: 2, width: 300 });
    await bot.deleteMessage(chatId, statusMsg.message_id).catch(() => {});
    await bot.sendPhoto(chatId, qrBuffer, { caption: invoiceMsg, parse_mode: 'Markdown', ...inlineInvoice });
  } catch (err) {
    console.error(err);
    await bot.deleteMessage(chatId, statusMsg.message_id).catch(() => {});
    
    let displayError = err.message;
    if (err.message.includes('{')) {
      try {
        const jsonStart = err.message.indexOf('{');
        const jsonStr = err.message.substring(jsonStart);
        const parsed = JSON.parse(jsonStr);
        if (parsed.status && parsed.status.message) {
          displayError = `ABA Gateway returned error: <b>${parsed.status.message}</b> (Code: ${parsed.status.code})`;
        }
      } catch (e) {}
    }
    
    bot.sendMessage(chatId, `❌ <b>Failed to generate checkout:</b>\n${displayError}`, { parse_mode: 'HTML' });
  }
}

module.exports = {
  initBot,
  notifyPaymentSuccess
};
