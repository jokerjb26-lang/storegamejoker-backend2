const crypto = require('crypto');

// Generate unique order number (format: SGJ260531120512XXXX)
function generateOrderNumber() {
  const now = new Date();
  const timestamp = now.getFullYear().toString().slice(-2)
    + String(now.getMonth() + 1).padStart(2, '0')
    + String(now.getDate()).padStart(2, '0')
    + String(now.getHours()).padStart(2, '0')
    + String(now.getMinutes()).padStart(2, '0')
    + String(now.getSeconds()).padStart(2, '0');
  // Gunakan crypto random yang lebih aman
  const random = crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 4);
  return `SGJ${timestamp}${random}`;
}

// Generate deposit number
function generateDepositNumber() {
  const now = new Date();
  const timestamp = now.getFullYear().toString().slice(-2)
    + String(now.getMonth() + 1).padStart(2, '0')
    + String(now.getDate()).padStart(2, '0')
    + String(now.getHours()).padStart(2, '0')
    + String(now.getMinutes()).padStart(2, '0');
  const random = crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 4);
  return `DEP${timestamp}${random}`;
}

// Format currency IDR
function formatIDR(amount) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0
  }).format(amount || 0);
}

// Paginate response helper
function paginate(data, total, page, perPage) {
  return {
    data,
    meta: {
      total: total || 0,
      page: parseInt(page),
      per_page: parseInt(perPage),
      total_pages: Math.ceil((total || 0) / perPage)
    }
  };
}

// Safe JSON parse
function safeJSON(str, fallback = null) {
  try { return JSON.parse(str); } catch { return fallback; }
}

// Validate email format
function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Validate Indonesian phone number
function isValidPhone(phone) {
  return /^(\+62|62|0)8[1-9][0-9]{7,11}$/.test(phone);
}

// Sanitize string untuk prevent injection
function sanitizeString(str, maxLen = 255) {
  if (typeof str !== 'string') return '';
  return str.trim().slice(0, maxLen).replace(/[<>]/g, '');
}

// Mask ID untuk privasi (contoh: "12345678" → "1234****")
function maskId(id) {
  if (!id || id.length < 4) return '****';
  const visible = Math.min(4, Math.floor(id.length / 2));
  return id.slice(0, visible) + '*'.repeat(id.length - visible);
}

// Sleep utility
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Retry dengan exponential backoff
async function withRetry(fn, retries = 3, baseDelayMs = 1000) {
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i === retries - 1) throw err;
      const delay = baseDelayMs * Math.pow(2, i);
      console.warn(`[Retry] attempt ${i + 1}/${retries} failed: ${err.message}. Retrying in ${delay}ms`);
      await sleep(delay);
    }
  }
}

module.exports = {
  generateOrderNumber,
  generateDepositNumber,
  formatIDR,
  paginate,
  safeJSON,
  isValidEmail,
  isValidPhone,
  sanitizeString,
  maskId,
  sleep,
  withRetry
};
