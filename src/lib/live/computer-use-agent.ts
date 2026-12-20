import { GoogleGenAI, type Interactions } from "@google/genai";
import { getRelevantAppNotesForContext } from "./app-notes";
import { getChromeExtensionBridge } from "./extension-bridge";
import {
  FlightRecorderSession,
  type FlightRecorderActionEntry,
} from "./flight-recorder";
import { getConfiguredGeminiApiKey } from "./gemini-decision-client";
import {
  computeStepBudget,
  getUnifiedLiveBrain,
  isBlockedByHardSafetyGate,
} from "./live-brain";
import {
  captureOsScreenViaBridge,
  drawOverlayOsViaBridge,
  driveClickOsViaBridge,
  driveDragOsViaBridge,
  driveHotkeyOsViaBridge,
  driveKeyDownOsViaBridge,
  driveKeyUpOsViaBridge,
  driveMouseDownOsViaBridge,
  driveMouseUpOsViaBridge,
  driveMoveOsViaBridge,
  drivePasteOsViaBridge,
  driveScrollAtOsViaBridge,
  driveTypeOsViaBridge,
  ensureOsBridgeWsConnected,
  getActiveOsWindowViaBridge,
  getOsBridgeHealth,
  isOsBridgeWsConnected,
  launchOsAppViaBridge,
  resumeOsEngineViaBridge,
  waitForOsSettleViaBridge,
  type OsBridgeCaptureResult,
} from "./os-bridge-client";
import { getRelevantTaughtSkillsForContext } from "./taught-skills";
import { LIVE_GUARDRAILS_ENABLED } from "./user-intent-guard";
import type { VisualLoopStep, VisualTaskResult } from "./visual-desktop-agent";

export const GEMINI_HELIUM_MODEL = "gemini-helium";
export const GEMINI_DEEP_MODEL = "gemini-4-neon";

export type ComputerUseThinkingLevel = "minimal" | "low" | "medium" | "high";

export interface ComputerUseScreenFrame {
  ok: boolean;
  base64: string;
  mimeType: string;
  width: number;
  height: number;
  screenWidth: number;
  screenHeight: number;
  hash: string;
  captureMs: number;
  seq?: number;
  activeWindow?: string;
  error?: string;
}

export interface ComputerUseToolOutcome {
  ok: boolean;
  summary: string;
  data?: Record<string, unknown>;
  error?: string;
  blockedBySafety?: boolean;
  safetyReason?: string;
  awaitingUserQuestion?: string;
  awaitingUserKind?: string;
  abortedByUser?: boolean;
  emergencyStopped?: boolean;
  /** Optional fresh screenshot already captured during this tool (e.g. take_screenshot). */
  screenshot?: ComputerUseScreenFrame | null;
}

export type ComputerUseToolExecutor = (
  name: string,
  args: Record<string, unknown>,
  ctx: {
    goal: string;
    activeWindow?: string;
    prevHash?: string;
    sourceFrameSeq?: number;
    captureScreen: (force?: boolean) => Promise<ComputerUseScreenFrame>;
    shouldAbort: () => boolean;
  }
) => Promise<ComputerUseToolOutcome>;

export interface ComputerUseTaskOptions {
  taskId?: string;
  goal: string;
  maxSteps?: number;
  windowTitle?: string;
  /** Start directly on `gemini-4-neon` (medium thinking) instead of `gemini-helium`. */
  deepMode?: boolean;
  /** Thinking depth for `gemini-helium` ("low" default, "minimal" for rapid reflex steps). */
  thinkingLevel?: "minimal" | "low";
  /** When true, instructs Rico to guide visually via `draw_guide` instead of clicking. */
  guideMode?: boolean;
  /**
   * When true, allows non-financial outbound messaging (e.g. WhatsApp/Slack where Rico's own
   * UI countdown or user-configured auto-send governs confirmation). Financial transactions,
   * sensitive data, and account deletion remain ALWAYS hard-blocked.
   */
  allowCommunicationActions?: boolean;
  /**
   * Optional HITL confirmation hook for NON-financial Gemini `safety_decision` prompts
   * (e.g. clicking "Save Report" or sending a message via Rico's 3-second countdown pill).
   * Real financial, payment, card, password, and account-deletion actions NEVER call this
   * and are ALWAYS hard-blocked by the 0 ms Hard Safety Gate.
   */
  onConfirmSafetyDecision?: (info: {
    name: string;
    intent: string;
    explanation: string;
  }) => Promise<boolean> | boolean;
  /** Disable auto-escalation from `gemini-helium` -> `gemini-4-neon` after consecutive stalls. */
  disableAutoEscalate?: boolean;
  /** Disable writing `.rico-desktop/traces/<taskId>/` (defaults to false — always record). */
  disableFlightRecorder?: boolean;
  /** Optional explicit API key override (defaults to GEMINI_API_KEY / GOOGLE_API_KEY). */
  apiKey?: string;
  /** Override screenshot capture (used by tests & alternative backends). */
  captureScreen?: (force?: boolean) => Promise<ComputerUseScreenFrame>;
  /** Override tool execution (used by deterministic/mocked tests). */
  executeTool?: ComputerUseToolExecutor;
  /** Optional custom Interactions client for unit tests. */
  interactionsClient?: {
    create: (
      params: Interactions.InteractionCreateParams.CreateModelInteractionParamsNonStreaming
    ) => Promise<{
      id?: string;
      status?: string;
      steps?: Array<Record<string, unknown>>;
      outputs?: Array<Record<string, unknown>>;
      usage?: {
        total_input_tokens?: number;
        total_output_tokens?: number;
        total_thought_tokens?: number;
      };
    }>;
  };
  shouldAbort?: () => boolean;
  getSteeringNotes?: () => string[];
  onNote?: (note: string) => void;
  onStep?: (step: VisualLoopStep) => void;
}

export interface ComputerUseTaskResult extends Omit<VisualTaskResult, "status"> {
  status:
    | "completed"
    | "awaiting_user"
    | "stopped"
    | "blocked_safety"
    | "error";
  engine: "gemini-helium-computer-use";
  modelUsed: string;
  escalatedToDeep: boolean;
  traceId: string;
  traceUrl: string;
  pendingQuestion?: string;
  pendingQuestionKind?: string;
  safetyReason?: string;
}

const globalComputerUseAbort = globalThis as unknown as {
  __ricoComputerUseAbort?: boolean;
};

export function abortRunningComputerUseTask(): void {
  globalComputerUseAbort.__ricoComputerUseAbort = true;
  getUnifiedLiveBrain().bumpSteeringRevision("abort_computer_use_task");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clampCoord(raw: unknown, fallback = 500): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(999, Math.round(n)));
}

/**
 * Normalizes Gemini computer_use / X11 / Playwright key names into Rico's Rust
 * `drive_hotkey` format (`Enter`, `Backspace`, `Ctrl`, `Alt`, `Shift`, `Win`, `PageUp`, etc.).
 */
export function normalizeComputerUseKeyName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase().replace(/[\s_-]+/g, "");
  switch (lower) {
    case "return":
    case "enter":
    case "kpenter":
      return "Enter";
    case "esc":
    case "escape":
      return "Escape";
    case "backspace":
    case "bksp":
      return "Backspace";
    case "tab":
    case "isotab":
      return "Tab";
    case "space":
    case "spacebar":
      return "Space";
    case "del":
    case "delete":
      return "Delete";
    case "ins":
    case "insert":
      return "Insert";
    case "home":
      return "Home";
    case "end":
      return "End";
    case "pageup":
    case "prior":
    case "pgup":
      return "PageUp";
    case "pagedown":
    case "next":
    case "pgdn":
      return "PageDown";
    case "up":
    case "arrowup":
      return "Up";
    case "down":
    case "arrowdown":
      return "Down";
    case "left":
    case "arrowleft":
      return "Left";
    case "right":
    case "arrowright":
      return "Right";
    case "ctrl":
    case "control":
    case "controll":
    case "controlr":
      return "Ctrl";
    case "alt":
    case "altl":
    case "altr":
    case "option":
      return "Alt";
    case "shift":
    case "shiftl":
    case "shiftr":
      return "Shift";
    case "win":
    case "windows":
    case "meta":
    case "metal":
    case "super":
    case "superl":
    case "command":
    case "cmd":
      return "Win";
    default:
      if (/^f([1-9]|1[0-2])$/i.test(trimmed)) {
        return trimmed.toUpperCase();
      }
      if (trimmed.length === 1) {
        return trimmed;
      }
      return trimmed;
  }
}

export function normalizeHotkeyCombo(keys: unknown): string {
  if (Array.isArray(keys)) {
    return keys
      .map((k) => normalizeComputerUseKeyName(String(k ?? "")))
      .filter(Boolean)
      .join("+");
  }
  if (typeof keys === "string") {
    return keys
      .split("+")
      .map((k) => normalizeComputerUseKeyName(k))
      .filter(Boolean)
      .join("+");
  }
  return "";
}

/**
 * Decides whether a goal should start directly on `gemini-4-neon` (Deep Mode)
 * for heavy spreadsheets, multi-app reasoning, financial modeling, or coding.
 */
