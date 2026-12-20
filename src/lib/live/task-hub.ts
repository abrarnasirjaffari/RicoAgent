import type { Browser } from "playwright";
import {
  captureSemanticSnapshot,
  executeSemanticAction,
} from "@/lib/browser/semantic-snapshot";
import { getChromeExtensionBridge } from "./extension-bridge";
import { getConfiguredGeminiApiKey } from "./gemini-decision-client";
import {
  classifySteeringVsNewTask,
  computeStepBudget,
  getUnifiedLiveBrain,
} from "./live-brain";
import { launchLiveChromium } from "./live-session-manager";
import {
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
  runHeliumStreamingTask,
} from "./helium-streaming-engine";
import {
  abortRunningVisualTask,
  runVisualDesktopTask,
} from "./visual-desktop-agent";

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
}

interface InternalTask extends ManagedTaskSnapshot {
  aborted: boolean;
  windowTitle?: string;
  boundHwnd?: number;
  boundTabId?: number;
  deepMode?: boolean;
  guideMode?: boolean;
}

/**
 * Extracts an explicit native desktop app name mentioned in a task goal (e.g.
 * "in Notepad write ...", "in WhatsApp reply to ...", "in Excel update ...") so
 * TaskHub can bind it to an already-open Windows `hwnd` and run it IN PARALLEL
 * via Background Mode (PrintWindow + UIA `#N` + PostMessage) without stealing
 * the user's mouse or blocking Task 1!
 */
export function extractTargetDesktopAppFromGoal(goal: string): string | null {
  const clean = goal.trim();
  const explicitMatch = clean.match(
    /\b(?:in|on|inside|using|with|open|switch\s+to|focus)\s+(notepad|calculator|calc|whatsapp|excel|word|powerpoint|outlook|slack|discord|notion|vs\s*code|visual\s+studio\s+code|code|explorer|file\s+explorer|terminal|powershell|cmd|paint|mspaint|telegram|spotify|postman|obsidian)\b/i
  );
  if (explicitMatch) {
    const raw = explicitMatch[1].toLowerCase().replace(/\s+/g, " ");
    if (raw === "calc") return "calculator";
    if (raw === "vs code" || raw === "visual studio code") return "code";
    if (raw === "mspaint") return "paint";
    if (raw === "file explorer") return "explorer";
    return raw;
  }
  return null;
}

