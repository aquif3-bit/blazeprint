import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export async function GET(_req: Request, context: { params: Promise<{ slug: string }> }) {
  const { slug } = await context.params;
  const supabase = createSupabaseAdminClient();

  const { data: shop, error } = await supabase
    .from("shops")
    .select("id, name, slug, logo_url, description, welcome_title, welcome_message, phone, address, status, currency, upi_id, bridge_online, subscription_expires_at, shop_settings(*), pricing_rules(*)")
    .eq("slug", slug)
    .single();

  if (error || !shop) {
    return NextResponse.json({ error: "Shop not found" }, { status: 404 });
  }

  return NextResponse.json({ shop });
}
