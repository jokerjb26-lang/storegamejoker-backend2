const express = require('express');
const router = express.Router();
const { supabaseAdmin } = require('../config/supabase');
const { authenticate, requireAdmin } = require('../middleware/auth');
const digiflazz = require('../services/digiflazz');
const rateLimit = require('express-rate-limit');
const { sanitizeString } = require('../utils/helpers');

// Rate limit untuk check-nickname
const nicknameLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  message: { success: false, message: 'Terlalu banyak permintaan cek nickname' }
});

// GET /api/products - List active products
router.get('/', async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 50));
    const offset = (page - 1) * limit;
    const { category, search, provider } = req.query;

    let query = supabaseAdmin
      .from('products')
      .select('id, name, sell_price, category_id, provider, provider_sku, stock, game_code, check_nickname, notes, categories(id, name, slug, icon_url)', { count: 'exact' })
      .eq('is_active', true)
      .eq('buyer_product_status', true)
      .range(offset, offset + limit - 1)
      .order('name');

    if (category) query = query.eq('category_id', category);
    if (provider && ['digiflazz', 'buzzerpanel'].includes(provider)) {
      query = query.eq('provider', provider);
    }
    if (search) {
      const safe = sanitizeString(search, 100);
      query = query.ilike('name', `%${safe}%`);
    }

    const { data, error, count } = await query;
    if (error) throw error;

    res.json({ success: true, data: data || [], total: count || 0, page });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat produk' });
  }
});

// GET /api/products/categories
router.get('/categories', async (req, res) => {
  try {
    const { provider } = req.query;
    let query = supabaseAdmin
      .from('categories')
      .select('id, name, slug, icon_url, banner_url, description, provider, sort_order')
      .eq('is_active', true)
      .order('sort_order');

    if (provider && ['digiflazz', 'buzzerpanel'].includes(provider)) {
      query = query.eq('provider', provider);
    }

    const { data, error } = await query;
    if (error) throw error;
    res.json({ success: true, data: data || [] });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat kategori' });
  }
});

// GET /api/products/game/:slug
router.get('/game/:slug', async (req, res) => {
  try {
    const slug = sanitizeString(req.params.slug, 100);

    const { data: category } = await supabaseAdmin
      .from('categories')
      .select('id, name, icon_url, description')
      .eq('slug', slug)
      .eq('is_active', true)
      .single();

    if (!category) {
      return res.status(404).json({ success: false, message: 'Kategori tidak ditemukan' });
    }

    const { data, error } = await supabaseAdmin
      .from('products')
      .select('id, name, sell_price, stock, game_code, check_nickname, notes, provider_sku')
      .eq('category_id', category.id)
      .eq('is_active', true)
      .eq('buyer_product_status', true)
      .order('sell_price');

    if (error) throw error;
    res.json({ success: true, data: data || [], category });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat produk' });
  }
});

// POST /api/products/check-nickname
router.post('/check-nickname', nicknameLimiter, async (req, res) => {
  try {
    const { gameCode, userId, zoneId, productId } = req.body;

    if (!userId || !String(userId).trim()) {
      return res.status(400).json({ success: false, message: 'User ID diperlukan' });
    }

    // Sanitize inputs
    const cleanUserId = sanitizeString(String(userId), 50);
    const cleanZoneId = zoneId ? sanitizeString(String(zoneId), 20) : undefined;

    let finalGameCode = gameCode;
    if (productId && !gameCode) {
      const { data: product } = await supabaseAdmin
        .from('products')
        .select('game_code')
        .eq('id', productId)
        .single();
      finalGameCode = product?.game_code;
    }

    if (!finalGameCode) {
      return res.status(400).json({ success: false, message: 'Game code diperlukan' });
    }

    const result = await digiflazz.checkNickname({
      gameCode: finalGameCode,
      userId: cleanUserId,
      zoneId: cleanZoneId
    });

    if (result?.data) {
      res.json({
        success: true,
        nickname: result.data.username || result.data.name || 'Tidak ditemukan',
        found: !!(result.data.username || result.data.name)
      });
    } else {
      res.json({ success: false, message: 'Nickname tidak ditemukan', found: false });
    }
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal cek nickname' });
  }
});

// GET /api/products/:id
router.get('/:id', async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('products')
      .select('id, name, description, sell_price, stock, game_code, check_nickname, notes, provider, provider_sku, categories(id, name, slug, icon_url)')
      .eq('id', req.params.id)
      .eq('is_active', true)
      .single();

    if (error || !data) {
      return res.status(404).json({ success: false, message: 'Produk tidak ditemukan' });
    }
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat produk' });
  }
});

// ADMIN: POST /api/products/sync/digiflazz
router.post('/sync/digiflazz', authenticate, requireAdmin, async (req, res) => {
  try {
    const result = await digiflazz.syncProducts();
    res.json({ success: true, message: 'Sinkronisasi Digiflazz berhasil', data: result });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ADMIN: POST /api/products/sync/buzzerpanel
router.post('/sync/buzzerpanel', authenticate, requireAdmin, async (req, res) => {
  try {
    const buzzerService = require('../services/buzzerpanel');
    const result = await buzzerService.syncServices();
    res.json({ success: true, message: 'Sinkronisasi BuzzerPanel berhasil', data: result });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ADMIN: PUT /api/products/:id
router.put('/:id', authenticate, requireAdmin, async (req, res) => {
  try {
    // Whitelist fields yang boleh diubah admin
    const allowed = ['name', 'sell_price', 'is_active', 'markup_type', 'markup_value', 'notes', 'buyer_product_status'];
    const updates = Object.fromEntries(
      Object.entries(req.body).filter(([k]) => allowed.includes(k))
    );

    if (updates.sell_price !== undefined) {
      updates.sell_price = Math.max(0, parseFloat(updates.sell_price));
    }
    updates.updated_at = new Date().toISOString();

    const { data, error } = await supabaseAdmin
      .from('products')
      .update(updates)
      .eq('id', req.params.id)
      .select()
      .single();

    if (error) throw error;
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
