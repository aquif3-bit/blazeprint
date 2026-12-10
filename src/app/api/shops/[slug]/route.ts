import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { ensureDatabaseSchema, getDbPool } from "@/lib/db";

export async function GET(_req: Request, context: { params: Promise<{ slug: string }> }) {
  const { slug } = await context.params;

  try {
    const supabase = createSupabaseAdminClient();
    const { data: shop, error } = await supabase
      .from("shops")
      .select("id, name, slug, logo_url, description, welcome_title, welcome_message, phone, address, status, currency, upi_id, bridge_online, subscription_expires_at, shop_settings(*), pricing_rules(*)")
      .eq("slug", slug)
      .single();

    if (!error && shop) {
      return NextResponse.json({ shop });
    }
  } catch {
    // Fall back to direct Postgres state lookup if relational join tables are still empty
  }

  const pool = getDbPool();
  if (pool) {
    try {
      await ensureDatabaseSchema(pool);
      const res = await pool.query("select data from public.blaze_platform_state where id = 'global' limit 1");
      const shops = res.rows[0]?.data?.shops;
      if (Array.isArray(shops)) {
        const matched = shops.find((s: { slug?: string }) => s.slug === slug);
        if (matched) {
          return NextResponse.json({ shop: matched, source: "blaze_platform_state" });
        }
      }
    } catch {
      // ignore and return 404 below
    }
  }

  return NextResponse.json({ error: "Shop not found" }, { status: 404 });
}