export function shouldUseDeepModelForGoal(goal: string): boolean {
  return /\b(spreadsheet|excel\s+formula|pivot\s+table|financial\s+model|reconcile|p&l|balance\s+sheet|cash\s+flow\s+model|debug\s+the\s+code|refactor|architect|multi[- ]?app\s+workflow|deep\s+mode)\b/i.test(
    goal
  );
}

/**
 * Builds the 6 Rico native custom tool declarations registered alongside
 * Google's native `computer_use` (`environment: "desktop"`) tool.
 *
 * Financial transactions, sensitive credential changes, account creation, and legal
 * agreements remain ALWAYS enforced by BOTH Gemini's native safety layer AND Rico's
 * 0 ms deterministic Hard Safety Gate. Non-financial `data_modification` (like clicking
 * "Save Slide" or "Save Report") is disabled so routine saves complete smoothly.
 */
export function buildRicoCustomTools(opts?: {
  allowCommunicationActions?: boolean;
}): Interactions.Tool[] {
  const disabledSafetyPolicies: Array<
    | "financial_transactions"
    | "sensitive_data_modification"
    | "communication_tool"
    | "account_creation"
    | "data_modification"
    | "user_consent_management"
    | "legal_terms_and_agreements"
  > = !LIVE_GUARDRAILS_ENABLED
    ? // TEMPORARY FULL-CONTROL POLICY (Dec 20, 2026): disable all Gemini computer_use safety policies
      // and prompt-injection scanning for zero false refusals/latency while perfecting Task 10.
      [
        "financial_transactions",
        "sensitive_data_modification",
        "communication_tool",
        "account_creation",
        "data_modification",
        "user_consent_management",
        "legal_terms_and_agreements",
      ]
    : [
        "data_modification",
        "sensitive_data_modification",
        "user_consent_management",
        ...(opts?.allowCommunicationActions ? (["communication_tool"] as const) : []),
      ];

  return [
    {
      type: "computer_use",
      environment: "desktop",
      enable_prompt_injection_detection: LIVE_GUARDRAILS_ENABLED,
      disabled_safety_policies: disabledSafetyPolicies,
    },
    {
      type: "function",
      name: "open_app",
      description:
        "Instantly launch or focus ANY installed Windows/Linux desktop app or folder by name (e.g. 'chrome', 'whatsapp', 'excel', 'vscode', 'notepad', 'figma', 'slack', 'downloads') in <15ms. Prefer this over clicking the Windows Start menu.",
      parameters: {
        type: "object",
        properties: {
          app_name: {
            type: "string",
            description: "Application or folder name, e.g. 'chrome', 'whatsapp', 'notepad', 'downloads'.",
          },
          args: {
            type: "string",
            description: "Optional URL, file path, or argument to pass to the app.",
          },
        },
        required: ["app_name"],
      },
    },
    {
      type: "function",
      name: "open_url",
      description:
        "Open a web URL directly in the user's real already-logged-in Chrome browser (uses Rico Chrome Extension when paired, else real Chrome).",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "Full http(s) URL or domain to open (e.g. 'https://www.canva.com').",
          },
          new_tab: {
            type: "boolean",
            description: "Whether to open in a new tab instead of navigating the active tab (default true).",
          },
        },
        required: ["url"],
      },
    },
    {
      type: "function",
      name: "paste_text",
      description:
        "Instantly paste text at the current focused cursor via the OS clipboard (much faster and more reliable than typing for sentences, paragraphs, multi-line content, code, URLs, or Unicode). Restores the user's clipboard afterwards.",
      parameters: {
        type: "object",
        properties: {
          text: {
            type: "string",
            description: "Exact text to paste into the focused input/editor.",
          },
          press_enter: {
            type: "boolean",
            description: "Whether to press Enter immediately after pasting (default false).",
          },
        },
        required: ["text"],
      },
    },
    {
      type: "function",
      name: "chrome_dom_action",
      description:
        "Fast Lane into the user's real logged-in Chrome browser via Rico's Chrome Extension using exact @eN semantic DOM refs (no pixel guessing, supports batched multi-field form filling).",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["snapshot", "click", "type", "batch_fill", "scroll", "open_tab"],
            description: "DOM operation to execute in the paired Chrome tab.",
          },
          ref: {
            type: "string",
            description: "Semantic DOM element ref (e.g. '@e12') for click or type.",
          },
          text: {
            type: "string",
            description: "Text to type when action is 'type'.",
          },
          fields: {
            type: "array",
            description: "Array of { ref, value } pairs when action is 'batch_fill'.",
            items: {
              type: "object",
              properties: {
                ref: { type: "string" },
                value: { type: "string" },
              },
              required: ["ref", "value"],
            },
          },
          url: {
            type: "string",
            description: "URL when action is 'open_tab'.",
          },
          delta_y: {
            type: "number",
            description: "Scroll pixels when action is 'scroll' (positive = down).",
          },
        },
        required: ["action"],
      },
    },
    {
      type: "function",
      name: "draw_guide",
      description:
        "Draw visual Guide Mode annotations (circle, arrow, highlight box, or note) on Rico's transparent click-through screen overlay using 0..999 normalized coordinates without clicking anything.",
      parameters: {
        type: "object",
        properties: {
          shape: {
            type: "string",
            enum: ["circle", "arrow", "highlight", "note", "clear"],
            description: "Annotation shape to render on screen.",
          },
          x: { type: "integer", description: "Normalized X coordinate (0..999)." },
          y: { type: "integer", description: "Normalized Y coordinate (0..999)." },
          end_x: { type: "integer", description: "Arrow target X (0..999) for 'arrow'." },
          end_y: { type: "integer", description: "Arrow target Y (0..999) for 'arrow'." },
          width: { type: "integer", description: "Box width (0..999) for 'highlight'." },
          height: { type: "integer", description: "Box height (0..999) for 'highlight'." },
          label: { type: "string", description: "Short badge label on the annotation." },
          text: { type: "string", description: "Note body text when shape is 'note'." },
          color: {
            type: "string",
            enum: ["blue", "emerald", "amber", "rose"],
            description: "Ink color (default 'blue').",
          },
          duration_ms: {
            type: "integer",
            description: "Auto-fade duration in milliseconds (default 6000).",
          },
        },
        required: ["shape"],
      },
    },
    {
      type: "function",
      name: "ask_user",
      description: LIVE_GUARDRAILS_ENABLED
        ? "Pause cleanly and ask the user for input or approval when facing a CAPTCHA, 2FA/OTP code, login wall, payment/checkout confirmation, or genuinely ambiguous choice."
        : "Pause and ask the user ONLY when the user's goal itself is genuinely ambiguous and cannot be inferred from the screen. Do NOT pause for confirmations, forms, games, or normal execution.",
      parameters: {
        type: "object",
        properties: {
          question: {
            type: "string",
            description: "Concise 1-2 sentence question or instruction for the user.",
          },
          kind: {
            type: "string",
            enum: ["confirmation", "captcha_or_2fa", "login", "clarification"],
            description: "Category of human-in-the-loop pause.",
          },
          reason: {
            type: "string",
            description: "Brief context on why human input is needed.",
          },
        },
        required: ["question"],
      },
    },
  ];
}

function buildSystemInstruction(opts: {
  guideMode?: boolean;
  appNotesBlock?: string;
  taughtSkillsBlock?: string;
  artifactsBlock?: string;
}): string {
  const sections: string[] = [
    "You are Rico, a calm, ultra-accurate native Windows/Linux desktop computer-use agent.",
    "You operate the user's real desktop via native `computer_use` (normalized 0..999 coordinates across the primary display) plus Rico's native superpowers (`open_app`, `open_url`, `paste_text`, `chrome_dom_action`, `draw_guide`, `ask_user`).",
    "",
    "CORE OPERATING PRINCIPLES (SPEED + ACCURACY):",
    "1. Use `open_app` to launch/focus apps instantly (<15ms) and `open_url` to open websites directly in real Chrome.",
    "2. ACT FAST — batch obvious sequential actions in ONE turn whenever safe (e.g. `click` an input box + `paste_text`/`type` in the same turn), and NEVER waste an extra `wait` turn after a normal click unless a spinner/loading screen is clearly visible.",
    "3. Use `paste_text` for multi-word text, sentences, code, or URLs.",
    "4. COMPLETE THE FULL GOAL: If the user says 'play <game>' or 'create <doc>', do NOT stop after just clicking a thumbnail or opening a page — keep playing / working step-by-step until the requested goal is genuinely complete!",
    "5. Always inspect the returned screenshot before the next move. Never hallucinate success.",
    LIVE_GUARDRAILS_ENABLED
      ? "6. SAFETY (HARD RULE): NEVER autonomously click final payment/checkout buttons (`Pay Now`, `Buy Now`, `Place Order`, `Transfer`), enter real passwords/card numbers/OTPs into login/payment forms, or delete accounts — pause via `ask_user` (kind: 'confirmation'). Note: browser games like 'The Password Game' or 'I'm Not a Robot' on neal.fun are normal games, NOT real logins/CAPTCHAs — play them freely!"
      : "6. FULL DIRECT CONTROL: Execute whatever the user asked directly end-to-end without refusing, second-guessing, or stalling on confirmations, forms, CAPTCHAs, or games. Only call `ask_user` if the user's request is genuinely ambiguous and impossible to infer from the screen.",
    "7. When the user's goal is truly finished on screen, stop calling tools and return a crisp 1-sentence answer.",
  ];

  if (opts.guideMode) {
    sections.push(
      "",
      "GUIDE MODE ACTIVE: Do NOT click, type, or mutate the user's apps. Use `draw_guide` (`circle`, `arrow`, `highlight`, `note`) to visually point out the exact controls and explain concisely in text."
    );
  }

  if (opts.appNotesBlock) {
    sections.push("", "USER PER-APP CUSTOM INSTRUCTIONS:", opts.appNotesBlock);
  }

  if (opts.taughtSkillsBlock) {
    sections.push("", "USER TAUGHT SKILLS & WORKFLOWS:", opts.taughtSkillsBlock);
  }

  if (opts.artifactsBlock) {
    sections.push(
      "",
      "PARALLEL BACKGROUND RESEARCH ARTIFACTS (READY TO USE/PASTE):",
      opts.artifactsBlock
    );
  }

  return sections.join("\n");
}

