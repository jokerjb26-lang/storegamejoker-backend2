-- ============================================================
-- STOREGAME JOKER - COMPLETE DATABASE SCHEMA
-- Run this in Supabase SQL Editor
-- ============================================================

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ============================================================
-- TABLE: users (extends Supabase auth.users)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT UNIQUE NOT NULL,
  full_name TEXT,
  phone TEXT,
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin', 'superadmin')),
  is_active BOOLEAN DEFAULT TRUE,
  email_verified BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- TABLE: user_balance
-- ============================================================
CREATE TABLE IF NOT EXISTS public.user_balance (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  balance DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  total_deposit DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  total_spent DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id)
);

-- ============================================================
-- TABLE: categories
-- ============================================================
CREATE TABLE IF NOT EXISTS public.categories (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  icon_url TEXT,
  banner_url TEXT,
  description TEXT,
  provider TEXT NOT NULL DEFAULT 'digiflazz' CHECK (provider IN ('digiflazz', 'buzzerpanel')),
  sort_order INTEGER DEFAULT 0,
  is_active BOOLEAN DEFAULT TRUE,
  markup_type TEXT DEFAULT 'percent' CHECK (markup_type IN ('percent', 'nominal')),
  markup_value DECIMAL(10,2) DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- TABLE: products
-- ============================================================
CREATE TABLE IF NOT EXISTS public.products (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  provider TEXT NOT NULL DEFAULT 'digiflazz' CHECK (provider IN ('digiflazz', 'buzzerpanel')),
  provider_sku TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  base_price DECIMAL(15,2) NOT NULL DEFAULT 0,
  sell_price DECIMAL(15,2) NOT NULL DEFAULT 0,
  markup_type TEXT DEFAULT 'percent' CHECK (markup_type IN ('percent', 'nominal', 'none')),
  markup_value DECIMAL(10,2) DEFAULT 0,
  buyer_product_status BOOLEAN DEFAULT TRUE,
  seller_product_status BOOLEAN DEFAULT TRUE,
  is_active BOOLEAN DEFAULT TRUE,
  stock TEXT DEFAULT 'available',
  game_code TEXT,
  game_name TEXT,
  check_nickname BOOLEAN DEFAULT FALSE,
  notes TEXT,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(provider, provider_sku)
);

-- ============================================================
-- TABLE: orders
-- ============================================================
CREATE TABLE IF NOT EXISTS public.orders (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  order_number TEXT UNIQUE NOT NULL,
  user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  provider TEXT NOT NULL,
  provider_sku TEXT NOT NULL,
  provider_trx_id TEXT,
  
  -- Game/Service data
  target_id TEXT NOT NULL,
  zone_id TEXT,
  target_nickname TEXT,
  
  -- Pricing
  base_price DECIMAL(15,2) NOT NULL,
  sell_price DECIMAL(15,2) NOT NULL,
  
  -- Payment
  payment_method TEXT,
  payment_channel TEXT,
  tripay_reference TEXT,
  tripay_merchant_ref TEXT,
  payment_url TEXT,
  qr_string TEXT,
  pay_code TEXT,
  amount_paid DECIMAL(15,2),
  
  -- Status
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'waiting_payment', 'paid', 'processing', 
    'success', 'failed', 'refunded', 'cancelled'
  )),
  payment_status TEXT DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'paid', 'expired', 'failed')),
  provider_status TEXT,
  provider_message TEXT,
  
  -- Timestamps
  expired_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  processed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),

  -- Contact
  customer_name TEXT,
  customer_email TEXT,
  customer_phone TEXT,
  
  -- Flags
  is_balance_used BOOLEAN DEFAULT FALSE,
  refunded BOOLEAN DEFAULT FALSE,
  notes TEXT
);

-- ============================================================
-- TABLE: deposits
-- ============================================================
CREATE TABLE IF NOT EXISTS public.deposits (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  deposit_number TEXT UNIQUE NOT NULL,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  amount DECIMAL(15,2) NOT NULL,
  payment_method TEXT NOT NULL,
  payment_channel TEXT,
  tripay_reference TEXT,
  tripay_merchant_ref TEXT,
  payment_url TEXT,
  qr_string TEXT,
  pay_code TEXT,
  status TEXT DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'expired', 'failed', 'cancelled')),
  expired_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- TABLE: balance_logs
-- ============================================================
CREATE TABLE IF NOT EXISTS public.balance_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('deposit', 'debit', 'credit', 'refund')),
  amount DECIMAL(15,2) NOT NULL,
  balance_before DECIMAL(15,2) NOT NULL,
  balance_after DECIMAL(15,2) NOT NULL,
  reference_id TEXT,
  reference_type TEXT,
  description TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- TABLE: payment_logs
-- ============================================================
CREATE TABLE IF NOT EXISTS public.payment_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  reference_id TEXT,
  reference_type TEXT CHECK (reference_type IN ('order', 'deposit')),
  provider TEXT NOT NULL,
  event_type TEXT,
  payload JSONB,
  status TEXT,
  processed BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- TABLE: provider_logs (Digiflazz & BuzzerPanel logs)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.provider_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  provider TEXT NOT NULL,
  action TEXT NOT NULL,
  request_payload JSONB,
  response_payload JSONB,
  status TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- TABLE: refund_logs
-- ============================================================
CREATE TABLE IF NOT EXISTS public.refund_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  amount DECIMAL(15,2) NOT NULL,
  reason TEXT,
  status TEXT DEFAULT 'completed',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- TABLE: banners
