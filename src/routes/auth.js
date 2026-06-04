const express = require('express');
const router = express.Router();
const { createClient } = require('@supabase/supabase-js');
const { supabaseAdmin } = require('../config/supabase');
const { authenticate, invalidateUserCache } = require('../middleware/auth');
const telegram = require('../services/telegram');
const { isValidEmail, sanitizeString } = require('../utils/helpers');

// Reusable Supabase anon client (jangan buat setiap request)
let _anonClient = null;
function getAnonClient() {
  if (!_anonClient) {
    _anonClient = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY);
  }
  return _anonClient;
}

// POST /api/auth/register
router.post('/register', async (req, res) => {
  try {
    const { email, password, fullName, phone } = req.body;

    // Validasi input
    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Email dan password wajib diisi' });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ success: false, message: 'Format email tidak valid' });
    }
    if (password.length < 8) {
      return res.status(400).json({ success: false, message: 'Password minimal 8 karakter' });
    }
    if (fullName && fullName.trim().length > 100) {
      return res.status(400).json({ success: false, message: 'Nama terlalu panjang' });
    }

    const cleanEmail = email.toLowerCase().trim();
    const cleanName = sanitizeString(fullName || '', 100);
    const cleanPhone = sanitizeString(phone || '', 20);

    const { data, error } = await supabaseAdmin.auth.admin.createUser({
      email: cleanEmail,
      password,
      email_confirm: false,
      user_metadata: { full_name: cleanName, phone: cleanPhone }
    });

    if (error) {
      // Jangan expose detail error Supabase ke user
      if (error.message?.includes('already registered') || error.message?.includes('already exists')) {
        return res.status(409).json({ success: false, message: 'Email sudah terdaftar' });
      }
      return res.status(400).json({ success: false, message: 'Gagal membuat akun, coba lagi' });
    }

    const profile = {
      id: data.user.id,
      email: cleanEmail,
      full_name: cleanName,
      phone: cleanPhone,
      role: 'member',
      is_active: true
    };

    const { error: profileError } = await supabaseAdmin
      .from('users')
      .upsert(profile, { onConflict: 'id' });

    if (profileError) {
      console.error('[Auth] Profile upsert error:', profileError.message);
    }

    // Initialize balance
    await supabaseAdmin.from('user_balance').upsert({
      user_id: data.user.id,
      balance: 0,
      total_deposit: 0,
      total_spent: 0
    }, { onConflict: 'user_id' });

    // Telegram notify (non-blocking)
    telegram.notifyNewMember(profile).catch(e => console.warn('[Auth] telegram notify error:', e.message));

    res.status(201).json({
      success: true,
      message: 'Akun berhasil dibuat. Silakan cek email untuk verifikasi.'
    });
  } catch (err) {
    console.error('[Auth] register error:', err.message);
    res.status(500).json({ success: false, message: 'Terjadi kesalahan server' });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Email dan password wajib diisi' });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ success: false, message: 'Format email tidak valid' });
    }

    const client = getAnonClient();
    const { data, error } = await client.auth.signInWithPassword({
      email: email.toLowerCase().trim(),
      password
    });

    if (error) {
      // Generic error message untuk keamanan (jangan bedain email/password salah)
      return res.status(401).json({ success: false, message: 'Email atau password salah' });
    }

    const { data: profile, error: profileError } = await supabaseAdmin
      .from('users')
      .select('id, email, full_name, phone, avatar_url, role, is_active')
      .eq('id', data.user.id)
      .single();

    if (profileError || !profile) {
      return res.status(500).json({ success: false, message: 'Gagal memuat profil' });
    }

    if (!profile.is_active) {
      return res.status(403).json({ success: false, message: 'Akun dinonaktifkan. Hubungi admin.' });
    }

    const { data: balance } = await supabaseAdmin
      .from('user_balance')
      .select('balance')
      .eq('user_id', data.user.id)
      .single();

    res.json({
      success: true,
      data: {
        user: { ...profile, balance: parseFloat(balance?.balance || 0) },
        session: data.session
      }
    });
  } catch (err) {
    console.error('[Auth] login error:', err.message);
    res.status(500).json({ success: false, message: 'Terjadi kesalahan server' });
  }
});

