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
    const jobs = current.orders.filter(
      (o) =>
        o.shopSlug === shop.slug &&
        typeof o.status === "string" &&
        !o.status.includes("Completed") &&
        !o.status.includes("Stopped") &&
        !o.status.includes("Paused")
    );
    return NextResponse.json({ ok: true, jobs: jobs.slice(0, 10) });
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