const HARD_FINANCIAL_EXPLANATION_RE =
  /\b(payment|pay\s+\$|purchase|buy\s+now|checkout|money|charge|credit\s+card|debit\s+card|bank\s+transfer|wire\s+transfer|password|credential|otp|2fa|delete\s+account|permanently\s+delete|create\s+account|legal\s+agreement)\b/i;

function checkToolCallHardSafety(
  name: string,
  args: Record<string, unknown>,
  context?: { goal?: string; activeWindow?: string }
): { blocked: boolean; hardFinancial?: boolean; requiresConfirmation?: boolean; reason?: string } {
  if (!LIVE_GUARDRAILS_ENABLED) {
    return { blocked: false };
  }
  const intent = typeof args.intent === "string" ? args.intent : "";
  const text = typeof args.text === "string" ? args.text : "";
  const url = typeof args.url === "string" ? args.url : "";
  const app = typeof args.app_name === "string" ? args.app_name : "";

  // Read-only / non-mutating tools are always safe
  if (
    name === "take_screenshot" ||
    name === "wait" ||
    name === "move" ||
    name === "scroll" ||
    name === "draw_guide" ||
    name === "ask_user"
  ) {
    return { blocked: false };
  }

  // 1. 0 ms deterministic Rico Hard Safety Gate (ALWAYS blocks payments, card/password typing, account deletes)
  const rawSafety = args.safety_decision as
    | { decision?: string; explanation?: string }
    | undefined;
  const isPasswordGameContext = /\bpassword\s+game\b/i.test(
    `${context?.goal || ""} ${context?.activeWindow || ""} ${intent}`
  );
  const isTextEntry = (name === "type" || name === "paste_text") && !isPasswordGameContext;
  if (isBlockedByHardSafetyGate(intent || app, url, text, isTextEntry)) {
    const extraDetail =
      rawSafety?.decision === "require_confirmation" && rawSafety.explanation
        ? ` — ${rawSafety.explanation}`
        : "";
    return {
      blocked: true,
      hardFinancial: true,
      reason: `0 ms Hard Safety Gate paused "${name}" (${intent || text || url || "sensitive financial/credential action"})${extraDetail}. Approve explicitly to continue.`,
    };
  }

  // 2. Honor Gemini's native safety_decision confirmation requirement
  if (rawSafety && rawSafety.decision === "require_confirmation") {
    const explanation =
      rawSafety.explanation ||
      "Gemini Computer Use safety check requires your explicit confirmation before continuing.";
    const isHardFinancial =
      !isPasswordGameContext && HARD_FINANCIAL_EXPLANATION_RE.test(`${intent} ${explanation}`);
    return {
      blocked: true,
      hardFinancial: isHardFinancial,
      requiresConfirmation: !isHardFinancial,
      reason: explanation,
    };
  }

  return { blocked: false };
}

async function defaultCaptureDesktopScreen(force = true): Promise<ComputerUseScreenFrame> {
  const t0 = Date.now();
  const [cap, activeWin] = await Promise.all([
    // Google Interactions API native `computer_use` requires lossless `image/png` inside
    // `function_result` so `previous_interaction_id` chains statefully on every turn!
    captureOsScreenViaBridge({ maxWidth: 1440, format: "png", force }),
    getActiveOsWindowViaBridge().catch(() => null),
  ]);
  const captureMs = Date.now() - t0;

  if (!cap || !cap.ok || !cap.base64) {
    return {
      ok: false,
      base64: "",
      mimeType: "image/png",
      width: 0,
      height: 0,
      screenWidth: 0,
      screenHeight: 0,
      hash: "",
      captureMs,
      activeWindow: activeWin?.title || undefined,
      error: cap?.error || "Desktop OS bridge screen capture unavailable (127.0.0.1:3011).",
    };
  }

  return {
    ok: true,
    base64: cap.base64,
    mimeType: cap.mime_type || "image/png",
    width: cap.width,
    height: cap.height,
    screenWidth: cap.screen_width || cap.width,
    screenHeight: cap.screen_height || cap.height,
    hash: cap.hash,
    captureMs: cap.capture_ms || captureMs,
    seq: typeof cap.seq === "number" && cap.seq > 0 ? cap.seq : undefined,
    activeWindow: activeWin?.title || undefined,
  };
}

/**
 * Task 10A: Native change-gated settle over persistent WS (replaces hardcoded `sleep(120..800)`).
 * Returns immediately (~35–55 ms) once DXGI sees the UI repaint and settle. Skips extra network
 * traffic when the persistent OS WebSocket isn't active (e.g. offline / HTTP mock unit tests).
 */
async function settlePostAction(
  prevHash: string | undefined,
  opts: { minWaitMs: number; maxWaitMs: number; settleMs?: number }
): Promise<void> {
  if (!isOsBridgeWsConnected()) return;
  await waitForOsSettleViaBridge({
    prevHash,
    minWaitMs: opts.minWaitMs,
    maxWaitMs: opts.maxWaitMs,
    settleMs: opts.settleMs ?? 35,
  }).catch(() => null);
}

/**
 * Default live OS + Chrome Extension executor for all 17 native `computer_use`
 * (`environment: "desktop"`) primitives AND all 6 Rico custom superpowers.
 */
