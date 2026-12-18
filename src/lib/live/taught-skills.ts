import { promises as fs } from "node:fs";
import path from "node:path";
import { parseTeachCommand, type ParsedTeachCommand } from "./user-intent-guard";

export { parseTeachCommand, type ParsedTeachCommand };

export interface TaughtSkill {
  id: string;
  title: string;
  /** Target app/site scope (e.g. "Canva", "WhatsApp", "Chrome", "Global"). */
  app: string;
  /** Optional keywords/phrases that trigger this workflow (e.g. ["create a doc", "pitch deck"]). */
  triggers: string[];
  /** Clear step-by-step instructions or rule taught by the user. */
  instructions: string;
  source: "user_taught" | "recorded_run" | "steering_lesson";
  timesUsed: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaughtSkillsFile {
  version: 1;
  skills: TaughtSkill[];
}

function getTaughtSkillsPath(): string {
  return path.join(process.cwd(), ".rico-desktop", "taught-skills.json");
}

function normalizeToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const KNOWN_APPS = [
  "Canva",
  "WhatsApp",
  "Chrome",
  "Gmail",
  "YouTube",
  "Notion",
  "Slack",
  "Discord",
  "Excel",
  "Google Docs",
  "Google Sheets",
  "Google Slides",
  "Figma",
  "VS Code",
  "OpenCode",
  "Stripe",
  "AWS",
  "GitHub",
  "LinkedIn",
  "Word",
  "PowerPoint",
  "Notepad",
  "Explorer",
];

function detectAppFromText(text: string, fallbackApp?: string): string {
  const lower = text.toLowerCase();
  for (const app of KNOWN_APPS) {
    if (lower.includes(app.toLowerCase())) {
      return app;
    }
  }
  if (fallbackApp && fallbackApp.trim() && !/\brico\b/i.test(fallbackApp)) {
    const cleanFallback = fallbackApp
      .replace(/\s*[-–—|]\s*Google Chrome.*$/i, "")
      .trim();
    if (cleanFallback.length >= 2 && cleanFallback.length <= 40) {
      return cleanFallback;
    }
  }
  return "Global";
}

function extractTriggers(text: string): string[] {
  const triggers: string[] = [];
  const whenMatch = text.match(
    /(?:when(?:ever)?\s+(?:i\s+(?:say|ask(?:\s+you)?(?:\s+to)?)|doing|creating|opening|making)\s+)([^,.:;!?]{3,60})/i
  );
  if (whenMatch?.[1]) {
    triggers.push(whenMatch[1].replace(/^["'“”]+|["'“”]+$/g, "").trim());
  }
  const toDoMatch = text.match(/^to\s+([^,.:;!?]{4,55})[,:]/i);
  if (toDoMatch?.[1]) {
    triggers.push(toDoMatch[1].trim());
  }
  return Array.from(new Set(triggers.map((t) => t.trim()).filter(Boolean))).slice(0, 5);
}

export async function loadTaughtSkills(): Promise<TaughtSkillsFile> {
  const filePath = getTaughtSkillsPath();
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<TaughtSkillsFile>;
    if (parsed && Array.isArray(parsed.skills)) {
      return {
        version: 1,
        skills: parsed.skills.filter(
          (s): s is TaughtSkill =>
            Boolean(s && typeof s.id === "string" && typeof s.instructions === "string")
        ),
      };
    }
  } catch {
    // First run — return empty file cleanly
  }
  return { version: 1, skills: [] };
}

async function saveTaughtSkillsFile(file: TaughtSkillsFile): Promise<void> {
  const filePath = getTaughtSkillsPath();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(file, null, 2), "utf8");
}

export async function upsertTaughtSkill(input: {
  id?: string;
  title?: string;
  app?: string;
  triggers?: string[];
  instructions: string;
  source?: TaughtSkill["source"];
}): Promise<{ skill: TaughtSkill; all: TaughtSkill[] }> {
  const instructions = input.instructions.trim();
  if (!instructions) {
    throw new Error("Instructions are required to teach Rico.");
  }

  const file = await loadTaughtSkills();
  const now = new Date().toISOString();
  const app = input.app?.trim() || detectAppFromText(instructions);
  const triggers =
    input.triggers && input.triggers.length > 0
      ? input.triggers.map((t) => t.trim()).filter(Boolean)
      : extractTriggers(instructions);
  const title =
    input.title?.trim() ||
    triggers[0] ||
    `${app}: ${instructions.slice(0, 44)}${instructions.length > 44 ? "…" : ""}`;

  const normInstr = normalizeToken(instructions);
  const existingIdx = file.skills.findIndex(
    (s) =>
      (input.id && s.id === input.id) ||
      (s.app.toLowerCase() === app.toLowerCase() && normalizeToken(s.instructions) === normInstr)
  );

  let saved: TaughtSkill;
  if (existingIdx >= 0) {
    saved = {
      ...file.skills[existingIdx],
      title,
      app,
      triggers: triggers.length > 0 ? triggers : file.skills[existingIdx].triggers,
      instructions,
      updatedAt: now,
    };
    file.skills[existingIdx] = saved;
  } else {
    saved = {
      id: `skill-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title,
      app,
      triggers,
      instructions,
      source: input.source ?? "user_taught",
      timesUsed: 0,
      createdAt: now,
      updatedAt: now,
    };
    file.skills.unshift(saved);
    if (file.skills.length > 60) {
      file.skills = file.skills.slice(0, 60);
    }
  }

  await saveTaughtSkillsFile(file);
  return { skill: saved, all: file.skills };
}

export async function deleteTaughtSkill(id: string): Promise<TaughtSkill[]> {
  const file = await loadTaughtSkills();
  file.skills = file.skills.filter((s) => s.id !== id);
  await saveTaughtSkillsFile(file);
  return file.skills;
}

/**
 * Matches all user-taught rules and playbooks relevant to the current goal, active window,
 * process name, or browser URL — always including Global rules and matching app/trigger rules.
 */
export async function getRelevantTaughtSkillsForContext(
  goalOrText: string,
  activeWindowTitle?: string,
  activeUrl?: string
): Promise<TaughtSkill[]> {
  const file = await loadTaughtSkills();
  if (file.skills.length === 0) return [];

  const haystack = normalizeToken(`${goalOrText} ${activeWindowTitle || ""} ${activeUrl || ""}`);
  const scored: Array<{ skill: TaughtSkill; score: number }> = [];

  for (const skill of file.skills) {
    let score = 0;
    const appNorm = normalizeToken(skill.app);
    if (appNorm === "global" || appNorm === "all" || appNorm === "general") {
      score += 20;
    } else if (appNorm.length >= 2 && haystack.includes(appNorm)) {
      score += 60;
    }

    for (const trig of skill.triggers) {
      const trigNorm = normalizeToken(trig);
      if (trigNorm.length >= 3 && haystack.includes(trigNorm)) {
        score += 80;
      } else {
        const words = trigNorm.split(" ").filter((w) => w.length >= 3);
        if (words.length >= 2 && words.every((w) => haystack.includes(w))) {
          score += 55;
        }
      }
    }

    const titleNorm = normalizeToken(skill.title);
    const titleWords = titleNorm.split(" ").filter((w) => w.length >= 4);
    if (titleWords.length >= 2 && titleWords.filter((w) => haystack.includes(w)).length >= 2) {
      score += 35;
    }

    if (score > 0) {
      scored.push({ skill, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 6).map((s) => s.skill);
}
