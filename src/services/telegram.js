const axios = require('axios');

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_ADMIN_CHAT_ID;

function getClient() {
  return axios.create({
    baseURL: `https://api.telegram.org/bot${BOT_TOKEN}`,
    timeout: 10000
  });
}

async function sendMessage(chatId, text, parseMode = 'HTML') {
  if (!BOT_TOKEN || !chatId) return null;
  try {
    const res = await getClient().post('/sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: parseMode,
      disable_web_page_preview: true
    });
    return res.data;
  } catch (err) {
    console.error('[Telegram] sendMessage error:', err.response?.data?.description || err.message);
    return null;
  }
}

async function sendAdminMessage(text) {
  if (!CHAT_ID) return null;
  return sendMessage(CHAT_ID, text);
}

// ── Notification Templates ─────────────────────────────────

function iconStatus(status) {
  const icons = {
    success: '✅', failed: '❌', refunded: '🔄',
    processing: '⚙️', paid: '💳', waiting_payment: '⏳',
    cancelled: '🚫', pending: '🕐'
  };
  return icons[status] || '📋';
}

// New order notification
async function notifyNewOrder(order, product) {
  const text = `
🛒 <b>ORDER BARU</b>
━━━━━━━━━━━━━━━━━━
📦 No. Order: <code>${order.order_number}</code>
🎮 Produk: ${product?.name || order.provider_sku}
👤 Target ID: <code>${order.target_id}${order.zone_id ? ' | ' + order.zone_id : ''}</code>
💰 Harga: Rp ${Number(order.sell_price).toLocaleString('id-ID')}
💳 Pembayaran: ${order.payment_method}
📧 Customer: ${order.customer_email || '-'}
🕐 Waktu: ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}
`.trim();

  return sendAdminMessage(text);
}

// Order status change notification
async function notifyOrderStatus(order, product) {
  const icon = iconStatus(order.status);
  const text = `
${icon} <b>UPDATE ORDER</b>
━━━━━━━━━━━━━━━━━━
📦 No. Order: <code>${order.order_number}</code>
🎮 Produk: ${product?.name || order.provider_sku}
👤 Target ID: <code>${order.target_id}${order.zone_id ? ' | ' + order.zone_id : ''}</code>
📊 Status: <b>${order.status.toUpperCase()}</b>
💰 Harga: Rp ${Number(order.sell_price).toLocaleString('id-ID')}
${order.provider_message ? '📝 Pesan: ' + order.provider_message : ''}
🕐 Waktu: ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}
`.trim();

  return sendAdminMessage(text);
}

// Refund notification
async function notifyRefund(order, userId, amount, reason) {
  const text = `
🔄 <b>AUTO REFUND</b>
━━━━━━━━━━━━━━━━━━
📦 No. Order: <code>${order.order_number}</code>
👤 User ID: <code>${userId}</code>
💰 Jumlah Refund: <b>Rp ${Number(amount).toLocaleString('id-ID')}</b>
📝 Alasan: ${reason || '-'}
🕐 Waktu: ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}
`.trim();

  return sendAdminMessage(text);
}

// Deposit notification
async function notifyDeposit(deposit, user) {
  const text = `
💵 <b>DEPOSIT BERHASIL</b>
━━━━━━━━━━━━━━━━━━
📋 No. Deposit: <code>${deposit.deposit_number}</code>
👤 User: ${user?.email || deposit.user_id}
💰 Jumlah: <b>Rp ${Number(deposit.amount).toLocaleString('id-ID')}</b>
💳 Metode: ${deposit.payment_method}
🕐 Waktu: ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}
`.trim();

  return sendAdminMessage(text);
}

// New member registration notification
async function notifyNewMember(user) {
  const text = `
👋 <b>MEMBER BARU</b>
━━━━━━━━━━━━━━━━━━
📧 Email: ${user.email}
👤 Nama: ${user.full_name || '-'}
📱 HP: ${user.phone || '-'}
🕐 Waktu: ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}
`.trim();

  return sendAdminMessage(text);
}

// Low balance digiflazz warning
async function notifyLowBalance(provider, balance, threshold) {
  const text = `
⚠️ <b>SALDO ${provider.toUpperCase()} RENDAH</b>
━━━━━━━━━━━━━━━━━━
💰 Saldo Saat Ini: <b>Rp ${Number(balance).toLocaleString('id-ID')}</b>
⚠️ Batas Minimum: Rp ${Number(threshold).toLocaleString('id-ID')}
📌 Segera top up saldo ${provider}!
🕐 Waktu: ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}
`.trim();

  return sendAdminMessage(text);
}

// Failed order with no refund possible (guest)
async function notifyFailedGuestOrder(order) {
  const text = `
❌ <b>ORDER GAGAL (GUEST)</b>
━━━━━━━━━━━━━━━━━━
📦 No. Order: <code>${order.order_number}</code>
👤 Target ID: <code>${order.target_id}</code>
📧 Customer: ${order.customer_email || '-'}
📱 HP: ${order.customer_phone || '-'}
💰 Harga: Rp ${Number(order.sell_price).toLocaleString('id-ID')}
📝 Alasan: ${order.provider_message || '-'}
⚠️ <b>Perlu refund manual!</b>
🕐 Waktu: ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}
`.trim();

  return sendAdminMessage(text);
}

module.exports = {
  sendMessage,
  sendAdminMessage,
  notifyNewOrder,
  notifyOrderStatus,
  notifyRefund,
  notifyDeposit,
  notifyNewMember,
  notifyLowBalance,
  notifyFailedGuestOrder
};
