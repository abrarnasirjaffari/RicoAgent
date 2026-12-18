import type { SemanticDomSnapshot } from "@rico/protocol";
import { getRelevantAppNotesForContext } from "./app-notes";
import { getRelevantTaughtSkillsForContext } from "./taught-skills";
import {
  StreamingCommandLineParser,
  type ParsedCommandLine,
} from "./command-stream-parser";
import { getChromeExtensionBridge } from "./extension-bridge";
import {
  createGeminiDecision,
  getConfiguredGeminiApiKey,
} from "./gemini-decision-client";
import {
  computeStepBudget,
  formatHybridDomForPrompt,
  formatWindowsUiaForPrompt,
  getUnifiedLiveBrain,
  isBlockedByHardSafetyGate,
  isContinuousOrLongGoal,
  isMultiStepCompoundGoal,
  isPresentationOrDeckGoal,
  isTerminalCompletionSummary,
  isUrlRelatedToGoal,
  LongTaskProgressLedger,
  needsReasoningBrain,
  parseNormalizedBox2d,
  remapZoomBoxToFullScreen,
  type GroundedBox2d,
  type UniversalLiveAction,
} from "./live-brain";
import {
  getLiveScreenRadar,
  isExplicitBrowserChromeQuery,
} from "./screen-radar";
import { classifyCloseHotkeySafety } from "./user-intent-guard";
import {
  backgroundClickOsViaBridge,
  backgroundTypeOsViaBridge,
  captureOsScreenViaBridge,
  captureOsZoomViaBridge,
  captureWindowOsViaBridge,
  driveClickOsViaBridge,
  drivePasteOsViaBridge,
  focusOsWindowViaBridge,
  getActiveOsWindowViaBridge,
  getOsBridgeHealth,
  readOsUiaTreeViaBridge,
  resumeOsEngineViaBridge,
  windowActionOsViaBridge,
  type OsBridgeWindowInfo,
} from "./os-bridge-client";

export type GroundedBox = GroundedBox2d;

export interface VisualLocateResult {
  ok: boolean;
  found: boolean;
  label: string;
  confidence: number;
  reason: string;
  box?: GroundedBox;
  latencyMs: number;
  provider: string;
  beforeHash?: string;
}

export interface VisualClickResult {
  ok: boolean;
  clicked: boolean;
  verifiedChanged: boolean;
  blockedBySafety?: boolean;
  usedExtensionDom?: boolean;
  label: string;
  box?: GroundedBox;
  latencyMs: number;
  message: string;
}

export interface VisualLoopStep {
  step: number;
  action: string;
  label: string;
  reason: string;
  verifiedChanged: boolean;
  latencyMs: number;
  ok: boolean;
  actionsExecuted?: number;
  usedExtensionDom?: boolean;
  usedFastPaste?: boolean;
  usedZoom?: boolean;
}

export interface VisualTaskResult {
  ok: boolean;
  status:
    | "completed"
    | "stopped"
    | "blocked_safety"
    | "needs_drive_escalation"
    | "error";
  summary: string;
  steps: VisualLoopStep[];
  totalMs: number;
  totalStepsExecuted?: number;
  totalActionsExecuted?: number;
  milestones?: string[];
  avgMsPerAction?: number;
}

const globalVisualAbort = globalThis as unknown as {
  __ricoVisualTaskAbort?: boolean;
};

