import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { ensureDatabaseSchema, getDbPool } from "@/lib/db";
import { getSeedPlatformState, normalizePlatformState, timingSafeEqualStr } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const auth = req.headers.get("authorization") ?? "";
  const deviceSecret = process.env.BRIDGE_PAIRING_SECRET || "";
  const shopId = req.headers.get("x-shop-id");
  const shopSlug = (url.searchParams.get("shopSlug") || req.headers.get("x-shop-slug") || "").trim().toLowerCase();
  const pairingCode = (url.searchParams.get("pairingCode") || req.headers.get("x-pairing-code") || "").trim().toUpperCase();

  const hasSecretAuth = Boolean(deviceSecret && timingSafeEqualStr(auth, `Bearer ${deviceSecret}`));

  if (pairingCode && shopSlug) {
    const pool = getDbPool();
    if (!pool) return NextResponse.json({ error: "Database unavailable" }, { status: 503 });
    await ensureDatabaseSchema(pool);
    const res = await pool.query("select data from public.blaze_platform_state where id = 'global' limit 1");
    const current = res.rows[0]?.data ? normalizePlatformState(res.rows[0].data) : getSeedPlatformState();
    const shop = current.shops.find((s) => s.slug.toLowerCase() === shopSlug);
    if (!shop || (shop.pairingCode || "").toUpperCase() !== pairingCode) {
      return NextResponse.json({ error: "Unauthorized print bridge" }, { status: 401 });
    }
    // Strict tenant isolation: ONLY return queued print orders for this exact shopSlug!
    const jobs = current.orders.filter(
      (o) =>
        String(o.shopSlug || "").toLowerCase() === shop.slug.toLowerCase() &&
        typeof o.status === "string" &&
        !o.status.includes("Completed") &&
        !o.status.includes("Stopped") &&
        !o.status.includes("Paused") &&
        !o.status.includes("Awaiting")
    );
    return NextResponse.json(
      { ok: true, shopSlug: shop.slug, printerRoutes: shop.printerRoutes, jobs: jobs.slice(0, 10) },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!hasSecretAuth || !shopId) {
    return NextResponse.json({ error: "Unauthorized print bridge" }, { status: 401 });
  }

  const supabase = createSupabaseAdminClient();
  await supabase.from("shops").update({ bridge_online: true }).eq("id", shopId);

  const { data: jobs, error } = await supabase
    .from("print_jobs")
    .select("id, order_id, order_file_id, printer_name, print_settings_json, job_status, idempotency_key")
    .eq("shop_id", shopId)
    .eq("job_status", "queued")
    .order("created_at", { ascending: true })
    .limit(10);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ jobs: jobs ?? [] });
}

export async function POST(req: Request) {
  const pool = getDbPool();
  if (!pool) return NextResponse.json({ ok: false, error: "Database unavailable" }, { status: 503 });

  try {
    const body = (await req.json()) as {
      shopSlug?: string;
      pairingCode?: string;
      orderNumber?: string;
      status?: "Completed" | "Failed";
    };
    const shopSlug = (body.shopSlug || "").trim().toLowerCase();
    const pairingCode = (body.pairingCode || "").trim().toUpperCase();
    const orderNumber = (body.orderNumber || "").trim();
    if (!shopSlug || !pairingCode || !orderNumber) {
      return NextResponse.json({ ok: false, error: "shopSlug, pairingCode, and orderNumber required" }, { status: 400 });
    }

    await ensureDatabaseSchema(pool);
    const res = await pool.query("select data from public.blaze_platform_state where id = 'global' limit 1");
    const current = res.rows[0]?.data ? normalizePlatformState(res.rows[0].data) : getSeedPlatformState();
    const shop = current.shops.find((s) => s.slug.toLowerCase() === shopSlug);
    if (!shop || (shop.pairingCode || "").toUpperCase() !== pairingCode) {
      return NextResponse.json({ ok: false, error: "Unauthorized print bridge" }, { status: 401 });
    }

    const order = current.orders.find(
      (o) =>
        String(o.shopSlug || "").toLowerCase() === shop.slug.toLowerCase() &&
        o.number === orderNumber
    );
    if (!order) {
      return NextResponse.json({ ok: false, error: "Order not found for this store" }, { status: 404 });
    }

    order.status = body.status === "Failed" ? "Stopped (Printer Error)" : "Completed";
    await pool.query(
      "update public.blaze_platform_state set data = $1::jsonb, version = version + 1, updated_at = now() where id = 'global'",
      [JSON.stringify(current)]
    );

    return NextResponse.json({ ok: true, orderNumber, status: order.status });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Bridge update failed";
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
