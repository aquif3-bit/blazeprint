-- Blaze Print: Phase 3 Enhancement — Store Subscriptions & Days-Based Service Control
-- Allows Master Admin to grant, extend, or revoke store access by exact day counts.

alter table public.shops
  add column if not exists subscription_plan text not null default 'monthly'
    check (subscription_plan in ('trial', 'monthly', 'quarterly', 'yearly', 'custom_days')),
  add column if not exists subscription_price_paise integer not null default 49900 check (subscription_price_paise >= 0),
  add column if not exists subscription_starts_at timestamptz not null default now(),
  add column if not exists subscription_expires_at timestamptz not null default (now() + interval '30 days'),
  add column if not exists auto_suspend_on_expiry boolean not null default true;

create table if not exists public.platform_settings (
  id integer primary key default 1 check (id = 1),
  base_monthly_subscription_paise integer not null default 49900 check (base_monthly_subscription_paise >= 0),
  platform_upi_id text not null default 'blazeprint.platform@okicici',
  platform_payee_name text not null default 'Blaze Print SaaS',
  about_company_name text not null default 'Blaze Printing Solutions',
  about_title text not null default 'Blaze Printing Solutions — Built for Speed, Simplicity & Complete Privacy',
  about_how_it_works text not null default 'Scan the shop QR, upload your file from your phone, preview live, pay via UPI or coupon, and collect your prints in seconds.',
  about_why_it_matters text not null default 'Save time for both shops and customers with zero WhatsApp/Email file sharing. Files print directly and erase automatically.',
  contact_phone text not null default '+91 97422 82067',
  contact_email text not null default 'support@blazeprint.in',
  updated_at timestamptz not null default now()
);

insert into public.platform_settings (id, base_monthly_subscription_paise)
values (1, 49900)
on conflict (id) do nothing;

create table if not exists public.shop_subscriptions (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  granted_by uuid references auth.users(id) on delete set null,
  plan_name text not null,
  days_granted integer not null check (days_granted >= 0),
  previous_expires_at timestamptz,
  new_expires_at timestamptz not null,
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists idx_shops_subscription_expiry on public.shops(subscription_expires_at);
create index if not exists idx_shop_subscriptions_shop on public.shop_subscriptions(shop_id, created_at desc);

alter table public.shop_subscriptions enable row level security;

create policy "Master admin manages subscriptions"
  on public.shop_subscriptions for all
  to authenticated
  using (public.is_master_admin())
  with check (public.is_master_admin());

create policy "Shop members view own subscription history"
  on public.shop_subscriptions for select
  to authenticated
  using (public.is_shop_member(shop_id));

-- Helper used by order-creation backend/RLS to verify active status and unexpired days
create or replace function public.is_shop_service_active(target_shop_id uuid)
returns boolean
language sql
stable
as $$
  select exists (
    select 1
    from public.shops s
    where s.id = target_shop_id
      and s.status = 'active'
      and (not s.auto_suspend_on_expiry or s.subscription_expires_at > now())
  );
$$;

-- Seed initial 30-day subscription for Blaze Store
update public.shops
set subscription_plan = 'monthly',
    subscription_starts_at = now(),
    subscription_expires_at = now() + interval '30 days'
where slug = 'blaze-store';
