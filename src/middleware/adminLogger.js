const { supabaseAdmin } = require('../config/supabase');

// Middleware factory: log aksi admin ke tabel admin_activity_logs
function logAdminAction(action, targetType = null) {
  return async (req, res, next) => {
    // Simpan original json/send
    const originalJson = res.json.bind(res);

    res.json = function (data) {
      // Hanya log jika request berhasil (2xx)
      if (res.statusCode >= 200 && res.statusCode < 300 && req.user) {
        const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim()
          || req.socket?.remoteAddress
          || 'unknown';

        const targetId = req.params?.id || req.params?.userId || null;
        const detail = buildDetail(req, data);

        supabaseAdmin.from('admin_activity_logs').insert({
          admin_id: req.user.id,
          admin_email: req.user.email,
          action,
          target_type: targetType,
          target_id: targetId ? String(targetId) : null,
          detail,
          ip_address: ip
        }).then(() => {}).catch(err =>
          console.error('[AdminLogger] insert error:', err.message)
        );
      }
      return originalJson(data);
    };

    next();
  };
}

function buildDetail(req, responseData) {
  const detail = {};
  if (req.body && Object.keys(req.body).length > 0) {
    // Jangan log password/token
    const sanitized = { ...req.body };
    delete sanitized.password;
    delete sanitized.token;
    delete sanitized.access_token;
    if (Object.keys(sanitized).length > 0) detail.body = sanitized;
  }
  if (responseData?.data?.id) detail.result_id = responseData.data.id;
  if (responseData?.message) detail.message = responseData.message;
  return Object.keys(detail).length > 0 ? detail : null;
}

// Helper: log manual (untuk kasus yang tidak bisa pakai middleware)
async function logAction(adminUser, action, targetType, targetId, detail, ip) {
  try {
    if (!adminUser?.id) return;
    await supabaseAdmin.from('admin_activity_logs').insert({
      admin_id: adminUser.id,
      admin_email: adminUser.email,
      action,
      target_type: targetType || null,
      target_id: targetId ? String(targetId) : null,
      detail: detail || null,
      ip_address: ip || 'unknown'
    });
  } catch (err) {
    console.error('[AdminLogger] logAction error:', err.message);
  }
}

module.exports = { logAdminAction, logAction };
