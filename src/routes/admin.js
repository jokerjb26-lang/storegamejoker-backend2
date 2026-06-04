const express = require('express');
const router = express.Router();
const { supabaseAdmin } = require('../config/supabase');
const { authenticate, requireAdmin } = require('../middleware/auth');
const { sanitizeString } = require('../utils/helpers');

// All admin routes require authentication and admin role
router.use(authenticate, requireAdmin);

// GET /api/admin/dashboard - Dashboard stats
router.get('/dashboard', async (req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [
      { count: totalOrders },
      { count: todayOrders },
      { count: totalMembers },
      { data: successOrders }
    ] = await Promise.all([
      supabaseAdmin.from('orders').select('*', { count: 'exact', head: true }),
      supabaseAdmin.from('orders').select('*', { count: 'exact', head: true }).gte('created_at', today.toISOString()),
      supabaseAdmin.from('users').select('*', { count: 'exact', head: true }).eq('role', 'member'),
      // Ambil total revenue dari kolom aggregate (lebih efisien)
      supabaseAdmin.from('orders').select('sell_price').eq('status', 'success')
    ]);

    const totalRevenue = (successOrders || []).reduce((sum, o) => sum + parseFloat(o.sell_price || 0), 0);

    const { data: recentOrders } = await supabaseAdmin
      .from('orders')
      .select('id, order_number, status, sell_price, created_at, customer_name, customer_email, products(name)')
      .order('created_at', { ascending: false })
      .limit(10);

    res.json({
      success: true,
      data: {
        stats: { totalOrders: totalOrders || 0, todayOrders: todayOrders || 0, totalMembers: totalMembers || 0, totalRevenue },
        recentOrders: recentOrders || []
      }
    });
  } catch (err) {
    console.error('[Admin] dashboard error:', err.message);
    res.status(500).json({ success: false, message: 'Gagal memuat dashboard' });
  }
});

// GET /api/admin/users
router.get('/users', async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 25);
    const offset = (page - 1) * limit;
    const search = req.query.search ? sanitizeString(req.query.search, 100) : null;

    let query = supabaseAdmin
      .from('users')
      .select('id, email, full_name, phone, role, is_active, created_at, user_balance(balance)', { count: 'exact' })
      .range(offset, offset + limit - 1)
      .order('created_at', { ascending: false });

    if (search) query = query.or(`email.ilike.%${search}%,full_name.ilike.%${search}%`);

    const { data, error, count } = await query;
    if (error) throw error;
    res.json({ success: true, data: data || [], total: count || 0, page });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat pengguna' });
  }
});