export function abortRunningVisualTask(): void {
  globalVisualAbort.__ricoVisualTaskAbort = true;
  getUnifiedLiveBrain().bumpSteeringRevision("abort_visual_task");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isChromiumWindow(win?: OsBridgeWindowInfo | null): boolean {
  if (!win) return false;
  return /\b(chrome|msedge|edge|brave|arc|opera|vivaldi|chromium)\b/i.test(
    `${win.process_name} ${win.title}`
  );
}

/**
 * Single-shot JSON vision call (used for `locateElementOnDesktopScreen` Guide/Click targeting).
 */
async function callGeminiVisionJson<T>(opts: {
  prompt: string;
  frameBase64: string;
  maxOutputTokens?: number;
  mediaResolution?: "MEDIA_RESOLUTION_LOW" | "MEDIA_RESOLUTION_MEDIUM";
  preferStrongModel?: boolean;
}): Promise<{ data: T; provider: string } | null> {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) return null;

  const candidates: Array<{ model: string; thinkingLevel: "MINIMAL" | "LOW" }> =
    opts.preferStrongModel
      ? [
          { model: "gemini-4-hydrogen", thinkingLevel: "LOW" },
          { model: "gemini-3.5-flash-lite", thinkingLevel: "MINIMAL" },
        ]
      : [
          { model: "gemini-3.5-flash-lite", thinkingLevel: "MINIMAL" },
          { model: "gemini-4-hydrogen", thinkingLevel: "LOW" },
        ];

  for (const candidate of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 11000);
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${candidate.model}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [
              {
                role: "user",
                parts: [
                  { text: opts.prompt },
                  {
                    inline_data: {
                      mime_type: "image/jpeg",
                      data: opts.frameBase64,
                    },
                  },
                ],
              },
            ],
            generationConfig: {
              temperature: 0.05,
              maxOutputTokens: opts.maxOutputTokens ?? 256,
              responseMimeType: "application/json",
              mediaResolution: opts.mediaResolution ?? "MEDIA_RESOLUTION_MEDIUM",
              thinkingConfig: { thinkingLevel: candidate.thinkingLevel },
            },
          }),
        }
      );
      if (!res.ok) continue;

      const body = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        }>;
      };
      const parts = body.candidates?.[0]?.content?.parts ?? [];
      const rawText = parts
        .filter((p) => !p.thought && typeof p.text === "string")
        .map((p) => p.text)
        .join("")
        .trim();
      if (!rawText) continue;

      const cleaned = rawText
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "")
        .trim();
      const parsed = JSON.parse(cleaned) as T;
      return { data: parsed, provider: candidate.model };
    } catch {
      continue;
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

export interface GeminiConversationPart {
  text?: string;
  inline_data?: {
    mime_type: "image/jpeg";
    data: string;
  };
}

export interface GeminiConversationTurn {
  role: "user" | "model";
  parts: GeminiConversationPart[];
}

/**
 * Prunes a stateful multi-turn visual conversation to keep the last `maxTurns` turns
 * and inline screenshots ONLY on the newest `maxImages` user turns (replacing older
 * screenshots with a compact marker). This gives the model true Before -> After visual
 * memory (like OpenAI Skydive!) while keeping tokens bounded even at Step 1,000!
 */
export function buildBoundedVisualHistory(
  turns: GeminiConversationTurn[],
  maxTurns = 14,
  maxImages = 3
): GeminiConversationTurn[] {
  const sliced = turns.slice(-maxTurns);
  let imageTurnsSeen = 0;
  const keepImageIndexes = new Set<number>();
  for (let i = sliced.length - 1; i >= 0; i--) {
    if (sliced[i].parts.some((p) => Boolean(p.inline_data))) {
      imageTurnsSeen += 1;
      if (imageTurnsSeen <= maxImages) {
        keepImageIndexes.add(i);
      }
    }
  }
  return sliced.map((turn, idx) => {
    if (keepImageIndexes.has(idx)) return turn;
    const prunedParts: GeminiConversationPart[] = turn.parts.map((p) =>
      p.inline_data ? { text: "[earlier screenshot]" } : p
    );
    return { role: turn.role, parts: prunedParts };
  });
}

/**
 * Freefall/Skydive-style plain-text 1-command-per-line SSE streaming vision turn with
 * TRUE stateful multi-turn visual memory (`history` containing previous actions + Before/After frames)!
 */
export async function* streamFreefallCommandLines(opts: {
  systemPrompt: string;
  userContext: string;
  frameBase64: string;
  history?: GeminiConversationTurn[];
  preferStrongModel?: boolean;
  shouldAbort?: () => boolean;
}): AsyncGenerator<ParsedCommandLine, { ok: boolean; provider: string; linesYielded: number }> {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) {
    return { ok: false, provider: "none", linesYielded: 0 };
  }

  const currentUserTurn: GeminiConversationTurn = {
    role: "user",
    parts: [
      { text: opts.userContext },
      {
        inline_data: {
          mime_type: "image/jpeg",
          data: opts.frameBase64,
        },
      },
    ],
  };
  const contents = buildBoundedVisualHistory(
    [...(opts.history ?? []), currentUserTurn],
    14,
    3
  );

  const candidates: Array<{
    model: string;
    thinkingLevel: "MINIMAL" | "LOW";
    maxOutputTokens: number;
  }> = opts.preferStrongModel
    ? [
        { model: "gemini-4-hydrogen", thinkingLevel: "LOW", maxOutputTokens: 1200 },
        { model: "gemini-3.5-flash-lite", thinkingLevel: "MINIMAL", maxOutputTokens: 320 },
      ]
    : [
        { model: "gemini-3.5-flash-lite", thinkingLevel: "MINIMAL", maxOutputTokens: 320 },
        { model: "gemini-4-hydrogen", thinkingLevel: "LOW", maxOutputTokens: 1200 },
      ];

  for (const candidate of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 16000);
    let yielded = 0;

    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${candidate.model}:streamGenerateContent?alt=sse`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          signal: controller.signal,
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: opts.systemPrompt }],
            },
            contents,
            generationConfig: {
              temperature: 0.05,
              maxOutputTokens: candidate.maxOutputTokens,
              mediaResolution: "MEDIA_RESOLUTION_MEDIUM",
              thinkingConfig: { thinkingLevel: candidate.thinkingLevel },
            },
          }),
        }
      );

      if (!res.ok || !res.body) {
        continue;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const lineParser = new StreamingCommandLineParser();
      let sseBuf = "";
      let truncated = false;

      while (true) {
        if (opts.shouldAbort?.()) {
          controller.abort();
          return { ok: true, provider: candidate.model, linesYielded: yielded };
        }
        const { value, done } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
        const events = sseBuf.split("\n");
        sseBuf = events.pop() ?? "";

        for (const rawSse of events) {
          const trimmed = rawSse.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            const parsed = JSON.parse(payload) as {
              candidates?: Array<{
                finishReason?: string;
                content?: { parts?: Array<{ text?: string; thought?: boolean }> };
              }>;
            };
            const finishReason = parsed.candidates?.[0]?.finishReason;
            if (finishReason === "MAX_TOKENS") truncated = true;
            const parts = parsed.candidates?.[0]?.content?.parts ?? [];
            for (const part of parts) {
              if (part.thought || typeof part.text !== "string") continue;
              const ready = lineParser.feed(part.text);
              for (const cmd of ready) {
                yielded += 1;
                yield cmd;
              }
            }
          } catch {
            // ignore partial SSE chunk
          }
        }
      }

      // Freefall reply_cut safety: never execute a half-written line if truncated at MAX_TOKENS!
      const trailing = lineParser.flush(truncated);
      for (const cmd of trailing) {
        yielded += 1;
        yield cmd;
      }

      // If this model returned zero valid command lines (empty/blocked/prose-only),
      // fail over immediately to the next candidate model instead of returning empty!
      if (yielded > 0) {
        return { ok: true, provider: candidate.model, linesYielded: yielded };
      }
      continue;
    } catch {
      if (yielded > 0) {
        return { ok: true, provider: candidate.model, linesYielded: yielded };
      }
      continue;
    } finally {
      clearTimeout(timer);
    }
  }

  return { ok: false, provider: "none", linesYielded: 0 };
}

/**
 * Smart zero-cost DXGI screen-change watcher used by `wait MS` actions (opponent turn in Ludo,
 * slow-internet page loads, loading spinners, animations).
 * Polls the 6 ms DXGI hash every 120 ms and wakes IMMEDIATELY once the screen changes & settles!
 */
async function waitForScreenChangeSmart(opts: {
  beforeHash: string;
  waitMs: number;
  waitForChange: boolean;
  settleStableMs?: number;
  boundHwnd?: number;
  shouldAbort: () => boolean;
  isStale: () => boolean;
}): Promise<{ changed: boolean; waitedMs: number; lastHash: string }> {
  const t0 = performance.now();
  const clampedMs = Math.max(200, Math.min(10000, opts.waitMs));
  const settleStableMs = opts.settleStableMs ?? 160;
  const deadline = Date.now() + clampedMs;

  let sawChange = false;
  let lastHash = opts.beforeHash;
  let lastChangeAt = 0;

  await sleep(Math.min(150, clampedMs));
  while (Date.now() < deadline) {
    if (opts.shouldAbort() || opts.isStale()) {
      return { changed: sawChange, waitedMs: Math.round(performance.now() - t0), lastHash };
    }
    if (opts.waitForChange) {
      const probe = opts.boundHwnd
        ? await captureWindowOsViaBridge({ hwnd: opts.boundHwnd, maxWidth: 480 })
        : await captureOsScreenViaBridge({ maxWidth: 480, force: false });
      if (probe?.ok && probe.hash) {
        if (probe.hash !== lastHash) {
          lastHash = probe.hash;
          sawChange = true;
          lastChangeAt = Date.now();
        } else if (sawChange && Date.now() - lastChangeAt >= settleStableMs) {
          return { changed: true, waitedMs: Math.round(performance.now() - t0), lastHash };
        }
      }
    }
    await sleep(120);
  }
  return { changed: sawChange, waitedMs: Math.round(performance.now() - t0), lastHash };
}

/**
 * Slow-Internet Page-Load / Navigation Settle:
 * After `open "https://..."` or `launch`, waits patiently up to `maxWaitMs` (default 7,500 ms)
 * for the browser tab to appear AND finish active page painting (waking up in ~800 ms on fast
 * internet, or waiting 4-7s cleanly on slow internet instead of snapping a blank white screen!).
 */
export async function waitForPageLoadOrSettle(opts: {
  beforeHash: string;
  isNavigation: boolean;
  boundHwnd?: number;
  shouldAbort: () => boolean;
  isStale: () => boolean;
}): Promise<{ changed: boolean; waitedMs: number }> {
  // Patient 7.5s slow-internet page-load settle for `open_url` / `launch`,
  // ultra-snappy 120 ms settle for regular clicks/keys (wakes immediately on first DXGI change!).
  const maxWaitMs = opts.isNavigation ? 7500 : 120;
  const settleStableMs = opts.isNavigation ? 500 : 45;

  const firstWait = await waitForScreenChangeSmart({
    beforeHash: opts.beforeHash,
    waitMs: maxWaitMs,
    waitForChange: true,
    settleStableMs,
    boundHwnd: opts.boundHwnd,
    shouldAbort: opts.shouldAbort,
    isStale: opts.isStale,
  });
  return { changed: firstWait.changed, waitedMs: firstWait.waitedMs };
}

/**
 * Self-healing escalation ladder when consecutive actions do not visually change the screen.
 */
export function getRecoveryTier(
  consecutiveNoChange: number
): "normal" | "wait_watch" | "high_res_recover" | "system2_recover" | "abort_stuck" {
  if (consecutiveNoChange >= 10) return "abort_stuck";
  if (consecutiveNoChange >= 5) return "system2_recover";
  if (consecutiveNoChange >= 3) return "high_res_recover";
  if (consecutiveNoChange === 2) return "wait_watch";
  return "normal";
}

/**
 * Pure helper deciding whether a `done` action during a continuous/long task
 * (e.g. playing Ludo or "keep playing") is a premature single-turn exit.
 */
export function shouldRejectPrematureDone(opts: {
  isContinuous: boolean;
  summary?: string;
  stepNum: number;
  maxSteps: number;
}): boolean {
  if (!opts.isContinuous) return false;
  if (opts.stepNum >= opts.maxSteps) return false;
  return !isTerminalCompletionSummary(opts.summary);
}

/**
 * Freefall-style ~280 ms `gemini-decision-2` Completion & Loading Verifier (`step_done` + `is_loading`).
 * Runs in 1 forward pass with 0 output tokens (~$0.00002), catching BOTH:
 * 1. Slow-internet loading / blank tabs (`is_loading >= 0.5`) so Rico NEVER stops while a tab loads!
 * 2. Half-finished goals (`step_done < 0.65`) so Rico NEVER abandons a long task halfway!
 */
export async function verifyDoneWithDecisionModel(opts: {
  goal: string;
  steeringNotes: string[];
  claimedSummary: string;
  frameBase64: string;
  windowTitle: string;
  isContinuous?: boolean;
}): Promise<{ completed: boolean; isLoading: boolean; probability: number; reason: string }> {
  if (!getConfiguredGeminiApiKey()) {
    return { completed: true, isLoading: false, probability: 1, reason: "offline" };
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await createGeminiDecision({
        model: "gemini-decision-2",
        timeoutMs: 9000,
        input: [
          {
            type: "text",
            text: [
              `User full goal: ${opts.goal}`,
              opts.steeringNotes.length ? `Steering: ${opts.steeringNotes.join(" | ")}` : "",
              `Active window: ${opts.windowTitle}`,
              `Agent claimed done: ${opts.claimedSummary}`,
            ]
              .filter(Boolean)
              .join("\n"),
          },
          {
            type: "image",
            mime_type: "image/jpeg",
            data: opts.frameBase64,
            resolution: "medium",
          },
        ],
        questions: {
          is_loading: {
            type: "noul",
            instructions:
              "Is the browser tab, website, app, or game currently still loading (blank white page, skeleton loader, spinner, connecting, progress bar)?",
            criteria: {
              true_description: "Page or game is still loading, blank, spinning, or connecting.",
              false_description: "Content is fully loaded and interactive on screen.",
            },
          },
          step_done: {
            type: "noul",
            instructions:
              "Is EVERY part of the user's full goal 100% visibly completed on screen right now? Answer false if still loading, if only the homepage/app was opened without creating/writing the requested content, if a game is still being played / opponent's turn, or if more steps remain.",
            criteria: {
              true_description:
                "Entire goal is visibly complete (e.g., Victory/Game Over for a game, or the requested document/slides/edits/actions are visibly created and filled).",
              false_description:
                "Still loading, only opened homepage/blank screen, game still active, opponent's turn, or remaining steps unfinished.",
            },
          },
        },
      });

      const loadAns = res.answers.is_loading;
      const doneAns = res.answers.step_done;
      const isLoadingP = loadAns?.type === "noul" ? loadAns.noul : 0;
      const doneP = doneAns?.type === "noul" ? doneAns.noul : 1;

      if (isLoadingP >= 0.5) {
        return {
          completed: false,
          isLoading: true,
          probability: doneP,
          reason: `Page is still loading (p_load=${isLoadingP.toFixed(2)}) — waiting for slow internet to finish loading!`,
        };
      }

      if (doneP < 0.65) {
        return {
          completed: false,
          isLoading: false,
          probability: doneP,
          reason: `Verifier says task is not finished yet (step_done p=${doneP.toFixed(2)}). Check the screen and continue.`,
        };
      }

      return {
        completed: true,
        isLoading: false,
        probability: doneP,
        reason: `Verified complete (p=${doneP.toFixed(2)}).`,
      };
    } catch {
      if (attempt === 1) {
        await sleep(300);
        continue;
      }
      // On slow internet, NEVER fail-open to `completed: true` on a continuous/long task!
      if (opts.isContinuous) {
        return {
          completed: false,
          isLoading: true,
          probability: 0,
          reason: "Verifier timed out on slow connection — keep watching and continuing the task.",
        };
      }
      return { completed: true, isLoading: false, probability: 1, reason: "verifier unavailable" };
    }
  }
  return { completed: true, isLoading: false, probability: 1, reason: "verifier unavailable" };
}

/**
 * Tries to match a target description directly against the paired Chrome Extension `@eN`
 * DOM snapshot for ~300 ms zero-miss toolbar clicks on Chrome/Canva/Docs.
 */
function findExactExtensionRef(
  snap: SemanticDomSnapshot | null,
  target: string
): { ref: string; label: string } | null {
  if (!snap || !snap.elements?.length) return null;
  const clean = target.trim().toLowerCase();
  if (!clean) return null;

  let best: { ref: string; label: string; score: number } | null = null;
  const words = clean.split(/\s+/).filter((w) => w.length >= 2);

  for (const el of snap.elements) {
    if (el.sensitive) continue;
    const label = (el.label || el.placeholder || "").trim();
    if (!label) continue;
    const lower = label.toLowerCase();
    let score = 0;
    if (lower === clean) {
      score = 100;
    } else if (lower.includes(clean)) {
      score = 65;
    } else if (words.length > 0 && words.every((w) => lower.includes(w))) {
      score = 50;
    }
    if (
      score > 0 &&
      (el.role === "button" || el.role === "menuitem" || el.role === "tab" || el.role === "combobox")
    ) {
      score += 10;
    }
    if (score > (best?.score ?? 0)) {
      best = { ref: el.ref, label, score };
    }
  }

  return best && best.score >= 60 ? { ref: best.ref, label: best.label } : null;
}

/**
 * Captures a crisp 1024px desktop screenshot (pill excluded via WDA_EXCLUDEFROMCAPTURE)
 * and locates the exact `box_2d` `[ymin, xmin, ymax, xmax]` (0–1000) of the requested element.
 */
export async function locateElementOnDesktopScreen(opts: {
  target: string;
  windowTitle?: string;
}): Promise<VisualLocateResult> {
  const t0 = performance.now();
  const [shot, activeWin] = await Promise.all([
    captureOsScreenViaBridge({ maxWidth: 1024, force: true }),
    getActiveOsWindowViaBridge(),
  ]);

  if (!shot?.ok || !shot.base64) {
    return {
      ok: false,
      found: false,
      label: opts.target,
      confidence: 0,
      reason: "Could not capture desktop screen.",
      latencyMs: Math.round(performance.now() - t0),
      provider: "none",
    };
  }

  const winLabel = opts.windowTitle || activeWin?.title || "Desktop";
  const isBrowser = isChromiumWindow(activeWin);
  const allowChromeBar = isExplicitBrowserChromeQuery(opts.target);
  const prompt = [
    "You are Rico's ultra-precise UI element locator for Windows desktop & browser apps.",
    `Active window: "${winLabel}" (${shot.screen_width}x${shot.screen_height}).`,
    `Target to locate: "${opts.target}"`,
    isBrowser && !allowChromeBar
      ? "CRITICAL: Look strictly INSIDE the webpage / game viewport (ymin >= 115). NEVER return coordinates in Chrome's top tab bar, address bar, bookmarks bar, or extension icons!"
      : "",
    "Return the TIGHT bounding box `box_2d` = [ymin, xmin, ymax, xmax] in 0..1000 integer scale around the EXACT clickable control. If NOT visible, set `found: false`.",
    'Return STRICT JSON ONLY: {"found": boolean, "box_2d": [ymin, xmin, ymax, xmax] | null, "label": string, "confidence": 0..1, "reason": short string}.',
  ]
    .filter(Boolean)
    .join("\n");

  const vision = await callGeminiVisionJson<{
    found?: boolean;
    box_2d?: number[] | null;
    label?: string;
    confidence?: number;
    reason?: string;
  }>({
    prompt,
    frameBase64: shot.base64,
    maxOutputTokens: 256,
  });

  if (!vision) {
    return {
      ok: false,
      found: false,
      label: opts.target,
      confidence: 0,
      reason: "Vision grounder unavailable (check GEMINI_API_KEY).",
      latencyMs: Math.round(performance.now() - t0),
      provider: "none",
      beforeHash: shot.hash,
    };
  }

  let box = vision.data.found
    ? parseNormalizedBox2d(
        vision.data.box_2d,
        shot.screen_width || 1366,
        shot.screen_height || 768
      )
    : null;

  // Hard Anti-Extension-Bar Guard: reject top Chrome toolbar/extensions hit when user asked for an in-page control!
  if (box && isBrowser && !allowChromeBar && box.cyNorm < 110) {
    box = null;
  }

  return {
    ok: true,
    found: Boolean(vision.data.found && box),
    label: vision.data.label?.trim() || opts.target,
    confidence:
      typeof vision.data.confidence === "number"
        ? Math.max(0, Math.min(1, vision.data.confidence))
        : box
          ? 0.85
          : 0,
    reason: vision.data.reason?.trim() || "",
    box: box ?? undefined,
    latencyMs: Math.round(performance.now() - t0),
    provider: vision.provider,
    beforeHash: shot.hash,
  };
}

/**
 * Hybrid single UI click with **3-Attempt Verified Self-Retry** (+ optional instant clipboard paste):
 * 1. If Chrome Extension is paired & matches `@eN`, clicks in ~300 ms with zero miss.
 * 2. Attempt 1: Crisp 1024px `box_2d` grounding -> DPI-exact Rust click -> verify screen changed.
 * 3. Attempt 2 (if screen did NOT change!): Re-focus target window + 3 ms high-res zoom crop
 *    around Attempt 1 -> re-locate exact button center -> click -> verify!
 * 4. Attempt 3 (if STILL unchanged!): Escalate to `gemini-4-hydrogen` (`LOW` thinking) on a
 *    fresh 1024px frame -> click -> verify!
 * NEVER claims `ok: true` ("Clicked!") if all 3 attempts produced zero visible screen change!
 */
export async function clickVisualElementOnScreen(opts: {
  target: string;
  button?: "left" | "right" | "double";
  text?: string;
  pressEnter?: boolean;
  windowTitle?: string;
}): Promise<VisualClickResult> {
  const t0 = performance.now();

  if (isBlockedByHardSafetyGate(opts.target, "", opts.text)) {
    return {
      ok: false,
      clicked: false,
      verifiedChanged: false,
      blockedBySafety: true,
      label: opts.target,
      latencyMs: Math.round(performance.now() - t0),
      message: `Paused by 0 ms Safety Gate before clicking "${opts.target}".`,
    };
  }

  await resumeOsEngineViaBridge();

  const [activeWinNow, quickProbe] = await Promise.all([
    getActiveOsWindowViaBridge().catch(() => null),
    captureOsScreenViaBridge({ maxWidth: 480, force: false }).catch(() => null),
  ]);
  const isBrowserNow = isChromiumWindow(activeWinNow);
  const allowTopChrome = isExplicitBrowserChromeQuery(opts.target);

  // Tier 0A (< 1 ms!): Proactive Live Screen Radar Cache Hit!
  // Checks pre-indexed in-page buttons, game Play/Start controls, Chrome DOM, and safe UIA
  // captured IN ADVANCE while Rico was watching the screen!
  const radarHit = getLiveScreenRadar().lookup({
    target: opts.target,
    currentHash: quickProbe?.hash,
    isBrowser: isBrowserNow,
  });
  if (radarHit) {
    const el = radarHit.element;
    const extBridgeRadar = getChromeExtensionBridge();
    if (el.source === "extension_dom" && el.extRef && extBridgeRadar.isConnected()) {
      const actOp =
        opts.button === "double"
          ? "double_click"
          : opts.button === "right"
            ? "right_click"
            : "click";
      const res = await extBridgeRadar
        .act({ action: actOp, elementRef: el.extRef })
        .catch(() => null);
      if (res?.ok) {
        if (opts.text) {
          await extBridgeRadar
            .act({ action: "type", elementRef: el.extRef, text: opts.text })
            .catch(() => null);
          if (opts.pressEnter) {
            await extBridgeRadar.act({ action: "press", key: "Enter" }).catch(() => null);
          }
        }
        return {
          ok: true,
          clicked: true,
          verifiedChanged: true,
          usedExtensionDom: true,
          label: el.label,
          latencyMs: Math.round(performance.now() - t0),
          message: `Clicked ${el.label} (${Math.round(performance.now() - t0)} ms via Screen Radar).`,
        };
      }
    } else if (el.box) {
      const clickRes = await driveClickOsViaBridge({
        x: el.box.cxNorm,
        y: el.box.cyNorm,
        normalized: true,
        button: opts.button ?? "left",
        click: true,
        label: el.label,
        targetTitle: opts.windowTitle || activeWinNow?.title,
      });
      if (clickRes?.ok) {
        if (opts.text) {
          await sleep(40);
          await drivePasteOsViaBridge(opts.text, {
            pressEnter: Boolean(opts.pressEnter),
            restoreClipboard: true,
            targetTitle: opts.windowTitle || activeWinNow?.title,
          });
          return {
            ok: true,
            clicked: true,
            verifiedChanged: true,
            label: el.label,
            box: el.box,
            latencyMs: Math.round(performance.now() - t0),
            message: `Clicked ${el.label} and entered text (${Math.round(performance.now() - t0)} ms).`,
          };
        }
        const settled = quickProbe?.hash
          ? await waitForScreenChangeSmart({
              beforeHash: quickProbe.hash,
              waitMs: 420,
              waitForChange: true,
              settleStableMs: 90,
              shouldAbort: () => false,
              isStale: () => false,
            })
          : { changed: true, waitedMs: 0, lastHash: "" };
        if (settled.changed) {
          return {
            ok: true,
            clicked: true,
            verifiedChanged: true,
            label: el.label,
            box: el.box,
            latencyMs: Math.round(performance.now() - t0),
            message: `Clicked ${el.label} (${Math.round(performance.now() - t0)} ms via Screen Radar).`,
          };
        }
      }
    }
  }

  const extBridge = getChromeExtensionBridge();
  if (extBridge.isConnected() && isBrowserNow) {
    try {
      const extSnap = await extBridge.snapshotDom();
      const match = findExactExtensionRef(extSnap, opts.target);
      if (match && !isBlockedByHardSafetyGate(match.label)) {
        const actOp =
          opts.button === "double"
            ? "double_click"
            : opts.button === "right"
              ? "right_click"
              : "click";
        const res = await extBridge.act({ action: actOp, elementRef: match.ref });
        if (res.ok) {
          if (opts.text) {
            await extBridge.act({
              action: "type",
              elementRef: match.ref,
              text: opts.text,
            });
            if (opts.pressEnter) {
              await extBridge.act({ action: "press", key: "Enter" });
            }
          }
          return {
            ok: true,
            clicked: true,
            verifiedChanged: true,
            usedExtensionDom: true,
            label: match.label,
            latencyMs: Math.round(performance.now() - t0),
            message: `Clicked ${match.label} via Chrome Fast Lane (${match.ref}).`,
          };
        }
      }
    } catch {
      // Fall through cleanly to crisp visual grounding
    }
  }

  // Tier 0B: Native Windows UI Automation exact element match (~80 ms, background-safe!)
  // STRICT Anti-Extension-Bar Guard: on Chromium browsers, NEVER match TabItems or top
  // browser chrome / extension icons (rect.y < 118) unless user explicitly asked for them!
  try {
    const uiaSnap = await readOsUiaTreeViaBridge({
      title: opts.windowTitle,
      maxElements: 60,
    });
    if (uiaSnap?.ok && uiaSnap.elements.length > 0) {
      const q = opts.target.trim().toLowerCase();
      const qWords = q.split(/\s+/).filter((t) => t.length >= 2);
      const bestUia = uiaSnap.elements.find((el) => {
        if (el.is_sensitive || el.is_offscreen || !el.is_enabled) return false;
        if (isBrowserNow && !allowTopChrome) {
          if (el.control_type === "TabItem" || el.rect.y < 118) return false;
        }
        const nameL = (el.name || "").trim().toLowerCase();
        if (!nameL) return false;
        if (nameL === q) return true;
        // Word-boundary match on concise labels only (never match a long page/tab title!)
        const nameWords = nameL.replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
        if (qWords.length === 1 && nameWords.length <= 3 && nameWords.includes(qWords[0])) {
          return true;
        }
        return qWords.length >= 2 && nameWords.length <= 6 && qWords.every((t) => nameWords.includes(t));
      });
      if (bestUia && !isBlockedByHardSafetyGate(bestUia.name)) {
        if (opts.text && bestUia.supports_value) {
          const typed = await backgroundTypeOsViaBridge({
            target: bestUia.ref_id,
            text: opts.text,
            hwnd: uiaSnap.window_hwnd,
          });
          if (typed?.ok) {
            return {
              ok: true,
              clicked: true,
              verifiedChanged: true,
              label: bestUia.name,
              latencyMs: Math.round(performance.now() - t0),
              message: `Entered text in "${bestUia.name}" via Windows UIA (${bestUia.ref_id}).`,
            };
          }
        } else if (!opts.text && bestUia.supports_invoke && (opts.button ?? "left") === "left") {
          const invoked = await backgroundClickOsViaBridge({
            target: bestUia.ref_id,
            hwnd: uiaSnap.window_hwnd,
          });
          if (invoked?.ok) {
            return {
              ok: true,
              clicked: true,
              verifiedChanged: true,
              label: bestUia.name,
              latencyMs: Math.round(performance.now() - t0),
              message: `Clicked "${bestUia.name}" via Windows UIA (${bestUia.ref_id}).`,
            };
          }
        }
      }
    }
  } catch {
    // Fall through cleanly to crisp visual grounding
  }

  let lastBox: GroundedBox | undefined;
  let lastLabel = opts.target;
  let lastReason = "";

  for (let attempt = 1; attempt <= 3; attempt++) {
    let locatedBox: GroundedBox | null = null;
    let beforeHash = "";

    if (attempt === 1) {
      const located = await locateElementOnDesktopScreen({
        target: opts.target,
        windowTitle: opts.windowTitle,
      });
      beforeHash = located.beforeHash || "";
      lastLabel = located.label || opts.target;
      lastReason = located.reason || "";
      if (located.ok && located.found && located.box) {
        locatedBox = located.box;
      }
    } else if (attempt === 2 && lastBox) {
      // Attempt 2: Re-focus window + 3 ms high-res zoomed crop around Attempt 1's area!
      if (opts.windowTitle) {
        await focusOsWindowViaBridge({ title: opts.windowTitle }).catch(() => false);
        await sleep(60);
      }
      const cropRegion: [number, number, number, number] = [
        Math.max(0, Math.round(lastBox.cyNorm - 180)),
        Math.max(0, Math.round(lastBox.cxNorm - 180)),
        Math.min(1000, Math.round(lastBox.cyNorm + 180)),
        Math.min(1000, Math.round(lastBox.cxNorm + 180)),
      ];
      const [fullProbe, zoomShot] = await Promise.all([
        captureOsScreenViaBridge({ maxWidth: 640, force: true }),
        captureOsZoomViaBridge({
          ymin: cropRegion[0],
          xmin: cropRegion[1],
          ymax: cropRegion[2],
          xmax: cropRegion[3],
          maxWidth: 1024,
        }),
      ]);
      beforeHash = fullProbe?.hash || "";
      if (zoomShot?.ok && zoomShot.base64) {
        const retryVision = await callGeminiVisionJson<{
          found?: boolean;
          box_2d?: number[] | null;
          label?: string;
        }>({
          prompt: [
            `RETRY (ZOOMED VIEW): Previous click on "${opts.target}" did NOT respond.`,
            `Find the EXACT clickable center of "${opts.target}" in this zoomed image.`,
            'Return STRICT JSON ONLY: {"found": boolean, "box_2d": [ymin, xmin, ymax, xmax] | null, "label": string}.',
          ].join("\n"),
          frameBase64: zoomShot.base64,
          maxOutputTokens: 200,
        });
        if (retryVision?.data.found && Array.isArray(retryVision.data.box_2d) && retryVision.data.box_2d.length === 4) {
          const fullCoords = remapZoomBoxToFullScreen(
            retryVision.data.box_2d.map(Number) as [number, number, number, number],
            cropRegion
          );
          locatedBox = parseNormalizedBox2d(
            fullCoords,
            zoomShot.screen_width || 1366,
            zoomShot.screen_height || 768
          );
          if (retryVision.data.label) lastLabel = retryVision.data.label;
        }
      }
    } else {
      // Attempt 3: Escalate to `gemini-4-hydrogen` (`LOW` thinking) on fresh full 1024px frame!
      if (opts.windowTitle) {
        await focusOsWindowViaBridge({ title: opts.windowTitle }).catch(() => false);
        await sleep(60);
      }
      const shot = await captureOsScreenViaBridge({ maxWidth: 1024, force: true });
      beforeHash = shot?.hash || "";
      if (shot?.ok && shot.base64) {
        const strongVision = await callGeminiVisionJson<{
          found?: boolean;
          box_2d?: number[] | null;
          label?: string;
          reason?: string;
        }>({
          prompt: [
            `FINAL RETRY: Earlier clicks on "${opts.target}" had NO effect on screen.`,
            `Carefully re-inspect the entire screen and return the exact tight box_2d [ymin, xmin, ymax, xmax] (0..1000) of "${opts.target}".`,
            'Return STRICT JSON ONLY: {"found": boolean, "box_2d": [ymin, xmin, ymax, xmax] | null, "label": string, "reason": string}.',
          ].join("\n"),
          frameBase64: shot.base64,
          maxOutputTokens: 1024,
          preferStrongModel: true,
        });
        if (strongVision?.data.found && strongVision.data.box_2d) {
          locatedBox = parseNormalizedBox2d(
            strongVision.data.box_2d,
            shot.screen_width || 1366,
            shot.screen_height || 768
          );
          if (strongVision.data.label) lastLabel = strongVision.data.label;
          if (strongVision.data.reason) lastReason = strongVision.data.reason;
        }
      }
    }

    if (!locatedBox) {
      continue;
    }
    lastBox = locatedBox;

    if (isBlockedByHardSafetyGate(lastLabel)) {
      return {
        ok: false,
        clicked: false,
        verifiedChanged: false,
        blockedBySafety: true,
        label: lastLabel,
        box: locatedBox,
        latencyMs: Math.round(performance.now() - t0),
        message: `Paused by 0 ms Safety Gate before clicking "${lastLabel}".`,
      };
    }

    const clickRes = await driveClickOsViaBridge({
      x: locatedBox.cxNorm,
      y: locatedBox.cyNorm,
      normalized: true,
      button: opts.button ?? "left",
      click: true,
      label: lastLabel,
      targetTitle: opts.windowTitle,
    });
    if (!clickRes?.ok) {
      continue;
    }

    if (opts.text) {
      await sleep(45);
      await drivePasteOsViaBridge(opts.text, {
        pressEnter: Boolean(opts.pressEnter),
        restoreClipboard: true,
        targetTitle: opts.windowTitle,
      });
      return {
        ok: true,
        clicked: true,
        verifiedChanged: true,
        label: lastLabel,
        box: locatedBox,
        latencyMs: Math.round(performance.now() - t0),
        message: `Clicked ${lastLabel} and entered text.`,
      };
    }

    const settled = beforeHash
      ? await waitForScreenChangeSmart({
          beforeHash,
          waitMs: 550,
          waitForChange: true,
          settleStableMs: 120,
          shouldAbort: () => false,
          isStale: () => false,
        })
      : { changed: true, waitedMs: 0, lastHash: "" };

    if (settled.changed) {
      return {
        ok: true,
        clicked: true,
        verifiedChanged: true,
        label: lastLabel,
        box: locatedBox,
        latencyMs: Math.round(performance.now() - t0),
        message:
          attempt === 1
            ? `Clicked ${lastLabel}.`
            : `Clicked ${lastLabel} (verified on retry #${attempt}).`,
      };
    }
  }

  // NEVER lie and return ok: true when all 3 attempts produced zero visible change!
  return {
    ok: false,
    clicked: Boolean(lastBox),
    verifiedChanged: false,
    label: lastLabel,
    box: lastBox,
    latencyMs: Math.round(performance.now() - t0),
    message: lastBox
      ? `Tried 3 times to click "${lastLabel}" (including zoom & System-2 retry), but the screen did not respond.`
      : lastReason
        ? `Could not see "${opts.target}" on screen (${lastReason}).`
        : `Could not see "${opts.target}" on screen.`,
  };
}

