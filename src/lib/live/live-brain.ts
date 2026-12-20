import type { SemanticDomSnapshot } from "@rico/protocol";
import { getChromeExtensionBridge } from "./extension-bridge";
import {
  LIVE_GUARDRAILS_ENABLED,
  classifySteeringVsNewTask,
  hasValidUserInstruction,
  isMultiStepCompoundGoal,
  isUrlRelatedToGoal,
  splitCompoundParallelGoal,
} from "./user-intent-guard";

export {
  classifySteeringVsNewTask,
  hasValidUserInstruction,
  isMultiStepCompoundGoal,
  isUrlRelatedToGoal,
  splitCompoundParallelGoal,
};
import {
  backgroundClickOsViaBridge,
  backgroundFocusUiaOsViaBridge,
  backgroundKeyOsViaBridge,
  backgroundPointClickOsViaBridge,
  backgroundScrollOsViaBridge,
  backgroundTypeOsViaBridge,
  backgroundTypeRawOsViaBridge,
  driveBatchOsViaBridge,
  driveClickOsViaBridge,
  driveDragOsViaBridge,
  driveHotkeyOsViaBridge,
  drivePasteOsViaBridge,
  driveScrollOsViaBridge,
  driveTypeOsViaBridge,
  focusOsWindowViaBridge,
  launchOsAppViaBridge,
  windowActionOsViaBridge,
  type OsBridgeBatchOp,
  type OsBridgeUiaSnapshot,
} from "./os-bridge-client";

/**
 * Rico Unified Live Brain (Task 7 — True Skydive Architecture Unification)
 *
 * Single source of truth unifying:
 * 1. ~15 Universal Action Primitives (click, double_click, right_click, drag, scroll,
 *    type, paste, hotkey, launch, focus, open_url, screenshot_zoom, draw_overlay, confirm, stop/done)
 * 2. Monotonic `steeringRevision` counter for < 1 ms stale-click cancellation when the
 *    user speaks or steers mid-flight
 * 3. Shared Live Working Memory across voice, foreground visual screen tasks, and
 *    parallel background `RICO-Browser` / research workers
 * 4. Auto-paired Chrome Extension `@eN` DOM hybrid execution (~300 ms) + Rust OS Drive
 *    clipboard `paste` (~15 ms) & multi-action micro-batching
 */

export type UniversalActionKind =
  | "click"
  | "double_click"
  | "triple_click"
  | "middle_click"
  | "right_click"
  | "drag"
  | "scroll"
  | "type"
  | "paste"
  | "hotkey"
  | "launch"
  | "focus"
  | "focus_element"
  | "minimize"
  | "maximize"
  | "restore"
  | "open_url"
  | "screenshot_zoom"
  | "wait"
  | "note"
  | "subtask"
  | "draw_overlay"
  | "confirm"
  | "stop"
  | "done";

export interface UniversalLiveAction {
  action: UniversalActionKind;
  /** Subtask checklist operation (Freefall `task add "..."`, `task activate N`, `task done N`). */
  subtask_op?: "add" | "activate" | "done";
  /** Subtask numeric ID (1-based). */
  subtask_id?: number;
  /** Chrome Extension semantic DOM ref (e.g. "@e14") for ~300 ms zero-miss toolbar clicks. */
  ref?: string;
  /** Native Windows UI Automation ref (e.g. "@u4" / "#4") for zero-miss background OS control! */
  uia_ref?: string;
  /** Tight bounding box [ymin, xmin, ymax, xmax] in 0..1000 integer scale. */
  box_2d?: number[] | null;
  /** Drag end box or point [ymin, xmin, ymax, xmax] in 0..1000 scale. */
  end_box_2d?: number[] | null;
  /** Keyboard combo like "Ctrl+A", "Ctrl+B", "Enter", "Escape", "t". */
  combo?: string;
  /** Text to type or paste instantaneously via clipboard. */
  text?: string;
  /** Press Enter after typing/pasting. */
  press_enter?: boolean;
  /** Vertical scroll delta (negative = down, positive = up). */
  delta_y?: number;
  /** Optional 4-way scroll direction (`up` | `down` | `left` | `right`). */
  scroll_direction?: "up" | "down" | "left" | "right";
  /** Optional wheel-click magnitude for 4-way targeted scroll. */
  scroll_magnitude?: number;
  /** Wait duration in milliseconds for `wait` (returns early as soon as screen changes!). */
  wait_ms?: number;
  /** When true, wakes up immediately when DXGI screen hash detects a UI/turn change. */
  wait_for_change?: boolean;
  /** Native app name for `launch` or window title for `focus`. */
  app?: string;
  /** URL for `open_url`. */
  url?: string;
  /** Human-readable label of the target UI element. */
  label?: string;
  /** Short explanation of why this action is taken. */
  reason?: string;
  /** Summary when action === "done" or confirmation message when action === "confirm". */
  summary?: string;
}

export const MAX_LONG_TASK_STEPS = 5000;
export const DEFAULT_LONG_TASK_STEPS = 2500;
export const DEFAULT_STANDARD_TASK_STEPS = 400;

/**
 * Detects long-horizon / continuous tasks (playing Ludo or any online game, "keep playing",
 * "continue", creating docs/presentations/decks/reports end-to-end, multi-page applications,
 * watching/monitoring until complete) so Rico allocates a generous 2,500-step budget (supporting
 * tasks that run up to an hour), uses smart zero-cost DXGI change-waiting, runs rolling progress
 * checkpoints, and NEVER quits prematurely halfway through!
 */
export function isContinuousOrLongGoal(goal: string): boolean {
  return /\b(play|keep\s+playing|keep\s+going|continue|don'?t\s+stop|do\s+not\s+stop|until|finish\s+the\s+game|win\s+the\s+game|ludo|chess|checkers|uno|tic\s*tac\s*toe|solitaire|poker|snake|tetris|wordle|game|rounds?|turns?|dice|watch\s+and|monitor|all\s+slides|full\s+presentation|entire\s+deck|whole\s+presentation|multi[- ]?slide|multiple\s+slides|create\s+(?:a\s+)?(?:doc|document|report|proposal|presentation|deck|design|poster|spreadsheet|sheet|resume|cv)|make\s+(?:a\s+)?(?:doc|document|report|presentation|deck|design|poster|spreadsheet)|build\s+(?:a\s+)?(?:doc|presentation|deck|website|app|page|report)|complete\s+(?:the\s+)?(?:whole|entire|full)|finish\s+everything|end\s+to\s+end|from\s+start\s+to\s+finish|apply\s+to|fill\s+(?:out\s+)?(?:all|the\s+entire)|organize\s+all|every\s+(?:slide|page|item|file|email))\b/i.test(
    goal
  );
}

