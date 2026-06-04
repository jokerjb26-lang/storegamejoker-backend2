const cron = require('node-cron');
const { checkPendingOrders } = require('../services/orderService');
const { syncProducts } = require('../services/digiflazz');
const { syncServices } = require('../services/buzzerpanel');
const { supabaseAdmin } = require('../config/supabase');

// Track cron job health
const cronHealth = {
  checkOrders: { lastRun: null, lastError: null },
  syncDigiflazz: { lastRun: null, lastError: null },
  syncBuzzerpanel: { lastRun: null, lastError: null },
  expireOrders: { lastRun: null, lastError: null }
};

function updateHealth(job, error = null) {
  cronHealth[job] = {
    lastRun: new Date().toISOString(),
    lastError: error ? error.message : null
  };
}

function initCronJobs() {
  console.log('[Cron] Initializing cron jobs...');

  // Check pending orders every 3 minutes
  cron.schedule('*/3 * * * *', async () => {
    try {
      await checkPendingOrders();
      updateHealth('checkOrders');
    } catch (err) {
      console.error('[Cron] checkPendingOrders error:', err.message);
      updateHealth('checkOrders', err);
    }
  });

  // Sync Digiflazz products every 6 hours
  cron.schedule('0 */6 * * *', async () => {
    console.log('[Cron] Syncing Digiflazz products...');
    try {
      await syncProducts();
      updateHealth('syncDigiflazz');
    } catch (err) {
      console.error('[Cron] syncProducts error:', err.message);
      updateHealth('syncDigiflazz', err);
    }
  });

  // Sync BuzzerPanel services every 6 hours (offset 30 menit)
  cron.schedule('30 */6 * * *', async () => {
    console.log('[Cron] Syncing BuzzerPanel services...');
    try {
      await syncServices();
      updateHealth('syncBuzzerpanel');
    } catch (err) {
      console.error('[Cron] syncServices error:', err.message);
      updateHealth('syncBuzzerpanel', err);
    }
  });

  // Expire old waiting_payment orders every 30 minutes
  cron.schedule('*/30 * * * *', async () => {
    try {
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      const { data, error } = await supabaseAdmin.from('orders')
        .update({ status: 'cancelled', payment_status: 'expired' })
        .eq('status', 'waiting_payment')
        .lt('expired_at', new Date().toISOString()) // Gunakan expired_at yang sudah di-set Tripay
        .select('id');

      if (!error) {
        if (data && data.length > 0) {
          console.log(`[Cron] Expired ${data.length} orders`);
        }
        updateHealth('expireOrders');
      }
    } catch (err) {
      console.error('[Cron] expire orders error:', err.message);
      updateHealth('expireOrders', err);
    }
  });

  // Check Digiflazz low balance daily at 08:00 WIB
  cron.schedule('0 1 * * *', async () => {
    try {
      const telegram = require('../services/telegram');
      const { checkBalance } = require('../services/digiflazz');
      const { data: setting } = await supabaseAdmin
        .from('site_settings')
        .select('value')
        .eq('key', 'digiflazz_low_balance_threshold')
        .single();

      const threshold = parseFloat(setting?.value || '100000');
      const balanceData = await checkBalance();
      const balance = parseFloat(balanceData?.data?.deposit || 0);

      if (balance < threshold) {
        await telegram.sendAdminMessage(
          `⚠️ <b>SALDO DIGIFLAZZ RENDAH</b>\n━━━━━━━━━━━━━━━━━━\n💰 Saldo: Rp ${balance.toLocaleString('id-ID')}\n🚨 Threshold: Rp ${threshold.toLocaleString('id-ID')}\n⏰ ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}`
        );
      }
    } catch (err) {
      console.warn('[Cron] balance check error (non-critical):', err.message);
    }
  });

  console.log('[Cron] Jobs registered: checkOrders(3m), syncDigiflazz(6h), syncBuzzerpanel(6h), expireOrders(30m), balanceCheck(daily)');
}

function getCronHealth() {
  return cronHealth;
}

module.exports = { initCronJobs, getCronHealth };