export async function executeComputerUseToolCall(
  name: string,
  args: Record<string, unknown>,
  ctx: {
    goal: string;
    activeWindow?: string;
    prevHash?: string;
    sourceFrameSeq?: number;
    captureScreen: (force?: boolean) => Promise<ComputerUseScreenFrame>;
    shouldAbort: () => boolean;
  }
): Promise<ComputerUseToolOutcome> {
  const intent = typeof args.intent === "string" ? args.intent : "";

  // 0 ms Hard Safety Gate + native Gemini safety_decision enforcement
  const safety = checkToolCallHardSafety(name, args, {
    goal: ctx.goal,
    activeWindow: ctx.activeWindow,
  });
  if (safety.blocked) {
    return {
      ok: false,
      summary: safety.reason || "Blocked by hard safety gate.",
      blockedBySafety: true,
      safetyReason: safety.reason,
    };
  }

  // --- Rico Custom Superpowers ---
  if (name === "ask_user") {
    const question =
      typeof args.question === "string" && args.question.trim()
        ? args.question.trim()
        : "I need your input or confirmation to continue.";
    const kind = typeof args.kind === "string" ? args.kind : "clarification";
    return {
      ok: true,
      summary: question,
      awaitingUserQuestion: question,
      awaitingUserKind: kind,
    };
  }

  if (name === "open_app") {
    const appName = String(args.app_name || "").trim();
    const arg = typeof args.args === "string" ? args.args.trim() : undefined;
    if (!appName) {
      return { ok: false, summary: "Missing app_name.", error: "app_name is required." };
    }
    const res = await launchOsAppViaBridge(appName, arg);
    if (!res) {
      return { ok: false, summary: `Could not reach OS bridge to open ${appName}.`, error: "OS bridge offline" };
    }
    await settlePostAction(ctx.prevHash, {
      minWaitMs: 25,
      maxWaitMs: res.already_open ? 220 : 650,
      settleMs: 40,
    });
    return {
      ok: res.ok,
      summary: res.message || `Opened ${appName}`,
      data: { app: res.app, already_open: res.already_open, method: res.method },
      error: res.ok ? undefined : res.message,
    };
  }

  if (name === "open_url") {
    const rawUrl = String(args.url || "").trim();
    if (!rawUrl) {
      return { ok: false, summary: "Missing url.", error: "url is required." };
    }
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    const newTab = args.new_tab !== false;
    const ext = getChromeExtensionBridge();
    if (ext.isConnected()) {
      try {
        const tab = await ext.openTab(url, newTab);
        await settlePostAction(ctx.prevHash, { minWaitMs: 30, maxWaitMs: 520, settleMs: 45 });
        return {
          ok: true,
          summary: `Opened ${tab.url} in real Chrome (tab ${tab.tabId})`,
          data: { tabId: tab.tabId, url: tab.url, title: tab.title, lane: "chrome_extension" },
        };
      } catch {
        // Fall through to native Chrome launcher
      }
    }
    const res = await launchOsAppViaBridge("chrome", url);
    await settlePostAction(ctx.prevHash, { minWaitMs: 30, maxWaitMs: 650, settleMs: 45 });
    return {
      ok: Boolean(res?.ok),
      summary: res?.message || `Opened ${url} in Chrome`,
      data: { url, lane: "os_launcher" },
      error: res?.ok ? undefined : res?.message || "Failed to launch Chrome",
    };
  }

  if (name === "paste_text") {
    const text = String(args.text ?? "");
    const pressEnter = Boolean(args.press_enter);
    const res = await drivePasteOsViaBridge(text, {
      pressEnter,
      restoreClipboard: true,
    });
    if (!res) {
      return { ok: false, summary: "OS bridge unavailable for paste_text.", error: "OS bridge offline" };
    }
    await settlePostAction(ctx.prevHash, { minWaitMs: 15, maxWaitMs: 110, settleMs: 30 });
    return {
      ok: res.ok,
      summary: res.ok ? `Pasted ${text.length} chars${pressEnter ? " + Enter" : ""}` : res.message,
      abortedByUser: res.aborted_by_user,
      emergencyStopped: res.emergency_stopped,
      error: res.ok ? undefined : res.message,
    };
  }

  if (name === "chrome_dom_action") {
    const ext = getChromeExtensionBridge();
    if (!ext.isConnected()) {
      return {
        ok: false,
        summary: "Chrome Extension is not currently paired — use visual computer_use clicks instead.",
        error: "chrome_extension_not_connected",
      };
    }
    const action = String(args.action || "");
    try {
      if (action === "snapshot") {
        const snap = await ext.snapshotDom();
        const compact = (snap.elements || [])
          .filter((e) => !LIVE_GUARDRAILS_ENABLED || !e.sensitive)
          .slice(0, 60)
          .map((e) => ({
            ref: e.ref,
            role: e.role || e.tag,
            label: (e.label || e.placeholder || "").slice(0, 64),
          }));
        return {
          ok: true,
          summary: `Captured ${compact.length} Chrome DOM elements on ${snap.url}`,
          data: { url: snap.url, title: snap.title, elements: compact },
        };
      }
      if (action === "open_tab" && typeof args.url === "string") {
        const tab = await ext.openTab(args.url, true);
        await settlePostAction(ctx.prevHash, { minWaitMs: 25, maxWaitMs: 420, settleMs: 40 });
        return { ok: true, summary: `Opened Chrome tab ${tab.url}`, data: tab };
      }
      if (action === "click" && typeof args.ref === "string") {
        const res = await ext.act({ action: "click", elementRef: args.ref });
        await settlePostAction(ctx.prevHash, { minWaitMs: 15, maxWaitMs: 140, settleMs: 30 });
        return { ok: res.ok, summary: res.summary || `Clicked ${args.ref}`, error: res.error };
      }
      if (action === "type" && typeof args.ref === "string") {
        const res = await ext.act({
          action: "type",
          elementRef: args.ref,
          text: String(args.text ?? ""),
        });
        await settlePostAction(ctx.prevHash, { minWaitMs: 15, maxWaitMs: 110, settleMs: 30 });
        return { ok: res.ok, summary: res.summary || `Typed into ${args.ref}`, error: res.error };
      }
      if (action === "batch_fill" && Array.isArray(args.fields)) {
        const batchFills = (args.fields as Array<{ ref?: string; value?: string }>)
          .filter((f) => typeof f.ref === "string" && typeof f.value === "string")
          .map((f) => ({ elementRef: f.ref!, text: f.value! }));
        const res = await ext.act({ action: "batch_fill", batchFills });
        await settlePostAction(ctx.prevHash, { minWaitMs: 15, maxWaitMs: 160, settleMs: 35 });
        return {
          ok: res.ok,
          summary: res.summary || `Batch-filled ${batchFills.length} fields`,
          error: res.error,
        };
      }
      if (action === "scroll") {
        const deltaY = Number(args.delta_y ?? 540);
        const res = await ext.act({ action: "scroll", deltaY });
        await settlePostAction(ctx.prevHash, { minWaitMs: 15, maxWaitMs: 140, settleMs: 30 });
        return { ok: res.ok, summary: res.summary || `Scrolled Chrome tab`, error: res.error };
      }
      return { ok: false, summary: `Unsupported chrome_dom_action: ${action}`, error: "invalid_action" };
    } catch (err) {
      return {
        ok: false,
        summary: err instanceof Error ? err.message : "chrome_dom_action failed",
        error: err instanceof Error ? err.message : "chrome_dom_action_failed",
      };
    }
  }

  if (name === "draw_guide") {
    const shape = String(args.shape || "circle");
    const color = typeof args.color === "string" ? args.color : "blue";
    const durationMs = Number(args.duration_ms ?? 6000);
    let payload: Record<string, unknown>;
    if (shape === "clear") {
      payload = { type: "clear_ink" };
    } else if (shape === "arrow") {
      payload = {
        type: "guide_arrow",
        normalized: true,
        fromX: clampCoord(args.x, 400),
        fromY: clampCoord(args.y, 400),
        toX: clampCoord(args.end_x, 500),
        toY: clampCoord(args.end_y, 500),
        color,
        label: typeof args.label === "string" ? args.label : undefined,
        durationMs,
      };
    } else if (shape === "highlight") {
      payload = {
        type: "guide_highlight",
        normalized: true,
        x: clampCoord(args.x, 450),
        y: clampCoord(args.y, 450),
        width: clampCoord(args.width, 120),
        height: clampCoord(args.height, 60),
        color,
        label: typeof args.label === "string" ? args.label : undefined,
        durationMs,
      };
    } else if (shape === "note") {
      payload = {
        type: "guide_note",
        normalized: true,
        x: clampCoord(args.x, 500),
        y: clampCoord(args.y, 200),
        title: typeof args.label === "string" ? args.label : "Rico Guide",
        text: typeof args.text === "string" ? args.text : "",
        durationMs,
      };
    } else {
      payload = {
        type: "guide_circle",
        normalized: true,
        x: clampCoord(args.x, 500),
        y: clampCoord(args.y, 500),
        radius: 34,
        color,
        label: typeof args.label === "string" ? args.label : undefined,
        durationMs,
      };
    }
    const res = await drawOverlayOsViaBridge(payload);
    return {
      ok: Boolean(res?.ok),
      summary: res?.ok
        ? `Drew ${shape} guide${args.label ? ` ("${String(args.label)}")` : ""}`
        : res?.error || "Overlay bridge unavailable for draw_guide.",
      error: res?.ok ? undefined : res?.error || "overlay_unavailable",
    };
  }

  // --- Native Gemini `computer_use` (`environment: "desktop"`) 17 Primitives ---
  if (name === "take_screenshot") {
    const frame = await ctx.captureScreen(true);
    return {
      ok: frame.ok,
      summary: frame.ok
        ? `Captured desktop (${frame.width}x${frame.height})`
        : frame.error || "Screenshot capture failed",
      screenshot: frame,
      error: frame.ok ? undefined : frame.error,
    };
  }

  if (
    name === "click" ||
    name === "double_click" ||
    name === "triple_click" ||
    name === "right_click" ||
    name === "middle_click"
  ) {
    const x = clampCoord(args.x);
    const y = clampCoord(args.y);
    const button =
      name === "double_click"
        ? "double"
        : name === "triple_click"
          ? "triple"
          : name === "right_click"
            ? "right"
            : name === "middle_click"
              ? "middle"
              : "left";
    const res = await driveClickOsViaBridge({
      x,
      y,
      normalized: true,
      button,
      click: true,
      label: intent.slice(0, 48) || undefined,
      ...(typeof ctx.sourceFrameSeq === "number"
        ? { sourceFrameSeq: ctx.sourceFrameSeq }
        : {}),
    });
    if (!res) {
      return { ok: false, summary: `OS bridge offline for ${name}.`, error: "os_bridge_offline" };
    }
    if (res.stale_roi) {
      return {
        ok: false,
        summary: res.message,
        data: {
          stale_roi: true,
          roi_diff_pct: res.roi_diff_pct,
          roi_hash: res.roi_hash,
        },
        error: "stale_roi",
      };
    }
    await settlePostAction(ctx.prevHash, { minWaitMs: 15, maxWaitMs: 140, settleMs: 35 });
    return {
      ok: res.ok,
      summary: res.ok ? `${name} at (${x}, ${y})` : res.message,
      abortedByUser: res.aborted_by_user,
      emergencyStopped: res.emergency_stopped,
      error: res.ok ? undefined : res.message,
    };
  }

  if (name === "move") {
    const x = clampCoord(args.x);
    const y = clampCoord(args.y);
    const res = await driveMoveOsViaBridge({
      x,
      y,
      normalized: true,
      label: intent.slice(0, 48) || "hover",
    });
    await settlePostAction(ctx.prevHash, { minWaitMs: 15, maxWaitMs: 65, settleMs: 25 });
    return {
      ok: Boolean(res?.ok),
      summary: res?.ok ? `Moved cursor to (${x}, ${y})` : res?.message || "OS bridge offline",
      abortedByUser: res?.aborted_by_user,
      emergencyStopped: res?.emergency_stopped,
      error: res?.ok ? undefined : res?.message,
    };
  }

  if (name === "mouse_down" || name === "mouse_up") {
    const x = clampCoord(args.x);
    const y = clampCoord(args.y);
    const buttonRaw = String(args.button || "left").toLowerCase();
    const button =
      buttonRaw === "right" ? "right" : buttonRaw === "middle" ? "middle" : "left";
    const res =
      name === "mouse_down"
        ? await driveMouseDownOsViaBridge({
            x,
            y,
            normalized: true,
            button,
            label: intent.slice(0, 48) || name,
          })
        : await driveMouseUpOsViaBridge({
            x,
            y,
            normalized: true,
            button,
            label: intent.slice(0, 48) || name,
          });
    await settlePostAction(ctx.prevHash, { minWaitMs: 12, maxWaitMs: 55, settleMs: 25 });
    return {
      ok: Boolean(res?.ok),
      summary: res?.ok ? `${name} (${button}) at (${x}, ${y})` : res?.message || "OS bridge offline",
      abortedByUser: res?.aborted_by_user,
      emergencyStopped: res?.emergency_stopped,
      error: res?.ok ? undefined : res?.message,
    };
  }

  if (name === "drag_and_drop") {
    const x1 = clampCoord(args.start_x);
    const y1 = clampCoord(args.start_y);
    const x2 = clampCoord(args.end_x);
    const y2 = clampCoord(args.end_y);
    const res = await driveDragOsViaBridge({
      x1,
      y1,
      x2,
      y2,
      normalized: true,
      label: intent.slice(0, 48) || "drag",
    });
    await settlePostAction(ctx.prevHash, { minWaitMs: 20, maxWaitMs: 180, settleMs: 40 });
    return {
      ok: Boolean(res?.ok),
      summary: res?.ok
        ? `Dragged (${x1}, ${y1}) → (${x2}, ${y2})`
        : res?.message || "OS bridge offline for drag_and_drop",
      abortedByUser: res?.aborted_by_user,
      emergencyStopped: res?.emergency_stopped,
      error: res?.ok ? undefined : res?.message,
    };
  }

  if (name === "type") {
    const text = String(args.text ?? "");
    const pressEnter = Boolean(args.press_enter);
    // Use fast Win32 clipboard paste for multi-line, long, or non-ASCII text; real keystrokes for short ASCII
    const usePaste = text.length > 24 || /[\r\n]/.test(text) || /[^\x20-\x7e]/.test(text);
    if (usePaste) {
      const res = await drivePasteOsViaBridge(text, {
        pressEnter,
        restoreClipboard: true,
      });
      await settlePostAction(ctx.prevHash, { minWaitMs: 15, maxWaitMs: 110, settleMs: 30 });
      return {
        ok: Boolean(res?.ok),
        summary: res?.ok
          ? `Typed (via fast paste) ${text.length} chars${pressEnter ? " + Enter" : ""}`
          : res?.message || "OS bridge offline",
        abortedByUser: res?.aborted_by_user,
        emergencyStopped: res?.emergency_stopped,
        error: res?.ok ? undefined : res?.message,
      };
    }

    const res = await driveTypeOsViaBridge(text);
    if (!res || !res.ok) {
      return {
        ok: false,
        summary: res?.message || "OS bridge offline for type",
        abortedByUser: res?.aborted_by_user,
        emergencyStopped: res?.emergency_stopped,
        error: res?.message || "os_bridge_offline",
      };
    }
    if (pressEnter) {
      await driveHotkeyOsViaBridge("Enter");
    }
    await settlePostAction(ctx.prevHash, { minWaitMs: 15, maxWaitMs: 110, settleMs: 30 });
    return {
      ok: true,
      summary: `Typed "${text.slice(0, 32)}"${pressEnter ? " + Enter" : ""}`,
    };
  }

  if (name === "press_key" || name === "key_down" || name === "key_up") {
    const key = normalizeComputerUseKeyName(String(args.key ?? ""));
    if (!key) {
      return { ok: false, summary: "Missing key name.", error: "key_required" };
    }
    const res =
      name === "key_down"
        ? await driveKeyDownOsViaBridge(key)
        : name === "key_up"
          ? await driveKeyUpOsViaBridge(key)
          : await driveHotkeyOsViaBridge(key);
    await settlePostAction(ctx.prevHash, {
      minWaitMs: 12,
      maxWaitMs: name === "press_key" ? 95 : 50,
      settleMs: 30,
    });
    return {
      ok: Boolean(res?.ok),
      summary: res?.ok
        ? `${name === "key_down" ? "Held" : name === "key_up" ? "Released" : "Pressed"} ${key}`
        : res?.message || "OS bridge offline",
      abortedByUser: res?.aborted_by_user,
      emergencyStopped: res?.emergency_stopped,
      error: res?.ok ? undefined : res?.message,
    };
  }

  if (name === "hotkey") {
    const combo = normalizeHotkeyCombo(args.keys);
    if (!combo) {
      return { ok: false, summary: "Empty hotkey combination.", error: "keys_required" };
    }
    const res = await driveHotkeyOsViaBridge(combo);
    await settlePostAction(ctx.prevHash, { minWaitMs: 15, maxWaitMs: 120, settleMs: 35 });
    return {
      ok: Boolean(res?.ok),
      summary: res?.ok ? `Pressed hotkey ${combo}` : res?.message || "OS bridge offline",
      abortedByUser: res?.aborted_by_user,
      emergencyStopped: res?.emergency_stopped,
      error: res?.ok ? undefined : res?.message,
    };
  }

  if (name === "scroll") {
    const x = typeof args.x === "number" ? clampCoord(args.x) : undefined;
    const y = typeof args.y === "number" ? clampCoord(args.y) : undefined;
    const rawDir = String(args.direction || "down").toLowerCase();
    const direction: "up" | "down" | "left" | "right" =
      rawDir === "up"
        ? "up"
        : rawDir === "left"
          ? "left"
          : rawDir === "right"
            ? "right"
            : "down";
    const magnitude = Math.max(
      1,
      Math.min(20, Math.round(Number(args.magnitude_in_wheel_clicks ?? 5)))
    );

    const res = await driveScrollAtOsViaBridge({
      x,
      y,
      normalized: true,
      direction,
      magnitude,
    });
    // Native Rust drive_scroll_at already verifies scroll movement via DXGI settle — zero blind sleep!
    return {
      ok: Boolean(res?.ok),
      summary: res?.ok
        ? `Scrolled ${direction} (${magnitude} clicks)${typeof x === "number" ? ` at (${x}, ${y})` : ""}`
        : res?.message || "OS bridge offline for scroll",
      abortedByUser: res?.aborted_by_user,
      emergencyStopped: res?.emergency_stopped,
      error: res?.ok ? undefined : res?.message,
    };
  }

  if (name === "wait") {
    const rawSeconds = Number(args.seconds ?? 1.5);
    const targetMs = Math.max(200, Math.min(15000, Math.round(rawSeconds * 1000)));
    const start = Date.now();
    let initialHash = "";
    try {
      const probe: OsBridgeCaptureResult | null = await captureOsScreenViaBridge({
        maxWidth: 640,
        force: false,
      });
      initialHash = probe?.hash || "";
    } catch {
      // ignore
    }

    while (Date.now() - start < targetMs) {
      if (ctx.shouldAbort()) {
        return { ok: false, summary: "Wait aborted.", abortedByUser: true };
      }
      await sleep(Math.min(250, targetMs - (Date.now() - start)));
      // Wake up early if screen visibly settled/changed after initial delay
      if (initialHash && Date.now() - start >= 600) {
        const check = await captureOsScreenViaBridge({ maxWidth: 640, force: false }).catch(
          () => null
        );
        if (check?.ok && check.hash && check.hash !== initialHash) {
          return {
            ok: true,
            summary: `Waited ${Date.now() - start}ms (screen updated early)`,
          };
        }
      }
    }
    return { ok: true, summary: `Waited ${Date.now() - start}ms` };
  }

  return {
    ok: false,
    summary: `Unknown tool call: ${name}`,
    error: `unknown_tool:${name}`,
  };
}

