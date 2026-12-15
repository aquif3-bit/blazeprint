import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDbPool } from "@/lib/db";
import {
  getSeedPlatformState,
  getSessionFromRequest,
  looksLikePhone,
  normalizePhoneDigits,
  normalizePlatformState,
  sanitizeStateForSession,
  type PlatformState,
  type StoreRecord,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

async function syncShopsTable(pool: NonNullable<ReturnType<typeof getDbPool>>, shops: StoreRecord[]) {
  for (const shop of shops) {
    if (!shop.slug || !shop.name) continue;
    const safeStatus = shop.status === "suspended" ? "suspended" : "active";
    await pool.query(
      `
      insert into public.shops (
        name, slug, logo_url, description, welcome_title, welcome_message, phone, email, address, city, lat, lng,
        operating_hours, status, upi_id, custom_qr_url, bridge_online, pairing_code, detected_printers
      )
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19::jsonb)
      on conflict (slug) do update
      set name = excluded.name,
          logo_url = excluded.logo_url,
          description = excluded.description,
          welcome_title = excluded.welcome_title,
          welcome_message = excluded.welcome_message,
          phone = excluded.phone,
          email = excluded.email,
          address = excluded.address,
          city = excluded.city,
          lat = excluded.lat,
          lng = excluded.lng,
          operating_hours = excluded.operating_hours,
          status = excluded.status,
          upi_id = excluded.upi_id,
          custom_qr_url = excluded.custom_qr_url,
          bridge_online = excluded.bridge_online,
          pairing_code = coalesce(public.shops.pairing_code, excluded.pairing_code),
          detected_printers = excluded.detected_printers,
          updated_at = now()
      `,
      [
        shop.name,
        shop.slug,
        shop.customLogoUrl ?? null,
        shop.description || null,
        shop.name,
        shop.welcome ?? `Welcome to ${shop.name}! Upload documents and print via QR.`,
        shop.phone || null,
        shop.adminEmail ?? null,
        shop.address || null,
        shop.city || null,
        typeof shop.lat === "number" ? shop.lat : null,
        typeof shop.lng === "number" ? shop.lng : null,
        shop.timings || null,
        safeStatus,
        shop.upiId ?? null,
        shop.customQrUrl ?? null,
        Boolean(shop.printerOnline),
        shop.pairingCode ?? null,
        JSON.stringify(Array.isArray(shop.detectedPrinters) ? shop.detectedPrinters : []),
      ]
    );
  }
}

export async function GET(req: Request) {
  const session = getSessionFromRequest(req);
  const pool = getDbPool();
  if (!pool) {
    const seed = getSeedPlatformState();
    return NextResponse.json(
      {
        ok: true,
        configured: false,
        initialized: false,
        version: 0,
        role: session?.role ?? null,
        sessionShopSlug: session?.shopSlug ?? null,
        state: sanitizeStateForSession(seed, session),
      },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
    );
  }

  try {
    await ensureDatabaseSchema(pool);
    const result = await pool.query(
      "select data, version, updated_at from public.blaze_platform_state where id = 'global' limit 1"
    );

    if (result.rows.length === 0) {
      const seed = getSeedPlatformState();
      await pool.query(
        `
        insert into public.blaze_platform_state (id, data, version, updated_at)
        values ('global', $1::jsonb, 1, now())
        on conflict (id) do nothing
        `,
        [JSON.stringify(seed)]
      );
      await syncShopsTable(pool, seed.shops);
      return NextResponse.json(
        {
          ok: true,
          configured: true,
          initialized: true,
          version: 1,
          role: session?.role ?? null,
          sessionShopSlug: session?.shopSlug ?? null,
          state: sanitizeStateForSession(seed, session),
        },
        { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
      );
    }

    const row = result.rows[0];
    const normalized = normalizePlatformState(row.data);
    // Keep any shop marked online if its Print Bridge pinged within the last 90s (prevents UI blinking)
    const nowMs = Date.now();
    normalized.shops = normalized.shops.map((s) => {
      const seenMs = s.bridgeLastSeen ? Date.parse(s.bridgeLastSeen) : 0;
      const recentlySeen = Boolean(seenMs && nowMs - seenMs < 90_000);
      return recentlySeen && !s.printerOnline ? { ...s, printerOnline: true } : s;
    });
    return NextResponse.json(
      {
        ok: true,
        configured: true,
        initialized: true,
        version: Number(row.version),
        updatedAt: row.updated_at,
        role: session?.role ?? null,
        sessionShopSlug: session?.shopSlug ?? null,
        state: sanitizeStateForSession(normalized, session),
      },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database read error";
    return NextResponse.json({ ok: false, configured: true, error: message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const session = getSessionFromRequest(req);
  if (!session) {
    return NextResponse.json(
      { ok: false, error: "Authentication required to modify platform or store state." },
      { status: 401 }
    );
  }

  const pool = getDbPool();
  if (!pool) {
    return NextResponse.json(
      { ok: false, configured: false, error: "POSTGRES_URL is not configured on Vercel" },
      { status: 503 }
    );
  }

  try {
    const incoming = (await req.json()) as Partial<PlatformState>;
    if (!incoming || !Array.isArray(incoming.shops)) {
      return NextResponse.json({ ok: false, error: "Invalid state payload" }, { status: 400 });
    }

    await ensureDatabaseSchema(pool);
    const existingRes = await pool.query(
      "select data from public.blaze_platform_state where id = 'global' limit 1"
    );
    const current = existingRes.rows[0]?.data
      ? normalizePlatformState(existingRes.rows[0].data)
      : getSeedPlatformState();

    let nextState: PlatformState;

    if (session.role === "master") {
      const existingBySlug = new Map(current.shops.map((s) => [s.slug, s]));
      const pendingBySlug = new Map(
        current.pendingShops.map((p) => [String(p.slug || ""), p as Record<string, unknown>])
      );
      const mergedShops = incoming.shops.map((s) => {
        const prev = existingBySlug.get(s.slug);
        const prevPend = pendingBySlug.get(s.slug);
        const resolvedPass =
          s.adminPass && s.adminPass.trim()
            ? s.adminPass
            : prev?.adminPass || (typeof prevPend?.pass === "string" && prevPend.pass) || "BlazeShop#2026";
        const resolvedPhone =
          s.phone !== undefined ? s.phone : prev?.phone ?? (typeof prevPend?.phone === "string" ? prevPend.phone : "");
        return {
          ...prev,
          ...s,
          // Never allow stale browser state pushes to overwrite live Print Bridge connection status
          printerOnline: prev ? prev.printerOnline : Boolean(s.printerOnline),
          bridgeLastSeen: prev ? prev.bridgeLastSeen : s.bridgeLastSeen ?? null,
          bridgeOs: prev ? prev.bridgeOs : s.bridgeOs ?? "",
          detectedPrinters:
            Array.isArray(prev?.detectedPrinters) && prev.detectedPrinters.length > 0 && (!Array.isArray(s.detectedPrinters) || s.detectedPrinters.length === 0)
              ? prev.detectedPrinters
              : s.detectedPrinters,
          phone: resolvedPhone,
          loginPhone:
            s.loginPhone ||
            (looksLikePhone(s.adminEmail) ? normalizePhoneDigits(s.adminEmail) : "") ||
            (resolvedPhone ? normalizePhoneDigits(resolvedPhone) : prev?.loginPhone || ""),
          timings: s.timings ?? prev?.timings ?? (typeof prevPend?.timings === "string" ? prevPend.timings : ""),
          description:
            s.description ?? prev?.description ?? (typeof prevPend?.description === "string" ? prevPend.description : ""),
          photoUrl:
            s.photoUrl !== undefined
              ? s.photoUrl
              : prev?.photoUrl ?? (typeof prevPend?.photoUrl === "string" ? prevPend.photoUrl : null),
          adminPass: resolvedPass,
          pairingCode:
            s.pairingCode || prev?.pairingCode || (typeof prevPend?.pairingCode === "string" ? prevPend.pairingCode : undefined),
        };
      });

      const mergedPending = Array.isArray(incoming.pendingShops)
        ? incoming.pendingShops.map((p) => {
            const pObj = p as Record<string, unknown>;
            const prevP = current.pendingShops.find((x) => x.id === pObj.id) as Record<string, unknown> | undefined;
            return { ...prevP, ...pObj, pass: pObj.pass || prevP?.pass || "BlazeShop#2026" };
          })
        : current.pendingShops;

      nextState = normalizePlatformState({
        shops: mergedShops,
        platform: {
          ...current.platform,
          ...(incoming.platform || {}),
          masterPass:
            incoming.platform?.masterPass && incoming.platform.masterPass.trim()
              ? incoming.platform.masterPass
              : current.platform.masterPass,
          supabaseAnonKey:
            incoming.platform?.supabaseAnonKey &&
            incoming.platform.supabaseAnonKey !== "***configured***"
              ? incoming.platform.supabaseAnonKey
              : current.platform.supabaseAnonKey,
        },
        pendingShops: mergedPending,
        orders: Array.isArray(incoming.orders) ? incoming.orders : current.orders,
        transactions: Array.isArray(incoming.transactions) ? incoming.transactions : current.transactions,
        auditLogs: Array.isArray(incoming.auditLogs) ? incoming.auditLogs : current.auditLogs,
      });
    } else {
      const targetSlug = session.shopSlug;
      const incomingShop = incoming.shops.find((s) => s.slug === targetSlug);
      if (!targetSlug || !incomingShop) {
        return NextResponse.json({ ok: false, error: "Forbidden: cannot edit other stores." }, { status: 403 });
      }

      // Guard against duplicate login credentials across different stores
      const nextAdminEmail = (incomingShop.adminEmail || "").trim().toLowerCase();
      if (
        nextAdminEmail &&
        (nextAdminEmail === current.platform.masterEmail.toLowerCase() ||
          current.shops.some((other) => other.slug !== targetSlug && other.adminEmail?.toLowerCase() === nextAdminEmail))
      ) {
        return NextResponse.json(
          { ok: false, error: "This login username is already assigned to another store." },
          { status: 409 }
        );
      }

      const nextShops = current.shops.map((prev) => {
        if (prev.slug !== targetSlug) return prev;
        const resolvedPhone = incomingShop.phone !== undefined ? incomingShop.phone : prev.phone;
        const resolvedAdmin = incomingShop.adminEmail || prev.adminEmail;
        return {
          ...prev,
          name: incomingShop.name || prev.name,
          address: incomingShop.address !== undefined ? incomingShop.address : prev.address,
          city: incomingShop.city ?? prev.city,
          lat: typeof incomingShop.lat === "number" ? incomingShop.lat : incomingShop.lat === null ? null : prev.lat,
          lng: typeof incomingShop.lng === "number" ? incomingShop.lng : incomingShop.lng === null ? null : prev.lng,
          phone: resolvedPhone,
          loginPhone: looksLikePhone(resolvedAdmin)
            ? normalizePhoneDigits(resolvedAdmin)
            : resolvedPhone
            ? normalizePhoneDigits(resolvedPhone)
            : prev.loginPhone || "",
          timings: incomingShop.timings !== undefined ? incomingShop.timings : prev.timings,
          description: incomingShop.description !== undefined ? incomingShop.description : prev.description,
          photoUrl: incomingShop.photoUrl !== undefined ? incomingShop.photoUrl : prev.photoUrl,
          welcome: incomingShop.welcome ?? prev.welcome,
          upiId: incomingShop.upiId || prev.upiId,
          customQrUrl: incomingShop.customQrUrl !== undefined ? incomingShop.customQrUrl : prev.customQrUrl,
          customLogoUrl: incomingShop.customLogoUrl !== undefined ? incomingShop.customLogoUrl : prev.customLogoUrl,
          printerOnline: prev.printerOnline,
          bridgeLastSeen: prev.bridgeLastSeen,
          bridgeOs: prev.bridgeOs,
          printMode: incomingShop.printMode || prev.printMode,
          passportPrintMode: incomingShop.passportPrintMode || prev.passportPrintMode,
          passportPaperType: incomingShop.passportPaperType || prev.passportPaperType,
          passportCustomPaper: incomingShop.passportCustomPaper ?? prev.passportCustomPaper,
          detectedPrinters:
            Array.isArray(incomingShop.detectedPrinters) && incomingShop.detectedPrinters.length > 0
              ? Array.from(new Set([...(prev.detectedPrinters || []), ...incomingShop.detectedPrinters]))
              : prev.detectedPrinters,
          printerRoutes: incomingShop.printerRoutes || prev.printerRoutes,
          inventory: incomingShop.inventory || prev.inventory,
          rates: prev.access.canEditPricing ? incomingShop.rates || prev.rates : prev.rates,
          coupons: Array.isArray(incomingShop.coupons) ? incomingShop.coupons : prev.coupons,
          adminEmail: resolvedAdmin,
          adminPass:
            incomingShop.adminPass && incomingShop.adminPass.trim()
              ? incomingShop.adminPass
              : prev.adminPass,
        };
      });

      const otherOrders = current.orders.filter((o) => o.shopSlug !== targetSlug);
      const shopOrders = Array.isArray(incoming.orders)
        ? incoming.orders.filter((o) => o.shopSlug === targetSlug)
        : current.orders.filter((o) => o.shopSlug === targetSlug);

      const otherTx = current.transactions.filter((t) => t.shopSlug !== targetSlug);
      const shopTx = Array.isArray(incoming.transactions)
        ? incoming.transactions.filter((t) => t.shopSlug === targetSlug)
        : current.transactions.filter((t) => t.shopSlug === targetSlug);

      nextState = {
        ...current,
        shops: nextShops,
        orders: [...shopOrders, ...otherOrders].slice(0, 400),
        transactions: [...shopTx, ...otherTx].slice(0, 500),
      };
    }

    const upsertState = await pool.query(
      `
      insert into public.blaze_platform_state (id, data, version, updated_at)
      values ('global', $1::jsonb, 1, now())
      on conflict (id) do update
      set data = excluded.data,
          version = public.blaze_platform_state.version + 1,
          updated_at = now()
      returning version, updated_at
      `,
      [JSON.stringify(nextState)]
    );

    await syncShopsTable(pool, nextState.shops);

    const row = upsertState.rows[0];
    return NextResponse.json({
      ok: true,
      configured: true,
      version: Number(row.version),
      updatedAt: row.updated_at,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database write error";
    return NextResponse.json({ ok: false, configured: true, error: message }, { status: 500 });
  }
}
