import { getConfiguredGeminiApiKey } from "./gemini-decision-client";
import { stopOsEngineViaBridge } from "./os-bridge-client";
import { getStreamingPlanner } from "./streaming-planner";
import {
  abortRunningVisualTask,
  runVisualDesktopTask,
} from "./visual-desktop-agent";

export type ManagedTaskKind = "visual" | "background" | "plan";
export type ManagedTaskStatus =
  | "queued"
  | "running"
  | "completed"
  | "stopped"
  | "error";

export interface ManagedTaskSnapshot {
  id: string;
  kind: ManagedTaskKind;
  lane: "screen" | "background";
  title: string;
  goal: string;
  status: ManagedTaskStatus;
  stepSummary: string;
  stepsDone: number;
  maxSteps: number;
  steeringNotes: string[];
  resultSummary: string | null;
  startedAt: number;
  updatedAt: number;
}

export interface TaskHubSnapshot {
  tasks: ManagedTaskSnapshot[];
  runningCount: number;
  queuedCount: number;
  activeCount: number;
}

interface InternalTask extends ManagedTaskSnapshot {
  aborted: boolean;
  windowTitle?: string;
}

function makeShortTitle(goal: string): string {
  const clean = goal.trim().replace(/\s+/g, " ");
  if (clean.length <= 42) return clean;
  return `${clean.slice(0, 40)}…`;
}

async function runBackgroundAiResearch(
  goal: string,
  shouldAbort: () => boolean
): Promise<{ ok: boolean; summary: string }> {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) {
    return {
      ok: false,
      summary: "Background task needs GEMINI_API_KEY configured.",
    };
  }
  if (shouldAbort()) return { ok: false, summary: "Stopped." };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 16000);
  try {
    const res = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: {
            parts: [
              {
                text: "You are Rico's parallel background worker running alongside other tasks on the user's PC. Reply in 2–4 crisp, directly useful sentences or bullets. No fluff.",
              },
            ],
          },
          contents: [{ role: "user", parts: [{ text: goal }] }],
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 450,
            thinkingConfig: { thinkingLevel: "MINIMAL" },
          },
        }),
      }
    );
    if (!res.ok) {
      return { ok: false, summary: `Background worker failed (HTTP ${res.status}).` };
    }
    const body = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
    };
    const text = (body.candidates?.[0]?.content?.parts ?? [])
      .filter((p) => !p.thought && typeof p.text === "string")
      .map((p) => p.text)
      .join("")
      .trim();
    return {
      ok: Boolean(text),
      summary: text || "Completed background task.",
    };
  } catch (err) {
    return {
      ok: false,
      summary: err instanceof Error ? err.message : "Background task failed.",
    };
  } finally {
    clearTimeout(timer);
  }
}

class RicoMultiTaskHub {
  private tasks: InternalTask[] = [];
  private screenQueueRunning = false;
  private listeners = new Set<(snap: TaskHubSnapshot) => void>();

