import path from "node:path";
import { getRelevantAppNotesForContext } from "./app-notes";
import { getChromeExtensionBridge } from "./extension-bridge";
import { getConfiguredGeminiApiKey } from "./gemini-decision-client";
import { getUnifiedLiveBrain } from "./live-brain";
import { getLiveControlManager } from "./live-session-manager";
import {
  backgroundClickOsViaBridge,
  backgroundTypeOsViaBridge,
  captureOsScreenViaBridge,
  driveClickOsViaBridge,
  driveHotkeyOsViaBridge,
  driveTypeOsViaBridge,
  focusOsWindowViaBridge,
  getOsBridgeHealth,
  launchChromeWithExtensionViaBridge,
  launchOsAppViaBridge,
  readOsUiaTreeViaBridge,
  resumeOsEngineViaBridge,
  stopOsEngineViaBridge,
  waitForOsSettleViaBridge,
  type OsBridgeUiaNode,
} from "./os-bridge-client";
import type { LivePendingApproval } from "./types";

export type PlannerStatus =
  | "idle"
  | "running"
  | "paused_message"
  | "paused_safety"
  | "completed"
  | "stopped"
  | "error";

export type PlannerExecutionLane =
  | "chrome-fast-lane"
  | "os-background-uia"
  | "os-drive"
  | "hybrid";

export interface PlannerStepLog {
  stepNumber: number;
  timestamp: string;
  lane: PlannerExecutionLane;
  action: string;
  summary: string;
  ok: boolean;
  latencyMs: number;
}

export interface PlannerPendingMessage {
  id: string;
  app: "WhatsApp" | "Slack" | "Email";
  recipient: string;
  message: string;
  totalSeconds: number;
  deliveryMode: "os-uia-or-drive" | "chrome-fast-lane" | "dry-run";
  windowTitle?: string;
  sendTargetRef?: string;
}

export interface PlannerRunSnapshot {
  runId: string | null;
  goal: string;
  status: PlannerStatus;
  activeLane: PlannerExecutionLane;
  currentStep: number;
  maxSteps: number;
  extensionConnected: boolean;
  osBridgeAvailable: boolean;
  lastMessage: string;
  steeringNotes: string[];
  steps: PlannerStepLog[];
  pendingMessage: PlannerPendingMessage | null;
  pendingApproval: LivePendingApproval | null;
  totalCostUsd: number;
  startedAt: number | null;
  updatedAt: number;
  error: string | null;
}

export interface ParsedWhatsAppGoal {
  recipient: string;
  message: string;
}

export interface ParsedCanvaGoal {
  searchQuery: string;
  openFirstTemplate: boolean;
  fromScratch: boolean;
}

export interface StartPlanOptions {
  goal: string;
  maxSteps?: number;
  memoryMd?: string;
  /** When true, runs real launch/UIA inspection & countdown pause without sending live Drive keystrokes. */
  dryRun?: boolean;
}

interface HighLevelPlanAction {
  op:
    | "launch_app"
    | "chrome_open"
    | "chrome_fast_hands"
    | "uia_inspect"
    | "uia_click"
    | "uia_type"
    | "drive_hotkey"
    | "drive_type"
    | "wait_ms"
    | "pause_message"
    | "done";
  target?: string;
  text?: string;
  url?: string;
  windowTitle?: string;
  recipient?: string;
  app?: string;
  ms?: number;
  reason?: string;
}

