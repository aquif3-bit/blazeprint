import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export async function GET(req: Request) {
  const auth = req.headers.get("authorization");
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = createSupabaseAdminClient();
  const { data: expiredFiles } = await supabase
    .from("order_files")
    .select("id, storage_path, preview_storage_path")
    .limit(100);

  if (expiredFiles && expiredFiles.length > 0) {
    const paths = expiredFiles.flatMap((f) => [f.storage_path, f.preview_storage_path].filter(Boolean) as string[]);
    if (paths.length > 0) {
      await supabase.storage.from("print-documents").remove(paths);
    }
    await supabase
      .from("order_files")
      .delete()
      .in("id", expiredFiles.map((f) => f.id));
  }

  return NextResponse.json({ cleaned: expiredFiles?.length ?? 0 });
}
