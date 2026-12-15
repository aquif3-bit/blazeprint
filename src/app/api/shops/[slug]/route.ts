import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { ensureDatabaseSchema, getDbPool } from "@/lib/db";
import { normalizePlatformState, sanitizeShopPublic } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, context: { params: Promise<{ slug: string }> }) {
  const { slug } = await context.params;
  const cleanSlug = decodeURIComponent(slug || "").trim().toLowerCase();

  const pool = getDbPool();
  if (pool) {
    try {
      await ensureDatabaseSchema(pool);
      const res = await pool.query("select data from public.blaze_platform_state where id = 'global' limit 1");
      if (res.rows[0]?.data) {
        const parsed = normalizePlatformState(res.rows[0].data);
        const matched = parsed.shops.find((s) => s.slug.toLowerCase() === cleanSlug);
        if (matched) {
          return NextResponse.json(
            { shop: sanitizeShopPublic(matched), source: "blaze_platform_state" },
            { headers: { "Cache-Control": "no-store" } }
          );
        }
      }
    } catch {
      // Fallback to Supabase REST below
    }
  }

  try {
    const supabase = createSupabaseAdminClient();
    const { data: shop, error } = await supabase
      .from("shops")
      .select("id, name, slug, logo_url, description, welcome_title, welcome_message, phone, address, city, lat, lng, status, currency, upi_id, bridge_online, subscription_expires_at, shop_settings(*), pricing_rules(*)")
      .eq("slug", cleanSlug)
      .single();

    if (!error && shop) {
      return NextResponse.json({ shop }, { headers: { "Cache-Control": "no-store" } });
    }
  } catch {
    // ignore and return 404 below
  }

  return NextResponse.json({ error: "Shop not found" }, { status: 404 });
}