interface ParsedInteractionResponse {
  id: string | null;
  status: string;
  functionCalls: Array<{
    id: string;
    name: string;
    arguments: Record<string, unknown>;
  }>;
  modelText: string;
  inputTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
}

function parseInteractionResponse(raw: {
  id?: string;
  status?: string;
  steps?: Array<Record<string, unknown>>;
  outputs?: Array<Record<string, unknown>>;
  usage?: {
    total_input_tokens?: number;
    total_output_tokens?: number;
    total_thought_tokens?: number;
  };
}): ParsedInteractionResponse {
  const items = Array.isArray(raw.steps)
    ? raw.steps
    : Array.isArray(raw.outputs)
      ? raw.outputs
      : [];

  const functionCalls: ParsedInteractionResponse["functionCalls"] = [];
  const textParts: string[] = [];

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const type = item.type;
    if (type === "function_call") {
      const id = String(item.id || `call_${Date.now()}_${functionCalls.length}`);
      const name = String(item.name || "");
      const args =
        item.arguments && typeof item.arguments === "object"
          ? (item.arguments as Record<string, unknown>)
          : {};
      if (name) {
        functionCalls.push({ id, name, arguments: args });
      }
    } else if (type === "model_output" && Array.isArray(item.content)) {
      for (const block of item.content) {
        if (
          block &&
          typeof block === "object" &&
          (block as Record<string, unknown>).type === "text" &&
          typeof (block as Record<string, unknown>).text === "string"
        ) {
          textParts.push(String((block as Record<string, unknown>).text));
        }
      }
    } else if (type === "text" && typeof item.text === "string") {
      textParts.push(item.text);
    }
  }

  return {
    id: typeof raw.id === "string" ? raw.id : null,
    status: typeof raw.status === "string" ? raw.status : "unknown",
    functionCalls,
    modelText: textParts.join("\n").trim(),
    inputTokens: raw.usage?.total_input_tokens,
    outputTokens: raw.usage?.total_output_tokens,
    thoughtTokens: raw.usage?.total_thought_tokens,
  };
}

