import fs from "node:fs";
import path from "node:path";

/**
 * Freefall-style durable Task Book stored locally on disk (`.rico-desktop/task-book.json`).
 * Keeps task state, bound app/tab targets, subtasks, per-task notes, and shared results
 * across multiple concurrent tasks so Rico never loses track or overwrites Task 1!
 */

export type TaskBookStatus = "queued" | "running" | "completed" | "stopped" | "error";

export interface TaskBookRecord {
  id: string;
  title: string;
  goal: string;
  lane: "screen" | "bg_window" | "chrome_tab" | "background";
  kind: string;
  status: TaskBookStatus;
  boundWindowTitle?: string;
  boundHwnd?: number;
  notes: string[];
  resultSummary: string | null;
  retryCount: number;
  createdAt: number;
  updatedAt: number;
}

interface TaskBookDiskState {
  version: number;
  tasks: TaskBookRecord[];
}

const BOOK_DIR = path.join(process.cwd(), ".rico-desktop");
const BOOK_FILE = path.join(BOOK_DIR, "task-book.json");

class LocalTaskBook {
  private tasks: TaskBookRecord[] = [];
  private loaded = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (fs.existsSync(BOOK_FILE)) {
        const raw = fs.readFileSync(BOOK_FILE, "utf8");
        const parsed = JSON.parse(raw) as TaskBookDiskState;
        if (Array.isArray(parsed?.tasks)) {
          this.tasks = parsed.tasks.slice(-60).map((t) => ({
            ...t,
            // Any task that was "running" from a prior process crash becomes stopped cleanly
            status: t.status === "running" || t.status === "queued" ? "stopped" : t.status,
          }));
        }
      }
    } catch {
      this.tasks = [];
    }
  }

  private schedulePersist(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushNow();
    }, 150);
  }

  public flushNow(): void {
    try {
      fs.mkdirSync(BOOK_DIR, { recursive: true });
      const payload: TaskBookDiskState = {
        version: 1,
        tasks: this.tasks.slice(-60),
      };
      const tmp = `${BOOK_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
      fs.renameSync(tmp, BOOK_FILE);
    } catch {
      // non-fatal disk persistence error
    }
  }

  public upsert(record: TaskBookRecord): void {
    this.ensureLoaded();
    const idx = this.tasks.findIndex((t) => t.id === record.id);
    if (idx >= 0) {
      this.tasks[idx] = { ...record, notes: [...record.notes].slice(-12) };
    } else {
      this.tasks.push({ ...record, notes: [...record.notes].slice(-12) });
      if (this.tasks.length > 60) {
        this.tasks = this.tasks.slice(-60);
      }
    }
    this.schedulePersist();
  }

  public addNote(taskId: string, note: string): void {
    this.ensureLoaded();
    const clean = note.trim();
    if (!clean) return;
    const item = this.tasks.find((t) => t.id === taskId);
    if (!item) return;
    item.notes.push(clean.slice(0, 240));
    if (item.notes.length > 12) item.notes.shift();
    item.updatedAt = Date.now();
    this.schedulePersist();
  }

  public recent(limit = 12): TaskBookRecord[] {
    this.ensureLoaded();
    return this.tasks.slice(-limit).map((t) => ({ ...t, notes: [...t.notes] }));
  }

  public formatSummary(limit = 6): string {
    this.ensureLoaded();
    const activeOrRecent = this.tasks.slice(-limit);
    if (activeOrRecent.length === 0) return "";
    return activeOrRecent
      .map(
        (t) =>
          `- [${t.status}/${t.lane}] ${t.title}${t.boundWindowTitle ? ` (${t.boundWindowTitle})` : ""}${t.resultSummary ? ` -> ${t.resultSummary.slice(0, 120)}` : ""}`
      )
      .join("\n");
  }
}

const globalForTaskBook = globalThis as unknown as {
  __ricoLocalTaskBook?: LocalTaskBook;
};

export function getLocalTaskBook(): LocalTaskBook {
  if (!globalForTaskBook.__ricoLocalTaskBook) {
    globalForTaskBook.__ricoLocalTaskBook = new LocalTaskBook();
  }
  return globalForTaskBook.__ricoLocalTaskBook;
}
