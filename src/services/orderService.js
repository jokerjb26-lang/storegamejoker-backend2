const { supabaseAdmin } = require('../config/supabase');
const digiflazz = require('./digiflazz');
const buzzerpanel = require('./buzzerpanel');
const tripayService = require('./tripay');
const telegram = require('./telegram');
const { generateOrderNumber, withRetry } = require('../utils/helpers');

// ── Anti-Spam: track checkout attempts per IP/fingerprint ──
const checkoutAttempts = new Map();

function checkAntiSpam(identifier) {
  const now = Date.now();
  const windowMs = 60 * 1000;
  const maxAttempts = 3;

  const record = checkoutAttempts.get(identifier) || { count: 0, firstAttempt: now };

  if (now - record.firstAttempt > windowMs) {
    checkoutAttempts.set(identifier, { count: 1, firstAttempt: now });
    return { blocked: false };
  }

  record.count++;
  checkoutAttempts.set(identifier, record);

  if (record.count > maxAttempts) {
    const retryAfter = Math.ceil((windowMs - (now - record.firstAttempt)) / 1000);
    return {
      blocked: true,
      message: `Terlalu banyak order untuk produk yang sama. Coba lagi dalam ${retryAfter} detik.`,
      retryAfter
    };
  }

  return { blocked: false };
}

// Bersihkan map anti-spam setiap 5 menit agar tidak memory leak
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of checkoutAttempts) {
    if (now - v.firstAttempt > 2 * 60 * 1000) checkoutAttempts.delete(k);
  }
}, 5 * 60 * 1000);

// Process order after payment confirmed
async function processOrder(orderId) {
  const { data: order, error } = await supabaseAdmin
    .from('orders')
    .select('*, products(id, name, provider_sku, base_price, sell_price, check_nickname)')
    .eq('id', orderId)
    .single();

  if (error || !order) throw new Error('Order tidak ditemukan');
  if (order.status !== 'paid') throw new Error(`Order belum dibayar (status: ${order.status})`);

  console.log(`[OrderService] Processing: ${order.order_number}`);

  await supabaseAdmin.from('orders').update({
    status: 'processing',
    processed_at: new Date().toISOString()
  }).eq('id', orderId);

  // Notif admin (non-blocking)
  telegram.notifyNewOrder(order, order.products).catch(() => {});

  try {
    let result;

    if (order.provider === 'digiflazz') {
      result = await digiflazz.createTransaction({
        refId: order.order_number,
        sku: order.provider_sku,
        targetId: order.target_id,
        zoneId: order.zone_id,
        testing: process.env.NODE_ENV !== 'production'
      });

      await supabaseAdmin.from('provider_logs').insert({
        order_id: orderId,
        provider: 'digiflazz',
        action: 'create_transaction',
        request_payload: { sku: order.provider_sku, target_id: order.target_id },
        response_payload: result,
        status: result?.status || 'unknown'
      });

      if (result?.status === 'Sukses') {
        await supabaseAdmin.from('orders').update({
          status: 'success',
          provider_trx_id: result.trx_id,
          provider_status: result.status,
          provider_message: result.message,
          completed_at: new Date().toISOString()
        }).eq('id', orderId);

        telegram.notifyOrderStatus({ ...order, status: 'success', provider_message: result.message }, order.products).catch(() => {});

      } else if (result?.status === 'Gagal') {
        await handleFailedOrder(orderId, order, result.message);
      }
      // Status 'Pending' → tunggu webhook atau cron

    } else if (order.provider === 'buzzerpanel') {
      result = await buzzerpanel.createOrder({
        serviceId: order.provider_sku,
        link: order.target_id,
        quantity: 1
      });

      await supabaseAdmin.from('provider_logs').insert({
        order_id: orderId,
        provider: 'buzzerpanel',
        action: 'create_order',
        request_payload: { service: order.provider_sku, link: order.target_id },
        response_payload: result,
        status: result?.error ? 'error' : 'pending'
      });

      if (result?.order) {
        await supabaseAdmin.from('orders').update({
          provider_trx_id: String(result.order),
          provider_status: 'pending'
        }).eq('id', orderId);
      } else if (result?.error) {
        await handleFailedOrder(orderId, order, result.error);
      }
    } else {
      throw new Error(`Provider tidak dikenal: ${order.provider}`);
    }

    return { success: true, result };
  } catch (err) {
    console.error(`[OrderService] processOrder error for ${order.order_number}:`, err.message);
    await handleFailedOrder(orderId, order, err.message);
    throw err;
  }
}

