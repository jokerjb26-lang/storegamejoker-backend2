const express = require('express');
const router = express.Router();
const { supabaseAdmin } = require('../config/supabase');
const { syncProducts } = require('../services/digiflazz');
const { syncServices } = require('../services/buzzerpanel');
const { checkPendingOrders } = require('../services/orderService');
const { getCronHealth } = require('../utils/cron');

// Verify cron secret header
function verifyCronSecret(req, res, next) {
  const secret = req.headers['x-cron-secret'] || req.query.secret;
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return res.status(500).json({ success: false, message: 'CRON_SECRET tidak dikonfigurasi' });
  }
  if (!secret || secret !== cronSecret) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }
  next();
}

// GET /api/cron/health - Cron job health status
router.get('/health', verifyCronSecret, (req, res) => {
  res.json({ success: true, data: getCronHealth(), ts: new Date().toISOString() });
});

// GET /api/cron/check-orders
router.get('/check-orders', verifyCronSecret, async (req, res) => {
  try {
    await checkPendingOrders();
    res.json({ success: true, message: 'Orders checked', ts: new Date().toISOString() });
  } catch (err) {
    console.error('[Cron] check-orders error:', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/cron/sync-digiflazz
router.get('/sync-digiflazz', verifyCronSecret, async (req, res) => {
  try {
    const result = await syncProducts();
    res.json({ success: true, result, ts: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/cron/sync-buzzerpanel
router.get('/sync-buzzerpanel', verifyCronSecret, async (req, res) => {
  try {
    const result = await syncServices();
    res.json({ success: true, result, ts: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/cron/expire-orders
router.get('/expire-orders', verifyCronSecret, async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('orders')
      .update({ status: 'cancelled', payment_status: 'expired' })
      .eq('status', 'waiting_payment')
      .lt('expired_at', new Date().toISOString())
      .select('id');

    if (error) throw error;
    res.json({ success: true, expired: data?.length || 0, ts: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
