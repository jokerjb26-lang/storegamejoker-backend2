require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const app = express();
const PORT = process.env.PORT || 3001;

// ====================================
// SECURITY MIDDLEWARE
// ====================================
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'https:'],
      connectSrc: ["'self'", process.env.SUPABASE_URL || ''],
    }
  },
  crossOriginEmbedderPolicy: false
}));

// Parse allowed origins dari env (support multiple origins)
const allowedOrigins = (process.env.ALLOWED_ORIGINS || process.env.FRONTEND_URL || 'https://storegamejoker.my.id')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean);

// Always include localhost for dev
if (process.env.NODE_ENV !== 'production') {
  allowedOrigins.push('http://localhost:3000', 'http://localhost:5500', 'http://127.0.0.1:5500');
}

app.use(cors({
  origin: (origin, cb) => {
    // Allow requests without origin (mobile apps, curl, Postman)
    if (!origin) return cb(null, true);
    if (allowedOrigins.includes(origin)) return cb(null, true);
    cb(new Error(`CORS: ${origin} tidak diizinkan`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Cron-Secret']
}));

// ── Rate Limiters ──────────────────────────────────────────
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Terlalu banyak permintaan, coba lagi nanti' }
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15, // turun dari 20 → lebih ketat
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Terlalu banyak percobaan login' }
});

const orderLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Terlalu banyak order, coba lagi dalam 1 menit' }
});

const checkNicknameLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  message: { success: false, message: 'Terlalu banyak permintaan cek nickname' }
});

app.use(globalLimiter);

// ── Logging ──────────────────────────────────────────────
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
}

// ====================================
// BODY PARSING
// ====================================
// Webhook routes need raw body for signature verification
app.use('/api/webhooks/tripay', express.raw({ type: 'application/json', limit: '1mb' }));
app.use('/api/webhooks', express.json({ limit: '1mb' }));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Cookie parser (dibutuhkan CSRF)
const cookieParser = require('cookie-parser');
app.use(cookieParser());

// CSRF Protection
const { csrfProtect, csrfTokenEndpoint } = require('./middleware/csrf');
app.get('/api/csrf-token', csrfTokenEndpoint);
app.use('/api', csrfProtect);

// ====================================
// HEALTH CHECK
// ====================================
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    service: 'StoreGame Joker API',
    version: process.env.npm_package_version || '1.0.0',
    env: process.env.NODE_ENV || 'development'
  });
});

app.get('/api', (req, res) => {
  res.json({
    success: true,
    message: 'StoreGame Joker API v1.0',
    timestamp: new Date().toISOString()
  });
});

// ====================================
// ROUTES
// ====================================
app.use('/api/auth', authLimiter, require('./routes/auth'));
app.use('/api/products', require('./routes/products'));
app.use('/api/orders', orderLimiter, require('./routes/orders'));
app.use('/api/member', require('./routes/member'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/webhooks', require('./routes/webhooks'));
app.use('/api/cron', require('./routes/cron'));
app.use('/api/vouchers', require('./routes/vouchers'));
app.use('/api/testimonials', require('./routes/testimonials'));

// CORS header untuk x-csrf-token
app.use((req, res, next) => {
  res.header('Access-Control-Expose-Headers', 'x-csrf-token');
  next();
});

// Public settings endpoint
app.get('/api/settings/public', async (req, res) => {
  try {
    const { supabaseAdmin } = require('./config/supabase');
    const SAFE_KEYS = [
      'site_name', 'site_description', 'whatsapp_number',
      'maintenance_mode', 'min_deposit', 'max_deposit',
      'google_login_enabled'
    ];
    const { data, error } = await supabaseAdmin
      .from('site_settings')
      .select('key, value')
      .in('key', SAFE_KEYS);

    if (error) throw error;

    const settings = {};
    (data || []).forEach(s => { settings[s.key] = s.value; });
    res.json({ success: true, data: settings });
  } catch (err) {
    console.error('[Settings] public error:', err.message);
    res.status(500).json({ success: false, message: 'Gagal memuat pengaturan' });
  }
});

app.get('/api/banners', async (req, res) => {
  try {
    const { supabaseAdmin } = require('./config/supabase');
    const { data, error } = await supabaseAdmin
      .from('banners')
      .select('id, title, image_url, link_url, sort_order')
      .eq('is_active', true)
      .order('sort_order');

    if (error) throw error;
    res.json({ success: true, data: data || [] });
  } catch (err) {
    console.error('[Banners] error:', err.message);
    res.status(500).json({ success: false, data: [] });
  }
});

// ====================================
// 404 & ERROR HANDLING
// ====================================
app.use((req, res) => {
  res.status(404).json({ success: false, message: 'Endpoint tidak ditemukan' });
});

// Global error handler
app.use((err, req, res, next) => {
  // CORS errors
  if (err.message && err.message.startsWith('CORS:')) {
    return res.status(403).json({ success: false, message: err.message });
  }

  const isDev = process.env.NODE_ENV !== 'production';
  console.error('[Error]', req.method, req.path, err.message);
  if (isDev) console.error(err.stack);

  res.status(err.status || 500).json({
    success: false,
    message: isDev ? err.message : 'Terjadi kesalahan server',
    ...(isDev && { stack: err.stack })
  });
});

// ====================================
// START SERVER
// ====================================
const server = app.listen(PORT, () => {
  console.log(`\n🎮 StoreGame Joker API`);
  console.log(`✅ Server running on port ${PORT}`);
  console.log(`🌍 Environment: ${process.env.NODE_ENV || 'development'}`);
  console.log(`🔒 Allowed origins: ${allowedOrigins.join(', ')}\n`);

  if (process.env.NODE_ENV !== 'test') {
    const { initCronJobs } = require('./utils/cron');
    initCronJobs();
  }
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('[Server] SIGTERM received, shutting down gracefully');
  server.close(() => {
    console.log('[Server] Closed');
    process.exit(0);
  });
});

module.exports = app;
