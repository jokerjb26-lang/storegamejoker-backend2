const express = require('express');
const router = express.Router();
const { supabaseAdmin } = require('../config/supabase');
const { authenticate, requireAdmin } = require('../middleware/auth');
const { logAdminAction, logAction } = require('../middleware/adminLogger');

// ─────────────────────────────────────────
// PUBLIC: validasi kode voucher
// POST /api/vouchers/validate
// Body: { code, order_amount }
// ─────────────────────────────────────────
router.post('/validate', authenticate, async (req, res) => {
  try {
    const { code, order_amount } = req.body;
    if (!code) return res.status(400).json({ success: false, message: 'Kode voucher wajib diisi' });

    const amount = parseFloat(order_amount) || 0;
    const now = new Date().toISOString();

    const { data: voucher, error } = await supabaseAdmin
      .from('vouchers')
      .select('*')
      .eq('code', code.toUpperCase().trim())
      .eq('is_active', true)
      .single();

    if (error || !voucher) {
      return res.status(404).json({ success: false, message: 'Kode voucher tidak ditemukan atau sudah tidak aktif' });
    }

    // Cek tanggal berlaku
    if (voucher.valid_from && now < voucher.valid_from) {
      return res.status(400).json({ success: false, message: 'Voucher belum berlaku' });
    }
    if (voucher.valid_until && now > voucher.valid_until) {
      return res.status(400).json({ success: false, message: 'Voucher sudah expired' });
    }

    // Cek kuota
    if (voucher.quota !== null && voucher.used_count >= voucher.quota) {
      return res.status(400).json({ success: false, message: 'Kuota voucher sudah habis' });
    }

    // Cek minimum order
    if (voucher.min_order && amount < parseFloat(voucher.min_order)) {
      return res.status(400).json({
        success: false,
        message: `Minimum order Rp ${parseFloat(voucher.min_order).toLocaleString('id-ID')} untuk memakai voucher ini`
      });
    }

    // Cek apakah user sudah pernah pakai voucher ini (1x per user)
    const { data: alreadyUsed } = await supabaseAdmin
      .from('voucher_uses')
      .select('id')
      .eq('voucher_id', voucher.id)
      .eq('user_id', req.user.id)
      .limit(1);

    if (alreadyUsed && alreadyUsed.length > 0) {
      return res.status(400).json({ success: false, message: 'Kamu sudah pernah menggunakan voucher ini' });
    }

    // Hitung diskon
    let discountAmount = 0;
    if (voucher.type === 'percent') {
      discountAmount = (amount * parseFloat(voucher.value)) / 100;
      if (voucher.max_discount) {
        discountAmount = Math.min(discountAmount, parseFloat(voucher.max_discount));
      }
    } else {
      discountAmount = parseFloat(voucher.value);
    }
    discountAmount = Math.min(discountAmount, amount); // tidak boleh melebihi total order

    res.json({
      success: true,
      data: {
        voucher_id: voucher.id,
        code: voucher.code,
        type: voucher.type,
        value: voucher.value,
        discount_amount: Math.round(discountAmount),
        description: voucher.description
      }
    });
  } catch (err) {
    console.error('[Voucher] validate error:', err.message);
    res.status(500).json({ success: false, message: 'Gagal memvalidasi voucher' });
  }
});

// ─────────────────────────────────────────
// ADMIN: CRUD voucher
// ─────────────────────────────────────────

// GET /api/vouchers - list semua voucher
router.get('/', authenticate, requireAdmin, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const offset = (page - 1) * limit;

    const { data, error, count } = await supabaseAdmin
      .from('vouchers')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (error) throw error;
    res.json({ success: true, data: data || [], total: count || 0, page });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat voucher' });
  }
});

// POST /api/vouchers - buat voucher baru
router.post('/', authenticate, requireAdmin, logAdminAction('create_voucher', 'voucher'), async (req, res) => {
  try {
    const { code, type, value, min_order, max_discount, quota, valid_from, valid_until, description, is_active } = req.body;

    if (!code || !type || value === undefined) {
      return res.status(400).json({ success: false, message: 'Kode, tipe, dan nilai voucher wajib diisi' });
    }

    const { data, error } = await supabaseAdmin
      .from('vouchers')
      .insert({
        code: code.toUpperCase().trim(),
        type,
        value: parseFloat(value),
        min_order: min_order ? parseFloat(min_order) : 0,
        max_discount: max_discount ? parseFloat(max_discount) : null,
        quota: quota ? parseInt(quota) : null,
        valid_from: valid_from || null,
        valid_until: valid_until || null,
        description: description || null,
        is_active: is_active !== false,
        created_by: req.user.id
      })
      .select()
      .single();

    if (error) {
      if (error.code === '23505') return res.status(400).json({ success: false, message: 'Kode voucher sudah ada' });
      throw error;
    }

    res.json({ success: true, data, message: 'Voucher berhasil dibuat' });
  } catch (err) {
    console.error('[Voucher] create error:', err.message);
    res.status(500).json({ success: false, message: 'Gagal membuat voucher' });
  }
});

// PUT /api/vouchers/:id - update voucher
router.put('/:id', authenticate, requireAdmin, logAdminAction('update_voucher', 'voucher'), async (req, res) => {
  try {
    const { code, type, value, min_order, max_discount, quota, valid_from, valid_until, description, is_active } = req.body;

    const updates = {};
    if (code !== undefined) updates.code = code.toUpperCase().trim();
    if (type !== undefined) updates.type = type;
    if (value !== undefined) updates.value = parseFloat(value);
    if (min_order !== undefined) updates.min_order = parseFloat(min_order);
    if (max_discount !== undefined) updates.max_discount = max_discount ? parseFloat(max_discount) : null;
    if (quota !== undefined) updates.quota = quota ? parseInt(quota) : null;
    if (valid_from !== undefined) updates.valid_from = valid_from || null;
    if (valid_until !== undefined) updates.valid_until = valid_until || null;
    if (description !== undefined) updates.description = description;
    if (is_active !== undefined) updates.is_active = is_active;
    updates.updated_at = new Date().toISOString();

    const { data, error } = await supabaseAdmin
      .from('vouchers')
      .update(updates)
      .eq('id', req.params.id)
      .select()
      .single();

    if (error) throw error;
    res.json({ success: true, data, message: 'Voucher berhasil diupdate' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal update voucher' });
  }
});

// DELETE /api/vouchers/:id
router.delete('/:id', authenticate, requireAdmin, logAdminAction('delete_voucher', 'voucher'), async (req, res) => {
  try {
    const { error } = await supabaseAdmin
      .from('vouchers')
      .delete()
      .eq('id', req.params.id);
    if (error) throw error;
    res.json({ success: true, message: 'Voucher berhasil dihapus' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal menghapus voucher' });
  }
});

module.exports = router;