// Handle failed orders with auto refund
async function handleFailedOrder(orderId, order, reason) {
  await supabaseAdmin.from('orders').update({
    status: 'failed',
    provider_message: reason ? reason.slice(0, 500) : 'Gagal'
  }).eq('id', orderId);

  // Check auto refund setting
  const { data: setting } = await supabaseAdmin
    .from('site_settings')
    .select('value')
    .eq('key', 'auto_refund')
    .single();

  const autoRefund = setting?.value !== 'false';

  if (autoRefund && order.user_id && order.payment_status === 'paid' && !order.refunded) {
    await processRefund(orderId, order.user_id, order.sell_price, reason);
    telegram.notifyRefund(order, order.user_id, order.sell_price, reason).catch(() => {});
  } else if (!order.user_id && order.payment_status === 'paid') {
    // Guest order failed — notify admin for manual handling
    telegram.notifyFailedGuestOrder({ ...order, provider_message: reason }).catch(() => {});
  } else {
    telegram.notifyOrderStatus({ ...order, status: 'failed', provider_message: reason }, null).catch(() => {});
  }
}

// Process refund to user balance
async function processRefund(orderId, userId, amount, reason) {
  // Gunakan Supabase RPC atau transaction untuk atomicity
  const { data: balanceData, error: balErr } = await supabaseAdmin
    .from('user_balance')
    .select('balance')
    .eq('user_id', userId)
    .single();

  if (balErr) throw new Error('Gagal memuat saldo user: ' + balErr.message);

  const currentBalance = parseFloat(balanceData?.balance || 0);
  const refundAmount = parseFloat(amount);
  const newBalance = currentBalance + refundAmount;

  // Update balance
  const { error: updateErr } = await supabaseAdmin
    .from('user_balance')
    .update({
      balance: newBalance,
      updated_at: new Date().toISOString()
    })
    .eq('user_id', userId);

  if (updateErr) throw new Error('Gagal update saldo: ' + updateErr.message);

  // Log balance change
  await supabaseAdmin.from('balance_logs').insert({
    user_id: userId,
    type: 'refund',
    amount: refundAmount,
    balance_before: currentBalance,
    balance_after: newBalance,
    reference_id: orderId,
    reference_type: 'order',
    description: `Refund otomatis: ${(reason || '').slice(0, 200)}`
  });

  // Log refund
  await supabaseAdmin.from('refund_logs').insert({
    order_id: orderId,
    user_id: userId,
    amount: refundAmount,
    reason: (reason || '').slice(0, 500),
    status: 'completed',
    processed_by: 'auto'
  });

  // Mark order as refunded
  await supabaseAdmin.from('orders').update({
    status: 'refunded',
    refunded: true,
    refunded_at: new Date().toISOString()
  }).eq('id', orderId);

  console.log(`[OrderService] Refund ${refundAmount} to user ${userId} for order ${orderId}`);
}

