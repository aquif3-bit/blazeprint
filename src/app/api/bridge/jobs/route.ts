import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export async function GET(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const deviceSecret = process.env.BRIDGE_PAIRING_SECRET;
  const shopId = req.headers.get("x-shop-id");

  if (!deviceSecret || auth !== `Bearer ${deviceSecret}` || !shopId) {
    return NextResponse.json({ error: "Unauthorized print bridge" }, { status: 401 });
  }

  const supabase = createSupabaseAdminClient();
  await supabase.from("shops").update({ bridge_online: true }).eq("id", shopId);

  const { data: jobs, error } = await supabase
    .from("print_jobs")
    .select("id, order_id, order_file_id, printer_name, print_settings_json, job_status, idempotency_key")
    .eq("shop_id", shopId)
    .eq("job_status", "queued")
    .order("created_at", { ascending: true })
    .limit(10);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ jobs: jobs ?? [] });
}
