const axios = require('axios');
const { supabaseAdmin } = require('../config/supabase');
const { withRetry } = require('../utils/helpers');

const BASE_URL = process.env.BUZZERPANEL_BASE_URL || 'https://buzzerpanel.com/api/v2';

function getClient() {
  const apiKey = process.env.BUZZERPANEL_API_KEY;
  if (!apiKey) throw new Error('BUZZERPANEL_API_KEY tidak dikonfigurasi');
  return axios.create({
    baseURL: BASE_URL,
    params: { key: apiKey },
    timeout: 30000
  });
}

// Get all services from BuzzerPanel
async function getServices() {
  const res = await withRetry(() => getClient().get('', { params: { action: 'services' } }));
  return res.data || [];
}

// Create order
async function createOrder({ serviceId, link, quantity }) {
  const res = await getClient().post('', null, {
    params: { action: 'add', service: serviceId, link, quantity }
  });
  return res.data;
}

// Check order status
async function checkOrderStatus(orderId) {
  const res = await withRetry(() => getClient().get('', {
    params: { action: 'status', order: orderId }
  }));
  return res.data;
}

// Check multiple orders (batch)
async function checkMultipleOrders(orderIds) {
  if (!orderIds || orderIds.length === 0) return {};
  // BuzzerPanel max 100 per request
  const chunks = [];
  for (let i = 0; i < orderIds.length; i += 100) {
    chunks.push(orderIds.slice(i, i + 100));
  }

  const results = {};
  for (const chunk of chunks) {
    try {
      const res = await withRetry(() => getClient().get('', {
        params: { action: 'status', orders: chunk.join(',') }
      }));
      Object.assign(results, res.data || {});
    } catch (e) {
      console.error('[BuzzerPanel] checkMultipleOrders chunk error:', e.message);
    }
  }
  return results;
}

// Get account balance
async function getBalance() {
  const res = await withRetry(() => getClient().get('', { params: { action: 'balance' } }));
  return res.data;
}

// Sync services to database
async function syncServices() {
  console.log('[BuzzerPanel] Starting service sync...');
  const services = await getServices();
  let synced = 0, errors = 0;

  for (const s of services) {
    try {
      let categoryId = null;
      const { data: cat } = await supabaseAdmin
        .from('categories')
        .select('id')
        .eq('name', s.category)
        .eq('provider', 'buzzerpanel')
        .single();

      if (cat) {
        categoryId = cat.id;
      } else {
        const slug = s.category.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
        const { data: newCat } = await supabaseAdmin
          .from('categories')
          .insert({
            name: s.category,
            slug: `buzzerpanel-${slug}-${Date.now()}`,
            provider: 'buzzerpanel',
            is_active: true
          })
          .select('id')
          .single();
        if (newCat) categoryId = newCat.id;
      }

      // BuzzerPanel rate dalam USD per 1000 — convert ke IDR
      const USD_TO_IDR = parseFloat(process.env.USD_TO_IDR_RATE || '16000');
      const basePrice = Math.ceil((parseFloat(s.rate) / 1000) * USD_TO_IDR);
      const sellPrice = await calculateSellPrice(basePrice, categoryId);

      await supabaseAdmin.from('products').upsert({
        category_id: categoryId,
        provider: 'buzzerpanel',
        provider_sku: String(s.service),
        name: s.name,
        description: (s.description || '').slice(0, 500),
        base_price: basePrice,
        sell_price: sellPrice,
        buyer_product_status: s.status !== 'Canceled',
        seller_product_status: true,
        stock: s.status || 'available',
        notes: (s.description || '').slice(0, 500),
        last_synced_at: new Date().toISOString()
      }, { onConflict: 'provider,provider_sku' });

      synced++;
    } catch (e) {
      errors++;
      console.error('[BuzzerPanel] sync service error:', s.service, e.message);
    }
  }

  console.log(`[BuzzerPanel] Sync complete: ${synced} synced, ${errors} errors`);
  return { synced, errors, total: services.length };
}

async function calculateSellPrice(basePrice, categoryId = null) {
  try {
    const { data: settings } = await supabaseAdmin
      .from('site_settings')
      .select('key, value')
      .in('key', ['global_markup_type', 'global_markup_value']);

    let markupType = 'percent';
    let markupValue = 10;

    if (settings) {
      settings.forEach(s => {
        if (s.key === 'global_markup_type') markupType = s.value;
        if (s.key === 'global_markup_value') markupValue = parseFloat(s.value) || 10;
      });
    }

    if (categoryId) {
      const { data: catMarkup } = await supabaseAdmin
        .from('markup_rules')
        .select('markup_type, markup_value')
        .eq('target_type', 'category')
        .eq('target_id', categoryId)
        .eq('is_active', true)
        .single();

      if (catMarkup) {
        markupType = catMarkup.markup_type;
        markupValue = catMarkup.markup_value;
      }
    }

    if (markupType === 'percent') {
      return Math.ceil(basePrice * (1 + markupValue / 100));
    } else {
      return Math.ceil(basePrice + markupValue);
    }
  } catch {
    return Math.ceil(basePrice * 1.10);
  }
}

module.exports = {
  getServices,
  createOrder,
  checkOrderStatus,
  checkMultipleOrders,
  getBalance,
  syncServices
};