function nowTime(): string {
  return new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 0 ms deterministic parser for real WhatsApp messaging intents, e.g.:
 * - "Open WhatsApp, write message to Wasiq: Hey Wasiq, Rico MVP is done"
 * - "Message Ali on WhatsApp saying I'll be 5 mins late"
 * - "Send WhatsApp to Sara: meeting moved to 4pm"
 */
export function parseWhatsAppGoal(goal: string): ParsedWhatsAppGoal | null {
  const clean = goal.trim();
  if (!/\bwhats\s?app\b/i.test(clean)) return null;

  const colonMatch = clean.match(
    /(?:write\s+(?:a\s+)?message\s+to|message|send(?:\s+(?:a\s+)?(?:whatsapp|message))?\s+to|text)\s+([A-Za-z0-9 ._'-]{1,42}?)\s*[:,-]\s*(.+)$/i
  );
  if (colonMatch) {
    const recipient = colonMatch[1].replace(/\bon\s+whats\s?app\b/i, "").trim();
    const message = colonMatch[2].replace(/^["'“]|["'”]$/g, "").trim();
    if (recipient && message) return { recipient, message };
  }

  const sayingMatch = clean.match(
    /(?:write\s+(?:a\s+)?message\s+to|message|send(?:\s+(?:a\s+)?(?:whatsapp|message))?\s+to|text)\s+([A-Za-z0-9 ._'-]{1,42}?)\s+(?:on\s+whats\s?app\s+)?(?:saying|that|with)\s+(.+)$/i
  );
  if (sayingMatch) {
    const recipient = sayingMatch[1].replace(/\bon\s+whats\s?app\b/i, "").trim();
    const message = sayingMatch[2].replace(/^["'“]|["'”]$/g, "").trim();
    if (recipient && message) return { recipient, message };
  }

  return null;
}

/**
 * 0 ms deterministic parser ONLY for EXPLICIT Canva template search goals, e.g.:
 * - "Open Chrome, go to Canva, search pitch deck template"
 * Non-template Canva creation/editing ("create presentation from scratch", "make a slide",
 * "style this Canva doc") returns `null` so it flows cleanly through the Unified Live Brain
 * without ever hijacking the user to `/templates/`.
 */
export function parseCanvaGoal(goal: string): ParsedCanvaGoal | null {
  const clean = goal.trim();
  if (!/\bcanva\b/i.test(clean)) return null;

  const fromScratch =
    /\b(from\s+scratch|blank|empty|without\s+template|no\s+template|start\s+fresh)\b/i.test(
      clean
    );
  if (fromScratch) return null;

  // Only match when the user explicitly asks to search/find/browse templates!
  const explicitTemplateSearch =
    /\b(template|templates)\b/i.test(clean) &&
    /\b(search|find|browse|look\s+for)\b/i.test(clean);
  if (!explicitTemplateSearch) return null;

  const searchMatch = clean.match(
    /(?:search(?:\s+for)?|find|browse|look\s+for)\s+(?:a\s+|an\s+)?(.+?)(?:\s+on\s+canva)?$/i
  );
  const rawQuery = searchMatch?.[1]?.trim() || "pitch deck template";
  const openFirstTemplate = /\b(open|use|pick)\b/i.test(clean);
  return {
    searchQuery: rawQuery.slice(0, 80),
    openFirstTemplate,
    fromScratch: false,
  };
}

/**
 * Parses mid-task steering corrections like:
 * - "actually send it to Ali instead"
 * - "change message to We launch tomorrow"
 */
export function applySteeringToWhatsApp(
  current: ParsedWhatsAppGoal,
  steering: string
): { updated: ParsedWhatsAppGoal; changedField: "recipient" | "message" | "none" } {
  const clean = steering.trim();
  const recipientMatch = clean.match(
    /(?:send(?:\s+it)?\s+to|message|recipient(?:\s+to)?)\s+([A-Za-z0-9 ._'-]{1,40}?)(?:\s+instead)?$/i
  );
  if (recipientMatch) {
    const nextRecipient = recipientMatch[1].trim();
    if (nextRecipient && nextRecipient.toLowerCase() !== current.recipient.toLowerCase()) {
      return {
        updated: { ...current, recipient: nextRecipient },
        changedField: "recipient",
      };
    }
  }

  const msgMatch = clean.match(
    /(?:change\s+(?:the\s+)?message\s+to|say|write|text)\s*[:,-]?\s*(.+)$/i
  );
  if (msgMatch) {
    const nextMsg = msgMatch[1].replace(/^["'“]|["'”]$/g, "").trim();
    if (nextMsg) {
      return {
        updated: { ...current, message: nextMsg },
        changedField: "message",
      };
    }
  }

  return { updated: current, changedField: "none" };
}

function tryParseActionLine(rawLine: string): HighLevelPlanAction | null {
  const cleaned = rawLine
    .trim()
    .replace(/^```(?:json|ndjson)?/i, "")
    .replace(/```$/, "")
    .replace(/,$/, "")
    .trim();
  if (!cleaned.startsWith("{") || !cleaned.endsWith("}")) return null;
  try {
    const obj = JSON.parse(cleaned) as Partial<HighLevelPlanAction>;
    if (obj && typeof obj.op === "string") {
      return obj as HighLevelPlanAction;
    }
  } catch {
    // ignore partial or malformed line
  }
  return null;
}

/**
 * True line-by-line SSE streaming planner on `gemini-4-hydrogen` (`streamGenerateContent?alt=sse`).
 * Yields Action #1 the exact millisecond its newline arrives — while Hydrogen is still generating
 * Action #2 and #3 — eliminating full-response wait latency (matching & beating Freefall).
 */
async function* streamPlanActionsWithHydrogen(opts: {
  goal: string;
  steeringNotes: string[];
  extensionConnected: boolean;
  osBridgeAvailable: boolean;
  memoryMd?: string;
  appNotesBlock?: string;
}): AsyncGenerator<HighLevelPlanAction> {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) {
    yield {
      op: "chrome_fast_hands",
      text: opts.goal,
      reason: "Offline fallback directly to Fast Hands",
    };
    yield { op: "done", reason: "Completed fallback execution" };
    return;
  }

  const prompt = [
    "You are Rico's Line-by-Line Streaming Whole-PC & Real Chrome Planner.",
    `Goal: ${opts.goal}`,
    opts.steeringNotes.length > 0
      ? `LIVE USER STEERING (highest priority — adapt immediately): ${opts.steeringNotes.join(" | ")}`
      : "",
    opts.appNotesBlock ? `PER-APP CUSTOM INSTRUCTIONS:\n${opts.appNotesBlock}` : "",
    `Runtime: Real Chrome Extension paired=${opts.extensionConnected}, Native Windows OS Engine=${opts.osBridgeAvailable}.`,
    opts.memoryMd ? `User MEMORY.md:\n${opts.memoryMd.slice(0, 600)}` : "",
    "Output NDJSON ONLY — one compact JSON object per line, NO markdown fences, NO surrounding array brackets.",
    "Valid line shapes:",
    '{"op":"launch_app","app":"chrome|whatsapp|excel|vscode|opencode|downloads|notepad","reason":"..."}',
    '{"op":"chrome_open","url":"https://...","reason":"..."}',
    '{"op":"chrome_fast_hands","text":"sub-goal for Fast Hands DOM+Eyes","reason":"..."}',
    '{"op":"uia_inspect","windowTitle":"WhatsApp|Excel|...","reason":"..."}',
    '{"op":"uia_click","windowTitle":"...","target":"button or @uN","reason":"..."}',
    '{"op":"uia_type","windowTitle":"...","target":"input or @uN","text":"...","reason":"..."}',
    '{"op":"drive_hotkey","text":"Ctrl+F|Enter|Ctrl+L","reason":"..."}',
    '{"op":"drive_type","text":"...","reason":"..."}',
    '{"op":"pause_message","app":"WhatsApp|Slack|Email","recipient":"...","text":"...","reason":"3s countdown before sending"}',
    '{"op":"done","reason":"..."}',
    "RULE: Never auto-send a message without emitting pause_message first.",
  ]
    .filter(Boolean)
    .join("\n");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  let yieldedCount = 0;

  try {
    const res = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse",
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
            temperature: 0.15,
            maxOutputTokens: 2048,
            thinkingConfig: { thinkingLevel: "LOW" },
          },
        }),
      }
    );

    if (!res.ok || !res.body) {
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";
    let textLineBuffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });

      const events = sseBuffer.split("\n");
      sseBuffer = events.pop() ?? "";

      for (const rawSseLine of events) {
        const trimmed = rawSseLine.trim();
        if (!trimmed.startsWith("data:")) continue;
        const jsonPayload = trimmed.slice(5).trim();
        if (!jsonPayload || jsonPayload === "[DONE]") continue;

        try {
          const chunk = JSON.parse(jsonPayload) as {
            candidates?: Array<{
              content?: { parts?: Array<{ text?: string; thought?: boolean }> };
            }>;
          };
          const parts = chunk.candidates?.[0]?.content?.parts ?? [];
          for (const part of parts) {
            if (part.thought || typeof part.text !== "string") continue;
            textLineBuffer += part.text;
            let nlIdx = textLineBuffer.indexOf("\n");
            while (nlIdx !== -1) {
              const line = textLineBuffer.slice(0, nlIdx);
              textLineBuffer = textLineBuffer.slice(nlIdx + 1);
              const act = tryParseActionLine(line);
              if (act) {
                yieldedCount += 1;
                yield act;
              }
              nlIdx = textLineBuffer.indexOf("\n");
            }
          }
        } catch {
          // ignore partial SSE event
        }
      }
    }

    if (textLineBuffer.trim()) {
      const finalAct = tryParseActionLine(textLineBuffer);
      if (finalAct) {
        yieldedCount += 1;
        yield finalAct;
      }
    }
  } catch {
    // stream aborted or timed out
  } finally {
    clearTimeout(timer);
    if (yieldedCount === 0) {
      yield {
        op: "chrome_fast_hands",
        text: opts.goal,
        reason: "Fallback directly to Fast Hands",
      };
      yield { op: "done", reason: "Finished" };
    }
  }
}

function findBestUiaNode(
  elements: OsBridgeUiaNode[],
  keywords: string[],
  preferValuePattern = false
): OsBridgeUiaNode | null {
  let best: OsBridgeUiaNode | null = null;
  let bestScore = 0;

  for (const el of elements) {
    if (!el.is_enabled || el.is_offscreen || el.is_sensitive) continue;
    const hay = `${el.name} ${el.automation_id} ${el.control_type}`.toLowerCase();
    let score = 0;
    for (const kw of keywords) {
      if (hay.includes(kw.toLowerCase())) score += 4;
    }
    if (preferValuePattern && (el.supports_value || el.control_type === "Edit" || el.control_type === "Document")) {
      score += 3;
    }
    if (!preferValuePattern && el.supports_invoke) {
      score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }

  return bestScore >= 4 ? best : null;
}

class ContinuousStreamingPlanner {
  private runId: string | null = null;
  private goal = "";
  private status: PlannerStatus = "idle";
  private activeLane: PlannerExecutionLane = "chrome-fast-lane";
  private currentStep = 0;
  private maxSteps = 25;
  private extensionConnected = false;
  private osBridgeAvailable = false;
  private lastMessage = "Ready for Whole-PC & Real Chrome multi-step tasks.";
  private steeringNotes: string[] = [];
  private steeringQueue: string[] = [];
  private steps: PlannerStepLog[] = [];
  private pendingMessage: PlannerPendingMessage | null = null;
  private confirmedMessageIds = new Set<string>();
  private pendingApproval: LivePendingApproval | null = null;
  private totalCostUsd = 0;
  private startedAt: number | null = null;
  private updatedAt = Date.now();
  private error: string | null = null;
  private aborted = false;
  private listeners = new Set<(snap: PlannerRunSnapshot) => void>();

  public subscribe(listener: (snap: PlannerRunSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitUpdate(): void {
    this.updatedAt = Date.now();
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
   * Smart 40 ms change-gated UI settle wait (inspired by voxl /wait).
   * Replaces blind sleep(900/650/420) waits: polls the fast persistent DXGI frame hash
   * every 40 ms and returns immediately once the UI paints a change and settles.
   */
  private async waitForUiSettle(maxMs: number, minMs = 25): Promise<void> {
    if (!this.osBridgeAvailable) {
      await sleep(Math.min(maxMs, Math.max(minMs, 60)));
      return;
    }
    const settled = await waitForOsSettleViaBridge({
      minWaitMs: minMs,
      maxWaitMs: maxMs,
      settleMs: 40,
    }).catch(() => null);
    if (settled?.ok) return;

    const deadline = Date.now() + maxMs;
    await sleep(minMs);
    let sawChange = false;
    while (Date.now() < deadline) {
      if (this.aborted || this.status === "stopped") return;
      const probe = await captureOsScreenViaBridge({ maxWidth: 480, force: false });
      if (!probe?.ok) {
        await sleep(35);
        continue;
      }
      if (probe.changed) {
        sawChange = true;
        await sleep(35);
        continue;
      }
      if (sawChange) {
        // Screen updated and has now settled for >= 35 ms!
        return;
      }
      await sleep(35);
    }
  }

  public getSnapshot(): PlannerRunSnapshot {
    return {
      runId: this.runId,
      goal: this.goal,
      status: this.status,
      activeLane: this.activeLane,
      currentStep: this.currentStep,
      maxSteps: this.maxSteps,
      extensionConnected: this.extensionConnected,
      osBridgeAvailable: this.osBridgeAvailable,
      lastMessage: this.lastMessage,
      steeringNotes: [...this.steeringNotes],
      steps: this.steps.slice(-50),
      pendingMessage: this.pendingMessage,
      pendingApproval: this.pendingApproval,
      totalCostUsd: Number(this.totalCostUsd.toFixed(6)),
      startedAt: this.startedAt,
      updatedAt: this.updatedAt,
      error: this.error,
    };
  }

  private pushStep(
    lane: PlannerExecutionLane,
    action: string,
    summary: string,
    ok: boolean,
    latencyMs: number
  ): void {
    this.currentStep += 1;
    this.activeLane = lane;
    this.lastMessage = summary;
    this.steps.push({
      stepNumber: this.currentStep,
      timestamp: nowTime(),
      lane,
      action,
      summary,
      ok,
      latencyMs,
    });
    this.emitUpdate();
  }

  private async checkAbortedOrOsStop(): Promise<boolean> {
    if (this.aborted || this.status === "stopped") return true;
    if (this.osBridgeAvailable) {
      const h = await getOsBridgeHealth();
      if (h?.emergencyStopped) {
        this.status = "stopped";
        this.lastMessage = "Halted by global Esc Esc Emergency Stop.";
        this.aborted = true;
        this.emitUpdate();
        return true;
      }
      if (h?.userTookOver) {
        this.status = "stopped";
        this.lastMessage = "Paused — you took over mouse/keyboard control.";
        this.aborted = true;
        this.emitUpdate();
        return true;
      }
    }
    return false;
  }

  /**
   * Auto-pairs with user's Real Chrome first (never traps users in hidden headless Playwright).
   */
  public async ensureRealChromeLane(targetUrl?: string): Promise<{
    engine: "your-chrome" | "visible-chrome";
    message: string;
  }> {
    const extBridge = getChromeExtensionBridge();
    await extBridge.ensureStarted();
    const extStatus = extBridge.getStatus();
    this.extensionConnected = extStatus.connected;

    if (extStatus.connected) {
      if (targetUrl) {
        await extBridge.openTab(targetUrl);
      }
      return {
        engine: "your-chrome",
        message: targetUrl
          ? `Opened ${targetUrl} in your real logged-in Chrome (Fast Lane).`
          : "Connected to your real logged-in Chrome (Fast Lane).",
      };
    }

    // Try opening user's real Chrome with Rico Extension if OS bridge is running
    const osHealth = await getOsBridgeHealth();
    this.osBridgeAvailable = Boolean(osHealth?.ok);
    if (this.osBridgeAvailable) {
      const extDist = path.resolve(process.cwd(), "extension", "dist");
      await launchChromeWithExtensionViaBridge({
        extensionDir: extDist,
        url: targetUrl,
      });
      // Give the extension 1.2s to auto-pair on ws://127.0.0.1:3010/ws/extension
      for (let i = 0; i < 6; i++) {
        await sleep(200);
        if (extBridge.getStatus().connected) {
          this.extensionConnected = true;
          return {
            engine: "your-chrome",
            message: "Auto-paired your real Chrome with Rico Extension Fast Lane!",
          };
        }
      }
    }

    // Visible headed Chrome fallback (never hidden headless!)
    const manager = getLiveControlManager();
    await manager.startSession({
      url: targetUrl,
      headed: true,
      browserTarget: "auto",
      eyesMode: "auto",
      speedMode: "turbo",
    });

    return {
      engine: "visible-chrome",
      message: targetUrl
        ? `Opened ${targetUrl} in visible Chrome (Fast Hands + Eyes).`
        : "Visible Chrome Fast Hands + Eyes ready.",
    };
  }

  /**
   * Starts a continuous multi-step run (20–50 steps) in the background so callers can
   * stream progress and send live mid-task steering instructions without blocking.
   */
  public async startPlan(opts: StartPlanOptions): Promise<PlannerRunSnapshot> {
    this.aborted = false;
    this.runId = `plan-${Date.now()}`;
    this.goal = opts.goal.trim();
    this.status = "running";
    this.currentStep = 0;
    this.maxSteps = Math.max(5, Math.min(50, opts.maxSteps ?? 25));
    this.steeringNotes = [];
    this.steeringQueue = [];
    this.steps = [];
    this.pendingMessage = null;
    this.pendingApproval = null;
    this.totalCostUsd = 0;
    this.startedAt = Date.now();
    this.updatedAt = Date.now();
    this.error = null;
    this.lastMessage = `Starting continuous plan: "${this.goal}"`;

    const extBridge = getChromeExtensionBridge();
    await extBridge.ensureStarted();
    this.extensionConnected = extBridge.getStatus().connected;
    const osHealth = await getOsBridgeHealth();
    this.osBridgeAvailable = Boolean(osHealth?.ok);
    if (this.osBridgeAvailable) {
      await resumeOsEngineViaBridge();
    }

    // Launch background async execution (non-blocking for live polling + steering!)
    void this.executePlanLoop(opts);

    return this.getSnapshot();
  }

  /**
   * Injects a live mid-task steering instruction ("actually send it to Ali instead",
   * "make it dark minimal", "stop") while Rico is actively executing.
   */
  public steer(instruction: string): PlannerRunSnapshot {
    const clean = instruction.trim();
    if (!clean) return this.getSnapshot();

    if (/^(stop|cancel|abort|halt)$/i.test(clean)) {
      return this.stop();
    }

    getUnifiedLiveBrain().bumpSteeringRevision("planner_steer", clean);
    this.steeringNotes.push(clean);
    this.steeringQueue.push(clean);
    this.updatedAt = Date.now();

    // If paused on a pending message countdown, apply steering directly to the draft!
    if (this.status === "paused_message" && this.pendingMessage) {
      const steered = applySteeringToWhatsApp(
        {
          recipient: this.pendingMessage.recipient,
          message: this.pendingMessage.message,
        },
        clean
      );
      if (steered.changedField !== "none") {
        this.pendingMessage = {
          ...this.pendingMessage,
          recipient: steered.updated.recipient,
          message: steered.updated.message,
          totalSeconds: 3,
        };
        this.pushStep(
          this.activeLane,
          "steer",
          `Steered live: updated ${steered.changedField} → "${
            steered.changedField === "recipient"
              ? steered.updated.recipient
              : steered.updated.message
          }"`,
          true,
          1
        );
      }
    } else {
      this.pushStep(
        this.activeLane,
        "steer",
        `Mid-task steering queued: "${clean}"`,
        true,
        1
      );
    }

    return this.getSnapshot();
  }

  /**
   * Confirms a paused 3-second reversible message countdown and actually dispatches Enter / Send.
   */
  public async confirmPendingMessage(id?: string): Promise<PlannerRunSnapshot> {
    const pending = this.pendingMessage;
    if (!pending || (id && pending.id !== id)) {
      return this.getSnapshot();
    }
    if (this.confirmedMessageIds.has(pending.id)) {
      return this.getSnapshot();
    }
    this.confirmedMessageIds.add(pending.id);
    if (this.confirmedMessageIds.size > 64) {
      const oldest = this.confirmedMessageIds.values().next().value;
      if (oldest) this.confirmedMessageIds.delete(oldest);
    }

    const t0 = performance.now();
    this.pendingMessage = null;

    if (pending.deliveryMode === "dry-run") {
      this.pushStep(
        "os-background-uia",
        "send_message",
        `[Dry-Run Verified] Ready to send to ${pending.recipient} on ${pending.app}: "${pending.message}"`,
        true,
        Math.round(performance.now() - t0)
      );
      this.status = "completed";
      this.emitUpdate();
      return this.getSnapshot();
    }

    if (pending.deliveryMode === "os-uia-or-drive") {
      let sentViaBackground = false;
      if (pending.sendTargetRef) {
        const bg = await backgroundClickOsViaBridge({
          title: pending.windowTitle || pending.app,
          target: pending.sendTargetRef,
        });
        sentViaBackground = Boolean(bg?.ok);
      }
      if (!sentViaBackground) {
        await focusOsWindowViaBridge({ title: pending.windowTitle || pending.app });
        await driveHotkeyOsViaBridge("Enter", {
          targetTitle: pending.windowTitle || pending.app,
        });
      }
      this.pushStep(
        sentViaBackground ? "os-background-uia" : "os-drive",
        "send_message",
        `Sent to ${pending.recipient} on ${pending.app}: "${pending.message}"`,
        true,
        Math.round(performance.now() - t0)
      );
      this.status = "completed";
      this.emitUpdate();
      return this.getSnapshot();
    }

    // Chrome Fast Lane delivery
    const manager = getLiveControlManager();
    await manager.manualKey("Enter");
    this.pushStep(
      "chrome-fast-lane",
      "send_message",
      `Sent to ${pending.recipient} on ${pending.app} Web: "${pending.message}"`,
      true,
      Math.round(performance.now() - t0)
    );
    this.status = "completed";
    this.emitUpdate();
    return this.getSnapshot();
  }

  public cancelPendingMessage(id?: string): PlannerRunSnapshot {
    const pending = this.pendingMessage;
    if (!pending || (id && pending.id !== id)) {
      return this.getSnapshot();
    }
    this.pendingMessage = null;
    this.status = "stopped";
    this.pushStep(
      this.activeLane,
      "cancel_message",
      `Cancelled sending message to ${pending.recipient} on ${pending.app} (draft left unsent).`,
      true,
      0
    );
    return this.getSnapshot();
  }

  public stop(): PlannerRunSnapshot {
    this.aborted = true;
    getUnifiedLiveBrain().bumpSteeringRevision("planner_stop");
    this.status = "stopped";
    this.pendingMessage = null;
    this.pendingApproval = null;
    this.lastMessage = "Stopped — multi-step planner halted cleanly.";
    this.emitUpdate();
    void stopOsEngineViaBridge();
    try {
      getLiveControlManager().emergencyStop();
    } catch {
      // ignore
    }
    return this.getSnapshot();
  }

  private async executePlanLoop(opts: StartPlanOptions): Promise<void> {
    try {
      // 1. Real WhatsApp Messaging Pipeline
      const waGoal = parseWhatsAppGoal(this.goal);
      if (waGoal) {
        await this.runWhatsAppPipeline(waGoal, Boolean(opts.dryRun));
        return;
      }

      // 2. Real Canva Pipeline
      const canvaGoal = parseCanvaGoal(this.goal);
      if (canvaGoal) {
        await this.runCanvaPipeline(canvaGoal, opts.memoryMd);
        return;
      }

      // 3. General Continuous 20–50 Step Whole-PC + Real Chrome Pipeline
      await this.runGeneralMultiStepPipeline(opts);
    } catch (err) {
      if (!this.aborted) {
        this.status = "error";
        this.error = err instanceof Error ? err.message : "Planner execution failed";
        this.lastMessage = this.error;
        this.emitUpdate();
      }
    }
  }

  private async runWhatsAppPipeline(
    initial: ParsedWhatsAppGoal,
    dryRun: boolean
  ): Promise<void> {
    let target = { ...initial };

    const drainSteering = () => {
      while (this.steeringQueue.length > 0) {
        const note = this.steeringQueue.shift()!;
        const applied = applySteeringToWhatsApp(target, note);
        if (applied.changedField !== "none") {
          target = applied.updated;
          this.pushStep(
            this.activeLane,
            "steer_applied",
            `Adapted WhatsApp ${applied.changedField} → "${
              applied.changedField === "recipient" ? target.recipient : target.message
            }"`,
            true,
            0
          );
        }
      }
    };

    if (await this.checkAbortedOrOsStop()) return;

    // Step 1: Launch or focus WhatsApp Desktop via native Rust OS Engine (or fallback to WhatsApp Web)
    const tLaunch = performance.now();
    if (this.osBridgeAvailable) {
      const launched = await launchOsAppViaBridge("whatsapp");
      this.pushStep(
        "os-background-uia",
        "launch_app",
        launched?.message || "Launched WhatsApp Desktop.",
        Boolean(launched?.ok),
        Math.round(performance.now() - tLaunch)
      );

      if (await this.checkAbortedOrOsStop()) return;
      drainSteering();

      // Wait for WhatsApp window to surface using 40 ms change-gated settle instead of blind sleep
      await (dryRun ? sleep(120) : this.waitForUiSettle(650, 80));
      const tUia = performance.now();
      const tree = await readOsUiaTreeViaBridge({
        title: "WhatsApp",
        maxElements: 100,
      });

      if (tree?.ok) {
        this.pushStep(
          "os-background-uia",
          "uia_inspect",
          `Read ${tree.elements.length} WhatsApp UIA @uN controls in ${tree.captured_ms}ms.`,
          true,
          Math.round(performance.now() - tUia)
        );

        if (await this.checkAbortedOrOsStop()) return;
        drainSteering();

        const searchBox = findBestUiaNode(
          tree.elements,
          ["search", "find", "new chat", "chat list"],
          true
        );

        if (!dryRun) {
          // Step 2: Search for recipient (Background UIA ValuePattern first, Drive fallback if needed)
          const tSearch = performance.now();
          let searched = false;
          if (searchBox) {
            const bgType = await backgroundTypeOsViaBridge({
              title: "WhatsApp",
              target: searchBox.ref_id,
              text: target.recipient,
            });
            searched = Boolean(bgType?.ok);
          }
          if (!searched) {
            await focusOsWindowViaBridge({ title: "WhatsApp" });
            await driveHotkeyOsViaBridge("Ctrl+F", { targetTitle: "WhatsApp" });
            await this.waitForUiSettle(160, 40);
            await driveTypeOsViaBridge(target.recipient, { targetTitle: "WhatsApp" });
          }
          this.pushStep(
            searched ? "os-background-uia" : "os-drive",
            "search_contact",
            `Searched WhatsApp for "${target.recipient}" (${searched ? "Background UIA" : "Drive Mode"}).`,
            true,
            Math.round(performance.now() - tSearch)
          );

          await this.waitForUiSettle(450, 60);
          if (await this.checkAbortedOrOsStop()) return;
          drainSteering();

          // Step 3: Open matching chat row
          const tChat = performance.now();
          const refreshed = await readOsUiaTreeViaBridge({
            title: "WhatsApp",
            maxElements: 100,
          });
          const chatRow = refreshed?.ok
            ? findBestUiaNode(refreshed.elements, [target.recipient], false)
            : null;
          let openedChat = false;
          if (chatRow) {
            const clickRes = await backgroundClickOsViaBridge({
              title: "WhatsApp",
              target: chatRow.ref_id,
            });
            openedChat = Boolean(clickRes?.ok);
            if (!openedChat && clickRes?.fallback_rect) {
              const cx = Math.round(
                clickRes.fallback_rect.x + clickRes.fallback_rect.width / 2
              );
              const cy = Math.round(
                clickRes.fallback_rect.y + clickRes.fallback_rect.height / 2
              );
              await driveClickOsViaBridge({
                x: cx,
                y: cy,
                label: target.recipient,
              });
              openedChat = true;
            }
          } else {
            await driveHotkeyOsViaBridge("Down", { targetTitle: "WhatsApp" });
            await this.waitForUiSettle(100, 35);
            await driveHotkeyOsViaBridge("Enter", { targetTitle: "WhatsApp" });
            openedChat = true;
          }
          this.pushStep(
            openedChat ? "os-background-uia" : "os-drive",
            "open_chat",
            `Opened chat with "${target.recipient}".`,
            openedChat,
            Math.round(performance.now() - tChat)
          );

          await this.waitForUiSettle(300, 50);
          if (await this.checkAbortedOrOsStop()) return;
          drainSteering();

          // Step 4: Compose message WITHOUT hitting Enter yet
          const tCompose = performance.now();
          const chatTree = await readOsUiaTreeViaBridge({
            title: "WhatsApp",
            maxElements: 100,
          });
          const msgInput = chatTree?.ok
            ? findBestUiaNode(chatTree.elements, ["type a message", "message", "input"], true)
            : null;
          const sendBtn = chatTree?.ok
            ? findBestUiaNode(chatTree.elements, ["send"], false)
            : null;

          let composedBg = false;
          if (msgInput) {
            const bgMsg = await backgroundTypeOsViaBridge({
              title: "WhatsApp",
              target: msgInput.ref_id,
              text: target.message,
            });
            composedBg = Boolean(bgMsg?.ok);
          }
          if (!composedBg) {
            await driveTypeOsViaBridge(target.message);
          }
          this.pushStep(
            composedBg ? "os-background-uia" : "os-drive",
            "compose_message",
            `Typed draft for ${target.recipient}: "${target.message}" (waiting for 3s Send Now / Cancel pill).`,
            true,
            Math.round(performance.now() - tCompose)
          );

          // Step 5: Pause with fast 3-second reversible message countdown pill!
          this.pendingMessage = {
            id: `msg-${Date.now()}`,
            app: "WhatsApp",
            recipient: target.recipient,
            message: target.message,
            totalSeconds: 3,
            deliveryMode: "os-uia-or-drive",
            windowTitle: "WhatsApp",
            sendTargetRef: sendBtn?.ref_id,
          };
          this.status = "paused_message";
          this.lastMessage = `Draft ready for ${target.recipient} — 3s Send Now / Cancel countdown active.`;
          this.emitUpdate();
          return;
        }

        // Dry-run mode stops cleanly at the 3s countdown pill
        this.pendingMessage = {
          id: `msg-${Date.now()}`,
          app: "WhatsApp",
          recipient: target.recipient,
          message: target.message,
          totalSeconds: 3,
          deliveryMode: "dry-run",
          windowTitle: "WhatsApp",
        };
        this.status = "paused_message";
        this.lastMessage = `[Dry-Run] Draft prepared for ${target.recipient} — 3s countdown ready.`;
        this.emitUpdate();
        return;
      }
    }

    // Fallback Path: WhatsApp Web inside Real Chrome Fast Lane
    if (dryRun) {
      this.pushStep(
        "chrome-fast-lane",
        "whatsapp_plan_ready",
        `Prepared WhatsApp draft for ${target.recipient}: "${target.message}" (awaiting 3s countdown).`,
        true,
        2
      );
      this.pendingMessage = {
        id: `msg-${Date.now()}`,
        app: "WhatsApp",
        recipient: target.recipient,
        message: target.message,
        totalSeconds: 3,
        deliveryMode: "dry-run",
      };
      this.status = "paused_message";
      this.lastMessage = `Draft ready for ${target.recipient} on WhatsApp — 3s Send Now / Cancel active.`;
      this.emitUpdate();
      return;
    }

    const chromeLane = await this.ensureRealChromeLane("https://web.whatsapp.com");
    this.pushStep(
      "chrome-fast-lane",
      "chrome_open",
      chromeLane.message,
      true,
      Math.round(performance.now() - tLaunch)
    );
    if (await this.checkAbortedOrOsStop()) return;
    drainSteering();

    const manager = getLiveControlManager();
    const runSnap = await manager.runGoal({
      goal: `Find WhatsApp chat for "${target.recipient}" and type "${target.message}" into the message box WITHOUT pressing send.`,
      maxSteps: 8,
      headed: true,
      eyesMode: "auto",
      speedMode: "turbo",
    });
    this.totalCostUsd += runSnap.metrics.totalCostUsd;
    this.pushStep(
      "chrome-fast-lane",
      "compose_message",
      runSnap.lastMessage || `Prepared draft for ${target.recipient} on WhatsApp Web.`,
      runSnap.status !== "error",
      runSnap.metrics.avgStepMs
    );

    this.pendingMessage = {
      id: `msg-${Date.now()}`,
      app: "WhatsApp",
      recipient: target.recipient,
      message: target.message,
      totalSeconds: 3,
      deliveryMode: "chrome-fast-lane",
    };
    this.status = "paused_message";
    this.lastMessage = `Draft ready for ${target.recipient} — 3s Send Now / Cancel countdown active.`;
    this.emitUpdate();
  }

  private async runCanvaPipeline(
    initial: ParsedCanvaGoal,
    memoryMd?: string
  ): Promise<void> {
    let query = initial.searchQuery;
    const t0 = performance.now();

    // If user wants to create FROM SCRATCH (blank presentation/doc), NEVER open /templates/!
    if (initial.fromScratch) {
      const { runVisualDesktopTask } = await import("./visual-desktop-agent");
      const lane = await this.ensureRealChromeLane("https://www.canva.com/");
      this.pushStep(
        "chrome-fast-lane",
        "chrome_open",
        `${lane.message} (Blank / From Scratch)`,
        true,
        Math.round(performance.now() - t0)
      );
      if (await this.checkAbortedOrOsStop()) return;

      const vis = await runVisualDesktopTask({
        goal: `${this.goal} (Create strictly from scratch on a blank canvas — NEVER click templates!)`,
        maxSteps: Math.min(14, this.maxSteps),
        shouldAbort: () => this.aborted,
        getSteeringNotes: () => this.steeringNotes,
        onStep: (st) => {
          this.pushStep("os-drive", st.action, st.label, st.ok, st.latencyMs);
        },
      });
      this.status = vis.ok ? "completed" : vis.status === "stopped" ? "stopped" : "error";
      this.lastMessage = vis.summary;
      this.emitUpdate();
      return;
    }

    const canvaSearchUrl = `https://www.canva.com/templates/?query=${encodeURIComponent(query)}`;

    const lane = await this.ensureRealChromeLane(canvaSearchUrl);
    this.pushStep(
      "chrome-fast-lane",
      "chrome_open",
      `${lane.message} (Query: "${query}")`,
      true,
      Math.round(performance.now() - t0)
    );

    if (await this.checkAbortedOrOsStop()) return;

    // Check mid-task steering before running Fast Hands + Canvas Eyes
    while (this.steeringQueue.length > 0) {
      const note = this.steeringQueue.shift()!;
      const nextQ = note.replace(/^(?:search|make|use|actually)\s+/i, "").trim();
      if (nextQ) {
        query = nextQ;
        const manager = getLiveControlManager();
        await manager.navigate(
          `https://www.canva.com/templates/?query=${encodeURIComponent(query)}`
        );
        this.pushStep(
          "chrome-fast-lane",
          "steer_applied",
          `Steered Canva template search → "${query}"`,
          true,
          200
        );
      }
    }

    const manager = getLiveControlManager();
    const stepBudget = Math.min(this.maxSteps - this.currentStep, 12);
    const subGoal = initial.openFirstTemplate
      ? `Browse Canva "${query}" templates and open a clean free template (NEVER click paid Pro checkout).`
      : `Confirm Canva "${query}" template search results are visible on screen.`;

    const tRun = performance.now();
    const snap = await manager.runGoal({
      goal: subGoal,
      maxSteps: Math.max(2, stepBudget),
      headed: true,
      eyesMode: "auto",
      speedMode: "turbo",
      memoryMd,
    });
    this.totalCostUsd += snap.metrics.totalCostUsd;

    if (snap.pendingApproval) {
      this.pendingApproval = snap.pendingApproval;
      this.status = "paused_safety";
      this.pushStep(
        "chrome-fast-lane",
        "safety_pause",
        `0 ms Safety Gate paused: ${snap.pendingApproval.reason}`,
        true,
        Math.round(performance.now() - tRun)
      );
      return;
    }

    this.pushStep(
      "chrome-fast-lane",
      "canva_fast_hands",
      snap.lastMessage || `Opened Canva "${query}" templates (${snap.elementCount} @eN targets).`,
      snap.status !== "error",
      Math.round(performance.now() - tRun)
    );
    this.status = "completed";
    this.emitUpdate();
  }

  private async runGeneralMultiStepPipeline(opts: StartPlanOptions): Promise<void> {
    const matchedNotes = await getRelevantAppNotesForContext(this.goal);
    const appNotesBlock =
      matchedNotes.length > 0
        ? matchedNotes.map((n) => `- ${n.app}: ${n.instructions}`).join("\n")
        : undefined;

    let streamPass = 0;
    while (this.currentStep < this.maxSteps && streamPass < 4) {
      streamPass += 1;
      let steeredMidStream = false;

      const actionStream = streamPlanActionsWithHydrogen({
        goal: this.goal,
        steeringNotes: this.steeringNotes,
        extensionConnected: this.extensionConnected,
        osBridgeAvailable: this.osBridgeAvailable,
        memoryMd: opts.memoryMd,
        appNotesBlock,
      });

      for await (const act of actionStream) {
        if (this.currentStep >= this.maxSteps) break;
        if (await this.checkAbortedOrOsStop()) return;

        // Live mid-task steering re-plan: break current stream & immediately re-stream!
        if (this.steeringQueue.length > 0) {
          const latestSteer = this.steeringQueue.splice(0).join(" ; ");
          this.pushStep(
            "hybrid",
            "replan_steered",
            `Mid-stream steering applied: "${latestSteer}"`,
            true,
            1
          );
          steeredMidStream = true;
          break;
        }

        const tStep = performance.now();
        switch (act.op) {
          case "launch_app": {
            const appName = act.app || act.target || "chrome";
            const res = await launchOsAppViaBridge(appName, act.url);
            this.pushStep(
              "os-background-uia",
              "launch_app",
              res?.message || `Launched ${appName}.`,
              Boolean(res?.ok),
              Math.round(performance.now() - tStep)
            );
            break;
          }
          case "chrome_open": {
            const url = act.url || "https://www.google.com";
            const lane = await this.ensureRealChromeLane(url);
            this.pushStep(
              "chrome-fast-lane",
              "chrome_open",
              lane.message,
              true,
              Math.round(performance.now() - tStep)
            );
            break;
          }
          case "chrome_fast_hands": {
            const manager = getLiveControlManager();
            const snap = await manager.runGoal({
              goal: act.text || this.goal,
              maxSteps: Math.min(8, this.maxSteps - this.currentStep),
              headed: true,
              eyesMode: "auto",
              speedMode: "turbo",
              memoryMd: opts.memoryMd,
            });
            this.totalCostUsd += snap.metrics.totalCostUsd;
            if (snap.pendingApproval) {
              this.pendingApproval = snap.pendingApproval;
              this.status = "paused_safety";
              this.pushStep(
                "chrome-fast-lane",
                "safety_pause",
                `0 ms Safety Gate paused: ${snap.pendingApproval.reason}`,
                true,
                Math.round(performance.now() - tStep)
              );
              return;
            }
            this.pushStep(
              "chrome-fast-lane",
              "chrome_fast_hands",
              snap.lastMessage || `Ran Chrome Fast Hands for "${act.text || this.goal}".`,
              snap.status !== "error",
              Math.round(performance.now() - tStep)
            );
            break;
          }
          case "uia_inspect": {
            const tree = await readOsUiaTreeViaBridge({
              title: act.windowTitle,
              maxElements: 90,
            });
            this.pushStep(
              "os-background-uia",
              "uia_inspect",
              tree?.ok
                ? `Read ${tree.elements.length} @uN elements in ${tree.window_title}.`
                : tree?.error || "Could not read UIA tree.",
              Boolean(tree?.ok),
              Math.round(performance.now() - tStep)
            );
            break;
          }
          case "uia_click": {
            const res = await backgroundClickOsViaBridge({
              title: act.windowTitle,
              target: act.target || "",
            });
            this.pushStep(
              "os-background-uia",
              "uia_click",
              res?.message || `Clicked ${act.target}.`,
              Boolean(res?.ok),
              Math.round(performance.now() - tStep)
            );
            break;
          }
          case "uia_type": {
            const res = await backgroundTypeOsViaBridge({
              title: act.windowTitle,
              target: act.target || "",
              text: act.text || "",
            });
            this.pushStep(
              "os-background-uia",
              "uia_type",
              res?.message || `Typed into ${act.target}.`,
              Boolean(res?.ok),
              Math.round(performance.now() - tStep)
            );
            break;
          }
          case "drive_hotkey": {
            const res = await driveHotkeyOsViaBridge(act.text || "Enter");
            this.pushStep(
              "os-drive",
              "drive_hotkey",
              res?.message || `Pressed ${act.text}.`,
              Boolean(res?.ok),
              Math.round(performance.now() - tStep)
            );
            break;
          }
          case "drive_type": {
            const res = await driveTypeOsViaBridge(act.text || "");
            this.pushStep(
              "os-drive",
              "drive_type",
              res?.message || "Typed text.",
              Boolean(res?.ok),
              Math.round(performance.now() - tStep)
            );
            break;
          }
          case "wait_ms": {
            await this.waitForUiSettle(Math.min(1800, Math.max(80, act.ms ?? 250)), 40);
            this.pushStep(
              this.activeLane,
              "wait_settle",
              "UI settled.",
              true,
              Math.round(performance.now() - tStep)
            );
            break;
          }
          case "pause_message": {
            const appLabel =
              act.app === "Slack" || act.app === "Email" ? act.app : "WhatsApp";
            this.pendingMessage = {
              id: `msg-${Date.now()}`,
              app: appLabel,
              recipient: act.recipient || "Recipient",
              message: act.text || "",
              totalSeconds: 3,
              deliveryMode: opts.dryRun
                ? "dry-run"
                : this.osBridgeAvailable
                  ? "os-uia-or-drive"
                  : "chrome-fast-lane",
              windowTitle: appLabel,
            };
            this.status = "paused_message";
            this.pushStep(
              this.activeLane,
              "pause_message",
              `3-second countdown ready before sending to ${this.pendingMessage.recipient}.`,
              true,
              Math.round(performance.now() - tStep)
            );
            return;
          }
          case "done": {
            this.status = "completed";
            this.lastMessage = act.reason || `Completed: "${this.goal}"`;
            this.emitUpdate();
            return;
          }
        }
      }

      if (!steeredMidStream) {
        break;
      }
    }

    if (this.status === "running") {
      this.status = "completed";
      this.lastMessage = `Completed ${this.currentStep} steps for "${this.goal}".`;
      this.emitUpdate();
    }
  }
}

const globalForPlanner = globalThis as unknown as {
  __ricoStreamingPlanner?: ContinuousStreamingPlanner;
};

export function getStreamingPlanner(): ContinuousStreamingPlanner {
  if (!globalForPlanner.__ricoStreamingPlanner) {
    globalForPlanner.__ricoStreamingPlanner = new ContinuousStreamingPlanner();
  }
  return globalForPlanner.__ricoStreamingPlanner;
}