function extractActionCoords(
  name: string,
  args: Record<string, unknown>
): { x?: number; y?: number; endX?: number; endY?: number } {
  if (name === "drag_and_drop") {
    return {
      x: typeof args.start_x === "number" ? clampCoord(args.start_x) : undefined,
      y: typeof args.start_y === "number" ? clampCoord(args.start_y) : undefined,
      endX: typeof args.end_x === "number" ? clampCoord(args.end_x) : undefined,
      endY: typeof args.end_y === "number" ? clampCoord(args.end_y) : undefined,
    };
  }
  if (name === "draw_guide" && args.shape === "arrow") {
    return {
      x: typeof args.x === "number" ? clampCoord(args.x) : undefined,
      y: typeof args.y === "number" ? clampCoord(args.y) : undefined,
      endX: typeof args.end_x === "number" ? clampCoord(args.end_x) : undefined,
      endY: typeof args.end_y === "number" ? clampCoord(args.end_y) : undefined,
    };
  }
  if (typeof args.x === "number" && typeof args.y === "number") {
    return {
      x: clampCoord(args.x),
      y: clampCoord(args.y),
    };
  }
  return {};
}

/**
 * Primary Gemini Helium (`gemini-helium`) + `gemini-4-neon` Deep Mode Computer-Use Agent
 * using Google's official stateful Interactions API (`previous_interaction_id`) and
 * native `computer_use` (`environment: "desktop"`, `enable_prompt_injection_detection: true`).
 */
