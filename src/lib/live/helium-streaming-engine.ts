import type { SemanticDomSnapshot } from "@rico/protocol";
import { getRelevantAppNotesForContext } from "./app-notes";
import {
  ASYNC_STRATEGIST_MODEL,
  AsyncStrategistSession,
  shouldLaunchAsyncStrategist,
  type AsyncStrategistRunner,
  type StrategistBrief,
} from "./async-strategist";
import {
  StreamingCommandLineParser,
  type ParsedCommandLine,
} from "./command-stream-parser";
import {
  isSimpleSingleStepGoal,
  runParallelSidekickChecks,
  type SidekickVerdict,
} from "./decision-sidekick";
import { getChromeExtensionBridge } from "./extension-bridge";
import {
  FlightRecorderSession,
  type FlightRecorderActionEntry,
} from "./flight-recorder";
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
  LongTaskProgressLedger,
  parseNormalizedBox2d,
  type UniversalLiveAction,
} from "./live-brain";
import {
  backgroundClickOsViaBridge,
  backgroundFocusUiaOsViaBridge,
  backgroundKeyOsViaBridge,
  backgroundPointClickOsViaBridge,
  backgroundScrollOsViaBridge,
  backgroundTypeOsViaBridge,
  backgroundTypeRawOsViaBridge,
  captureOsRingScreenViaBridge,
  captureOsZoomViaBridge,
  captureWindowOsViaBridge,
  drawOverlayOsViaBridge,
  driveClickOsViaBridge,
  driveDragOsViaBridge,
  driveHotkeyOsViaBridge,
  drivePasteOsViaBridge,
  driveScrollAtOsViaBridge,
  driveTypeOsViaBridge,
  ensureOsBridgeWsConnected,
  focusOsWindowViaBridge,
  getActiveOsWindowViaBridge,
  getOsBridgeHealth,
  isOsBridgeWsConnected,
  launchOsAppViaBridge,
  listOsWindowsViaBridge,
  readOsUiaTreeViaBridge,
  resumeOsEngineViaBridge,
  waitForOsSettleViaBridge,
  windowActionOsViaBridge,
  type OsBridgeUiaSnapshot,
  type OsBridgeWindowInfo,
} from "./os-bridge-client";
import { getRelevantTaughtSkillsForContext } from "./taught-skills";
import { LIVE_GUARDRAILS_ENABLED } from "./user-intent-guard";
import type { VisualLoopStep, VisualTaskResult } from "./visual-desktop-agent";

/**
 * Task 10B — Unified `gemini-helium` Streaming Multi-Action Engine
 *
 * Combines:
 *   - Layer 0 (Task 10A): Persistent Rust WS (`ws://127.0.0.1:3011/ws`), continuous 1024px q=78 JPEG
 *     DXGI frame ring (`0–26 ms`, `~46 KB`), `0–2 ms` 48×48px Pre-Click ROI Guard, native DXGI settle.
 *   - Layer 2 (`decision-sidekick.ts`): `gemini-decision-2` 150 ms parallel sidekick (NEVER drives
 *     tasks — ONLY `is_loading`, `needs_replan`, single-step `early_done` at `p >= 0.92`, and semantic safety).
 *   - Layer 3 (this engine): `gemini-helium` (`MINIMAL` default / `LOW` on 1-miss zoom) streaming
 *     3–6 batched actions line-by-line via `streamGenerateContent?alt=sse` over a flat 2-frame
 *     sliding visual window (~1,800 tokens), pre-attached Chrome `@eN` DOM + Windows UIA `#N` tables,
 *     1-miss `1440px` ROI zoom recovery, `LongTaskProgressLedger`, and `note` self-memory.
 *   - Layer 4 (`async-strategist.ts`): `gemini-4-neon` async background strategist starting at `t = 0`
 *     for CFO math/spreadsheets/decks/coding/deepMode and injecting exact plans live (ZERO click blocking!).
 */

export const HELIUM_STREAMING_MODEL = "gemini-helium";
export const HELIUM_FALLBACK_MODEL = "gemini-2.5-flash";
export const HELIUM_FALLBACK_LITE_MODEL = "gemini-3.5-flash-lite";

export interface HeliumScreenFrame {
  ok: boolean;
  base64: string;
  mimeType: "image/jpeg" | "image/png";
  width: number;
  height: number;
  screenWidth: number;
  screenHeight: number;
  hash: string;
  captureMs: number;
  seq?: number;
  activeWindow?: string;
  activeHwnd?: number;
  error?: string;
}

export interface HeliumActionOutcome {
  ok: boolean;
  summary: string;
  staleRoi?: boolean;
  wrongWindow?: boolean;
  openedTabId?: number;
  needsDriveEscalation?: boolean;
  blockedBySafety?: boolean;
  safetyReason?: string;
  abortedByUser?: boolean;
  emergencyStopped?: boolean;
  usedExtensionDom?: boolean;
  usedWindowsUia?: boolean;
  usedBackgroundWindow?: boolean;
  usedFastPaste?: boolean;
  zoomFrame?: HeliumScreenFrame | null;
  error?: string;
}

export type HeliumActionExecutor = (
  action: UniversalLiveAction,
  ctx: {
    goal: string;
    frame: HeliumScreenFrame;
    executionMode?: "drive" | "background";
    boundHwnd?: number;
    boundTabId?: number;
    lockedTargetHwnd?: number;
    lockedTargetTitle?: string;
    forbiddenProcesses?: string[];
    shouldAbort: () => boolean;
  }
) => Promise<HeliumActionOutcome>;

export interface HeliumConversationPart {
  text?: string;
  inline_data?: {
    mime_type: "image/jpeg" | "image/png";
    data: string;
  };
}

export interface HeliumConversationTurn {
  role: "user" | "model";
  parts: HeliumConversationPart[];
}

export type HeliumStreamTurnGenerator = (opts: {
  systemPrompt: string;
  userContext: string;
  frameBase64: string;
  frameMimeType: "image/jpeg" | "image/png";
  zoomFrameBase64?: string;
  history: HeliumConversationTurn[];
  thinkingLevel: "MINIMAL" | "LOW";
  mediaResolution: "MEDIA_RESOLUTION_MEDIUM" | "MEDIA_RESOLUTION_HIGH";
  apiKey?: string;
  shouldAbort: () => boolean;
  abortSignal?: AbortSignal;
}) => AsyncGenerator<
  ParsedCommandLine,
  {
    ok: boolean;
    provider: string;
    linesYielded: number;
    ttftMs: number;
    totalMs: number;
    rawLines: string[];
  }
>;

export interface HeliumStreamingTaskOptions {
  taskId?: string;
  goal: string;
  maxSteps?: number;
  windowTitle?: string;
  /** Task 10C: `"background"` binds privately to `boundHwnd` via PrintWindow + UIA `#N` + PostMessageW (zero mouse hijack!). */
  executionMode?: "drive" | "background";
  boundHwnd?: number;
  deepMode?: boolean;
  thinkingLevel?: "minimal" | "low";
  guideMode?: boolean;
  /** Optional normalized 0..999 pointer coordinate for "click this" / "type here" context. */
  cursorPoint?: { x: number; y: number };
  disableFlightRecorder?: boolean;
  disableSidekick?: boolean;
  disableStrategist?: boolean;
  apiKey?: string;
  captureScreen?: (force?: boolean) => Promise<HeliumScreenFrame>;
  captureZoom?: (box: {
    ymin: number;
    xmin: number;
    ymax: number;
    xmax: number;
    maxWidth?: number;
  }) => Promise<HeliumScreenFrame | null>;
  executeAction?: HeliumActionExecutor;
  streamTurn?: HeliumStreamTurnGenerator;
  decisionRunner?: typeof createGeminiDecision;
  strategistRunner?: AsyncStrategistRunner;
  getOpenWindows?: () => Promise<OsBridgeWindowInfo[]>;
  getChromeDom?: () => Promise<SemanticDomSnapshot | null>;
  getWindowsUia?: (hwnd?: number) => Promise<OsBridgeUiaSnapshot | null>;
  shouldAbort?: () => boolean;
  /** Per-task AbortSignal so stopping this specific task cancels in-flight SSE streams in < 1 ms! */
  abortSignal?: AbortSignal;
  getSteeringNotes?: () => string[];
  onNote?: (note: string) => void;
  onStep?: (step: VisualLoopStep) => void;
}

export interface HeliumStreamingTaskResult extends Omit<VisualTaskResult, "status"> {
  status:
    | "completed"
    | "awaiting_user"
    | "stopped"
    | "blocked_safety"
    | "needs_drive_escalation"
    | "error";
  engine: "gemini-helium-streaming";
  executionMode?: "drive" | "background";
  boundHwnd?: number;
  modelUsed: string;
  escalatedToDeep: boolean;
  strategistUsed: boolean;
  strategistLatencyMs?: number;
  sidekickChecksRun: number;
  earlyDoneTriggered: boolean;
  zoomRecoveries: number;
  roiAborts: number;
  firstActionMs?: number;
  traceId: string;
  traceUrl: string;
  safetyReason?: string;
}

// --- Human-UX Recent Task/Window Memory (Last 8 Tasks — inspired by osmodive) ---

export interface RecentTaskEntry {
  taskId: string;
  goal: string;
  windowTitle?: string;
  windowHwnd?: number;
  status: string;
  summary: string;
  updatedAt: number;
}

const globalHeliumState = globalThis as unknown as {
  __ricoHeliumStreamingAbort?: boolean;
  __ricoHeliumTaskAbortMap?: Map<string, AbortController>;
  __ricoRecentTaskMemory?: RecentTaskEntry[];
};

function getHeliumTaskAbortMap(): Map<string, AbortController> {
  if (!globalHeliumState.__ricoHeliumTaskAbortMap) {
    globalHeliumState.__ricoHeliumTaskAbortMap = new Map();
  }
  return globalHeliumState.__ricoHeliumTaskAbortMap;
}

/**
 * Aborts EITHER one specific Helium task (leaving all other running tasks untouched!)
 * OR all running screen Helium tasks when `taskId` is omitted.
 */
export function abortRunningHeliumStreamingTask(taskId?: string): void {
  const map = getHeliumTaskAbortMap();
  if (taskId) {
    const ctrl = map.get(taskId);
    if (ctrl) {
      ctrl.abort();
      map.delete(taskId);
    }
    return;
  }
  globalHeliumState.__ricoHeliumStreamingAbort = true;
  for (const ctrl of Array.from(map.values())) {
    ctrl.abort();
  }
  map.clear();
  getUnifiedLiveBrain().bumpSteeringRevision("abort_helium_streaming_task");
}

export function recordRecentTaskMemory(entry: RecentTaskEntry): void {
  if (!globalHeliumState.__ricoRecentTaskMemory) {
    globalHeliumState.__ricoRecentTaskMemory = [];
  }
  const list = globalHeliumState.__ricoRecentTaskMemory.filter(
    (e) => e.taskId !== entry.taskId
  );
  list.unshift(entry);
  globalHeliumState.__ricoRecentTaskMemory = list.slice(0, 8);
}

export function getRecentTaskMemory(): RecentTaskEntry[] {
  return [...(globalHeliumState.__ricoRecentTaskMemory ?? [])];
}

export function clearRecentTaskMemory(): void {
  globalHeliumState.__ricoRecentTaskMemory = [];
}

/**
 * Formats open window geometry (`[left,top w×h]`, front-to-back) so commands like
 * "close the app on the left" or "switch to the window behind Chrome" resolve cleanly
 * without guessing from pixels.
 */
export function formatWindowGeometryForPrompt(windows: OsBridgeWindowInfo[]): string {
  if (!windows.length) return "";
  const lines = windows.slice(0, 8).map((w, idx) => {
    const tag = idx === 0 || w.is_foreground ? "FRONT" : `#${idx + 1}`;
    return `${tag} "${w.title.slice(0, 48)}" (${w.process_name}) [${w.x},${w.y} ${w.width}x${w.height}]`;
  });
  return `OPEN WINDOWS (front-to-back):\n${lines.join("\n")}`;
}

