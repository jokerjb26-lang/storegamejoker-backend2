const express = require('express');
const router = express.Router();
const { supabaseAdmin } = require('../config/supabase');
const tripayService = require('../services/tripay');
const orderService = require('../services/orderService');
const telegram = require('../services/telegram');
const { tripayIPWhitelist } = require('../middleware/ipWhitelist');

// POST /api/webhooks/tripay - Tripay payment callback
// Note: raw body middleware sudah dipasang di index.js sebelum route ini
router.post('/tripay', tripayIPWhitelist, async (req, res) => {
  let json;
  try {
    // Handle raw buffer atau parsed body
    if (Buffer.isBuffer(req.body)) {
      json = JSON.parse(req.body.toString());
    } else if (typeof req.body === 'string') {
      json = JSON.parse(req.body);
    } else {
      json = req.body;
    }
  } catch (e) {
    console.error('[Webhook] Tripay invalid JSON');
    return res.status(400).json({ success: false, message: 'Invalid JSON' });
  }

  try {
    console.log('[Webhook] Tripay callback:', json.merchant_ref, json.status);

    // Verify signature — tolak jika tidak valid
    if (!tripayService.verifyCallback(json)) {
      console.error('[Webhook] Invalid Tripay signature for:', json.merchant_ref);
      return res.status(400).json({ success: false, message: 'Invalid signature' });
    }

    // Idempotency check: jangan proses ulang yang sudah selesai
    const { data: existingLog } = await supabaseAdmin
      .from('payment_logs')
      .select('id, processed')
      .eq('reference_id', json.merchant_ref)
      .eq('provider', 'tripay')
      .eq('status', json.status)
      .single();

    if (existingLog?.processed) {
      console.log('[Webhook] Already processed:', json.merchant_ref, json.status);
      return res.json({ success: true, message: 'Already processed' });
    }

    // Log callback
    await supabaseAdmin.from('payment_logs').upsert({
      reference_id: json.merchant_ref,
      reference_type: json.merchant_ref.startsWith('DEP') ? 'deposit' : 'order',
      provider: 'tripay',
      event_type: json.status,
      payload: json,
      status: json.status,
      processed: false,
      created_at: new Date().toISOString()
    }, { onConflict: 'reference_id,provider,status' });

    if (json.status === 'PAID') {
      if (json.merchant_ref.startsWith('DEP')) {
        await handleDepositPaid(json);
      } else {
        await handleOrderPaid(json);
      }
    } else if (['EXPIRED', 'FAILED'].includes(json.status)) {
      await handlePaymentFailed(json);
    }

    // Mark processed
    await supabaseAdmin
      .from('payment_logs')
      .update({ processed: true, processed_at: new Date().toISOString() })
      .eq('reference_id', json.merchant_ref)
      .eq('provider', 'tripay')
      .eq('status', json.status);

    // Selalu return 200 ke Tripay
    res.json({ success: true });
  } catch (err) {
    console.error('[Webhook] Tripay error:', err.message);
    // Return 200 untuk mencegah retry loop yang tidak perlu
    res.json({ success: false, message: 'Internal error logged' });
  }
});

async function handleOrderPaid(json) {
  const { data: order } = await supabaseAdmin
    .from('orders')
    .select('id, order_number, status, payment_status, user_id, sell_price, provider_sku, target_id, zone_id, provider')
    .eq('tripay_merchant_ref', json.merchant_ref)
    .single();

  if (!order) {
    console.error('[Webhook] Order not found:', json.merchant_ref);
    return;
  }
  if (order.payment_status === 'paid') {
    console.log('[Webhook] Order already paid (skip):', json.merchant_ref);
    return;
  }

  await supabaseAdmin.from('orders').update({
    payment_status: 'paid',
    status: 'paid',
    paid_at: new Date().toISOString(),
    amount_paid: json.total_amount
  }).eq('id', order.id);

  orderService.processOrder(order.id).catch(err =>
    console.error('[Webhook] processOrder error:', order.order_number, err.message)
  );
}

async function handleDepositPaid(json) {
  const { data: deposit } = await supabaseAdmin
    .from('deposits')
    .select('id, user_id, amount, status, users(email, full_name)')
    .eq('tripay_merchant_ref', json.merchant_ref)
    .single();

  if (!deposit) {
    console.error('[Webhook] Deposit not found:', json.merchant_ref);
    return;
  }
  if (deposit.status === 'paid') {
    console.log('[Webhook] Deposit already paid (skip):', json.merchant_ref);
    return;
  }

  await supabaseAdmin.from('deposits').update({
    status: 'paid',
    paid_at: new Date().toISOString()
  }).eq('id', deposit.id);

  const { data: balanceData } = await supabaseAdmin
    .from('user_balance')
    .select('balance')
    .eq('user_id', deposit.user_id)
    .single();

  const currentBalance = parseFloat(balanceData?.balance || 0);
  const depositAmount = parseFloat(deposit.amount);
  const newBalance = currentBalance + depositAmount;

  await supabaseAdmin.from('user_balance')
    .update({ balance: newBalance, updated_at: new Date().toISOString() })
    .eq('user_id', deposit.user_id);

  await supabaseAdmin.from('balance_logs').insert({
    user_id: deposit.user_id,
    type: 'deposit',
    amount: depositAmount,
    balance_before: currentBalance,
    balance_after: newBalance,
    reference_id: deposit.id,
    reference_type: 'deposit',
    description: `Deposit via ${json.payment_method || 'Tripay'}`
  });

  telegram.notifyDeposit(deposit, deposit.users).catch(() => {});
}