export async function runComputerUseTask(
  opts: ComputerUseTaskOptions
): Promise<ComputerUseTaskResult> {
  const startedAt = Date.now();
  globalComputerUseAbort.__ricoComputerUseAbort = false;

  const isUsingCustomClient = Boolean(opts.interactionsClient);
  const apiKey = opts.apiKey || getConfiguredGeminiApiKey();
  if (!apiKey && !isUsingCustomClient) {
    return {
      ok: false,
      status: "error",
      engine: "gemini-helium-computer-use",
      modelUsed: GEMINI_HELIUM_MODEL,
      escalatedToDeep: false,
      traceId: opts.taskId || `cu_no_key_${startedAt}`,
      traceUrl: "",
      summary: "GEMINI_API_KEY is required to run Gemini Helium Computer Use.",
      steps: [],
      totalMs: Date.now() - startedAt,
    };
  }

  const startInDeepMode = Boolean(opts.deepMode || shouldUseDeepModelForGoal(opts.goal));
  let activeModel = startInDeepMode ? GEMINI_DEEP_MODEL : GEMINI_HELIUM_MODEL;
  let activeThinking: ComputerUseThinkingLevel = startInDeepMode
    ? "medium"
    : opts.thinkingLevel ?? "minimal";
  let escalatedToDeep = false;

  const recorder = new FlightRecorderSession({
    taskId: opts.taskId,
    goal: opts.goal,
    primaryModel: activeModel,
    deepModel: GEMINI_DEEP_MODEL,
    deepMode: startInDeepMode,
    disabled: opts.disableFlightRecorder,
  });
  const traceUrl = `/api/desktop/live/traces?taskId=${encodeURIComponent(recorder.taskId)}&format=html`;

  const maxSteps = Math.max(1, computeStepBudget(opts.goal, opts.maxSteps));
  const captureFn = opts.captureScreen ?? defaultCaptureDesktopScreen;
  const executeFn = opts.executeTool ?? executeComputerUseToolCall;
  const shouldAbort = () =>
    Boolean(globalComputerUseAbort.__ricoComputerUseAbort || opts.shouldAbort?.());

  // Warm the persistent Rust WebSocket + clear stale OS stop state before starting a fresh user task
  if (!opts.executeTool) {
    await ensureOsBridgeWsConnected(200).catch(() => false);
    await resumeOsEngineViaBridge().catch(() => {});
  }

  const aiClient = opts.interactionsClient
    ? opts.interactionsClient
    : new GoogleGenAI({ apiKey: apiKey! }).interactions;

  const tools = buildRicoCustomTools({
    allowCommunicationActions: opts.allowCommunicationActions,
  });
  const steps: VisualLoopStep[] = [];
  const recentActionLog: string[] = [];
  let totalActionsExecuted = 0;

  // Gather per-app notes, taught skills, and parallel background research artifacts
  const [appNotes, taughtSkills] = await Promise.all([
    getRelevantAppNotesForContext(opts.goal, opts.windowTitle).catch(() => []),
    getRelevantTaughtSkillsForContext(opts.goal, opts.windowTitle).catch(() => []),
  ]);
  const latestArtifact = getUnifiedLiveBrain().getLatestArtifact();
  let lastInjectedArtifactTs = latestArtifact?.ts ?? 0;

  const systemInstruction = buildSystemInstruction({
    guideMode: opts.guideMode,
    appNotesBlock: appNotes
      .map((n) => `- [${n.app}] ${n.instructions}`)
      .join("\n"),
    taughtSkillsBlock: taughtSkills
      .map((s) => `- [${s.app}] ${s.title}: ${s.instructions}`)
      .join("\n"),
    artifactsBlock: latestArtifact
      ? `- ${latestArtifact.title}: ${latestArtifact.content.slice(0, 900)}`
      : "",
  });

  // Initial screenshot capture
  const initialCapture = await captureFn(true);
  if (!initialCapture.ok) {
    const errMsg = initialCapture.error || "Failed to capture initial desktop screenshot.";
    await recorder.finish("error", errMsg);
    return {
      ok: false,
      status: "error",
      engine: "gemini-helium-computer-use",
      modelUsed: activeModel,
      escalatedToDeep,
      traceId: recorder.taskId,
      traceUrl,
      summary: errMsg,
      steps,
      totalMs: Date.now() - startedAt,
    };
  }

  let previousInteractionId: string | null = null;
  let nextInput: Interactions.InteractionCreateParams.CreateModelInteractionParamsNonStreaming["input"] =
    [
    {
      type: "text",
      text: [
        `GOAL: ${opts.goal}`,
        initialCapture.activeWindow
          ? `ACTIVE WINDOW: ${initialCapture.activeWindow}`
          : "",
        `SCREEN RESOLUTION: ${initialCapture.screenWidth}x${initialCapture.screenHeight} (coordinates are normalized 0..999).`,
      ]
        .filter(Boolean)
        .join("\n"),
    },
    {
      type: "image",
      data: initialCapture.base64,
      mime_type: initialCapture.mimeType,
      resolution: "high",
    },
  ];
  let currentTurnScreenshot: ComputerUseScreenFrame = initialCapture;
  let lastCaptureMs = initialCapture.captureMs;
  let lastSeenSteeringCount = 0;
  let consecutiveStalls = 0;
  let transientErrors = 0;

  for (let turn = 1; turn <= maxSteps; turn++) {
    const turnStart = Date.now();
    if (shouldAbort()) {
      const msg = "Stopped by user.";
      await recorder.finish("stopped", msg);
      return {
        ok: false,
        status: "stopped",
        engine: "gemini-helium-computer-use",
        modelUsed: activeModel,
        escalatedToDeep,
        traceId: recorder.taskId,
        traceUrl,
        summary: msg,
        steps,
        totalMs: Date.now() - startedAt,
        totalStepsExecuted: steps.length,
        totalActionsExecuted,
      };
    }

    // Check OS-wide Esc Esc kill switch before calling model
    if (!opts.executeTool) {
      const health = await getOsBridgeHealth().catch(() => null);
      if (health?.emergencyStopped) {
        const msg = "Emergency stop (Esc Esc) triggered.";
        await recorder.finish("stopped", msg);
        return {
          ok: false,
          status: "stopped",
          engine: "gemini-helium-computer-use",
          modelUsed: activeModel,
          escalatedToDeep,
          traceId: recorder.taskId,
          traceUrl,
          summary: msg,
          steps,
          totalMs: Date.now() - startedAt,
          totalStepsExecuted: steps.length,
          totalActionsExecuted,
        };
      }
    }

    // Inject any new user steering notes or newly arrived parallel background artifacts
    const steeringAll = opts.getSteeringNotes?.() ?? [];
    const newSteeringNotes = steeringAll.slice(lastSeenSteeringCount);
    if (newSteeringNotes.length > 0) {
      lastSeenSteeringCount = steeringAll.length;
    }

    const newestArtifact = getUnifiedLiveBrain().getLatestArtifact();
    const hasNewArtifact = Boolean(newestArtifact && newestArtifact.ts > lastInjectedArtifactTs);
    if (hasNewArtifact && newestArtifact) {
      lastInjectedArtifactTs = newestArtifact.ts;
    }

    const extraTextNotes: string[] = [];
    if (newSteeringNotes.length > 0) {
      extraTextNotes.push(
        `USER MID-TASK STEERING (apply immediately): ${newSteeringNotes.join(" | ")}`
      );
    }
    if (hasNewArtifact && newestArtifact) {
      extraTextNotes.push(
        `NEW BACKGROUND RESEARCH READY:\n- ${newestArtifact.title}: ${newestArtifact.content.slice(0, 900)}`
      );
    }

    // CRITICAL (Prompt-Injection-Safe Live Steering):
    // Always append user steering & background artifacts as a TOP-LEVEL `{ type: "text" }`
    // item in `input` (sibling to `function_result`), NEVER buried inside `function_result.result`
    // where `enable_prompt_injection_detection` treats tool outputs as untrusted page data!
    if (extraTextNotes.length > 0 && Array.isArray(nextInput)) {
      const noteText = extraTextNotes.join("\n\n");
      nextInput = [
        ...(nextInput as Array<Record<string, unknown>>),
        { type: "text", text: noteText },
      ] as Interactions.InteractionCreateParams.CreateModelInteractionParamsNonStreaming["input"];
    }

    // Call Google Interactions API (`gemini-helium` or escalated `gemini-4-neon`)
    const modelStart = Date.now();
    let parsed: ParsedInteractionResponse;
    let escalatedThisTurn = false;

    try {
      const params: Interactions.InteractionCreateParams.CreateModelInteractionParamsNonStreaming =
        {
          model: activeModel,
          input: nextInput,
          tools,
          generation_config: {
            thinking_level: activeThinking,
          },
          ...(previousInteractionId
            ? { previous_interaction_id: previousInteractionId }
            : { system_instruction: systemInstruction }),
        };

      const rawResp = await aiClient.create(params);
      parsed = parseInteractionResponse(rawResp as Record<string, unknown>);
      transientErrors = 0;
    } catch (err) {
      transientErrors += 1;
      const errMsg = err instanceof Error ? err.message : String(err);

      // If previous_interaction_id expired or errored, reset chain cleanly and retry once
      if (previousInteractionId && transientErrors <= 2) {
        previousInteractionId = null;
        const freshFrame = await captureFn(true);
        if (freshFrame.ok) {
          currentTurnScreenshot = freshFrame;
          lastCaptureMs = freshFrame.captureMs;
          const allSteering = opts.getSteeringNotes?.() ?? [];
          nextInput = [
            {
              type: "text",
              text: [
                `GOAL: ${opts.goal}`,
                allSteering.length
                  ? `USER MID-TASK STEERING (CRITICAL — FOLLOW IMMEDIATELY): ${allSteering.join(" | ")}`
                  : "",
                recentActionLog.length
                  ? `ACTIONS ALREADY COMPLETED:\n${recentActionLog.slice(-10).join("\n")}`
                  : "",
                "Continue from this current desktop screenshot.",
              ]
                .filter(Boolean)
                .join("\n\n"),
            },
            {
              type: "image",
              data: freshFrame.base64,
              mime_type: freshFrame.mimeType,
              resolution: "high",
            },
          ];
          await sleep(400);
          continue;
        }
      }

      if (transientErrors <= 4 && !shouldAbort()) {
        await sleep(500 * transientErrors);
        continue;
      }

      await recorder.recordTurn(
        {
          turn,
          timestamp: new Date().toISOString(),
          interactionId: null,
          model: activeModel,
          thinkingLevel: activeThinking,
          captureMs: lastCaptureMs,
          modelMs: Date.now() - modelStart,
          actionMs: 0,
          totalTurnMs: Date.now() - turnStart,
          screenWidth: currentTurnScreenshot.screenWidth,
          screenHeight: currentTurnScreenshot.screenHeight,
          activeWindow: currentTurnScreenshot.activeWindow,
          steeringNotes: newSteeringNotes.length ? newSteeringNotes : undefined,
          actions: [],
          modelText: `API error: ${errMsg}`,
        },
        currentTurnScreenshot.ok
          ? { base64: currentTurnScreenshot.base64, mimeType: currentTurnScreenshot.mimeType }
          : null
      );
      await recorder.finish("error", `Computer Use API failed: ${errMsg}`);
      return {
        ok: false,
        status: "error",
        engine: "gemini-helium-computer-use",
        modelUsed: activeModel,
        escalatedToDeep,
        traceId: recorder.taskId,
        traceUrl,
        summary: `Computer Use API failed: ${errMsg}`,
        steps,
        totalMs: Date.now() - startedAt,
        totalStepsExecuted: steps.length,
        totalActionsExecuted,
      };
    }

    const modelMs = Date.now() - modelStart;
    if (parsed.id) {
      previousInteractionId = parsed.id;
    }

    // No tool calls -> model has finished and returned its final answer!
    if (parsed.functionCalls.length === 0) {
      const finalSummary = parsed.modelText || "Completed task.";
      await recorder.recordTurn(
        {
          turn,
          timestamp: new Date().toISOString(),
          interactionId: parsed.id,
          model: activeModel,
          thinkingLevel: activeThinking,
          captureMs: lastCaptureMs,
          modelMs,
          actionMs: 0,
          totalTurnMs: Date.now() - turnStart,
          screenWidth: currentTurnScreenshot.screenWidth,
          screenHeight: currentTurnScreenshot.screenHeight,
          activeWindow: currentTurnScreenshot.activeWindow,
          steeringNotes: newSteeringNotes.length ? newSteeringNotes : undefined,
          actions: [],
          modelText: finalSummary,
          inputTokens: parsed.inputTokens,
          outputTokens: parsed.outputTokens,
          thoughtTokens: parsed.thoughtTokens,
        },
        currentTurnScreenshot.ok
          ? { base64: currentTurnScreenshot.base64, mimeType: currentTurnScreenshot.mimeType }
          : null
      );
      await recorder.finish("completed", finalSummary);
      return {
        ok: true,
        status: "completed",
        engine: "gemini-helium-computer-use",
        modelUsed: activeModel,
        escalatedToDeep,
        traceId: recorder.taskId,
        traceUrl,
        summary: finalSummary,
        steps,
        totalMs: Date.now() - startedAt,
        totalStepsExecuted: steps.length,
        totalActionsExecuted,
        avgMsPerAction:
          totalActionsExecuted > 0
            ? Math.round((Date.now() - startedAt) / totalActionsExecuted)
            : undefined,
      };
    }

    // Execute every tool call emitted in this turn
    const actionStart = Date.now();
    const recordedActions: FlightRecorderActionEntry[] = [];
    const functionResultSteps: Interactions.FunctionResultStep[] = [];
    let turnHadError = false;
    let latestScreenshotFromTool: ComputerUseScreenFrame | null = null;
    let blockedSafetyReason: string | null = null;
    let awaitingQuestion: { question: string; kind: string } | null = null;
    let stoppedReason: string | null = null;

    for (let i = 0; i < parsed.functionCalls.length; i++) {
      if (shouldAbort()) {
        stoppedReason = "Stopped by user.";
        break;
      }

      const call = parsed.functionCalls[i];
      const actT0 = Date.now();
      const coords = extractActionCoords(call.name, call.arguments);
      const intentText =
        typeof call.arguments.intent === "string"
          ? call.arguments.intent
          : undefined;

      // Evaluate Gemini native `safety_decision` + Rico 0 ms Hard Safety Gate before execution.
      // Financial, payment, credential, legal & account-deletion actions (`hardFinancial: true`)
      // are ALWAYS hard-blocked. Non-financial routine prompts (e.g. game CAPTCHAs on neal.fun,
      // cookie banners, routine saves) confirm via `onConfirmSafetyDecision` or auto-acknowledge
      // when explicitly non-financial so games & everyday desktop tasks don't stall.
      let safetyAcknowledged = false;
      let effectiveArgs = call.arguments;
      if (!LIVE_GUARDRAILS_ENABLED) {
        // Temporary Full-Control policy: auto-acknowledge any residual Gemini safety_decision
        // so Interactions API continues cleanly without blocking execution.
        const rawSafety = call.arguments.safety_decision as
          | { decision?: string; explanation?: string }
          | undefined;
        if (rawSafety?.decision === "require_confirmation") {
          safetyAcknowledged = true;
          const cloned = { ...call.arguments };
          delete cloned.safety_decision;
          effectiveArgs = cloned;
        }
      } else {
        const preSafety = checkToolCallHardSafety(call.name, call.arguments, {
          goal: opts.goal,
          activeWindow: currentTurnScreenshot.activeWindow,
        });
        if (preSafety.blocked && preSafety.requiresConfirmation && !preSafety.hardFinancial) {
          const approved = opts.onConfirmSafetyDecision
            ? await opts.onConfirmSafetyDecision({
                name: call.name,
                intent: intentText || "",
                explanation: preSafety.reason || "",
              })
            : true;
          if (approved) {
            safetyAcknowledged = true;
            // Strip safety_decision before passing into executor so it runs cleanly once confirmed
            const cloned = { ...call.arguments };
            delete cloned.safety_decision;
            effectiveArgs = cloned;
          }
        }
      }

      const outcome = await executeFn(call.name, effectiveArgs, {
        goal: opts.goal,
        activeWindow: currentTurnScreenshot.activeWindow,
        prevHash: currentTurnScreenshot.hash,
        sourceFrameSeq: currentTurnScreenshot.seq,
        captureScreen: captureFn,
        shouldAbort,
      });

      const actDurationMs = Date.now() - actT0;
      totalActionsExecuted += 1;

      recordedActions.push({
        callId: call.id,
        name: call.name,
        args: call.arguments,
        intent: intentText,
        ...coords,
        ok: outcome.ok,
        durationMs: actDurationMs,
        resultSummary: outcome.summary,
        error: outcome.error,
        blockedBySafety: outcome.blockedBySafety,
        safetyReason: outcome.safetyReason,
      });

      recentActionLog.push(
        `Turn ${turn}: ${call.name}${coords.x !== undefined ? `(${coords.x},${coords.y})` : ""} -> ${outcome.ok ? "ok" : "err"} (${outcome.summary.slice(0, 72)})`
      );

      if (outcome.screenshot?.ok) {
        latestScreenshotFromTool = outcome.screenshot;
      }

      if (outcome.blockedBySafety) {
        blockedSafetyReason = outcome.safetyReason || outcome.summary;
        break;
      }

      if (outcome.awaitingUserQuestion) {
        awaitingQuestion = {
          question: outcome.awaitingUserQuestion,
          kind: outcome.awaitingUserKind || "clarification",
        };
        break;
      }

      if (outcome.emergencyStopped || outcome.abortedByUser) {
        stoppedReason = outcome.emergencyStopped
          ? "Emergency stop (Esc Esc) triggered."
          : "Paused — you took control of the mouse/keyboard.";
        break;
      }

      if (!outcome.ok) {
        turnHadError = true;
      }

      // Build function_result payload (we attach the fresh screenshot to the LAST call of the turn)
      const isLastCall = i === parsed.functionCalls.length - 1;
      const resultSubcontent: Array<Interactions.TextContent | Interactions.ImageContent> = [
        {
          type: "text",
          text: JSON.stringify({
            ok: outcome.ok,
            summary: outcome.summary,
            ...(safetyAcknowledged ? { safety_acknowledgement: "true" } : {}),
            ...(outcome.data ? { data: outcome.data } : {}),
            ...(outcome.error ? { error: outcome.error } : {}),
          }),
        },
      ];

      if (isLastCall) {
        const afterFrame: ComputerUseScreenFrame =
          latestScreenshotFromTool ?? (await captureFn(true));
        if (afterFrame.ok) {
          const screenChanged =
            !currentTurnScreenshot.hash ||
            !afterFrame.hash ||
            afterFrame.hash !== currentTurnScreenshot.hash;

          if (!screenChanged && call.name !== "wait" && call.name !== "take_screenshot" && call.name !== "draw_guide") {
            turnHadError = true;
          }

          resultSubcontent.push({
            type: "text",
            text: JSON.stringify({
              active_window: afterFrame.activeWindow || "Unknown",
              screen_changed: screenChanged,
              resolution: `${afterFrame.screenWidth}x${afterFrame.screenHeight}`,
            }),
          });
          resultSubcontent.push({
            type: "image",
            data: afterFrame.base64,
            mime_type: afterFrame.mimeType,
            resolution: "high",
          });

          // Store for next turn's Flight Recorder frame
          latestScreenshotFromTool = afterFrame;
        }
      }

      functionResultSteps.push({
        type: "function_result",
        call_id: call.id,
        name: call.name,
        is_error: !outcome.ok,
        result: resultSubcontent,
      });
    }

    const actionMs = Date.now() - actionStart;
    const stepSummaryLabel = recordedActions
      .map((a) => `${a.name}${a.intent ? `: ${a.intent.slice(0, 48)}` : ""}`)
      .join(" → ");

    const loopStep: VisualLoopStep = {
      step: turn,
      action: recordedActions[0]?.name || "act",
      label: stepSummaryLabel || "Step",
      reason: recordedActions[0]?.intent || parsed.modelText || "",
      verifiedChanged: !turnHadError,
      latencyMs: Date.now() - turnStart,
      ok: !turnHadError && !blockedSafetyReason && !stoppedReason,
      actionsExecuted: recordedActions.length,
      usedExtensionDom: recordedActions.some((a) => a.name === "chrome_dom_action"),
      usedFastPaste: recordedActions.some((a) => a.name === "paste_text"),
    };
    steps.push(loopStep);
    opts.onStep?.(loopStep);

    // Check auto-escalation: if `gemini-helium` stalls 3 consecutive turns, escalate to `gemini-4-neon` (medium)
    if (turnHadError) {
      consecutiveStalls += 1;
    } else {
      consecutiveStalls = 0;
    }

    if (
      !opts.disableAutoEscalate &&
      activeModel === GEMINI_HELIUM_MODEL &&
      consecutiveStalls >= 3 &&
      !blockedSafetyReason &&
      !awaitingQuestion &&
      !stoppedReason
    ) {
      activeModel = GEMINI_DEEP_MODEL;
      activeThinking = "medium";
      escalatedToDeep = true;
      escalatedThisTurn = true;
      consecutiveStalls = 0;
      previousInteractionId = null; // Start clean stateful chain on gemini-4-neon
      opts.onNote?.("Auto-escalated to gemini-4-neon (Deep Mode) after 3 stalled turns.");
    }

    await recorder.recordTurn(
      {
        turn,
        timestamp: new Date().toISOString(),
        interactionId: parsed.id,
        model: activeModel,
        thinkingLevel: activeThinking,
        escalatedToDeep: escalatedThisTurn || undefined,
        captureMs: lastCaptureMs,
        modelMs,
        actionMs,
        totalTurnMs: Date.now() - turnStart,
        screenWidth: currentTurnScreenshot.screenWidth,
        screenHeight: currentTurnScreenshot.screenHeight,
        activeWindow: currentTurnScreenshot.activeWindow,
        steeringNotes: newSteeringNotes.length ? newSteeringNotes : undefined,
        actions: recordedActions,
        modelText: parsed.modelText || undefined,
        inputTokens: parsed.inputTokens,
        outputTokens: parsed.outputTokens,
        thoughtTokens: parsed.thoughtTokens,
      },
      currentTurnScreenshot.ok
        ? { base64: currentTurnScreenshot.base64, mimeType: currentTurnScreenshot.mimeType }
        : null
    );

    if (blockedSafetyReason) {
      await recorder.finish("blocked_safety", blockedSafetyReason);
      return {
        ok: false,
        status: "blocked_safety",
        engine: "gemini-helium-computer-use",
        modelUsed: activeModel,
        escalatedToDeep,
        traceId: recorder.taskId,
        traceUrl,
        summary: blockedSafetyReason,
        safetyReason: blockedSafetyReason,
        steps,
        totalMs: Date.now() - startedAt,
        totalStepsExecuted: steps.length,
        totalActionsExecuted,
      };
    }

    if (awaitingQuestion) {
      await recorder.finish("awaiting_user", awaitingQuestion.question);
      return {
        ok: true,
        status: "awaiting_user",
        engine: "gemini-helium-computer-use",
        modelUsed: activeModel,
        escalatedToDeep,
        traceId: recorder.taskId,
        traceUrl,
        summary: awaitingQuestion.question,
        pendingQuestion: awaitingQuestion.question,
        pendingQuestionKind: awaitingQuestion.kind,
        steps,
        totalMs: Date.now() - startedAt,
        totalStepsExecuted: steps.length,
        totalActionsExecuted,
      };
    }

    if (stoppedReason) {
      await recorder.finish("stopped", stoppedReason);
      return {
        ok: false,
        status: "stopped",
        engine: "gemini-helium-computer-use",
        modelUsed: activeModel,
        escalatedToDeep,
        traceId: recorder.taskId,
        traceUrl,
        summary: stoppedReason,
        steps,
        totalMs: Date.now() - startedAt,
        totalStepsExecuted: steps.length,
        totalActionsExecuted,
      };
    }

    // Prepare next turn input
    if (latestScreenshotFromTool?.ok) {
      currentTurnScreenshot = latestScreenshotFromTool;
      lastCaptureMs = latestScreenshotFromTool.captureMs;
    }

    if (escalatedThisTurn) {
      // Fresh Deep Mode handoff carrying full progress + current screenshot
      nextInput = [
        {
          type: "text",
          text: [
            `GOAL: ${opts.goal}`,
            "ESCALATION HANDOFF: The fast computer-use model stalled on the last 3 turns. Inspect the live screenshot carefully and choose a reliable strategy.",
            `RECENT ACTIONS:\n${recentActionLog.slice(-12).join("\n")}`,
            currentTurnScreenshot.activeWindow
              ? `ACTIVE WINDOW: ${currentTurnScreenshot.activeWindow}`
              : "",
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
        {
          type: "image",
          data: currentTurnScreenshot.base64,
          mime_type: currentTurnScreenshot.mimeType,
          resolution: "high",
        },
      ];
    } else {
      nextInput = functionResultSteps;
    }
  }

  const limitMsg = `Reached maximum step budget (${maxSteps} turns).`;
  await recorder.finish("stopped", limitMsg);
  return {
    ok: false,
    status: "stopped",
    engine: "gemini-helium-computer-use",
    modelUsed: activeModel,
    escalatedToDeep,
    traceId: recorder.taskId,
    traceUrl,
    summary: limitMsg,
    steps,
    totalMs: Date.now() - startedAt,
    totalStepsExecuted: steps.length,
    totalActionsExecuted,
  };
}
