import { NextRequest, NextResponse } from "next/server";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const dynamic = "force-dynamic";

const DATA_DIR = path.join(process.cwd(), ".rico-desktop");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const MEMORY_FILE = path.join(DATA_DIR, "MEMORY.md");
const SOUL_FILE = path.join(DATA_DIR, "SOUL.md");

function ensureDataDir(): void {
  if (!existsSync(DATA_DIR)) {
    mkdirSync(DATA_DIR, { recursive: true });
  }
}

export async function GET() {
  try {
    ensureDataDir();
    let state: Record<string, unknown> | null = null;

    if (existsSync(STATE_FILE)) {
      const raw = readFileSync(STATE_FILE, "utf8");
      state = JSON.parse(raw) as Record<string, unknown>;
    }

    const memoryMd = existsSync(MEMORY_FILE)
      ? readFileSync(MEMORY_FILE, "utf8")
      : null;
    const soulMd = existsSync(SOUL_FILE)
      ? readFileSync(SOUL_FILE, "utf8")
      : null;

    return NextResponse.json({
      ok: true,
      dataDir: ".rico-desktop",
      state,
      memoryMd,
      soulMd,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to read local state";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const payload = (await req.json()) as {
      state?: Record<string, unknown>;
      memoryMd?: string;
      soulMd?: string;
    };

    ensureDataDir();

    if (payload.state && typeof payload.state === "object") {
      // Never write raw secrets — strip any accidental apiKey / secretValue fields
      const sanitized = JSON.stringify(
        payload.state,
        (key, value) => {
          if (/^(apiKey|secretValue|password|privateKey|token)$/i.test(key)) {
            return undefined;
          }
          return value;
        },
        2
      );
      writeFileSync(STATE_FILE, sanitized, "utf8");
    }

    if (typeof payload.memoryMd === "string") {
      writeFileSync(MEMORY_FILE, payload.memoryMd, "utf8");
    }

    if (typeof payload.soulMd === "string") {
      writeFileSync(SOUL_FILE, payload.soulMd, "utf8");
    }

    return NextResponse.json({
      ok: true,
      savedAt: new Date().toISOString(),
      files: {
        state: ".rico-desktop/state.json",
        memory: ".rico-desktop/MEMORY.md",
        soul: ".rico-desktop/SOUL.md",
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to save local state";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
