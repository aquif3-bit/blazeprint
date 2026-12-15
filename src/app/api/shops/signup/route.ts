import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDbPool } from "@/lib/db";
import {
  generatePairingCode,
  getSeedPlatformState,
  normalizePlatformState,
  RESERVED_SLUGS,
  toSafeSlug,
  type StoreRecord,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const pool = getDbPool();
  if (!pool) {
    return NextResponse.json(
      { ok: false, error: "POSTGRES_URL is not configured on server." },
      { status: 503 }
    );
  }

  try {
    const body = (await req.json()) as {
      name?: string;
      slug?: string;
      city?: string;
      address?: string;
      lat?: number | string | null;
      lng?: number | string | null;
      email?: string;
      upiId?: string;
      phone?: string;
      pass?: string;
    };

    const name = (body.name || "").trim();
    const email = (body.email || "").trim().toLowerCase();
    const address = (body.address || body.city || "").trim() || "India";
    const city = (body.city || address.split(",")[0] || "").trim();
    const upiId = (body.upiId || "").trim();
    const phone = (body.phone || "").trim() || "+91 90000 00000";
    const pass = (body.pass || "").trim() || "BlazeShop#2026";

    const parsedLat =
      body.lat !== undefined && body.lat !== null && body.lat !== "" ? Number(body.lat) : null;
    const parsedLng =
      body.lng !== undefined && body.lng !== null && body.lng !== "" ? Number(body.lng) : null;
    const lat = parsedLat !== null && Number.isFinite(parsedLat) && parsedLat >= -90 && parsedLat <= 90 ? parsedLat : null;
    const lng = parsedLng !== null && Number.isFinite(parsedLng) && parsedLng >= -180 && parsedLng <= 180 ? parsedLng : null;

    if (!name || !email || !email.includes("@")) {
      return NextResponse.json(
        { ok: false, error: "Valid Shop Name and Owner Email are required." },
        { status: 400 }
      );
    }

    await ensureDatabaseSchema(pool);
    const existingRes = await pool.query(
      "select data from public.blaze_platform_state where id = 'global' limit 1"
    );
    const current = existingRes.rows[0]?.data
      ? normalizePlatformState(existingRes.rows[0].data)
      : getSeedPlatformState();

    const duplicateEmail =
      current.shops.some((s) => s.adminEmail.toLowerCase() === email) ||
      current.pendingShops.some((p) => String(p.email || "").toLowerCase() === email) ||
      current.platform.masterEmail.toLowerCase() === email;

    if (duplicateEmail) {
      return NextResponse.json(
        { ok: false, error: "An account or pending application with this email already exists." },
        { status: 409 }
      );
    }

    let baseSlug = toSafeSlug(body.slug || name) || `shop-${Date.now()}`;
    if (RESERVED_SLUGS.has(baseSlug)) baseSlug = `${baseSlug}-store`;
    let slug = baseSlug;
    let suffix = 2;
    while (
      RESERVED_SLUGS.has(slug) ||
      current.shops.some((s) => s.slug === slug) ||
      current.pendingShops.some((p) => p.slug === slug)
    ) {
      slug = `${baseSlug}-${suffix++}`;
    }

    const pairingCode = generatePairingCode(slug);
    const assignedUpi = upiId || `${slug}@okicici`;
    const nowTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

    let approved = false;
    if (current.platform.autoApproveShops) {
      approved = true;
      const newShop: StoreRecord = {
        id: String(Math.floor(1000 + Math.random() * 9000)),
        slug,
        name,
        address,
        city,
        lat,
        lng,
        phone,
        welcome: `Welcome to ${name}! Upload documents and print via QR.`,
        status: "active",
        printerOnline: false,
        printMode: "automatic",
        passportPrintMode: "manual",
        passportPaperType: "Premium Glossy",
        passportCustomPaper: "",
        detectedPrinters: [],
        printerRoutes: { bw: "", color: "", passport: "" },
        bridgeOs: "",
        bridgeLastSeen: null,
        pairingCode,
        inventory: { a4Sheets: 500, glossySheets: 50, blackTonerPct: 100, colorInkPct: 100 },
        upiId: assignedUpi,
        customQrUrl: null,
        customLogoUrl: null,
        daysLeft: 30,
        planRate: current.platform.baseMonthlyPrice || 499,
        revenueInr: 0,
        adminEmail: email,
        adminPass: pass,
        access: { storefront: true, otherServices: true, canEditPricing: true },
        rates: {
          a4Bw: 1,
          a4Color: 5,
          a3Bw: 3,
          a3Color: 12,
          a5Bw: 1,
          a5Color: 3,
          aadhaarA4: 20,
          aadhaarPvc: 50,
          passport3: 30,
          passport6: 50,
          passport9: 70,
        },
        coupons: [{ code: "TESTPRINT", type: "free", value: 0 }],
      };

      current.shops.push(newShop);
      current.auditLogs = [
        { time: nowTime, actor: "Onboarding", detail: `Auto-approved shop "${name}" at /${slug}.` },
        ...(current.auditLogs || []),
      ].slice(0, 40);

      await pool.query(
        `
        insert into public.shops (name, slug, welcome_title, welcome_message, phone, email, address, city, lat, lng, status, upi_id, bridge_online, pairing_code)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'active', $11, false, $12)
        on conflict (slug) do nothing
        `,
        [name, slug, name, newShop.welcome, phone, email, address, city, lat, lng, assignedUpi, pairingCode]
      );
    } else {
      current.pendingShops.unshift({
        id: "pend-" + Math.random().toString(36).slice(2, 8),
        name,
        slug,
        city: address,
        lat,
        lng,
        phone,
        email,
        pass,
        upiId: assignedUpi,
        pairingCode,
        status: "Pending Approval",
        createdAt: new Date().toISOString(),
      });
      current.auditLogs = [
        { time: nowTime, actor: "Shop Signup", detail: `Submitted "${name}" (awaiting approval, /${slug}).` },
        ...(current.auditLogs || []),
      ].slice(0, 40);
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

    return NextResponse.json({
      ok: true,
      approved,
      slug,
      name,
      lat,
      lng,
      pairingCode,
      customPath: `/${slug}`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Signup failed";
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