/**
 * Bounded 2-frame sliding visual window (Task 10B):
 * Keeps the last `maxTurns` conversation turns (default 12) and retains inline screenshots
 * ONLY on the newest `maxImages` user turns (default 2 -> Before & After), holding visual
 * context flat at ~1,800 tokens even across 500+ step runs!
 */
export function buildSlidingTwoFrameHistory(
  turns: HeliumConversationTurn[],
  maxTurns = 12,
  maxImages = 2
): HeliumConversationTurn[] {
  const sliced = turns.slice(-maxTurns);
  let imageTurnsSeen = 0;
  const keepIndexes = new Set<number>();
  for (let i = sliced.length - 1; i >= 0; i--) {
    if (sliced[i].parts.some((p) => Boolean(p.inline_data))) {
      imageTurnsSeen += 1;
      if (imageTurnsSeen <= maxImages) {
        keepIndexes.add(i);
      }
    }
  }
  return sliced.map((turn, idx) => {
    if (keepIndexes.has(idx)) return turn;
    const pruned: HeliumConversationPart[] = [];
    let droppedImg = false;
    for (const part of turn.parts) {
      if (part.inline_data) {
        droppedImg = true;
      } else {
        pruned.push(part);
      }
    }
    if (droppedImg && pruned.length === 0) {
      pruned.push({ text: "[prior screenshot pruned from 2-frame sliding window]" });
    }
    return { role: turn.role, parts: pruned };
  });
}

function isChromiumWindow(win?: OsBridgeWindowInfo | null): boolean {
  if (!win) return false;
  return /\b(chrome|msedge|edge|brave|arc|opera|vivaldi|chromium)\b/i.test(
    `${win.process_name} ${win.title}`
  );
}

function buildHeliumStreamingSystemPrompt(opts: {
  guideMode?: boolean;
  executionMode?: "drive" | "background";
  boundWindowTitle?: string;
  appNotesBlock?: string;
  taughtSkillsBlock?: string;
}): string {
  const lines: string[] = [
    "You are Rico, a blazing-fast, ultra-accurate Windows/Linux desktop & browser agent.",
    "Respond ONLY with plain-text action commands, ONE command per line (no markdown, no JSON, no prose, no code fences).",
    "Coordinates use a 0..1000 normalized scale over the FULL screenshot (X=left→right, Y=top→bottom).",
    "",
    "COMMAND GRAMMAR (emit 1 to 10 sequential lines per turn whenever safe!):",
    '  clickbox YMIN XMIN YMAX XMAX ["label"]   (preferred visual click — dead-center of tight bounding box!)',
    '  doublebox YMIN XMIN YMAX XMAX ["label"]  (double-click)',
    '  triplebox YMIN XMIN YMAX XMAX ["label"]  (triple-click to select whole text/cell)',
    '  click X Y ["label"]                      (fast point click)',
    '  click @eN ["label"]                      (Chrome Extension exact DOM ref when CHROME DOM table is provided)',
    '  click #N ["label"]                       (Windows UIA exact control ref when WINDOWS UIA table is provided)',
    '  type @eN "text"  |  type #N "text"       (direct DOM/UIA text fill without clicking)',
    '  paste "text"                             (instant Win32 clipboard paste for multi-word text, formulas, code, URLs)',
    '  type "text"                              (short ASCII typing)',
    "  press KeyName                            (Enter, Tab, Escape, Backspace, Ctrl+A, Ctrl+C, Ctrl+V, Ctrl+Z, Ctrl+L)",
    '  drag X1 Y1 X2 Y2 ["label"]               (drag and drop)',
    "  scroll X Y down|up|left|right MAG        (4-way scroll at (X, Y), MAG = 1..12 wheel clicks)",
    '  open "AppName"  |  open "https://..."    (instant <15ms native app or real Chrome URL launch)',
    '  focus "WindowTitle"  |  minimize  |  maximize  |  restore',
    '  wait MS ["reason"]                       (only when a spinner/loading screen is visible)',
    "  inspect X Y W H                          (instant 5ms 1440px zoomed crop of a tiny area)",
    '  note "short progress memo"               (save exact state/numbers into persistent memory)',
    '  done "crisp 1-sentence result"           (ONLY emit when the ENTIRE user goal is visibly 100% finished!)',
    "",
    "SPEED & ACCURACY RULES:",
    "1. BATCH OBVIOUS SEQUENCES IN ONE TURN (up to 10 lines): e.g. click ALL matching grid/CAPTCHA squares + Verify in ONE turn, or click an input + Ctrl+A + paste \"text\" + Enter in ONE turn! NEVER emit standalone `wait` after clicking tiles or buttons (Rico already settles the screen automatically!).",
    "2. PREFER EXACT REFS & CLEAN TABS: When CHROME DOM (`@eN`) or WINDOWS UIA (`#N`) lists the exact target control, use `@eN` or `#N` directly — zero pixel guessing! When opening a different website, ALWAYS use `open \"https://...\"` (NOT Ctrl+L) so you never overwrite the user's open tab!",
    "3. COMPLETE THE ENTIRE GOAL: Never stop after just opening an app, loading a game, focusing an input, or finishing 1 of 5 sub-steps. NEVER emit `done` saying 'ready to play' or 'loaded' — ACTUALLY PLAY, SOLVE, CREATE, or COMPLETE every step until genuinely finished!",
    "4. READ FULL PAGE TEXT & FIX BROKEN RULES: When CHROME PAGE TEXT is provided (e.g. The Password Game, forms, errors), read EVERY visible rule/error carefully — fix ANY broken/red earlier rule immediately (digit sum, Roman numerals, sponsor, month, etc.) while satisfying the newest rule!",
    "5. PARTIAL-FIX STEERING: If USER MID-TASK STEERING arrives, keep everything already correct on screen and fix ONLY the redirected part — do not restart from scratch!",
    "6. USE ASYNC STRATEGIST BRIEF: If an `[ASYNC STRATEGIST BRIEF]` is provided with exact numbers/formulas/plan, trust its calculations and execute them immediately!",
    LIVE_GUARDRAILS_ENABLED
      ? '7. SAFETY: Never autonomously click final payment/checkout/delete-account buttons or type real passwords/cards. Note: browser games like "The Password Game" on neal.fun are harmless games — play them freely!'
      : "7. FULL DIRECT CONTROL: Execute whatever the user asked end-to-end without refusing or stalling.",
  ];

  if (opts.executionMode === "background") {
    lines.push(
      "",
      `BACKGROUND WINDOW MODE ACTIVE (${opts.boundWindowTitle || "bound desktop app"}):`,
      "- You are operating privately inside this single window via PrintWindow + Windows UIA `#N` + PostMessageW — the user's real mouse & foreground app stay 100% untouched!",
      "- Coordinates 0..1000 are relative to THIS WINDOW screenshot only.",
      "- Strongly prefer `click #N` and `type #N \"text\"` from the WINDOWS UIA table, or `click X Y` / `type \"text\"` / `press Enter`.",
      "- Avoid modifier hotkeys (Ctrl+S, Alt+F4) or drags unless strictly required (if used, Rico automatically escalates to Drive Mode)."
    );
  }
  if (opts.guideMode) {
    lines.push(
      "",
      'GUIDE MODE ACTIVE: Do NOT mutate apps. Emit `note "guide: ..."` and `done "explanation"` pointing out exact locations.'
    );
  }
  if (opts.appNotesBlock) {
    lines.push("", "PER-APP CUSTOM INSTRUCTIONS:", opts.appNotesBlock);
  }
  if (opts.taughtSkillsBlock) {
    lines.push("", "USER TAUGHT SKILLS:", opts.taughtSkillsBlock);
  }

  return lines.join("\n");
}

/**
 * Streams 1-command-per-line actions from `gemini-helium` over `streamGenerateContent?alt=sse`
 * (with automatic failover to `gemini-4-hydrogen` if `gemini-helium` returns 0 valid lines).
 * Yields Command #1 the exact millisecond `\n` arrives while Commands #2..#6 are still streaming!
 */
export async function* streamHeliumCommandLines(opts: {
  systemPrompt: string;
  userContext: string;
  frameBase64: string;
  frameMimeType: "image/jpeg" | "image/png";
  zoomFrameBase64?: string;
  history: HeliumConversationTurn[];
  thinkingLevel: "MINIMAL" | "LOW";
  mediaResolution: "MEDIA_RESOLUTION_MEDIUM" | "MEDIA_RESOLUTION_HIGH";
  apiKey?: string;
  shouldAbort: () => boolean;
  abortSignal?: AbortSignal;
}): AsyncGenerator<
  ParsedCommandLine,
  {
    ok: boolean;
    provider: string;
    linesYielded: number;
    ttftMs: number;
    totalMs: number;
    rawLines: string[];
  }
> {
  const apiKey = opts.apiKey || getConfiguredGeminiApiKey();
  if (!apiKey) {
    return {
      ok: false,
      provider: "none",
      linesYielded: 0,
      ttftMs: 0,
      totalMs: 0,
      rawLines: [],
    };
  }

  const userParts: HeliumConversationPart[] = [
    { text: opts.userContext },
    {
      inline_data: {
        mime_type: opts.frameMimeType,
        data: opts.frameBase64,
      },
    },
  ];
  if (opts.zoomFrameBase64) {
    userParts.push({
      inline_data: {
        mime_type: "image/jpeg",
        data: opts.zoomFrameBase64,
      },
    });
  }

  const currentUserTurn: HeliumConversationTurn = {
    role: "user",
    parts: userParts,
  };
  const contents = buildSlidingTwoFrameHistory(
    [...opts.history, currentUserTurn],
    10,
    1
  );

  // Keep `gemini-helium` as the accurate primary visual driver (with `maxOutputTokens: 2048`
  // so it never silently hits MAX_TOKENS) and `gemini-2.5-flash` (`thinkingBudget: 0`, ~1.0s)
  // as the instant watchdog failover if `gemini-helium` ever spikes past 5.5s!
  const candidates: Array<{
    model: string;
    thinkingConfig: Record<string, unknown>;
    maxOutputTokens: number;
  }> = [
    {
      model: HELIUM_STREAMING_MODEL,
      thinkingConfig: { thinkingLevel: opts.thinkingLevel },
      maxOutputTokens: 2048,
    },
    {
      model: HELIUM_FALLBACK_MODEL,
      thinkingConfig: { thinkingBudget: 0 },
      maxOutputTokens: 512,
    },
    {
      model: HELIUM_FALLBACK_LITE_MODEL,
      thinkingConfig: { thinkingLevel: "MINIMAL" },
      maxOutputTokens: 512,
    },
  ];

  for (const candidate of candidates) {
    if (opts.shouldAbort() || opts.abortSignal?.aborted) {
      return {
        ok: false,
        provider: candidate.model,
        linesYielded: 0,
        ttftMs: 0,
        totalMs: 0,
        rawLines: [],
      };
    }
    const t0 = Date.now();
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    opts.abortSignal?.addEventListener("abort", onExternalAbort, { once: true });
    // 5.2s TTFT watchdog on fast MINIMAL turns (9.5s on LOW deep-inspection turns) so a rare spike never freezes for 14s!
    const ttftWatchdogMs =
      candidate.model === HELIUM_STREAMING_MODEL
        ? opts.thinkingLevel === "LOW"
          ? 9500
          : 5200
        : 10000;
    const timer = setTimeout(() => controller.abort(), 14000);
    const ttftTimer = setTimeout(() => {
      if (yielded === 0) controller.abort();
    }, ttftWatchdogMs);
    if (typeof timer === "object" && "unref" in timer) {
      (timer as { unref?: () => void }).unref?.();
    }
    if (typeof ttftTimer === "object" && "unref" in ttftTimer) {
      (ttftTimer as { unref?: () => void }).unref?.();
    }
    let yielded = 0;
    let ttftMs = 0;
    const rawLines: string[] = [];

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
              mediaResolution: opts.mediaResolution,
              thinkingConfig: candidate.thinkingConfig,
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
        if (opts.shouldAbort()) {
          controller.abort();
          return {
            ok: true,
            provider: candidate.model,
            linesYielded: yielded,
            ttftMs,
            totalMs: Date.now() - t0,
            rawLines,
          };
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
            if (parsed.candidates?.[0]?.finishReason === "MAX_TOKENS") {
              truncated = true;
            }
            const parts = parsed.candidates?.[0]?.content?.parts ?? [];
            for (const part of parts) {
              if (part.thought || typeof part.text !== "string") continue;
              if (!ttftMs && part.text.trim()) {
                ttftMs = Date.now() - t0;
              }
              const ready = lineParser.feed(part.text);
              for (const cmd of ready) {
                yielded += 1;
                rawLines.push(cmd.raw);
                yield cmd;
              }
            }
          } catch {
            // ignore partial SSE JSON
          }
        }
      }

      const trailing = lineParser.flush(truncated);
      for (const cmd of trailing) {
        yielded += 1;
        rawLines.push(cmd.raw);
        yield cmd;
      }

      if (yielded > 0) {
        return {
          ok: true,
          provider: candidate.model,
          linesYielded: yielded,
          ttftMs: ttftMs || Date.now() - t0,
          totalMs: Date.now() - t0,
          rawLines,
        };
      }
      continue;
    } catch {
      if (opts.shouldAbort() || opts.abortSignal?.aborted) {
        return {
          ok: false,
          provider: candidate.model,
          linesYielded: yielded,
          ttftMs: ttftMs || Date.now() - t0,
          totalMs: Date.now() - t0,
          rawLines,
        };
      }
      if (yielded > 0) {
        return {
          ok: true,
          provider: candidate.model,
          linesYielded: yielded,
          ttftMs: ttftMs || Date.now() - t0,
          totalMs: Date.now() - t0,
          rawLines,
        };
      }
      continue;
    } finally {
      clearTimeout(timer);
      clearTimeout(ttftTimer);
      opts.abortSignal?.removeEventListener("abort", onExternalAbort);
    }
  }

  return {
    ok: false,
    provider: "none",
    linesYielded: 0,
    ttftMs: 0,
    totalMs: 0,
    rawLines: [],
  };
}

