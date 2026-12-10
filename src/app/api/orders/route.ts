import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { calculateOrderPricing, type DocumentPrintSpec } from "@/lib/pricing";

export async function POST(req: Request) {
  const body = await req.json();
  const { shopSlug, docs, couponCode } = body as {
    shopSlug: string;
    docs: DocumentPrintSpec[];
    couponCode?: string;
  };

  if (!shopSlug || !Array.isArray(docs) || docs.length === 0) {
    return NextResponse.json({ error: "shopSlug and docs are required" }, { status: 400 });
  }

  const supabase = createSupabaseAdminClient();
  const { data: shop } = await supabase
    .from("shops")
    .select("id, status, bridge_online, subscription_expires_at, shop_settings(*), pricing_rules(*)")
    .eq("slug", shopSlug)
    .single();

  if (!shop || shop.status !== "active" || new Date(shop.subscription_expires_at).getTime() <= Date.now()) {
    return NextResponse.json({ error: "Shop subscription is inactive or expired" }, { status: 403 });
  }
  if (!shop.bridge_online) {
    return NextResponse.json({ error: "Printer / Blaze Print Bridge is offline. Payment blocked." }, { status: 409 });
  }

  const ratesPaise: Record<string, number> = {};
  for (const r of shop.pricing_rules ?? []) {
    if (r.enabled) ratesPaise[`${r.paper_size}:${r.print_type}`] = r.price_paise;
  }

  let coupon = null;
  if (couponCode) {
    const { data: foundCoupon } = await supabase
      .from("coupons")
      .select("code, coupon_type, value_paise")
      .eq("shop_id", shop.id)
      .eq("code", couponCode.trim().toUpperCase())
      .eq("active", true)
      .maybeSingle();
    if (foundCoupon) {
      coupon = { code: foundCoupon.code, type: foundCoupon.coupon_type, valuePaise: foundCoupon.value_paise };
    }
  }

  const pricing = calculateOrderPricing(
    docs,
    { ratesPaise, duplexDiscountPaisePerSheet: 0, taxRatePercent: 0, minimumOrderPaise: 0 },
    coupon
  );

  const rawToken = crypto.randomBytes(24).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  const orderNumber = `MNT-${new Date().getFullYear()}-${crypto.randomInt(100000, 999999)}`;

  const settings = Array.isArray(shop.shop_settings) ? shop.shop_settings[0] : shop.shop_settings;
  const defaultPrintMode =
    (settings as { default_print_mode?: string } | null | undefined)?.default_print_mode ?? "automatic";

  const { data: order, error: insertErr } = await supabase
    .from("orders")
    .insert({
      shop_id: shop.id,
      order_number: orderNumber,
      customer_tracking_token_hash: tokenHash,
      subtotal_paise: pricing.subtotalPaise,
      discount_paise: pricing.discountPaise,
      tax_paise: pricing.taxPaise,
      total_paise: pricing.totalPaise,
      payment_status: pricing.totalPaise === 0 ? "paid" : "pending",
      order_status: pricing.totalPaise === 0 ? "queued" : "awaiting_payment",
      print_mode: defaultPrintMode,
    })
    .select("id, order_number, total_paise, payment_status, order_status")
    .single();

  if (insertErr || !order) {
    return NextResponse.json({ error: insertErr?.message ?? "Failed to create order" }, { status: 500 });
  }

  return NextResponse.json({ order, pricing, trackingToken: rawToken });
}
