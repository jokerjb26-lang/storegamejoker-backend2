const express = require('express');
const router = express.Router();
const { supabaseAdmin } = require('../config/supabase');
const { authenticate, optionalAuth, requireAdmin } = require('../middleware/auth');
const orderService = require('../services/orderService');
const { maskId, isValidEmail, sanitizeString } = require('../utils/helpers');

// POST /api/orders - Create new order
router.post('/', optionalAuth, async (req, res) => {
  try {
    const {
      productId,
      targetId,
      zoneId,
      paymentMethod,
      customerName,
      customerEmail,
      customerPhone,
      useBalance,
      voucherCode
    } = req.body;

    // Validasi input wajib
    if (!productId || !targetId || !paymentMethod) {
      return res.status(400).json({
        success: false,
        message: 'productId, targetId, dan paymentMethod wajib diisi'
      });
    }

    // Validasi targetId (jangan biarkan kosong atau terlalu panjang)
    const cleanTargetId = sanitizeString(String(targetId), 100);
    if (!cleanTargetId) {
      return res.status(400).json({ success: false, message: 'Target ID tidak valid' });
    }

    // Validasi email opsional
    if (customerEmail && !isValidEmail(customerEmail)) {
      return res.status(400).json({ success: false, message: 'Format email tidak valid' });
    }

    const userId = req.user?.id || null;
    const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim()
      || req.socket?.remoteAddress
      || 'unknown';

    // Anti-spam check
    const spamKey = `${ip}_${productId}_${cleanTargetId}`;
    const spam = orderService.checkAntiSpam(spamKey);
    if (spam.blocked) {
      return res.status(429).json({ success: false, message: spam.message });
    }

    // Validasi & hitung voucher (jika ada)
    let voucherData = null;
    let discountAmount = 0;
    if (voucherCode && userId) {
      const { data: voucher } = await supabaseAdmin
        .from('vouchers')
        .select('*')
        .eq('code', voucherCode.toUpperCase().trim())
        .eq('is_active', true)
        .single();

      if (voucher) {
        const now = new Date().toISOString();
        const expired = voucher.valid_until && now > voucher.valid_until;
        const notStarted = voucher.valid_from && now < voucher.valid_from;
        const quotaHabis = voucher.quota !== null && voucher.used_count >= voucher.quota;

        if (!expired && !notStarted && !quotaHabis) {
          // Cek 1x per user
          const { data: used } = await supabaseAdmin
            .from('voucher_uses')
            .select('id')
            .eq('voucher_id', voucher.id)
            .eq('user_id', userId)
            .limit(1);

          if (!used || used.length === 0) {
            // Hitung diskon (akan diaplikasikan ke sell_price nanti)
            voucherData = voucher;
          }
        }
      }
    }

    // Bayar dengan saldo
    if (useBalance && userId) {
      const { data: product } = await supabaseAdmin
        .from('products')
        .select('id, name, provider, provider_sku, sell_price, buyer_product_status, is_active')
        .eq('id', productId)
        .eq('is_active', true)
        .single();

      if (!product) {
        return res.status(404).json({ success: false, message: 'Produk tidak ditemukan' });
      }
      if (!product.buyer_product_status) {
        return res.status(400).json({ success: false, message: 'Produk tidak tersedia' });
      }

      const { data: balance } = await supabaseAdmin
        .from('user_balance')
        .select('balance')
        .eq('user_id', userId)
        .single();

      const currentBalance = parseFloat(balance?.balance || 0);
      const basePrice = parseFloat(product.sell_price);

      // Hitung diskon voucher
      if (voucherData) {
        if (voucherData.type === 'percent') {
          discountAmount = (basePrice * parseFloat(voucherData.value)) / 100;
          if (voucherData.max_discount) discountAmount = Math.min(discountAmount, parseFloat(voucherData.max_discount));
        } else {
          discountAmount = parseFloat(voucherData.value);
        }
        discountAmount = Math.min(Math.round(discountAmount), basePrice);
      }
      const price = basePrice - discountAmount;

      if (currentBalance < price) {
        return res.status(400).json({
          success: false,
          message: `Saldo tidak mencukupi. Saldo: Rp ${currentBalance.toLocaleString('id-ID')}, Harga: Rp ${price.toLocaleString('id-ID')}`
        });
      }

      const newBalance = currentBalance - price;

      // Atomically deduct balance
      const { error: balErr } = await supabaseAdmin
        .from('user_balance')
        .update({ balance: newBalance, updated_at: new Date().toISOString() })
        .eq('user_id', userId)
        .gte('balance', price); // Prevent race condition

      if (balErr) {
        return res.status(400).json({ success: false, message: 'Gagal memotong saldo, coba lagi' });
      }

      await supabaseAdmin.from('balance_logs').insert({
        user_id: userId,
        type: 'debit',
        amount: price,
        balance_before: currentBalance,
        balance_after: newBalance,
        reference_type: 'order',
        description: `Pembelian: ${product.name}`
      });

      const { generateOrderNumber } = require('../utils/helpers');
      const orderNumber = generateOrderNumber();

      const { data: order, error: orderErr } = await supabaseAdmin.from('orders').insert({
        order_number: orderNumber,
        user_id: userId,
        product_id: productId,
        provider: product.provider,
        provider_sku: product.provider_sku,
        target_id: cleanTargetId,
        zone_id: zoneId ? sanitizeString(String(zoneId), 50) : null,
        base_price: product.sell_price,
        sell_price: price,
        payment_method: 'balance',
        status: 'paid',
        payment_status: 'paid',
        paid_at: new Date().toISOString(),
        is_balance_used: true,
        voucher_id: voucherData?.id || null,
        voucher_code: voucherData?.code || null,
        discount_amount: discountAmount,
        customer_name: customerName ? sanitizeString(customerName, 100) : null,
        customer_email: customerEmail || null,
        customer_phone: customerPhone ? sanitizeString(customerPhone, 20) : null
      }).select().single();

      if (orderErr) {
        // Rollback balance if order creation fails
        await supabaseAdmin.from('user_balance')
          .update({ balance: currentBalance })
          .eq('user_id', userId);
        throw new Error('Gagal membuat order: ' + orderErr.message);
      }

      // Catat pemakaian voucher (jika ada)
      if (voucherData && discountAmount > 0) {
        await supabaseAdmin.from('voucher_uses').insert({
          voucher_id: voucherData.id,
          order_id: order.id,
          user_id: userId,
          discount_amount: discountAmount
        });
        await supabaseAdmin.from('vouchers')
          .update({ used_count: (voucherData.used_count || 0) + 1 })
          .eq('id', voucherData.id);
      }

      // Process asynchronously (jangan block response)
      orderService.processOrder(order.id).catch(e =>
        console.error('[Orders] processOrder balance error:', e.message)
      );

      return res.json({
        success: true,
        data: { order, discount_amount: discountAmount, voucher_code: voucherData?.code || null },
        message: 'Pesanan berhasil diproses dengan saldo'
      });
    }

    // Normal flow - Tripay payment
    const result = await orderService.createOrderWithPayment({
      userId,
      productId,
      targetId: cleanTargetId,
      zoneId: zoneId ? sanitizeString(String(zoneId), 50) : null,
      paymentMethod,
      customerName: customerName ? sanitizeString(customerName, 100) : null,
      customerEmail: customerEmail || null,
      customerPhone: customerPhone ? sanitizeString(customerPhone, 20) : null,
      ip
    });

    res.json({
      success: true,
      data: {
        order: result.order,
        payment: {
          reference: result.tripay.reference,
          paymentUrl: result.tripay.checkout_url,
          qrString: result.tripay.qr_string,
          payCode: result.tripay.pay_code,
          expiredAt: new Date(result.tripay.expired_time * 1000).toISOString()
        }
      }
    });
  } catch (err) {
    console.error('[Orders] create error:', err.message);
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
});

// GET /api/orders/recent - Recent orders (public, live ticker)
router.get('/recent', async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('orders')
      .select(`
        order_number,
        status,
        sell_price,
        created_at,
        target_id,
        zone_id,
        products(name, categories(name, icon_url))
      `)
      .in('status', ['success', 'processing'])
      .order('created_at', { ascending: false })
      .limit(15);

    if (error) throw error;

    const masked = (data || []).map(o => ({
      ...o,
      target_id: maskId(o.target_id)
    }));

    res.json({ success: true, data: masked });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat data' });
  }
});