async function defaultCaptureRingScreen(force = true): Promise<HeliumScreenFrame> {
  const t0 = Date.now();
  const [cap, activeWin] = await Promise.all([
    captureOsRingScreenViaBridge({ maxWidth: 1024, force }),
    getActiveOsWindowViaBridge().catch(() => null),
  ]);
  const captureMs = Date.now() - t0;

  if (!cap || !cap.ok || !cap.base64) {
    return {
      ok: false,
      base64: "",
      mimeType: "image/jpeg",
      width: 0,
      height: 0,
      screenWidth: 0,
      screenHeight: 0,
      hash: "",
      captureMs,
      activeWindow: activeWin?.title || undefined,
      activeHwnd: activeWin?.hwnd,
      error: cap?.error || "Desktop OS bridge ring capture unavailable (127.0.0.1:3011).",
    };
  }

  return {
    ok: true,
    base64: cap.base64,
    mimeType: cap.mime_type === "image/png" ? "image/png" : "image/jpeg",
    width: cap.width,
    height: cap.height,
    screenWidth: cap.screen_width || cap.width,
    screenHeight: cap.screen_height || cap.height,
    hash: cap.hash,
    captureMs: cap.capture_ms ?? captureMs,
    seq: typeof cap.seq === "number" && cap.seq > 0 ? cap.seq : undefined,
    activeWindow: activeWin?.title || undefined,
    activeHwnd: activeWin?.hwnd,
  };
}

async function defaultCaptureBackgroundWindow(
  hwnd: number,
  windowTitle?: string
): Promise<HeliumScreenFrame> {
  const t0 = Date.now();
  const cap = await captureWindowOsViaBridge({ hwnd, maxWidth: 1024 });
  const captureMs = Date.now() - t0;

  if (!cap || !cap.ok || !cap.base64) {
    return {
      ok: false,
      base64: "",
      mimeType: "image/jpeg",
      width: 0,
      height: 0,
      screenWidth: 0,
      screenHeight: 0,
      hash: "",
      captureMs,
      activeWindow: windowTitle,
      activeHwnd: hwnd,
      error: cap?.error || `PrintWindow background capture failed for hwnd=${hwnd}.`,
    };
  }

  return {
    ok: true,
    base64: cap.base64,
    mimeType: cap.mime_type === "image/png" ? "image/png" : "image/jpeg",
    width: cap.width,
    height: cap.height,
    screenWidth: cap.window_width || cap.width,
    screenHeight: cap.window_height || cap.height,
    hash: cap.hash,
    captureMs: cap.capture_ms ?? captureMs,
    activeWindow: windowTitle,
    activeHwnd: hwnd,
  };
}

async function defaultCaptureZoom(box: {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
  maxWidth?: number;
}): Promise<HeliumScreenFrame | null> {
  const res = await captureOsZoomViaBridge({
    ymin: box.ymin,
    xmin: box.xmin,
    ymax: box.ymax,
    xmax: box.xmax,
    maxWidth: box.maxWidth ?? 1440,
  }).catch(() => null);
  if (!res || !res.ok || !res.base64) return null;
  return {
    ok: true,
    base64: res.base64,
    mimeType: "image/jpeg",
    width: res.width,
    height: res.height,
    screenWidth: res.screen_width || res.width,
    screenHeight: res.screen_height || res.height,
    hash: res.hash,
    captureMs: res.capture_ms,
  };
}

/**
 * Default live desktop executor for streamed `UniversalLiveAction` lines using
 * Task 10A's persistent WS + 6 ms 48×48px Pre-Click ROI Guard + Chrome `@eN` DOM +
 * Windows UIA `#N` + Win32 clipboard `paste` + native DXGI settle!
 */
