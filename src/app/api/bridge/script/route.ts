import { ensureDatabaseSchema, getDbPool } from "@/lib/db";
import { getSeedPlatformState, getSessionFromRequest, normalizePlatformState } from "@/lib/auth";
import {
  generateUnixShellBridgeScript,
  generateWindowsBatchBridgeScript,
} from "@/lib/bridge-scripts";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const slug = (url.searchParams.get("slug") || "").trim().toLowerCase();
  const osType = (url.searchParams.get("os") || "windows").trim().toLowerCase();
  const codeParam = (url.searchParams.get("code") || "").trim().toUpperCase();
  const session = getSessionFromRequest(req);

  let current = getSeedPlatformState();
  const pool = getDbPool();
  if (pool) {
    try {
      await ensureDatabaseSchema(pool);
      const res = await pool.query(
        "select data from public.blaze_platform_state where id = 'global' limit 1"
      );
      if (res.rows[0]?.data) current = normalizePlatformState(res.rows[0].data);
    } catch {
      // use seed fallback
    }
  }

  const targetSlug = slug || session?.shopSlug || current.shops[0].slug;
  const shop = current.shops.find((s) => s.slug.toLowerCase() === targetSlug);
  if (!shop) {
    return new Response("Store not found", { status: 404 });
  }

  const isAuthorizedSession =
    session?.role === "master" || (session?.role === "shop" && session.shopSlug === shop.slug);
  const isCodeValid = Boolean(codeParam && codeParam === (shop.pairingCode || "").toUpperCase());

  if (!isAuthorizedSession && !isCodeValid) {
    return new Response("Unauthorized: Please sign in as Store Admin to download your store Print Bridge script.", {
      status: 401,
    });
  }

  const origin =
    url.origin && !url.origin.includes("localhost")
      ? url.origin
      : process.env.NEXT_PUBLIC_APP_URL || url.origin || "https://blazeprint.vercel.app";

  const params = {
    shopSlug: shop.slug,
    shopName: shop.name,
    pairingCode: shop.pairingCode || "BLZ-8492",
    apiUrl: origin,
    bwPrinter: shop.printerRoutes?.bw || "",
    colorPrinter: shop.printerRoutes?.color || "",
    passportPrinter: shop.printerRoutes?.passport || "",
  };

  if (osType === "mac" || osType === "macos" || osType === "linux" || osType === "unix") {
    const ext = osType === "mac" || osType === "macos" ? "command" : "sh";
    const body = generateUnixShellBridgeScript(params);
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "text/x-shellscript; charset=utf-8",
        "Content-Disposition": `attachment; filename="BlazePrintBridge-${shop.slug}.${ext}"`,
        "Cache-Control": "no-store",
      },
    });
  }

  const batBody = generateWindowsBatchBridgeScript(params).replace(/\r?\n/g, "\r\n");
  return new Response(batBody, {
    status: 200,
    headers: {
      "Content-Type": "application/x-msdos-program; charset=utf-8",
      "Content-Disposition": `attachment; filename="BlazePrintBridge-${shop.slug}.bat"`,
      "Cache-Control": "no-store",
    },
  });
}
