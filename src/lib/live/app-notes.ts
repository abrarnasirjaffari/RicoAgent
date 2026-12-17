import { promises as fs } from "node:fs";
import path from "node:path";

export interface AppCustomNote {
  app: string;
  instructions: string;
  updatedAt: string;
}

export interface AppNotesFile {
  version: 1;
  notes: Record<string, AppCustomNote>;
}

const DEFAULT_NOTES: Record<string, AppCustomNote> = {
  whatsapp: {
    app: "WhatsApp",
    instructions:
      "Keep replies short, natural, and casual. Always pause with the 3-second Send Now / Cancel countdown before sending.",
    updatedAt: "2026-12-16T00:00:00.000Z",
  },
  canva: {
    app: "Canva",
    instructions:
      "Prefer clean, minimal modern layouts. Never click paid Canva Pro upgrade or checkout buttons without 0 ms Safety Gate approval.",
    updatedAt: "2026-12-16T00:00:00.000Z",
  },
  gmail: {
    app: "Gmail",
    instructions:
      "Use crisp, concise professional phrasing. Draft and confirm before sending external emails.",
    updatedAt: "2026-12-16T00:00:00.000Z",
  },
  chrome: {
    app: "Chrome",
    instructions:
      "Use the Real Chrome Fast Lane (@eN DOM + batched MEMORY.md fills) and keep focus unobtrusive.",
    updatedAt: "2026-12-16T00:00:00.000Z",
  },
  opencode: {
    app: "OpenCode",
    instructions:
      "Preserve active editor focus and never interrupt running terminal builds unless asked.",
    updatedAt: "2026-12-16T00:00:00.000Z",
  },
};

function getAppNotesPath(): string {
  return path.join(process.cwd(), ".rico-desktop", "app-notes.json");
}

function normalizeKey(appName: string): string {
  return appName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

export async function loadAppNotes(): Promise<AppNotesFile> {
  const filePath = getAppNotesPath();
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<AppNotesFile>;
    if (parsed && parsed.notes && typeof parsed.notes === "object") {
      return {
        version: 1,
        notes: parsed.notes,
      };
    }
  } catch {
    // Seed defaults on first access
  }

  const seeded: AppNotesFile = {
    version: 1,
    notes: { ...DEFAULT_NOTES },
  };
  try {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(seeded, null, 2), "utf8");
  } catch {
    // ignore read-only disk environments
  }
  return seeded;
}

export async function upsertAppNote(
  app: string,
  instructions: string
): Promise<AppNotesFile> {
  const current = await loadAppNotes();
  const key = normalizeKey(app);
  if (!key) return current;

  const trimmed = instructions.trim();
  if (!trimmed) {
    delete current.notes[key];
  } else {
    current.notes[key] = {
      app: app.trim(),
      instructions: trimmed,
      updatedAt: new Date().toISOString(),
    };
  }

  const filePath = getAppNotesPath();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(current, null, 2), "utf8");
  return current;
}

/**
 * Matches only the custom instructions relevant to the active app / goal
 * (so prompt tokens stay tiny and focused, matching Skydive & Freefall).
 */
export async function getRelevantAppNotesForContext(
  goalOrText: string,
  activeWindowTitle?: string
): Promise<AppCustomNote[]> {
  const file = await loadAppNotes();
  const hay = `${goalOrText} ${activeWindowTitle || ""}`.toLowerCase();
  const matched: AppCustomNote[] = [];

  for (const [key, note] of Object.entries(file.notes)) {
    const appLower = note.app.toLowerCase();
    if (hay.includes(appLower) || (key.length >= 3 && hay.includes(key))) {
      matched.push(note);
    }
  }
  return matched;
}