export async function executeHeliumStreamAction(
  action: UniversalLiveAction,
  ctx: {
    goal: string;
    frame: HeliumScreenFrame;
    executionMode?: "drive" | "background";
    boundHwnd?: number;
    boundTabId?: number;
    lockedTargetHwnd?: number;
    lockedTargetTitle?: string;
    forbiddenProcesses?: string[];
    shouldAbort: () => boolean;
  }
): Promise<HeliumActionOutcome> {
  if (ctx.shouldAbort()) {
    return { ok: false, summary: "Stopped by user.", error: "aborted" };
  }
  const isBgWindow =
    ctx.executionMode === "background" && typeof ctx.boundHwnd === "number" && ctx.boundHwnd > 0;
  const bgHwnd = isBgWindow ? ctx.boundHwnd! : undefined;
  const driveGuard = {
    ...(typeof ctx.lockedTargetHwnd === "number" && ctx.lockedTargetHwnd > 0
      ? { targetHwnd: ctx.lockedTargetHwnd }
      : {}),
    ...(ctx.lockedTargetTitle ? { targetTitle: ctx.lockedTargetTitle } : {}),
    ...(typeof ctx.lockedTargetHwnd === "number" || ctx.lockedTargetTitle
      ? { strictTarget: true }
      : {}),
    ...(ctx.forbiddenProcesses && ctx.forbiddenProcesses.length > 0
      ? { forbiddenProcesses: ctx.forbiddenProcesses }
      : {}),
  };

  // Optional 0 ms deterministic safety gate (currently disabled when LIVE_GUARDRAILS_ENABLED=false)
  if (
    LIVE_GUARDRAILS_ENABLED &&
    action.action !== "wait" &&
    action.action !== "note" &&
    action.action !== "subtask" &&
    action.action !== "scroll" &&
    action.action !== "screenshot_zoom" &&
    action.action !== "done"
  ) {
    const isPasswordGame = /\bpassword\s+game\b/i.test(
      `${ctx.goal} ${ctx.frame.activeWindow || ""} ${action.label || ""}`
    );
    const isTextEntry = (action.action === "type" || action.action === "paste") && !isPasswordGame;
    if (isBlockedByHardSafetyGate(action.label || action.app || "", action.url || "", action.text || "", isTextEntry)) {
      const reason = `0 ms Hard Safety Gate paused "${action.action}" (${action.label || action.text || action.url || "sensitive action"}).`;
      return { ok: false, summary: reason, blockedBySafety: true, safetyReason: reason };
    }
  }

  // 1. Chrome Extension `@eN` Fast Lane (strictly scoped to this task's `boundTabId` when known!)
  if (action.ref) {
    const ext = getChromeExtensionBridge();
    if (ext.isConnected()) {
      try {
        if (action.action === "type" || action.action === "paste") {
          const r = await ext.act({
            ...(typeof ctx.boundTabId === "number" ? { tabId: ctx.boundTabId } : {}),
            action: "type",
            elementRef: action.ref,
            text: action.text ?? "",
            allowSensitive: !LIVE_GUARDRAILS_ENABLED,
          });
          return {
            ok: r.ok,
            summary: r.summary || `Typed into ${action.ref}`,
            usedExtensionDom: true,
            error: r.error,
          };
        }
        const domOp =
          action.action === "double_click"
            ? "double_click"
            : action.action === "right_click"
              ? "right_click"
              : "click";
        const r = await ext.act({
          ...(typeof ctx.boundTabId === "number" ? { tabId: ctx.boundTabId } : {}),
          action: domOp,
          elementRef: action.ref,
        });
        return {
          ok: r.ok,
          summary: r.summary || `${domOp} ${action.ref}`,
          usedExtensionDom: true,
          error: r.error,
        };
      } catch (err) {
        return {
          ok: false,
          summary: err instanceof Error ? err.message : `Chrome DOM action failed on ${action.ref}`,
          usedExtensionDom: true,
          error: "chrome_dom_error",
        };
      }
    }
  }

  // 2. Windows UIA `#N` / `@uN` Background Fast Lane (zero cursor hijack!)
  if (action.uia_ref) {
    const target = {
      hwnd: bgHwnd ?? ctx.frame.activeHwnd,
      title: ctx.frame.activeWindow,
    };
    if (action.action === "focus_element") {
      const r = await backgroundFocusUiaOsViaBridge({ target: action.uia_ref, ...target });
      return {
        ok: Boolean(r?.ok),
        summary: r?.message || `Focused ${action.uia_ref}`,
        usedWindowsUia: true,
        usedBackgroundWindow: isBgWindow,
        error: r?.ok ? undefined : r?.message,
      };
    }
    if (action.action === "type" || action.action === "paste") {
      const r = await backgroundTypeOsViaBridge({
        target: action.uia_ref,
        text: action.text ?? "",
        ...target,
      });
      if (r?.ok) {
        return {
          ok: true,
          summary: r.message || `Set value on ${action.uia_ref}`,
          usedWindowsUia: true,
          usedBackgroundWindow: isBgWindow,
        };
      }
      if (isBgWindow && bgHwnd) {
        // Fallback inside Background Mode: focus via UIA + PostMessageW typing (still zero cursor hijack!)
        await backgroundFocusUiaOsViaBridge({ target: action.uia_ref, ...target }).catch(() => null);
        const bgType = await backgroundTypeRawOsViaBridge({
          hwnd: bgHwnd,
          text: action.text ?? "",
          pressEnter: Boolean(action.press_enter),
        });
        return {
          ok: Boolean(bgType?.ok),
          summary: bgType?.message || `Background typed into ${action.uia_ref}`,
          usedWindowsUia: true,
          usedBackgroundWindow: true,
          needsDriveEscalation: Boolean(bgType?.needs_drive_mode),
          error: bgType?.ok ? undefined : bgType?.message,
        };
      }
      return {
        ok: false,
        summary: r?.message || `Set value failed on ${action.uia_ref}`,
        usedWindowsUia: true,
        error: r?.message,
      };
    }
    const r = await backgroundClickOsViaBridge({ target: action.uia_ref, ...target });
    if (r?.ok) {
      return {
        ok: true,
        summary: r.message || `Clicked ${action.uia_ref}`,
        usedWindowsUia: true,
        usedBackgroundWindow: isBgWindow,
      };
    }
    // Fallback cleanly to clicking the UIA element's fallback_rect if InvokePattern wasn't supported
    if (r?.fallback_rect && r.fallback_rect.width > 0 && r.fallback_rect.height > 0) {
      const cx = Math.round(r.fallback_rect.x + r.fallback_rect.width / 2);
      const cy = Math.round(r.fallback_rect.y + r.fallback_rect.height / 2);
      if (isBgWindow && bgHwnd) {
        const bgClk = await backgroundPointClickOsViaBridge({
          hwnd: bgHwnd,
          x: cx,
          y: cy,
          normalized: false,
          button: "left",
        });
        return {
          ok: Boolean(bgClk?.ok),
          summary: bgClk?.message || `Background clicked fallback rect for ${action.uia_ref}`,
          usedWindowsUia: true,
          usedBackgroundWindow: true,
          needsDriveEscalation: Boolean(bgClk?.needs_drive_mode),
          error: bgClk?.ok ? undefined : bgClk?.message,
        };
      }
      const clk = await driveClickOsViaBridge({
        x: cx,
        y: cy,
        normalized: false,
        button: "left",
        click: true,
        label: action.label,
      });
      return {
        ok: Boolean(clk?.ok),
        summary: clk?.message || `Clicked fallback rect for ${action.uia_ref}`,
        abortedByUser: clk?.aborted_by_user,
        emergencyStopped: clk?.emergency_stopped,
        error: clk?.ok ? undefined : clk?.message,
      };
    }
    return {
      ok: false,
      summary: r?.message || `UIA click failed on ${action.uia_ref}`,
      usedWindowsUia: true,
      usedBackgroundWindow: isBgWindow,
      error: r?.message || "uia_click_failed",
    };
  }

  // 3. Visual clicks (`click`, `double_click`, `triple_click`, `right_click`, `middle_click`)
  //    In Background Window Mode -> Win32 `PostMessageW` (zero mouse hijack!).
  //    In Drive Mode -> Task 10A's 0–2 ms 48×48px Pre-Click ROI Guard!
  if (
    action.action === "click" ||
    action.action === "double_click" ||
    action.action === "triple_click" ||
    action.action === "right_click" ||
    action.action === "middle_click"
  ) {
    const box = parseNormalizedBox2d(
      action.box_2d,
      ctx.frame.screenWidth || 1920,
      ctx.frame.screenHeight || 1080
    );
    if (!box) {
      return { ok: false, summary: "Missing coordinates for click.", error: "missing_coords" };
    }
    const cx = Math.min(999, Math.round(box.cxNorm));
    const cy = Math.min(999, Math.round(box.cyNorm));
    if (isBgWindow && bgHwnd) {
      const bgBtn: "left" | "right" | "double" | "triple" =
        action.action === "right_click"
          ? "right"
          : action.action === "triple_click"
            ? "triple"
            : action.action === "double_click"
              ? "double"
              : "left";
      const bgRes = await backgroundPointClickOsViaBridge({
        hwnd: bgHwnd,
        x: cx,
        y: cy,
        normalized: true,
        button: bgBtn,
      });
      if (!bgRes) {
        return {
          ok: false,
          usedBackgroundWindow: true,
          needsDriveEscalation: true,
          summary: "OS bridge offline for background click.",
          error: "os_bridge_offline",
        };
      }
      return {
        ok: bgRes.ok,
        usedBackgroundWindow: true,
        needsDriveEscalation: Boolean(bgRes.needs_drive_mode),
        summary: bgRes.ok ? `bg_${action.action} (${cx}, ${cy})` : bgRes.message,
        error: bgRes.ok ? undefined : bgRes.message,
      };
    }

    const button =
      action.action === "double_click"
        ? "double"
        : action.action === "triple_click"
          ? "triple"
          : action.action === "right_click"
            ? "right"
            : action.action === "middle_click"
              ? "middle"
              : "left";
    const res = await driveClickOsViaBridge({
      x: cx,
      y: cy,
      normalized: true,
      button,
      click: true,
      label: action.label?.slice(0, 48),
      ...driveGuard,
      ...(typeof ctx.frame.seq === "number" ? { sourceFrameSeq: ctx.frame.seq } : {}),
    });
    if (!res) {
      return { ok: false, summary: "OS bridge offline for click.", error: "os_bridge_offline" };
    }
    if (res.wrong_window) {
      return {
        ok: false,
        wrongWindow: true,
        summary: res.message,
        error: "wrong_window",
      };
    }
    if (res.stale_roi) {
      return {
        ok: false,
        staleRoi: true,
        summary: res.message,
        error: "stale_roi",
      };
    }
    return {
      ok: res.ok,
      summary: res.ok ? `${action.action} (${cx}, ${cy})` : res.message,
      abortedByUser: res.aborted_by_user,
      emergencyStopped: res.emergency_stopped,
      error: res.ok ? undefined : res.message,
    };
  }

  // 4. Drag & Drop (escalates cleanly to Drive Mode when triggered inside Background Window Mode)
  if (action.action === "drag") {
    if (isBgWindow) {
      return {
        ok: false,
        usedBackgroundWindow: true,
        needsDriveEscalation: true,
        summary: "Drag requires Drive Mode — escalating cleanly to screen lane.",
        error: "needs_drive_mode",
      };
    }
    const sw = ctx.frame.screenWidth || 1920;
    const sh = ctx.frame.screenHeight || 1080;
    const startBox = parseNormalizedBox2d(action.box_2d, sw, sh);
    const endBox = parseNormalizedBox2d(action.end_box_2d, sw, sh);
    if (!startBox || !endBox) {
      return { ok: false, summary: "Missing start/end coordinates for drag.", error: "missing_coords" };
    }
    const sx = Math.min(999, Math.round(startBox.cxNorm));
    const sy = Math.min(999, Math.round(startBox.cyNorm));
    const ex = Math.min(999, Math.round(endBox.cxNorm));
    const ey = Math.min(999, Math.round(endBox.cyNorm));
    const res = await driveDragOsViaBridge({
      x1: sx,
      y1: sy,
      x2: ex,
      y2: ey,
      normalized: true,
      label: action.label?.slice(0, 48),
      ...driveGuard,
    });
    if (res?.wrong_window) {
      return {
        ok: false,
        wrongWindow: true,
        summary: res.message,
        error: "wrong_window",
      };
    }
    return {
      ok: Boolean(res?.ok),
      summary: res?.ok
        ? `Dragged (${sx},${sy}) -> (${ex},${ey})`
        : res?.message || "Drag failed",
      abortedByUser: res?.aborted_by_user,
      emergencyStopped: res?.emergency_stopped,
      error: res?.ok ? undefined : res?.message,
    };
  }

  // 5. Paste / Type (Zero-clipboard typing by default! Explicit paste ALWAYS enforces strictTarget
  //    + forbiddenProcesses so Ctrl+V can NEVER leak into OpenCode or an unrelated window!)
  if (action.action === "paste" || action.action === "type") {
    const text = String(action.text ?? "");
    if (isBgWindow && bgHwnd) {
      const bgRes = await backgroundTypeRawOsViaBridge({
        hwnd: bgHwnd,
        text,
        pressEnter: Boolean(action.press_enter),
      });
      return {
        ok: Boolean(bgRes?.ok),
        usedBackgroundWindow: true,
        needsDriveEscalation: Boolean(bgRes?.needs_drive_mode),
        summary: bgRes?.ok
          ? `Background typed ${text.length} chars (cursor untouched)`
          : bgRes?.message || "Background type failed",
        error: bgRes?.ok ? undefined : bgRes?.message,
      };
    }
    // Prefer zero-clipboard Unicode SendInput for normal single-line strings (<= 60 chars) so we
    // never fight over the shared Windows clipboard; reserve clipboard paste for long/multiline text.
    const usePaste =
      text.length > 60 ||
      /[\r\n]/.test(text) ||
      (action.action === "paste" && text.length > 32);
    if (usePaste) {
      const res = await drivePasteOsViaBridge(text, {
        pressEnter: Boolean(action.press_enter),
        restoreClipboard: true,
        ...driveGuard,
      });
      if (res?.wrong_window) {
        return {
          ok: false,
          wrongWindow: true,
          summary: res.message,
          error: "wrong_window",
        };
      }
      return {
        ok: Boolean(res?.ok),
        summary: res?.ok ? `Pasted ${text.length} chars` : res?.message || "Paste failed",
        usedFastPaste: true,
        abortedByUser: res?.aborted_by_user,
        emergencyStopped: res?.emergency_stopped,
        error: res?.ok ? undefined : res?.message,
      };
    }
    const res = await driveTypeOsViaBridge(text, driveGuard);
    if (res?.wrong_window) {
      return {
        ok: false,
        wrongWindow: true,
        summary: res.message,
        error: "wrong_window",
      };
    }
    if (res?.ok && action.press_enter) {
      await driveHotkeyOsViaBridge("Enter", driveGuard);
    }
    return {
      ok: Boolean(res?.ok),
      summary: res?.ok ? `Typed "${text.slice(0, 32)}"` : res?.message || "Type failed",
      abortedByUser: res?.aborted_by_user,
      emergencyStopped: res?.emergency_stopped,
      error: res?.ok ? undefined : res?.message,
    };
  }

  // 6. Hotkey
  if (action.action === "hotkey" && action.combo) {
    if (isBgWindow && bgHwnd) {
      const bgKey = await backgroundKeyOsViaBridge({
        hwnd: bgHwnd,
        key: action.combo,
      });
      return {
        ok: Boolean(bgKey?.ok),
        usedBackgroundWindow: true,
        needsDriveEscalation: Boolean(bgKey?.needs_drive_mode),
        summary: bgKey?.ok
          ? `Background pressed ${action.combo}`
          : bgKey?.message || "Background key failed",
        error: bgKey?.ok ? undefined : bgKey?.message,
      };
    }
    const res = await driveHotkeyOsViaBridge(action.combo, driveGuard);
    if (res?.wrong_window) {
      return {
        ok: false,
        wrongWindow: true,
        summary: res.message,
        error: "wrong_window",
      };
    }
    return {
      ok: Boolean(res?.ok),
      summary: res?.ok ? `Pressed ${action.combo}` : res?.message || "Hotkey failed",
      abortedByUser: res?.aborted_by_user,
      emergencyStopped: res?.emergency_stopped,
      error: res?.ok ? undefined : res?.message,
    };
  }

  // 7. 4-Way Targeted Scroll
  if (action.action === "scroll") {
    const box = parseNormalizedBox2d(
      action.box_2d,
      ctx.frame.screenWidth || 1920,
      ctx.frame.screenHeight || 1080
    );
    const direction =
      action.scroll_direction ?? ((action.delta_y ?? -480) <= 0 ? "down" : "up");
    const magnitude =
      action.scroll_magnitude ?? Math.max(1, Math.min(12, Math.round(Math.abs(action.delta_y ?? 480) / 120)));
    if (isBgWindow && bgHwnd) {
      const deltaY = direction === "up" ? magnitude * 120 : -magnitude * 120;
      const bgScroll = await backgroundScrollOsViaBridge({
        hwnd: bgHwnd,
        x: box ? Math.min(999, Math.round(box.cxNorm)) : 500,
        y: box ? Math.min(999, Math.round(box.cyNorm)) : 500,
        normalized: true,
        deltaY,
      });
      return {
        ok: Boolean(bgScroll?.ok),
        usedBackgroundWindow: true,
        needsDriveEscalation: Boolean(bgScroll?.needs_drive_mode),
        summary: bgScroll?.ok
          ? `Background scrolled ${direction} (${magnitude})`
          : bgScroll?.message || "Background scroll failed",
        error: bgScroll?.ok ? undefined : bgScroll?.message,
      };
    }
    const res = await driveScrollAtOsViaBridge({
      x: box ? Math.min(999, Math.round(box.cxNorm)) : undefined,
      y: box ? Math.min(999, Math.round(box.cyNorm)) : undefined,
      normalized: true,
      direction,
      magnitude,
      ...driveGuard,
    });
    if (res?.wrong_window) {
      return {
        ok: false,
        wrongWindow: true,
        summary: res.message,
        error: "wrong_window",
      };
    }
    return {
      ok: Boolean(res?.ok),
      summary: res?.ok ? `Scrolled ${direction} (${magnitude})` : res?.message || "Scroll failed",
      abortedByUser: res?.aborted_by_user,
      emergencyStopped: res?.emergency_stopped,
      error: res?.ok ? undefined : res?.message,
    };
  }

  // 8. Launch App / Open URL
  if (action.action === "open_url" && action.url) {
    const ext = getChromeExtensionBridge();
    if (ext.isConnected()) {
      try {
        const tab = await ext.openTab(action.url, true);
        // Immediately bring Chrome to foreground (2 ms) so Turn 2 never wastes a turn focusing Chrome!
        await focusOsWindowViaBridge({ title: "Google Chrome" }).catch(() => false);
        return {
          ok: true,
          summary: `Opened ${tab.url} in real Chrome`,
          openedTabId: tab.tabId,
          usedExtensionDom: true,
        };
      } catch {
        // Fall through to native Chrome launcher
      }
    }
    const res = await launchOsAppViaBridge("chrome", action.url);
    return {
      ok: Boolean(res?.ok),
      summary: res?.message || `Opened ${action.url}`,
      error: res?.ok ? undefined : res?.message,
    };
  }

  if (action.action === "launch" && action.app) {
    const res = await launchOsAppViaBridge(action.app);
    return {
      ok: Boolean(res?.ok),
      summary: res?.message || `Launched ${action.app}`,
      error: res?.ok ? undefined : res?.message,
    };
  }

  // 9. Focus / Minimize / Maximize / Restore
  if (action.action === "focus" && action.app) {
    if (isBgWindow) {
      return {
        ok: true,
        usedBackgroundWindow: true,
        summary: `Already bound to background window (${ctx.frame.activeWindow || action.app}) — focus untouched`,
      };
    }
    const ok = await focusOsWindowViaBridge({ title: action.app });
    return { ok, summary: ok ? `Focused ${action.app}` : `Could not focus ${action.app}` };
  }

  if (
    action.action === "minimize" ||
    action.action === "maximize" ||
    action.action === "restore"
  ) {
    const res = await windowActionOsViaBridge({
      action: action.action,
      title: action.app,
      hwnd: action.app ? undefined : ctx.frame.activeHwnd,
    });
    return {
      ok: Boolean(res?.ok),
      summary: res?.ok ? `${action.action} window` : res?.error || `Failed to ${action.action}`,
      error: res?.ok ? undefined : res?.error,
    };
  }

  // 10. Explicit `inspect` / `screenshot_zoom` (5 ms 1440px ROI zoom — Drive Mode only!)
  if (action.action === "screenshot_zoom") {
    if (isBgWindow) {
      return {
        ok: false,
        usedBackgroundWindow: true,
        summary: "Screen ROI zoom is disabled in occluded background window mode.",
        error: "zoom_unavailable_in_bg",
      };
    }
    const box = parseNormalizedBox2d(
      action.box_2d,
      ctx.frame.screenWidth || 1920,
      ctx.frame.screenHeight || 1080
    );
    if (!box) {
      return { ok: false, summary: "Missing zoom box.", error: "missing_zoom_box" };
    }
    const zoom = await defaultCaptureZoom({
      ymin: box.ymin,
      xmin: box.xmin,
      ymax: box.ymax,
      xmax: box.xmax,
      maxWidth: 1440,
    });
    return {
      ok: Boolean(zoom?.ok),
      summary: zoom?.ok ? `Zoomed (${box.xmin},${box.ymin})..(${box.xmax},${box.ymax})` : "Zoom capture failed",
      zoomFrame: zoom,
      error: zoom?.ok ? undefined : "zoom_failed",
    };
  }

  // 11. Smart change-gated `wait`
  if (action.action === "wait") {
    const ms = Math.max(150, Math.min(8000, action.wait_ms ?? 1200));
    if (isOsBridgeWsConnected()) {
      const settled = await waitForOsSettleViaBridge({
        prevHash: ctx.frame.hash,
        minWaitMs: Math.min(80, ms),
        maxWaitMs: ms,
        settleMs: 50,
      }).catch(() => null);
      if (settled?.ok) {
        return { ok: true, summary: `Waited ${settled.waited_ms}ms (changed=${settled.changed})` };
      }
    }
    await new Promise((r) => setTimeout(r, Math.min(350, ms)));
    return { ok: true, summary: `Waited ${Math.min(350, ms)}ms` };
  }

  // 12. Overlay guide draw
  if (action.action === "draw_overlay") {
    const box = parseNormalizedBox2d(
      action.box_2d,
      ctx.frame.screenWidth || 1920,
      ctx.frame.screenHeight || 1080
    );
    const res = await drawOverlayOsViaBridge({
      type: "guide_circle",
      normalized: true,
      x: box ? Math.round(box.cxNorm) : 500,
      y: box ? Math.round(box.cyNorm) : 500,
      radius: 34,
      color: "blue",
      label: action.label,
      durationMs: 6000,
    });
    return { ok: Boolean(res?.ok), summary: action.label || "Drew guide" };
  }

  return { ok: true, summary: action.label || action.action };
}