async function handlePaymentFailed(json) {
  const isDeposit = json.merchant_ref.startsWith('DEP');
  const newStatus = json.status === 'EXPIRED' ? 'expired' : 'failed';

  if (isDeposit) {
    await supabaseAdmin.from('deposits')
      .update({ status: newStatus })
      .eq('tripay_merchant_ref', json.merchant_ref);
  } else {
    await supabaseAdmin.from('orders')
      .update({ payment_status: newStatus, status: 'cancelled' })
      .eq('tripay_merchant_ref', json.merchant_ref)
      .eq('payment_status', 'unpaid'); // Hanya update yang belum dibayar
  }
}

// POST /api/webhooks/digiflazz - Digiflazz callback
router.post('/digiflazz', async (req, res) => {
  try {
    const data = req.body?.data;
    if (!data || !data.ref_id) {
      return res.status(400).json({ success: false });
    }

    console.log('[Webhook] Digiflazz callback:', data.ref_id, data.status);

    // Verify webhook signature if secret is configured
    const signature = req.headers['x-digiflazz-event'];
    if (signature && process.env.DIGIFLAZZ_WEBHOOK_SECRET) {
      const digiflazz = require('../services/digiflazz');
      if (!digiflazz.verifyWebhook(req.body, signature)) {
        console.error('[Webhook] Invalid Digiflazz signature');
        return res.status(400).json({ success: false, message: 'Invalid signature' });
      }
    }

    const { data: order } = await supabaseAdmin
      .from('orders')
      .select('id, order_number, user_id, sell_price, payment_status, refunded, provider, provider_sku')
      .eq('order_number', data.ref_id)
      .single();

    if (!order) return res.json({ success: true }); // Unknown ref — ignore

    await supabaseAdmin.from('provider_logs').insert({
      order_id: order.id,
      provider: 'digiflazz',
      action: 'webhook',
      response_payload: data,
      status: data.status
    });

    if (data.status === 'Sukses') {
      await supabaseAdmin.from('orders').update({
        status: 'success',
        provider_trx_id: data.trx_id,
        provider_status: data.status,
        provider_message: data.message,
        completed_at: new Date().toISOString()
      }).eq('id', order.id);

      telegram.notifyOrderStatus({ ...order, status: 'success', provider_message: data.message }, null).catch(() => {});

    } else if (data.status === 'Gagal') {
      await orderService.handleFailedOrder(order.id, order, data.message);
    }

    res.json({ success: true });
  } catch (err) {
    console.error('[Webhook] Digiflazz error:', err.message);
    res.status(500).json({ success: false });
  }
});

// POST /api/webhooks/buzzerpanel - BuzzerPanel callback
router.post('/buzzerpanel', async (req, res) => {
  try {
    const { order_id, status } = req.body;
    if (!order_id || !status) {
      return res.status(400).json({ success: false });
    }

    console.log('[Webhook] BuzzerPanel callback:', order_id, status);

    const { data: order } = await supabaseAdmin
      .from('orders')
      .select('id, order_number, user_id, sell_price, payment_status, refunded')
      .eq('provider_trx_id', String(order_id))
      .single();

    if (!order) return res.json({ success: true });

    await supabaseAdmin.from('provider_logs').insert({
      order_id: order.id,
      provider: 'buzzerpanel',
      action: 'webhook',
      response_payload: req.body,
      status
    });

    if (status === 'Completed') {
      await supabaseAdmin.from('orders').update({
        status: 'success',
        provider_status: status,
        completed_at: new Date().toISOString()
      }).eq('id', order.id);

      telegram.notifyOrderStatus({ ...order, status: 'success' }, null).catch(() => {});

    } else if (status === 'Canceled' || status === 'Partial') {
      const { start_count, remains } = req.body;
      const refundMsg = status === 'Partial'
        ? `Order partial: delivered ${(start_count || 0) - (remains || 0)} of ${start_count || 0}`
        : 'Order canceled by provider';
      await orderService.handleFailedOrder(order.id, order, refundMsg);
    }

    res.json({ success: true });
  } catch (err) {
    console.error('[Webhook] BuzzerPanel error:', err.message);
    res.status(500).json({ success: false });
  }
});

module.exports = router;