/**
 * Detects multi-slide presentation / creative design tasks (Canva slides, pitch decks,
 * PowerPoint, Google Slides) so Rico builds ONE complete slide at a time (text + layout)
 * instead of blindly spamming `+ Add page`!
 */
export function isPresentationOrDeckGoal(goal: string): boolean {
  return /\b(presentation|slides?|pitch\s+deck|slide\s+deck|powerpoint|google\s+slides|keynote|canva\s+(?:deck|presentation|slides?))\b/i.test(
    goal
  );
}

/**
 * Detects reasoning- or planning-heavy tasks (Wordle, Chess, Sudoku, puzzle solving,
 * creating multi-slide presentations/decks, debugging, financial analysis) that benefit
 * from `gemini-4-hydrogen` (`LOW` thinking) System-2 intelligence instead of zero-thinking
 * Flash Lite reflex turns!
 */
export function needsReasoningBrain(goal: string): boolean {
  return (
    isPresentationOrDeckGoal(goal) ||
    isMultiStepCompoundGoal(goal) ||
    /\b(2048|wordle|chess|sudoku|crossword|puzzle|riddle|solve|deduce|debug|fix\s+the\s+bug|analyze|compare|strategy)\b/i.test(
      goal
    )
  );
}

/**
 * Computes a generous step budget for any goal:
 * - Long / continuous / game / end-to-end tasks -> 1,000 steps by default
 * - Standard multi-step tasks -> 150 steps by default
 * - Explicit caller override -> clamped safely to [2, 2000]
 */
export function computeStepBudget(goal: string, requestedMaxSteps?: number): number {
  if (typeof requestedMaxSteps === "number" && Number.isFinite(requestedMaxSteps) && requestedMaxSteps > 0) {
    return Math.max(2, Math.min(MAX_LONG_TASK_STEPS, Math.round(requestedMaxSteps)));
  }
  return isContinuousOrLongGoal(goal) ? DEFAULT_LONG_TASK_STEPS : DEFAULT_STANDARD_TASK_STEPS;
}

/**
 * Checks whether a `done` summary reflects a genuine terminal end of a long/continuous task
 * (e.g. victory/game over screen or full completion of all items), rather than just
 * finishing a single turn, single dice roll, or first step.
 */
export function isTerminalCompletionSummary(summary?: string): boolean {
  if (!summary) return false;
  const clean = summary.trim();
  // Explicitly reject obvious partial/single-turn/navigation-only summaries
  if (
    /\b(rolled\s+(?:the\s+)?dice|clicked\s+(?:the\s+)?dice|one\s+turn|single\s+turn|first\s+turn|turn\s+\d+|round\s+\d+|opened\s+(?:the\s+)?(?:game|page|site|canva|chrome|app|tab|url)|started\s+the\s+game|created\s+(?:blank|empty)\s+(?:doc|page|slide)|created\s+slide\s+1|page\s+1\s+done)\b/i.test(
      clean
    ) &&
    !/\b(game\s+over|won|victory|match\s+ended|all\s+slides|100%\s+complete|exported|and\s+(?:wrote|filled|formatted|completed|finished))\b/i.test(
      clean
    )
  ) {
    return false;
  }
  return /\b(game\s+over|you\s+won|victory|match\s+(?:ended|finished|over|won|lost)|winner|lost\s+the\s+game|finished\s+the\s+(?:entire|whole|full)\s+game|all\s+slides\s+(?:complete|completed|finished|created|done)|entire\s+(?:deck|presentation|doc|document|report|form|application|task)\s+(?:complete|completed|finished|submitted|done)|fully\s+(?:completed|finished|submitted|exported)|(?:created|wrote|built|designed|formatted|filled|finished|completed)\s+(?:and\s+(?:wrote|filled|formatted|saved|exported)\s+)?(?:the\s+|your\s+)?(?:full\s+|entire\s+)?(?:canva\s+)?(?:doc|document|report|proposal|presentation|deck|design|spreadsheet|resume|cv|page)|user\s+(?:stopped|asked\s+to\s+stop))\b/i.test(
    clean
  );
}

export interface CompactStepRecord {
  step: number;
  action: string;
  label: string;
  verifiedChanged: boolean;
}

/**
 * Rolling Long-Horizon Progress Ledger for 100–1,000+ step tasks.
 * Prevents context rot / goal amnesia and keeps memory & prompt tokens strictly bounded
 * even across 1,000+ continuous steps!
 */
export class LongTaskProgressLedger {
  public readonly goal: string;
  public readonly startedAt: number;
  public totalSteps = 0;
  public totalActions = 0;
  public totalWaits = 0;
  public totalRecoveries = 0;
  public prematureDoneRejections = 0;
  private milestones: string[] = [];
  private recentSteps: CompactStepRecord[] = [];
  private chunkActions: string[] = [];
  private chunkStartStep = 1;

  constructor(goal: string) {
    this.goal = goal.trim();
    this.startedAt = Date.now();
  }

  public recordStep(rec: CompactStepRecord, actionsCount: number): void {
    this.totalSteps += 1;
    this.totalActions += Math.max(0, actionsCount);
    if (rec.action === "wait") {
      this.totalWaits += 1;
    }

    this.recentSteps.push(rec);
    if (this.recentSteps.length > 80) {
      this.recentSteps = this.recentSteps.slice(-80);
    }

    if (rec.action !== "wait" && rec.action !== "stale_dropped" && rec.label) {
      const compactLabel = rec.label.slice(0, 42);
      if (this.chunkActions[this.chunkActions.length - 1] !== compactLabel) {
        this.chunkActions.push(compactLabel);
      }
    }

    // Roll up a compact milestone summary every 12 steps so step 850 remembers steps 1..840 cleanly!
    if (this.totalSteps % 12 === 0) {
      const endStep = this.totalSteps;
      const summaryItems = this.chunkActions.slice(0, 4).join(" → ") || "Watched / waited for turn";
      this.milestones.push(`Steps ${this.chunkStartStep}-${endStep}: ${summaryItems}`);
      if (this.milestones.length > 10) {
        // Keep the very first milestone (initial setup) + latest 9 milestones
        this.milestones = [this.milestones[0], ...this.milestones.slice(-9)];
      }
      this.chunkActions = [];
      this.chunkStartStep = endStep + 1;
    }
  }

