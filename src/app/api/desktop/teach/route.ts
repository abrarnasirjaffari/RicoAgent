import { NextRequest, NextResponse } from "next/server";
import {
  deleteTaughtSkill,
  loadTaughtSkills,
  upsertTaughtSkill,
} from "@/lib/live/taught-skills";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const data = await loadTaughtSkills();
    return NextResponse.json({ ok: true, ...data });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to load taught skills.",
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      action?: "save" | "delete";
      id?: string;
      title?: string;
      app?: string;
      triggers?: string[];
      instructions?: string;
      source?: "user_taught" | "recorded_run" | "steering_lesson";
    };

    if (body.action === "delete" && body.id) {
      const skills = await deleteTaughtSkill(body.id);
      return NextResponse.json({ ok: true, skills });
    }

    if (!body.instructions?.trim()) {
      return NextResponse.json(
        { ok: false, error: "instructions are required." },
        { status: 400 }
      );
    }

    const { skill, all } = await upsertTaughtSkill({
      id: body.id,
      title: body.title,
      app: body.app,
      triggers: body.triggers,
      instructions: body.instructions,
      source: body.source ?? "user_taught",
    });

    return NextResponse.json({
      ok: true,
      skill,
      skills: all,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to save taught skill.",
      },
      { status: 500 }
    );
  }
}