// GET /api/orders/check/:orderNumber - Check order status (public)
router.get('/check/:orderNumber', async (req, res) => {
  try {
    const orderNumber = req.params.orderNumber;
    // Validate format
    if (!/^(SGJ|DEP)[A-Z0-9]{10,20}$/.test(orderNumber)) {
      return res.status(400).json({ success: false, message: 'Nomor order tidak valid' });
    }

    const { data: order, error } = await supabaseAdmin
      .from('orders')
      .select(`
        order_number, status, payment_status, sell_price,
        payment_method, payment_url, qr_string, pay_code,
        expired_at, created_at, completed_at, paid_at,
        provider_message, target_id, zone_id,
        products(name, categories(name))
      `)
      .eq('order_number', orderNumber)
      .single();

    if (error || !order) {
      return res.status(404).json({ success: false, message: 'Pesanan tidak ditemukan' });
    }

    // Mask sensitive data untuk public endpoint
    const safeOrder = {
      ...order,
      target_id: maskId(order.target_id)
    };

    res.json({ success: true, data: safeOrder });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat pesanan' });
  }
});

// GET /api/orders - Get user orders (authenticated)
router.get('/', authenticate, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 10));
    const offset = (page - 1) * limit;
    const { status } = req.query;

    const VALID_STATUSES = ['waiting_payment', 'paid', 'processing', 'success', 'failed', 'cancelled', 'refunded'];
    if (status && !VALID_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: 'Status tidak valid' });
    }

    let query = supabaseAdmin
      .from('orders')
      .select('id, order_number, status, payment_status, sell_price, payment_method, created_at, products(name)', { count: 'exact' })
      .eq('user_id', req.user.id)
      .range(offset, offset + limit - 1)
      .order('created_at', { ascending: false });

    if (status) query = query.eq('status', status);

    const { data, error, count } = await query;
    if (error) throw error;

    res.json({ success: true, data: data || [], total: count || 0, page });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat pesanan' });
  }
});