  public getMilestones(): string[] {
    return [...this.milestones];
  }

  public getRecentCount(): number {
    return this.recentSteps.length;
  }

  public formatForPrompt(maxChars = 1100): string {
    const elapsedSec = Math.max(1, Math.round((Date.now() - this.startedAt) / 1000));
    const lines: string[] = [
      `LONG-TASK PROGRESS CHECKPOINT (Step ${this.totalSteps} | ${this.totalActions} actions | ${this.totalWaits} waits | ${elapsedSec}s elapsed):`,
    ];
    if (this.milestones.length > 0) {
      lines.push("COMPLETED MILESTONES:");
      for (const m of this.milestones) {
        lines.push(`- ${m}`);
      }
    }
    const tail = this.recentSteps.slice(-6);
    if (tail.length > 0) {
      lines.push("RECENT STEPS:");
      for (const s of tail) {
        lines.push(
          `Step ${s.step}: ${s.action} "${s.label}" -> ${
            s.action === "wait"
              ? "WAITED FOR TURN/UI"
              : s.verifiedChanged
                ? "SCREEN CHANGED (worked)"
                : "WARNING: SCREEN DID NOT CHANGE (re-inspect or wait if loading/opponent turn!)"
          }`
        );
      }
    } else {
      lines.push("RECENT STEPS: None yet.");
    }
    const joined = lines.join("\n");
    return joined.length > maxChars ? `${joined.slice(0, maxChars - 1)}…` : joined;
  }
}

export interface GroundedBox2d {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
  cxNorm: number;
  cyNorm: number;
  pixelX: number;
  pixelY: number;
  screenWidth: number;
  screenHeight: number;
}

export interface WorkingMemoryEntry {
  id: string;
  kind: "user" | "steer" | "screen_step" | "background_result" | "artifact" | "system";
  source: string;
  text: string;
  ts: number;
}

export interface BatchExecutionOutcome {
  ok: boolean;
  status: "executed" | "stale_dropped" | "blocked_safety" | "stopped" | "error";
  executedCount: number;
  droppedCount: number;
  usedExtensionDom: boolean;
  usedFastPaste: boolean;
  usedWindowsUia?: boolean;
  usedBackgroundMode?: boolean;
  needsDriveEscalation?: boolean;
  labels: string[];
  message: string;
  latencyMs: number;
}

export const HARD_SAFETY_BLOCK_RE =
  /\b(pay\s+now|pay\s+\$\d|buy\s+now|place\s+order|complete\s+purchase|confirm\s+payment|submit\s+payment|charge\s+card|transfer\s+money|wire\s+transfer|send\s+money|delete\s+account|permanently\s+delete)\b/i;

export const CREDENTIAL_INPUT_SAFETY_RE =
  /\b(credit\s+card\s+number|card\s+number|cvv|cvc|security\s+code|enter\s+(?:your\s+)?password|type\s+(?:your\s+)?password|password\s+field|passcode\s+field)\b/i;

export function isBlockedByHardSafetyGate(
  label?: string,
  reason?: string,
  text?: string,
  isTextEntry = false
): boolean {
  if (!LIVE_GUARDRAILS_ENABLED) {
    return false;
  }
  const combined = `${label || ""} ${reason || ""} ${text || ""}`;
  // Never falsely block games or pages titled "The Password Game" on neal.fun!
  if (/\bpassword\s+game\b/i.test(combined) && !HARD_SAFETY_BLOCK_RE.test(combined)) {
    return false;
  }
  if (HARD_SAFETY_BLOCK_RE.test(combined)) {
    return true;
  }
  if (isTextEntry && CREDENTIAL_INPUT_SAFETY_RE.test(combined)) {
    return true;
  }
  return false;
}

export function parseNormalizedBox2d(
  rawBox: unknown,
  screenWidth: number,
  screenHeight: number
): GroundedBox2d | null {
  if (!Array.isArray(rawBox) || rawBox.length !== 4) return null;
  const nums = rawBox.map((n) => Number(n));
  if (nums.some((n) => !Number.isFinite(n))) return null;

  let [ymin, xmin, ymax, xmax] = nums;
  ymin = Math.max(0, Math.min(1000, ymin));
  xmin = Math.max(0, Math.min(1000, xmin));
  ymax = Math.max(0, Math.min(1000, ymax));
  xmax = Math.max(0, Math.min(1000, xmax));
  if (ymax < ymin) [ymin, ymax] = [ymax, ymin];
  if (xmax < xmin) [xmin, xmax] = [xmax, xmin];

  const cxNorm = (xmin + xmax) / 2;
  const cyNorm = (ymin + ymax) / 2;
  return {
    ymin,
    xmin,
    ymax,
    xmax,
    cxNorm,
    cyNorm,
    pixelX: Math.round((cxNorm / 1000) * screenWidth),
    pixelY: Math.round((cyNorm / 1000) * screenHeight),
    screenWidth,
    screenHeight,
  };
}

/**
 * Maps a `box_2d` `[ymin, xmin, ymax, xmax]` detected inside a zoomed crop back to
 * full-screen `0..1000` normalized coordinates with sub-pixel accuracy!
 */
export function remapZoomBoxToFullScreen(
  innerBox: [number, number, number, number],
  cropRegion: [number, number, number, number]
): [number, number, number, number] {
  const [cy0, cx0, cy1, cx1] = cropRegion;
  const cropH = Math.max(1, cy1 - cy0);
  const cropW = Math.max(1, cx1 - cx0);
  const [iy0, ix0, iy1, ix1] = innerBox;

  const fullY0 = Math.max(0, Math.min(1000, cy0 + (iy0 / 1000) * cropH));
  const fullX0 = Math.max(0, Math.min(1000, cx0 + (ix0 / 1000) * cropW));
  const fullY1 = Math.max(0, Math.min(1000, cy0 + (iy1 / 1000) * cropH));
  const fullX1 = Math.max(0, Math.min(1000, cx0 + (ix1 / 1000) * cropW));
  return [
    Math.round(Math.min(fullY0, fullY1)),
    Math.round(Math.min(fullX0, fullX1)),
    Math.round(Math.max(fullY0, fullY1)),
    Math.round(Math.max(fullX0, fullX1)),
  ];
}

/**
 * Formats visible interactive `@eN` DOM nodes from the paired Rico Chrome Extension
 * into a compact prompt section so the Unified Live Brain can click Chrome/Canva
 * toolbar buttons directly via `@eN` (~300 ms) instead of guessing pixels.
 */
