import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDbPool } from "@/lib/db";
import { getSeedPlatformState, getSessionFromRequest, normalizePlatformState } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const session = getSessionFromRequest(req);
  if (!session) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const pool = getDbPool();
  if (!pool) {
    return NextResponse.json({ ok: false, error: "Database not configured" }, { status: 503 });
  }

  try {
    const body = (await req.json().catch(() => ({}))) as { shopSlug?: string; days?: number };
    const targetSlug = session.role === "master" ? body.shopSlug : session.shopSlug;
    const daysToAdd = session.role === "master" ? Math.max(1, Number(body.days || 30)) : 30;

    if (!targetSlug) {
      return NextResponse.json({ ok: false, error: "Shop slug is required" }, { status: 400 });
    }

    await ensureDatabaseSchema(pool);
    const res = await pool.query(
      "select data from public.blaze_platform_state where id = 'global' limit 1"
    );
    const current = res.rows[0]?.data
      ? normalizePlatformState(res.rows[0].data)
      : getSeedPlatformState();

    const shop = current.shops.find((s) => s.slug === targetSlug);
    if (!shop) {
      return NextResponse.json({ ok: false, error: "Shop not found" }, { status: 404 });
    }

    const fee = shop.planRate || current.platform.baseMonthlyPrice || 499;
    shop.daysLeft = Math.max(0, Number(shop.daysLeft || 0)) + daysToAdd;
    shop.status = "active";
    shop.access.storefront = true;
    current.platform.subscriptionRevenueInr =
      Number(current.platform.subscriptionRevenueInr || 0) + fee;

    const nowTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    current.auditLogs = [
      {
        time: nowTime,
        actor: session.role === "master" ? "Master Admin" : shop.name,
        detail: `Subscription renewed +${daysToAdd} days (₹${fee}) for ${shop.name}.`,
      },
      ...(current.auditLogs || []),
    ].slice(0, 40);

    const updated = await pool.query(
      `
      insert into public.blaze_platform_state (id, data, version, updated_at)
      values ('global', $1::jsonb, 1, now())
      on conflict (id) do update
      set data = excluded.data,
          version = public.blaze_platform_state.version + 1,
          updated_at = now()
      returning version
      `,
      [JSON.stringify(current)]
    );

    return NextResponse.json({
      ok: true,
      daysLeft: shop.daysLeft,
      version: Number(updated.rows[0]?.version || 1),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Renewal update failed";
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
