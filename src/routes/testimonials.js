const express = require('express');
const router = express.Router();
const { supabaseAdmin } = require('../config/supabase');
const { authenticate, requireAdmin } = require('../middleware/auth');
const { logAdminAction } = require('../middleware/adminLogger');

// GET /api/testimonials - publik
router.get('/', async (req, res) => {
  try {
    const limit = Math.min(20, parseInt(req.query.limit) || 8);
    const { data, error } = await supabaseAdmin
      .from('testimonials')
      .select('id, name, avatar_url, rating, message, product_name, created_at')
      .eq('is_active', true)
      .order('sort_order', { ascending: true })
      .limit(limit);

    if (error) throw error;
    res.json({ success: true, data: data || [] });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat testimoni' });
  }
});

// ADMIN: GET semua (termasuk non-aktif)
router.get('/all', authenticate, requireAdmin, async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('testimonials')
      .select('*')
      .order('sort_order', { ascending: true });
    if (error) throw error;
    res.json({ success: true, data: data || [] });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat testimoni' });
  }
});

// ADMIN: POST buat testimoni
router.post('/', authenticate, requireAdmin, logAdminAction('create_testimonial', 'testimonial'), async (req, res) => {
  try {
    const { name, avatar_url, rating, message, product_name, is_active, sort_order } = req.body;
    if (!name || !message) return res.status(400).json({ success: false, message: 'Nama dan pesan wajib diisi' });

    const { data, error } = await supabaseAdmin
      .from('testimonials')
      .insert({ name, avatar_url: avatar_url || null, rating: parseInt(rating) || 5, message, product_name: product_name || null, is_active: is_active !== false, sort_order: parseInt(sort_order) || 0 })
      .select().single();

    if (error) throw error;
    res.json({ success: true, data, message: 'Testimoni berhasil ditambahkan' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal menambah testimoni' });
  }
});

// ADMIN: PUT update testimoni
router.put('/:id', authenticate, requireAdmin, logAdminAction('update_testimonial', 'testimonial'), async (req, res) => {
  try {
    const updates = {};
    const fields = ['name', 'avatar_url', 'rating', 'message', 'product_name', 'is_active', 'sort_order'];
    fields.forEach(f => { if (req.body[f] !== undefined) updates[f] = req.body[f]; });

    const { data, error } = await supabaseAdmin
      .from('testimonials').update(updates).eq('id', req.params.id).select().single();
    if (error) throw error;
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal update testimoni' });
  }
});

// ADMIN: DELETE testimoni
router.delete('/:id', authenticate, requireAdmin, logAdminAction('delete_testimonial', 'testimonial'), async (req, res) => {
  try {
    const { error } = await supabaseAdmin.from('testimonials').delete().eq('id', req.params.id);
    if (error) throw error;
    res.json({ success: true, message: 'Testimoni berhasil dihapus' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal menghapus testimoni' });
  }
});

module.exports = router;
