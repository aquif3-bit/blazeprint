import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDbPool } from "@/lib/db";
import { getSeedPlatformState, normalizePlatformState } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { shopSlug?: string; code?: string };
    const shopSlug = (body.shopSlug || "").trim().toLowerCase();
    const code = (body.code || "").trim().toUpperCase();

    if (!shopSlug || !code) {
      return NextResponse.json({ ok: false, valid: false, error: "Shop slug and coupon code are required." }, { status: 400 });
    }

    let current = getSeedPlatformState();
    const pool = getDbPool();
    if (pool) {
      await ensureDatabaseSchema(pool);
      const res = await pool.query("select data from public.blaze_platform_state where id = 'global' limit 1");
      if (res.rows[0]?.data) current = normalizePlatformState(res.rows[0].data);
    }

    const shop = current.shops.find((s) => s.slug.toLowerCase() === shopSlug);
    if (!shop) {
      return NextResponse.json({ ok: false, valid: false, error: "Shop not found." }, { status: 404 });
    }

    const found = (shop.coupons || []).find((c) => c.code.toUpperCase() === code);
    if (!found) {
      return NextResponse.json({ ok: true, valid: false });
    }

    return NextResponse.json({
      ok: true,
      valid: true,
      coupon: { code: found.code, type: found.type, value: found.value },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Coupon check failed";
    return NextResponse.json({ ok: false, valid: false, error: msg }, { status: 500 });
  }
}
