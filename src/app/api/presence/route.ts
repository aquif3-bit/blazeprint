import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDbPool } from "@/lib/db";
import { getSeedPlatformState, normalizePlatformState } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const shopSlug = (url.searchParams.get("shopSlug") || "").trim().toLowerCase();
  if (!shopSlug) {
    return NextResponse.json({ ok: false, error: "shopSlug is required" }, { status: 400 });
  }

  const pool = getDbPool();
  if (!pool) {
    return NextResponse.json(
      { ok: true, viewingCount: 0, uploadingCount: 0, printingCount: 0, totalActive: 0, previewDrops: 0 },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    await ensureDatabaseSchema(pool);
    await pool.query(
      "delete from public.blaze_store_presence where updated_at < now() - interval '40 seconds'"
    );
    const res = await pool.query(
      `
      select stage, count(*)::int as cnt
      from public.blaze_store_presence
      where shop_slug = $1
        and updated_at >= now() - interval '35 seconds'
      group by stage
      `,
      [shopSlug]
    );

    let viewingCount = 0;
    let uploadingCount = 0;
    let printingCount = 0;
    for (const row of res.rows) {
      if (row.stage === "uploading") uploadingCount += Number(row.cnt || 0);
      else if (row.stage === "printing") printingCount += Number(row.cnt || 0);
      else viewingCount += Number(row.cnt || 0);
    }

    const stRes = await pool.query(
      "select data from public.blaze_platform_state where id = 'global' limit 1"
    );
    const current = stRes.rows[0]?.data ? normalizePlatformState(stRes.rows[0].data) : getSeedPlatformState();
    const matched = current.shops.find((s) => s.slug.toLowerCase() === shopSlug);

    return NextResponse.json(
      {
        ok: true,
        viewingCount,
        uploadingCount,
        printingCount,
        totalActive: viewingCount + uploadingCount + printingCount,
        previewDrops: Number(matched?.previewDrops || 0),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Presence read error";
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const pool = getDbPool();
  if (!pool) return NextResponse.json({ ok: true });

  try {
    const body = (await req.json()) as {
      shopSlug?: string;
      viewerId?: string;
      stage?: "viewing" | "uploading" | "printing" | "preview_drop" | "leave";
      fileCount?: number;
    };
    const shopSlug = (body.shopSlug || "").trim().toLowerCase();
    const viewerId = (body.viewerId || "").trim().slice(0, 80);
    if (!shopSlug || !viewerId) {
      return NextResponse.json({ ok: false, error: "shopSlug and viewerId are required" }, { status: 400 });
    }

    await ensureDatabaseSchema(pool);

    if (body.stage === "leave") {
      await pool.query(
        "delete from public.blaze_store_presence where shop_slug = $1 and viewer_id = $2",
        [shopSlug, viewerId]
      );
      return NextResponse.json({ ok: true });
    }

    if (body.stage === "preview_drop") {
      const stRes = await pool.query(
        "select data from public.blaze_platform_state where id = 'global' limit 1"
      );
      if (stRes.rows[0]?.data) {
        const current = normalizePlatformState(stRes.rows[0].data);
        const shop = current.shops.find((s) => s.slug.toLowerCase() === shopSlug);
        if (shop) {
          shop.previewDrops = Number(shop.previewDrops || 0) + 1;
          await pool.query(
            `
            update public.blaze_platform_state
            set data = $1::jsonb, version = version + 1, updated_at = now()
            where id = 'global'
            `,
            [JSON.stringify(current)]
          );
        }
      }
      await pool.query(
        "delete from public.blaze_store_presence where shop_slug = $1 and viewer_id = $2",
        [shopSlug, viewerId]
      );
      return NextResponse.json({ ok: true });
    }

    const stage =
      body.stage === "uploading" || body.stage === "printing" ? body.stage : "viewing";
    const fileCount = Math.max(0, Math.min(100, Number(body.fileCount || 0)));

    await pool.query(
      `
      insert into public.blaze_store_presence (shop_slug, viewer_id, stage, file_count, updated_at)
      values ($1, $2, $3, $4, now())
      on conflict (shop_slug, viewer_id) do update
      set stage = excluded.stage,
          file_count = excluded.file_count,
          updated_at = now()
      `,
      [shopSlug, viewerId, stage, fileCount]
    );

    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Presence write error";
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
