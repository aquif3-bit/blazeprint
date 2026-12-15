import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDbPool } from "@/lib/db";
import { getSeedPlatformState, normalizePlatformState, timingSafeEqualStr } from "@/lib/auth";
import { isVirtualPrinterName, pickPreferredHardwarePrinter } from "@/lib/printer-utils";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const pool = getDbPool();
  if (!pool) {
    return NextResponse.json({ ok: false, error: "POSTGRES_URL is not configured" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      shopSlug?: string;
      pairingCode?: string;
      status?: "online" | "offline" | "uninstalled";
      online?: boolean;
      printers?: string[];
      detectedPrinters?: string[];
      printerRoutes?: { bw?: string; color?: string; passport?: string };
      os?: string;
    };

    const pairingCode = (body.pairingCode || "").trim().toUpperCase();
    const shopSlug = (body.shopSlug || "").trim().toLowerCase();
    const auth = req.headers.get("authorization") ?? "";
    const deviceSecret = process.env.BRIDGE_PAIRING_SECRET || "";
    const hasSecretAuth = Boolean(deviceSecret && timingSafeEqualStr(auth, `Bearer ${deviceSecret}`));

    if (!hasSecretAuth && !pairingCode) {
      return NextResponse.json({ ok: false, error: "Pairing code or device secret required" }, { status: 401 });
    }

    await ensureDatabaseSchema(pool);
    const res = await pool.query(
      "select data from public.blaze_platform_state where id = 'global' limit 1"
    );
    const current = res.rows[0]?.data
      ? normalizePlatformState(res.rows[0].data)
      : getSeedPlatformState();

    const shop = current.shops.find((s) => {
      const slugMatch = !shopSlug || s.slug.toLowerCase() === shopSlug;
      if (!slugMatch) return false;
      if (hasSecretAuth) return Boolean(shopSlug);
      return (s.pairingCode || "").toUpperCase() === pairingCode;
    });

    if (!shop) {
      return NextResponse.json({ ok: false, error: "Invalid shop slug or pairing code" }, { status: 401 });
    }

    const nextOnline =
      body.status === "online" || (body.status === undefined && body.online === true);
    shop.printerOnline = nextOnline;
    if (body.os) shop.bridgeOs = nextOnline ? String(body.os).slice(0, 80) : "";
    shop.bridgeLastSeen = nextOnline ? new Date().toISOString() : null;

    const rawPrinters = Array.isArray(body.printers)
      ? body.printers
      : Array.isArray(body.detectedPrinters)
      ? body.detectedPrinters
      : null;

    if (rawPrinters) {
      const cleanPrinters = Array.from(
        new Set(rawPrinters.map((p) => String(p || "").trim()).filter(Boolean))
      ).slice(0, 30);
      shop.detectedPrinters = cleanPrinters;
      if (cleanPrinters.length > 0) {
        const hwDefault = pickPreferredHardwarePrinter(cleanPrinters, body.printerRoutes?.bw);
        const pickRoute = (cur?: string, reqRoute?: string) => {
          const r = String(cur || reqRoute || "").trim();
          if (r && !isVirtualPrinterName(r) && cleanPrinters.includes(r)) return r;
          return hwDefault || cleanPrinters[0];
        };
        shop.printerRoutes = {
          bw: pickRoute(shop.printerRoutes?.bw, body.printerRoutes?.bw),
          color: pickRoute(shop.printerRoutes?.color, body.printerRoutes?.color),
          passport: pickRoute(shop.printerRoutes?.passport, body.printerRoutes?.passport),
        };
      }
    } else if (body.status === "uninstalled") {
      shop.detectedPrinters = [];
    }

    const nowTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    current.auditLogs = [
      {
        time: nowTime,
        actor: "Print Bridge",
        detail: `${shop.name} bridge reported ${body.status || (nextOnline ? "online" : "offline")} (${shop.detectedPrinters.length} printer(s)${shop.bridgeOs ? `, ${shop.bridgeOs}` : ""}).`,
      },
      ...(current.auditLogs || []),
    ].slice(0, 40);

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

    await pool.query(
      `
      update public.shops
      set bridge_online = $2,
          detected_printers = $3::jsonb,
          bridge_os = $4,
          bridge_last_seen = $5,
          updated_at = now()
      where slug = $1
      `,
      [
        shop.slug,
        shop.printerOnline,
        JSON.stringify(shop.detectedPrinters),
        shop.bridgeOs || null,
        shop.bridgeLastSeen,
      ]
    );

    return NextResponse.json({
      ok: true,
      shopSlug: shop.slug,
      shopName: shop.name,
      printerOnline: shop.printerOnline,
      detectedPrinters: shop.detectedPrinters,
      printerRoutes: shop.printerRoutes,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Heartbeat failed";
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
