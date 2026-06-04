-- ============================================================
-- MIGRATION v3: Fitur baru - Voucher, Admin Log, Testimoni, Omzet, IP Whitelist
-- Jalankan di Supabase SQL Editor setelah migrations.sql
-- ============================================================

-- ============================================================
-- TABLE: vouchers (kode promo)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.vouchers (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  code TEXT UNIQUE NOT NULL,
  type TEXT NOT NULL DEFAULT 'percent' CHECK (type IN ('percent', 'nominal')),
  value DECIMAL(15,2) NOT NULL DEFAULT 0,
  min_order DECIMAL(15,2) DEFAULT 0,
  max_discount DECIMAL(15,2),
  quota INTEGER DEFAULT NULL,           -- NULL = unlimited
  used_count INTEGER NOT NULL DEFAULT 0,
  valid_from TIMESTAMPTZ DEFAULT NOW(),
  valid_until TIMESTAMPTZ,
  is_active BOOLEAN DEFAULT TRUE,
  description TEXT,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vouchers_code ON public.vouchers(code);
CREATE INDEX IF NOT EXISTS idx_vouchers_active ON public.vouchers(is_active, valid_until);

-- ============================================================
-- TABLE: voucher_uses (log pemakaian voucher per user/order)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.voucher_uses (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  voucher_id UUID NOT NULL REFERENCES public.vouchers(id) ON DELETE CASCADE,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  discount_amount DECIMAL(15,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_voucher_uses_voucher ON public.voucher_uses(voucher_id);
CREATE INDEX IF NOT EXISTS idx_voucher_uses_user ON public.voucher_uses(user_id);

-- Tambah kolom voucher ke orders
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS voucher_id UUID REFERENCES public.vouchers(id) ON DELETE SET NULL;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS voucher_code TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS discount_amount DECIMAL(15,2) DEFAULT 0;

-- ============================================================
-- TABLE: admin_activity_logs
-- ============================================================
CREATE TABLE IF NOT EXISTS public.admin_activity_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  admin_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  admin_email TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,         -- 'user', 'order', 'product', 'category', 'setting', 'voucher'
  target_id TEXT,
  detail JSONB,
  ip_address TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_logs_admin ON public.admin_activity_logs(admin_id);
CREATE INDEX IF NOT EXISTS idx_admin_logs_created ON public.admin_activity_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_logs_action ON public.admin_activity_logs(action);

ALTER TABLE public.admin_activity_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Only admin can view activity logs" ON public.admin_activity_logs
  FOR SELECT USING (
    auth.uid() IN (SELECT id FROM public.users WHERE role IN ('admin','superadmin'))
  );

-- ============================================================
-- TABLE: testimonials
-- ============================================================
CREATE TABLE IF NOT EXISTS public.testimonials (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  avatar_url TEXT,
  rating INTEGER NOT NULL DEFAULT 5 CHECK (rating BETWEEN 1 AND 5),
  message TEXT NOT NULL,
  product_name TEXT,
  is_active BOOLEAN DEFAULT TRUE,
  sort_order INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_testimonials_active ON public.testimonials(is_active, sort_order);

ALTER TABLE public.testimonials ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Anyone can view active testimonials" ON public.testimonials
  FOR SELECT USING (is_active = TRUE);

-- ============================================================
-- Tambahan settings
-- ============================================================
INSERT INTO public.site_settings ((((key, value, type, setting_group, label)))) VALUES
  ('tripay_webhook_ips', '103.150.191.57,103.150.191.58,103.150.191.59', 'text', 'security', 'IP Whitelist Webhook Tripay'),
  ('csrf_enabled', 'true', 'boolean', 'security', 'Aktifkan CSRF Protection'),
  ('jwt_expiry_seconds', '3600', 'number', 'auth', 'Durasi Token (detik)'),
  ('landing_hero_title', 'Top Up Game Tercepat & Termurah', 'text', 'landing', 'Judul Hero Landing'),
  ('landing_hero_subtitle', 'Ribuan produk tersedia, proses otomatis 24/7', 'text', 'landing', 'Subtitle Hero Landing'),
  ('landing_stats_orders', '50000', 'number', 'landing', 'Total Order (ditampilkan)'),
  ('landing_stats_products', '500', 'number', 'landing', 'Total Produk (ditampilkan)'),
  ('landing_stats_members', '10000', 'number', 'landing', 'Total Member (ditampilkan)')
ON CONFLICT (key) DO NOTHING;

-- Sample testimonials
INSERT INTO public.testimonials (name, rating, message, product_name, sort_order) VALUES
  ('Rizky A.', 5, 'Top up Mobile Legends cepet banget, gak sampai 1 menit langsung masuk. Recommended!', 'Mobile Legends Diamond', 1),
  ('Sinta D.', 5, 'Udah langganan di sini, harga paling murah dibanding tempat lain. Mantap!', 'Free Fire Diamond', 2),
  ('Budi S.', 5, 'CS responsif, waktu ada masalah langsung dibantu. Top lah pokoknya.', 'PUBG UC', 3),
  ('Ayu R.', 4, 'Proses cepat, harga terjangkau. Bakal balik lagi buat top up.', 'Genshin Impact Genesis Crystal', 4)
ON CONFLICT DO NOTHING;

