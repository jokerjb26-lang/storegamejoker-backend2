const axios = require('axios');
const crypto = require('crypto');
const { supabaseAdmin } = require('../config/supabase');
const { withRetry } = require('../utils/helpers');

const BASE_URL = process.env.DIGIFLAZZ_BASE_URL || 'https://api.digiflazz.com/v1';

function getCredentials() {
  const username = process.env.DIGIFLAZZ_USERNAME;
  const apiKey = process.env.DIGIFLAZZ_API_KEY;
  if (!username || !apiKey) throw new Error('Konfigurasi Digiflazz tidak lengkap');
  return { username, apiKey };
}

// Buat axios client dengan timeout dan retry config
const client = axios.create({
  baseURL: BASE_URL,
  timeout: 30000,
  headers: { 'Content-Type': 'application/json' }
});

// Generate signature
function makeSign(type = 'transaction') {
  const { username, apiKey } = getCredentials();
  const raw = type === 'pricelist'
    ? `${username}${apiKey}pricelist`
    : `${username}${apiKey}depo`;
  return crypto.createHash('md5').update(raw).digest('hex');
}

function makeTrxSign(refId) {
  const { username, apiKey } = getCredentials();
  return crypto.createHash('md5').update(`${username}${apiKey}${refId}`).digest('hex');
}

// Verify webhook signature
function verifyWebhook(payload, signature) {
  try {
    const { apiKey } = getCredentials();
    const sign = crypto.createHmac('sha1', apiKey)
      .update(JSON.stringify(payload))
      .digest('hex');
    // Timing-safe comparison
    return crypto.timingSafeEqual(
      Buffer.from(sign, 'hex'),
      Buffer.from(signature, 'hex')
    );
  } catch {
    return false;
  }
}

// Get price list from Digiflazz
async function getPriceList(cmd = 'prepaid') {
  const { username } = getCredentials();
  const res = await withRetry(() => client.post('/price-list', {
    cmd,
    username,
    sign: makeSign('pricelist')
  }));
  return res.data.data || [];
}

// Check nickname/game user
async function checkNickname({ gameCode, userId, zoneId }) {
  const { username } = getCredentials();
  const res = await withRetry(() => client.post('/game-server', {
    commands: 'checkNickname',
    game_code: gameCode,
    customer_no: userId,
    zone_id: zoneId,
    username,
    sign: makeSign('transaction')
  }), 2, 500);
  return res.data;
}

// Create transaction
async function createTransaction({ refId, sku, targetId, zoneId, testing = false }) {
  const { username } = getCredentials();
  const payload = {
    username,
    buyer_sku_code: sku,
    customer_no: zoneId ? `${targetId}@${zoneId}` : targetId,
    ref_id: refId,
    sign: makeTrxSign(refId)
  };
  if (testing) payload.testing = true;

  const res = await client.post('/transaction', payload);
  return res.data.data;
}

// Check transaction status
async function checkTransaction(refId) {
  const { username } = getCredentials();
  const res = await withRetry(() => client.post('/transaction', {
    commands: 'inq-pasca',
    username,
    ref_id: refId,
    sign: makeTrxSign(refId)
  }));
  return res.data.data;
}

// Check deposit balance
async function checkBalance() {
  const { username } = getCredentials();
  const res = await withRetry(() => client.post('/cek-saldo', {
    cmd: 'deposit',
    username,
    sign: makeSign('transaction')
  }));
  return res.data;
}

// Sync products from Digiflazz to database
async function syncProducts() {
  console.log('[Digiflazz] Starting product sync...');
  const products = await getPriceList('prepaid');
  let synced = 0, errors = 0;

  // Batch upsert untuk performa lebih baik
  const BATCH_SIZE = 50;
  for (let i = 0; i < products.length; i += BATCH_SIZE) {
    const batch = products.slice(i, i + BATCH_SIZE);

    for (const p of batch) {
      try {
        let categoryId = null;
        const { data: cat } = await supabaseAdmin
          .from('categories')
          .select('id')
          .eq('name', p.category)
          .eq('provider', 'digiflazz')
          .single();

        if (cat) {
          categoryId = cat.id;
        } else {
          const slug = p.category.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
          const { data: newCat } = await supabaseAdmin
            .from('categories')
            .insert({
              name: p.category,
              slug: `${slug}-${Date.now()}`,
              provider: 'digiflazz',
              is_active: true
            })
            .select('id')
            .single();
          if (newCat) categoryId = newCat.id;
        }

        const sellPrice = await calculateSellPrice(p.price, categoryId);

        await supabaseAdmin.from('products').upsert({
          category_id: categoryId,
          provider: 'digiflazz',
          provider_sku: p.buyer_sku_code,
          name: p.product_name,
          base_price: p.price,
          sell_price: sellPrice,
          buyer_product_status: p.buyer_product_status,
          seller_product_status: p.seller_product_status,
          stock: p.stock || 'available',
          game_code: p.game_code || null,
          game_name: p.game_name || null,
          check_nickname: p.check_nickname || false,
          last_synced_at: new Date().toISOString()
        }, { onConflict: 'provider,provider_sku' });

        synced++;
      } catch (e) {
        errors++;
        console.error('[Digiflazz] sync product error:', p.buyer_sku_code, e.message);
      }
    }
  }

  console.log(`[Digiflazz] Sync complete: ${synced} synced, ${errors} errors`);
  return { synced, errors, total: products.length };
}

// Calculate sell price with markup
async function calculateSellPrice(basePrice, categoryId = null) {
  try {
    const { data: globalMarkup } = await supabaseAdmin
      .from('site_settings')
      .select('key, value')
      .in('key', ['global_markup_type', 'global_markup_value']);

    let markupType = 'percent';
    let markupValue = 5;

    if (globalMarkup) {
      globalMarkup.forEach(s => {
        if (s.key === 'global_markup_type') markupType = s.value;
        if (s.key === 'global_markup_value') markupValue = parseFloat(s.value) || 5;
      });
    }

    // Category-specific markup overrides global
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
    return Math.ceil(basePrice * 1.05);
  }
}

module.exports = {
  getPriceList,
  checkNickname,
  createTransaction,
  checkTransaction,
  checkBalance,
  syncProducts,
  calculateSellPrice,
  verifyWebhook
};
