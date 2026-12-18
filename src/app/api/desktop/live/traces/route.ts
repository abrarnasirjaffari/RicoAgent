import { promises as fs } from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import {
  buildFlightRecorderViewerHtml,
  getTraceFilePathSafe,
  listFlightTraces,
  readFlightTrace,
} from "@/lib/live/flight-recorder";

export const dynamic = "force-dynamic";

function mimeTypeForFile(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".html")) return "text/html; charset=utf-8";
  return "application/json; charset=utf-8";
}

export async function GET(req: NextRequest) {
  const taskId = req.nextUrl.searchParams.get("taskId")?.trim() || "";
  const fileName = req.nextUrl.searchParams.get("file")?.trim() || "";
  const format = req.nextUrl.searchParams.get("format")?.trim() || "";

  // 1. Serve a specific screenshot or trace asset safely (strictly inside .rico-desktop/traces/<taskId>/)
  if (taskId && fileName) {
    const safePath = getTraceFilePathSafe(taskId, fileName);
    if (!safePath) {
      return NextResponse.json({ ok: false, error: "Invalid trace file path." }, { status: 400 });
    }
    try {
      const bytes = await fs.readFile(safePath);
      return new Response(bytes, {
        headers: {
          "Content-Type": mimeTypeForFile(fileName),
          "Cache-Control": "no-store",
        },
      });
    } catch {
      return NextResponse.json({ ok: false, error: "Trace file not found." }, { status: 404 });
    }
  }

  // 2. Serve a specific trace as interactive HTML viewer or JSON
  if (taskId) {
    const trace = await readFlightTrace(taskId);
    if (!trace) {
      return NextResponse.json({ ok: false, error: "Trace not found." }, { status: 404 });
    }
    if (format === "html") {
      const assetBase = `/api/desktop/live/traces?taskId=${encodeURIComponent(trace.taskId)}&file=`;
      const html = buildFlightRecorderViewerHtml(trace, assetBase);
      return new Response(html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }
    return NextResponse.json({ ok: true, trace });
  }

  // 3. List recent Flight Recorder traces
  const limitRaw = Number(req.nextUrl.searchParams.get("limit") || "20");
  const traces = await listFlightTraces(Number.isFinite(limitRaw) ? limitRaw : 20);
  return NextResponse.json({ ok: true, traces });
}
