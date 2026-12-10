-- Blaze Print: Phase 1 Multi-Tenant Schema & Row-Level Security
-- Enforces strict tenant isolation and role authorization via app_metadata + shop_memberships.

create extension if not exists "pgcrypto";

-- 1. Shops
create table if not exists public.shops (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  logo_url text,
  description text,
  welcome_title text not null default 'Welcome!',
  welcome_message text not null default 'Upload your documents and get your prints in minutes.',
  phone text,
  email text,
  address text,
  operating_hours text default '9:00 AM - 9:00 PM',
  status text not null default 'active' check (status in ('active', 'suspended')),
  currency text not null default 'INR',
  timezone text not null default 'Asia/Kolkata',
  primary_color text not null default '#2457E6',
  secondary_color text not null default '#FFC928',
  upi_id text,
  upi_payee_name text,
  custom_qr_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Profiles (synced with auth.users; role checked via app_metadata / profiles)
create table if not exists public.profiles (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid not null unique references auth.users(id) on delete cascade,
  full_name text not null,
  email text not null unique,
  role text not null default 'shop_admin' check (role in ('master_admin', 'shop_admin')),
  created_at timestamptz not null default now()
);

-- 3. Shop Memberships (tenant ownership)
create table if not exists public.shop_memberships (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  membership_role text not null default 'owner' check (membership_role in ('owner', 'manager')),
  status text not null default 'active' check (status in ('active', 'revoked')),
  created_at timestamptz not null default now(),
  unique (shop_id, user_id)
);

-- 4. Shop Settings
create table if not exists public.shop_settings (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null unique references public.shops(id) on delete cascade,
  settings_json jsonb not null default '{}'::jsonb,
  default_print_mode text not null default 'automatic' check (default_print_mode in ('automatic', 'approval')),
  passport_print_mode text not null default 'manual' check (passport_print_mode in ('automatic', 'manual')),
  passport_paper_type text not null default 'Premium Glossy',
  passport_custom_paper text not null default '',
  maximum_file_size_mb integer not null default 50,
  maximum_files integer not null default 10,
  maximum_copies integer not null default 100,
  auto_delete_after_print boolean not null default true,
  retention_hours integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 5. Pricing Rules
create table if not exists public.pricing_rules (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  paper_size text not null check (paper_size in ('A4', 'A3', 'A5', 'Letter', 'Legal', 'PVC', '4x6')),
  print_type text not null check (print_type in ('bw', 'color', 'aadhaar_a4', 'aadhaar_pvc', 'passport_3', 'passport_6', 'passport_9')),
  sidedness text not null default 'single' check (sidedness in ('single', 'double')),
  price_paise integer not null check (price_paise >= 0),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (shop_id, paper_size, print_type, sidedness)
);

-- 6. Coupons (Free/Test prints & Monetary INR value)
create table if not exists public.coupons (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  code text not null,
  coupon_type text not null check (coupon_type in ('free', 'amount')),
  value_paise integer not null default 0 check (value_paise >= 0),
  active boolean not null default true,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  unique (shop_id, code)
);

-- 7. Orders
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete restrict,
  order_number text not null unique,
  customer_tracking_token_hash text not null unique,
  customer_reference text,
  subtotal_paise integer not null check (subtotal_paise >= 0),
  discount_paise integer not null default 0 check (discount_paise >= 0),
  tax_paise integer not null default 0 check (tax_paise >= 0),
  total_paise integer not null check (total_paise >= 0),
  payment_status text not null default 'pending' check (payment_status in ('pending', 'paid', 'failed', 'cancelled', 'expired', 'refund_pending', 'refunded')),
  order_status text not null default 'awaiting_payment' check (order_status in ('draft', 'awaiting_payment', 'payment_pending', 'paid', 'queued', 'processing', 'printing', 'partially_completed', 'completed', 'failed', 'cancelled', 'refund_pending', 'refunded')),
  print_mode text not null default 'automatic' check (print_mode in ('automatic', 'approval')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 8. Order Files
create table if not exists public.order_files (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  shop_id uuid not null references public.shops(id) on delete restrict,
  original_filename text not null,
  storage_path text not null,
  mime_type text not null,
  file_size bigint not null check (file_size > 0),
  page_count integer not null default 1 check (page_count >= 1),
  preview_storage_path text,
  conversion_status text not null default 'ready' check (conversion_status in ('pending', 'converting', 'ready', 'failed')),
  created_at timestamptz not null default now()
);

-- 9. Windows Devices & Printers
create table if not exists public.print_devices (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  device_name text not null,
  device_token_hash text not null unique,
  device_status text not null default 'offline' check (device_status in ('online', 'offline', 'paused')),
  last_seen_at timestamptz,
  application_version text,
  created_at timestamptz not null default now()
);

create table if not exists public.printers (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  device_id uuid not null references public.print_devices(id) on delete cascade,
  printer_name text not null,
  connection_type text not null default 'usb' check (connection_type in ('usb', 'wifi', 'lan')),
  printer_status text not null default 'ready' check (printer_status in ('ready', 'offline', 'error', 'out_of_paper')),
  default_printer boolean not null default false,
  created_at timestamptz not null default now()
);

-- 10. Print Jobs & Attempts
create table if not exists public.print_jobs (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete restrict,
  order_id uuid not null references public.orders(id) on delete cascade,
  order_file_id uuid not null references public.order_files(id) on delete cascade,
  assigned_device_id uuid references public.print_devices(id) on delete set null,
  printer_name text not null,
  job_status text not null default 'queued' check (job_status in ('queued', 'received', 'submitted_to_spooler', 'spooler_completed', 'completed_unverified', 'failed', 'cancelled')),
  print_settings_json jsonb not null,
  idempotency_key text not null unique,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.print_job_attempts (
  id uuid primary key default gen_random_uuid(),
  print_job_id uuid not null references public.print_jobs(id) on delete cascade,
  attempt_number integer not null,
  device_id uuid not null references public.print_devices(id) on delete cascade,
  result text not null check (result in ('submitted', 'spooler_ok', 'failed')),
  error_message text,
  submitted_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (print_job_id, attempt_number)
);

-- 11. Payments & Webhook Events
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete restrict,
  order_id uuid not null references public.orders(id) on delete cascade,
  provider text not null check (provider in ('razorpay_upi', 'coupon_bypass', 'sandbox')),
  provider_order_id text,
  provider_payment_id text unique,
  amount_paise integer not null check (amount_paise >= 0),
  currency text not null default 'INR',
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed', 'refunded')),
  verified_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.payment_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider_event_id text not null unique,
  event_type text not null,
  processing_status text not null default 'received' check (processing_status in ('received', 'processed', 'ignored', 'failed')),
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

-- 12. Audit Logs
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid references auth.users(id) on delete set null,
  shop_id uuid references public.shops(id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Performance Indexes
create index if not exists idx_orders_shop_created on public.orders(shop_id, created_at desc);
create index if not exists idx_print_jobs_shop_status on public.print_jobs(shop_id, job_status);
create index if not exists idx_order_files_order on public.order_files(order_id);
create index if not exists idx_memberships_user on public.shop_memberships(user_id, shop_id);

-- Helper: Check Master Admin using app_metadata (never user_metadata)
create or replace function public.is_master_admin()
returns boolean
language sql
stable
as $$
  select coalesce((auth.jwt() -> 'app_metadata' ->> 'role') = 'master_admin', false);
$$;

-- Helper: Check Tenant Membership
create or replace function public.is_shop_member(target_shop_id uuid)
returns boolean
language sql
stable
as $$
  select exists (
    select 1
    from public.shop_memberships m
    join public.profiles p on p.id = m.user_id
    where p.auth_user_id = (select auth.uid())
      and m.shop_id = target_shop_id
      and m.status = 'active'
  );
$$;

-- Enable RLS on all exposed tables
alter table public.shops enable row level security;
alter table public.profiles enable row level security;
alter table public.shop_memberships enable row level security;
alter table public.shop_settings enable row level security;
alter table public.pricing_rules enable row level security;
alter table public.coupons enable row level security;
alter table public.orders enable row level security;
alter table public.order_files enable row level security;
alter table public.print_devices enable row level security;
alter table public.printers enable row level security;
alter table public.print_jobs enable row level security;
alter table public.print_job_attempts enable row level security;
alter table public.payments enable row level security;
alter table public.payment_webhook_events enable row level security;
alter table public.audit_logs enable row level security;

-- Public read of active shop storefront metadata & pricing (no private customer data)
create policy "Public can view active shops"
  on public.shops for select
  to anon, authenticated
  using (status = 'active' or public.is_master_admin() or public.is_shop_member(id));

create policy "Master admin manages shops"
  on public.shops for all
  to authenticated
  using (public.is_master_admin())
  with check (public.is_master_admin());

create policy "Shop member updates own shop"
  on public.shops for update
  to authenticated
  using (public.is_shop_member(id))
  with check (public.is_shop_member(id));

create policy "Public reads enabled pricing"
  on public.pricing_rules for select
  to anon, authenticated
  using (enabled = true or public.is_master_admin() or public.is_shop_member(shop_id));

create policy "Shop members manage own pricing"
  on public.pricing_rules for all
  to authenticated
  using (public.is_master_admin() or public.is_shop_member(shop_id))
  with check (public.is_master_admin() or public.is_shop_member(shop_id));

create policy "Tenant isolated orders"
  on public.orders for select
  to authenticated
  using (public.is_master_admin() or public.is_shop_member(shop_id));

create policy "Tenant isolated order updates"
  on public.orders for update
  to authenticated
  using (public.is_master_admin() or public.is_shop_member(shop_id))
  with check (public.is_master_admin() or public.is_shop_member(shop_id));

create policy "Tenant isolated print jobs"
  on public.print_jobs for all
  to authenticated
  using (public.is_master_admin() or public.is_shop_member(shop_id))
  with check (public.is_master_admin() or public.is_shop_member(shop_id));

-- Seed Sole Production Shop: Monty Store (Ranchi, Jharkhand)
insert into public.shops (id, name, slug, description, welcome_title, welcome_message, phone, address, upi_id, upi_payee_name)
values (
  '11111111-1111-4111-8111-111111111111',
  'Monty Store',
  'monty-store',
  'Fast QR-based smart printing, Aadhaar PVC/cut-out printing, and Passport Photos in Ranchi.',
  'Welcome to Monty Store!',
  'Your Smart Document Printing Service. Upload your files, choose your preferences and get your prints with ease.',
  '+91 98000 12345',
  'Main Road, Ranchi, Jharkhand 834001',
  'montystore@okicici',
  'Monty Store'
) on conflict (slug) do nothing;

insert into public.shop_settings (shop_id, default_print_mode, maximum_file_size_mb, maximum_files, retention_hours)
values ('11111111-1111-4111-8111-111111111111', 'automatic', 50, 10, 24)
on conflict (shop_id) do nothing;

insert into public.pricing_rules (shop_id, paper_size, print_type, sidedness, price_paise) values
  ('11111111-1111-4111-8111-111111111111', 'A4', 'bw', 'single', 100),
  ('11111111-1111-4111-8111-111111111111', 'A4', 'color', 'single', 500),
  ('11111111-1111-4111-8111-111111111111', 'A3', 'bw', 'single', 300),
  ('11111111-1111-4111-8111-111111111111', 'A3', 'color', 'single', 1200),
  ('11111111-1111-4111-8111-111111111111', 'A5', 'bw', 'single', 75),
  ('11111111-1111-4111-8111-111111111111', 'A5', 'color', 'single', 300),
  ('11111111-1111-4111-8111-111111111111', 'A4', 'aadhaar_a4', 'single', 2000),
  ('11111111-1111-4111-8111-111111111111', 'PVC', 'aadhaar_pvc', 'double', 5000),
  ('11111111-1111-4111-8111-111111111111', '4x6', 'passport_3', 'single', 3000),
  ('11111111-1111-4111-8111-111111111111', '4x6', 'passport_6', 'single', 5000),
  ('11111111-1111-4111-8111-111111111111', '4x6', 'passport_9', 'single', 7000)
on conflict do nothing;
