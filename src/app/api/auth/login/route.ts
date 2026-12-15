import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDbPool } from "@/lib/db";
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  getSeedPlatformState,
  getSessionFromRequest,
  looksLikePhone,
  normalizePhoneDigits,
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
    const body = (await req.json()) as { email?: string; username?: string; password?: string };
    const rawIdentifier = (body.email || body.username || "").trim();
    const email = rawIdentifier.toLowerCase();
    const phoneDigits = looksLikePhone(rawIdentifier) ? normalizePhoneDigits(rawIdentifier) : "";
    const password = body.password || "";

    if (!rawIdentifier || !password) {
      return NextResponse.json(
        { ok: false, error: "Username (email or phone) and password are required." },
        { status: 400 }
      );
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

    const matchedShop = currentState.shops.find((s) => {
      const emailMatch = Boolean(s.adminEmail && s.adminEmail.trim().toLowerCase() === email);
      const shopPhoneDigits = normalizePhoneDigits(s.loginPhone || s.phone);
      const phoneMatch = Boolean(phoneDigits && shopPhoneDigits && phoneDigits === shopPhoneDigits);
      if (!emailMatch && !phoneMatch) return false;
      return timingSafeEqualStr(password, s.adminPass || "");
    });

    if (matchedShop) {
      const token = signSessionToken({
        role: "shop",
        shopSlug: matchedShop.slug,
        email: matchedShop.adminEmail || rawIdentifier,
      });
      return NextResponse.json(
        {
          ok: true,
          role: "shop",
          shopSlug: matchedShop.slug,
          shopName: matchedShop.name,
          email: matchedShop.adminEmail || rawIdentifier,
        },
        {
          headers: {
            "Set-Cookie": buildSessionCookieHeader(token),
            "Cache-Control": "no-store",
          },
        }
      );
    }

    return NextResponse.json({ ok: false, error: "Invalid email/phone or password." }, { status: 401 });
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
