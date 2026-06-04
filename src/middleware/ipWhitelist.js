const { supabaseAdmin } = require('../config/supabase');

// Cache IP list agar tidak query DB setiap request
let cachedIPs = null;
let cacheExpiry = 0;

async function getTripayWhitelistedIPs() {
  if (cachedIPs && Date.now() < cacheExpiry) return cachedIPs;
  try {
    const { data } = await supabaseAdmin
      .from('site_settings')
      .select('value')
      .eq('key', 'tripay_webhook_ips')
      .single();
    const raw = data?.value || '';
    cachedIPs = raw.split(',').map(ip => ip.trim()).filter(Boolean);
    cacheExpiry = Date.now() + 5 * 60 * 1000; // cache 5 menit
    return cachedIPs;
  } catch {
    // Fallback ke default IP Tripay jika DB error
    return ['103.150.191.57', '103.150.191.58', '103.150.191.59'];
  }
}

function getClientIP(req) {
  return req.headers['x-forwarded-for']?.split(',')[0]?.trim()
    || req.headers['x-real-ip']
    || req.socket?.remoteAddress
    || '';
}

// Middleware: hanya izinkan IP Tripay untuk endpoint webhook tripay
async function tripayIPWhitelist(req, res, next) {
  // Jika env TRIPAY_IP_WHITELIST_ENABLED=false, skip pengecekan
  if (process.env.TRIPAY_IP_WHITELIST_ENABLED === 'false') return next();

  const clientIP = getClientIP(req);
  const allowedIPs = await getTripayWhitelistedIPs();

  // Izinkan localhost untuk testing
  const isLocal = ['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(clientIP);
  if (isLocal && process.env.NODE_ENV !== 'production') return next();

  if (!allowedIPs.includes(clientIP)) {
    console.warn(`[IPWhitelist] Blocked Tripay webhook from IP: ${clientIP}`);
    return res.status(403).json({
      success: false,
      message: 'IP tidak diizinkan'
    });
  }

  next();
}

// Fungsi untuk invalidate cache (dipakai saat admin update setting)
function invalidateIPCache() {
  cachedIPs = null;
  cacheExpiry = 0;
}

module.exports = { tripayIPWhitelist, invalidateIPCache };
