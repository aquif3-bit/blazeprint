import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDbPool } from "@/lib/db";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { getSeedPlatformState, normalizePlatformState } from "@/lib/auth";
import { calculateOrderPricing, type DocumentPrintSpec } from "@/lib/pricing";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      action?: "create" | "payment_failed" | "retry" | "mark_failed";
      orderNumber?: string;
      reason?: string;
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
      docs?: DocumentPrintSpec[];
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
      if (body.couponCode) {
        const coupon = (shop.coupons || []).find(
          (c) => c.code.toUpperCase() === body.couponCode!.trim().toUpperCase()
        );
        if (coupon) {
          if (coupon.type === "free") total = 0;
          else if (coupon.type === "amount") total = Math.max(0, Number((total - coupon.value).toFixed(2)));
        }
      }

      const hasPassport = Boolean(body.isPassportPhoto);
      const isPassportPaused = hasPassport && shop.passportPrintMode === "manual";
      const isAuto = !isPassportPaused && shop.printMode === "automatic";
      const orderNum = `BLZ-2026-000${101 + current.orders.length}`;
      const routes = shop.printerRoutes || { bw: "", color: "", passport: "" };
      const detected = shop.detectedPrinters || [];
      const routeFallback = hasPassport
        ? routes.passport || routes.color || routes.bw || detected[0] || "Photo Printer"
        : body.hasColor
        ? routes.color || routes.bw || detected[0] || "Colour Printer"
        : routes.bw || routes.color || detected[0] || "B&W Printer";

      const requestedPrinter = (body.targetPrinter || "").trim();
      const allowedPrinters = [routes.bw, routes.color, routes.passport, ...detected]
        .map((p) => (p || "").trim())
        .filter(Boolean);
      const targetPrinter =
        requestedPrinter && allowedPrinters.includes(requestedPrinter)
          ? requestedPrinter
          : routeFallback;

      const status = isPassportPaused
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
        status,
        createdAt: new Date().toISOString(),
      };

      const txRecord = {
        txRef: `TXN-BLZ-${9003 + current.transactions.length}`,
        shopSlug: shop.slug,
        orderNumber: orderNum,
        method:
          body.method === "COUPON"
            ? "Coupon (₹0)"
            : `UPI (${body.upiApp || "Verified"})`,
        amount: total,
        status: isPassportPaused ? "Paid · Job Hold" : "Paid · Docs Purged",
        time: nowTime,
      };

      shop.revenueInr = Number((Number(shop.revenueInr || 0) + total).toFixed(2));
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
