import type { Browser } from "playwright";
import { getConfiguredGeminiApiKey } from "./gemini-decision-client";
import { computeStepBudget, getUnifiedLiveBrain } from "./live-brain";
import { launchLiveChromium } from "./live-session-manager";
import { stopOsEngineViaBridge } from "./os-bridge-client";
import { getStreamingPlanner } from "./streaming-planner";
import {
  abortRunningVisualTask,
  runVisualDesktopTask,
} from "./visual-desktop-agent";

export type ManagedTaskKind = "visual" | "background" | "background_browser" | "plan";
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
  url?: string;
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
  steeringRevision: number;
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

function extractUrlFromGoal(goal: string, explicitUrl?: string): string | null {
  if (explicitUrl?.trim()) {
    const raw = explicitUrl.trim();
    return /^https?:\/\//i.test(raw) || /^data:text\/html/i.test(raw) ? raw : `https://${raw}`;
  }
  const urlMatch = goal.match(/https?:\/\/[^\s"'<>]+/i);
  if (urlMatch) return urlMatch[0].replace(/[.,;!?)]+$/, "");

  const domainMatch = goal.match(
    /\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|io|ai|dev|org|net|app|co|tech|gov|edu)(?:\/[^\s"'<>]*)?)\b/i
  );
  if (domainMatch) return `https://${domainMatch[1].replace(/[.,;!?)]+$/, "")}`;
  return null;
}

function looksLikeWebLookupGoal(goal: string, explicitUrl?: string): boolean {
  if (explicitUrl?.trim()) return true;
  if (extractUrlFromGoal(goal)) return true;
  return /\b(check\s+website|scrape|fetch\s+page|browse|look\s+up\s+online|check\s+pricing\s+on|search\s+the\s+web)\b/i.test(
    goal
  );
}

// Dedicated silent headless Playwright browser pool for parallel background workers
// (completely separate from the user's real Chrome & mouse!).
const globalBgBrowser = globalThis as unknown as {
  __ricoBgBrowserPromise?: Promise<Browser> | null;
  __ricoBgBrowser?: Browser | null;
};

async function getBackgroundBrowser(): Promise<Browser> {
  if (globalBgBrowser.__ricoBgBrowser && globalBgBrowser.__ricoBgBrowser.isConnected()) {
    return globalBgBrowser.__ricoBgBrowser;
  }
  if (!globalBgBrowser.__ricoBgBrowserPromise) {
    globalBgBrowser.__ricoBgBrowserPromise = launchLiveChromium(true)
      .then((b) => {
        globalBgBrowser.__ricoBgBrowser = b;
        b.on("disconnected", () => {
          if (globalBgBrowser.__ricoBgBrowser === b) {
            globalBgBrowser.__ricoBgBrowser = null;
            globalBgBrowser.__ricoBgBrowserPromise = null;
          }
        });
        return b;
      })
      .catch((err) => {
        globalBgBrowser.__ricoBgBrowserPromise = null;
        throw err;
      });
  }
  return globalBgBrowser.__ricoBgBrowserPromise;
}

export async function closeBackgroundBrowserPool(): Promise<void> {
  const b = globalBgBrowser.__ricoBgBrowser;
  globalBgBrowser.__ricoBgBrowser = null;
  globalBgBrowser.__ricoBgBrowserPromise = null;
  if (b) {
    await b.close().catch(() => {});
  }
}

async function summarizeWithBackgroundModel(
  systemText: string,
  userText: string
): Promise<string | null> {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14000);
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
          systemInstruction: { parts: [{ text: systemText }] },
          contents: [{ role: "user", parts: [{ text: userText }] }],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 450,
            thinkingConfig: { thinkingLevel: "MINIMAL" },
          },
        }),
      }
    );
    if (!res.ok) return null;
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
    return text || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Silent parallel background `RICO-Browser` worker (runs in an isolated headless Chromium
 * tab completely off-screen while the foreground visual agent works on Canva/Chrome!).
 */
