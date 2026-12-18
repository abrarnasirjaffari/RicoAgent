import { NextRequest, NextResponse } from "next/server";
import { getLiveScreenRadar } from "@/lib/live/screen-radar";

export const dynamic = "force-dynamic";

export async function GET() {
  const snap = getLiveScreenRadar().getSnapshot();
  return NextResponse.json({
    ok: true,
    radar: snap
      ? {
          hash: snap.hash,
          updatedAt: snap.updatedAt,
          windowTitle: snap.windowTitle,
          elementCount: snap.elements.length,
          visionIndexed: snap.visionIndexed,
          labels: snap.elements
            .filter((e) => !e.isTopChrome)
            .slice(0, 14)
            .map((e) => e.label),
        }
      : null,
  });
}

interface RadarScanBody {
  hash?: string;
  base64?: string;
  screenWidth?: number;
  screenHeight?: number;
  windowTitle?: string;
  processName?: string;
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as RadarScanBody;
    if (!body.hash || !body.base64) {
      return NextResponse.json(
        { ok: false, error: "hash and base64 are required." },
        { status: 400 }
      );
    }
    const res = await getLiveScreenRadar().preScan({
      hash: body.hash,
      base64: body.base64,
      screenWidth: body.screenWidth || 1366,
      screenHeight: body.screenHeight || 768,
      windowTitle: body.windowTitle,
      processName: body.processName,
    });
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Screen radar scan failed.",
      },
      { status: 500 }
    );
  }
}