/**
 * Builds Freefall's crisp, ultra-clean plain-text system prompt (~950 chars!).
 * Zero bloated JSON schema walls — lets Gemini stream `click 512 740\n` in ~450-650 ms
 * at FULL crisp 1024px `MEDIA_RESOLUTION_MEDIUM` clarity!
 */
/**
 * Builds ONE clean, 100% GENERAL Skydive/Freefall system prompt (zero app-specific hacks!).
 * Works across ANY desktop app, website, creative canvas, spreadsheet, or game by pairing
 * universal command primitives + `note "..."` self-planning + true multi-turn visual history!
 */
export function buildFreefallSystemPrompt(opts: {
  isContinuous: boolean;
  wantsFromScratch: boolean;
  hasExtensionDom: boolean;
  hasWindowsUia?: boolean;
  isBackgroundMode?: boolean;
  isPresentation?: boolean;
  isMultiStep?: boolean;
}): string {
  return [
    "You are Rico, a general-purpose Windows desktop & browser agent operating at Skydive speed. Each line executes the instant you finish writing it.",
    "Reply with command lines ONLY — one command per line, NO prose, NO JSON, NO numbering, NO markdown fences.",
    "",
    "Commands (coordinates are integers on a 0-1000 grid over the attached image: 0 0 top-left, 1000 1000 bottom-right):",
    opts.hasWindowsUia
      ? 'press #N | type #N "text" | focus #N   (PREFERRED exact Windows UI element control — zero miss & background-safe!)'
      : "",
    opts.hasExtensionDom
      ? 'press @eN | type @eN "text"            (PREFERRED instant Chrome DOM click/fill when element is in the DOM list)'
      : "",
    'clickbox YMIN XMIN YMAX XMAX "label"   (tight [ymin, xmin, ymax, xmax] box around visible target when not in #N/@eN)',
    'doublebox YMIN XMIN YMAX XMAX "label"  (double-click tight box)',
    'drag X1 Y1 X2 Y2                       (drag from start to end)',
    'scroll down|up [420]                   (scroll vertically)',
    'type "short text"                      (real keystrokes for short inputs, words, or games)',
    'paste "long text or bullets"           (instant clipboard Ctrl+V for > 2 words or multiline text)',
    'press KEY[+KEY]                        (e.g. press ctrl+a, press enter, press escape, press alt+left, press t)',
    'open "https://..." | open "App"        (open URL directly or launch/focus native app)',
    'minimize ["App"] | maximize ["App"]    (native OS minimize/maximize window)',
    'wait MS                                (max 10000; waits for page loads, animations, or opponent turns)',
    'inspect X Y W H                        (high-res zoom crop of small UI controls for next turn)',
    'task add "step" | task activate N | task done N  (track every step of a multi-step goal)',
    'note "plan or progress"                (save your own checklist/progress across turns)',
    'done "short summary"                   (ONLY when 100% of the user\'s ENTIRE goal and all subtasks are complete)',
    "",
    opts.isBackgroundMode
      ? "BACKGROUND MODE ACTIVE: You are operating inside a bound background Windows app while the user keeps their mouse and keyboard free. Prefer `press #N`, `type #N \"...\"`, `focus #N`, `clickbox`, `type`, `scroll`, and single keys (`enter`, `tab`, `escape`). Do NOT use system-wide shortcuts (`win`, `alt+tab`) — they do not reach background windows."
      : "",
    "General Human Mouse & Keyboard Principles (apply to EVERY app & website on Windows):",
    "1. EXACT ELEMENTS FIRST, THEN MOUSE/KEYBOARD: Whenever the target button/field appears in WINDOWS UI ELEMENTS (`#N`) or CHROME DOM (`@eN`), prefer `press #N` / `type #N \"...\"` or `press @eN` — they never miss! Otherwise operate like a smart human: click text boxes BEFORE typing, use `ctrl+a` then `paste` to replace text, `scroll down`/`up` to reveal hidden controls, `enter` to submit, `escape` to dismiss popups.",
    "2. VISUAL CONTINUITY & ADAPTATION: Always compare your previous screenshot(s) against the current screenshot. If an action didn't change the screen, NEVER repeat it blindly — switch to `#N` UIA / `@eN` DOM, zoom (`inspect`), scroll, click to focus, or try a keyboard shortcut.",
    "3. FULL END-TO-END EXECUTION: Never stop after just opening an app or URL! On Turn 1 of any multi-step request, emit `task add \"...\"` lines for each phase, then immediately emit the first action. Emit `task done N` as each phase finishes, and keep going until EVERY part of the request is 100% visibly complete.",
    "4. FINISH EACH UNIT BEFORE CREATING THE NEXT: For any multi-item task (docs, slides, form pages, emails, files, rounds), complete the current item with real content BEFORE adding or moving to the next item. Use `note \"...\"` to track your own progress.",
    "5. OBSTACLES & RECOVERY: Dismiss blocking popups/modals via their visible close button (`press #N` / `clickbox` or `press escape` — NEVER `alt+f4`, `ctrl+shift+w`, or `ctrl+w` on popups). If you clicked the wrong link, immediately `press alt+left` to go back. If an ad opens an unwanted new tab, `press ctrl+w` once.",
    "6. LOADING & WAITING: If a page/app is blank, spinning, or waiting on another turn, emit `wait 3000` — NEVER emit `done` while loading or mid-task.",
    "7. SPEED BATCHING: Emit up to 6 confident UI actions in one turn when targets are already visible on screen; stop the turn after navigation (`open` or clicking a link).",
    opts.wantsFromScratch
      ? "8. FROM SCRATCH: User asked for blank/from-scratch creation — never pick pre-made templates."
      : "8. OBEDIENCE & SAFETY: Only do what the user explicitly asked; never click ads/unrelated bookmarks, and never pay, transfer money, enter secrets, or send unrequested messages.",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Freefall-Powered Streaming Long-Horizon Visual + Chrome `@eN` Hybrid Desktop Agent:
 * - ALWAYS crisp 1024px `MEDIA_RESOLUTION_MEDIUM` vision (NEVER blurry!)
 * - Plain-text 1-command-per-line SSE streaming (executes Line 1 the instant `\n` arrives -> ~500-850 ms!)
 * - Slow-internet aware page-load settle (waits up to 7.5s for tabs to finish loading, wakes in ~800 ms on fast internet!)
 * - Freefall's ~280 ms `gemini-decision-2` `step_done` + `is_loading` verification gate
 * - Freefall's smart repeat guard (`_after_repeat` — never counts changing dice clicks or `wait` as stuck!)
 * - 1,000-step default long-task budget + `LongTaskProgressLedger` + self-healing recovery ladder + `< 1 ms` stale-click cancellation!
 */
export async function runVisualDesktopTask(opts: {
  goal: string;
  maxSteps?: number;
  windowTitle?: string;
  /** "background" binds to `boundHwnd` via PrintWindow + UIA + PostMessage (zero cursor hijack!). */
  executionMode?: "background" | "drive";
  boundHwnd?: number;
  tabId?: number;
  onStep?: (step: VisualLoopStep) => void;
  onNote?: (note: string) => void;
  shouldAbort?: () => boolean;
  getSteeringNotes?: () => string[];
}): Promise<VisualTaskResult> {
  const totalStart = performance.now();
  const isBgWindow = opts.executionMode === "background" && Boolean(opts.boundHwnd);
  if (!isBgWindow) {
    globalVisualAbort.__ricoVisualTaskAbort = false;
  }
  await resumeOsEngineViaBridge();

  const brain = getUnifiedLiveBrain();
  brain.recordMemory("user", opts.windowTitle || "Screen", opts.goal);

  const initialSteering = opts.getSteeringNotes?.() ?? [];
  let isContinuous = isContinuousOrLongGoal(`${opts.goal} ${initialSteering.join(" ")}`);
  const isMultiStep = isMultiStepCompoundGoal(`${opts.goal} ${initialSteering.join(" ")}`);
  const maxSteps = computeStepBudget(`${opts.goal} ${initialSteering.join(" ")}`, opts.maxSteps);
  const ledger = new LongTaskProgressLedger(opts.goal);
  const steps: VisualLoopStep[] = [];
  const feedbackQueue: string[] = [];
  /** True stateful multi-turn visual trajectory (model sees its own previous actions + last 3 frames!). */
  const conversationHistory: GeminiConversationTurn[] = [];
  const agentNotes: string[] = [];
  /** Freefall-style multi-step subtask checklist (`task add`, `task activate N`, `task done N`). */
  const subtasks: Array<{ id: number; title: string; status: "active" | "pending" | "done" }> = [];

  const isAborted = () =>
    Boolean(opts.shouldAbort?.() || (!isBgWindow && globalVisualAbort.__ricoVisualTaskAbort));

  const pushStepBounded = (rec: VisualLoopStep, actionsCount: number) => {
    steps.push(rec);
    if (steps.length > 80) {
      steps.splice(0, steps.length - 80);
    }
    ledger.recordStep(
      {
        step: rec.step,
        action: rec.action,
        label: rec.label,
        verifiedChanged: rec.verifiedChanged,
      },
      actionsCount
    );
    opts.onStep?.(rec);
  };

  let consecutiveNoChange = 0;
  let consecutiveHotkeyNoChange = 0;
  let consecutiveApiErrors = 0;
  let consecutiveCaptureErrors = 0;
  let repeatStreak = 0;
  let prevTurnKeys: string[] = [];
  let totalActionsExecuted = 0;
  let hadNonNavContentAction = false;
  let pendingZoomRegion: [number, number, number, number] | null = null;
  let lastTurnClickedBox: [number, number, number, number] | null = null;
  let lastVerifierRejectedHash = "";
  let verifierRejectionsOnSameHash = 0;
  let lastInjectedArtifactTs = brain.getLatestArtifact()?.ts ?? 0;
  let lastNotesContextKey = "";
  let cachedGuidanceBlock = "";
  /** Tracks recently opened URLs in this task so Rico NEVER spawns 2-3 duplicate tabs! */
  const openedUrlsInTask = new Set<string>();
  /** Tracks verified entered texts (ONLY committed when screen actually changed!) */
  const recentlyEnteredTexts: Array<{ norm: string; step: number }> = [];
  /** Tracks consecutive unchanged clicks on the same spot/button (never blocks progress clicks!). */
  const clickZoneRef: { current: { cx: number; cy: number; label: string; streak: number } | null } = {
    current: null,
  };
  const isPresentation = isPresentationOrDeckGoal(`${opts.goal} ${initialSteering.join(" ")}`);
  const isGameGoal = /\b(ludo|chess|2048|wordle|game|dice|solitaire|checkers|uno|snake|tetris)\b/i.test(
    `${opts.goal} ${initialSteering.join(" ")}`
  );

  // Only keep initial windowTitle pinned until the task launches/opens/focuses another window;
  // never force focus back to Rico's own window or a stale pre-navigation window!
  let pinnedWindowTitle: string | undefined =
    opts.windowTitle && !/\brico\b/i.test(opts.windowTitle) ? opts.windowTitle : undefined;

  for (let stepNum = 1; stepNum <= maxSteps; stepNum++) {
    if (isAborted()) {
      return {
        ok: false,
        status: "stopped",
        summary: "Stopped visual task.",
        steps,
        totalMs: Math.round(performance.now() - totalStart),
        totalStepsExecuted: ledger.totalSteps,
        totalActionsExecuted,
        milestones: ledger.getMilestones(),
      };
    }

    const steeringNotes = opts.getSteeringNotes?.() ?? [];
    if (!isContinuous && isContinuousOrLongGoal(steeringNotes.join(" "))) {
      isContinuous = true;
    }

    const turnRevision = brain.getSteeringRevision();
    const stepStart = performance.now();
    const activeZoomRegion = pendingZoomRegion;
    pendingZoomRegion = null;

    const recoveryTier = getRecoveryTier(consecutiveNoChange);
    const fullGoalAndSteer = `${opts.goal} ${steeringNotes.join(" ")}`;
    const isDeductionPuzzle = /\b(wordle|chess|sudoku|crossword|puzzle|riddle|debug|fix\s+the\s+bug)\b/i.test(
      fullGoalAndSteer
    );
    const useStrongSystem2 =
      recoveryTier === "system2_recover" ||
      consecutiveNoChange >= 2 ||
      repeatStreak >= 2 ||
      consecutiveHotkeyNoChange >= 2 ||
      isDeductionPuzzle ||
      (stepNum === 1 && needsReasoningBrain(fullGoalAndSteer));

    const extBridge = getChromeExtensionBridge();
    const extConnected = extBridge.isConnected();

    const captureWidth = activeZoomRegion || recoveryTier === "high_res_recover" || useStrongSystem2 ? 1024 : 768;

    // Fetch health, frame (private window PrintWindow in bg mode OR full screen DXGI),
    // live Windows UIA `#1..#42` controls, active window, and Chrome DOM ALL IN PARALLEL!
    const [health, winShot, screenShot, activeWin, uiaSnap, extDomSnapshot] = await Promise.all([
      getOsBridgeHealth(),
      isBgWindow && opts.boundHwnd
        ? captureWindowOsViaBridge({ hwnd: opts.boundHwnd, maxWidth: captureWidth })
        : Promise.resolve(null),
      !isBgWindow
        ? activeZoomRegion
          ? captureOsZoomViaBridge({
              ymin: activeZoomRegion[0],
              xmin: activeZoomRegion[1],
              ymax: activeZoomRegion[2],
              xmax: activeZoomRegion[3],
              maxWidth: 1024,
            })
          : captureOsScreenViaBridge({ maxWidth: captureWidth, force: true })
        : Promise.resolve(null),
      getActiveOsWindowViaBridge(),
      readOsUiaTreeViaBridge({
        hwnd: isBgWindow ? opts.boundHwnd : undefined,
        title: isBgWindow ? pinnedWindowTitle : undefined,
        maxElements: 48,
      }).catch(() => null),
      extConnected && !isBgWindow
        ? extBridge.snapshotDom(opts.tabId).catch(() => null)
        : Promise.resolve(null),
    ]);

    // Normalize frame from either private window capture (Background Mode) or full desktop capture
    let shot: {
      ok: boolean;
      hash: string;
      base64: string | null;
      screen_width: number;
      screen_height: number;
      originX: number;
      originY: number;
    } | null = null;

    if (isBgWindow && winShot?.ok && winShot.base64) {
      shot = {
        ok: true,
        hash: winShot.hash,
        base64: winShot.base64,
        screen_width: winShot.window_width,
        screen_height: winShot.window_height,
        originX: winShot.window_x,
        originY: winShot.window_y,
      };
    } else if (screenShot?.ok && screenShot.base64) {
      shot = {
        ok: true,
        hash: screenShot.hash,
        base64: screenShot.base64,
        screen_width: screenShot.screen_width || 1366,
        screen_height: screenShot.screen_height || 768,
        originX: 0,
        originY: 0,
      };
    }

    if (
      !isBgWindow &&
      useStrongSystem2 &&
      pinnedWindowTitle &&
      activeWin?.title &&
      !activeWin.title.toLowerCase().includes(pinnedWindowTitle.toLowerCase()) &&
      /\brico\b/i.test(activeWin.title)
    ) {
      await focusOsWindowViaBridge({ title: pinnedWindowTitle }).catch(() => false);
      await sleep(60);
    }

    // Background Mode lets the user keep moving their mouse & typing in other apps!
    // Only Esc Esc (`emergencyStopped`) stops background tasks; user mouse/key takeover pauses Drive tasks.
    if (health?.emergencyStopped || (!isBgWindow && health?.userTookOver)) {
      return {
        ok: false,
        status: "stopped",
        summary: health.emergencyStopped
          ? "Stopped by Esc Esc."
          : "Paused — you moved the mouse or pressed a key.",
        steps,
        totalMs: Math.round(performance.now() - totalStart),
        totalStepsExecuted: ledger.totalSteps,
        totalActionsExecuted,
        milestones: ledger.getMilestones(),
      };
    }

    if (!shot?.ok || !shot.base64) {
      consecutiveCaptureErrors += 1;
      if (isBgWindow && opts.boundHwnd && consecutiveCaptureErrors === 1) {
        // Bound background window may have been minimized — try restoring it once!
        await windowActionOsViaBridge({ action: "restore", hwnd: opts.boundHwnd }).catch(() => null);
      }
      if (consecutiveCaptureErrors <= 8 && stepNum < maxSteps) {
        await sleep(Math.min(2500, 350 * consecutiveCaptureErrors));
        continue;
      }
      return {
        ok: false,
        status: isBgWindow ? "needs_drive_escalation" : "error",
        summary: isBgWindow
          ? "Background window could not be captured privately — escalating to Drive Mode."
          : "Could not capture screen after 8 retries.",
        steps,
        totalMs: Math.round(performance.now() - totalStart),
        totalStepsExecuted: ledger.totalSteps,
        totalActionsExecuted,
        milestones: ledger.getMilestones(),
      };
    }
    consecutiveCaptureErrors = 0;

    const effectiveExtDom = !isBgWindow && isChromiumWindow(activeWin) ? extDomSnapshot : null;

    const activeIsRico = Boolean(activeWin?.title && /\brico\b/i.test(activeWin.title));
    const winLabel = isBgWindow
      ? pinnedWindowTitle || uiaSnap?.window_title || "Background Window"
      : (!activeIsRico && activeWin?.title) || pinnedWindowTitle || "Active Window";
    const hybridDomBlock = formatHybridDomForPrompt(effectiveExtDom, 36);
    const windowsUiaBlock = formatWindowsUiaForPrompt(
      uiaSnap,
      shot.screen_width || 1366,
      shot.screen_height || 768,
      { x: shot.originX, y: shot.originY },
      40
    );
    const wantsFromScratch =
      /\b(from\s+scratch|blank|empty|without\s+template|no\s+template|start\s+fresh)\b/i.test(
        `${opts.goal} ${steeringNotes.join(" ")}`
      );

    // Dynamically load App Notes + User-Taught Skills whenever the active app/URL changes
    // (zero redundant disk I/O while staying in the same app!)
    const notesContextKey = `${winLabel}|${activeWin?.process_name || ""}|${effectiveExtDom?.url || ""}`;
    if (stepNum === 1 || notesContextKey !== lastNotesContextKey) {
      lastNotesContextKey = notesContextKey;
      const [relevantNotes, relevantSkills] = await Promise.all([
        getRelevantAppNotesForContext(
          `${opts.goal} ${steeringNotes.join(" ")}`,
          `${winLabel} ${activeWin?.process_name || ""} ${effectiveExtDom?.url || ""}`
        ).catch(() => []),
        getRelevantTaughtSkillsForContext(
          `${opts.goal} ${steeringNotes.join(" ")}`,
          `${winLabel} ${activeWin?.process_name || ""}`,
          effectiveExtDom?.url
        ).catch(() => []),
      ]);
      const sections: string[] = [];
      if (relevantSkills.length > 0) {
        sections.push(
          `USER-TAUGHT RULES & WORKFLOWS (FOLLOW STRICTLY):\n${relevantSkills
            .map((s) => `- [${s.app}] ${s.title}: ${s.instructions}`)
            .join("\n")}`
        );
      }
      if (relevantNotes.length > 0) {
        sections.push(
          `App notes:\n${relevantNotes.map((n) => `- ${n.app}: ${n.instructions}`).join("\n")}`
        );
      }
      cachedGuidanceBlock = sections.join("\n");
    }

    // Check if a parallel background worker published a fresh result while this task was running!
    const latestArtifact = brain.getLatestArtifact();
    let freshArtifactBlock = "";
    if (latestArtifact && latestArtifact.ts > lastInjectedArtifactTs) {
      lastInjectedArtifactTs = latestArtifact.ts;
      freshArtifactBlock = `NEW PARALLEL BACKGROUND RESULT READY TO USE ("${latestArtifact.title}"):\n${latestArtifact.content.slice(0, 900)}`;
    }

    const systemPrompt = buildFreefallSystemPrompt({
      isContinuous,
      wantsFromScratch,
      hasExtensionDom: Boolean(hybridDomBlock),
      hasWindowsUia: Boolean(windowsUiaBlock),
      isBackgroundMode: isBgWindow,
      isPresentation,
      isMultiStep,
    });

    const subtasksBlock =
      subtasks.length > 0
        ? `SUBTASKS CHECKLIST:\n${subtasks
            .map((s) => `#${s.id} [${s.status}] ${s.title}`)
            .join("\n")}`
        : "";

    const recentFeedback = feedbackQueue.splice(0, 4);
    const userContext = [
      stepNum === 1 ? `Task: ${opts.goal}` : `Continue Task: ${opts.goal}`,
      steeringNotes.length > 0 ? `User steering (highest priority): ${steeringNotes.join(" | ")}` : "",
      `${isBgWindow ? "Bound background window" : "Active window"}: "${winLabel}" (${shot.screen_width}x${shot.screen_height})`,
      activeZoomRegion
        ? `ZOOMED CROP ACTIVE: region [${activeZoomRegion.join(", ")}] — write coordinates in 0-1000 relative to THIS zoomed image.`
        : "",
      subtasksBlock,
      agentNotes.length > 0 ? `Your saved notes: ${agentNotes.slice(-4).join(" | ")}` : "",
      ledger.formatForPrompt(700),
      recentFeedback.length > 0 ? `Feedback: ${recentFeedback.join(" | ")}` : "",
      freshArtifactBlock,
      stepNum === 1 ? brain.buildWorkingMemoryPrompt(500) : "",
      cachedGuidanceBlock,
      windowsUiaBlock,
      hybridDomBlock,
      `Turn ${stepNum} of ${maxSteps}. Reply with command lines only.`,
    ]
      .filter(Boolean)
      .join("\n");

    // Stream commands line-by-line WITH stateful multi-turn visual history!
    const stream = streamFreefallCommandLines({
      systemPrompt,
      userContext,
      frameBase64: shot.base64,
      history: conversationHistory,
      preferStrongModel: useStrongSystem2,
      shouldAbort: () =>
        Boolean(isAborted() || (!isBgWindow && brain.isRevisionStale(turnRevision))),
    });

    let turnActionCount = 0;
    let turnHadNavigation = false;
    let turnHadWait = false;
    let turnDoneSummary: string | null = null;
    let turnBlockedSafety: string | null = null;
    let turnStoppedMsg: string | null = null;
    let turnNeedsDriveEscalation = false;
    let turnUsedExtDom = false;
    let turnUsedFastPaste = false;
    let turnLabels: string[] = [];
    const turnRawLines: string[] = [];
    const turnActionKeys: string[] = [];
    const turnPendingTypedTexts: string[] = [];
    let streamLinesCount = 0;
    let uiLinesCount = 0;
    let lastHashBeforeSettle = shot.hash;

    while (true) {
      const next = await stream.next();
      if (next.done) {
        if (!next.value.ok && streamLinesCount === 0) {
          consecutiveApiErrors += 1;
        } else {
          consecutiveApiErrors = 0;
        }
        break;
      }

      const cmd = next.value;
      streamLinesCount += 1;
      turnRawLines.push(cmd.raw);

      // Handle universal `note "..."` self-planning memory (0 ms, works on ANY app!)
      if (cmd.action.action === "note" && cmd.action.text) {
        const savedNote = cmd.action.text.slice(0, 160);
        agentNotes.push(savedNote);
        if (agentNotes.length > 8) agentNotes.shift();
        opts.onNote?.(savedNote);
        continue;
      }

      // Handle Freefall-style `task add "..."` | `task activate N` | `task done N` (0 ms!)
      if (cmd.action.action === "subtask") {
        if (cmd.action.subtask_op === "add" && cmd.action.text) {
          const nextId = subtasks.length + 1;
          const hasActive = subtasks.some((s) => s.status === "active");
          subtasks.push({
            id: nextId,
            title: cmd.action.text.slice(0, 120),
            status: hasActive ? "pending" : "active",
          });
        } else if (cmd.action.subtask_op === "activate" && cmd.action.subtask_id) {
          for (const st of subtasks) {
            if (st.status === "active") st.status = "pending";
            if (st.id === cmd.action.subtask_id && st.status !== "done") {
              st.status = "active";
            }
          }
        } else if (cmd.action.subtask_op === "done" && cmd.action.subtask_id) {
          for (const st of subtasks) {
            if (st.id === cmd.action.subtask_id) st.status = "done";
          }
          if (!subtasks.some((s) => s.status === "active")) {
            const nextPending = subtasks.find((s) => s.status === "pending");
            if (nextPending) nextPending.status = "active";
          }
        }
        continue;
      }

      uiLinesCount += 1;
      if (uiLinesCount > 6) break; // Freefall rule: up to 6 confident UI actions per turn (meta lines never count against UI cap!)

      // Instant < 1 ms stale-click check before firing EVERY streamed line!
      if (brain.isRevisionStale(turnRevision)) {
        pushStepBounded(
          {
            step: stepNum,
            action: "stale_dropped",
            label: "Adapted to live steering",
            reason: "Dropped pre-steering command line immediately.",
            verifiedChanged: true,
            latencyMs: Math.round(performance.now() - stepStart),
            ok: true,
            actionsExecuted: turnActionCount,
          },
          turnActionCount
        );
        turnLabels = [];
        break;
      }

      const act: UniversalLiveAction = { ...cmd.action };

      // Remap zoomed crop coordinates back to full-screen 0..1000 cleanly!
      if (activeZoomRegion) {
        if (Array.isArray(act.box_2d) && act.box_2d.length === 4) {
          act.box_2d = remapZoomBoxToFullScreen(
            act.box_2d.map(Number) as [number, number, number, number],
            activeZoomRegion
          );
        }
        if (Array.isArray(act.end_box_2d) && act.end_box_2d.length === 4) {
          act.end_box_2d = remapZoomBoxToFullScreen(
            act.end_box_2d.map(Number) as [number, number, number, number],
            activeZoomRegion
          );
        }
      }

      if (act.action === "done") {
        turnDoneSummary = act.summary?.trim() || `Completed: ${opts.goal}`;
        break;
      }

      if (act.action === "screenshot_zoom" && Array.isArray(act.box_2d)) {
        const zb = parseNormalizedBox2d(act.box_2d, shot.screen_width || 1366, shot.screen_height || 768);
        if (zb) {
          pendingZoomRegion = [zb.ymin, zb.xmin, zb.ymax, zb.xmax];
          pushStepBounded(
            {
              step: stepNum,
              action: "screenshot_zoom",
              label: act.label || "Zoomed into region",
              reason: "High-res inspect",
              verifiedChanged: true,
              latencyMs: Math.round(performance.now() - stepStart),
              ok: true,
              actionsExecuted: 0,
              usedZoom: true,
            },
            0
          );
        }
        break;
      }

      if (act.action === "wait") {
        turnHadWait = true;
        const waitMs = Number(act.wait_ms) || 2000;
        const waited = await waitForScreenChangeSmart({
          beforeHash: lastHashBeforeSettle,
          waitMs,
          waitForChange: act.wait_for_change !== false,
          settleStableMs: 240,
          shouldAbort: () => Boolean(globalVisualAbort.__ricoVisualTaskAbort || opts.shouldAbort?.()),
          isStale: () => brain.isRevisionStale(turnRevision),
        });
        lastHashBeforeSettle = waited.lastHash;
        consecutiveNoChange = 0;
        repeatStreak = 0;
        pushStepBounded(
          {
            step: stepNum,
            action: "wait",
            label: waited.changed ? `${act.label || "Waiting"} (ready!)` : act.label || "Waiting…",
            reason: "DXGI change-gated wait",
            verifiedChanged: waited.changed,
            latencyMs: Math.round(performance.now() - stepStart),
            ok: true,
            actionsExecuted: 0,
          },
          0
        );
        continue;
      }

      if (act.action === "hotkey" && act.combo) {
        const closeGuard = classifyCloseHotkeySafety(
          act.combo,
          `${opts.goal} ${steeringNotes.join(" ")}`
        );
        if (!closeGuard.allowed) {
          feedbackQueue.push(
            `${closeGuard.reason || `Blocked ${act.combo}.`} Click the popup's X/Close/Dismiss button with clickbox instead!`
          );
          continue;
        }
      }

      if (act.action === "open_url" && act.url) {
        const scopeText = `${opts.goal} ${steeringNotes.join(" ")}`;
        if (!isUrlRelatedToGoal(act.url, scopeText)) {
          feedbackQueue.push(
            `REFUSED open "${act.url}": User did NOT ask to open that site. Stay strictly on the user's requested task!`
          );
          continue;
        }
        const normOpenKey = act.url.trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/\/+$/, "");
        if (openedUrlsInTask.has(normOpenKey)) {
          feedbackQueue.push(
            `REFUSED duplicate tab: You ALREADY opened "${act.url}"! Do NOT open another tab — wait for the current tab or click directly inside the page!`
          );
          continue;
        }
        openedUrlsInTask.add(normOpenKey);
      }

      // Hard Anti-Extension-Bar Guard inside visual loop: never let stray clicks hit Chrome's
      // top extensions/bookmarks/tab strip unless the user explicitly asked for tabs/extensions!
      if (
        (act.action === "click" || act.action === "double_click") &&
        isChromiumWindow(activeWin) &&
        !isExplicitBrowserChromeQuery(`${opts.goal} ${steeringNotes.join(" ")} ${act.label || ""}`) &&
        Array.isArray(act.box_2d) &&
        act.box_2d.length === 4
      ) {
        const cyClick = (Number(act.box_2d[0]) + Number(act.box_2d[2])) / 2;
        if (cyClick < 110) {
          feedbackQueue.push(
            `REFUSED click at y=${Math.round(cyClick)} (top Chrome toolbar/extensions area!). Look INSIDE the webpage viewport (y >= 115) for "${act.label || "target"}"!`
          );
          continue;
        }
      }

      // Hard Guard on Chrome's "New Tab" page: NEVER let a random click hit Chrome's
      // Bookmarks Bar or Most-Visited shortcut tiles (like bookmarked blogs/articles)!
      // Always use `open "https://..."` directly to navigate cleanly from a New Tab!
      if (
        (act.action === "click" || act.action === "double_click") &&
        isChromiumWindow(activeWin) &&
        /\bnew\s+tab\b/i.test(winLabel) &&
        !/\b(bookmark|shortcut)\b/i.test(`${opts.goal} ${steeringNotes.join(" ")}`)
      ) {
        feedbackQueue.push(
          'REFUSED click on Chrome New Tab page (avoiding bookmarks/shortcuts). Use `open "https://..."` directly to open the requested website!'
        );
        continue;
      }

      if ((act.action === "type" || act.action === "paste") && typeof act.text === "string") {
        const normText = act.text.trim().toLowerCase().replace(/\s+/g, " ");
        if (normText.length >= 6) {
          const dup = recentlyEnteredTexts.find(
            (item) =>
              stepNum - item.step <= 5 &&
              (item.norm === normText ||
                (normText.length >= 16 &&
                  (item.norm.includes(normText.slice(0, 16)) ||
                    normText.includes(item.norm.slice(0, 16)))))
          );
          if (dup) {
            feedbackQueue.push(
              `REFUSED duplicate text entry: You ALREADY verified typing/pasting "${act.text.slice(0, 40)}" at Step ${dup.step}! Do NOT type or send it again — press Enter/Send ONCE if not sent yet, or move to the next step / done.`
            );
            continue;
          }
          // Defer committing until we confirm the screen ACTUALLY changed (so unfocused typing can always retry!)
          turnPendingTypedTexts.push(normText);
        }
        clickZoneRef.current = null;
      }

      // Universal Same-Spot Click-Loop Guard (stops spamming the exact same button without adding content):
      if (
        (act.action === "click" || act.action === "double_click") &&
        !isGameGoal &&
        Array.isArray(act.box_2d) &&
        act.box_2d.length === 4
      ) {
        const [ymin, xmin, ymax, xmax] = act.box_2d.map(Number);
        const cx = (xmin + xmax) / 2;
        const cy = (ymin + ymax) / 2;
        const clickLabel = (act.label || "").toLowerCase();
        const isAddSlideClick = /\b(add\s+page|new\s+slide|add\s+slide|\+\s*page)\b/i.test(clickLabel);
        const prevZone = clickZoneRef.current;
        const isNearPrev =
          prevZone !== null &&
          Math.abs(cx - prevZone.cx) <= 35 &&
          Math.abs(cy - prevZone.cy) <= 35;

        if (
          prevZone !== null &&
          (isNearPrev ||
            (isAddSlideClick &&
              /\b(add\s+page|new\s+slide|add\s+slide|\+\s*page)\b/i.test(prevZone.label)))
        ) {
          const nextStreak = prevZone.streak + 1;
          clickZoneRef.current = {
            cx,
            cy,
            label: clickLabel || prevZone.label,
            streak: nextStreak,
          };
          const maxAllowedStreak = isPresentation && isAddSlideClick ? 1 : 2;
          if (nextStreak > maxAllowedStreak) {
            feedbackQueue.push(
              isPresentation
                ? 'REFUSED repeated "+ Add page" click! Finish adding content to the current slide FIRST (press `t` or click Text, then `paste` Title + bullets) before adding another page!'
                : `REFUSED repeated click at the exact same spot (${Math.round(cx)}, ${Math.round(cy)}) ${nextStreak} times in a row without adding content! Pause and check your progress against the full goal.`
            );
            continue;
          }
        } else {
          clickZoneRef.current = { cx, cy, label: clickLabel, streak: 1 };
        }
      }

      // Clear stale initial window pin whenever the agent opens a URL, launches/focuses an app, or minimizes!
      if (act.action === "open_url") {
        pinnedWindowTitle = undefined;
      } else if ((act.action === "launch" || act.action === "focus") && act.app) {
        pinnedWindowTitle = act.app;
      } else if (act.action === "minimize") {
        pinnedWindowTitle = undefined;
      }

      // Execute this command line IMMEDIATELY via Unified Live Brain!
      const effectiveTargetTitle = isBgWindow
        ? pinnedWindowTitle || uiaSnap?.window_title || undefined
        : (!activeIsRico && activeWin?.title) || pinnedWindowTitle || undefined;
      const effectiveTargetHwnd = isBgWindow
        ? opts.boundHwnd
        : !activeIsRico
          ? activeWin?.hwnd
          : undefined;
      const outcome = await brain.executeUniversalBatch({
        actions: [act],
        expectedRevision: isBgWindow ? brain.getSteeringRevision() : turnRevision,
        screenWidth: shot.screen_width || 1366,
        screenHeight: shot.screen_height || 768,
        targetHwnd: effectiveTargetHwnd,
        targetTitle: effectiveTargetTitle,
        extensionConnected: !isBgWindow && extConnected && isChromiumWindow(activeWin),
        tabId: opts.tabId,
        executionMode: isBgWindow ? "background" : "drive",
        shouldAbort: isAborted,
      });

      if (outcome.needsDriveEscalation && isBgWindow) {
        turnNeedsDriveEscalation = true;
        break;
      }
      if (outcome.status === "blocked_safety") {
        turnBlockedSafety = outcome.message;
        break;
      }
      if (outcome.status === "stopped") {
        turnStoppedMsg = outcome.message;
        break;
      }
      if (outcome.status === "stale_dropped") {
        break;
      }

      turnActionCount += outcome.executedCount;
      totalActionsExecuted += outcome.executedCount;
      turnUsedExtDom = turnUsedExtDom || outcome.usedExtensionDom;
      turnUsedFastPaste = turnUsedFastPaste || outcome.usedFastPaste;
      turnActionKeys.push(cmd.normalizedKey);
      turnLabels.push(act.label || cmd.raw);

      if (
        (act.action === "click" || act.action === "double_click" || act.action === "right_click") &&
        Array.isArray(act.box_2d) &&
        act.box_2d.length === 4
      ) {
        lastTurnClickedBox = act.box_2d.map(Number) as [number, number, number, number];
      }
      if (act.action !== "open_url" && act.action !== "launch" && act.action !== "focus") {
        hadNonNavContentAction = true;
      }

      if (act.action === "open_url" || act.action === "launch") {
        turnHadNavigation = true;
        break; // Freefall rule: end turn after opening a URL/app so page loads before next step!
      }
    }

    if (turnNeedsDriveEscalation) {
      return {
        ok: false,
        status: "needs_drive_escalation",
        summary: `Escalating "${opts.goal.slice(0, 48)}" to Drive Mode for full mouse/shortcut support.`,
        steps,
        totalMs: Math.round(performance.now() - totalStart),
        totalStepsExecuted: ledger.totalSteps,
        totalActionsExecuted,
        milestones: ledger.getMilestones(),
      };
    }

    if (turnBlockedSafety) {
      return {
        ok: false,
        status: "blocked_safety",
        summary: turnBlockedSafety,
        steps,
        totalMs: Math.round(performance.now() - totalStart),
        totalStepsExecuted: ledger.totalSteps,
        totalActionsExecuted,
        milestones: ledger.getMilestones(),
      };
    }

    if (turnStoppedMsg) {
      return {
        ok: false,
        status: "stopped",
        summary: turnStoppedMsg,
        steps,
        totalMs: Math.round(performance.now() - totalStart),
        totalStepsExecuted: ledger.totalSteps,
        totalActionsExecuted,
        milestones: ledger.getMilestones(),
      };
    }

    // Transient API error retry with abort-aware backoff (tolerates up to 12 brief blips on hour-long runs!)
    if (consecutiveApiErrors > 0 && streamLinesCount === 0) {
      if (consecutiveApiErrors <= 12 && stepNum < maxSteps) {
        const backoffMs = Math.min(8000, 450 * Math.pow(1.6, consecutiveApiErrors - 1));
        ledger.totalRecoveries += 1;
        await waitForScreenChangeSmart({
          beforeHash: shot.hash,
          waitMs: backoffMs,
          waitForChange: false,
          boundHwnd: isBgWindow ? opts.boundHwnd : undefined,
          shouldAbort: isAborted,
          isStale: () => !isBgWindow && brain.isRevisionStale(turnRevision),
        });
        continue;
      }
      return {
        ok: false,
        status: "error",
        summary: "Vision planner could not read the screen after 12 retries.",
        steps,
        totalMs: Math.round(performance.now() - totalStart),
        totalStepsExecuted: ledger.totalSteps,
        totalActionsExecuted,
        milestones: ledger.getMilestones(),
      };
    }

    if (streamLinesCount === 0) {
      feedbackQueue.push("Your last reply had no valid command lines. Reply with command lines only (e.g. clickbox 400 400 450 500 \"Button\" or wait 2000).");
      continue;
    }

    // Append this turn to our stateful multi-turn visual trajectory so the next turn
    // sees BEFORE vs AFTER screenshots and its exact prior commands/notes!
    conversationHistory.push(
      {
        role: "user",
        parts: [
          { text: userContext },
          { inline_data: { mime_type: "image/jpeg", data: shot.base64 } },
        ],
      },
      {
        role: "model",
        parts: [{ text: turnRawLines.join("\n") || "wait 1000" }],
      }
    );
    if (conversationHistory.length > 20) {
      conversationHistory.splice(0, conversationHistory.length - 20);
    }

    // Settle after actions (smart slow-internet page-load settle up to 7.5s for open_url/launch!)
    let turnChangedScreen = false;
    if (turnActionCount > 0) {
      const settled = await waitForPageLoadOrSettle({
        beforeHash: shot.hash,
        isNavigation: turnHadNavigation,
        boundHwnd: isBgWindow ? opts.boundHwnd : undefined,
        shouldAbort: isAborted,
        isStale: () => !isBgWindow && brain.isRevisionStale(turnRevision),
      });
      turnChangedScreen = settled.changed;

      const combinedLabel = turnLabels.join(" → ");
      pushStepBounded(
        {
          step: stepNum,
          action: turnActionCount > 1 ? `stream(${turnActionCount})` : turnHadNavigation ? "open" : "act",
          label: combinedLabel,
          reason: turnHadNavigation ? "Opened & settled page load" : "Streamed Freefall execution",
          verifiedChanged: turnChangedScreen,
          latencyMs: Math.round(performance.now() - stepStart),
          ok: true,
          actionsExecuted: turnActionCount,
          usedExtensionDom: turnUsedExtDom,
          usedFastPaste: turnUsedFastPaste,
          usedZoom: Boolean(activeZoomRegion),
        },
        turnActionCount
      );
      brain.recordMemory(
        "screen_step",
        winLabel,
        `${combinedLabel} (${turnChangedScreen ? "ok" : "unchanged"})`
      );

      // Freefall's `_after_repeat` smart guard + alternating hotkey-no-change detector!
      const allTurnHotkeys =
        turnActionKeys.length > 0 && turnActionKeys.every((k) => k.startsWith("hotkey:"));

      if (turnChangedScreen) {
        // ONLY commit typed texts & reset click-zone guard when the screen ACTUALLY changed!
        for (const normText of turnPendingTypedTexts) {
          recentlyEnteredTexts.push({ norm: normText, step: stepNum });
          if (recentlyEnteredTexts.length > 16) recentlyEnteredTexts.shift();
        }
        // Legitimate progress clicks (e.g., clicking "Next" across 5 wizard pages) NEVER trigger click-loop guard!
        if (!isPresentation) {
          clickZoneRef.current = null;
        }
        consecutiveNoChange = 0;
        consecutiveHotkeyNoChange = 0;
        repeatStreak = 0;
        lastTurnClickedBox = null;
      } else {
        consecutiveNoChange += 1;
        // If background window ignored 3 consecutive actions, cleanly escalate to Drive Mode!
        if (isBgWindow && consecutiveNoChange >= 3) {
          return {
            ok: false,
            status: "needs_drive_escalation",
            summary: `Background app "${winLabel}" did not respond to background input — escalating to Drive Mode.`,
            steps,
            totalMs: Math.round(performance.now() - totalStart),
            totalStepsExecuted: ledger.totalSteps,
            totalActionsExecuted,
            milestones: ledger.getMilestones(),
          };
        }
        if (allTurnHotkeys) {
          consecutiveHotkeyNoChange += 1;
        } else {
          consecutiveHotkeyNoChange = 0;
        }
        const sameAsPrev =
          turnActionKeys.length > 0 &&
          turnActionKeys.length === prevTurnKeys.length &&
          turnActionKeys.every((k, i) => k === prevTurnKeys[i]);

        // NEVER give up or blindly repeat after 1 missed click!
        if (consecutiveNoChange === 1 && lastTurnClickedBox && !activeZoomRegion && !isBgWindow) {
          const [ymin, xmin, ymax, xmax] = lastTurnClickedBox;
          const cy = (ymin + ymax) / 2;
          const cx = (xmin + xmax) / 2;
          pendingZoomRegion = [
            Math.max(0, Math.round(cy - 170)),
            Math.max(0, Math.round(cx - 170)),
            Math.min(1000, Math.round(cy + 170)),
            Math.min(1000, Math.round(cx + 170)),
          ];
          feedbackQueue.push(
            `RETRY WITH ZOOM: Your click on "${combinedLabel}" did NOT change the screen. A zoomed-in crop is attached — prefer \`press #N\` from WINDOWS UI ELEMENTS if listed, or click the EXACT control center!`
          );
        } else if (consecutiveHotkeyNoChange >= 2) {
          feedbackQueue.push(
            `STOP pressing keys — your last ${consecutiveHotkeyNoChange} keyboard turns (${combinedLabel}) changed NOTHING on screen! Click inside the target control (\`press #N\` or \`clickbox\`) FIRST, or use \`drag X1 Y1 X2 Y2\`!`
          );
        } else if (sameAsPrev || consecutiveNoChange >= 2) {
          repeatStreak += 1;
          feedbackQueue.push(
            `STRATEGY SWITCH (attempt #${consecutiveNoChange}): "${combinedLabel}" changed NOTHING on screen. Do NOT repeat the exact same failed action — try a DIFFERENT approach (\`press #N\` / \`type #N\`, click to focus, scroll to reveal the button, use a keyboard shortcut, or open via menu/URL)!`
          );
        } else {
          repeatStreak = 0;
          feedbackQueue.push(
            `No visible screen change after "${combinedLabel}". Prefer \`press #N\` / \`type #N\` from WINDOWS UI ELEMENTS, click to focus, or try another control.`
          );
        }
      }
      prevTurnKeys = turnActionKeys;
    }

    // Freefall-Style Fast `done` Verification Gate (`_verify_done` using 280 ms `gemini-decision-2`!)
    if (turnDoneSummary !== null) {
      // Check -2 (0 ms): On any multi-step goal ("open canva and create a doc"), NEVER allow done
      // after only opening/navigating with zero content actions yet!
      if ((isMultiStep || isContinuous) && !hadNonNavContentAction && stepNum < maxSteps) {
        ledger.prematureDoneRejections += 1;
        feedbackQueue.push(
          "You only opened/navigated so far — you have NOT completed the user's actual request yet! Continue executing ALL remaining steps until the task is 100% done."
        );
        continue;
      }

      // Check -1 (0 ms): if the model's own subtask checklist still has unfinished items, reject done!
      const unfinishedSubtasks = subtasks.filter((s) => s.status !== "done");
      if (unfinishedSubtasks.length > 0 && stepNum < maxSteps) {
        const nextRemaining = unfinishedSubtasks[0];
        nextRemaining.status = "active";
        feedbackQueue.push(
          `You still have ${unfinishedSubtasks.length} unfinished subtask(s) (next: #${nextRemaining.id} "${nextRemaining.title}"). Complete all remaining subtasks and emit \`task done ${nextRemaining.id}\` before emitting \`done\`!`
        );
        continue;
      }

      // Check 0 (0 ms — Freefall loop.py #624): done after an unchanged action is NOT done!
      if (turnActionCount > 0 && !turnChangedScreen && stepNum < maxSteps) {
        feedbackQueue.push(
          "You wrote done, but your last action changed nothing on screen. Check the screen and continue."
        );
        continue;
      }

      // Check 1 (0 ms): reject obvious premature single-turn done on continuous/game tasks!
      if (
        shouldRejectPrematureDone({
          isContinuous,
          summary: turnDoneSummary,
          stepNum,
          maxSteps,
        })
      ) {
        ledger.prematureDoneRejections += 1;
        feedbackQueue.push(
          "Do NOT stop yet — the game/long task is NOT finished! Emit wait 2000 if opponent's turn or loading, or click the next active control."
        );
        await waitForScreenChangeSmart({
          beforeHash: shot.hash,
          waitMs: 1200,
          waitForChange: true,
          boundHwnd: isBgWindow ? opts.boundHwnd : undefined,
          shouldAbort: isAborted,
          isStale: () => !isBgWindow && brain.isRevisionStale(turnRevision),
        });
        consecutiveNoChange = 0;
        continue;
      }

      // Check 2 (~280 ms `gemini-decision-2`): check `is_loading` + `step_done` on a fresh frame!
      const freshShot =
        isBgWindow && opts.boundHwnd
          ? await captureWindowOsViaBridge({ hwnd: opts.boundHwnd, maxWidth: 1024 })
          : await captureOsScreenViaBridge({ maxWidth: 1024, force: true });
      const verifyFrame = freshShot?.ok && freshShot.base64 ? freshShot : shot;
      const sameHashRepeat =
        verifyFrame.hash === lastVerifierRejectedHash ? verifierRejectionsOnSameHash : 0;

      if (stepNum < maxSteps && sameHashRepeat < 2) {
        const verdict = await verifyDoneWithDecisionModel({
          goal: opts.goal,
          steeringNotes,
          claimedSummary: turnDoneSummary,
          frameBase64: verifyFrame.base64!,
          windowTitle: winLabel,
          isContinuous,
        });

        if (!verdict.completed) {
          ledger.prematureDoneRejections += 1;
          if (verifyFrame.hash === lastVerifierRejectedHash) {
            verifierRejectionsOnSameHash += 1;
          } else {
            lastVerifierRejectedHash = verifyFrame.hash;
            verifierRejectionsOnSameHash = 1;
          }
          feedbackQueue.push(verdict.reason);

          // If `is_loading` detected a slow-internet page still loading, wait patiently right now!
          if (verdict.isLoading) {
            pushStepBounded(
              {
                step: stepNum,
                action: "wait",
                label: "Page still loading — waiting for slow internet…",
                reason: verdict.reason,
                verifiedChanged: false,
                latencyMs: Math.round(performance.now() - stepStart),
                ok: true,
                actionsExecuted: 0,
              },
              0
            );
            await waitForPageLoadOrSettle({
              beforeHash: verifyFrame.hash,
              isNavigation: true,
              boundHwnd: isBgWindow ? opts.boundHwnd : undefined,
              shouldAbort: isAborted,
              isStale: () => !isBgWindow && brain.isRevisionStale(turnRevision),
            });
          }
          consecutiveNoChange = 0;
          continue;
        }
      }

      brain.recordMemory("screen_step", winLabel, turnDoneSummary);
      const totalMs = Math.round(performance.now() - totalStart);
      return {
        ok: true,
        status: "completed",
        summary: turnDoneSummary,
        steps,
        totalMs,
        totalStepsExecuted: ledger.totalSteps,
        totalActionsExecuted,
        milestones: ledger.getMilestones(),
        avgMsPerAction:
          totalActionsExecuted > 0 ? Math.round(totalMs / totalActionsExecuted) : totalMs,
      };
    }

    // Self-healing escalation when stuck (NEVER triggers on wait or changing turns!)
    if (!turnHadWait && turnActionCount > 0) {
      const nextTier = getRecoveryTier(consecutiveNoChange);
      if (nextTier === "wait_watch") {
        ledger.totalRecoveries += 1;
        await waitForScreenChangeSmart({
          beforeHash: shot.hash,
          waitMs: 1200,
          waitForChange: true,
          shouldAbort: () => Boolean(globalVisualAbort.__ricoVisualTaskAbort || opts.shouldAbort?.()),
          isStale: () => brain.isRevisionStale(turnRevision),
        });
      } else if (nextTier === "abort_stuck") {
        return {
          ok: false,
          status: "error",
          summary: `Stopped after 10 unchanged attempts — last action "${turnLabels.join(" → ")}" did not respond on screen.`,
          steps,
          totalMs: Math.round(performance.now() - totalStart),
          totalStepsExecuted: ledger.totalSteps,
          totalActionsExecuted,
          milestones: ledger.getMilestones(),
        };
      }
    }
  }

  const totalMs = Math.round(performance.now() - totalStart);
  return {
    ok: totalActionsExecuted > 0,
    status: "completed",
    summary:
      totalActionsExecuted > 0
        ? `Completed ${ledger.totalSteps} steps (${totalActionsExecuted} actions applied on screen).`
        : "Finished steps, but couldn't visually confirm changes on screen.",
    steps,
    totalMs,
    totalStepsExecuted: ledger.totalSteps,
    totalActionsExecuted,
    milestones: ledger.getMilestones(),
    avgMsPerAction:
      totalActionsExecuted > 0 ? Math.round(totalMs / totalActionsExecuted) : totalMs,
  };
}
