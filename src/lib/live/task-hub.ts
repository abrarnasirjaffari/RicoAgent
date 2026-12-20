import type { Browser } from "playwright";
import {
  captureSemanticSnapshot,
  executeSemanticAction,
} from "@/lib/browser/semantic-snapshot";
import {
  runParallelChromeTabWorker,
  type ParallelChromeTabWorkerOptions,
  type ParallelChromeTabWorkerResult,
} from "./chrome-tab-worker";
import { getChromeExtensionBridge } from "./extension-bridge";
import { getConfiguredGeminiApiKey } from "./gemini-decision-client";
import {
  decideTaskLane,
  extractTargetDesktopAppFromGoal,
  findMatchingOpenWindow,
  isBackgroundCapableDesktopApp,
  looksLikeWebLookupGoal,
  resolveWebUrlFromGoal,
} from "./lane-router";
import {
  classifySteeringVsNewTask,
  computeStepBudget,
  getUnifiedLiveBrain,
} from "./live-brain";
import { launchLiveChromium } from "./live-session-manager";
import {
  launchOsAppViaBridge,
  listOsWindowsViaBridge,
  stopOsEngineViaBridge,
  type OsBridgeWindowInfo,
} from "./os-bridge-client";
import { getStreamingPlanner } from "./streaming-planner";
import { getLocalTaskBook } from "./task-book";
import {
  abortRunningComputerUseTask,
  runComputerUseTask,
} from "./computer-use-agent";
import {
  abortRunningHeliumStreamingTask,
  getRecentTaskMemory,
  runHeliumStreamingTask,
  type HeliumStreamingTaskOptions,
  type HeliumStreamingTaskResult,
  type RecentTaskEntry,
} from "./helium-streaming-engine";
import {
  abortRunningVisualTask,
  runVisualDesktopTask,
} from "./visual-desktop-agent";
import {
  analyzeVideoWithHelium,
  classifyVideoIntelligenceIntent,
  executeVideoToAction,
  type AnalyzeVideoOptions,
  type AnalyzeVideoResult,
  type VideoIntelligenceIntent,
  type VideoToActionOptions,
  type VideoToActionResult,
} from "./video-intelligence";

export { extractTargetDesktopAppFromGoal };

export type ManagedTaskKind =
  | "visual"
  | "bg_window"
  | "chrome_tab"
  | "background"
  | "background_browser"
  | "plan";
export type ManagedTaskLane = "screen" | "bg_window" | "chrome_tab" | "background";
export type ManagedTaskStatus =
  | "queued"
  | "running"
  | "completed"
  | "stopped"
  | "error";

export interface ManagedTaskSnapshot {
  id: string;
  kind: ManagedTaskKind;
  lane: ManagedTaskLane;
  title: string;
  goal: string;
  url?: string;
  boundWindowTitle?: string;
  boundTabId?: number;
  keepsMouseFree?: boolean;
  routeReason?: string;
  status: ManagedTaskStatus;
  stepSummary: string;
  stepsDone: number;
  maxSteps: number;
  retryCount: number;
  steeringNotes: string[];
  resultSummary: string | null;
  traceId?: string;
  traceUrl?: string;
  modelUsed?: string;
  startedAt: number;
  updatedAt: number;
}

export interface TaskHubSnapshot {
  tasks: ManagedTaskSnapshot[];
  runningCount: number;
  queuedCount: number;
  activeCount: number;
  steeringRevision: number;
  extensionConnected: boolean;
  recentTasks: RecentTaskEntry[];
  laneCounts: {
    screen: number;
    chrome_tab: number;
    bg_window: number;
    background: number;
  };
}

export interface TaskHubRuntimeDeps {
  listOpenWindows?: () => Promise<OsBridgeWindowInfo[]>;
  isExtensionConnected?: () => boolean;
  runChromeTab?: (
    opts: ParallelChromeTabWorkerOptions
  ) => Promise<ParallelChromeTabWorkerResult>;
  runHeliumTask?: (
    opts: HeliumStreamingTaskOptions
  ) => Promise<HeliumStreamingTaskResult>;
  runBackgroundAi?: (
    goal: string,
    shouldAbort: () => boolean
  ) => Promise<{ ok: boolean; summary: string }>;
  runBackgroundBrowser?: (opts: {
    goal: string;
    url?: string;
    shouldAbort: () => boolean;
    onProgress: (msg: string) => void;
  }) => Promise<{ ok: boolean; summary: string; title: string }>;
  analyzeVideo?: (opts: AnalyzeVideoOptions) => Promise<AnalyzeVideoResult>;
  runVideoToAction?: (opts: VideoToActionOptions) => Promise<VideoToActionResult>;
}

interface InternalTask extends ManagedTaskSnapshot {
  aborted: boolean;
  abortController: AbortController;
  windowTitle?: string;
  boundHwnd?: number;
  boundTabId?: number;
  pendingFocusTabId?: number;
  preferBackgroundWindow?: boolean;
  deepMode?: boolean;
  guideMode?: boolean;
  cursorPoint?: { x: number; y: number };
  videoIntent?: VideoIntelligenceIntent;
}

const TARGET_STOP_ALIAS_GROUPS: Array<{ triggers: RegExp; matchers: RegExp }> = [
  {
    triggers: /\b(game|gaming|playing|puzzle|wordle|ludo|chess|2048|password|captcha|robot)\b/i,
    matchers: /\b(game|play|playing|password|neal\.fun|ludo|chess|2048|wordle|poki|sudoku|tetris|snake|captcha|not\s+a\s+robot|not-a-robot)\b/i,
  },
  {
    triggers: /\b(muse|message|messaging|chat|dm|reply)\b/i,
    matchers: /\b(muse|muse\.ai|message|messaging|chat|whatsapp|slack|discord|gmail|reply|send)\b/i,
  },
  {
    triggers: /\b(deck|slide|slides|design|presentation|canva)\b/i,
    matchers: /\b(canva|deck|slide|slides|presentation|design|poster|figma)\b/i,
  },
  {
    triggers: /\b(research|search|lookup|pricing|background)\b/i,
    matchers: /\b(research|search|look\s+up|pricing|compare|check|summarize)\b/i,
  },
];

