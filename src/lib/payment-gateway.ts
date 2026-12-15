import crypto from "node:crypto";
import { timingSafeEqualStr } from "@/lib/auth";

export interface GatewayStatusInfo {
  razorpay: boolean;
  phonepe: boolean;
  razorpayKeyId: string | null;
}

export function getConfiguredGateways(): GatewayStatusInfo {
  const rzpKey = (process.env.RAZORPAY_KEY_ID || "").trim();
  const rzpSecret = (process.env.RAZORPAY_KEY_SECRET || "").trim();
  const ppMid = (process.env.PHONEPE_MERCHANT_ID || "").trim();
  const ppSalt = (process.env.PHONEPE_SALT_KEY || "").trim();
  return {
    razorpay: Boolean(rzpKey && rzpSecret),
    phonepe: Boolean(ppMid && ppSalt),
    razorpayKeyId: rzpKey && rzpSecret ? rzpKey : null,
  };
}

export function verifyRazorpaySignature(orderId: string, paymentId: string, signature: string): boolean {
  const secret = (process.env.RAZORPAY_KEY_SECRET || "").trim();
  if (!secret || !orderId || !paymentId || !signature) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
  return timingSafeEqualStr(expected, signature.trim());
}

export async function createRazorpayOrder(amountInr: number, receipt: string, shopSlug: string) {
  const keyId = (process.env.RAZORPAY_KEY_ID || "").trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || "").trim();
  if (!keyId || !keySecret) return null;
  const authHeader = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const res = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: authHeader,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: Math.max(100, Math.round(amountInr * 100)),
      currency: "INR",
      receipt: receipt.slice(0, 40),
      notes: { shopSlug, platform: "BlazePrint" },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id) {
    throw new Error(data?.error?.description || "Failed to initialize Razorpay order");
  }
  return { keyId, orderId: String(data.id), amountPaise: Number(data.amount) };
}

function getPhonePeBaseUrl(): string {
  return process.env.PHONEPE_ENV === "sandbox"
    ? "https://api-preprod.phonepe.com/apis/pg-sandbox"
    : "https://api.phonepe.com/apis/hermes";
}

export async function createPhonePePaySession(params: {
  amountInr: number;
  merchantTransactionId: string;
  redirectUrl: string;
  callbackUrl: string;
  merchantUserId: string;
}) {
  const mid = (process.env.PHONEPE_MERCHANT_ID || "").trim();
  const salt = (process.env.PHONEPE_SALT_KEY || "").trim();
  const saltIndex = (process.env.PHONEPE_SALT_INDEX || "1").trim();
  if (!mid || !salt) return null;

  const payload = {
    merchantId: mid,
    merchantTransactionId: params.merchantTransactionId,
    merchantUserId: params.merchantUserId,
    amount: Math.max(100, Math.round(params.amountInr * 100)),
    redirectUrl: params.redirectUrl,
    redirectMode: "REDIRECT",
    callbackUrl: params.callbackUrl,
    paymentInstrument: { type: "PAY_PAGE" },
  };
  const base64Body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
  const checksum = crypto.createHash("sha256").update(`${base64Body}/pg/v1/pay${salt}`).digest("hex") + `###${saltIndex}`;

  const res = await fetch(`${getPhonePeBaseUrl()}/pg/v1/pay`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-VERIFY": checksum,
      accept: "application/json",
    },
    body: JSON.stringify({ request: base64Body }),
  });
  const data = await res.json().catch(() => ({}));
  const redirectUrl = data?.data?.instrumentResponse?.redirectInfo?.url;
  if (!res.ok || !data?.success || !redirectUrl) {
    throw new Error(data?.message || "Failed to create PhonePe payment session");
  }
  return { redirectUrl: String(redirectUrl), merchantTransactionId: params.merchantTransactionId };
}

export async function verifyPhonePeTransactionStatus(merchantTransactionId: string) {
  const mid = (process.env.PHONEPE_MERCHANT_ID || "").trim();
  const salt = (process.env.PHONEPE_SALT_KEY || "").trim();
  const saltIndex = (process.env.PHONEPE_SALT_INDEX || "1").trim();
  if (!mid || !salt || !merchantTransactionId) {
    return { status: "DECLINED" as const, reason: "PhonePe gateway not configured" };
  }
  const cleanId = merchantTransactionId.replace(/[^A-Za-z0-9_-]/g, "");
  const path = `/pg/v1/status/${mid}/${cleanId}`;
  const checksum = crypto.createHash("sha256").update(`${path}${salt}`).digest("hex") + `###${saltIndex}`;

  const res = await fetch(`${getPhonePeBaseUrl()}${path}`, {
    method: "GET",
    headers: {
      "Content-Type": "application/json",
      "X-VERIFY": checksum,
      "X-MERCHANT-ID": mid,
      accept: "application/json",
    },
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  const code = String(data?.code || "");
  if (res.ok && data?.success && code === "PAYMENT_SUCCESS") {
    return {
      status: "CONFIRMED" as const,
      providerRef: String(data?.data?.transactionId || cleanId),
    };
  }
  if (code === "PAYMENT_PENDING") {
    return { status: "PENDING" as const, reason: "Payment still processing" };
  }
  return {
    status: "DECLINED" as const,
    reason: String(data?.message || code || "Payment declined or cancelled"),
  };
}