async function runBackgroundBrowserWorker(opts: {
  goal: string;
  url?: string;
  shouldAbort: () => boolean;
  onProgress: (msg: string) => void;
}): Promise<{ ok: boolean; summary: string; title: string }> {
  const targetUrl =
    extractUrlFromGoal(opts.goal, opts.url) ||
    `https://duckduckgo.com/?q=${encodeURIComponent(opts.goal)}`;

  if (opts.shouldAbort()) {
    return { ok: false, summary: "Stopped.", title: opts.goal };
  }

  opts.onProgress(`Silent RICO-Browser opening ${targetUrl.slice(0, 44)}…`);

  let extractedTitle = targetUrl;
  let extractedText = "";

  try {
    const browser = await getBackgroundBrowser();
    if (opts.shouldAbort()) {
      return { ok: false, summary: "Stopped.", title: extractedTitle };
    }
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
    });
    const page = await context.newPage();
    try {
      page.setDefaultTimeout(12000);
      await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 12000 });
      await page.waitForTimeout(250);
      if (opts.shouldAbort()) {
        return { ok: false, summary: "Stopped.", title: extractedTitle };
      }
      opts.onProgress("Extracting page data silently…");
      const snap = await page.evaluate(() => {
        const title = document.title || "";
        const headings = Array.from(document.querySelectorAll("h1, h2, h3"))
          .slice(0, 12)
          .map((el) => (el.textContent || "").replace(/\s+/g, " ").trim())
          .filter(Boolean);
        const bodyText = (document.body?.innerText || "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 5000);
        return { title, headings, bodyText };
      });
      extractedTitle = snap.title || targetUrl;
      extractedText = [
        snap.title ? `Title: ${snap.title}` : "",
        snap.headings.length ? `Headings: ${snap.headings.join(" | ")}` : "",
        snap.bodyText ? `Content: ${snap.bodyText}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    } finally {
      await page.close().catch(() => {});
      await context.close().catch(() => {});
    }
  } catch (err) {
    // Graceful lightweight HTTP fetch fallback if headless browser cannot launch
    if (!/^data:/i.test(targetUrl)) {
      try {
        const res = await fetch(targetUrl, {
          headers: { "User-Agent": "RicoAgent/1.0" },
        });
        if (res.ok) {
          const html = await res.text();
          const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
          extractedTitle = titleMatch?.[1]?.trim() || targetUrl;
          extractedText = html
            .replace(/<script[\s\S]*?<\/script>/gi, " ")
            .replace(/<style[\s\S]*?<\/style>/gi, " ")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 4000);
        }
      } catch {
        return {
          ok: false,
          summary: err instanceof Error ? err.message : "Background browser failed.",
          title: extractedTitle,
        };
      }
    } else {
      return {
        ok: false,
        summary: err instanceof Error ? err.message : "Background browser failed.",
        title: extractedTitle,
      };
    }
  }

  if (opts.shouldAbort()) {
    return { ok: false, summary: "Stopped.", title: extractedTitle };
  }

  if (!extractedText) {
    return {
      ok: false,
      summary: `Opened ${extractedTitle}, but no readable text was found.`,
      title: extractedTitle,
    };
  }

  // Summarize against the user's goal using Flash Lite if configured, else return clean extract
  const aiSummary = await summarizeWithBackgroundModel(
    "You are Rico's silent background browser worker. Summarize the extracted webpage concisely in 2–4 crisp bullets or sentences directly answering the user's goal. Ground every fact strictly in the extracted page.",
    `Goal: ${opts.goal}\nURL: ${targetUrl}\n\n${extractedText.slice(0, 4500)}`
  );

  const finalSummary =
    aiSummary ||
    `${extractedTitle}: ${extractedText.replace(/^Title:[^\n]*\n?/i, "").slice(0, 280).trim()}`;

  return {
    ok: true,
    summary: finalSummary,
    title: extractedTitle,
  };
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

  const text = await summarizeWithBackgroundModel(
    "You are Rico's parallel background worker running alongside other tasks on the user's PC. Reply in 2–4 crisp, directly useful sentences or paste-ready bullets. No fluff.",
    goal
  );

  if (!text) {
    return { ok: false, summary: "Background worker returned no output." };
  }
  return { ok: true, summary: text };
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
      url: t.url,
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
      steeringRevision: getUnifiedLiveBrain().getSteeringRevision(),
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
   * - `background` & `background_browser` tasks run IMMEDIATELY IN PARALLEL in isolated
   *   silent workers (never touching the user's mouse or foreground window!).
   * - `visual` / `plan` screen tasks run immediately if the screen lane is free,
   *   or auto-queue cleanly so two screen tasks never fight over the mouse!
   */
  public startTask(opts: {
    kind: ManagedTaskKind;
    goal: string;
    url?: string;
    windowTitle?: string;
    maxSteps?: number;
  }): ManagedTaskSnapshot {
    const resolvedKind: ManagedTaskKind =
      opts.kind === "background" && looksLikeWebLookupGoal(opts.goal, opts.url)
        ? "background_browser"
        : opts.kind;

    const lane: "screen" | "background" =
      resolvedKind === "background" || resolvedKind === "background_browser"
        ? "background"
        : "screen";
    const now = Date.now();
    const task: InternalTask = {
      id: `task-${now}-${Math.random().toString(36).slice(2, 6)}`,
      kind: resolvedKind,
      lane,
      title: makeShortTitle(opts.goal),
      goal: opts.goal.trim(),
      url: opts.url?.trim() || undefined,
      status: lane === "background" ? "running" : "queued",
      stepSummary:
        resolvedKind === "background_browser"
          ? "Opening silent RICO-Browser tab…"
          : lane === "background"
            ? "Working in parallel…"
            : this.screenQueueRunning
              ? "Queued — runs next automatically"
              : "Starting…",
      stepsDone: 0,
      maxSteps:
        resolvedKind === "visual"
          ? computeStepBudget(opts.goal, opts.maxSteps)
          : opts.maxSteps ?? 50,
      steeringNotes: [],
      resultSummary: null,
      startedAt: now,
      updatedAt: now,
      aborted: false,
      windowTitle: opts.windowTitle,
    };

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
    const brain = getUnifiedLiveBrain();
    task.status = "running";
    task.updatedAt = Date.now();
    this.emit();

    const res =
      task.kind === "background_browser"
        ? await runBackgroundBrowserWorker({
            goal: task.goal,
            url: task.url,
            shouldAbort: () => task.aborted,
            onProgress: (msg) => {
              task.stepSummary = msg;
              task.updatedAt = Date.now();
              this.emit();
            },
          })
        : await runBackgroundAiResearch(task.goal, () => task.aborted);

    if (task.aborted) {
      task.status = "stopped";
      task.stepSummary = "Stopped.";
      task.resultSummary = "Stopped.";
    } else {
      task.status = res.ok ? "completed" : "error";
      task.stepsDone = 1;
      task.stepSummary = res.ok ? "Done (ready in shared memory)" : "Failed";
      task.resultSummary = res.summary;
      if (res.ok && res.summary) {
        // Push result straight into Shared Live Working Memory so foreground visual tasks can paste it!
        brain.recordBackgroundArtifact(task.title, res.summary);
      }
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
          const badge = step.usedExtensionDom
            ? " ⚡DOM"
            : step.usedFastPaste
              ? " ⚡Paste"
              : step.usedZoom
                ? " 🔍Zoom"
                : "";
          task.stepSummary = `Step ${step.step} · ${step.label}${badge}${step.verifiedChanged ? " ✓" : ""}`;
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

  /**
   * Steers a running screen/plan task live without restarting it!
   * Immediately bumps monotonic `steeringRevision` so any stale in-flight clicks drop in < 1 ms!
   */
  public steerTask(instruction: string, taskId?: string): ManagedTaskSnapshot | null {
    const clean = instruction.trim();
    if (!clean) return null;

    // Immediately invalidate any in-flight clicks/batches from before this steering note!
    getUnifiedLiveBrain().bumpSteeringRevision("task_hub_steer", clean);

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
    getUnifiedLiveBrain().bumpSteeringRevision("task_hub_stop");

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

const TASK_HUB_SINGLETON_VERSION = 77;

const globalForTaskHub = globalThis as unknown as {
  __ricoMultiTaskHub?: RicoMultiTaskHub;
  __ricoMultiTaskHubVersion?: number;
};

export function getMultiTaskHub(): RicoMultiTaskHub {
  if (
    !globalForTaskHub.__ricoMultiTaskHub ||
    globalForTaskHub.__ricoMultiTaskHubVersion !== TASK_HUB_SINGLETON_VERSION
  ) {
    // Stop any old stale instance cleanly before replacing on HMR / version upgrade
    try {
      globalForTaskHub.__ricoMultiTaskHub?.stopTask();
    } catch {
      // ignore
    }
    globalForTaskHub.__ricoMultiTaskHub = new RicoMultiTaskHub();
    globalForTaskHub.__ricoMultiTaskHubVersion = TASK_HUB_SINGLETON_VERSION;
  }
  return globalForTaskHub.__ricoMultiTaskHub;
}