  public subscribe(cb: (snap: TaskHubSnapshot) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  public getSnapshot(): TaskHubSnapshot {
    const visible = this.tasks.slice(-8).map((t) => ({
      id: t.id,
      kind: t.kind,
      lane: t.lane,
      title: t.title,
      goal: t.goal,
      status: t.status,
      stepSummary: t.stepSummary,
      stepsDone: t.stepsDone,
      maxSteps: t.maxSteps,
      steeringNotes: [...t.steeringNotes],
      resultSummary: t.resultSummary,
      startedAt: t.startedAt,
      updatedAt: t.updatedAt,
    }));
    const runningCount = visible.filter((t) => t.status === "running").length;
    const queuedCount = visible.filter((t) => t.status === "queued").length;
    return {
      tasks: visible,
      runningCount,
      queuedCount,
      activeCount: runningCount + queuedCount,
    };
  }

  private emit(): void {
    if (this.listeners.size === 0) return;
    const snap = this.getSnapshot();
    this.listeners.forEach((cb) => {
      try {
        cb(snap);
      } catch {
        // ignore listener error
      }
    });
  }

  /**
   * Non-blocking task launcher (returns in < 5 ms!).
   * - `background` tasks run IMMEDIATELY IN PARALLEL with everything else.
   * - `visual` / `plan` screen tasks run immediately if the screen lane is free,
   *   or auto-queue cleanly so two screen tasks never fight over the mouse!
   */
  public startTask(opts: {
    kind: ManagedTaskKind;
    goal: string;
    windowTitle?: string;
    maxSteps?: number;
  }): ManagedTaskSnapshot {
    const lane: "screen" | "background" =
      opts.kind === "background" ? "background" : "screen";
    const now = Date.now();
    const task: InternalTask = {
      id: `task-${now}-${Math.random().toString(36).slice(2, 6)}`,
      kind: opts.kind,
      lane,
      title: makeShortTitle(opts.goal),
      goal: opts.goal.trim(),
      status: lane === "background" ? "running" : "queued",
      stepSummary:
        lane === "background"
          ? "Working in background…"
          : this.screenQueueRunning
            ? "Queued — runs next automatically"
            : "Starting…",
      stepsDone: 0,
      maxSteps: opts.maxSteps ?? (opts.kind === "visual" ? 12 : 20),
      steeringNotes: [],
      resultSummary: null,
      startedAt: now,
      updatedAt: now,
      aborted: false,
      windowTitle: opts.windowTitle,
    };

    // Prune very old finished tasks to keep strip crisp
    if (this.tasks.length > 16) {
      this.tasks = this.tasks.filter(
        (t, idx) =>
          t.status === "running" ||
          t.status === "queued" ||
          idx >= this.tasks.length - 6
      );
    }
    this.tasks.push(task);
    this.emit();

    if (lane === "background") {
      void this.executeBackgroundTask(task);
    } else {
      void this.drainScreenQueue();
    }

    return this.getSnapshot().tasks.find((t) => t.id === task.id)!;
  }

  private async executeBackgroundTask(task: InternalTask): Promise<void> {
    task.status = "running";
    task.stepSummary = "Working in parallel…";
    task.updatedAt = Date.now();
    this.emit();

    const res = await runBackgroundAiResearch(task.goal, () => task.aborted);
    if (task.aborted) {
      task.status = "stopped";
      task.stepSummary = "Stopped.";
      task.resultSummary = "Stopped.";
    } else {
      task.status = res.ok ? "completed" : "error";
      task.stepsDone = 1;
      task.stepSummary = res.ok ? "Done" : "Failed";
      task.resultSummary = res.summary;
    }
    task.updatedAt = Date.now();
    this.emit();
  }

  private async drainScreenQueue(): Promise<void> {
    if (this.screenQueueRunning) return;
    this.screenQueueRunning = true;

    try {
      while (true) {
        const next = this.tasks.find(
          (t) => t.lane === "screen" && t.status === "queued" && !t.aborted
        );
        if (!next) break;

        next.status = "running";
        next.stepSummary = "Looking at screen…";
        next.updatedAt = Date.now();
        this.emit();

        if (next.kind === "plan") {
          await this.runPlanTask(next);
        } else {
          await this.runVisualTask(next);
        }
      }
    } finally {
      this.screenQueueRunning = false;
    }
  }

  private async runVisualTask(task: InternalTask): Promise<void> {
    try {
      const res = await runVisualDesktopTask({
        goal: task.goal,
        maxSteps: task.maxSteps,
        windowTitle: task.windowTitle,
        shouldAbort: () => task.aborted,
        getSteeringNotes: () => task.steeringNotes,
        onStep: (step) => {
          task.stepsDone = step.step;
          task.stepSummary = `Step ${step.step} · ${step.label}${step.verifiedChanged ? " ✓" : ""}`;
          task.updatedAt = Date.now();
          this.emit();
        },
      });

      if (task.aborted || res.status === "stopped") {
        task.status = "stopped";
      } else {
        task.status = res.ok ? "completed" : "error";
      }
      task.stepSummary = res.summary;
      task.resultSummary = res.summary;
      task.updatedAt = Date.now();
      this.emit();
    } catch (err) {
      task.status = "error";
      task.stepSummary = err instanceof Error ? err.message : "Visual task failed.";
      task.resultSummary = task.stepSummary;
      task.updatedAt = Date.now();
      this.emit();
    }
  }

  private async runPlanTask(task: InternalTask): Promise<void> {
    const planner = getStreamingPlanner();
    const unsub = planner.subscribe((snap) => {
      task.stepsDone = snap.currentStep;
      task.stepSummary = snap.lastMessage;
      task.updatedAt = Date.now();
      this.emit();
    });

    try {
      await planner.startPlan({
        goal: task.goal,
        maxSteps: task.maxSteps,
      });

      // Wait until planner reaches a terminal or paused state
      await new Promise<void>((resolve) => {
        const check = () => {
          const s = planner.getSnapshot();
          if (task.aborted) {
            planner.stop();
            resolve();
            return;
          }
          if (
            s.status === "completed" ||
            s.status === "stopped" ||
            s.status === "error" ||
            s.status === "paused_message" ||
            s.status === "paused_safety"
          ) {
            resolve();
            return;
          }
          setTimeout(check, 120);
        };
        check();
      });

      const finalSnap = planner.getSnapshot();
      task.status =
        task.aborted || finalSnap.status === "stopped"
          ? "stopped"
          : finalSnap.status === "error"
            ? "error"
            : "completed";
      task.stepSummary = finalSnap.lastMessage;
      task.resultSummary = finalSnap.lastMessage;
      task.updatedAt = Date.now();
      this.emit();
    } finally {
      unsub();
    }
  }

  /** Steers a running screen/plan task live without stopping or restarting it! */
  public steerTask(instruction: string, taskId?: string): ManagedTaskSnapshot | null {
    const clean = instruction.trim();
    if (!clean) return null;
    const target = taskId
      ? this.tasks.find((t) => t.id === taskId)
      : [...this.tasks]
          .reverse()
          .find((t) => t.lane === "screen" && (t.status === "running" || t.status === "queued"));
    if (!target) return null;

    target.steeringNotes.push(clean);
    target.stepSummary = `Steering: “${clean}”`;
    target.updatedAt = Date.now();
    if (target.kind === "plan") {
      getStreamingPlanner().steer(clean);
    }
    this.emit();
    return this.getSnapshot().tasks.find((t) => t.id === target.id) ?? null;
  }

  public stopTask(taskId?: string): TaskHubSnapshot {
    if (taskId) {
      const t = this.tasks.find((item) => item.id === taskId);
      if (t && (t.status === "running" || t.status === "queued")) {
        t.aborted = true;
        t.status = "stopped";
        t.stepSummary = "Stopped.";
        t.resultSummary = "Stopped.";
        t.updatedAt = Date.now();
        if (t.lane === "screen") {
          abortRunningVisualTask();
          if (t.kind === "plan") getStreamingPlanner().stop();
        }
      }
      this.emit();
      return this.getSnapshot();
    }

    // Stop ALL tasks
    abortRunningVisualTask();
    getStreamingPlanner().stop();
    void stopOsEngineViaBridge();
    for (const t of this.tasks) {
      if (t.status === "running" || t.status === "queued") {
        t.aborted = true;
        t.status = "stopped";
        t.stepSummary = "Stopped.";
        t.resultSummary = "Stopped.";
        t.updatedAt = Date.now();
      }
    }
    this.emit();
    return this.getSnapshot();
  }

  public dismissTask(taskId: string): TaskHubSnapshot {
    this.tasks = this.tasks.filter((t) => t.id !== taskId);
    this.emit();
    return this.getSnapshot();
  }
}

const globalForTaskHub = globalThis as unknown as {
  __ricoMultiTaskHub?: RicoMultiTaskHub;
};

export function getMultiTaskHub(): RicoMultiTaskHub {
  if (!globalForTaskHub.__ricoMultiTaskHub) {
    globalForTaskHub.__ricoMultiTaskHub = new RicoMultiTaskHub();
  }
  return globalForTaskHub.__ricoMultiTaskHub;
}
