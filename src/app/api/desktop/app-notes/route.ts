import { NextRequest, NextResponse } from "next/server";
import { loadAppNotes, upsertAppNote } from "@/lib/live/app-notes";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const data = await loadAppNotes();
    return NextResponse.json({ ok: true, ...data });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to load app-notes.json",
      },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  try {
    const body = (await req.json()) as { app?: string; instructions?: string };
    if (!body?.app?.trim()) {
      return NextResponse.json(
        { ok: false, error: "App name is required." },
        { status: 400 }
      );
    }
    const updated = await upsertAppNote(body.app, body.instructions ?? "");
    return NextResponse.json({ ok: true, ...updated });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to save app-notes.json",
      },
      { status: 500 }
    );
  }
}
