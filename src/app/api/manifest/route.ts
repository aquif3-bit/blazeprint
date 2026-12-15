import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDbPool } from "@/lib/db";
import { getSeedPlatformState, normalizePlatformState } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const slug = (url.searchParams.get("slug") || "").trim().toLowerCase();
  const mode = (url.searchParams.get("mode") || "store").trim().toLowerCase();

  let name = "Blaze Print — Smart QR Printing";
  let shortName = "Blaze Print";
  let startUrl = "/";

  if (slug) {
    let shopName = "";
    const pool = getDbPool();
    if (pool) {
      try {
        await ensureDatabaseSchema(pool);
        const res = await pool.query(
          "select data from public.blaze_platform_state where id = 'global' limit 1"
        );
        const st = res.rows[0]?.data ? normalizePlatformState(res.rows[0].data) : getSeedPlatformState();
        const found = st.shops.find((s) => s.slug.toLowerCase() === slug);
        if (found) shopName = found.name;
      } catch {
        // ignore and fallback
      }
    }
    if (!shopName) {
      shopName = slug
        .split("-")
        .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ""))
        .join(" ");
    }
    if (mode === "dashboard") {
      name = `${shopName} — Live Dashboard`;
      shortName = `${shopName.slice(0, 10)} Dash`;
      startUrl = "/admin";
    } else {
      name = `${shopName} — Blaze Print`;
      shortName = shopName.slice(0, 14) || "Blaze Print";
      startUrl = `/${encodeURIComponent(slug)}`;
    }
  } else if (mode === "dashboard") {
    name = "Blaze Print — Shop Live Dashboard";
    shortName = "Blaze Dash";
    startUrl = "/admin";
  }

  return NextResponse.json(
    {
      name,
      short_name: shortName,
      description: "Zero-storage QR smart document, Aadhaar, and Passport Photo printing.",
      start_url: startUrl,
      scope: "/",
      display: "standalone",
      background_color: "#F5F8FF",
      theme_color: "#2457E6",
      orientation: mode === "dashboard" ? "any" : "portrait-primary",
      icons: [
        {
          src: "/icon.svg",
          sizes: "any",
          type: "image/svg+xml",
          purpose: "any maskable",
        },
      ],
    },
    {
      headers: {
        "Content-Type": "application/manifest+json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    }
  );
}
