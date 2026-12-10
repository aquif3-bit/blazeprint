import { NextResponse } from "next/server";
import QRCode from "qrcode";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const text = searchParams.get("text")?.trim();
  if (!text) {
    return NextResponse.json({ error: "Missing text query parameter" }, { status: 400 });
  }

  const svg = await QRCode.toString(text, {
    type: "svg",
    margin: 2,
    width: 240,
    errorCorrectionLevel: "M",
    color: {
      dark: "#19243A",
      light: "#FFFFFF",
    },
  });

  return new NextResponse(svg, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