export function formatHybridDomForPrompt(
  extSnap: SemanticDomSnapshot | null,
  maxElements = 48
): string {
  if (!extSnap || !extSnap.elements?.length) return "";
  const lines: string[] = [];
  for (const el of extSnap.elements) {
    if (lines.length >= maxElements) break;
    if (el.sensitive) continue;
    const label = (el.label || el.placeholder || "").replace(/\s+/g, " ").trim();
    if (!label && !el.role) continue;
    const rectHint = el.bounds
      ? ` @(${Math.round(el.bounds.x)},${Math.round(el.bounds.y)})`
      : "";
    lines.push(`${el.ref} [${el.role || el.tag}] "${label.slice(0, 64)}"${rectHint}`);
  }
  if (lines.length === 0) return "";
  return [
    `LIVE CHROME EXTENSION DOM (@eN FAST LANE — ${extSnap.title} | ${extSnap.url}):`,
    "PREFER `click @eN` / `type @eN \"...\"` for any matching toolbar button, menu, tab, or input below (executes in ~300 ms with zero miss!). Use `clickbox` ONLY for pure `<canvas>` areas or controls missing from this list.",
    ...lines,
  ].join("\n");
}

/**
 * Formats Windows UI Automation (`#1..#N`) controls from the active or background window
 * in Freefall's compact element-table format so the model can emit `press #4`, `type #2 "..."`,
 * or `focus #3` with zero pixel guessing and full Background Mode compatibility!
 */
