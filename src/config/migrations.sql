-- ============================================================
-- MIGRATION: Tambahan fitur baru
-- Jalankan di Supabase SQL Editor setelah schema.sql
-- ============================================================

-- Tabel refund_logs (jika belum ada)
CREATE TABLE IF NOT EXISTS public.refund_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  amount DECIMAL(15,2) NOT NULL,
  reason TEXT,
  status TEXT DEFAULT 'completed',
  processed_by TEXT DEFAULT 'auto',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Index untuk performance
CREATE INDEX IF NOT EXISTS idx_refund_logs_order ON public.refund_logs(order_id);
CREATE INDEX IF NOT EXISTS idx_refund_logs_user ON public.refund_logs(user_id);

-- Kolom refunded di orders (jika belum ada)
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS refunded BOOLEAN DEFAULT FALSE;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS is_balance_used BOOLEAN DEFAULT FALSE;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS amount_paid DECIMAL(15,2);

-- Index recent orders (untuk live ticker)
CREATE INDEX IF NOT EXISTS idx_orders_recent ON public.orders(created_at DESC, status);

-- Settings default untuk fitur baru
INSERT INTO public.site_settings (key, value, label, setting_group) VALUES
  ('auto_refund', 'true', 'Aktifkan auto refund jika order gagal', 'system'),
  ('auto_refund_digiflazz', 'true', 'Auto refund untuk order Digiflazz yang gagal', 'system'),
  ('auto_refund_buzzerpanel', 'true', 'Auto refund untuk order BuzzerPanel yang gagal', 'system'),
  ('telegram_notify_new_order', 'true', 'Notif Telegram untuk order baru', 'telegram'),
  ('telegram_notify_deposit', 'true', 'Notif Telegram untuk deposit berhasil', 'telegram'),
  ('telegram_notify_new_member', 'true', 'Notif Telegram untuk member baru', 'telegram'),
  ('telegram_notify_refund', 'true', 'Notif Telegram untuk refund', 'telegram'),
  ('digiflazz_low_balance_threshold', '100000', 'Alert jika saldo Digiflazz di bawah nilai ini', 'system'),
  ('google_login_enabled', 'true', 'Aktifkan login dengan Google', 'auth')
ON CONFLICT (key) DO NOTHING;

-- Enable RLS policies untuk refund_logs
ALTER TABLE public.refund_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admin can view all refund logs"
  ON public.refund_logs FOR SELECT
  USING (auth.uid() IN (SELECT id FROM public.users WHERE role IN ('admin', 'superadmin')));

CREATE POLICY "Users can view own refund logs"
  ON public.refund_logs FOR SELECT
  USING (auth.uid() = user_id);

-- ============================================================
-- MIGRATION v2: Fixes & Performance
-- ============================================================

-- Index untuk order lookup yang sering dipakai
CREATE INDEX IF NOT EXISTS idx_orders_user_id ON public.orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON public.orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_payment_status ON public.orders(payment_status);
CREATE INDEX IF NOT EXISTS idx_orders_tripay_ref ON public.orders(tripay_merchant_ref);
CREATE INDEX IF NOT EXISTS idx_orders_order_number ON public.orders(order_number);
CREATE INDEX IF NOT EXISTS idx_orders_provider_trx ON public.orders(provider_trx_id);
CREATE INDEX IF NOT EXISTS idx_orders_expired_at ON public.orders(expired_at) WHERE status = 'waiting_payment';

-- Index untuk products
CREATE INDEX IF NOT EXISTS idx_products_category ON public.products(category_id);
CREATE INDEX IF NOT EXISTS idx_products_provider ON public.products(provider);
CREATE INDEX IF NOT EXISTS idx_products_active ON public.products(is_active, buyer_product_status);

-- Index untuk balance_logs
CREATE INDEX IF NOT EXISTS idx_balance_logs_user ON public.balance_logs(user_id);

-- Index untuk deposits
CREATE INDEX IF NOT EXISTS idx_deposits_user ON public.deposits(user_id);
CREATE INDEX IF NOT EXISTS idx_deposits_tripay_ref ON public.deposits(tripay_merchant_ref);

-- Index untuk payment_logs (idempotency)
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_logs_unique ON public.payment_logs(reference_id, provider, status);

-- Kolom processed_at di payment_logs
ALTER TABLE public.payment_logs ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ;

-- Kolom updated_at di user_balance
ALTER TABLE public.user_balance ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- Trigger update updated_at otomatis di tabel users
CREATE OR REPLACE FUNCTION public.handle_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER set_updated_at_users
  BEFORE UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TRIGGER set_updated_at_products
  BEFORE UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TRIGGER set_updated_at_categories
  BEFORE UPDATE ON public.categories
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- Setting tambahan
INSERT INTO public.site_settings (key, value, label, setting_group) VALUES
  ('usd_to_idr_rate', '16000', 'Kurs USD ke IDR untuk BuzzerPanel', 'system')
ON CONFLICT (key) DO NOTHING;
