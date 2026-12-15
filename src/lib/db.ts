import { Pool } from "pg";

const g = globalThis as unknown as {
  __bpGlobalPool?: Pool;
  __bpSchemaInitialized?: boolean;
};

export function getDbPool(): Pool | null {
  const conn =
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL_NON_POOLING;
  if (!conn) return null;

  if (!g.__bpGlobalPool) {
    const isLocal = conn.includes("localhost") || conn.includes("127.0.0.1");
    let cleanConn = conn;
    try {
      const parsed = new URL(conn);
      parsed.searchParams.delete("sslmode");
      // Prefer Supabase Transaction Pooler (:6543) over Session Mode (:5432, max 15) in serverless
      if (parsed.hostname.includes("pooler.supabase.com") && parsed.port === "5432") {
        parsed.port = "6543";
        parsed.searchParams.set("pgbouncer", "true");
      }
      cleanConn = parsed.toString();
    } catch {
      cleanConn = conn.replace(/[?&]sslmode=[^&]*/gi, "");
    }

    g.__bpGlobalPool = new Pool({
      connectionString: cleanConn,
      ssl: isLocal ? undefined : { rejectUnauthorized: false },
      max: 1,
      idleTimeoutMillis: 3_000,
      allowExitOnIdle: true,
      connectionTimeoutMillis: 8_000,
    });
  }
  return g.__bpGlobalPool;
}

export async function ensureDatabaseSchema(pool: Pool): Promise<void> {
  if (g.__bpSchemaInitialized) return;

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

    create table if not exists public.blaze_ephemeral_jobs (
      order_number text primary key,
      shop_slug text not null,
      payload_json jsonb not null,
      expires_at timestamptz not null default (now() + interval '15 minutes')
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

  g.__bpSchemaInitialized = true;
}
