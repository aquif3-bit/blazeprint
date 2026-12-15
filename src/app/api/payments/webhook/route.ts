import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { timingSafeEqualStr } from "@/lib/auth";

export async function POST(req: Request) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "Webhook secret not configured" }, { status: 500 });
  }

  const rawBody = await req.text();
  const sig = req.headers.get("x-razorpay-signature") ?? "";
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");

  if (!timingSafeEqualStr(sig, expected)) {
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 401 });
  }

  let event: {
    event?: string;
    payload?: { payment?: { entity?: { id?: string; order_id?: string; amount?: number; notes?: { blaze_order_id?: string; shop_id?: string } } } };
  };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Malformed JSON webhook body" }, { status: 400 });
  }

  const supabase = createSupabaseAdminClient();
  const payment = event?.payload?.payment?.entity;
  const orderId = payment?.notes?.blaze_order_id;

  if (orderId && event.event === "payment.captured") {
    await supabase
      .from("orders")
      .update({ payment_status: "paid", order_status: "queued" })
      .eq("id", orderId);

    await supabase.from("payments").insert({
      shop_id: payment?.notes?.shop_id,
      order_id: orderId,
      provider: "razorpay",
      provider_order_id: payment?.order_id,
      provider_payment_id: payment?.id,
      amount_paise: payment?.amount,
      currency: "INR",
      status: "paid",
      verified_at: new Date().toISOString(),
    });
  }

  return NextResponse.json({ received: true });
}