function findMatchingOpenWindow(
  windows: OsBridgeWindowInfo[],
  appHint: string
): OsBridgeWindowInfo | null {
  const q = appHint.trim().toLowerCase();
  if (!q) return null;
  return (
    windows.find((w) => {
      const proc = w.process_name.toLowerCase();
      const title = w.title.toLowerCase();
      if (q === "code") return proc.includes("code.exe") || title.includes("visual studio code");
      if (q === "explorer") return proc === "explorer.exe" && !title.includes("program manager");
      return proc.includes(q) || title.includes(q);
    }) ?? null
  );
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
  return /\b(check\s+website|scrape|fetch\s+page|browse|look\s+up|search\s+(?:online|the\s+web|for|google|github)|check\s+(?:the\s+)?(?:pricing|price|docs|status|readme|news|weather|github)|find\s+(?:out|online|pricing|the\s+latest)|compare\s+(?:prices|pricing|plans))\b/i.test(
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

/**
 * Silent parallel logged-in Chrome Tab worker (uses your OWN real Chrome via the paired
 * Rico Browser Extension on a dedicated `tabId` — already logged into Gmail, GitHub, Stripe,
 * Notion, etc., without hijacking your mouse or stealing focus from your foreground app!).
 */
async function runParallelChromeTabWorker(opts: {
  goal: string;
  url: string;
  shouldAbort: () => boolean;
  onProgress: (msg: string) => void;
}): Promise<{ ok: boolean; summary: string; title: string; tabId?: number }> {
  const extBridge = getChromeExtensionBridge();
  if (!extBridge.isConnected()) {
    return {
      ok: false,
      summary: "Chrome Extension is not connected.",
      title: opts.goal,
    };
  }

  let tabId: number | undefined;
  let pageTitle = opts.url;
  const history: string[] = [];

  try {
    opts.onProgress(`Opening real Chrome tab: ${opts.url.slice(0, 38)}…`);
    const opened = await extBridge.openTab(opts.url, true);
    tabId = opened.tabId;
    pageTitle = opened.title || opts.url;
    await new Promise((r) => setTimeout(r, 900));

    for (let step = 1; step <= 8; step++) {
      if (opts.shouldAbort()) {
        return { ok: false, summary: "Stopped.", title: pageTitle, tabId };
      }
      opts.onProgress(`Chrome Tab Step ${step}/8 · Reading page…`);
      const domSnap = await extBridge.snapshotDom(tabId).catch(() => null);
      if (!domSnap) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      pageTitle = domSnap.title || pageTitle;

      const linksAndButtons = (domSnap.elements ?? [])
        .filter((el) => !el.sensitive && (el.label || el.placeholder))
        .slice(0, 36)
        .map((el) => ({
          ref: el.ref,
          role: el.role || el.tag,
          name: (el.label || el.placeholder || "").slice(0, 64),
          href: undefined as string | undefined,
        }));

      const bodyText = linksAndButtons
        .map((el) => `${el.ref} [${el.role}] ${el.name}`)
        .join(" | ")
        .slice(0, 3200);

      const decision = await decideBackgroundBrowserStep({
        goal: opts.goal,
        url: domSnap.url || opts.url,
        title: pageTitle,
        headings: [pageTitle],
        bodyText,
        linksAndButtons,
        history,
      });

      if (!decision) break;
      if (decision.action === "done" && decision.answer?.trim()) {
        return {
          ok: true,
          summary: decision.answer.trim(),
          title: pageTitle,
          tabId,
        };
      }
      if (decision.action === "click" && decision.ref) {
        history.push(`click ${decision.ref}`);
        await extBridge.act({ action: "click", elementRef: decision.ref, tabId }).catch(() => null);
        await new Promise((r) => setTimeout(r, 700));
        continue;
      }
      if (decision.action === "goto" && decision.url) {
        history.push(`goto ${decision.url.slice(0, 32)}`);
        const nav = await extBridge.openTab(decision.url, false);
        tabId = nav.tabId;
        await new Promise((r) => setTimeout(r, 900));
        continue;
      }
      if (decision.action === "scroll") {
        history.push("scroll");
        await extBridge.act({ action: "scroll", deltaY: 540, tabId }).catch(() => null);
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      break;
    }

    return {
      ok: false,
      summary: `Opened ${pageTitle} in real Chrome, but task needs visual/mouse interaction.`,
      title: pageTitle,
      tabId,
    };
  } catch (err) {
    return {
      ok: false,
      summary: err instanceof Error ? err.message : "Chrome tab worker failed.",
      title: pageTitle,
      tabId,
    };
  }
}

class RicoMultiTaskHub {
  private tasks: InternalTask[] = [];
  private screenQueueRunning = false;
  private activeBgHwnds = new Set<number>();
  private listeners = new Set<(snap: TaskHubSnapshot) => void>();

  public subscribe(cb: (snap: TaskHubSnapshot) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  public getSnapshot(): TaskHubSnapshot {
    const visible = this.tasks.slice(-10).map((t) => ({
      id: t.id,
      kind: t.kind,
      lane: t.lane,
      title: t.title,
      goal: t.goal,
      url: t.url,
      boundWindowTitle: t.boundWindowTitle,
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
    return {
      tasks: visible,
      runningCount,
      queuedCount,
      activeCount: runningCount + queuedCount,
      steeringRevision: getUnifiedLiveBrain().getSteeringRevision(),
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
   * Non-blocking multi-lane task launcher (returns in < 5 ms!):
   * - `background` & `background_browser`: run IMMEDIATELY IN PARALLEL in silent web/AI workers.
   * - `bg_window`: binds to an open Windows `hwnd` and runs IMMEDIATELY IN PARALLEL via
   *   PrintWindow + Windows UIA `#N` + PostMessage (zero mouse hijack, zero waiting for Task 1!).
   * - `chrome_tab`: runs IN PARALLEL inside a dedicated tab of your real logged-in Chrome!
   * - `visual` / `screen`: runs on the desktop screen lane (and automatically probes whether
   *   a 2nd Windows app task can run IN PARALLEL on `bg_window` while Task 1 owns the screen!).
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
  }): ManagedTaskSnapshot {
    const hasActiveScreen =
      this.screenQueueRunning ||
      this.tasks.some(
        (t) => t.lane === "screen" && (t.status === "running" || t.status === "queued")
      );

    let resolvedKind: ManagedTaskKind = opts.kind;
    // Unify legacy `plan` kind onto the single Freefall visual+UIA engine!
    if (resolvedKind === "plan") {
      resolvedKind = "visual";
    }

    if (
      resolvedKind === "visual" &&
      hasActiveScreen &&
      classifySteeringVsNewTask(opts.goal, true) === "parallel_bg"
    ) {
      resolvedKind = looksLikeWebLookupGoal(opts.goal, opts.url)
        ? "background_browser"
        : "background";
    } else if (resolvedKind === "background" && looksLikeWebLookupGoal(opts.goal, opts.url)) {
      resolvedKind = "background_browser";
    }

    const lane: ManagedTaskLane =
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
      lane,
      title: makeShortTitle(opts.goal),
      goal: opts.goal.trim(),
      url: opts.url?.trim() || undefined,
      status: lane === "background" ? "running" : "queued",
      stepSummary:
        lane === "background"
          ? "Running in parallel…"
          : hasActiveScreen
            ? "Checking parallel lane…"
            : "Working…",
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
      windowTitle: opts.windowTitle,
      deepMode: opts.deepMode,
      guideMode: opts.guideMode,
    };

    if (this.tasks.length > 20) {
      this.tasks = this.tasks.filter(
        (t, idx) =>
          t.status === "running" ||
          t.status === "queued" ||
          idx >= this.tasks.length - 8
      );
    }
    this.tasks.push(task);
    this.persistTask(task);
    this.emit();

    if (lane === "background") {
      void this.executeBackgroundTask(task);
    } else if (lane === "bg_window") {
      void this.dispatchSmartParallelOrScreen(task, true);
    } else if (lane === "chrome_tab") {
      void this.executeChromeTabTask(task);
    } else {
      void this.dispatchSmartParallelOrScreen(task, Boolean(opts.preferBackgroundWindow || hasActiveScreen));
    }

    return this.getSnapshot().tasks.find((t) => t.id === task.id)!;
  }

  /**
   * Smart Windows Multi-Tasking Dispatcher:
   * Checks in ~5 ms whether this task targets a distinct open Windows app (`hwnd`) or a
   * real logged-in Chrome tab that can run IN PARALLEL right now without touching the mouse
   * or waiting behind Task 1! Otherwise routes cleanly into the Screen Drive queue.
   */
  private async dispatchSmartParallelOrScreen(
    task: InternalTask,
    tryParallelFirst: boolean
  ): Promise<void> {
    if (task.aborted) return;

    if (tryParallelFirst) {
      // 1. Check if the task targets a specific open native Windows app whose HWND is free!
      const appHint = extractTargetDesktopAppFromGoal(task.goal);
      if (appHint) {
        try {
          const openWindows = await listOsWindowsViaBridge();
          const match = findMatchingOpenWindow(openWindows, appHint);
          const alreadyClaimedByRunning =
            match &&
            (this.activeBgHwnds.has(match.hwnd) ||
              this.tasks.some(
                (t) =>
                  t.id !== task.id &&
                  t.status === "running" &&
                  t.boundHwnd === match.hwnd
              ));

          if (match && !alreadyClaimedByRunning && !match.is_foreground) {
            task.kind = "bg_window";
            task.lane = "bg_window";
            task.boundHwnd = match.hwnd;
            task.boundWindowTitle = match.title;
            task.windowTitle = match.title;
            task.status = "running";
            task.stepSummary = `Background · ${match.title.slice(0, 28)}`;
            task.updatedAt = Date.now();
            this.persistTask(task);
            this.emit();
            void this.executeBgWindowTask(task);
            return;
          }
        } catch {
          // Fall through cleanly to Chrome tab or Screen queue
        }
      }

      // 2. If Screen lane is busy and this task targets a web URL while Chrome Extension is paired,
      // run it IN PARALLEL inside a real logged-in Chrome tab!
      const explicitUrl = extractUrlFromGoal(task.goal, task.url);
      if (
        this.screenQueueRunning &&
        explicitUrl &&
        getChromeExtensionBridge().isConnected()
      ) {
        task.kind = "chrome_tab";
        task.lane = "chrome_tab";
        task.url = explicitUrl;
        task.status = "running";
        task.stepSummary = `Chrome Tab · ${explicitUrl.slice(0, 28)}`;
        task.updatedAt = Date.now();
        this.persistTask(task);
        this.emit();
        void this.executeChromeTabTask(task);
        return;
      }
    }

    // Default: run cleanly on the Screen lane (serialized so two Drive tasks never fight over the mouse)
    task.lane = "screen";
    task.kind = "visual";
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
      task.status = "queued";
      this.persistTask(task);
      this.emit();
      void this.drainScreenQueue();
      return;
    }

    const hwnd = task.boundHwnd;
    this.activeBgHwnds.add(hwnd);
    try {
      const res = await runVisualDesktopTask({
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
          task.stepSummary = `Background · ${task.boundWindowTitle?.slice(0, 24) || "Working…"}`;
          task.updatedAt = Date.now();
          this.emit();
        },
      });

      if (task.aborted || res.status === "stopped") {
        task.status = "stopped";
        task.stepSummary = "Stopped.";
        task.resultSummary = "Stopped.";
      } else if (res.status === "needs_drive_escalation") {
        // Self-healing escalation: app needs Drive Mode (e.g. Ctrl+S or canvas drag) ->
        // automatically promote to Screen Drive lane instead of failing!
        task.kind = "visual";
        task.lane = "screen";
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
    const targetUrl = extractUrlFromGoal(task.goal, task.url);
    if (!targetUrl) {
      task.lane = "screen";
      task.kind = "visual";
      task.status = "queued";
      this.persistTask(task);
      this.emit();
      void this.drainScreenQueue();
      return;
    }

    const res = await runParallelChromeTabWorker({
      goal: task.goal,
      url: targetUrl,
      shouldAbort: () => task.aborted,
      onProgress: (msg) => {
        task.stepSummary = msg;
        task.updatedAt = Date.now();
        this.emit();
      },
    });

    if (task.aborted) {
      task.status = "stopped";
      task.stepSummary = "Stopped.";
      task.resultSummary = "Stopped.";
    } else if (res.ok) {
      task.status = "completed";
      task.stepsDone = Math.max(1, task.stepsDone);
      task.stepSummary = "Done (real Chrome tab)";
      task.resultSummary = res.summary;
      getUnifiedLiveBrain().recordBackgroundArtifact(task.title, res.summary);
    } else if (task.retryCount < 1) {
      // Self-healing escalation: if real Chrome tab needs visual/canvas clicks, promote to Screen lane!
      task.retryCount += 1;
      task.kind = "visual";
      task.lane = "screen";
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

  private async executeBackgroundTask(task: InternalTask): Promise<void> {
    const brain = getUnifiedLiveBrain();
    task.status = "running";
    task.updatedAt = Date.now();
    this.emit();

    let res =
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
            : await runHeliumStreamingTask({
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
        this.persistTask(t);
        if (t.lane === "screen") {
          abortRunningHeliumStreamingTask();
          abortRunningComputerUseTask();
          abortRunningVisualTask();
          if (t.kind === "plan") getStreamingPlanner().stop();
        }
      }
      this.emit();
      return this.getSnapshot();
    }

    // Stop ALL tasks
    abortRunningHeliumStreamingTask();
    abortRunningComputerUseTask();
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
        this.persistTask(t);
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

const TASK_HUB_SINGLETON_VERSION = 92;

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
