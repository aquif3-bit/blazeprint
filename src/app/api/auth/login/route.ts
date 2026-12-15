import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDbPool } from "@/lib/db";
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  getSeedPlatformState,
  getSessionFromRequest,
  normalizePlatformState,
  signSessionToken,
  timingSafeEqualStr,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const session = getSessionFromRequest(req);
  if (!session) {
    return NextResponse.json(
      { ok: true, authenticated: false, role: null, shopSlug: null, email: null },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
  return NextResponse.json(
    {
      ok: true,
      authenticated: true,
      role: session.role,
      shopSlug: session.shopSlug ?? null,
      email: session.email,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { email?: string; password?: string };
    const email = (body.email || "").trim().toLowerCase();
    const password = body.password || "";

    if (!email || !password) {
      return NextResponse.json({ ok: false, error: "Email and password are required." }, { status: 400 });
    }

    let currentState = getSeedPlatformState();
    const pool = getDbPool();
    if (pool) {
      await ensureDatabaseSchema(pool);
      const res = await pool.query(
        "select data from public.blaze_platform_state where id = 'global' limit 1"
      );
      if (res.rows[0]?.data) {
        currentState = normalizePlatformState(res.rows[0].data);
      }
    }

    const masterEmail = (currentState.platform.masterEmail || "master@blazeprint.in").toLowerCase();
    const masterPass = currentState.platform.masterPass || "master@blazeprint.in";
    if (email === masterEmail && timingSafeEqualStr(password, masterPass)) {
      const token = signSessionToken({ role: "master", email: currentState.platform.masterEmail });
      return NextResponse.json(
        { ok: true, role: "master", shopSlug: null, email: currentState.platform.masterEmail },
        {
          headers: {
            "Set-Cookie": buildSessionCookieHeader(token),
            "Cache-Control": "no-store",
          },
        }
      );
    }

    const matchedShop = currentState.shops.find(
      (s) => s.adminEmail && s.adminEmail.toLowerCase() === email && timingSafeEqualStr(password, s.adminPass || "")
    );
    if (matchedShop) {
      const token = signSessionToken({
        role: "shop",
        shopSlug: matchedShop.slug,
        email: matchedShop.adminEmail,
      });
      return NextResponse.json(
        { ok: true, role: "shop", shopSlug: matchedShop.slug, email: matchedShop.adminEmail },
        {
          headers: {
            "Set-Cookie": buildSessionCookieHeader(token),
            "Cache-Control": "no-store",
          },
        }
      );
    }

    return NextResponse.json({ ok: false, error: "Invalid email/username or password." }, { status: 401 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Authentication failed";
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}

export async function DELETE() {
  return NextResponse.json(
    { ok: true },
    {
      headers: {
        "Set-Cookie": buildClearSessionCookieHeader(),
        "Cache-Control": "no-store",
      },
    }
  );
}
