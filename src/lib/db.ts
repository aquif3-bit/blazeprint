import { Pool } from "pg";

let globalPool: Pool | null = null;
let schemaInitialized = false;

export function getDbPool(): Pool | null {
  const conn =
    process.env.POSTGRES_URL_NON_POOLING ||
    process.env.POSTGRES_URL ||
    process.env.DATABASE_URL;
  if (!conn) return null;

  if (!globalPool) {
    const isLocal = conn.includes("localhost") || conn.includes("127.0.0.1");
    let cleanConn = conn;
    try {
      const parsed = new URL(conn);
      parsed.searchParams.delete("sslmode");
      cleanConn = parsed.toString();
    } catch {
      cleanConn = conn.replace(/[?&]sslmode=[^&]*/gi, "");
    }

    globalPool = new Pool({
      connectionString: cleanConn,
      ssl: isLocal ? undefined : { rejectUnauthorized: false },
      max: 3,
      idleTimeoutMillis: 15_000,
      connectionTimeoutMillis: 10_000,
    });
  }
  return globalPool;
}

export async function ensureDatabaseSchema(pool: Pool): Promise<void> {
  if (schemaInitialized) return;

  await pool.query(`
    create extension if not exists "pgcrypto";

    create table if not exists public.blaze_platform_state (
      id text primary key,
      data jsonb not null,
      version bigint not null default 1,
      updated_at timestamptz not null default now()
    );

    create table if not exists public.blaze_store_presence (
      shop_slug text not null,
      viewer_id text not null,
      stage text not null default 'viewing',
      file_count integer not null default 0,
      updated_at timestamptz not null default now(),
      primary key (shop_slug, viewer_id)
    );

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
      city text,
      lat double precision,
      lng double precision,
      operating_hours text default '',
      status text not null default 'active',
      currency text not null default 'INR',
      timezone text not null default 'Asia/Kolkata',
      primary_color text not null default '#2457E6',
      secondary_color text not null default '#FFC928',
      upi_id text,
      upi_payee_name text,
      custom_qr_url text,
      bridge_online boolean not null default false,
      pairing_code text,
      detected_printers jsonb not null default '[]'::jsonb,
      bridge_os text,
      bridge_last_seen timestamptz,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );

    alter table public.shops
      add column if not exists city text,
      add column if not exists lat double precision,
      add column if not exists lng double precision,
      add column if not exists description text,
      add column if not exists operating_hours text default '',
      add column if not exists bridge_online boolean not null default false,
      add column if not exists pairing_code text,
      add column if not exists detected_printers jsonb not null default '[]'::jsonb,
      add column if not exists bridge_os text,
      add column if not exists bridge_last_seen timestamptz;
  `);

  schemaInitialized = true;
}
