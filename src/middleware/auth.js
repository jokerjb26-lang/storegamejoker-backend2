const { supabaseAdmin } = require('../config/supabase');

// ── Token cache: hindari query Supabase berulang untuk token yang sama ──
// Cache sederhana in-memory (expires 60 detik)
const tokenCache = new Map();
const CACHE_TTL = 60 * 1000; // 60 detik

function getCached(token) {
  const entry = tokenCache.get(token);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    tokenCache.delete(token);
    return null;
  }
  return entry.data;
}

function setCache(token, data) {
  // Bersihkan cache lama secara berkala (max 500 entries)
  if (tokenCache.size > 500) {
    const now = Date.now();
    for (const [k, v] of tokenCache) {
      if (now > v.expiresAt) tokenCache.delete(k);
    }
  }
  tokenCache.set(token, { data, expiresAt: Date.now() + CACHE_TTL });
}

// Authenticate user via Supabase JWT
async function authenticate(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Token tidak ditemukan' });
    }

    const token = authHeader.split(' ')[1];
    if (!token || token.length < 20) {
      return res.status(401).json({ success: false, message: 'Token tidak valid' });
    }

    // Check cache first
    const cached = getCached(token);
    if (cached) {
      req.user = cached;
      return next();
    }

    const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !user) {
      return res.status(401).json({ success: false, message: 'Token tidak valid atau expired' });
    }

    const { data: profile, error: profileError } = await supabaseAdmin
      .from('users')
      .select('id, email, full_name, phone, avatar_url, role, is_active, email_verified, created_at')
      .eq('id', user.id)
      .single();

    if (profileError || !profile) {
      return res.status(401).json({ success: false, message: 'Profil pengguna tidak ditemukan' });
    }

    if (!profile.is_active) {
      return res.status(403).json({ success: false, message: 'Akun dinonaktifkan' });
    }

    const userData = { ...profile };
    setCache(token, userData);
    req.user = userData;
    next();
  } catch (err) {
    console.error('[Auth] authenticate error:', err.message);
    res.status(500).json({ success: false, message: 'Terjadi kesalahan autentikasi' });
  }
}

// Optional auth - doesn't fail if no token
async function optionalAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      req.user = null;
      return next();
    }

    const token = authHeader.split(' ')[1];

    // Check cache
    const cached = getCached(token);
    if (cached) {
      req.user = cached;
      return next();
    }

    const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);
    if (!error && user) {
      const { data: profile } = await supabaseAdmin
        .from('users')
        .select('id, email, full_name, phone, avatar_url, role, is_active')
        .eq('id', user.id)
        .single();

      if (profile && profile.is_active) {
        setCache(token, profile);
        req.user = profile;
      } else {
        req.user = null;
      }
    } else {
      req.user = null;
    }
    next();
  } catch {
    req.user = null;
    next();
  }
}

// Admin only
function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Autentikasi diperlukan' });
  }
  if (!['admin', 'superadmin'].includes(req.user.role)) {
    return res.status(403).json({ success: false, message: 'Akses ditolak: hanya admin' });
  }
  next();
}

// Super admin only
function requireSuperAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Autentikasi diperlukan' });
  }
  if (req.user.role !== 'superadmin') {
    return res.status(403).json({ success: false, message: 'Akses ditolak: hanya superadmin' });
  }
  next();
}

// Invalidate cache for a user (panggil saat logout atau update profil)
function invalidateUserCache(userId) {
  for (const [token, entry] of tokenCache) {
    if (entry.data?.id === userId) {
      tokenCache.delete(token);
    }
  }
}

module.exports = { authenticate, optionalAuth, requireAdmin, requireSuperAdmin, invalidateUserCache };