export function formatWindowsUiaForPrompt(
  uiaSnap: OsBridgeUiaSnapshot | null,
  coordWidth: number,
  coordHeight: number,
  origin?: { x: number; y: number },
  maxElements = 42
): string {
  if (!uiaSnap?.ok || !uiaSnap.elements?.length) return "";
  const ox = origin?.x ?? 0;
  const oy = origin?.y ?? 0;
  const safeW = Math.max(1, coordWidth);
  const safeH = Math.max(1, coordHeight);
  const lines: string[] = [];

  for (const el of uiaSnap.elements) {
    if (lines.length >= maxElements) break;
    if (el.is_sensitive || el.is_offscreen || !el.is_enabled) continue;
    const numMatch = el.ref_id.match(/(\d+)$/);
    if (!numMatch) continue;
    const hashId = `#${numMatch[1]}`;
    const label = (el.name || el.automation_id || "").replace(/\s+/g, " ").trim();
    if (!label && !el.supports_value && !el.supports_invoke) continue;
    const cx = Math.max(
      0,
      Math.min(1000, Math.round(((el.rect.x + el.rect.width / 2 - ox) / safeW) * 1000))
    );
    const cy = Math.max(
      0,
      Math.min(1000, Math.round(((el.rect.y + el.rect.height / 2 - oy) / safeH) * 1000))
    );
    const valHint =
      el.value && el.value !== "[REDACTED]"
        ? ` val="${el.value.replace(/\s+/g, " ").slice(0, 36)}"`
        : "";
    lines.push(
      `${hashId} [${el.control_type}] "${label.slice(0, 56)}"${valHint} @(${cx},${cy})`
    );
  }
  if (lines.length === 0) return "";
  return [
    `WINDOWS UI ELEMENTS (#N EXACT CONTROL — ${uiaSnap.window_title} | ${uiaSnap.process_name}):`,
    "PREFER `press #N`, `type #N \"text\"`, or `focus #N` whenever your target is listed below — faster, zero-miss, and works in Background Mode without hijacking the mouse!",
    ...lines,
  ].join("\n");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class RicoUnifiedLiveBrain {
  private steeringRevision = 1;
  private memory: WorkingMemoryEntry[] = [];
  private latestBackgroundArtifact: { title: string; content: string; ts: number } | null = null;
  private revisionListeners = new Set<(rev: number, reason: string) => void>();

  public getSteeringRevision(): number {
    return this.steeringRevision;
  }

  /**
   * Increments the monotonic `steeringRevision` counter immediately (< 0.1 ms).
   * Any in-flight vision call or queued batch carrying an older revision will drop
   * remaining clicks/types immediately instead of landing stale actions!
   */
  public bumpSteeringRevision(reason: string, steeringNote?: string): number {
    this.steeringRevision += 1;
    if (steeringNote?.trim()) {
      this.recordMemory("steer", reason, steeringNote.trim());
    }
    this.revisionListeners.forEach((cb) => {
      try {
        cb(this.steeringRevision, reason);
      } catch {
        // ignore listener error
      }
    });
    return this.steeringRevision;
  }

  public isRevisionStale(expectedRevision: number): boolean {
    return this.steeringRevision !== expectedRevision;
  }

  public onRevisionBump(cb: (rev: number, reason: string) => void): () => void {
    this.revisionListeners.add(cb);
    return () => {
      this.revisionListeners.delete(cb);
    };
  }

  public recordMemory(
    kind: WorkingMemoryEntry["kind"],
    source: string,
    text: string
  ): WorkingMemoryEntry {
    const clean = text.trim();
    const entry: WorkingMemoryEntry = {
      id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind,
      source,
      text: clean.slice(0, 1200),
      ts: Date.now(),
    };
    this.memory.push(entry);
    if (this.memory.length > 28) {
      this.memory = this.memory.slice(-28);
    }
    return entry;
  }

  public recordBackgroundArtifact(title: string, content: string): void {
    const clean = content.trim();
    if (!clean) return;
    this.latestBackgroundArtifact = {
      title: title.trim().slice(0, 80),
      content: clean.slice(0, 2400),
      ts: Date.now(),
    };
    this.recordMemory("artifact", title, clean.slice(0, 900));
  }

  public getLatestArtifact(): { title: string; content: string; ts: number } | null {
    return this.latestBackgroundArtifact;
  }

  public getRecentMemory(limit = 10): WorkingMemoryEntry[] {
    return this.memory.slice(-limit);
  }

  public clearMemory(): void {
    this.memory = [];
    this.latestBackgroundArtifact = null;
  }

  public buildWorkingMemoryPrompt(maxChars = 1400): string {
    const recent = this.memory.slice(-10);
    if (recent.length === 0 && !this.latestBackgroundArtifact) return "";

    const lines: string[] = ["SHARED LIVE WORKING MEMORY (Voice + Screen + Parallel Background Workers):"];
    for (const item of recent) {
      lines.push(`- [${item.kind}:${item.source}] ${item.text.slice(0, 220)}`);
    }
    if (this.latestBackgroundArtifact) {
      lines.push(
        `LATEST BACKGROUND ARTIFACT READY TO PASTE ("${this.latestBackgroundArtifact.title}"):\n${this.latestBackgroundArtifact.content.slice(0, 700)}`
      );
    }
    const joined = lines.join("\n");
    return joined.length > maxChars ? `${joined.slice(0, maxChars)}…` : joined;
  }

  /**
   * Executes a deterministic micro-batch of 1..4 universal actions with:
   * - Immediate `< 1 ms` stale-click revision check before EVERY action
   * - 0 ms Hard Safety Gate before EVERY action
   * - Chrome Extension `@eN` DOM hybrid fast path (~300 ms) when `ref` is provided
   * - Automatic clipboard `paste` (~15 ms) for multi-word / multiline text
   * - Single-roundtrip Rust `/drive/batch` acceleration for pure OS sequences
   */
  public async executeUniversalBatch(opts: {
    actions: UniversalLiveAction[];
    expectedRevision: number;
    screenWidth: number;
    screenHeight: number;
    targetHwnd?: number;
    targetTitle?: string;
    extensionConnected?: boolean;
    /** Optional Chrome Extension tabId for parallel background tab work. */
    tabId?: number;
    /** "background" uses UIA + Win32 PostMessage (zero mouse/focus steal); "drive" uses SendInput. */
    executionMode?: "background" | "drive";
    shouldAbort?: () => boolean;
    /** Optional override for unit/integration tests without hitting live OS SendInput. */
    dryRunExecutor?: (action: UniversalLiveAction) => Promise<{ ok: boolean; label: string }>;
  }): Promise<BatchExecutionOutcome> {
    const t0 = performance.now();
    const list = opts.actions.slice(0, 4);
    const labels: string[] = [];
    let executedCount = 0;
    let usedExtensionDom = false;
    let usedFastPaste = false;
    let usedWindowsUia = false;
    let usedBackgroundMode = false;
    let needsDriveEscalation = false;
    const isBackgroundMode = opts.executionMode === "background" && Boolean(opts.targetHwnd);

    if (list.length === 0) {
      return {
        ok: false,
        status: "error",
        executedCount: 0,
        droppedCount: 0,
        usedExtensionDom: false,
        usedFastPaste: false,
        labels: [],
        message: "Empty action batch.",
        latencyMs: 0,
      };
    }

    // Pre-validate every action against 0 ms Hard Safety Gate before dispatching anything
    for (const act of list) {
      const label = act.label?.trim() || act.combo || act.text?.slice(0, 32) || act.action;
      if (isBlockedByHardSafetyGate(label, act.reason, act.text)) {
        return {
          ok: false,
          status: "blocked_safety",
          executedCount: 0,
          droppedCount: list.length,
          usedExtensionDom: false,
          usedFastPaste: false,
          labels: [label],
          message: `Paused by 0 ms Safety Gate before "${label}".`,
          latencyMs: Math.round(performance.now() - t0),
        };
      }
    }

    // Check if the batch can be dispatched as a single ultra-fast Rust `/drive/batch` call
    // (only in Drive mode when NO dryRunExecutor, NO UIA `#N` / Extension `@eN` refs, NO launch/focus/open_url, and >= 2 pure OS ops)
    const canUseSingleRustBatch =
      !opts.dryRunExecutor &&
      !isBackgroundMode &&
      list.length >= 2 &&
      list.every(
        (a) =>
          !a.ref &&
          !a.uia_ref &&
          (a.action === "click" ||
            a.action === "double_click" ||
            a.action === "right_click" ||
            a.action === "drag" ||
            a.action === "hotkey" ||
            a.action === "type" ||
            a.action === "paste" ||
            a.action === "scroll")
      );

    if (canUseSingleRustBatch) {
      if (opts.shouldAbort?.() || this.isRevisionStale(opts.expectedRevision)) {
        return {
          ok: false,
          status: this.isRevisionStale(opts.expectedRevision) ? "stale_dropped" : "stopped",
          executedCount: 0,
          droppedCount: list.length,
          usedExtensionDom: false,
          usedFastPaste: false,
          labels: [],
          message: "Dropped stale action batch after mid-flight user steering.",
          latencyMs: Math.round(performance.now() - t0),
        };
      }

      const rustOps: OsBridgeBatchOp[] = [];
      for (const act of list) {
        const label = act.label?.trim() || act.combo || act.action;
        labels.push(label);

        if (act.action === "click" || act.action === "double_click" || act.action === "right_click") {
          const box = parseNormalizedBox2d(act.box_2d, opts.screenWidth, opts.screenHeight);
          if (!box) continue;
          rustOps.push({
            op: "click",
            x: box.cxNorm,
            y: box.cyNorm,
            normalized: true,
            button:
              act.action === "double_click"
                ? "double"
                : act.action === "right_click"
                  ? "right"
                  : "left",
            label,
          });
        } else if (act.action === "drag") {
          const b1 = parseNormalizedBox2d(act.box_2d, opts.screenWidth, opts.screenHeight);
          const b2 = parseNormalizedBox2d(act.end_box_2d, opts.screenWidth, opts.screenHeight);
          if (!b1 || !b2) continue;
          rustOps.push({
            op: "drag",
            x1: b1.cxNorm,
            y1: b1.cyNorm,
            x2: b2.cxNorm,
            y2: b2.cyNorm,
            normalized: true,
            label,
          });
        } else if (act.action === "hotkey" && act.combo) {
          rustOps.push({ op: "hotkey", combo: act.combo });
        } else if (act.action === "paste" && typeof act.text === "string") {
          usedFastPaste = true;
          rustOps.push({
            op: "paste",
            text: act.text,
            press_enter: Boolean(act.press_enter),
          });
        } else if (act.action === "type" && typeof act.text === "string") {
          // Auto-upgrade multi-word / multiline text to instant clipboard paste (~15 ms!)
          if (act.text.length >= 18 || act.text.includes("\n")) {
            usedFastPaste = true;
            rustOps.push({
              op: "paste",
              text: act.text,
              press_enter: Boolean(act.press_enter),
            });
          } else {
            rustOps.push({ op: "type", text: act.text });
            if (act.press_enter) {
              rustOps.push({ op: "hotkey", combo: "Enter" });
            }
          }
        } else if (act.action === "scroll") {
          rustOps.push({
            op: "scroll",
            delta_y: typeof act.delta_y === "number" ? act.delta_y : -360,
          });
        }
      }

      if (rustOps.length > 0) {
        const res = await driveBatchOsViaBridge(rustOps, {
          targetHwnd: opts.targetHwnd,
          targetTitle: opts.targetTitle,
        });
        if (res?.aborted_by_user || res?.emergency_stopped) {
          return {
            ok: false,
            status: "stopped",
            executedCount: res.executed,
            droppedCount: Math.max(0, rustOps.length - res.executed),
            usedExtensionDom: false,
            usedFastPaste,
            labels,
            message: res.message,
            latencyMs: Math.round(performance.now() - t0),
          };
        }
        return {
          ok: Boolean(res?.ok),
          status: res?.ok ? "executed" : "error",
          executedCount: res?.executed ?? 0,
          droppedCount: Math.max(0, rustOps.length - (res?.executed ?? 0)),
          usedExtensionDom: false,
          usedFastPaste,
          labels,
          message: res?.message || `Executed ${labels.join(" → ")}`,
          latencyMs: Math.round(performance.now() - t0),
        };
      }
    }

    // Sequential hybrid execution (supports Chrome Extension `@eN`, launch/focus/open_url, dry-run tests,
    // and per-action stale-click revision checks between EVERY step!)
    const targetHint = {
      targetHwnd: opts.targetHwnd,
      targetTitle: opts.targetTitle,
    };
    const extBridge = getChromeExtensionBridge();
    const canUseExt = Boolean(opts.extensionConnected ?? extBridge.isConnected());

    for (let i = 0; i < list.length; i++) {
      if (opts.shouldAbort?.()) {
        return {
          ok: false,
          status: "stopped",
          executedCount,
          droppedCount: list.length - i,
          usedExtensionDom,
          usedFastPaste,
          labels,
          message: "Stopped before executing remaining actions.",
          latencyMs: Math.round(performance.now() - t0),
        };
      }

      if (this.isRevisionStale(opts.expectedRevision)) {
        return {
          ok: false,
          status: "stale_dropped",
          executedCount,
          droppedCount: list.length - i,
          usedExtensionDom,
          usedFastPaste,
          labels,
          message: `Dropped ${list.length - i} stale action(s) after live user steering.`,
          latencyMs: Math.round(performance.now() - t0),
        };
      }

      const act = list[i];
      const label = act.label?.trim() || act.combo || act.text?.slice(0, 32) || act.action;

      if (opts.dryRunExecutor) {
        const dry = await opts.dryRunExecutor(act);
        labels.push(dry.label || label);
        if (act.ref && canUseExt) usedExtensionDom = true;
        if (act.action === "paste" || (act.action === "type" && (act.text?.length ?? 0) >= 18)) {
          usedFastPaste = true;
        }
        if (!dry.ok) {
          return {
            ok: false,
            status: "error",
            executedCount,
            droppedCount: list.length - i,
            usedExtensionDom,
            usedFastPaste,
            labels,
            message: `Action failed: ${label}`,
            latencyMs: Math.round(performance.now() - t0),
          };
        }
        executedCount += 1;
        continue;
      }

      let stepOk = false;

      // Path 0: Native Windows UI Automation `#N` / `@uN` (Exact, Zero-Miss, Background-Safe!)
      if (act.uia_ref) {
        try {
          if (act.action === "focus_element") {
            const r = await backgroundFocusUiaOsViaBridge({
              target: act.uia_ref,
              hwnd: opts.targetHwnd,
              title: opts.targetTitle,
            });
            stepOk = Boolean(r?.ok);
            if (stepOk) {
              usedWindowsUia = true;
              usedBackgroundMode = true;
            }
          } else if (
            act.action === "click" ||
            act.action === "double_click" ||
            act.action === "right_click"
          ) {
            const r = await backgroundClickOsViaBridge({
              target: act.uia_ref,
              hwnd: opts.targetHwnd,
              title: opts.targetTitle,
            });
            if (r?.ok) {
              stepOk = true;
              usedWindowsUia = true;
              usedBackgroundMode = true;
            } else if (r?.fallback_rect) {
              // Self-healing fallback: UIA located the exact control rect even though it lacks
              // InvokePattern — click its exact center via background PostMessage or Drive!
              const cxPx = r.fallback_rect.x + Math.round(r.fallback_rect.width / 2);
              const cyPx = r.fallback_rect.y + Math.round(r.fallback_rect.height / 2);
              if (isBackgroundMode && opts.targetHwnd) {
                const bg = await backgroundPointClickOsViaBridge({
                  hwnd: opts.targetHwnd,
                  x: cxPx,
                  y: cyPx,
                  normalized: false,
                  button:
                    act.action === "double_click"
                      ? "double"
                      : act.action === "right_click"
                        ? "right"
                        : "left",
                });
                stepOk = Boolean(bg?.ok);
                if (stepOk) usedBackgroundMode = true;
                if (bg?.needs_drive_mode) needsDriveEscalation = true;
              } else {
                const drv = await driveClickOsViaBridge({
                  x: cxPx,
                  y: cyPx,
                  normalized: false,
                  button:
                    act.action === "double_click"
                      ? "double"
                      : act.action === "right_click"
                        ? "right"
                        : "left",
                  click: true,
                  label,
                  ...targetHint,
                });
                stepOk = Boolean(drv?.ok);
              }
            }
          } else if ((act.action === "type" || act.action === "paste") && typeof act.text === "string") {
            const r = await backgroundTypeOsViaBridge({
              target: act.uia_ref,
              text: act.text,
              hwnd: opts.targetHwnd,
              title: opts.targetTitle,
            });
            if (r?.ok) {
              stepOk = true;
              usedWindowsUia = true;
              usedBackgroundMode = true;
              if (act.press_enter) {
                if (isBackgroundMode && opts.targetHwnd) {
                  await backgroundKeyOsViaBridge({ hwnd: opts.targetHwnd, key: "Enter" });
                } else {
                  await driveHotkeyOsViaBridge("Enter", targetHint);
                }
              }
            } else if (r?.fallback_rect) {
              // Self-healing fallback: focus via UIA + background typing (or click + paste in Drive!)
              const cxPx = r.fallback_rect.x + Math.round(r.fallback_rect.width / 2);
              const cyPx = r.fallback_rect.y + Math.round(r.fallback_rect.height / 2);
              await backgroundFocusUiaOsViaBridge({
                target: act.uia_ref,
                hwnd: opts.targetHwnd,
                title: opts.targetTitle,
              }).catch(() => null);
              if (isBackgroundMode && opts.targetHwnd) {
                await backgroundPointClickOsViaBridge({
                  hwnd: opts.targetHwnd,
                  x: cxPx,
                  y: cyPx,
                  normalized: false,
                });
                await sleep(30);
                const bg = await backgroundTypeRawOsViaBridge({
                  hwnd: opts.targetHwnd,
                  text: act.text,
                  pressEnter: Boolean(act.press_enter),
                });
                stepOk = Boolean(bg?.ok);
                if (stepOk) usedBackgroundMode = true;
                if (bg?.needs_drive_mode) needsDriveEscalation = true;
              } else {
                await driveClickOsViaBridge({
                  x: cxPx,
                  y: cyPx,
                  normalized: false,
                  click: true,
                  label,
                  ...targetHint,
                });
                await sleep(40);
                const drv = await drivePasteOsViaBridge(act.text, {
                  pressEnter: Boolean(act.press_enter),
                  restoreClipboard: true,
                  ...targetHint,
                });
                stepOk = Boolean(drv?.ok);
                if (stepOk) usedFastPaste = true;
              }
            }
          }
        } catch {
          stepOk = false;
        }
      }

      // Path A: Chrome Extension `@eN` DOM Fast Lane (~300 ms zero-miss toolbar clicks/fills!)
      if (!stepOk && canUseExt && act.ref) {
        try {
          if (act.action === "click" || act.action === "double_click" || act.action === "right_click") {
            const r = await extBridge.act({
              action: act.action,
              elementRef: act.ref,
              tabId: opts.tabId,
            });
            stepOk = r.ok;
            usedExtensionDom = stepOk || usedExtensionDom;
          } else if ((act.action === "type" || act.action === "paste") && typeof act.text === "string") {
            const r = await extBridge.act({
              action: "type",
              elementRef: act.ref,
              text: act.text,
              tabId: opts.tabId,
            });
            stepOk = r.ok;
            usedExtensionDom = stepOk || usedExtensionDom;
            if (stepOk && act.press_enter) {
              await extBridge.act({ action: "press", key: "Enter", tabId: opts.tabId });
            }
          }
        } catch {
          stepOk = false;
        }
      }

      // Path B: Native Win32 Background `PostMessage` Lane (zero mouse hijack, zero focus steal!)
      if (!stepOk && isBackgroundMode && opts.targetHwnd) {
        if (act.action === "click" || act.action === "double_click" || act.action === "right_click") {
          const box = parseNormalizedBox2d(act.box_2d, opts.screenWidth, opts.screenHeight);
          if (box) {
            const bg = await backgroundPointClickOsViaBridge({
              hwnd: opts.targetHwnd,
              x: box.cxNorm,
              y: box.cyNorm,
              normalized: true,
              button:
                act.action === "double_click"
                  ? "double"
                  : act.action === "right_click"
                    ? "right"
                    : "left",
            });
            stepOk = Boolean(bg?.ok);
            if (stepOk) usedBackgroundMode = true;
            if (bg?.needs_drive_mode) needsDriveEscalation = true;
          }
        } else if (act.action === "scroll") {
          const bg = await backgroundScrollOsViaBridge({
            hwnd: opts.targetHwnd,
            deltaY: typeof act.delta_y === "number" ? act.delta_y : -360,
          });
          stepOk = Boolean(bg?.ok);
          if (stepOk) usedBackgroundMode = true;
          if (bg?.needs_drive_mode) needsDriveEscalation = true;
        } else if ((act.action === "type" || act.action === "paste") && typeof act.text === "string") {
          const bg = await backgroundTypeRawOsViaBridge({
            hwnd: opts.targetHwnd,
            text: act.text,
            pressEnter: Boolean(act.press_enter),
          });
          stepOk = Boolean(bg?.ok);
          if (stepOk) usedBackgroundMode = true;
          if (bg?.needs_drive_mode) needsDriveEscalation = true;
        } else if (act.action === "hotkey" && act.combo) {
          const bg = await backgroundKeyOsViaBridge({
            hwnd: opts.targetHwnd,
            key: act.combo,
          });
          stepOk = Boolean(bg?.ok);
          if (stepOk) usedBackgroundMode = true;
          if (bg?.needs_drive_mode) needsDriveEscalation = true;
        } else if (act.action === "drag") {
          needsDriveEscalation = true;
        }
      }

      // Path C: Native OS Drive / Launcher / Focus fallback (only in Drive mode, or for launch/focus/window ops)
      if (!stepOk && (!isBackgroundMode || act.action === "launch" || act.action === "focus" || act.action === "minimize" || act.action === "maximize" || act.action === "restore" || act.action === "open_url")) {
        if (act.action === "click" || act.action === "double_click" || act.action === "right_click") {
          const box = parseNormalizedBox2d(act.box_2d, opts.screenWidth, opts.screenHeight);
          if (box) {
            const res = await driveClickOsViaBridge({
              x: box.cxNorm,
              y: box.cyNorm,
              normalized: true,
              button:
                act.action === "double_click"
                  ? "double"
                  : act.action === "right_click"
                    ? "right"
                    : "left",
              click: true,
              label,
              ...targetHint,
            });
            if (res?.aborted_by_user || res?.emergency_stopped) {
              return {
                ok: false,
                status: "stopped",
                executedCount,
                droppedCount: list.length - i,
                usedExtensionDom,
                usedFastPaste,
                labels,
                message: res.message,
                latencyMs: Math.round(performance.now() - t0),
              };
            }
            stepOk = Boolean(res?.ok);
          }
        } else if (act.action === "drag") {
          const b1 = parseNormalizedBox2d(act.box_2d, opts.screenWidth, opts.screenHeight);
          const b2 = parseNormalizedBox2d(act.end_box_2d, opts.screenWidth, opts.screenHeight);
          if (b1 && b2) {
            const res = await driveDragOsViaBridge({
              x1: b1.cxNorm,
              y1: b1.cyNorm,
              x2: b2.cxNorm,
              y2: b2.cyNorm,
              normalized: true,
              label,
              ...targetHint,
            });
            if (res?.aborted_by_user || res?.emergency_stopped) {
              return {
                ok: false,
                status: "stopped",
                executedCount,
                droppedCount: list.length - i,
                usedExtensionDom,
                usedFastPaste,
                labels,
                message: res.message,
                latencyMs: Math.round(performance.now() - t0),
              };
            }
            stepOk = Boolean(res?.ok);
          }
        } else if (act.action === "hotkey" && act.combo) {
          let res = await driveHotkeyOsViaBridge(act.combo, targetHint);
          if (!res?.ok && !res?.aborted_by_user && !res?.emergency_stopped) {
            if (targetHint.targetHwnd || targetHint.targetTitle) {
              await focusOsWindowViaBridge({
                hwnd: targetHint.targetHwnd,
                title: targetHint.targetTitle,
              }).catch(() => false);
            }
            await sleep(75);
            res = await driveHotkeyOsViaBridge(act.combo, targetHint);
          }
          stepOk = Boolean(res?.ok);
        } else if (act.action === "paste" && typeof act.text === "string") {
          usedFastPaste = true;
          let res = await drivePasteOsViaBridge(act.text, {
            pressEnter: Boolean(act.press_enter),
            restoreClipboard: true,
            ...targetHint,
          });
          if (!res?.ok && !res?.aborted_by_user && !res?.emergency_stopped) {
            if (targetHint.targetHwnd || targetHint.targetTitle) {
              await focusOsWindowViaBridge({
                hwnd: targetHint.targetHwnd,
                title: targetHint.targetTitle,
              }).catch(() => false);
            }
            await sleep(75);
            res = await drivePasteOsViaBridge(act.text, {
              pressEnter: Boolean(act.press_enter),
              restoreClipboard: true,
              ...targetHint,
            });
          }
          stepOk = Boolean(res?.ok);
        } else if (act.action === "type" && typeof act.text === "string") {
          if (act.text.length >= 18 || act.text.includes("\n")) {
            usedFastPaste = true;
            let res = await drivePasteOsViaBridge(act.text, {
              pressEnter: Boolean(act.press_enter),
              restoreClipboard: true,
              ...targetHint,
            });
            if (!res?.ok && !res?.aborted_by_user && !res?.emergency_stopped) {
              await sleep(75);
              res = await drivePasteOsViaBridge(act.text, {
                pressEnter: Boolean(act.press_enter),
                restoreClipboard: true,
                ...targetHint,
              });
            }
            stepOk = Boolean(res?.ok);
          } else {
            let res = await driveTypeOsViaBridge(act.text, targetHint);
            if (!res?.ok && !res?.aborted_by_user && !res?.emergency_stopped) {
              await sleep(75);
              res = await driveTypeOsViaBridge(act.text, targetHint);
            }
            stepOk = Boolean(res?.ok);
            if (stepOk && act.press_enter) {
              await sleep(32);
              await driveHotkeyOsViaBridge("Enter", targetHint);
            }
          }
        } else if (act.action === "scroll") {
          let res = await driveScrollOsViaBridge(
            typeof act.delta_y === "number" ? act.delta_y : -360,
            targetHint
          );
          if (!res?.ok && !res?.aborted_by_user && !res?.emergency_stopped) {
            await sleep(75);
            res = await driveScrollOsViaBridge(
              typeof act.delta_y === "number" ? act.delta_y : -360,
              targetHint
            );
          }
          stepOk = Boolean(res?.ok);
        } else if (act.action === "launch" && act.app) {
          const res = await launchOsAppViaBridge(act.app, act.url);
          stepOk = Boolean(res?.ok);
        } else if (act.action === "focus" && act.app) {
          stepOk = await focusOsWindowViaBridge({ title: act.app });
        } else if (
          act.action === "minimize" ||
          act.action === "maximize" ||
          act.action === "restore"
        ) {
          const res = await windowActionOsViaBridge({
            action: act.action,
            hwnd: act.app ? undefined : opts.targetHwnd,
            title: act.app || opts.targetTitle,
          });
          stepOk = Boolean(res?.ok);
        } else if (act.action === "open_url" && act.url) {
          if (canUseExt) {
            try {
              const onBlankTab = Boolean(opts.targetTitle && /\bnew\s+tab\b/i.test(opts.targetTitle));
              await extBridge.openTab(act.url, !onBlankTab);
              stepOk = true;
              usedExtensionDom = true;
            } catch {
              stepOk = false;
            }
          }
          if (!stepOk) {
            // If Chrome is ALREADY on a blank New Tab, navigate directly inside it (Ctrl+L -> paste -> Enter)
            // instead of spawning an extra tab!
            const onBlankChromeTab = Boolean(
              opts.targetTitle && /\bnew\s+tab\b/i.test(opts.targetTitle)
            );
            if (onBlankChromeTab) {
              await driveHotkeyOsViaBridge("Ctrl+L", targetHint);
              await sleep(60);
              const pasted = await drivePasteOsViaBridge(act.url, {
                pressEnter: true,
                restoreClipboard: true,
                ...targetHint,
              });
              stepOk = Boolean(pasted?.ok);
              usedFastPaste = stepOk;
            }
            if (!stepOk) {
              const launched = await launchOsAppViaBridge(act.url);
              if (launched?.ok) {
                stepOk = true;
              } else {
                await driveHotkeyOsViaBridge("Ctrl+T", targetHint);
                await sleep(85);
                await drivePasteOsViaBridge(act.url, {
                  pressEnter: true,
                  restoreClipboard: true,
                  ...targetHint,
                });
                stepOk = true;
                usedFastPaste = true;
              }
            }
          }
        }
      }

      labels.push(label);
      if (stepOk) {
        executedCount += 1;
      }
      if (i + 1 < list.length) {
        await sleep(35);
      }
    }

    return {
      ok: executedCount > 0,
      status: executedCount > 0 ? "executed" : "error",
      executedCount,
      droppedCount: list.length - executedCount,
      usedExtensionDom,
      usedFastPaste,
      usedWindowsUia,
      usedBackgroundMode,
      needsDriveEscalation,
      labels,
      message: labels.length > 0 ? labels.join(" → ") : "Done.",
      latencyMs: Math.round(performance.now() - t0),
    };
  }
}

const BRAIN_SINGLETON_VERSION = 79;

const globalForLiveBrain = globalThis as unknown as {
  __ricoUnifiedLiveBrain?: RicoUnifiedLiveBrain;
  __ricoUnifiedLiveBrainVersion?: number;
};

export function getUnifiedLiveBrain(): RicoUnifiedLiveBrain {
  if (
    !globalForLiveBrain.__ricoUnifiedLiveBrain ||
    globalForLiveBrain.__ricoUnifiedLiveBrainVersion !== BRAIN_SINGLETON_VERSION
  ) {
    globalForLiveBrain.__ricoUnifiedLiveBrain = new RicoUnifiedLiveBrain();
    globalForLiveBrain.__ricoUnifiedLiveBrainVersion = BRAIN_SINGLETON_VERSION;
  }
  return globalForLiveBrain.__ricoUnifiedLiveBrain;
}