// Create order with Tripay payment
async function createOrderWithPayment({
  userId, productId, targetId, zoneId,
  paymentMethod, customerName, customerEmail, customerPhone, ip
}) {
  const spamKey = `${ip || 'anon'}_${productId}_${targetId}`;
  const spam = checkAntiSpam(spamKey);
  if (spam.blocked) {
    const err = new Error(spam.message);
    err.status = 429;
    throw err;
  }

  const { data: product, error: productError } = await supabaseAdmin
    .from('products')
    .select('*, categories(id, name, slug, icon_url)')
    .eq('id', productId)
    .eq('is_active', true)
    .single();

  if (productError || !product) throw new Error('Produk tidak ditemukan atau tidak aktif');
  if (!product.buyer_product_status) throw new Error('Produk sedang tidak tersedia');

  const orderNumber = generateOrderNumber();
  const amount = Math.round(parseFloat(product.sell_price));

  if (amount <= 0) throw new Error('Harga produk tidak valid');

  const tripayResult = await tripayService.createTransaction({
    merchantRef: orderNumber,
    method: paymentMethod,
    amount,
    customerName: customerName || 'Customer',
    customerEmail: customerEmail || 'customer@email.com',
    customerPhone: customerPhone || '08123456789',
    orderItems: [{
      name: product.name.slice(0, 100),
      price: amount,
      quantity: 1,
      product_url: process.env.FRONTEND_URL,
      image_url: product.categories?.icon_url || ''
    }],
    expiredTime: 60
  });

  const { data: order, error: orderError } = await supabaseAdmin
    .from('orders')
    .insert({
      order_number: orderNumber,
      user_id: userId || null,
      product_id: productId,
      provider: product.provider,
      provider_sku: product.provider_sku,
      target_id: targetId,
      zone_id: zoneId || null,
      base_price: product.base_price,
      sell_price: amount,
      payment_method: paymentMethod,
      payment_channel: tripayResult.payment_method,
      tripay_reference: tripayResult.reference,
      tripay_merchant_ref: orderNumber,
      payment_url: tripayResult.checkout_url,
      qr_string: tripayResult.qr_string || null,
      pay_code: tripayResult.pay_code || null,
      status: 'waiting_payment',
      payment_status: 'unpaid',
      expired_at: new Date(tripayResult.expired_time * 1000).toISOString(),
      customer_name: customerName ? customerName.slice(0, 100) : null,
      customer_email: customerEmail || null,
      customer_phone: customerPhone || null
    })
    .select()
    .single();

  if (orderError) throw new Error('Gagal membuat order: ' + orderError.message);

  return { order, tripay: tripayResult };
}

// Check and update pending provider orders
async function checkPendingOrders() {
  const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();

  // Check Digiflazz pending orders
  const { data: pendingOrders } = await supabaseAdmin
    .from('orders')
    .select('id, order_number, user_id, sell_price, payment_status, refunded, provider_trx_id, target_id, zone_id, provider_sku')
    .eq('provider', 'digiflazz')
    .eq('status', 'processing')
    .lt('created_at', fiveMinAgo)
    .limit(50); // Batasi jumlah per run

  for (const order of (pendingOrders || [])) {
    try {
      const result = await digiflazz.checkTransaction(order.order_number);
      if (result?.status === 'Sukses') {
        await supabaseAdmin.from('orders').update({
          status: 'success',
          provider_status: result.status,
          provider_message: result.message,
          completed_at: new Date().toISOString()
        }).eq('id', order.id);
        telegram.notifyOrderStatus({ ...order, status: 'success' }, null).catch(() => {});
      } else if (result?.status === 'Gagal') {
        await handleFailedOrder(order.id, order, result.message);
      }
    } catch (e) {
      console.error('[OrderService] checkPendingOrders digi error:', order.order_number, e.message);
    }
  }

  // Check BuzzerPanel pending orders
  const { data: bpOrders } = await supabaseAdmin
    .from('orders')
    .select('id, order_number, user_id, sell_price, payment_status, refunded, provider_trx_id')
    .eq('provider', 'buzzerpanel')
    .eq('status', 'processing')
    .not('provider_trx_id', 'is', null)
    .limit(100);

  if (bpOrders && bpOrders.length > 0) {
    const orderIds = bpOrders.map(o => o.provider_trx_id);
    try {
      const results = await buzzerpanel.checkMultipleOrders(orderIds);
      for (const order of bpOrders) {
        const result = results[order.provider_trx_id];
        if (!result) continue;

        if (result.status === 'Completed') {
          await supabaseAdmin.from('orders').update({
            status: 'success',
            provider_status: result.status,
            completed_at: new Date().toISOString()
          }).eq('id', order.id);
          telegram.notifyOrderStatus({ ...order, status: 'success' }, null).catch(() => {});
        } else if (['Canceled', 'Partial'].includes(result.status)) {
          await handleFailedOrder(order.id, order, `Order ${result.status}`);
        }
      }
    } catch (e) {
      console.error('[OrderService] BP checkPendingOrders error:', e.message);
    }
  }
}

module.exports = {
  processOrder,
  handleFailedOrder,
  processRefund,
  createOrderWithPayment,
  checkPendingOrders,
  checkAntiSpam
};
