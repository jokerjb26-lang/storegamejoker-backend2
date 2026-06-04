const express = require('express');
const router = express.Router();
const { supabaseAdmin } = require('../config/supabase');
const { authenticate } = require('../middleware/auth');
const tripayService = require('../services/tripay');
const telegram = require('../services/telegram');
const { generateDepositNumber, isValidEmail, sanitizeString } = require('../utils/helpers');

// GET /api/member/dashboard
router.get('/dashboard', authenticate, async (req, res) => {
  try {
    const userId = req.user.id;

    const [
      { data: balance },
      { data: recentOrders },
      { count: totalOrders },
      { count: successOrders }
    ] = await Promise.all([
      supabaseAdmin.from('user_balance').select('balance, total_deposit, total_spent').eq('user_id', userId).single(),
      supabaseAdmin.from('orders')
        .select('id, order_number, status, sell_price, created_at, products(name)')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(5),
      supabaseAdmin.from('orders').select('*', { count: 'exact', head: true }).eq('user_id', userId),
      supabaseAdmin.from('orders').select('*', { count: 'exact', head: true }).eq('user_id', userId).eq('status', 'success')
    ]);

    res.json({
      success: true,
      data: {
        balance: parseFloat(balance?.balance || 0),
        totalDeposit: parseFloat(balance?.total_deposit || 0),
        totalSpent: parseFloat(balance?.total_spent || 0),
        totalOrders: totalOrders || 0,
        successOrders: successOrders || 0,
        recentOrders: recentOrders || []
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat dashboard' });
  }
});

// GET /api/member/balance
router.get('/balance', authenticate, async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('user_balance')
      .select('balance, total_deposit, total_spent, updated_at')
      .eq('user_id', req.user.id)
      .single();

    res.json({ success: true, data: data || { balance: 0, total_deposit: 0, total_spent: 0 } });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat saldo' });
  }
});

// GET /api/member/balance/logs
router.get('/balance/logs', authenticate, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const offset = (page - 1) * limit;

    const { data, error, count } = await supabaseAdmin
      .from('balance_logs')
      .select('id, type, amount, balance_before, balance_after, description, reference_type, created_at', { count: 'exact' })
      .eq('user_id', req.user.id)
      .range(offset, offset + limit - 1)
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json({ success: true, data: data || [], total: count || 0, page });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat riwayat saldo' });
  }
});

// POST /api/member/deposit
router.post('/deposit', authenticate, async (req, res) => {
  try {
    const { amount, paymentMethod, customerName, customerEmail, customerPhone } = req.body;

    if (!amount || !paymentMethod) {
      return res.status(400).json({ success: false, message: 'Jumlah dan metode pembayaran wajib diisi' });
    }

    const depositAmount = parseFloat(amount);
    if (isNaN(depositAmount) || depositAmount <= 0) {
      return res.status(400).json({ success: false, message: 'Jumlah deposit tidak valid' });
    }

    if (customerEmail && !isValidEmail(customerEmail)) {
      return res.status(400).json({ success: false, message: 'Format email tidak valid' });
    }

    // Get deposit limits
    const { data: settings } = await supabaseAdmin
      .from('site_settings')
      .select('key, value')
      .in('key', ['min_deposit', 'max_deposit']);

    let minDeposit = 10000, maxDeposit = 10000000;
    if (settings) {
      settings.forEach(s => {
        if (s.key === 'min_deposit') minDeposit = parseInt(s.value) || 10000;
        if (s.key === 'max_deposit') maxDeposit = parseInt(s.value) || 10000000;
      });
    }

    if (depositAmount < minDeposit) {
      return res.status(400).json({ success: false, message: `Minimum deposit Rp ${minDeposit.toLocaleString('id-ID')}` });
    }
    if (depositAmount > maxDeposit) {
      return res.status(400).json({ success: false, message: `Maksimum deposit Rp ${maxDeposit.toLocaleString('id-ID')}` });
    }

    const depositNumber = generateDepositNumber();
    const name = customerName || req.user.full_name || 'Member';
    const email = customerEmail || req.user.email;
    const phone = customerPhone || req.user.phone || '08123456789';

    const tripayResult = await tripayService.createTransaction({
      merchantRef: depositNumber,
      method: paymentMethod,
      amount: Math.round(depositAmount),
      customerName: sanitizeString(name, 50),
      customerEmail: email,
      customerPhone: sanitizeString(phone, 20),
      orderItems: [{
        name: `Deposit Saldo - ${depositNumber}`,
        price: Math.round(depositAmount),
        quantity: 1
      }],
      expiredTime: 120
    });

    const { data: deposit, error } = await supabaseAdmin.from('deposits').insert({
      deposit_number: depositNumber,
      user_id: req.user.id,
      amount: Math.round(depositAmount),
      payment_method: paymentMethod,
      payment_channel: tripayResult.payment_method,
      tripay_reference: tripayResult.reference,
      tripay_merchant_ref: depositNumber,
      payment_url: tripayResult.checkout_url,
      qr_string: tripayResult.qr_string || null,
      pay_code: tripayResult.pay_code || null,
      status: 'pending',
      expired_at: new Date(tripayResult.expired_time * 1000).toISOString()
    }).select().single();

    if (error) throw error;

    res.json({
      success: true,
      data: {
        deposit,
        payment: {
          reference: tripayResult.reference,
          paymentUrl: tripayResult.checkout_url,
          qrString: tripayResult.qr_string,
          payCode: tripayResult.pay_code,
          expiredAt: new Date(tripayResult.expired_time * 1000).toISOString()
        }
      }
    });
  } catch (err) {
    console.error('[Member] deposit error:', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/member/deposits
router.get('/deposits', authenticate, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 10);
    const offset = (page - 1) * limit;

    const { data, error, count } = await supabaseAdmin
      .from('deposits')
      .select('id, deposit_number, amount, payment_method, status, created_at, paid_at', { count: 'exact' })
      .eq('user_id', req.user.id)
      .range(offset, offset + limit - 1)
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json({ success: true, data: data || [], total: count || 0, page });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat riwayat deposit' });
  }
});

// GET /api/member/payment-channels
router.get('/payment-channels', async (req, res) => {
  try {
    const channels = await tripayService.getPaymentChannels();
    const grouped = {};

    for (const [groupKey, group] of Object.entries(tripayService.PAYMENT_GROUPS)) {
      const activeMethods = channels.filter(c => group.methods.includes(c.code) && c.active);
      if (activeMethods.length > 0) {
        grouped[groupKey] = {
          name: group.name,
          icon: group.icon,
          methods: activeMethods.map(m => ({
            code: m.code,
            name: m.name,
            icon_url: m.icon_url,
            fee_flat: m.fee_flat,
            fee_percent: m.fee_percent
          }))
        };
      }
    }

    res.json({ success: true, data: grouped });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Gagal memuat metode pembayaran' });
  }
});

module.exports = router;