function scoreTaskForStopQuery(task: InternalTask, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 0;
  const haystack = [
    task.title,
    task.goal,
    task.url || "",
    task.boundWindowTitle || "",
    task.windowTitle || "",
    task.lane,
  ]
    .join(" ")
    .toLowerCase();

  let score = 0;
  if (task.id.toLowerCase() === q) return 1000;
  if (haystack.includes(q)) {
    score += 120;
  }

  // Domain/app-name without TLD (e.g. "muse" matches "muse.ai", "canva" matches "canva.com")
  const qNoTld = q.replace(/\.(com|ai|io|dev|org|net|app|fun|co)$/i, "");
  if (qNoTld.length >= 2 && qNoTld !== q && haystack.includes(qNoTld)) {
    score += 110;
  }

  // Semantic alias matching ("game" matches "neal.fun/password-game", "play ludo", etc.)
  for (const group of TARGET_STOP_ALIAS_GROUPS) {
    if (group.triggers.test(q) && group.matchers.test(haystack)) {
      score += 75;
    }
  }

  // Lane keywords ("chrome tab", "background", "screen")
  if (/\b(chrome|tab|browser)\b/i.test(q) && task.lane === "chrome_tab") score += 45;
  if (/\b(background|research)\b/i.test(q) && task.lane === "background") score += 45;
  if (/\b(screen|foreground)\b/i.test(q) && task.lane === "screen") score += 45;

  // Token overlap for multi-word queries ("password game", "whatsapp wasiq")
  const tokens = q
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 2 && !["the", "my", "that", "this", "task", "job", "on", "in", "to"].includes(tok));
  for (const tok of tokens) {
    if (haystack.includes(tok)) {
      score += 30;
    }
  }

  return score;
}

function makeShortTitle(goal: string): string {
  const clean = goal.trim().replace(/\s+/g, " ");
  if (clean.length <= 42) return clean;
  return `${clean.slice(0, 40)}…`;
}

