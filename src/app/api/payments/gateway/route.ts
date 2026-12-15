import crypto from "node:crypto";
import { NextResponse } from "next/server";
import {
  createPhonePePaySession,
  createRazorpayOrder,
  getConfiguredGateways,
  verifyPhonePeTransactionStatus,
  verifyRazorpaySignature,
} from "@/lib/payment-gateway";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "";
  if (action === "verify_phonepe") {
    const txnId = (url.searchParams.get("transactionId") || "").trim();
    if (!txnId) {
      return NextResponse.json({ ok: false, status: "DECLINED", reason: "Missing transaction ID" }, { status: 400 });
    }
    const result = await verifyPhonePeTransactionStatus(txnId);
    return NextResponse.json({ ok: result.status === "CONFIRMED", ...result }, { headers: { "Cache-Control": "no-store" } });
  }
  const gw = getConfiguredGateways();
  return NextResponse.json(
    {
      ok: true,
      configured: gw.razorpay || gw.phonepe,
      providers: { razorpay: gw.razorpay, phonepe: gw.phonepe },
      razorpayKeyId: gw.razorpayKeyId,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      action?: "create_session" | "verify_razorpay";
      shopSlug?: string;
      amountInr?: number;
      preferredApp?: string;
      razorpay_order_id?: string;
      razorpay_payment_id?: string;
      razorpay_signature?: string;
    };

    if (body.action === "verify_razorpay") {
      const ok = verifyRazorpaySignature(
        String(body.razorpay_order_id || ""),
        String(body.razorpay_payment_id || ""),
        String(body.razorpay_signature || "")
      );
      if (!ok) {
        return NextResponse.json({ ok: false, verified: false, error: "Payment signature invalid — declined." }, { status: 400 });
      }
      return NextResponse.json({ ok: true, verified: true, utrNumber: body.razorpay_payment_id });
    }

    const shopSlug = (body.shopSlug || "").trim().toLowerCase();
    const amountInr = Math.max(1, Number(body.amountInr || 0));
    const gw = getConfiguredGateways();

    if (!gw.razorpay && !gw.phonepe) {
      return NextResponse.json(
        {
          ok: true,
          configured: false,
          mode: "direct_upi_intent",
          message: "Direct UPI intent active (connect RAZORPAY_KEY_ID/SECRET or PHONEPE_MERCHANT_ID/SALT_KEY in Vercel for signed merchant intents & auto-callback).",
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const receipt = `BLZ_${shopSlug.slice(0, 12)}_${Date.now()}`;
    const origin = req.headers.get("origin") || new URL(req.url).origin;

    // Prioritize PhonePe PG if user tapped PhonePe & PhonePe PG is configured, or Razorpay Checkout when available
    if (gw.phonepe && (!gw.razorpay || body.preferredApp === "PhonePe")) {
      const txnId = `BLZ${Date.now()}${crypto.randomInt(100, 999)}`;
      const session = await createPhonePePaySession({
        amountInr,
        merchantTransactionId: txnId,
        redirectUrl: `${origin}/${encodeURIComponent(shopSlug)}?pg_provider=phonepe&pg_txn=${encodeURIComponent(txnId)}`,
        callbackUrl: `${origin}/api/payments/gateway?action=verify_phonepe&transactionId=${encodeURIComponent(txnId)}`,
        merchantUserId: `CUST_${shopSlug.slice(0, 12)}`,
      });
      if (session) {
        return NextResponse.json({ ok: true, configured: true, provider: "phonepe", ...session });
      }
    }

    if (gw.razorpay) {
      const session = await createRazorpayOrder(amountInr, receipt, shopSlug);
      if (session) {
        return NextResponse.json({ ok: true, configured: true, provider: "razorpay", ...session });
      }
    }

    return NextResponse.json({ ok: true, configured: false, mode: "direct_upi_intent" });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Payment session initialization failed" },
      { status: 500 }
    );
  }
}
