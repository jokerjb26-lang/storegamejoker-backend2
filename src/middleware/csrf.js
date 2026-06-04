const crypto = require('crypto');

// Simple double-submit CSRF cookie pattern
// Token dikirim di header X-CSRF-Token, disimpan di cookie csrf_token
// Cocok untuk SPA (tidak perlu server-side session)

const CSRF_SECRET = process.env.CSRF_SECRET || 'sgj-csrf-secret-change-this';
const COOKIE_NAME = 'csrf_token';
const HEADER_NAME = 'x-csrf-token';
const TOKEN_TTL = 4 * 60 * 60 * 1000; // 4 jam

function signToken(token) {
  return crypto.createHmac('sha256', CSRF_SECRET).update(token).digest('hex');
}

function generateToken() {
  const raw = crypto.randomBytes(24).toString('hex');
  const sig = signToken(raw);
  const ts = Date.now().toString(36);
  return `${raw}.${sig}.${ts}`;
}

function verifyToken(token) {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [raw, sig, ts] = parts;
  // Cek TTL
  const createdAt = parseInt(ts, 36);
  if (Date.now() - createdAt > TOKEN_TTL) return false;
  // Cek signature
  const expectedSig = signToken(raw);
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig));
}

// GET /api/csrf-token — endpoint untuk frontend ambil token
function csrfTokenEndpoint(req, res) {
  const token = generateToken();
  res.cookie(COOKIE_NAME, token, {
    httpOnly: false, // frontend perlu baca untuk kirim di header
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: TOKEN_TTL
  });
  res.json({ success: true, token });
}

// Middleware: validasi CSRF untuk metode mutasi
function csrfProtect(req, res, next) {
  // Skip GET, HEAD, OPTIONS
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  // Skip webhook endpoints (tidak dari browser)
  if (req.path.startsWith('/webhooks')) return next();
  // Skip jika CSRF dinonaktifkan via env
  if (process.env.CSRF_ENABLED === 'false') return next();

  const headerToken = req.headers[HEADER_NAME];
  const cookieToken = req.cookies?.[COOKIE_NAME];

  if (!headerToken || !cookieToken) {
    return res.status(403).json({
      success: false,
      message: 'CSRF token tidak ditemukan',
      code: 'CSRF_MISSING'
    });
  }

  // Double-submit: keduanya harus sama dan valid
  if (headerToken !== cookieToken) {
    return res.status(403).json({
      success: false,
      message: 'CSRF token tidak cocok',
      code: 'CSRF_MISMATCH'
    });
  }

  if (!verifyToken(headerToken)) {
    return res.status(403).json({
      success: false,
      message: 'CSRF token tidak valid atau sudah expired',
      code: 'CSRF_INVALID'
    });
  }

  // Rotate token setiap request agar lebih aman
  const newToken = generateToken();
  res.cookie(COOKIE_NAME, newToken, {
    httpOnly: false,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: TOKEN_TTL
  });
  res.setHeader(HEADER_NAME, newToken);

  next();
}

module.exports = { csrfProtect, csrfTokenEndpoint, generateToken };