function extractUrlFromGoal(goal: string, explicitUrl?: string): string | null {
  return resolveWebUrlFromGoal(goal, explicitUrl, false);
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

async function decideBackgroundBrowserStep(opts: {
  goal: string;
  url: string;
  title: string;
  headings: string[];
  bodyText: string;
  linksAndButtons: Array<{ ref: string; role: string; name: string; href?: string }>;
  history: string[];
}): Promise<{
  action: "done" | "click" | "goto" | "scroll";
  ref?: string;
  url?: string;
  answer?: string;
} | null> {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) return null;

  const elementsText = opts.linksAndButtons
    .slice(0, 32)
    .map(
      (el) =>
        `${el.ref} [${el.role}] "${el.name.slice(0, 56)}"${el.href ? ` -> ${el.href.slice(0, 80)}` : ""}`
    )
    .join("\n");

  const prompt = [
    `GOAL: ${opts.goal}`,
    `CURRENT PAGE: "${opts.title}" (${opts.url})`,
    opts.headings.length ? `HEADINGS: ${opts.headings.join(" | ")}` : "",
    opts.history.length ? `STEPS TAKEN: ${opts.history.join(" -> ")}` : "",
    `PAGE TEXT:\n${opts.bodyText.slice(0, 3200)}`,
    elementsText ? `INTERACTIVE LINKS/BUTTONS:\n${elementsText}` : "",
    'Decide the next action in STRICT JSON ONLY:',
    '- If the current page already contains enough information to answer the goal, return {"action":"done","answer":"2-4 crisp bullets or sentences grounded in the page"}.',
    '- If you need to click a search result, nav link, or button above (e.g. a GitHub repo, Pricing link, Docs link), return {"action":"click","ref":"@eN"}.',
    '- If you need to open a direct URL from the links above, return {"action":"goto","url":"https://..."}.',
    '- If you need more content lower on this page, return {"action":"scroll"}.',
  ]
    .filter(Boolean)
    .join("\n\n");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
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
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 420,
            responseMimeType: "application/json",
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
    const rawText = (body.candidates?.[0]?.content?.parts ?? [])
      .filter((p) => !p.thought && typeof p.text === "string")
      .map((p) => p.text)
      .join("")
      .trim();
    if (!rawText) return null;
    const cleaned = rawText
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
    return JSON.parse(cleaned) as {
      action: "done" | "click" | "goto" | "scroll";
      ref?: string;
      url?: string;
      answer?: string;
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function searchWebGroundedFast(goal: string): Promise<string | null> {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 11000);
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
          tools: [{ google_search: {} }],
          systemInstruction: {
            parts: [
              {
                text: "You are Rico's fast parallel background web researcher. Search the live web and reply in 2–4 crisp, directly usable sentences or paste-ready bullets answering the user's request.",
              },
            ],
          },
          contents: [{ role: "user", parts: [{ text: goal }] }],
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
 * Silent parallel multi-step background `RICO-Browser` worker (runs up to 6 interactive
 * steps in an isolated headless Chromium tab completely off-screen while the foreground
 * visual agent works on Canva/Chrome!).
 */
async function runBackgroundBrowserWorker(opts: {
  goal: string;
  url?: string;
  shouldAbort: () => boolean;
  onProgress: (msg: string) => void;
}): Promise<{ ok: boolean; summary: string; title: string }> {
  const explicitOrExtractedUrl = extractUrlFromGoal(opts.goal, opts.url);
  if (!explicitOrExtractedUrl) {
    opts.onProgress("Searching live web in parallel…");
    const grounded = await searchWebGroundedFast(opts.goal);
    if (opts.shouldAbort()) {
      return { ok: false, summary: "Stopped.", title: opts.goal };
    }
    if (grounded) {
      return {
        ok: true,
        summary: grounded,
        title: opts.goal,
      };
    }
  }

  const startedFromSearch = !explicitOrExtractedUrl;
  const targetUrl =
    explicitOrExtractedUrl ||
    `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(opts.goal)}`;

  if (opts.shouldAbort()) {
    return { ok: false, summary: "Stopped.", title: opts.goal };
  }

  opts.onProgress(`Silent RICO-Browser opening ${targetUrl.slice(0, 44)}…`);

  let extractedTitle = targetUrl;
  let extractedText = "";
  let multiStepAnswer: string | null = null;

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

      const isSingleDataFixture = /^data:text\/html/i.test(targetUrl);
      const maxWorkerSteps = isSingleDataFixture ? 1 : 6;
      const nextRefCounter = { value: 1 };
      let generation = 1;
      const stepHistory: string[] = [];

      for (let step = 1; step <= maxWorkerSteps; step++) {
        if (opts.shouldAbort()) {
          return { ok: false, summary: "Stopped.", title: extractedTitle };
        }
        opts.onProgress(
          step === 1 && isSingleDataFixture
            ? "Extracting page data silently…"
            : `Step ${step}/${maxWorkerSteps} · Reading page silently…`
        );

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
        extractedTitle = snap.title || page.url() || targetUrl;
        extractedText = [
          snap.title ? `Title: ${snap.title}` : "",
          snap.headings.length ? `Headings: ${snap.headings.join(" | ")}` : "",
          snap.bodyText ? `Content: ${snap.bodyText}` : "",
        ]
          .filter(Boolean)
          .join("\n");

        if (isSingleDataFixture || step === maxWorkerSteps) {
          break;
        }

        // Capture interactive `@eN` DOM elements for multi-step headless navigation
        generation += 1;
        const domSnap = await captureSemanticSnapshot(page, {
          tabId: "bg-worker",
          generation,
          nextRefCounter,
          maxNodes: 45,
        }).catch(() => null);

        const linksAndButtons = (domSnap?.elements ?? [])
          .filter(
            (el) =>
              !el.disabled &&
              !el.isSensitive &&
              el.name.trim().length > 0 &&
              (el.role === "link" || el.role === "button" || el.tagName === "a")
          )
          .slice(0, 32)
          .map((el) => ({
            ref: el.ref,
            role: el.role,
            name: el.name,
            href: el.href,
          }));

        const decision = await decideBackgroundBrowserStep({
          goal: opts.goal,
          url: page.url(),
          title: extractedTitle,
          headings: snap.headings,
          bodyText: snap.bodyText,
          linksAndButtons,
          history: stepHistory,
        });

        if (!decision) break;
        if (decision.action === "done" && decision.answer?.trim()) {
          // If we started on a search results page and haven't clicked any result yet,
          // prefer clicking the top relevant link if one is available; otherwise accept answer.
          if (startedFromSearch && step === 1 && linksAndButtons.length > 0 && !decision.answer) {
            continue;
          }
          multiStepAnswer = decision.answer.trim();
          break;
        }

        if (decision.action === "click" && decision.ref && domSnap) {
          const targetNode = linksAndButtons.find((l) => l.ref === decision.ref);
          opts.onProgress(
            `Step ${step}/${maxWorkerSteps} · Opening ${targetNode?.name.slice(0, 28) || decision.ref}…`
          );
          stepHistory.push(`click ${targetNode?.name.slice(0, 28) || decision.ref}`);
          await executeSemanticAction(
            page,
            {
              action: "click",
              ref: decision.ref,
              generation: domSnap.generation,
            },
            {
              tabId: "bg-worker",
              getGeneration: () => domSnap.generation,
              nextRefCounter,
            }
          ).catch(() => {});
          await page.waitForLoadState("domcontentloaded", { timeout: 6000 }).catch(() => {});
          await page.waitForTimeout(250);
          continue;
        }

        if (decision.action === "goto" && decision.url && /^https?:\/\//i.test(decision.url)) {
          opts.onProgress(`Step ${step}/${maxWorkerSteps} · Visiting ${decision.url.slice(0, 32)}…`);
          stepHistory.push(`goto ${decision.url.slice(0, 32)}`);
          await page.goto(decision.url, { waitUntil: "domcontentloaded", timeout: 10000 }).catch(() => {});
          await page.waitForTimeout(250);
          continue;
        }

        if (decision.action === "scroll") {
          stepHistory.push("scroll");
          await page.mouse.wheel(0, 650).catch(() => {});
          await page.waitForTimeout(200);
          continue;
        }

        break;
      }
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

  if (multiStepAnswer) {
    return {
      ok: true,
      summary: multiStepAnswer,
      title: extractedTitle,
    };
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

export class RicoMultiTaskHub {
  private tasks: InternalTask[] = [];
  private screenQueueRunning = false;
  private activeBgHwnds = new Set<number>();
  private activeChromeTabIds = new Set<number>();
  private listeners = new Set<(snap: TaskHubSnapshot) => void>();
  private deps: TaskHubRuntimeDeps = {};
  private extBridgeInitDone = false;

  constructor(deps?: TaskHubRuntimeDeps) {
    if (deps) this.deps = deps;
    this.ensureExtensionBridgeAlwaysOn();
  }

  /**
   * Task 10C: Ensure the local Chrome Extension WebSocket server
   * (`ws://127.0.0.1:3010/ws/extension`) is ALWAYS listening by default so real
   * Chrome auto-pairs the moment Rico Desktop or any Live API route boots.
   */
  public ensureExtensionBridgeAlwaysOn(): void {
    if (this.extBridgeInitDone) return;
    this.extBridgeInitDone = true;
    if (process.env.RICO_DISABLE_EXT_BRIDGE_AUTOSTART === "1") return;
    const bridge = getChromeExtensionBridge();
    bridge.subscribeConnection(() => {
      this.emit();
    });
    void bridge.ensureStarted().catch(() => false);
  }

  public async pairChromeExtension(opts?: {
    url?: string;
    waitForConnectMs?: number;
    force?: boolean;
  }) {
    const res = await getChromeExtensionBridge().ensureAutoPaired({
      autoLaunchChrome: true,
      url: opts?.url,
      waitForConnectMs: opts?.waitForConnectMs,
      force: opts?.force,
    });
    this.emit();
    return res;
  }

  public setRuntimeDeps(deps: TaskHubRuntimeDeps): void {
    this.deps = { ...deps };
  }

  public resetForTests(): void {
    this.tasks = [];
    this.screenQueueRunning = false;
    this.activeBgHwnds.clear();
    this.activeChromeTabIds.clear();
    this.deps = {};
    this.emit();
  }

  private isExtConnected(): boolean {
    if (this.deps.isExtensionConnected) return this.deps.isExtensionConnected();
    return getChromeExtensionBridge().isConnected();
  }

  private async listOpenWindows(): Promise<OsBridgeWindowInfo[]> {
    if (this.deps.listOpenWindows) return this.deps.listOpenWindows();
    return listOsWindowsViaBridge();
  }

  public subscribe(cb: (snap: TaskHubSnapshot) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  public getSnapshot(): TaskHubSnapshot {
    const visible = this.tasks.slice(-12).map((t) => ({
      id: t.id,
      kind: t.kind,
      lane: t.lane,
      title: t.title,
      goal: t.goal,
      url: t.url,
      boundWindowTitle: t.boundWindowTitle,
      boundTabId: t.boundTabId,
      keepsMouseFree: t.keepsMouseFree,
      routeReason: t.routeReason,
      status: t.status,
      stepSummary: t.stepSummary,
      stepsDone: t.stepsDone,
      maxSteps: t.maxSteps,
      retryCount: t.retryCount,
      steeringNotes: [...t.steeringNotes],
      resultSummary: t.resultSummary,
      traceId: t.traceId,
      traceUrl: t.traceUrl,
      modelUsed: t.modelUsed,
      startedAt: t.startedAt,
      updatedAt: t.updatedAt,
    }));
    const runningCount = visible.filter((t) => t.status === "running").length;
    const queuedCount = visible.filter((t) => t.status === "queued").length;
    const laneCounts = {
      screen: visible.filter(
        (t) => t.lane === "screen" && (t.status === "running" || t.status === "queued")
      ).length,
      chrome_tab: visible.filter(
        (t) => t.lane === "chrome_tab" && (t.status === "running" || t.status === "queued")
      ).length,
      bg_window: visible.filter(
        (t) => t.lane === "bg_window" && (t.status === "running" || t.status === "queued")
      ).length,
      background: visible.filter(
        (t) => t.lane === "background" && (t.status === "running" || t.status === "queued")
      ).length,
    };
    return {
      tasks: visible,
      runningCount,
      queuedCount,
      activeCount: runningCount + queuedCount,
      steeringRevision: getUnifiedLiveBrain().getSteeringRevision(),
      extensionConnected: this.isExtConnected(),
      recentTasks: getRecentTaskMemory(),
      laneCounts,
    };
  }

  private persistTask(task: InternalTask): void {
    getLocalTaskBook().upsert({
      id: task.id,
      title: task.title,
      goal: task.goal,
      lane: task.lane,
      kind: task.kind,
      status: task.status,
      boundWindowTitle: task.boundWindowTitle,
      boundHwnd: task.boundHwnd,
      notes: task.steeringNotes,
      resultSummary: task.resultSummary,
      retryCount: task.retryCount,
      createdAt: task.startedAt,
      updatedAt: task.updatedAt,
    });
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
   * Non-blocking 4-Lane Multi-Task Launcher (returns in < 5 ms!):
   * - Lane 1 (`chrome_tab`): Standard web tasks → parallel silent background tabs in your
   *   REAL logged-in Chrome (`@eN` DOM + 64 fields/sec `batch_fill`, mouse stays free!).
   * - Lane 2 (`bg_window`): Native Windows apps (Notepad, WhatsApp, Excel, Calculator, etc.) →
   *   parallel background windows via `PrintWindow` + Windows UIA `#N` + `PostMessageW`
   *   powered by Task 10B's `gemini-helium` streaming engine (mouse stays free!).
   * - Lane 3 (`background`): Pure web research / drafting → silent parallel workers.
   * - Lane 4 (`screen`): Reserved strictly for `<canvas>` apps (Canva, Figma, Excalidraw),
   *   browser games, video watching, Guide Mode, or self-healed escalations!
   */
  public startTask(opts: {
    kind: ManagedTaskKind;
    goal: string;
    url?: string;
    windowTitle?: string;
    maxSteps?: number;
    preferBackgroundWindow?: boolean;
    deepMode?: boolean;
    guideMode?: boolean;
    cursorPoint?: { x: number; y: number };
  }): ManagedTaskSnapshot {
    this.ensureExtensionBridgeAlwaysOn();
    const ext = getChromeExtensionBridge();
    if (ext.isConnected()) {
      ext.setControlState("idle");
    }

    // Deduplicate identical active/queued task goals launched within 6s (prevents voice double-spawns)
    const normGoal = opts.goal.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const duplicate = this.tasks.find(
      (t) =>
        (t.status === "running" || t.status === "queued") &&
        Date.now() - t.startedAt < 6000 &&
        t.goal.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() === normGoal
    );
    if (duplicate) {
      return this.getSnapshot().tasks.find((t) => t.id === duplicate.id)!;
    }

    const hasActiveScreen =
      this.screenQueueRunning ||
      this.tasks.some(
        (t) => t.lane === "screen" && (t.status === "running" || t.status === "queued")
      );

    let resolvedKind: ManagedTaskKind = opts.kind;
    if (resolvedKind === "plan") {
      resolvedKind = "visual";
    }

    const videoIntent = classifyVideoIntelligenceIntent(opts.goal, opts.url);
    const isVideoIntelTask = videoIntent.mode !== "none" && videoIntent.source !== null;

    if (isVideoIntelTask) {
      resolvedKind = "background";
    } else if (
      resolvedKind === "visual" &&
      hasActiveScreen &&
      !extractTargetDesktopAppFromGoal(opts.goal) &&
      classifySteeringVsNewTask(opts.goal, true) === "parallel_bg" &&
      !this.isExtConnected()
    ) {
      resolvedKind = looksLikeWebLookupGoal(opts.goal, opts.url)
        ? "background_browser"
        : "background";
    } else if (resolvedKind === "background" && looksLikeWebLookupGoal(opts.goal, opts.url)) {
      resolvedKind = "background_browser";
    }

    const initialLane: ManagedTaskLane =
      resolvedKind === "background" || resolvedKind === "background_browser"
        ? "background"
        : resolvedKind === "bg_window"
          ? "bg_window"
          : resolvedKind === "chrome_tab"
            ? "chrome_tab"
            : "screen";
    const now = Date.now();
    const task: InternalTask = {
      id: `task-${now}-${Math.random().toString(36).slice(2, 6)}`,
      kind: resolvedKind,
      lane: initialLane,
      title: makeShortTitle(opts.goal),
      goal: opts.goal.trim(),
      url: opts.url?.trim() || undefined,
      keepsMouseFree: initialLane !== "screen",
      routeReason: isVideoIntelTask
        ? videoIntent.mode === "video_to_action"
          ? "Video-to-Action: compiling tutorial playbook with gemini-helium agentic zoom"
          : "Video Intelligence: analyzing video with gemini-helium agentic zoom"
        : undefined,
      status: initialLane === "background" ? "running" : "queued",
      stepSummary: isVideoIntelTask
        ? videoIntent.mode === "video_to_action"
          ? "Watching video & compiling playbook…"
          : "Analyzing video with agentic zoom…"
        : initialLane === "background"
          ? "Running in parallel…"
          : "Routing to fastest lane…",
      stepsDone: 0,
      maxSteps:
        resolvedKind === "visual" || resolvedKind === "bg_window"
          ? computeStepBudget(opts.goal, opts.maxSteps)
          : opts.maxSteps ?? 50,
      retryCount: 0,
      steeringNotes: [],
      resultSummary: null,
      startedAt: now,
      updatedAt: now,
      aborted: false,
      abortController: new AbortController(),
      windowTitle: opts.windowTitle,
      preferBackgroundWindow: opts.preferBackgroundWindow,
      deepMode: opts.deepMode,
      guideMode: opts.guideMode,
      cursorPoint: opts.cursorPoint,
      videoIntent: isVideoIntelTask ? videoIntent : undefined,
    };

    if (this.tasks.length > 24) {
      this.tasks = this.tasks.filter(
        (t, idx) =>
          t.status === "running" ||
          t.status === "queued" ||
          idx >= this.tasks.length - 10
      );
    }
    this.tasks.push(task);
    this.persistTask(task);
    this.emit();

    if (isVideoIntelTask) {
      void this.executeVideoIntelligenceTask(task);
    } else if (initialLane === "background") {
      void this.executeBackgroundTask(task);
    } else {
      void this.dispatchSmartFourLane(task);
    }

    return this.getSnapshot().tasks.find((t) => t.id === task.id)!;
  }

  /**
   * Task 10C Automatic 4-Lane Dispatcher:
   * Evaluates live open Windows apps + Chrome Extension pairing in ~3 ms via `decideTaskLane()`
   * so standard web tasks run in parallel background Chrome tabs, native desktop apps run in
   * parallel background windows (`PrintWindow` + UIA `#N` + `PostMessageW`), and the Main Screen
   * is reserved cleanly for `<canvas>` apps, games, and foreground visual work!
   */
  private async dispatchSmartFourLane(task: InternalTask): Promise<void> {
    if (task.aborted) return;

    const appHint = extractTargetDesktopAppFromGoal(task.goal);
    let openWindows: OsBridgeWindowInfo[] = [];
    if (appHint || task.kind === "bg_window" || task.preferBackgroundWindow) {
      openWindows = await this.listOpenWindows().catch(() => []);
    }

    const claimedHwnds = new Set<number>(this.activeBgHwnds);
    for (const t of this.tasks) {
      if (t.id !== task.id && (t.status === "running" || t.status === "queued") && t.boundHwnd) {
        claimedHwnds.add(t.boundHwnd);
      }
    }

    const screenBusy =
      this.screenQueueRunning ||
      this.tasks.some(
        (t) =>
          t.id !== task.id &&
          t.lane === "screen" &&
          (t.status === "running" || t.status === "queued")
      );

    // True parallel native app multi-tasking: if the Screen lane is busy and the user asks
    // for a background-capable native app (e.g. Notepad, Calculator, Excel) that isn't open yet,
    // launch it cleanly & refresh open windows so it binds to `bg_window` in parallel!
    if (
      !this.deps.listOpenWindows &&
      screenBusy &&
      appHint &&
      isBackgroundCapableDesktopApp(appHint) &&
      !findMatchingOpenWindow(openWindows, appHint)
    ) {
      const launched = await launchOsAppViaBridge(appHint).catch(() => null);
      if (launched?.ok) {
        await new Promise((r) => setTimeout(r, 380));
        openWindows = await this.listOpenWindows().catch(() => openWindows);
      }
    }

    const route = decideTaskLane({
      goal: task.goal,
      explicitUrl: task.url,
      requestedKind: task.kind,
      extensionConnected: this.isExtConnected(),
      screenBusy,
      openWindows,
      claimedHwnds,
      preferBackgroundWindow: task.preferBackgroundWindow,
      guideMode: task.guideMode,
    });

    task.lane = route.lane;
    task.kind = route.kind;
    task.keepsMouseFree = route.keepsMouseFree;
    task.routeReason = route.reason;
    if (route.resolvedUrl) {
      task.url = route.resolvedUrl;
    }

    if (route.lane === "bg_window" && route.boundWindow) {
      // Reserve HWND synchronously before async worker yields so same-tick calls never double-bind!
      this.activeBgHwnds.add(route.boundWindow.hwnd);
      task.boundHwnd = route.boundWindow.hwnd;
      task.boundWindowTitle = route.boundWindow.title;
      task.windowTitle = route.boundWindow.title;
      task.status = "running";
      task.stepSummary = `BG App · ${route.boundWindow.title.slice(0, 28)}`;
      task.updatedAt = Date.now();
      this.persistTask(task);
      this.emit();
      void this.executeBgWindowTask(task);
      return;
    }

    if (route.lane === "chrome_tab" && route.resolvedUrl) {
      task.url = route.resolvedUrl;
      task.status = "running";
      task.stepSummary = `Chrome Tab · ${route.resolvedUrl.slice(0, 28)}`;
      task.updatedAt = Date.now();
      this.persistTask(task);
      this.emit();
      void this.executeChromeTabTask(task);
      return;
    }

    if (route.lane === "background") {
      task.status = "running";
      task.stepSummary = "Running in parallel…";
      task.updatedAt = Date.now();
      this.persistTask(task);
      this.emit();
      void this.executeBackgroundTask(task);
      return;
    }

    // Lane 4: Main Screen Drive lane (serialized so two Drive tasks never fight over the mouse)
    task.lane = "screen";
    task.kind = "visual";
    task.keepsMouseFree = false;
    if (this.screenQueueRunning && task.status === "queued") {
      task.stepSummary = "Queued — runs next";
      task.updatedAt = Date.now();
      this.persistTask(task);
      this.emit();
    }
    void this.drainScreenQueue();
  }

  private async executeBgWindowTask(task: InternalTask): Promise<void> {
    if (!task.boundHwnd) {
      task.lane = "screen";
      task.kind = "visual";
      task.keepsMouseFree = false;
      task.status = "queued";
      this.persistTask(task);
      this.emit();
      void this.drainScreenQueue();
      return;
    }

    const hwnd = task.boundHwnd;
    this.activeBgHwnds.add(hwnd);
    const useLegacy = process.env.RICO_USE_LEGACY_VISUAL_AGENT === "1";
    const runHelium = this.deps.runHeliumTask ?? runHeliumStreamingTask;

    try {
      const res = useLegacy
        ? await runVisualDesktopTask({
            goal: task.goal,
            maxSteps: task.maxSteps,
            windowTitle: task.boundWindowTitle || task.windowTitle,
            executionMode: "background",
            boundHwnd: hwnd,
            shouldAbort: () => task.aborted,
            getSteeringNotes: () => task.steeringNotes,
            onNote: (note) => getLocalTaskBook().addNote(task.id, note),
            onStep: (step) => {
              task.stepsDone = step.step;
              task.stepSummary = `BG App · ${task.boundWindowTitle?.slice(0, 24) || "Working…"}`;
              task.updatedAt = Date.now();
              this.emit();
            },
          })
        : await runHelium({
            taskId: task.id,
            goal: task.goal,
            maxSteps: task.maxSteps,
            windowTitle: task.boundWindowTitle || task.windowTitle,
            executionMode: "background",
            boundHwnd: hwnd,
            deepMode: task.deepMode,
            shouldAbort: () => task.aborted,
            abortSignal: task.abortController.signal,
            getSteeringNotes: () => task.steeringNotes,
            onNote: (note) => getLocalTaskBook().addNote(task.id, note),
            onStep: (step) => {
              task.stepsDone = step.step;
              task.stepSummary = `BG App · ${task.boundWindowTitle?.slice(0, 24) || "Working…"}`;
              task.updatedAt = Date.now();
              this.emit();
            },
          });

      if ("traceId" in res) {
        task.traceId = res.traceId;
        task.traceUrl = res.traceUrl;
        task.modelUsed = res.modelUsed;
      }

      if (task.aborted || res.status === "stopped") {
        task.status = "stopped";
        task.stepSummary = "Stopped.";
        task.resultSummary = "Stopped.";
      } else if (res.status === "needs_drive_escalation") {
        // Self-healing escalation: app needs Drive Mode (e.g. Ctrl+S or canvas drag) ->
        // automatically promote to Screen Drive lane instead of failing!
        task.kind = "visual";
        task.lane = "screen";
        task.keepsMouseFree = false;
        task.status = "queued";
        task.retryCount += 1;
        task.stepSummary = "Continuing in Drive Mode…";
        task.updatedAt = Date.now();
        this.persistTask(task);
        this.emit();
        void this.drainScreenQueue();
        return;
      } else {
        task.status = res.ok ? "completed" : "error";
        task.stepSummary = res.summary;
        task.resultSummary = res.summary;
        if (res.ok && res.summary) {
          getUnifiedLiveBrain().recordBackgroundArtifact(task.title, res.summary);
        }
      }
      task.updatedAt = Date.now();
      this.persistTask(task);
      this.emit();
    } catch (err) {
      if (!task.aborted && task.retryCount < 1) {
        task.retryCount += 1;
        task.kind = "visual";
        task.lane = "screen";
        task.keepsMouseFree = false;
        task.status = "queued";
        task.stepSummary = "Retrying in Drive Mode…";
        task.updatedAt = Date.now();
        this.persistTask(task);
        this.emit();
        void this.drainScreenQueue();
        return;
      }
      task.status = "error";
      task.stepSummary = err instanceof Error ? err.message : "Background window task failed.";
      task.resultSummary = task.stepSummary;
      task.updatedAt = Date.now();
      this.persistTask(task);
      this.emit();
    } finally {
      this.activeBgHwnds.delete(hwnd);
    }
  }

  private async executeChromeTabTask(task: InternalTask): Promise<void> {
    const targetUrl = resolveWebUrlFromGoal(task.goal, task.url, true);
    if (!targetUrl) {
      task.lane = "screen";
      task.kind = "visual";
      task.keepsMouseFree = false;
      task.status = "queued";
      this.persistTask(task);
      this.emit();
      void this.drainScreenQueue();
      return;
    }

    const runChrome = this.deps.runChromeTab ?? runParallelChromeTabWorker;
    let openedTabId: number | undefined;
    const res = await runChrome({
      goal: task.goal,
      url: targetUrl,
      shouldAbort: () => task.aborted,
      abortSignal: task.abortController.signal,
      claimedTabIds: new Set(this.activeChromeTabIds),
      getSteeringNotes: () => task.steeringNotes,
      onTabOpened: (tid) => {
        openedTabId = tid;
        task.boundTabId = tid;
        this.activeChromeTabIds.add(tid);
        this.emit();
      },
      onProgress: (msg) => {
        if (task.aborted) return;
        task.stepSummary = msg;
        task.updatedAt = Date.now();
        this.emit();
      },
    });

    const finalTabId = typeof res.tabId === "number" ? res.tabId : openedTabId;
    if (typeof finalTabId === "number") {
      task.boundTabId = finalTabId;
      this.activeChromeTabIds.delete(finalTabId);
    }
    if (res.modelUsed) {
      task.modelUsed = res.modelUsed;
    }

    if (task.aborted || res.status === "stopped") {
      task.status = "stopped";
      task.stepSummary = "Stopped.";
      task.resultSummary = "Stopped.";
    } else if (res.ok) {
      task.status = "completed";
      task.stepsDone = Math.max(1, res.actionsExecuted || task.stepsDone);
      task.stepSummary =
        res.batchFieldsFilled > 0 && res.fieldsPerSec
          ? `Done (Chrome tab · ${res.fieldsPerSec} fields/sec)`
          : "Done (real Chrome tab)";
      task.resultSummary = res.summary;
      getUnifiedLiveBrain().recordBackgroundArtifact(task.title, res.summary);
    } else if (
      !task.aborted &&
      res.status === "needs_screen_escalation" &&
      task.retryCount < 1
    ) {
      // Self-healing escalation: remember the already-loaded background tab so `drainScreenQueue`
      // focuses it ONLY when it is actually this task's turn on the Main Screen (NEVER hijacking
      // Chrome away from another foreground screen task that is still running!).
      if (typeof finalTabId === "number") {
        task.pendingFocusTabId = finalTabId;
      }
      task.retryCount += 1;
      task.kind = "visual";
      task.lane = "screen";
      task.keepsMouseFree = false;
      task.status = "queued";
      task.stepSummary = "Continuing visually in Chrome…";
      task.updatedAt = Date.now();
      this.persistTask(task);
      this.emit();
      void this.drainScreenQueue();
      return;
    } else {
      task.status = "error";
      task.stepSummary = res.summary;
      task.resultSummary = res.summary;
    }
    task.updatedAt = Date.now();
    this.persistTask(task);
    this.emit();
  }

  private async executeVideoIntelligenceTask(task: InternalTask): Promise<void> {
    const brain = getUnifiedLiveBrain();
    const intent = task.videoIntent;
    if (!intent?.source) {
      task.status = "error";
      task.stepSummary = "No video source detected.";
      task.resultSummary = task.stepSummary;
      task.updatedAt = Date.now();
      this.persistTask(task);
      this.emit();
      return;
    }

    try {
      if (intent.mode === "video_to_action") {
        const runner = this.deps.runVideoToAction ?? executeVideoToAction;
        const res = await runner({
          source: intent.source,
          userGoal: task.goal,
          saveAsTaughtSkill: true,
          executeNow: true,
          dispatchTask: ({ goal: compiledGoal, url: startUrl }) => {
            if (task.aborted) {
              return { taskId: "", lane: "stopped" };
            }
            const child = this.startTask({
              kind: "visual",
              goal: compiledGoal,
              url: startUrl,
            });
            return { taskId: child.id, lane: child.lane };
          },
        });

        task.modelUsed = res.modelUsed;
        if (task.aborted) {
          task.status = "stopped";
          task.stepSummary = "Stopped.";
          task.resultSummary = "Stopped.";
        } else if (res.ok && res.playbook) {
          task.status = "completed";
          task.stepsDone = res.playbook.steps.length;
          task.stepSummary = res.dispatchedTaskId
            ? `Playbook ready (${res.playbook.steps.length} steps) · Executing now`
            : `Playbook compiled (${res.playbook.steps.length} steps)`;
          task.resultSummary = `${res.playbook.title}: ${res.playbook.summary}`;
          brain.recordBackgroundArtifact(
            `Video Playbook: ${res.playbook.title}`,
            res.playbook.taughtSkillInstructions
          );
        } else {
          task.status = "error";
          task.stepSummary = res.error || "Video-to-Action failed.";
          task.resultSummary = task.stepSummary;
        }
      } else {
        const analyzer = this.deps.analyzeVideo ?? analyzeVideoWithHelium;
        const res = await analyzer({
          source: intent.source,
          prompt: task.goal,
        });

        task.modelUsed = res.modelUsed;
        if (task.aborted) {
          task.status = "stopped";
          task.stepSummary = "Stopped.";
          task.resultSummary = "Stopped.";
        } else if (res.ok) {
          task.status = "completed";
          task.stepsDone = Math.max(1, res.moments.length);
          task.stepSummary = `Analyzed (${res.moments.length} moments · ${res.agenticZoomCalls} zoom passes)`;
          task.resultSummary = res.answer || res.summary;
          brain.recordBackgroundArtifact(
            `Video Analysis: ${res.sourceLabel}`,
            [
              res.answer || res.summary,
              ...res.moments.slice(0, 6).map((m) => `[${m.timestamp}] ${m.title}: ${m.detail}`),
            ]
              .filter(Boolean)
              .join("\n")
          );
        } else {
          task.status = "error";
          task.stepSummary = res.error || "Video analysis failed.";
          task.resultSummary = task.stepSummary;
        }
      }
    } catch (err) {
      task.status = "error";
      task.stepSummary = err instanceof Error ? err.message : "Video intelligence failed.";
      task.resultSummary = task.stepSummary;
    }

    task.updatedAt = Date.now();
    this.persistTask(task);
    this.emit();
  }

  private async executeBackgroundTask(task: InternalTask): Promise<void> {
    const brain = getUnifiedLiveBrain();
    task.status = "running";
    task.updatedAt = Date.now();
    this.emit();

    const runBgBrowser = this.deps.runBackgroundBrowser ?? runBackgroundBrowserWorker;
    const runBgAi = this.deps.runBackgroundAi ?? runBackgroundAiResearch;

    let res =
      task.kind === "background_browser"
        ? await runBgBrowser({
            goal: task.goal,
            url: task.url,
            shouldAbort: () => task.aborted,
            onProgress: (msg) => {
              task.stepSummary = msg;
              task.updatedAt = Date.now();
              this.emit();
            },
          })
        : await runBgAi(task.goal, () => task.aborted);

    // Self-healing auto-retry: if headless browser failed or was blocked, automatically retry
    // via live Google Grounded Search before EVER giving up!
    if (!res.ok && !task.aborted && task.retryCount < 1) {
      task.retryCount += 1;
      task.stepSummary = "Retrying via live search…";
      task.updatedAt = Date.now();
      this.emit();
      const grounded = await searchWebGroundedFast(task.goal);
      if (grounded && !task.aborted) {
        res = { ok: true, summary: grounded };
      } else if (!task.aborted) {
        const fallback = await runBackgroundAiResearch(task.goal, () => task.aborted);
        if (fallback.ok) res = fallback;
      }
    }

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
        brain.recordBackgroundArtifact(task.title, res.summary);
      }
    }
    task.updatedAt = Date.now();
    this.persistTask(task);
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
        next.stepSummary = "Working…";
        next.updatedAt = Date.now();
        this.persistTask(next);
        this.emit();

        if (typeof next.pendingFocusTabId === "number") {
          const tabToFocus = next.pendingFocusTabId;
          next.pendingFocusTabId = undefined;
          if (getChromeExtensionBridge().isConnected()) {
            await getChromeExtensionBridge().focusTab(tabToFocus).catch(() => false);
          }
        }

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
    const useLegacy = process.env.RICO_USE_LEGACY_VISUAL_AGENT === "1";
    const useInteractionsCu = process.env.RICO_USE_COMPUTER_USE_INTERACTIONS === "1";
    for (let attempt = 0; attempt <= 1; attempt++) {
      if (task.aborted) return;
      try {
        const res = useLegacy
          ? await runVisualDesktopTask({
              goal: task.goal,
              maxSteps: task.maxSteps,
              windowTitle: task.windowTitle,
              executionMode: "drive",
              shouldAbort: () => task.aborted,
              getSteeringNotes: () => task.steeringNotes,
              onNote: (note) => getLocalTaskBook().addNote(task.id, note),
              onStep: (step) => {
                task.stepsDone = step.step;
                task.stepSummary = "Working…";
                task.updatedAt = Date.now();
                this.emit();
              },
            })
          : useInteractionsCu
            ? await runComputerUseTask({
                taskId: attempt === 0 ? task.id : `${task.id}_retry${attempt}`,
                goal: task.goal,
                maxSteps: task.maxSteps,
                windowTitle: task.windowTitle,
                deepMode: task.deepMode,
                guideMode: task.guideMode,
                shouldAbort: () => task.aborted,
                getSteeringNotes: () => task.steeringNotes,
                onNote: (note) => getLocalTaskBook().addNote(task.id, note),
                onStep: (step) => {
                  task.stepsDone = step.step;
                  task.stepSummary = "Working…";
                  task.updatedAt = Date.now();
                  this.emit();
                },
              })
            : await (this.deps.runHeliumTask ?? runHeliumStreamingTask)({
                taskId: attempt === 0 ? task.id : `${task.id}_retry${attempt}`,
                goal: task.goal,
                maxSteps: task.maxSteps,
                windowTitle: task.windowTitle,
                executionMode: "drive",
                deepMode: task.deepMode,
                guideMode: task.guideMode,
                cursorPoint: task.cursorPoint,
                shouldAbort: () => task.aborted,
                abortSignal: task.abortController.signal,
                getSteeringNotes: () => task.steeringNotes,
                onNote: (note) => getLocalTaskBook().addNote(task.id, note),
                onStep: (step) => {
                  task.stepsDone = step.step;
                  task.stepSummary = "Working…";
                  task.updatedAt = Date.now();
                  this.emit();
                },
              });

        if ("traceId" in res) {
          task.traceId = res.traceId;
          task.traceUrl = res.traceUrl;
          task.modelUsed = res.modelUsed;
        }

        if (task.aborted || res.status === "stopped") {
          task.status = "stopped";
          task.stepSummary = res.summary;
          task.resultSummary = res.summary;
          task.updatedAt = Date.now();
          this.persistTask(task);
          this.emit();
          return;
        }

        if (!res.ok && res.status === "error" && attempt === 0 && !task.aborted) {
          // Self-healing auto-retry on transient failure instead of immediately dying!
          task.retryCount += 1;
          task.stepSummary = "Recovering & retrying…";
          task.updatedAt = Date.now();
          this.persistTask(task);
          this.emit();
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }

        task.status = res.ok ? "completed" : "error";
        task.stepSummary = res.summary;
        task.resultSummary = res.summary;
        task.updatedAt = Date.now();
        if (res.ok && res.summary) {
          getUnifiedLiveBrain().recordBackgroundArtifact(task.title, res.summary);
        }
        getUnifiedLiveBrain().recordMemory("system", `Done: ${task.title}`, res.summary);
        this.persistTask(task);
        this.emit();
        return;
      } catch (err) {
        if (attempt === 0 && !task.aborted) {
          task.retryCount += 1;
          task.stepSummary = "Recovering & retrying…";
          task.updatedAt = Date.now();
          this.emit();
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
        task.status = "error";
        task.stepSummary = err instanceof Error ? err.message : "Visual task failed.";
        task.resultSummary = task.stepSummary;
        task.updatedAt = Date.now();
        this.persistTask(task);
        this.emit();
        return;
      }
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
          .find(
            (t) =>
              (t.lane === "screen" || t.lane === "bg_window" || t.lane === "chrome_tab") &&
              (t.status === "running" || t.status === "queued")
          );
    if (!target) return null;

    target.steeringNotes.push(clean);
    target.stepSummary = `Steering: “${clean}”`;
    target.updatedAt = Date.now();
    getLocalTaskBook().addNote(target.id, `User steer: ${clean}`);
    this.persistTask(target);
    if (target.kind === "plan") {
      getStreamingPlanner().steer(clean);
    }
    this.emit();
    return this.getSnapshot().tasks.find((t) => t.id === target.id) ?? null;
  }

  private abortSingleTaskInternal(t: InternalTask): void {
    t.aborted = true;
    t.abortController.abort();
    t.status = "stopped";
    t.stepSummary = "Stopped.";
    t.resultSummary = "Stopped.";
    t.updatedAt = Date.now();
    this.persistTask(t);
    // Abort ONLY this specific task's Helium/Visual worker — NEVER touch other running tasks!
    abortRunningHeliumStreamingTask(t.id);
    if (t.lane === "screen") {
      abortRunningComputerUseTask();
      abortRunningVisualTask();
      if (t.kind === "plan") getStreamingPlanner().stop();
    }
  }

  /**
   * Granular targeted stop (supports stopping 1 specific task out of 5+ running tasks!):
   * - `taskId`: stops ONLY that exact task ID
   * - `index`: stops the Nth active/queued task (1-based, or -1 for most recent)
   * - `currentOnly`: stops ONLY the current foreground/active task (matches `activeWindowTitle` or screen lane)
   * - `target`: fuzzy-matches active tasks by name/keyword/app/URL (e.g. "game", "password game", "muse", "canva")
   * - none of the above: stops ALL active/queued tasks across all lanes (NEVER hides/closes Rico!)
   */
  public stopTasks(opts?: {
    taskId?: string;
    target?: string;
    index?: number;
    currentOnly?: boolean;
    activeWindowTitle?: string;
  }): {
    snapshot: TaskHubSnapshot;
    stoppedTasks: ManagedTaskSnapshot[];
    message: string;
  } {
    getUnifiedLiveBrain().bumpSteeringRevision("task_hub_stop");
    const active = this.tasks.filter((t) => t.status === "running" || t.status === "queued");

    // 1. Exact taskId
    if (opts?.taskId?.trim()) {
      const id = opts.taskId.trim();
      const match = active.find((t) => t.id === id);
      if (!match) {
        return {
          snapshot: this.getSnapshot(),
          stoppedTasks: [],
          message: "Task was not running.",
        };
      }
      this.abortSingleTaskInternal(match);
      this.emit();
      const snap = this.getSnapshot();
      const stoppedSnap = snap.tasks.find((item) => item.id === match.id);
      return {
        snapshot: snap,
        stoppedTasks: stoppedSnap ? [stoppedSnap] : [],
        message: `Stopped "${match.title}".${snap.activeCount > 0 ? ` (${snap.activeCount} other task${snap.activeCount === 1 ? "" : "s"} still running)` : ""}`,
      };
    }

    // 2. Indexed task ("stop task 2" / "stop the last task")
    if (typeof opts?.index === "number" && opts.index !== 0) {
      const idx = opts.index < 0 ? active.length + opts.index : opts.index - 1;
      const match = idx >= 0 && idx < active.length ? active[idx] : undefined;
      if (!match) {
        return {
          snapshot: this.getSnapshot(),
          stoppedTasks: [],
          message:
            active.length === 0
              ? "No active tasks running."
              : `No task #${opts.index} (${active.length} active).`,
        };
      }
      this.abortSingleTaskInternal(match);
      this.emit();
      const snap = this.getSnapshot();
      const stoppedSnap = snap.tasks.find((item) => item.id === match.id);
      return {
        snapshot: snap,
        stoppedTasks: stoppedSnap ? [stoppedSnap] : [],
        message: `Stopped task #${idx + 1}: "${match.title}".${snap.activeCount > 0 ? ` (${snap.activeCount} still running)` : ""}`,
      };
    }

    // 3. "stop this task" / "stop current task" -> ONLY the active foreground / matching window task!
    if (opts?.currentOnly) {
      let match: InternalTask | undefined;
      const aw = opts.activeWindowTitle?.trim().toLowerCase();
      if (aw) {
        match = active.find(
          (t) =>
            (t.boundWindowTitle && aw.includes(t.boundWindowTitle.toLowerCase())) ||
            (t.windowTitle && aw.includes(t.windowTitle.toLowerCase())) ||
            (t.url && aw.includes(t.url.replace(/^https?:\/\/(?:www\.)?/i, "").split("/")[0].toLowerCase()))
        );
      }
      if (!match) {
        match =
          active.find((t) => t.lane === "screen" && t.status === "running") ??
          [...active].reverse().find((t) => t.status === "running") ??
          active[active.length - 1];
      }
      if (!match) {
        return {
          snapshot: this.getSnapshot(),
          stoppedTasks: [],
          message: "No active task to stop.",
        };
      }
      this.abortSingleTaskInternal(match);
      this.emit();
      const snap = this.getSnapshot();
      const stoppedSnap = snap.tasks.find((item) => item.id === match.id);
      return {
        snapshot: snap,
        stoppedTasks: stoppedSnap ? [stoppedSnap] : [],
        message: `Stopped "${match.title}".${snap.activeCount > 0 ? ` (${snap.activeCount} other task${snap.activeCount === 1 ? "" : "s"} still running)` : ""}`,
      };
    }

    // 4. Fuzzy target query ("stop the game", "stop muse", "cancel password game")
    if (opts?.target?.trim()) {
      const q = opts.target.trim();
      const scored = active
        .map((t) => ({ task: t, score: scoreTaskForStopQuery(t, q) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score);

      if (scored.length === 0) {
        return {
          snapshot: this.getSnapshot(),
          stoppedTasks: [],
          message:
            active.length === 0
              ? "No active tasks running."
              : `No active task matched "${q}" — kept ${active.length} running task${active.length === 1 ? "" : "s"} untouched.`,
        };
      }

      const bestScore = scored[0].score;
      const toStop = scored.filter((x) => x.score === bestScore).map((x) => x.task);
      for (const t of toStop) {
        this.abortSingleTaskInternal(t);
      }
      this.emit();
      const snap = this.getSnapshot();
      const stoppedIds = new Set(toStop.map((t) => t.id));
      const stoppedSnaps = snap.tasks.filter((item) => stoppedIds.has(item.id));
      const names = toStop.map((t) => `"${t.title}"`).join(", ");
      return {
        snapshot: snap,
        stoppedTasks: stoppedSnaps,
        message: `Stopped ${names}.${snap.activeCount > 0 ? ` (${snap.activeCount} other task${snap.activeCount === 1 ? "" : "s"} still running)` : ""}`,
      };
    }

    // 5. Global Stop ALL tasks (explicit "stop everything" / "stop all" / Esc Esc)
    abortRunningHeliumStreamingTask();
    abortRunningComputerUseTask();
    abortRunningVisualTask();
    getStreamingPlanner().stop();
    const ext = getChromeExtensionBridge();
    if (ext.isConnected()) {
      ext.emergencyStop("Stopped all tasks");
    }
    void stopOsEngineViaBridge();
    const stoppedIds = new Set<string>();
    for (const t of active) {
      t.aborted = true;
      t.abortController.abort();
      t.status = "stopped";
      t.stepSummary = "Stopped.";
      t.resultSummary = "Stopped.";
      t.updatedAt = Date.now();
      this.persistTask(t);
      stoppedIds.add(t.id);
    }
    this.emit();
    const snap = this.getSnapshot();
    return {
      snapshot: snap,
      stoppedTasks: snap.tasks.filter((item) => stoppedIds.has(item.id)),
      message:
        stoppedIds.size > 0
          ? `Stopped all ${stoppedIds.size} task${stoppedIds.size === 1 ? "" : "s"}.`
          : "Stopped.",
    };
  }

  public stopTask(taskId?: string): TaskHubSnapshot {
    return this.stopTasks(taskId ? { taskId } : undefined).snapshot;
  }

  public dismissTask(taskId: string): TaskHubSnapshot {
    this.tasks = this.tasks.filter((t) => t.id !== taskId);
    this.emit();
    return this.getSnapshot();
  }
}

const TASK_HUB_SINGLETON_VERSION = 112;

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
