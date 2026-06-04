const axios = require('axios');
const crypto = require('crypto');
const { withRetry } = require('../utils/helpers');

function getConfig() {
  const apiKey = process.env.TRIPAY_API_KEY;
  const privateKey = process.env.TRIPAY_PRIVATE_KEY;
  const merchantCode = process.env.TRIPAY_MERCHANT_CODE;
  const baseURL = process.env.TRIPAY_BASE_URL || 'https://tripay.co.id/api';
  if (!apiKey || !privateKey || !merchantCode) {
    throw new Error('Konfigurasi Tripay tidak lengkap');
  }
  return { apiKey, privateKey, merchantCode, baseURL };
}

function getClient() {
  const { apiKey, baseURL } = getConfig();
  return axios.create({
    baseURL,
    headers: { Authorization: `Bearer ${apiKey}` },
    timeout: 30000
  });
}

// Generate signature for transaction
function generateSignature(merchantRef, amount) {
  const { privateKey, merchantCode } = getConfig();
  return crypto.createHmac('sha256', privateKey)
    .update(`${merchantCode}${merchantRef}${amount}`)
    .digest('hex');
}

// Verify callback signature (timing-safe)
function verifyCallback(json) {
  try {
    const { privateKey } = getConfig();
    const callbackSignature = json.signature;
    if (!callbackSignature) return false;

    const signData = `${privateKey}${json.merchant_ref}${json.total_amount}`;
    const expectedSignature = crypto.createHash('md5').update(signData).digest('hex');

    // Timing-safe comparison
    if (callbackSignature.length !== expectedSignature.length) return false;
    return crypto.timingSafeEqual(
      Buffer.from(callbackSignature, 'hex'),
      Buffer.from(expectedSignature, 'hex')
    );
  } catch {
    return false;
  }
}

// Get payment channels
async function getPaymentChannels() {
  const res = await withRetry(() => getClient().get('/merchant/payment-channel'));
  return res.data.data || [];
}

// Create closed payment (fixed amount)
async function createTransaction({
  merchantRef,
  method,
  amount,
  customerName,
  customerEmail,
  customerPhone,
  orderItems,
  returnUrl,
  expiredTime = 60
}) {
  const { merchantCode } = getConfig();
  const signature = generateSignature(merchantRef, amount);
  const expiry = Math.floor(Date.now() / 1000) + (expiredTime * 60);

  const payload = {
    method,
    merchant_ref: merchantRef,
    amount: Math.round(amount), // pastikan integer
    customer_name: (customerName || 'Customer').slice(0, 50),
    customer_email: customerEmail || 'customer@email.com',
    customer_phone: customerPhone || '08123456789',
    order_items: orderItems,
    signature,
    expired_time: expiry,
    return_url: returnUrl || process.env.FRONTEND_URL
  };

  try {
    const res = await withRetry(() => getClient().post('/transaction/create', payload), 2, 1000);
    return res.data.data;
  } catch (err) {
    const msg = err.response?.data?.message || err.message;
    console.error('[Tripay] createTransaction error:', msg);
    throw new Error(msg);
  }
}

// Get transaction detail
async function getTransactionDetail(reference) {
  const res = await withRetry(() => getClient().get('/transaction/detail', {
    params: { reference }
  }));
  return res.data.data;
}

// Get transaction list
async function getTransactionList({ page = 1, perPage = 25, status } = {}) {
  const params = { page, per_page: perPage };
  if (status) params.status = status;
  const res = await withRetry(() => getClient().get('/merchant/transactions', { params }));
  return res.data;
}

const PAYMENT_GROUPS = {
  QRIS: {
    name: 'QRIS',
    icon: '📱',
    methods: ['QRIS', 'QRISC']
  },
  VA: {
    name: 'Virtual Account',
    icon: '🏦',
    methods: ['BRIVA', 'BNIVA', 'BSIVA', 'MANDIRIVA', 'PERMATAVA', 'CIMBVA', 'SMSVA', 'MUAMALATVA', 'BCAVA']
  },
  EWALLET: {
    name: 'E-Wallet',
    icon: '💳',
    methods: ['OVO', 'DANA', 'SHOPEEPAY', 'LINKAJA', 'JENIUSPAY', 'ALFAMART', 'INDOMARET']
  }
};

module.exports = {
  createTransaction,
  getTransactionDetail,
  getTransactionList,
  getPaymentChannels,
  verifyCallback,
  PAYMENT_GROUPS
};
