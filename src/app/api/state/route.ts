import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDbPool } from "@/lib/db";

interface SyncShopRecord {
  id?: string;
  slug: string;
  name: string;
  address?: string;
  phone?: string;
  welcome?: string;
  status?: string;
  upiId?: string;
  customQrUrl?: string | null;
  customLogoUrl?: string | null;
  adminEmail?: string;
}

interface SyncPayload {
  shops: SyncShopRecord[];
  platform: Record<string, unknown>;
  pendingShops?: unknown[];
  orders?: unknown[];
  transactions?: unknown[];
}

export const dynamic = "force-dynamic";

export async function GET() {
  const pool = getDbPool();
  if (!pool) {
    return NextResponse.json(
      { ok: false, configured: false, error: "POSTGRES_URL is not configured on Vercel" },
      { status: 503 }
    );
  }

  try {
    await ensureDatabaseSchema(pool);
    const result = await pool.query(
      "select data, version, updated_at from public.blaze_platform_state where id = 'global' limit 1"
    );

    if (result.rows.length === 0) {
      return NextResponse.json({
        ok: true,
        configured: true,
        initialized: false,
        version: 0,
        state: null,
      });
    }

    const row = result.rows[0];
    return NextResponse.json(
      {
        ok: true,
        configured: true,
        initialized: true,
        version: Number(row.version),
        updatedAt: row.updated_at,
        state: row.data,
      },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database read error";
    return NextResponse.json({ ok: false, configured: true, error: message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const pool = getDbPool();
  if (!pool) {
    return NextResponse.json(
      { ok: false, configured: false, error: "POSTGRES_URL is not configured on Vercel" },
      { status: 503 }
    );
  }

  try {
    const body = (await req.json()) as SyncPayload;
    if (!body || !Array.isArray(body.shops) || body.shops.length === 0 || !body.platform) {
      return NextResponse.json({ ok: false, error: "Invalid state payload" }, { status: 400 });
    }

    await ensureDatabaseSchema(pool);

    const payloadToSave = {
      shops: body.shops,
      platform: body.platform,
      pendingShops: Array.isArray(body.pendingShops) ? body.pendingShops : [],
      orders: Array.isArray(body.orders) ? body.orders : [],
      transactions: Array.isArray(body.transactions) ? body.transactions : [],
    };

    const upsertState = await pool.query(
      `
      insert into public.blaze_platform_state (id, data, version, updated_at)
      values ('global', $1::jsonb, 1, now())
      on conflict (id) do update
      set data = excluded.data,
          version = public.blaze_platform_state.version + 1,
          updated_at = now()
      returning version, updated_at
      `,
      [JSON.stringify(payloadToSave)]
    );

    for (const shop of body.shops) {
      if (!shop.slug || !shop.name) continue;
      const safeStatus = shop.status === "suspended" ? "suspended" : "active";
      await pool.query(
        `
        insert into public.shops (name, slug, logo_url, welcome_title, welcome_message, phone, email, address, status, upi_id, custom_qr_url)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        on conflict (slug) do update
        set name = excluded.name,
            logo_url = excluded.logo_url,
            welcome_title = excluded.welcome_title,
            welcome_message = excluded.welcome_message,
            phone = excluded.phone,
            email = excluded.email,
            address = excluded.address,
            status = excluded.status,
            upi_id = excluded.upi_id,
            custom_qr_url = excluded.custom_qr_url,
            updated_at = now()
        `,
        [
          shop.name,
          shop.slug,
          shop.customLogoUrl ?? null,
          shop.name,
          shop.welcome ?? `Welcome to ${shop.name}! Upload documents and print via QR.`,
          shop.phone ?? null,
          shop.adminEmail ?? null,
          shop.address ?? null,
          safeStatus,
          shop.upiId ?? null,
          shop.customQrUrl ?? null,
        ]
      );
    }

    const row = upsertState.rows[0];
    return NextResponse.json({
      ok: true,
      configured: true,
      version: Number(row.version),
      updatedAt: row.updated_at,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database write error";
    return NextResponse.json({ ok: false, configured: true, error: message }, { status: 500 });
  }
}