-- ============================================================
CREATE TABLE IF NOT EXISTS public.banners (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  title TEXT NOT NULL,
  image_url TEXT NOT NULL,
  link TEXT,
  sort_order INTEGER DEFAULT 0,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- TABLE: site_settings
-- ============================================================
CREATE TABLE IF NOT EXISTS public.site_settings (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  key TEXT UNIQUE NOT NULL,
  value TEXT,
  type TEXT DEFAULT 'text',
  setting_setting_group TEXT DEFAULT 'general',
  label TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- TABLE: markup_rules
-- ============================================================
CREATE TABLE IF NOT EXISTS public.markup_rules (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('global', 'category', 'product')),
  target_id UUID,
  markup_type TEXT NOT NULL DEFAULT 'percent' CHECK (markup_type IN ('percent', 'nominal')),
  markup_value DECIMAL(10,2) NOT NULL DEFAULT 0,
  priority INTEGER DEFAULT 0,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- INDEXES
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_orders_user_id ON public.orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON public.orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_order_number ON public.orders(order_number);
CREATE INDEX IF NOT EXISTS idx_orders_tripay_ref ON public.orders(tripay_reference);
CREATE INDEX IF NOT EXISTS idx_deposits_user_id ON public.deposits(user_id);
CREATE INDEX IF NOT EXISTS idx_deposits_tripay_ref ON public.deposits(tripay_reference);
CREATE INDEX IF NOT EXISTS idx_balance_logs_user_id ON public.balance_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_products_category_id ON public.products(category_id);
CREATE INDEX IF NOT EXISTS idx_products_provider_sku ON public.products(provider, provider_sku);
CREATE INDEX IF NOT EXISTS idx_payment_logs_reference ON public.payment_logs(reference_id, reference_type);

-- ============================================================
-- FUNCTIONS & TRIGGERS
-- ============================================================

-- Auto-update updated_at
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE OR REPLACE TRIGGER trg_products_updated_at
  BEFORE UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE OR REPLACE TRIGGER trg_orders_updated_at
  BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE OR REPLACE TRIGGER trg_deposits_updated_at
  BEFORE UPDATE ON public.deposits
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Auto-create user_balance when new user created
CREATE OR REPLACE FUNCTION create_user_balance()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.user_balance(user_id, balance) VALUES (NEW.id, 0.00)
  ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE TRIGGER trg_create_user_balance
  AFTER INSERT ON public.users
  FOR EACH ROW EXECUTE FUNCTION create_user_balance();

-- Handle new auth user
CREATE OR REPLACE FUNCTION handle_new_auth_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.users(id, email, full_name, avatar_url)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'name', ''),
    NEW.raw_user_meta_data->>'avatar_url'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE TRIGGER trg_new_auth_user
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION handle_new_auth_user();

-- ============================================================
-- ROW LEVEL SECURITY (RLS)
-- ============================================================
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_balance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deposits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.balance_logs ENABLE ROW LEVEL SECURITY;

-- Users policies
CREATE POLICY "Users can view own profile" ON public.users
  FOR SELECT USING (auth.uid() = id);
CREATE POLICY "Users can update own profile" ON public.users
  FOR UPDATE USING (auth.uid() = id);

-- Balance policies
CREATE POLICY "Users can view own balance" ON public.user_balance
  FOR SELECT USING (auth.uid() = user_id);

-- Orders policies
CREATE POLICY "Users can view own orders" ON public.orders
  FOR SELECT USING (auth.uid() = user_id OR user_id IS NULL);
CREATE POLICY "Anyone can create orders" ON public.orders
  FOR INSERT WITH CHECK (true);

-- Deposits policies
CREATE POLICY "Users can view own deposits" ON public.deposits
  FOR SELECT USING (auth.uid() = user_id);

-- Balance logs policies
CREATE POLICY "Users can view own balance logs" ON public.balance_logs
  FOR SELECT USING (auth.uid() = user_id);

-- Public read for products, categories, banners
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.banners ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can view active products" ON public.products
  FOR SELECT USING (is_active = TRUE);
CREATE POLICY "Anyone can view active categories" ON public.categories
  FOR SELECT USING (is_active = TRUE);
CREATE POLICY "Anyone can view active banners" ON public.banners
  FOR SELECT USING (is_active = TRUE);

-- ============================================================
-- DEFAULT SETTINGS
-- ============================================================
INSERT INTO public.site_settings (((key, value, type, setting_group, label))) VALUES
  ('site_name', 'StoreGame Joker', 'text', 'general', 'Nama Website'),
  ('site_description', 'Top Up Game & Social Media Murah Tercepat', 'text', 'general', 'Deskripsi'),
  ('site_logo', '', 'url', 'general', 'Logo URL'),
  ('whatsapp_number', '6281234567890', 'text', 'contact', 'Nomor WhatsApp'),
  ('email_support', 'support@storegamejoker.my.id', 'email', 'contact', 'Email Support'),
  ('min_deposit', '10000', 'number', 'payment', 'Minimum Deposit'),
  ('max_deposit', '10000000', 'number', 'payment', 'Maksimum Deposit'),
  ('global_markup_type', 'percent', 'text', 'markup', 'Tipe Markup Global'),
  ('global_markup_value', '5', 'number', 'markup', 'Nilai Markup Global'),
  ('maintenance_mode', 'false', 'boolean', 'system', 'Mode Maintenance'),
  ('auto_refund', 'true', 'boolean', 'system', 'Auto Refund')
ON CONFLICT (key) DO NOTHING;