// GET /api/orders/:id - Get order detail (authenticated)
router.get('/:id', authenticate, async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('orders')
      .select('*, products(name, categories(name))')
      .eq('id', req.params.id)
      .eq('user_id', req.user.id) // Pastikan hanya pemilik yang bisa lihat
      .single();

    if (error || !data) {
      return res.status(404).json({ success: false, message: 'Pesanan tidak ditemukan' });
    }
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat pesanan' });
  }
});

// ADMIN: GET /api/orders/admin/all
router.get('/admin/all', authenticate, requireAdmin, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 25));
    const offset = (page - 1) * limit;
    const { status, search } = req.query;

    let query = supabaseAdmin
      .from('orders')
      .select('id, order_number, status, payment_status, sell_price, payment_method, created_at, customer_name, customer_email, provider, users(email, full_name), products(name)', { count: 'exact' })
      .range(offset, offset + limit - 1)
      .order('created_at', { ascending: false });

    if (status) query = query.eq('status', status);
    if (search) {
      const safeSearch = sanitizeString(search, 100);
      query = query.or(`order_number.ilike.%${safeSearch}%,customer_email.ilike.%${safeSearch}%,customer_name.ilike.%${safeSearch}%`);
    }

    const { data, error, count } = await query;
    if (error) throw error;

    res.json({ success: true, data: data || [], total: count || 0, page });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat pesanan' });
  }
});

// ADMIN: POST /api/orders/:id/reprocess
router.post('/:id/reprocess', authenticate, requireAdmin, async (req, res) => {
  try {
    const { data: order } = await supabaseAdmin
      .from('orders')
      .select('id, status, payment_status')
      .eq('id', req.params.id)
      .single();

    if (!order) return res.status(404).json({ success: false, message: 'Order tidak ditemukan' });
    if (!['failed', 'processing'].includes(order.status)) {
      return res.status(400).json({ success: false, message: `Tidak bisa reprocess order dengan status: ${order.status}` });
    }

    await supabaseAdmin.from('orders').update({
      status: 'paid',
      processed_at: null,
      provider_status: null,
      provider_message: null
    }).eq('id', req.params.id);

    // Process async
    orderService.processOrder(req.params.id).catch(e =>
      console.error('[Orders] reprocess error:', e.message)
    );

    res.json({ success: true, message: 'Order sedang diproses ulang' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ADMIN: POST /api/orders/:id/refund
router.post('/:id/refund', authenticate, requireAdmin, async (req, res) => {
  try {
    const { reason } = req.body;
    const { data: order } = await supabaseAdmin
      .from('orders')
      .select('id, user_id, sell_price, status, refunded, payment_status, order_number')
      .eq('id', req.params.id)
      .single();

    if (!order) return res.status(404).json({ success: false, message: 'Order tidak ditemukan' });
    if (order.refunded) return res.status(400).json({ success: false, message: 'Order sudah pernah direfund' });
    if (order.payment_status !== 'paid') return res.status(400).json({ success: false, message: 'Order belum dibayar' });
    if (!order.user_id) return res.status(400).json({ success: false, message: 'Order guest tidak bisa direfund otomatis' });

    await orderService.processRefund(
      order.id,
      order.user_id,
      order.sell_price,
      reason || `Manual refund by admin - ${req.user.email}`
    );

    res.json({ success: true, message: 'Refund berhasil diproses' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
