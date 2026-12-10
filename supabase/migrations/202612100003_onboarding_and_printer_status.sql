-- Blaze Print: Shop Self-Onboarding & Live Printer Online Safety Gate
alter table public.platform_settings
  add column if not exists auto_approve_shop_signups boolean not null default false,
  add column if not exists shop_faqs jsonb not null default '[]'::jsonb;

alter table public.shops
  add column if not exists bridge_online boolean not null default true,
  add column if not exists onboarding_status text not null default 'approved'
    check (onboarding_status in ('pending', 'approved', 'rejected'));

create table if not exists public.shop_signup_requests (
  id uuid primary key default gen_random_uuid(),
  shop_name text not null,
  desired_slug text not null,
  city_address text not null,
  owner_email text not null,
  upi_id text,
  approval_status text not null default 'pending' check (approval_status in ('pending', 'approved', 'rejected')),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.shop_signup_requests enable row level security;

create policy "Anyone can submit a shop signup request"
  on public.shop_signup_requests for insert
  to anon, authenticated
  with check (approval_status = 'pending');

create policy "Master admin manages shop signup requests"
  on public.shop_signup_requests for all
  to authenticated
  using (public.is_master_admin())
  with check (public.is_master_admin());
