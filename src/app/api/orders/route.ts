import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDbPool } from "@/lib/db";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { getSeedPlatformState, normalizePlatformState } from "@/lib/auth";
import { calculateOrderPricing, type DocumentPrintSpec } from "@/lib/pricing";
import { verifyPhonePeTransactionStatus, verifyRazorpaySignature } from "@/lib/payment-gateway";
import { isVirtualPrinterName, pickPreferredHardwarePrinter } from "@/lib/printer-utils";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const shopSlug = (url.searchParams.get("shopSlug") || "").trim().toLowerCase();
  const orderNumber = (url.searchParams.get("orderNumber") || "").trim();
  if (!shopSlug || !orderNumber) {
    return NextResponse.json({ ok: false, error: "shopSlug and orderNumber required" }, { status: 400 });
  }
  const pool = getDbPool();
  if (!pool) return NextResponse.json({ ok: false, error: "DB unconfigured" }, { status: 503 });
  try {
    await ensureDatabaseSchema(pool);
    const res = await pool.query("select data from public.blaze_platform_state where id = 'global' limit 1");
    const current = res.rows[0]?.data ? normalizePlatformState(res.rows[0].data) : getSeedPlatformState();
    const order = current.orders.find(
      (o) => String(o.shopSlug || "").toLowerCase() === shopSlug && o.number === orderNumber
    );
    if (!order) return NextResponse.json({ ok: false, error: "Order not found" }, { status: 404 });
    return NextResponse.json({ ok: true, order }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "DB error" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      action?: "create" | "payment_failed" | "retry" | "mark_failed" | "verify_and_print" | "decline_instore";
      orderNumber?: string;
      reason?: string;
      utrNumber?: string;
      shopSlug?: string;
      method?: string;
      upiApp?: string | null;
      filesSummary?: string;
      amountInr?: number;
      isPassportPhoto?: boolean;
      paperType?: string;
      targetPrinter?: string;
      hasColor?: boolean;
      sheetCount?: number;
      pagesCount?: number;
      copiesCount?: number;
      printType?: string;
      couponCode?: string;
      pgProvider?: "razorpay" | "phonepe";
      pgOrderId?: string;
      pgPaymentId?: string;
      pgSignature?: string;
      pgTransactionId?: string;
      docs?: DocumentPrintSpec[];
      payloadPages?: Array<{ dataUrl: string; color?: string; paperSize?: string; orientation?: string }>;
    };

    const shopSlug = (body.shopSlug || "").trim().toLowerCase();
    if (!shopSlug) {
      return NextResponse.json({ ok: false, error: "shopSlug is required" }, { status: 400 });
    }

    const pool = getDbPool();
    if (pool) {
      await ensureDatabaseSchema(pool);
      const res = await pool.query(
        "select data from public.blaze_platform_state where id = 'global' limit 1"
      );
      const current = res.rows[0]?.data
        ? normalizePlatformState(res.rows[0].data)
        : getSeedPlatformState();

      const shop = current.shops.find((s) => s.slug.toLowerCase() === shopSlug);
      if (!shop) {
        return NextResponse.json({ ok: false, error: "Store not found" }, { status: 404 });
      }

      const nowTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

      if (body.action === "payment_failed") {
        const failNum = `BLZ-2026-000${101 + current.orders.length}`;
        const tx = {
          txRef: `TXN-FAIL-${crypto.randomInt(1000, 9999)}`,
          shopSlug: shop.slug,
          orderNumber: failNum,
          method: body.method || "UPI Attempt",
          amount: Math.max(0, Number(body.amountInr || 0)),
          status: "Failed (Retry Needed)",
          time: nowTime,
        };
        current.transactions.unshift(tx);
        current.transactions = current.transactions.slice(0, 300);

        await pool.query(
          `
          insert into public.blaze_platform_state (id, data, version, updated_at)
          values ('global', $1::jsonb, 1, now())
          on conflict (id) do update
          set data = excluded.data,
              version = public.blaze_platform_state.version + 1,
              updated_at = now()
          `,
          [JSON.stringify(current)]
        );
        return NextResponse.json({ ok: true, tx });
      }

      if (body.action === "mark_failed") {
        const ordNum = (body.orderNumber || "").trim();
        const existing = current.orders.find((o) => o.number === ordNum && o.shopSlug === shop.slug) as
          | (typeof current.orders[number] & { errorReason?: string; retryCount?: number })
          | undefined;
        if (!existing) {
          return NextResponse.json({ ok: false, error: "Order not found for this store." }, { status: 404 });
        }
        existing.status = "Failed (Retry Needed)";
        existing.errorReason = (body.reason || "Printer did not receive or complete print job.").slice(0, 180);
        current.auditLogs = [
          {
            time: nowTime,
            actor: "Print Monitor",
            detail: `Order ${existing.number} on /${shop.slug} marked Failed (${existing.errorReason}).`,
          },
          ...(current.auditLogs || []),
        ].slice(0, 80);
        await pool.query(
          `
          insert into public.blaze_platform_state (id, data, version, updated_at)
          values ('global', $1::jsonb, 1, now())
          on conflict (id) do update
          set data = excluded.data,
              version = public.blaze_platform_state.version + 1,
              updated_at = now()
          `,
          [JSON.stringify(current)]
        );
        return NextResponse.json({ ok: true, order: existing });
      }

      if (body.action === "retry") {
        const ordNum = (body.orderNumber || "").trim();
        const existing = current.orders.find((o) => o.number === ordNum && o.shopSlug === shop.slug) as
          | (typeof current.orders[number] & {
              errorReason?: string;
              retryCount?: number;
              paperType?: string;
              printType?: string;
              retryBy?: string;
              lastRetriedAt?: string;
            })
          | undefined;
        if (!existing) {
          return NextResponse.json({ ok: false, error: "Paid order not found for retry." }, { status: 404 });
        }
        if (shop.status !== "active" || shop.daysLeft <= 0 || !shop.access?.storefront) {
          return NextResponse.json(
            { ok: false, error: "Shop subscription paused or suspended." },
            { status: 403 }
          );
        }
        if (!shop.printerOnline) {
          return NextResponse.json(
            { ok: false, error: "Printer / Bridge is offline. Bring printer online and click Retry Print again (no extra payment required)." },
            { status: 409 }
          );
        }
        const routes = shop.printerRoutes || { bw: "", color: "", passport: "" };
        const detected = shop.detectedPrinters || [];
        const allowedPrinters = [routes.bw, routes.color, routes.passport, ...detected]
          .map((p) => (p || "").trim())
          .filter(Boolean);
        const reqPrinter = (body.targetPrinter || "").trim();
        if (reqPrinter && (allowedPrinters.length === 0 || allowedPrinters.includes(reqPrinter))) {
          existing.targetPrinter = reqPrinter;
        }
        if (body.paperType && body.paperType.trim()) {
          existing.paperType = body.paperType.trim();
        }
        if (body.printType && body.printType.trim()) {
          existing.printType = body.printType.trim();
        }
        existing.retryCount = Number(existing.retryCount || 0) + 1;
        existing.lastRetriedAt = new Date().toISOString();
        existing.errorReason = body.reason ? body.reason.slice(0, 180) : "";
        existing.status = "Queued -> Printing";
        if (isVirtualPrinterName(existing.targetPrinter)) {
          const hw = pickPreferredHardwarePrinter(shop.detectedPrinters || []);
          if (hw && !isVirtualPrinterName(hw)) existing.targetPrinter = hw;
        }

        const retryTx = {
          txRef: `TXN-RETRY-${crypto.randomInt(1000, 9999)}`,
          shopSlug: shop.slug,
          orderNumber: existing.number,
          method: `Print Retry #${existing.retryCount} (Paid Already)`,
          amount: 0,
          status: "Retry Queued · ₹0 Extra",
          time: nowTime,
        };
        current.transactions.unshift(retryTx);
        current.transactions = current.transactions.slice(0, 300);
        current.auditLogs = [
          {
            time: nowTime,
            actor: shop.name,
            detail: `Retried print job ${existing.number} on /${shop.slug} -> ${existing.targetPrinter || "Default"} (Attempt #${existing.retryCount}).`,
          },
          ...(current.auditLogs || []),
        ].slice(0, 80);

        await pool.query(
          `
          insert into public.blaze_platform_state (id, data, version, updated_at)
          values ('global', $1::jsonb, 1, now())
          on conflict (id) do update
          set data = excluded.data,
              version = public.blaze_platform_state.version + 1,
              updated_at = now()
          `,
          [JSON.stringify(current)]
        );
        return NextResponse.json({ ok: true, order: existing, tx: retryTx });
      }

      if (body.action === "verify_and_print") {
        const ordNum = (body.orderNumber || "").trim();
        const existing = current.orders.find((o) => o.number === ordNum && o.shopSlug === shop.slug);
        if (!existing) {
          return NextResponse.json({ ok: false, error: "Order not found." }, { status: 404 });
        }
        existing.status = "Queued -> Printing";
        if (isVirtualPrinterName(existing.targetPrinter)) {
          const hw = pickPreferredHardwarePrinter(shop.detectedPrinters || []);
          if (hw && !isVirtualPrinterName(hw)) existing.targetPrinter = hw;
        }
        const matchTx = current.transactions.find((t) => t.orderNumber === existing.number && t.shopSlug === shop.slug);
        if (matchTx) {
          matchTx.status = "Paid · Approved In-Store";
        }
        shop.revenueInr = Number((Number(shop.revenueInr || 0) + Number(existing.total || 0)).toFixed(2));
        current.auditLogs = [
          {
            time: nowTime,
            actor: shop.name,
            detail: `Approved in-store payment & released print job ${existing.number} -> ${existing.targetPrinter || "Default Printer"}.`,
          },
          ...(current.auditLogs || []),
        ].slice(0, 80);
        await pool.query(
          `
          insert into public.blaze_platform_state (id, data, version, updated_at)
          values ('global', $1::jsonb, 1, now())
          on conflict (id) do update
          set data = excluded.data,
              version = public.blaze_platform_state.version + 1,
              updated_at = now()
          `,
          [JSON.stringify(current)]
        );
        return NextResponse.json({ ok: true, order: existing });
      }

      if (body.action === "decline_instore") {
        const ordNum = (body.orderNumber || "").trim();
        const existing = current.orders.find((o) => o.number === ordNum && o.shopSlug === shop.slug);
        if (!existing) {
          return NextResponse.json({ ok: false, error: "Order not found." }, { status: 404 });
        }
        existing.status = "Cancelled (Unpaid / Declined)";
        const matchTx = current.transactions.find((t) => t.orderNumber === existing.number && t.shopSlug === shop.slug);
        if (matchTx) {
          matchTx.status = "Declined at Counter";
        }
        await pool.query(
          `
          insert into public.blaze_platform_state (id, data, version, updated_at)
          values ('global', $1::jsonb, 1, now())
          on conflict (id) do update
          set data = excluded.data,
              version = public.blaze_platform_state.version + 1,
              updated_at = now()
          `,
          [JSON.stringify(current)]
        );
        try {
          await pool.query("delete from public.blaze_ephemeral_jobs where order_number = $1", [ordNum]);
        } catch {}
        return NextResponse.json({ ok: true, order: existing });
      }

      if (shop.status !== "active" || shop.daysLeft <= 0 || !shop.access?.storefront) {
        return NextResponse.json(
          { ok: false, error: "Print job paused: Shop subscription expired or suspended." },
          { status: 403 }
        );
      }
      if (!shop.printerOnline) {
        return NextResponse.json(
          { ok: false, error: "Printer / Blaze Print Bridge is offline. Payment blocked." },
          { status: 409 }
        );
      }

      let total = Math.max(0, Number(body.amountInr || 0));
      let couponVerified = false;
      if (body.couponCode) {
        const coupon = (shop.coupons || []).find(
          (c) => c.code.toUpperCase() === body.couponCode!.trim().toUpperCase()
        );
        if (coupon) {
          if (coupon.type === "free") {
            total = 0;
            couponVerified = true;
          } else if (coupon.type === "amount") {
            total = Math.max(0, Number((total - coupon.value).toFixed(2)));
            if (total === 0) couponVerified = true;
          }
        }
      }

      const isInStore = body.method === "IN_STORE" || body.method === "CASH";
      let utrClean = String(body.utrNumber || "").trim();
      let hasValidUtr = /^[A-Za-z0-9]{10,28}$/.test(utrClean);

      if (body.pgProvider === "razorpay") {
        const sigOk = verifyRazorpaySignature(
          String(body.pgOrderId || ""),
          String(body.pgPaymentId || ""),
          String(body.pgSignature || "")
        );
        if (!sigOk) {
          return NextResponse.json(
            { ok: false, error: "Gateway payment declined: invalid verification signature." },
            { status: 400 }
          );
        }
        utrClean = String(body.pgPaymentId || utrClean);
        hasValidUtr = Boolean(utrClean);
      } else if (body.pgProvider === "phonepe") {
        const ppStatus = await verifyPhonePeTransactionStatus(String(body.pgTransactionId || ""));
        if (ppStatus.status !== "CONFIRMED") {
          return NextResponse.json(
            { ok: false, error: ppStatus.reason || "PhonePe payment declined or not confirmed." },
            { status: 400 }
          );
        }
        utrClean = String(ppStatus.providerRef || body.pgTransactionId || utrClean);
        hasValidUtr = Boolean(utrClean);
      }

      if (total > 0 && !isInStore && body.method === "UPI" && !hasValidUtr) {
        return NextResponse.json(
          {
            ok: false,
            error: "Payment not verified: enter your valid 12-digit UPI UTR / Transaction ID or choose In-Store Payment (Merchant Approval).",
          },
          { status: 400 }
        );
      }
      if (total === 0 && !couponVerified && body.method === "COUPON") {
        return NextResponse.json(
          { ok: false, error: "Invalid coupon code for free print." },
          { status: 400 }
        );
      }

      const hasPassport = Boolean(body.isPassportPhoto);
      const isPassportPaused = hasPassport && shop.passportPrintMode === "manual";
      const isAuto = !isPassportPaused && shop.printMode === "automatic";
      const orderNum = `BLZ-2026-000${101 + current.orders.length}`;
      const routes = shop.printerRoutes || { bw: "", color: "", passport: "" };
      const detected = shop.detectedPrinters || [];
      const hwFallback = pickPreferredHardwarePrinter(detected);
      const rawRouteFallback = hasPassport
        ? routes.passport || routes.color || routes.bw || detected[0] || "Photo Printer"
        : body.hasColor
        ? routes.color || routes.bw || detected[0] || "Colour Printer"
        : routes.bw || routes.color || detected[0] || "B&W Printer";
      const routeFallback =
        isVirtualPrinterName(rawRouteFallback) && hwFallback && !isVirtualPrinterName(hwFallback)
          ? hwFallback
          : rawRouteFallback;

      const requestedPrinter = (body.targetPrinter || "").trim();
      const allowedPrinters = [routes.bw, routes.color, routes.passport, ...detected]
        .map((p) => (p || "").trim())
        .filter(Boolean);
      const targetPrinter =
        requestedPrinter &&
        allowedPrinters.includes(requestedPrinter) &&
        !(isVirtualPrinterName(requestedPrinter) && hwFallback && !isVirtualPrinterName(hwFallback))
          ? requestedPrinter
          : routeFallback;

      const status = isInStore
        ? "Awaiting Merchant Approval (In-Store)"
        : isPassportPaused
        ? "Paused (Manual Action)"
        : isAuto
        ? "Queued -> Printing"
        : "Awaiting Shop Approval";

      const pagesCount = Math.max(1, Number(body.pagesCount || body.sheetCount || 1));
      const copiesCount = Math.max(1, Number(body.copiesCount || 1));
      const printType =
        (body.printType || "").trim() ||
        (hasPassport ? "Passport Photo" : body.hasColor ? "A4 Colour" : "A4 B&W");

      const orderRecord = {
        number: orderNum,
        shopSlug: shop.slug,
        files: body.filesSummary || "Document Print",
        total,
        isPassportPhoto: hasPassport,
        pagesCount,
        copiesCount,
        printType,
        targetPrinter,
        utrNumber: hasValidUtr ? utrClean : undefined,
        status,
        createdAt: new Date().toISOString(),
      };

      const txRecord = {
        txRef: hasValidUtr ? `UTR-${utrClean}` : `TXN-BLZ-${9003 + current.transactions.length}`,
        shopSlug: shop.slug,
        orderNumber: orderNum,
        method: isInStore
          ? "In-Store Payment (Merchant Approval)"
          : body.method === "COUPON"
          ? "Coupon (₹0)"
          : `UPI (${body.upiApp || "UTR"}) · ${utrClean}`,
        amount: total,
        status: isInStore
          ? "Awaiting Merchant Approval"
          : isPassportPaused
          ? "Paid · Job Hold"
          : "Paid · Docs Purged",
        time: nowTime,
      };

      // Do not credit in-store revenue until shop merchant approves in admin panel
      if (!isInStore) {
        shop.revenueInr = Number((Number(shop.revenueInr || 0) + total).toFixed(2));
      }
      if (shop.inventory) {
        if (hasPassport) {
          shop.inventory.glossySheets = Math.max(0, shop.inventory.glossySheets - 1);
        } else {
          shop.inventory.a4Sheets = Math.max(
            0,
            shop.inventory.a4Sheets - Math.max(1, Number(body.sheetCount || 1))
          );
        }
      }

      current.orders.unshift(orderRecord);
      current.orders = current.orders.slice(0, 200);
      current.transactions.unshift(txRecord);
      current.transactions = current.transactions.slice(0, 300);

      await pool.query(
        `
        insert into public.blaze_platform_state (id, data, version, updated_at)
        values ('global', $1::jsonb, 1, now())
        on conflict (id) do update
        set data = excluded.data,
            version = public.blaze_platform_state.version + 1,
            updated_at = now()
        `,
        [JSON.stringify(current)]
      );

      // Save ephemeral print page images ONLY for immediate delivery to the shop's Print Bridge (auto-deleted on completion/15m expiry)
      if (Array.isArray(body.payloadPages) && body.payloadPages.length > 0) {
        const cleanPages = body.payloadPages
          .filter((p) => p && typeof p.dataUrl === "string" && p.dataUrl.startsWith("data:image/"))
          .slice(0, 15);
        if (cleanPages.length > 0) {
          await pool.query(
            `
            insert into public.blaze_ephemeral_jobs (order_number, shop_slug, payload_json, expires_at)
            values ($1, $2, $3::jsonb, now() + interval '15 minutes')
            on conflict (order_number) do update
            set payload_json = excluded.payload_json,
                expires_at = excluded.expires_at
            `,
            [orderNum, shop.slug, JSON.stringify(cleanPages)]
          );
        }
      }

      return NextResponse.json({ ok: true, order: orderRecord, tx: txRecord, isAuto });
    }

    // Legacy relational fallback if POSTGRES_URL isn't used
    if (!Array.isArray(body.docs) || body.docs.length === 0) {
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
    if (body.couponCode) {
      const { data: foundCoupon } = await supabase
        .from("coupons")
        .select("code, coupon_type, value_paise")
        .eq("shop_id", shop.id)
        .eq("code", body.couponCode.trim().toUpperCase())
        .eq("active", true)
        .maybeSingle();
      if (foundCoupon) {
        coupon = { code: foundCoupon.code, type: foundCoupon.coupon_type, valuePaise: foundCoupon.value_paise };
      }
    }

    const pricing = calculateOrderPricing(
      body.docs,
      { ratesPaise, duplexDiscountPaisePerSheet: 0, taxRatePercent: 0, minimumOrderPaise: 0 },
      coupon
    );

    const rawToken = crypto.randomBytes(24).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const orderNumber = `BLZ-${new Date().getFullYear()}-${crypto.randomInt(100000, 999999)}`;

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

    return NextResponse.json({ ok: true, order, pricing, trackingToken: rawToken });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Order processing failed";
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