function padZoomBox(box: {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}): { ymin: number; xmin: number; ymax: number; xmax: number } {
  const cx = Math.round((box.xmin + box.xmax) / 2);
  const cy = Math.round((box.ymin + box.ymax) / 2);
  const halfW = Math.max(150, Math.round((box.xmax - box.xmin) / 2) + 120);
  const halfH = Math.max(120, Math.round((box.ymax - box.ymin) / 2) + 100);
  return {
    ymin: Math.max(0, cy - halfH),
    xmin: Math.max(0, cx - halfW),
    ymax: Math.min(1000, cy + halfH),
    xmax: Math.min(1000, cx + halfW),
  };
}

/**
 * Primary Task 10B Unified `gemini-helium` Streaming Multi-Action Agent.
 */
export async function runHeliumStreamingTask(
  opts: HeliumStreamingTaskOptions
): Promise<HeliumStreamingTaskResult> {
  const startedAt = Date.now();
  const executionMode: "drive" | "background" =
    opts.executionMode === "background" && typeof opts.boundHwnd === "number" && opts.boundHwnd > 0
      ? "background"
      : "drive";
  const isBgWindow = executionMode === "background";
  const boundHwnd = isBgWindow ? opts.boundHwnd! : undefined;

  const taskAbortController = new AbortController();
  const activeTaskId = opts.taskId || `hs_${startedAt}_${Math.random().toString(36).slice(2, 6)}`;
  const onExternalAbort = () => taskAbortController.abort();
  opts.abortSignal?.addEventListener("abort", onExternalAbort, { once: true });
  getHeliumTaskAbortMap().set(activeTaskId, taskAbortController);

  if (!isBgWindow) {
    globalHeliumState.__ricoHeliumStreamingAbort = false;
  }

  const shouldAbort = () =>
    Boolean(
      taskAbortController.signal.aborted ||
        opts.abortSignal?.aborted ||
        (!isBgWindow && globalHeliumState.__ricoHeliumStreamingAbort) ||
        opts.shouldAbort?.()
    );

  // Protect OpenCode (and unrelated dev shells) from accidental background typing/pasting
  // whenever the user's goal is NOT explicitly about OpenCode!
  const goalTargetsOpenCode = /\bopen\s*code\b/i.test(opts.goal);
  const forbiddenProcesses = goalTargetsOpenCode ? [] : ["opencode"];

  const cleanupTaskAbort = () => {
    opts.abortSignal?.removeEventListener("abort", onExternalAbort);
    const map = getHeliumTaskAbortMap();
    if (map.get(activeTaskId) === taskAbortController) {
      map.delete(activeTaskId);
    }
  };

  const isCustomDriver = Boolean(opts.streamTurn);
  const apiKey = opts.apiKey || getConfiguredGeminiApiKey();
  if (!apiKey && !isCustomDriver) {
    cleanupTaskAbort();
    return {
      ok: false,
      status: "error",
      engine: "gemini-helium-streaming",
      executionMode,
      boundHwnd,
      modelUsed: HELIUM_STREAMING_MODEL,
      escalatedToDeep: false,
      strategistUsed: false,
      sidekickChecksRun: 0,
      earlyDoneTriggered: false,
      zoomRecoveries: 0,
      roiAborts: 0,
      traceId: opts.taskId || `hs_no_key_${startedAt}`,
      traceUrl: "",
      summary: "GEMINI_API_KEY is required to run Gemini Helium Streaming.",
      steps: [],
      totalMs: Date.now() - startedAt,
    };
  }

  const recorder = new FlightRecorderSession({
    taskId: opts.taskId,
    goal: opts.goal,
    primaryModel: HELIUM_STREAMING_MODEL,
    deepModel: ASYNC_STRATEGIST_MODEL,
    deepMode: Boolean(opts.deepMode),
    disabled: opts.disableFlightRecorder,
  });
  const traceUrl = `/api/desktop/live/traces?taskId=${encodeURIComponent(recorder.taskId)}&format=html`;

  const maxSteps = Math.max(1, computeStepBudget(opts.goal, opts.maxSteps));
  const captureFn =
    opts.captureScreen ??
    (isBgWindow && boundHwnd
      ? () => defaultCaptureBackgroundWindow(boundHwnd, opts.windowTitle)
      : defaultCaptureRingScreen);
  const captureZoomFn = opts.captureZoom ?? defaultCaptureZoom;
  const executeFn = opts.executeAction ?? executeHeliumStreamAction;
  const streamFn = opts.streamTurn ?? streamHeliumCommandLines;

  // Warm persistent Rust WS + clear any stale emergency-stop flag on brand-new user task start!
  if (!opts.executeAction) {
    await ensureOsBridgeWsConnected(180).catch(() => false);
    await resumeOsEngineViaBridge().catch(() => {});
    if (!isBgWindow && process.env.RICO_DISABLE_EXT_BRIDGE_AUTOSTART !== "1") {
      void getChromeExtensionBridge().ensureStarted().catch(() => false);
    }
  }

  const [appNotes, taughtSkills] = await Promise.all([
    getRelevantAppNotesForContext(opts.goal, opts.windowTitle).catch(() => []),
    getRelevantTaughtSkillsForContext(opts.goal, opts.windowTitle).catch(() => []),
  ]);
  const appNotesBlock = appNotes
    .map((n) => `- [${n.app}] ${n.instructions}`)
    .join("\n");
  const taughtSkillsBlock = taughtSkills
    .map((s) => `- [${s.app}] ${s.title}: ${s.instructions}`)
    .join("\n");

  const systemPrompt = buildHeliumStreamingSystemPrompt({
    guideMode: opts.guideMode,
    executionMode,
    boundWindowTitle: opts.windowTitle,
    appNotesBlock,
    taughtSkillsBlock,
  });

  // Initial capture: PrintWindow (for `bg_window`) or Task 10A 1024px JPEG DXGI ring (for `screen`)
  let currentFrame = await captureFn(true);
  if (!currentFrame.ok || !currentFrame.base64) {
    cleanupTaskAbort();
    const errMsg = currentFrame.error || "Failed to capture initial desktop frame.";
    await recorder.finish("error", errMsg);
    return {
      ok: false,
      status: isBgWindow ? "needs_drive_escalation" : "error",
      engine: "gemini-helium-streaming",
      executionMode,
      boundHwnd,
      modelUsed: HELIUM_STREAMING_MODEL,
      escalatedToDeep: false,
      strategistUsed: false,
      sidekickChecksRun: 0,
      earlyDoneTriggered: false,
      zoomRecoveries: 0,
      roiAborts: 0,
      traceId: recorder.taskId,
      traceUrl,
      summary: errMsg,
      steps: [],
      totalMs: Date.now() - startedAt,
    };
  }

  // Layer 4: Start Async `gemini-4-neon` Strategist at t = 0 in background (ZERO click blocking!)
  const strategist = new AsyncStrategistSession();
  const launchStrategist =
    !opts.disableStrategist && shouldLaunchAsyncStrategist(opts.goal, opts.deepMode);
  if (launchStrategist) {
    strategist.start({
      goal: opts.goal,
      frameBase64: currentFrame.base64,
      frameMimeType: currentFrame.mimeType,
      activeWindow: currentFrame.activeWindow,
      appNotes: appNotesBlock || undefined,
      apiKey: apiKey ?? undefined,
      customRunner: opts.strategistRunner,
    });
  }

  const ledger = new LongTaskProgressLedger(opts.goal);
  const history: HeliumConversationTurn[] = [];
  const steps: VisualLoopStep[] = [];
  const notesMemory: string[] = [];
  let strategistBriefInjected: StrategistBrief | null = null;
  let lastSeenSteeringCount = 0;
  let lastInjectedArtifactTs = getUnifiedLiveBrain().getLatestArtifact()?.ts ?? 0;
  let totalActionsExecuted = 0;
  let firstActionMs: number | undefined;
  let sidekickChecksRun = 0;
  let earlyDoneTriggered = false;
  let zoomRecoveries = 0;
  let roiAborts = 0;
  let consecutiveNoChange = 0;
  let consecutiveWrongWindow = 0;
  let consecutiveTurnErrors = 0;
  let lockedTargetHwnd: number | undefined = boundHwnd;
  let lockedTargetTitle: string | undefined =
    opts.windowTitle && !(!goalTargetsOpenCode && /\bopencode\b/i.test(opts.windowTitle))
      ? opts.windowTitle
      : undefined;
  let boundTabId: number | undefined;
  let lastVerifyPageSig = "";
  let consecutiveFailedSubmits = 0;
  let pendingZoomFrame: {
    base64: string;
    box: { ymin: number; xmin: number; ymax: number; xmax: number };
    reason: string;
  } | null = null;
  let pendingSidekickAlert = "";
  let modelUsed = HELIUM_STREAMING_MODEL;

  const isSingleStepGoal = isSimpleSingleStepGoal(opts.goal);

  const finishAndRemember = async (
    status: HeliumStreamingTaskResult["status"],
    summary: string,
    extra?: { safetyReason?: string }
  ): Promise<HeliumStreamingTaskResult> => {
    cleanupTaskAbort();
    strategist.abort();
    const recorderStatus = status === "needs_drive_escalation" ? "stopped" : status;
    await recorder.finish(recorderStatus, summary);
    recordRecentTaskMemory({
      taskId: recorder.taskId,
      goal: opts.goal,
      windowTitle: currentFrame.activeWindow,
      windowHwnd: currentFrame.activeHwnd,
      status,
      summary,
      updatedAt: Date.now(),
    });
    const totalMs = Date.now() - startedAt;
    return {
      ok: status === "completed",
      status,
      engine: "gemini-helium-streaming",
      executionMode,
      boundHwnd,
      modelUsed,
      escalatedToDeep: Boolean(strategistBriefInjected),
      strategistUsed: Boolean(strategistBriefInjected),
      strategistLatencyMs: strategistBriefInjected?.latencyMs,
      sidekickChecksRun,
      earlyDoneTriggered,
      zoomRecoveries,
      roiAborts,
      firstActionMs,
      traceId: recorder.taskId,
      traceUrl,
      summary,
      safetyReason: extra?.safetyReason,
      steps,
      totalMs,
      totalStepsExecuted: steps.length,
      totalActionsExecuted,
      avgMsPerAction:
        totalActionsExecuted > 0 ? Math.round(totalMs / totalActionsExecuted) : undefined,
    };
  };

  for (let turn = 1; turn <= maxSteps; turn++) {
    const turnStart = Date.now();
    if (shouldAbort()) {
      return finishAndRemember("stopped", "Stopped by user.");
    }

    if (!opts.executeAction) {
      const health = await getOsBridgeHealth().catch(() => null);
      if (health?.emergencyStopped) {
        return finishAndRemember("stopped", "Emergency stop (Esc Esc) triggered.");
      }
    }

    // Update bound target window automatically once a valid non-OpenCode/non-Rico target window is active
    if (
      !isBgWindow &&
      currentFrame.activeHwnd &&
      currentFrame.activeWindow &&
      !/rico\s+(?:live\s+pill|screen\s+overlay)/i.test(currentFrame.activeWindow) &&
      (goalTargetsOpenCode || !/\bopencode\b/i.test(currentFrame.activeWindow))
    ) {
      if (!lockedTargetHwnd) {
        lockedTargetHwnd = currentFrame.activeHwnd;
        lockedTargetTitle = currentFrame.activeWindow;
      }
    }

    // Gather pre-attached hybrid controls (Chrome `@eN` DOM, Windows UIA `#N`, Window Geometry) in parallel!
    const needsWindowList =
      turn === 1 || /\b(window|left|right|behind|switch|close\s+the\s+app|minimize|maximize)\b/i.test(opts.goal);
    const targetUiaHwnd = boundHwnd ?? currentFrame.activeHwnd;
    const [openWindows, chromeDom, windowsUia] = await Promise.all([
      opts.getOpenWindows
        ? opts.getOpenWindows().catch(() => [])
        : !opts.executeAction && !isBgWindow && needsWindowList
          ? listOsWindowsViaBridge().catch(() => [])
          : Promise.resolve([]),
      isBgWindow
        ? Promise.resolve(null)
        : opts.getChromeDom
          ? opts.getChromeDom().catch(() => null)
          : (async () => {
              const ext = getChromeExtensionBridge();
              if (!ext.isConnected()) return null;
              if (
                currentFrame.activeWindow &&
                !/\b(chrome|edge|brave|arc|opera|vivaldi|chromium)\b/i.test(currentFrame.activeWindow)
              ) {
                return null;
              }
              return ext.snapshotDom(boundTabId).catch(() => null);
            })(),
      opts.getWindowsUia
        ? opts.getWindowsUia(targetUiaHwnd).catch(() => null)
        : !opts.executeAction &&
            targetUiaHwnd &&
            (isBgWindow ||
              !isChromiumWindow({
                hwnd: targetUiaHwnd,
                title: currentFrame.activeWindow || "",
                process_name: "",
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                is_foreground: true,
              }))
          ? readOsUiaTreeViaBridge({ hwnd: targetUiaHwnd, maxElements: 60 }).catch(() => null)
          : Promise.resolve(null),
    ]);

    // Consume newly ready Async Strategist Brief (ZERO click blocking!)
    const freshBrief = strategist.consumeBriefIfNew();
    if (freshBrief) {
      strategistBriefInjected = freshBrief;
      opts.onNote?.(`Async Strategist (${freshBrief.model}) ready in ${freshBrief.latencyMs}ms.`);
    }

    // Consume mid-task user steering notes & parallel background artifacts
    const steeringAll = opts.getSteeringNotes?.() ?? [];
    const newSteering = steeringAll.slice(lastSeenSteeringCount);
    if (newSteering.length > 0) {
      lastSeenSteeringCount = steeringAll.length;
    }
    const latestArtifact = getUnifiedLiveBrain().getLatestArtifact();
    let newArtifactBlock = "";
    if (latestArtifact && latestArtifact.ts > lastInjectedArtifactTs) {
      lastInjectedArtifactTs = latestArtifact.ts;
      newArtifactBlock = `NEW BACKGROUND RESEARCH:\n- ${latestArtifact.title}: ${latestArtifact.content.slice(0, 700)}`;
    } else if (turn === 1 && latestArtifact) {
      newArtifactBlock = `BACKGROUND RESEARCH READY:\n- ${latestArtifact.title}: ${latestArtifact.content.slice(0, 700)}`;
    }

    // Build compact high-signal turn context
    const contextSections: string[] = [
      `GOAL: ${opts.goal}`,
      `TURN: ${turn}/${maxSteps} | ACTIONS_SO_FAR: ${totalActionsExecuted} | RESOLUTION: ${currentFrame.screenWidth}x${currentFrame.screenHeight}`,
      currentFrame.activeWindow ? `ACTIVE WINDOW: ${currentFrame.activeWindow}` : "",
    ];

    if (opts.cursorPoint && /\b(this|here|that|under|pointer|cursor)\b/i.test(opts.goal)) {
      contextSections.push(
        `HOVER POINTER: (${Math.round(opts.cursorPoint.x)}, ${Math.round(opts.cursorPoint.y)}) in 0..1000`
      );
    }

    const recentTasks = getRecentTaskMemory();
    if (
      turn === 1 &&
      recentTasks.length > 0 &&
      /\b(go\s+back\s+to\s+that|previous|last\s+task|is\s+it\s+finished|that\s+window)\b/i.test(
        opts.goal
      )
    ) {
      contextSections.push(
        "RECENT TASKS (newest first):\n" +
          recentTasks
            .slice(0, 4)
            .map((r) => `- "${r.goal}" [${r.windowTitle || "Desktop"}] -> ${r.status}: ${r.summary.slice(0, 80)}`)
            .join("\n")
      );
    }

    if (openWindows.length > 0) {
      contextSections.push(formatWindowGeometryForPrompt(openWindows));
    }

    if (chromeDom) {
      if (chromeDom.pageText?.trim()) {
        const headingLine = chromeDom.headings?.length
          ? `HEADINGS: ${chromeDom.headings.slice(0, 8).join(" | ")}\n`
          : "";
        contextSections.push(
          `CHROME PAGE TEXT (${chromeDom.url || "active tab"}):\n${headingLine}${chromeDom.pageText.slice(0, 4500)}`
        );
      }
      if (chromeDom.elements?.length) {
        contextSections.push(formatHybridDomForPrompt(chromeDom, 48));
      }
    }

    if (windowsUia && windowsUia.ok && windowsUia.elements?.length) {
      contextSections.push(
        formatWindowsUiaForPrompt(
          windowsUia,
          currentFrame.screenWidth || 1920,
          currentFrame.screenHeight || 1080,
          undefined,
          42
        )
      );
    }

    if (strategistBriefInjected) {
      contextSections.push(
        `[ASYNC STRATEGIST BRIEF (${strategistBriefInjected.model}, ${strategistBriefInjected.latencyMs}ms)]:\n${strategistBriefInjected.brief}`
      );
    }

    if (newSteering.length > 0) {
      contextSections.push(
        `USER MID-TASK STEERING (APPLY IMMEDIATELY — keep what is already right, fix only this): ${newSteering.join(" | ")}`
      );
    }

    if (newArtifactBlock) {
      contextSections.push(newArtifactBlock);
    }

    if (notesMemory.length > 0) {
      contextSections.push(`SELF-MEMORY NOTES:\n${notesMemory.slice(-6).map((n) => `- ${n}`).join("\n")}`);
    }

    if (turn > 1) {
      contextSections.push(ledger.formatForPrompt());
    }

    if (pendingSidekickAlert) {
      contextSections.push(pendingSidekickAlert);
      pendingSidekickAlert = "";
    }

    const activeZoom = pendingZoomFrame;
    pendingZoomFrame = null;
    if (activeZoom) {
      contextSections.push(
        `1-MISS AUTO-ZOOM RECOVERY (${activeZoom.reason}): Image #2 is a razor-sharp 1440px crop of full-screen region [ymin=${activeZoom.box.ymin}, xmin=${activeZoom.box.xmin}, ymax=${activeZoom.box.ymax}, xmax=${activeZoom.box.xmax}]. Still output FULL-SCREEN 0..1000 coordinates (inside that box) or an exact @eN/#N ref!`
      );
    }

    const userContext = contextSections.filter(Boolean).join("\n\n");
    const turnThinking: "MINIMAL" | "LOW" =
      activeZoom ||
      consecutiveNoChange >= 1 ||
      consecutiveFailedSubmits >= 1 ||
      opts.thinkingLevel === "low"
        ? "LOW"
        : "MINIMAL";
    const turnMediaRes =
      activeZoom || consecutiveFailedSubmits >= 1
        ? "MEDIA_RESOLUTION_HIGH"
        : "MEDIA_RESOLUTION_MEDIUM";

    // Stream `gemini-helium` commands line-by-line & execute Action 1 the exact ms `\n` arrives!
    const modelStart = Date.now();
    const recordedActions: FlightRecorderActionEntry[] = [];
    const executedCmdRawLines: string[] = [];
    let streamDoneSummary: string | null = null;
    let blockedSafetyReason: string | null = null;
    let needsDriveEscalationReason: string | null = null;
    let stoppedReason: string | null = null;
    let turnHadError = false;
    let turnHadWrongWindow = false;
    let wrongWindowMessage = "";
    let turnHadRoiAbort = false;
    let usedExtensionDom = false;
    let usedFastPaste = false;
    let usedZoomThisTurn = Boolean(activeZoom);
    let lastVisualClickBox: { ymin: number; xmin: number; ymax: number; xmax: number } | null = null;
    let explicitZoomResult: HeliumScreenFrame | null = null;
    let firstLineArrivalMs = 0;
    let actionMsTotal = 0;
    let batchCount = 0;
    const MAX_ACTIONS_PER_TURN = 12;

    const gen = streamFn({
      systemPrompt,
      userContext,
      frameBase64: currentFrame.base64,
      frameMimeType: currentFrame.mimeType,
      zoomFrameBase64: activeZoom?.base64,
      history,
      thinkingLevel: turnThinking,
      mediaResolution: turnMediaRes,
      apiKey: apiKey ?? undefined,
      shouldAbort,
      abortSignal: taskAbortController.signal,
    });

    let streamMeta: {
      ok: boolean;
      provider: string;
      linesYielded: number;
      ttftMs: number;
      totalMs: number;
      rawLines: string[];
    } = {
      ok: false,
      provider: HELIUM_STREAMING_MODEL,
      linesYielded: 0,
      ttftMs: 0,
      totalMs: 0,
      rawLines: [],
    };

    try {
      while (true) {
        const next = await gen.next();
        if (next.done) {
          streamMeta = next.value;
          break;
        }
        const cmd = next.value;
        if (!firstLineArrivalMs) {
          firstLineArrivalMs = Date.now() - modelStart;
        }
        const act = cmd.action;

        // Pure state-tracking commands (`note`, `subtask`) execute in 0 ms without counting against batch cap
        if (act.action === "note" && act.text) {
          notesMemory.push(act.text);
          opts.onNote?.(act.text);
          executedCmdRawLines.push(cmd.raw);
          continue;
        }
        if (act.action === "subtask") {
          executedCmdRawLines.push(cmd.raw);
          continue;
        }

        if (act.action === "done") {
          streamDoneSummary = act.summary || act.label || "Completed task.";
          executedCmdRawLines.push(cmd.raw);
          break;
        }

        if (batchCount >= MAX_ACTIONS_PER_TURN) {
          break;
        }
        if (shouldAbort()) {
          stoppedReason = "Stopped by user.";
          break;
        }

        batchCount += 1;
        const actT0 = Date.now();
        if (firstActionMs === undefined) {
          firstActionMs = actT0 - startedAt;
        }
        const outcome = await executeFn(act, {
          goal: opts.goal,
          frame: currentFrame,
          executionMode,
          boundHwnd,
          boundTabId,
          lockedTargetHwnd,
          lockedTargetTitle,
          forbiddenProcesses,
          shouldAbort,
        });
        const actDur = Date.now() - actT0;
        actionMsTotal += actDur;
        totalActionsExecuted += 1;
        executedCmdRawLines.push(cmd.raw);

        if (typeof outcome.openedTabId === "number") {
          boundTabId = outcome.openedTabId;
          // Clear previous locked HWND so next turn binds cleanly to the newly opened Chrome window
          lockedTargetHwnd = undefined;
          lockedTargetTitle = "Google Chrome";
        } else if (act.action === "launch" || act.action === "focus") {
          // Intentionally switched apps -> update target window lock on next capture
          lockedTargetHwnd = undefined;
          lockedTargetTitle = act.app || undefined;
        }
        if (outcome.usedExtensionDom) usedExtensionDom = true;
        if (outcome.usedFastPaste) usedFastPaste = true;

        const parsedBox = parseNormalizedBox2d(
          act.box_2d,
          currentFrame.screenWidth || 1920,
          currentFrame.screenHeight || 1080
        );
        if (
          parsedBox &&
          !act.ref &&
          !act.uia_ref &&
          (act.action === "click" ||
            act.action === "double_click" ||
            act.action === "triple_click" ||
            act.action === "right_click" ||
            act.action === "middle_click")
        ) {
          lastVisualClickBox = {
            ymin: parsedBox.ymin,
            xmin: parsedBox.xmin,
            ymax: parsedBox.ymax,
            xmax: parsedBox.xmax,
          };
        }

        recordedActions.push({
          callId: `t${turn}_a${batchCount}`,
          name: act.action,
          args: {
            raw: cmd.raw,
            ...(act.ref ? { ref: act.ref } : {}),
            ...(act.uia_ref ? { uia_ref: act.uia_ref } : {}),
            ...(act.text ? { text: act.text } : {}),
            ...(act.combo ? { combo: act.combo } : {}),
          },
          intent: act.label,
          x: parsedBox ? Math.round(parsedBox.cxNorm) : undefined,
          y: parsedBox ? Math.round(parsedBox.cyNorm) : undefined,
          ok: outcome.ok,
          durationMs: actDur,
          resultSummary: outcome.summary,
          error: outcome.error,
          blockedBySafety: outcome.blockedBySafety,
          safetyReason: outcome.safetyReason,
        });

        if (outcome.blockedBySafety) {
          blockedSafetyReason = outcome.safetyReason || outcome.summary;
          break;
        }
        if (outcome.needsDriveEscalation) {
          needsDriveEscalationReason = outcome.summary || "Action requires Drive Mode.";
          break;
        }
        if (outcome.emergencyStopped || outcome.abortedByUser) {
          stoppedReason = outcome.emergencyStopped
            ? "Emergency stop (Esc Esc) triggered."
            : "Paused — you took control of the mouse/keyboard.";
          break;
        }
        if (outcome.wrongWindow) {
          turnHadWrongWindow = true;
          wrongWindowMessage = outcome.summary || "Target window is not in foreground.";
          turnHadError = true;
          break;
        }
        if (outcome.staleRoi) {
          roiAborts += 1;
          turnHadRoiAbort = true;
          turnHadError = true;
          break;
        }
        if (outcome.zoomFrame?.ok) {
          explicitZoomResult = outcome.zoomFrame;
          usedZoomThisTurn = true;
          break;
        }
        if (!outcome.ok) {
          turnHadError = true;
          break;
        }

        // Stop batching immediately after navigation/app-switch/wait so we inspect the new screen
        if (
          act.action === "open_url" ||
          act.action === "launch" ||
          act.action === "wait" ||
          act.action === "screenshot_zoom"
        ) {
          break;
        }
      }
    } finally {
      // Ensure generator cleans up promptly if we broke early (e.g. done / roi abort)
      await gen.return(streamMeta).catch(() => {});
    }

    if (streamMeta.provider && streamMeta.provider !== "none") {
      modelUsed = streamMeta.provider;
    }
    const modelMs = firstLineArrivalMs || streamMeta.ttftMs || Date.now() - modelStart;

    // Record compact turn into bounded 2-frame sliding history
    history.push({
      role: "user",
      parts: [
        { text: `TURN ${turn} (${currentFrame.activeWindow || "Desktop"})` },
        {
          inline_data: {
            mime_type: currentFrame.mimeType,
            data: currentFrame.base64,
          },
        },
      ],
    });
    history.push({
      role: "model",
      parts: [
        {
          text:
            executedCmdRawLines.length > 0
              ? executedCmdRawLines.join("\n")
              : "(no executable actions)",
        },
      ],
    });

    // Save Flight Recorder turn asynchronously so disk I/O never stalls the next turn
    void recorder
      .recordTurn(
        {
          turn,
          timestamp: new Date().toISOString(),
          interactionId: null,
          model: modelUsed,
          thinkingLevel: turnThinking.toLowerCase(),
          escalatedToDeep: Boolean(strategistBriefInjected) || undefined,
          captureMs: currentFrame.captureMs,
          modelMs,
          actionMs: actionMsTotal,
          totalTurnMs: Date.now() - turnStart,
          screenWidth: currentFrame.screenWidth,
          screenHeight: currentFrame.screenHeight,
          activeWindow: currentFrame.activeWindow,
          steeringNotes: newSteering.length ? newSteering : undefined,
          actions: recordedActions,
          modelText: streamDoneSummary || executedCmdRawLines.join(" ; "),
        },
        { base64: currentFrame.base64, mimeType: currentFrame.mimeType }
      )
      .catch(() => {});

    if (blockedSafetyReason) {
      return finishAndRemember("blocked_safety", blockedSafetyReason, {
        safetyReason: blockedSafetyReason,
      });
    }
    if (needsDriveEscalationReason) {
      return finishAndRemember("needs_drive_escalation", needsDriveEscalationReason);
    }
    if (stoppedReason || shouldAbort()) {
      return finishAndRemember("stopped", stoppedReason || "Stopped by user.");
    }

    if (turnHadWrongWindow) {
      consecutiveWrongWindow += 1;
      if (consecutiveWrongWindow >= 2) {
        return finishAndRemember(
          "stopped",
          `Paused — ${wrongWindowMessage || "another app is in front, so Rico did not type into it."}`
        );
      }
      pendingSidekickAlert =
        `WRONG FOREGROUND WINDOW GUARD: ${wrongWindowMessage}. NEVER type or paste into OpenCode or an unrelated app! Focus your target app/window first (or wait for the user).`;
    } else {
      consecutiveWrongWindow = 0;
    }

    if (turnHadError || (!streamMeta.ok && recordedActions.length === 0)) {
      consecutiveTurnErrors += 1;
      if (consecutiveTurnErrors >= 4) {
        const lastErr = recordedActions[recordedActions.length - 1]?.error || "repeated action failures";
        return finishAndRemember(
          "error",
          `Stopped after ${consecutiveTurnErrors} consecutive errors (${lastErr}) instead of retrying endlessly.`
        );
      }
    } else {
      consecutiveTurnErrors = 0;
    }

    // Handle model's explicit `done` (with hard anti-premature-done guard so games/multi-step
    // workflows NEVER quit right after opening a page or saying "ready to play"!)
    if (streamDoneSummary !== null) {
      const isPlayOrBuildGoal =
        /\b(play|solve|beat|win|password\s+game|captcha|recaptcha|not\s+a\s+robot|2048|wordle|chess|ludo|create|design|build|make\s+a|write|compose|fill\s+out|apply)\b/i.test(
          opts.goal
        );
      const isPassiveOpenOnlySummary =
        /\b(ready\s+to\s+play|loaded\s+and\s+ready|input\s+box\s+focused|is\s+now\s+open|opened\s+.+\s+and\s+(?:started|loaded|ready)|now\s+loaded|waiting\s+for\s+you)\b/i.test(
          streamDoneSummary
        );
      const hasInteractiveActions = steps.some(
        (s) => s.action !== "open_url" && s.action !== "launch" && s.action !== "wait"
      ) || recordedActions.some(
        (a) => a.name !== "open_url" && a.name !== "launch" && a.name !== "wait"
      );

      if (
        isPlayOrBuildGoal &&
        turn < maxSteps &&
        (totalActionsExecuted === 0 || !hasInteractiveActions || isPassiveOpenOnlySummary)
      ) {
        pendingSidekickAlert =
          `DO NOT STOP YET: You emitted done ("${streamDoneSummary.slice(0, 80)}") before completing the goal! You only opened/focused the page. Now ACTUALLY EXECUTE / PLAY / SOLVE the next steps right on screen!`;
        streamDoneSummary = null;
      }
    }

    if (streamDoneSummary !== null) {
      const loopStep: VisualLoopStep = {
        step: turn,
        action: recordedActions[0]?.name || "done",
        label: streamDoneSummary,
        reason: streamDoneSummary,
        verifiedChanged: true,
        latencyMs: Date.now() - turnStart,
        ok: true,
        actionsExecuted: recordedActions.length,
        usedExtensionDom,
        usedFastPaste,
        usedZoom: usedZoomThisTurn,
      };
      steps.push(loopStep);
      opts.onStep?.(loopStep);
      return finishAndRemember("completed", streamDoneSummary);
    }

    // Native DXGI change-gated settle (for screen lane) or tiny yield (for occluded background PrintWindow)
    if (!opts.executeAction && recordedActions.length > 0) {
      if (isBgWindow) {
        await new Promise((r) => setTimeout(r, 40));
      } else if (isOsBridgeWsConnected()) {
        const hadNav = recordedActions.some(
          (a) => a.name === "open_url" || a.name === "launch"
        );
        await waitForOsSettleViaBridge({
          prevHash: currentFrame.hash,
          minWaitMs: hadNav ? 25 : 10,
          maxWaitMs: hadNav ? 450 : 85,
          settleMs: 20,
        }).catch(() => null);
      }
    }

    // Capture fresh frame from the continuous 1024px JPEG DXGI ring
    const nextFrame = await captureFn(true);
    const screenChanged =
      !nextFrame.ok ||
      !currentFrame.hash ||
      !nextFrame.hash ||
      nextFrame.hash !== currentFrame.hash;

    const actionLabels = recordedActions.map((a) => a.intent || a.name).join(" → ");
    const stepOk = !turnHadError && (screenChanged || recordedActions.length === 0);

    ledger.recordStep(
      {
        step: turn,
        action: recordedActions[0]?.name || "observe",
        label: actionLabels || "observe",
        verifiedChanged: screenChanged,
      },
      recordedActions.length
    );
    const loopStep: VisualLoopStep = {
      step: turn,
      action: recordedActions[0]?.name || "act",
      label: actionLabels || "Step",
      reason: executedCmdRawLines[0] || "",
      verifiedChanged: screenChanged,
      latencyMs: Date.now() - turnStart,
      ok: stepOk,
      actionsExecuted: recordedActions.length,
      usedExtensionDom,
      usedFastPaste,
      usedZoom: usedZoomThisTurn,
    };
    steps.push(loopStep);
    opts.onStep?.(loopStep);

    // Layer 2: `gemini-decision-2` 150 ms Parallel Sidekick (NEVER the driver!)
    // - On single-step goals (or when guardrails are active), await synchronously (~150 ms) so
    //   `early_done` skips a wasted 2s–4s final "Done!" turn or safety blocks before next turn.
    // - On multi-step goals (guardrails off), run strictly in PARALLEL with zero serial wait so
    //   Turn N+1's `gemini-helium` stream starts immediately while `gemini-decision-2` checks
    //   `is_loading` / `needs_replan` concurrently!
    if (!opts.disableSidekick && nextFrame.ok && nextFrame.base64) {
      sidekickChecksRun += 1;
      const sidekickPromise = runParallelSidekickChecks({
        goal: opts.goal,
        frameBase64: nextFrame.base64,
        frameMimeType: nextFrame.mimeType,
        activeWindow: nextFrame.activeWindow,
        lastActionSummary: actionLabels,
        actionsExecuted: totalActionsExecuted,
        allowEarlyDone: isSingleStepGoal,
        decisionRunner: opts.decisionRunner,
        apiKey: apiKey ?? undefined,
      });

      if (isSingleStepGoal || LIVE_GUARDRAILS_ENABLED) {
        const sidekickVerdict: SidekickVerdict = await sidekickPromise;
        if (sidekickVerdict.safetyBlocked) {
          return finishAndRemember(
            "blocked_safety",
            sidekickVerdict.safetyReason || "Blocked by semantic safety sidekick.",
            { safetyReason: sidekickVerdict.safetyReason }
          );
        }
        if (sidekickVerdict.earlyDone && isSingleStepGoal) {
          earlyDoneTriggered = true;
          return finishAndRemember(
            "completed",
            `Completed: ${actionLabels || opts.goal}`
          );
        }
        if (sidekickVerdict.isLoading && !opts.executeAction) {
          if (isBgWindow) {
            await new Promise((r) => setTimeout(r, 120));
          } else if (isOsBridgeWsConnected()) {
            await waitForOsSettleViaBridge({
              prevHash: nextFrame.hash,
              minWaitMs: 120,
              maxWaitMs: 1800,
              settleMs: 120,
            }).catch(() => null);
          }
        }
        if (sidekickVerdict.needsReplan) {
          pendingSidekickAlert =
            "[SIDEKICK ALERT: An unexpected popup, modal, or dialog is visible on screen — handle or dismiss it before continuing!]";
        }
      } else {
        // Truly parallel non-blocking sidekick on multi-step goals -> 0 ms added to critical path!
        void sidekickPromise.then((v) => {
          if (v.needsReplan) {
            pendingSidekickAlert =
              "[SIDEKICK ALERT: An unexpected popup, modal, or dialog is visible on screen — handle or dismiss it before continuing!]";
          } else if (v.isLoading) {
            pendingSidekickAlert =
              "[SIDEKICK ALERT: Page/app appears to be loading — wait briefly if elements haven't rendered yet.]";
          }
        });
      }
    }

    // Detect whether a Verify / Submit / Check click actually advanced the level/page!
    const currentPageSig = chromeDom
      ? `${chromeDom.url}|${(chromeDom.headings || []).join(",")}|${(chromeDom.pageText || "").slice(0, 140)}`
      : `${currentFrame.activeWindow || ""}|${currentFrame.hash}`;
    const didClickSubmitOrVerify = recordedActions.some((a) =>
      /\b(verify|submit|check|continue|next|confirm|skip)\b/i.test(
        `${a.intent || ""} ${String(a.args?.raw || "")}`
      )
    );
    const didOnlyWait =
      recordedActions.length > 0 && recordedActions.every((a) => a.name === "wait");

    if (didClickSubmitOrVerify) {
      // Check post-click Chrome DOM quickly (~8 ms) to see if the level/page ACTUALLY changed!
      const extNow = getChromeExtensionBridge();
      const postDom =
        !isBgWindow && extNow.isConnected()
          ? await extNow.snapshotDom().catch(() => null)
          : null;
      const postPageSig = postDom
        ? `${postDom.url}|${(postDom.headings || []).join(",")}|${(postDom.pageText || "").slice(0, 140)}`
        : `${nextFrame.activeWindow || ""}|${nextFrame.hash}`;

      if (postPageSig === currentPageSig || postPageSig === lastVerifyPageSig) {
        consecutiveFailedSubmits += 1;
        lastVerifyPageSig = postPageSig;
        pendingSidekickAlert =
          `[VERIFY FAILED (attempt #${consecutiveFailedSubmits}) — STILL ON THE EXACT SAME LEVEL/PUZZLE!]: Clicking Verify/Submit did NOT advance the page — your current puzzle answer is STILL WRONG! DO NOT click Verify again yet! Inspect EVERY tile, rotated corner, missed square, or broken rule carefully at HIGH resolution and FIX the wrong ones FIRST!`;
      } else {
        // Level/page advanced! Reset straight back to 1.0s Turbo speed!
        consecutiveFailedSubmits = 0;
        lastVerifyPageSig = "";
      }
    } else if (didOnlyWait) {
      consecutiveFailedSubmits = Math.max(1, consecutiveFailedSubmits);
      pendingSidekickAlert =
        "[DO NOT EMIT STANDALONE wait]: Rico already settles animations automatically! Take concrete click/type actions right now.";
    } else if (recordedActions.length > 0 && !didClickSubmitOrVerify) {
      // We just applied a high-res fix turn -> drop back to 1.2s Turbo speed for the next turn!
      consecutiveFailedSubmits = 0;
    } else if (lastVerifyPageSig && currentPageSig !== lastVerifyPageSig) {
      // Page/level moved on -> reset completely!
      consecutiveFailedSubmits = 0;
      lastVerifyPageSig = "";
    }

    // 1-Miss Auto-Zoom Escalation: on the VERY FIRST missed click or ROI abort, immediately
    // grab a crisp 1440px ROI crop around the attempted click so the next turn nails it!
    if (explicitZoomResult?.ok && explicitZoomResult.base64) {
      const box = parseNormalizedBox2d(
        recordedActions.find((a) => a.name === "screenshot_zoom")?.args?.box_2d as
          | number[]
          | undefined,
        currentFrame.screenWidth || 1920,
        currentFrame.screenHeight || 1080
      ) ?? { ymin: 0, xmin: 0, ymax: 1000, xmax: 1000 };
      pendingZoomFrame = {
        base64: explicitZoomResult.base64,
        box: { ymin: box.ymin, xmin: box.xmin, ymax: box.ymax, xmax: box.xmax },
        reason: "Explicit inspect zoom",
      };
      zoomRecoveries += 1;
    } else if ((!screenChanged || turnHadRoiAbort) && lastVisualClickBox) {
      consecutiveNoChange += 1;
      if (isBgWindow) {
        // Never crop the foreground monitor DXGI frame for an occluded background window!
        // If 2 consecutive background clicks cause zero pixel change, self-heal to Drive Mode.
        if (consecutiveNoChange >= 2) {
          return finishAndRemember(
            "needs_drive_escalation",
            "Background window clicks caused zero pixel change — escalating cleanly to Drive Mode."
          );
        }
      } else if (consecutiveNoChange === 1 || turnHadRoiAbort) {
        const padded = padZoomBox(lastVisualClickBox);
        const zoomed = await captureZoomFn({ ...padded, maxWidth: 1440 }).catch(() => null);
        if (zoomed?.ok && zoomed.base64) {
          pendingZoomFrame = {
            base64: zoomed.base64,
            box: padded,
            reason: turnHadRoiAbort
              ? "Pre-click 48x48 ROI guard aborted stale click — screen shifted"
              : "Previous click caused zero pixel change — inspect zoomed target carefully",
          };
          zoomRecoveries += 1;
        }
      }
    } else if (screenChanged && !turnHadError) {
      consecutiveNoChange = 0;
    }

    if (nextFrame.ok && nextFrame.base64) {
      currentFrame = nextFrame;
    }
  }

  return finishAndRemember("stopped", `Reached maximum step budget (${maxSteps} turns).`);
}