// POST /api/auth/google - Handle Google OAuth callback
router.post('/google', async (req, res) => {
  try {
    const { idToken } = req.body;
    if (!idToken) {
      return res.status(400).json({ success: false, message: 'ID Token Google diperlukan' });
    }

    const client = getAnonClient();
    const { data, error } = await client.auth.signInWithIdToken({
      provider: 'google',
      token: idToken
    });

    if (error || !data?.user) {
      return res.status(401).json({ success: false, message: 'Google login gagal' });
    }

    const user = data.user;
    const googleMeta = user.user_metadata || {};

    const profileData = {
      id: user.id,
      email: user.email,
      full_name: sanitizeString(googleMeta.full_name || googleMeta.name || '', 100),
      avatar_url: googleMeta.avatar_url || googleMeta.picture || '',
      role: 'member',
      is_active: true,
      email_verified: true
    };

    const { data: existingUser } = await supabaseAdmin
      .from('users')
      .select('id')
      .eq('id', user.id)
      .single();

    const isNewUser = !existingUser;

    await supabaseAdmin.from('users').upsert(profileData, { onConflict: 'id' });
    await supabaseAdmin.from('user_balance').upsert({
      user_id: user.id, balance: 0, total_deposit: 0, total_spent: 0
    }, { onConflict: 'user_id' });

    if (isNewUser) {
      telegram.notifyNewMember(profileData).catch(() => {});
    }

    const [{ data: balance }, { data: profile }] = await Promise.all([
      supabaseAdmin.from('user_balance').select('balance').eq('user_id', user.id).single(),
      supabaseAdmin.from('users').select('id, email, full_name, avatar_url, role, is_active').eq('id', user.id).single()
    ]);

    res.json({
      success: true,
      data: {
        user: { ...profile, balance: parseFloat(balance?.balance || 0) },
        session: data.session,
        isNewUser
      }
    });
  } catch (err) {
    console.error('[Auth] Google login error:', err.message);
    res.status(500).json({ success: false, message: 'Terjadi kesalahan server' });
  }
});

// GET /api/auth/google/url - Get Google OAuth URL
router.get('/google/url', (req, res) => {
  try {
    const client = getAnonClient();
    const redirectTo = req.query.redirect
      ? `${process.env.FRONTEND_URL}/auth/callback`
      : `${process.env.FRONTEND_URL}/auth/callback`;

    // Validate redirect is same domain
    client.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo,
        queryParams: { access_type: 'offline', prompt: 'consent' }
      }
    }).then(({ data, error }) => {
      if (error || !data?.url) {
        return res.status(500).json({ success: false, message: 'Gagal membuat URL Google' });
      }
      res.json({ success: true, url: data.url });
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Terjadi kesalahan server' });
  }
});

// POST /api/auth/logout
router.post('/logout', authenticate, async (req, res) => {
  // Invalidate token cache untuk user ini
  invalidateUserCache(req.user.id);
  res.json({ success: true, message: 'Logout berhasil' });
});

// GET /api/auth/me
router.get('/me', authenticate, async (req, res) => {
  try {
    const { data: balance } = await supabaseAdmin
      .from('user_balance')
      .select('balance')
      .eq('user_id', req.user.id)
      .single();

    res.json({
      success: true,
      data: { ...req.user, balance: parseFloat(balance?.balance || 0) }
    });
  } catch (err) {
    console.error('[Auth] me error:', err.message);
    res.status(500).json({ success: false, message: 'Gagal memuat profil' });
  }
});

// PUT /api/auth/profile
router.put('/profile', authenticate, async (req, res) => {
  try {
    const { fullName, phone } = req.body;
    const updates = { updated_at: new Date().toISOString() };

    if (fullName !== undefined) {
      if (fullName.trim().length > 100) {
        return res.status(400).json({ success: false, message: 'Nama terlalu panjang' });
      }
      updates.full_name = sanitizeString(fullName, 100);
    }
    if (phone !== undefined) {
      updates.phone = sanitizeString(phone, 20);
    }

    const { data, error } = await supabaseAdmin
      .from('users')
      .update(updates)
      .eq('id', req.user.id)
      .select('id, email, full_name, phone, avatar_url, role')
      .single();

    if (error) throw error;

    // Invalidate cache agar perubahan langsung terdeteksi
    invalidateUserCache(req.user.id);

    res.json({ success: true, data });
  } catch (err) {
    console.error('[Auth] profile update error:', err.message);
    res.status(500).json({ success: false, message: 'Gagal memperbarui profil' });
  }
});

// POST /api/auth/forgot-password
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ success: false, message: 'Email wajib diisi' });
    if (!isValidEmail(email)) return res.status(400).json({ success: false, message: 'Format email tidak valid' });

    const client = getAnonClient();
    // Selalu return sukses untuk mencegah email enumeration attack
    await client.auth.resetPasswordForEmail(email.toLowerCase().trim(), {
      redirectTo: `${process.env.FRONTEND_URL}/reset-password`
    }).catch(e => console.warn('[Auth] resetPassword error (silent):', e.message));

    res.json({ success: true, message: 'Jika email terdaftar, link reset password akan dikirim.' });
  } catch (err) {
    console.error('[Auth] forgot-password error:', err.message);
    res.status(500).json({ success: false, message: 'Terjadi kesalahan server' });
  }
});

// POST /api/auth/refresh — Refresh JWT access token pakai refresh_token
router.post('/refresh', async (req, res) => {
  try {
    const { refresh_token } = req.body;
    if (!refresh_token) {
      return res.status(400).json({ success: false, message: 'refresh_token wajib diisi' });
    }

    const client = getAnonClient();
    const { data, error } = await client.auth.refreshSession({ refresh_token });

    if (error || !data?.session) {
      return res.status(401).json({ success: false, message: 'Refresh token tidak valid atau sudah expired' });
    }

    res.json({
      success: true,
      data: {
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        expires_in: data.session.expires_in || 3600,
        token_type: 'Bearer'
      }
    });
  } catch (err) {
    console.error('[Auth] refresh error:', err.message);
    res.status(500).json({ success: false, message: 'Gagal refresh token' });
  }
});

module.exports = router;