// PUT /api/admin/users/:id - Update user
router.put('/users/:id', async (req, res) => {
  try {
    const { is_active, role } = req.body;
    const ALLOWED_ROLES = ['member', 'admin'];

    // Superadmin tidak bisa di-demote dari route ini
    const { data: target } = await supabaseAdmin
      .from('users')
      .select('role')
      .eq('id', req.params.id)
      .single();

    if (target?.role === 'superadmin' && req.user.role !== 'superadmin') {
      return res.status(403).json({ success: false, message: 'Tidak bisa mengubah superadmin' });
    }

    const updates = { updated_at: new Date().toISOString() };
    if (is_active !== undefined) updates.is_active = Boolean(is_active);
    if (role !== undefined) {
      if (!ALLOWED_ROLES.includes(role)) {
        return res.status(400).json({ success: false, message: 'Role tidak valid' });
      }
      updates.role = role;
    }

    const { data, error } = await supabaseAdmin
      .from('users')
      .update(updates)
      .eq('id', req.params.id)
      .select('id, email, full_name, role, is_active')
      .single();

    if (error) throw error;
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/admin/users/:id/adjust-balance
router.post('/users/:id/adjust-balance', async (req, res) => {
  try {
    const amount = parseFloat(req.body.amount);
    const { type, description } = req.body;

    if (!amount || amount <= 0) {
      return res.status(400).json({ success: false, message: 'Amount harus angka positif' });
    }
    if (!type || !['credit', 'debit'].includes(type)) {
      return res.status(400).json({ success: false, message: 'Type harus credit atau debit' });
    }

    const { data: balanceData } = await supabaseAdmin
      .from('user_balance')
      .select('balance')
      .eq('user_id', req.params.id)
      .single();

    const currentBalance = parseFloat(balanceData?.balance || 0);
    const newBalance = type === 'credit' ? currentBalance + amount : currentBalance - amount;

    if (newBalance < 0) {
      return res.status(400).json({ success: false, message: 'Saldo tidak mencukupi untuk dikurangi' });
    }

    await supabaseAdmin.from('user_balance')
      .update({ balance: newBalance, updated_at: new Date().toISOString() })
      .eq('user_id', req.params.id);

    await supabaseAdmin.from('balance_logs').insert({
      user_id: req.params.id,
      type,
      amount,
      balance_before: currentBalance,
      balance_after: newBalance,
      reference_type: 'admin',
      description: description
        ? sanitizeString(description, 200)
        : `Penyesuaian saldo oleh admin (${req.user.email})`
    });

    res.json({ success: true, message: 'Saldo berhasil disesuaikan', newBalance });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/admin/categories
router.get('/categories', async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('categories')
      .select('*')
      .order('sort_order');
    if (error) throw error;
    res.json({ success: true, data: data || [] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/admin/categories
router.post('/categories', async (req, res) => {
  try {
    const allowed = ['name', 'slug', 'icon_url', 'banner_url', 'description', 'provider', 'sort_order', 'is_active', 'markup_type', 'markup_value'];
    const body = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));
    const { data, error } = await supabaseAdmin.from('categories').insert(body).select().single();
    if (error) throw error;
    res.status(201).json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PUT /api/admin/categories/:id
router.put('/categories/:id', async (req, res) => {
  try {
    const allowed = ['name', 'slug', 'icon_url', 'banner_url', 'description', 'sort_order', 'is_active', 'markup_type', 'markup_value'];
    const body = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));
    body.updated_at = new Date().toISOString();
    const { data, error } = await supabaseAdmin.from('categories').update(body).eq('id', req.params.id).select().single();
    if (error) throw error;
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET/POST/PUT markup rules
router.get('/markup', async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin.from('markup_rules').select('*').order('priority', { ascending: false });
    if (error) throw error;
    res.json({ success: true, data: data || [] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/markup', async (req, res) => {
  try {
    const allowed = ['target_type', 'target_id', 'markup_type', 'markup_value', 'is_active', 'priority', 'description'];
    const body = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));
    const { data, error } = await supabaseAdmin.from('markup_rules').insert(body).select().single();
    if (error) throw error;
    res.status(201).json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/markup/:id', async (req, res) => {
  try {
    const allowed = ['markup_type', 'markup_value', 'is_active', 'priority', 'description'];
    const body = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));
    const { data, error } = await supabaseAdmin.from('markup_rules').update(body).eq('id', req.params.id).select().single();
    if (error) throw error;
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Banners CRUD
router.get('/banners', async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin.from('banners').select('*').order('sort_order');
    if (error) throw error;
    res.json({ success: true, data: data || [] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/banners', async (req, res) => {
  try {
    const allowed = ['title', 'image_url', 'link_url', 'sort_order', 'is_active'];
    const body = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));
    const { data, error } = await supabaseAdmin.from('banners').insert(body).select().single();
    if (error) throw error;
    res.status(201).json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/banners/:id', async (req, res) => {
  try {
    const allowed = ['title', 'image_url', 'link_url', 'sort_order', 'is_active'];
    const body = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));
    const { data, error } = await supabaseAdmin.from('banners').update(body).eq('id', req.params.id).select().single();
    if (error) throw error;
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/banners/:id', async (req, res) => {
  try {
    await supabaseAdmin.from('banners').delete().eq('id', req.params.id);
    res.json({ success: true, message: 'Banner dihapus' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Settings
router.get('/settings', async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin.from('site_settings').select('*').order('group');
    if (error) throw error;
    res.json({ success: true, data: data || [] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/settings', async (req, res) => {
  try {
    const { settings } = req.body;
    if (!Array.isArray(settings)) {
      return res.status(400).json({ success: false, message: 'settings harus berupa array' });
    }

    // Whitelist keys yang boleh diubah
    const ALLOWED_KEYS = [
      'site_name', 'site_description', 'whatsapp_number', 'maintenance_mode',
      'min_deposit', 'max_deposit', 'auto_refund', 'global_markup_type',
      'global_markup_value', 'telegram_notify_new_order', 'telegram_notify_deposit',
      'telegram_notify_new_member', 'telegram_notify_refund', 'google_login_enabled',
      'digiflazz_low_balance_threshold'
    ];

    for (const s of settings) {
      if (!ALLOWED_KEYS.includes(s.key)) continue; // Skip key tidak diizinkan
      await supabaseAdmin.from('site_settings')
        .upsert({
          key: s.key,
          value: String(s.value),
          updated_at: new Date().toISOString()
        }, { onConflict: 'key' });
    }

    res.json({ success: true, message: 'Pengaturan disimpan' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Deposits
router.get('/deposits', async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 25);
    const offset = (page - 1) * limit;
    const { status } = req.query;

    let query = supabaseAdmin
      .from('deposits')
      .select('*, users(email, full_name)', { count: 'exact' })
      .range(offset, offset + limit - 1)
      .order('created_at', { ascending: false });

    if (status) query = query.eq('status', status);

    const { data, error, count } = await query;
    if (error) throw error;
    res.json({ success: true, data: data || [], total: count || 0 });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Logs
router.get('/logs', async (req, res) => {
  try {
    const { type = 'payment', page = 1, limit = 25 } = req.query;
    const offset = (parseInt(page) - 1) * parseInt(limit);
    const VALID_TYPES = ['payment', 'provider'];
    if (!VALID_TYPES.includes(type)) {
      return res.status(400).json({ success: false, message: 'Type tidak valid' });
    }
    const table = type === 'provider' ? 'provider_logs' : 'payment_logs';

    const { data, error, count } = await supabaseAdmin
      .from(table)
      .select('*', { count: 'exact' })
      .range(offset, offset + parseInt(limit) - 1)
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json({ success: true, data: data || [], total: count || 0 });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Refund logs
router.get('/refund-logs', async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 25);
    const offset = (page - 1) * limit;

    const { data, error, count } = await supabaseAdmin
      .from('refund_logs')
      .select('*, users(email, full_name), orders(order_number)', { count: 'exact' })
      .range(offset, offset + limit - 1)
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json({ success: true, data: data || [], total: count || 0 });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Digiflazz balance
router.get('/digiflazz/balance', async (req, res) => {
  try {
    const { checkBalance } = require('../services/digiflazz');
    const data = await checkBalance();
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// BuzzerPanel balance
router.get('/buzzerpanel/balance', async (req, res) => {
  try {
    const { getBalance } = require('../services/buzzerpanel');
    const data = await getBalance();
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Telegram test
router.post('/telegram/test', async (req, res) => {
  try {
    const telegram = require('../services/telegram');
    const result = await telegram.sendAdminMessage(
      `🧪 <b>TEST NOTIFIKASI</b>\n━━━━━━━━━━━━━━━━━━\n✅ Telegram berhasil terhubung!\n👤 Dites oleh: ${req.user.email}\n🕐 ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}`
    );
    if (!result) {
      return res.status(400).json({ success: false, message: 'Gagal kirim pesan. Cek TELEGRAM_BOT_TOKEN dan TELEGRAM_ADMIN_CHAT_ID' });
    }
    res.json({ success: true, message: 'Pesan test berhasil dikirim!' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ─────────────────────────────────────────
// OMZET HARIAN & BULANAN
// GET /api/admin/revenue/daily?year=2024&month=6
// GET /api/admin/revenue/monthly?year=2024
// GET /api/admin/revenue/summary
// ─────────────────────────────────────────
router.get('/revenue/summary', async (req, res) => {
  try {
    const tz = 'Asia/Jakarta';
    const now = new Date();
    const todayStart = new Date(now.toLocaleDateString('en-CA', { timeZone: tz }) + 'T00:00:00+07:00').toISOString();
    const monthStart = new Date(now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-01T00:00:00+07:00').toISOString();

    const [{ data: today }, { data: thisMonth }, { data: total }] = await Promise.all([
      supabaseAdmin.from('orders')
        .select('sell_price')
        .eq('status', 'success')
        .gte('created_at', todayStart),
      supabaseAdmin.from('orders')
        .select('sell_price')
        .eq('status', 'success')
        .gte('created_at', monthStart),
      supabaseAdmin.from('orders')
        .select('sell_price')
        .eq('status', 'success')
    ]);

    const sum = arr => (arr || []).reduce((a, o) => a + parseFloat(o.sell_price || 0), 0);

    res.json({
      success: true,
      data: {
        today: sum(today),
        this_month: sum(thisMonth),
        all_time: sum(total)
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/revenue/daily', async (req, res) => {
  try {
    const year = parseInt(req.query.year) || new Date().getFullYear();
    const month = parseInt(req.query.month) || (new Date().getMonth() + 1);

    const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
    const endDate = new Date(year, month, 1).toISOString().split('T')[0]; // first day next month

    const { data: orders, error } = await supabaseAdmin
      .from('orders')
      .select('sell_price, created_at')
      .eq('status', 'success')
      .gte('created_at', startDate + 'T00:00:00+07:00')
      .lt('created_at', endDate + 'T00:00:00+07:00');

    if (error) throw error;

    // Kelompokkan per tanggal
    const daily = {};
    const daysInMonth = new Date(year, month, 0).getDate();
    for (let d = 1; d <= daysInMonth; d++) {
      daily[d] = { date: `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`, revenue: 0, orders: 0 };
    }

    (orders || []).forEach(o => {
      const d = new Date(o.created_at);
      // Convert ke WIB
      const wibDate = new Date(d.getTime() + 7 * 60 * 60 * 1000);
      const day = wibDate.getUTCDate();
      if (daily[day]) {
        daily[day].revenue += parseFloat(o.sell_price || 0);
        daily[day].orders++;
      }
    });

    res.json({ success: true, data: Object.values(daily), year, month });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/revenue/monthly', async (req, res) => {
  try {
    const year = parseInt(req.query.year) || new Date().getFullYear();
    const startDate = `${year}-01-01T00:00:00+07:00`;
    const endDate = `${year + 1}-01-01T00:00:00+07:00`;

    const { data: orders, error } = await supabaseAdmin
      .from('orders')
      .select('sell_price, created_at')
      .eq('status', 'success')
      .gte('created_at', startDate)
      .lt('created_at', endDate);

    if (error) throw error;

    const monthly = {};
    for (let m = 1; m <= 12; m++) {
      monthly[m] = { month: m, month_name: new Date(year, m - 1, 1).toLocaleString('id-ID', { month: 'long' }), revenue: 0, orders: 0 };
    }

    (orders || []).forEach(o => {
      const wibDate = new Date(new Date(o.created_at).getTime() + 7 * 60 * 60 * 1000);
      const m = wibDate.getUTCMonth() + 1;
      if (monthly[m]) {
        monthly[m].revenue += parseFloat(o.sell_price || 0);
        monthly[m].orders++;
      }
    });

    res.json({ success: true, data: Object.values(monthly), year });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ─────────────────────────────────────────
// MUTASI SALDO (semua member) — admin view
// GET /api/admin/balance-mutations?user_id=&type=&page=&limit=
// ─────────────────────────────────────────
router.get('/balance-mutations', async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 30);
    const offset = (page - 1) * limit;

    let query = supabaseAdmin
      .from('balance_logs')
      .select('id, user_id, type, amount, balance_before, balance_after, description, reference_type, created_at, users(email, full_name)', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (req.query.user_id) query = query.eq('user_id', req.query.user_id);
    if (req.query.type) query = query.eq('type', req.query.type);
    if (req.query.date_from) query = query.gte('created_at', req.query.date_from);
    if (req.query.date_to) query = query.lte('created_at', req.query.date_to);

    const { data, error, count } = await query;
    if (error) throw error;

    res.json({ success: true, data: data || [], total: count || 0, page });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ─────────────────────────────────────────
// LOG AKTIVITAS ADMIN
// GET /api/admin/activity-logs?admin_id=&action=&page=
// ─────────────────────────────────────────
router.get('/activity-logs', async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 30);
    const offset = (page - 1) * limit;

    let query = supabaseAdmin
      .from('admin_activity_logs')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (req.query.admin_id) query = query.eq('admin_id', req.query.admin_id);
    if (req.query.action) query = query.ilike('action', `%${req.query.action}%`);
    if (req.query.target_type) query = query.eq('target_type', req.query.target_type);
    if (req.query.date_from) query = query.gte('created_at', req.query.date_from);

    const { data, error, count } = await query;
    if (error) throw error;

    res.json({ success: true, data: data || [], total: count || 0, page });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
