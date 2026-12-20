import { promises as fs } from "node:fs";
import path from "node:path";
import { GoogleGenAI, MediaProcessing, type Interactions } from "@google/genai";
import {
  createGeminiDecision,
  getConfiguredGeminiApiKey,
} from "./gemini-decision-client";
import { getUnifiedLiveBrain } from "./live-brain";
import { captureOsRingScreenViaBridge } from "./os-bridge-client";
import { upsertTaughtSkill, type TaughtSkill } from "./taught-skills";
import type {
  DecisionContentBlock,
  DecisionQuestion,
  ImageResolution,
  VideoMimeType,
  VideoProcessingMode,
} from "./types";

/**
 * Task 10E — Video Intelligence Engine
 *
 * Three unified video capabilities built on Google's native Gemini video stack:
 *   1. **150 ms Live Video Triggers (`gemini-decision-2`):** Zero-output-token `noul`
 *      event detection over rolling DXGI/tab frames or short video clips — strictly
 *      change-gated (0 tokens on static screens) with per-rule cooldowns & auto-dispatch.
 *   2. **Long-Form Video Analysis (`gemini-helium`, `processing: "agentic"`):**
 *      Model-driven dynamic 5–10 FPS adaptive timeline zoom across YouTube URLs,
 *      local MP4/WebM/MOV files (inline <= 18 MB or automatic Files API upload),
 *      and inline clips — returning timestamped moments, answers, and zoom telemetry.
 *   3. **Video-to-Action (`compilePlaybookFromVideo` + `executeVideoToAction`):**
 *      Watches a tutorial video, compiles a structured executable playbook (`steps`,
 *      `targetApp`, `startUrl`, `compiledGoal`), optionally persists it into Teach Rico
 *      (`.rico-desktop/taught-skills.json`), and dispatches it straight into Layer 3
 *      (`TaskHub` -> `HeliumStreamingEngine` / `ChromeTabWorker`) to execute live.
 */

export const VIDEO_INTELLIGENCE_MODEL = "gemini-helium";
export const VIDEO_TRIGGER_MODEL = "gemini-decision-2";
export const MAX_INLINE_VIDEO_BYTES = 18 * 1024 * 1024; // 18 MB inline threshold

// ---------------------------------------------------------------------------
// Video Source & Intent Types
// ---------------------------------------------------------------------------

export type VideoSourceInput =
  | {
      kind: "youtube";
      url: string;
    }
  | {
      kind: "uri";
      uri: string;
      mimeType?: VideoMimeType;
    }
  | {
      kind: "file";
      filePath: string;
      mimeType?: VideoMimeType;
    }
  | {
      kind: "base64";
      data: string;
      mimeType?: VideoMimeType;
      label?: string;
    };

export interface VideoTriggerRule {
  id: string;
  label: string;
  /** Natural-language condition evaluated by `gemini-decision-2` as a `noul` check. */
  condition: string;
  /** Minimum probability threshold in [0.5, 0.99] to fire (default 0.82). */
  threshold?: number;
  /** Minimum ms between repeated fires of this rule (default 8000). */
  cooldownMs?: number;
  /** If true, automatically disables the rule after firing once. */
  once?: boolean;
  /** Optional goal to dispatch to TaskHub when this trigger fires. */
  actionGoal?: string;
  /** Optional explicit URL associated with `actionGoal`. */
  actionUrl?: string;
  enabled?: boolean;
}

export interface VideoTriggerEvaluationItem {
  ruleId: string;
  label: string;
  triggered: boolean;
  probability: number;
  confidence: number;
  threshold: number;
  actionGoal?: string;
}

export interface EvaluateVideoTriggersOptions {
  rules: VideoTriggerRule[];
  /** Rolling 1..4 recent frames (JPEG/PNG base64) from DXGI ring or browser tab. */
  frames?: Array<{
    base64: string;
    mimeType?: "image/jpeg" | "image/png";
    capturedAt?: number;
  }>;
  /** Optional short video clip (base64 or URI) evaluated directly by `gemini-decision-2`. */
  video?: {
    data?: string;
    uri?: string;
    mimeType?: VideoMimeType;
    resolution?: ImageResolution;
    processing?: VideoProcessingMode;
  };
  contextNote?: string;
  resolution?: ImageResolution;
  apiKey?: string;
  timeoutMs?: number;
  /** Injectable decision runner for deterministic unit tests. */
  decisionRunner?: typeof createGeminiDecision;
}

export interface EvaluateVideoTriggersResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  estimatedCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  evaluations: VideoTriggerEvaluationItem[];
  fired: VideoTriggerEvaluationItem[];
  error?: string;
}

export interface VideoTriggerEvent {
  id: string;
  ts: number;
  ruleId: string;
  label: string;
  probability: number;
  confidence: number;
  latencyMs: number;
  frameHash?: string;
  actionGoal?: string;
  dispatchedTaskId?: string;
}

export interface VideoMoment {
  timestamp: string;
  endTimestamp?: string;
  title: string;
  detail: string;
  visualCue?: string;
}

export interface VideoAnalysisUsage {
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  toolUseTokens: number;
  thoughtTokens: number;
}

export interface AnalyzeVideoOptions {
  source: VideoSourceInput;
  /** Question or analysis focus (e.g. "Summarize key takeaways", "Find when error occurs"). */
  prompt?: string;
  /** `agentic` (default — dynamic 5-10 FPS zoom), `auto`, `static`, or custom static options. */
  processing?: VideoProcessingMode;
  thinkingLevel?: "minimal" | "low" | "medium";
  model?: string;
  /** Delete uploaded Gemini File API artifact after completion (default true). */
  cleanupUploadedFile?: boolean;
  apiKey?: string;
  /** Injectable Interactions client for deterministic unit tests. */
  interactionsClient?: VideoInteractionsClientLike;
}

export interface AnalyzeVideoResult {
  ok: boolean;
  sourceLabel: string;
  modelUsed: string;
  processingMode: string;
  latencyMs: number;
  agenticZoomCalls: number;
  summary: string;
  answer: string;
  moments: VideoMoment[];
  detectedApps: string[];
  keyFacts: string[];
  rawText: string;
  usage: VideoAnalysisUsage;
  error?: string;
}

export interface VideoPlaybookStep {
  index: number;
  timestamp: string;
  action: string;
  target?: string;
  value?: string;
  expectedOutcome?: string;
  commandHint?: string;
}

export interface VideoActionPlaybook {
  id: string;
  title: string;
  sourceLabel: string;
  targetApp: string;
  startUrl?: string;
  summary: string;
  prerequisites: string[];
  steps: VideoPlaybookStep[];
  compiledGoal: string;
  taughtSkillInstructions: string;
  createdAt: string;
}

export interface CompilePlaybookOptions {
  source: VideoSourceInput;
  /** Optional user override/customization (e.g. "Use my company name PayKord instead"). */
  userGoal?: string;
  processing?: VideoProcessingMode;
  thinkingLevel?: "minimal" | "low" | "medium";
  model?: string;
  apiKey?: string;
  interactionsClient?: VideoInteractionsClientLike;
}

export interface CompilePlaybookResult {
  ok: boolean;
  playbook: VideoActionPlaybook | null;
  modelUsed: string;
  processingMode: string;
  latencyMs: number;
  agenticZoomCalls: number;
  usage: VideoAnalysisUsage;
  error?: string;
}

export interface VideoToActionOptions extends CompilePlaybookOptions {
  /** Save compiled playbook into `.rico-desktop/taught-skills.json` (default true). */
  saveAsTaughtSkill?: boolean;
  /** Immediately dispatch compiled playbook into desktop/browser execution (default true). */
  executeNow?: boolean;
  /** Custom task dispatcher (defaults to a no-op if not provided; TaskHub/API supplies real launcher). */
  dispatchTask?: (opts: {
    goal: string;
    url?: string;
    playbook: VideoActionPlaybook;
  }) => Promise<{ taskId: string; lane?: string }> | { taskId: string; lane?: string };
}

export interface VideoToActionResult extends CompilePlaybookResult {
  savedSkill?: TaughtSkill | null;
  dispatchedTaskId?: string | null;
  dispatchedLane?: string | null;
}

export interface VideoInteractionsResponseLike {
  id?: string;
  status?: string;
  output_text?: string;
  steps?: Array<Record<string, unknown>>;
  outputs?: Array<Record<string, unknown>>;
  usage?: {
    total_tokens?: number;
    total_input_tokens?: number;
    total_output_tokens?: number;
    total_tool_use_tokens?: number;
    total_thought_tokens?: number;
  };
}

export interface VideoInteractionsClientLike {
  create: (
    params: Interactions.InteractionCreateParams.CreateModelInteractionParamsNonStreaming
  ) => Promise<VideoInteractionsResponseLike>;
}

// ---------------------------------------------------------------------------
// Source & Natural-Language Video Intent Helpers
// ---------------------------------------------------------------------------

const VIDEO_EXT_MIME_MAP: Record<string, VideoMimeType> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/mov",
  ".avi": "video/avi",
  ".mpeg": "video/mpeg",
  ".mpg": "video/mpg",
  ".flv": "video/x-flv",
  ".wmv": "video/wmv",
  ".3gp": "video/3gpp",
  ".3gpp": "video/3gpp",
};

const YOUTUBE_URL_RE =
  /https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?[^\s"'<>]*v=[\w-]+[^\s"'<>]*|shorts\/[\w-]+[^\s"'<>]*|live\/[\w-]+[^\s"'<>]*)|youtu\.be\/[\w-]+[^\s"'<>]*)/i;

const LOCAL_VIDEO_PATH_RE =
  /(?:[A-Za-z]:\\[^\r\n"']+?\.(?:mp4|webm|mov|avi|mpeg|mpg|mkv|3gp|wmv|flv)|\/[^\s"']+?\.(?:mp4|webm|mov|avi|mpeg|mpg|mkv|3gp|wmv|flv))/i;

const VIDEO_FILE_URL_RE =
  /https?:\/\/[^\s"'<>]+?\.(?:mp4|webm|mov|avi|mpeg|mpg)(?:\?[^\s"'<>]*)?/i;

const VIDEO_ACTION_VERB_RE =
  /\b(do\s+(?:the\s+same|what(?:'s|\s+is)\s+in|this|those\s+steps|it)|follow\s+(?:this|the)\s+(?:tutorial|video|steps)|replicate|recreate|copy\s+(?:the\s+steps|this\s+tutorial)|execute|apply\s+(?:the\s+steps|this)|learn\s+(?:this|from)\s+(?:the\s+)?(?:video|tutorial)\s+and|watch\s+.+\s+and\s+(?:do|follow|build|create|make|set\s+up|configure|apply|replicate|run))\b/i;

const VIDEO_ANALYSIS_VERB_RE =
  /\b(analyze|analyse|summarize|summarise|explain|break\s+down|what\s+happens\s+in|what\s+is\s+(?:in|shown\s+in)|extract\s+(?:steps|timestamps|moments)|transcribe|find\s+(?:the\s+timestamp|when|where)\s+in|review\s+this\s+video|watch\s+this\s+(?:video|tutorial|clip|recording))\b/i;

export function isYouTubeUrl(url: string): boolean {
  return YOUTUBE_URL_RE.test(url.trim());
}

export function inferVideoMimeType(filePathOrUrl: string): VideoMimeType {
  const clean = filePathOrUrl.split("?")[0].split("#")[0].toLowerCase();
  const ext = path.extname(clean);
  return VIDEO_EXT_MIME_MAP[ext] ?? "video/mp4";
}

export function extractVideoSourceFromText(text: string): VideoSourceInput | null {
  const clean = text.trim();
  if (!clean) return null;

  const ytMatch = clean.match(YOUTUBE_URL_RE);
  if (ytMatch?.[0]) {
    return {
      kind: "youtube",
      url: ytMatch[0].replace(/[.,;!?)]+$/, ""),
    };
  }

  const localMatch = clean.match(LOCAL_VIDEO_PATH_RE);
  if (localMatch?.[0]) {
    const filePath = localMatch[0].replace(/^["']|["']$/g, "");
    return {
      kind: "file",
      filePath,
      mimeType: inferVideoMimeType(filePath),
    };
  }

  const fileUrlMatch = clean.match(VIDEO_FILE_URL_RE);
  if (fileUrlMatch?.[0]) {
    const uri = fileUrlMatch[0].replace(/[.,;!?)]+$/, "");
    return {
      kind: "uri",
      uri,
      mimeType: inferVideoMimeType(uri),
    };
  }

  return null;
}

export interface VideoIntelligenceIntent {
  mode: "none" | "analyze" | "video_to_action";
  source: VideoSourceInput | null;
}

/**
 * Classifies whether a user goal is asking for Video Analysis or Video-to-Action
 * (distinct from simple screen video playback like "open YouTube and play lo-fi music").
 */
export function classifyVideoIntelligenceIntent(
  goal: string,
  explicitUrl?: string
): VideoIntelligenceIntent {
  const combined = explicitUrl ? `${goal} ${explicitUrl}` : goal;
  const source = extractVideoSourceFromText(combined);
  if (!source) {
    return { mode: "none", source: null };
  }

  if (VIDEO_ACTION_VERB_RE.test(goal)) {
    return { mode: "video_to_action", source };
  }

  if (VIDEO_ANALYSIS_VERB_RE.test(goal)) {
    return { mode: "analyze", source };
  }

  // Local .mp4/.webm recording mentioned with "watch/tutorial/steps" defaults to analyze or video_to_action
  if (source.kind === "file") {
    return { mode: "analyze", source };
  }

  return { mode: "none", source };
}

// ---------------------------------------------------------------------------
// JSON & Output Parsing Helpers
// ---------------------------------------------------------------------------

function extractTextFromInteraction(res: VideoInteractionsResponseLike): {
  text: string;
  agenticZoomCalls: number;
} {
  let agenticZoomCalls = 0;
  const fallbackChunks: string[] = [];

  if (Array.isArray(res.steps)) {
    for (const step of res.steps) {
      const stepType = typeof step.type === "string" ? step.type : "";
      if (stepType === "processing_call") {
        agenticZoomCalls += 1;
      } else if (stepType === "text" && typeof step.text === "string") {
        fallbackChunks.push(step.text);
      } else if (stepType === "model_output" && Array.isArray(step.content)) {
        for (const block of step.content as Array<Record<string, unknown>>) {
          if (block.type === "text" && typeof block.text === "string") {
            fallbackChunks.push(block.text);
          }
        }
      }
    }
  }

  if (Array.isArray(res.outputs)) {
    for (const out of res.outputs) {
      const outType = typeof out.type === "string" ? out.type : "";
      if (outType === "processing_call") {
        agenticZoomCalls += 1;
      } else if (outType === "text" && typeof out.text === "string") {
        fallbackChunks.push(out.text);
      }
    }
  }

  const text =
    typeof res.output_text === "string" && res.output_text.trim().length > 0
      ? res.output_text.trim()
      : fallbackChunks.join("").trim();

  return { text, agenticZoomCalls };
}

function parseLooseJsonObject<T>(rawText: string): T | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const stripped = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    return JSON.parse(stripped) as T;
  } catch {
    // Try extracting the outermost JSON object block
    const firstBrace = stripped.indexOf("{");
    const lastBrace = stripped.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(stripped.slice(firstBrace, lastBrace + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function normalizeUsage(
  raw?: VideoInteractionsResponseLike["usage"]
): VideoAnalysisUsage {
  return {
    totalTokens: raw?.total_tokens ?? 0,
    inputTokens: raw?.total_input_tokens ?? 0,
    outputTokens: raw?.total_output_tokens ?? 0,
    toolUseTokens: raw?.total_tool_use_tokens ?? 0,
    thoughtTokens: raw?.total_thought_tokens ?? 0,
  };
}

function describeVideoSource(source: VideoSourceInput): string {
  switch (source.kind) {
    case "youtube":
      return source.url;
    case "uri":
      return source.uri;
    case "file":
      return path.basename(source.filePath);
    case "base64":
      return source.label || `inline-video (${source.mimeType ?? "video/mp4"})`;
  }
}

function describeProcessingMode(mode: VideoProcessingMode): string {
  if (typeof mode === "string") return mode;
  const parts: string[] = ["static"];
  if (typeof mode.fps === "number") parts.push(`${mode.fps}fps`);
  if (mode.content_layers?.length) parts.push(mode.content_layers.join("+"));
  return parts.join(":");
}

async function prepareVideoContentBlock(
  source: VideoSourceInput,
  processing: VideoProcessingMode,
  ai: GoogleGenAI | null
): Promise<{
  block: Interactions.VideoContent;
  uploadedFileName?: string;
  inlineData?: { data: string; mimeType: VideoMimeType };
}> {
  if (source.kind === "youtube") {
    if (!isYouTubeUrl(source.url)) {
      throw new Error(`Invalid YouTube URL: ${source.url}`);
    }
    return {
      block: {
        type: "video",
        uri: source.url,
        processing,
      },
    };
  }

  if (source.kind === "uri") {
    return {
      block: {
        type: "video",
        uri: source.uri,
        mime_type: source.mimeType,
        processing,
      },
    };
  }

  if (source.kind === "base64") {
    const mimeType = source.mimeType ?? "video/mp4";
    const cleaned = source.data.replace(/^data:[^;]+;base64,/, "").trim();
    if (!cleaned) {
      throw new Error("Base64 video data is empty.");
    }
    return {
      block: {
        type: "video",
        data: cleaned,
        mime_type: mimeType,
        processing,
      },
      inlineData: { data: cleaned, mimeType },
    };
  }

  // Local file path: inline when <= 18 MB, otherwise upload via Gemini Files API
  const stat = await fs.stat(source.filePath);
  if (!stat.isFile()) {
    throw new Error(`Video path is not a file: ${source.filePath}`);
  }
  const mimeType = source.mimeType ?? inferVideoMimeType(source.filePath);

  if (stat.size <= MAX_INLINE_VIDEO_BYTES) {
    const buf = await fs.readFile(source.filePath);
    const b64 = buf.toString("base64");
    return {
      block: {
        type: "video",
        data: b64,
        mime_type: mimeType,
        processing,
      },
      inlineData: { data: b64, mimeType },
    };
  }

  if (!ai) {
    throw new Error(
      `Video file (${Math.round(stat.size / (1024 * 1024))} MB) exceeds 18 MB inline limit and requires a live GoogleGenAI client for Files API upload.`
    );
  }

  const uploaded = await ai.files.upload({
    file: source.filePath,
    config: { mimeType },
  });

  if (!uploaded.name || !uploaded.uri) {
    throw new Error("Gemini Files API upload did not return a file URI.");
  }

  // Poll until file finishes processing (state === "ACTIVE")
  let current = uploaded;
  const deadline = Date.now() + 90_000;
  while (current.state === "PROCESSING" && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    current = await ai.files.get({ name: uploaded.name });
  }
  if (current.state === "FAILED") {
    throw new Error(
      `Gemini Files API failed to process video: ${current.error?.message || "unknown error"}`
    );
  }

  return {
    block: {
      type: "video",
      uri: current.uri ?? uploaded.uri,
      mime_type: mimeType,
      processing,
    },
    uploadedFileName: uploaded.name,
  };
}

// ---------------------------------------------------------------------------
// Pillar 1 — 150 ms Live Video Event Triggers (`gemini-decision-2`)
// ---------------------------------------------------------------------------

/**
 * Evaluates 1..N live video event triggers in a single `gemini-decision-2` pass
 * (~150 ms on rolling frames, 0 output tokens, $0.10/1M input or Free Tier).
 *
 * Strictly obeys the Golden Rule: `gemini-decision-2` ONLY classifies events and
 * never plans or drives desktop execution directly.
 */
export async function evaluateLiveVideoTriggers(
  opts: EvaluateVideoTriggersOptions
): Promise<EvaluateVideoTriggersResult> {
  const t0 = Date.now();
  const activeRules = opts.rules.filter((r) => r.enabled !== false && r.condition.trim());

  if (activeRules.length === 0) {
    return {
      ok: true,
      model: VIDEO_TRIGGER_MODEL,
      latencyMs: 0,
      estimatedCostUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      evaluations: [],
      fired: [],
    };
  }

  const frames = (opts.frames ?? []).filter((f) => Boolean(f.base64)).slice(-4);
  const hasVideoClip = Boolean(opts.video && (opts.video.data || opts.video.uri));

  if (frames.length === 0 && !hasVideoClip) {
    return {
      ok: false,
      model: VIDEO_TRIGGER_MODEL,
      latencyMs: Date.now() - t0,
      estimatedCostUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      evaluations: [],
      fired: [],
      error: "Provide at least one frame or a video clip to evaluate triggers.",
    };
  }

  const input: DecisionContentBlock[] = [];
  if (opts.contextNote?.trim()) {
    input.push({ type: "text", text: opts.contextNote.trim() });
  }

  if (hasVideoClip && opts.video) {
    input.push({
      type: "video",
      data: opts.video.data
        ? opts.video.data.replace(/^data:[^;]+;base64,/, "")
        : undefined,
      uri: opts.video.uri,
      mime_type: opts.video.mimeType ?? "video/mp4",
      resolution: opts.video.resolution ?? opts.resolution ?? "low",
      processing: opts.video.processing,
    });
  } else {
    if (frames.length > 1) {
      input.push({
        type: "text",
        text: `Rolling live video capture (${frames.length} chronological frames, oldest to newest). Evaluate each trigger against the latest state and visible motion/change.`,
      });
    }
    for (const frame of frames) {
      input.push({
        type: "image",
        data: frame.base64.replace(/^data:[^;]+;base64,/, ""),
        mime_type: frame.mimeType ?? "image/jpeg",
        resolution: opts.resolution ?? "low",
      });
    }
  }

  const questions: Record<string, DecisionQuestion> = {};
  const keyToRule = new Map<string, VideoTriggerRule>();
  activeRules.forEach((rule, idx) => {
    const qKey = `trig_${idx}_${rule.id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 32)}`;
    keyToRule.set(qKey, rule);
    questions[qKey] = {
      type: "noul",
      instructions: rule.condition.trim(),
      criteria: {
        true_description: `The condition "${rule.label}" is clearly visible or occurring now.`,
        false_description: `The condition "${rule.label}" is NOT occurring.`,
      },
    };
  });

  try {
    const runner = opts.decisionRunner ?? createGeminiDecision;
    const res = await runner({
      model: VIDEO_TRIGGER_MODEL,
      input,
      questions,
      apiKey: opts.apiKey,
      timeoutMs: opts.timeoutMs ?? 4500,
    });

    const evaluations: VideoTriggerEvaluationItem[] = [];
    for (const [qKey, rule] of Array.from(keyToRule.entries())) {
      const ans = res.answers[qKey];
      const threshold = Math.max(0.5, Math.min(0.99, rule.threshold ?? 0.82));
      let probability = 0;
      let confidence = 0;
      if (ans?.type === "noul") {
        probability = ans.noul;
        confidence = ans.confidence;
      } else if (ans?.type === "choice") {
        probability = ans.choice === "YES" ? ans.confidence : 0;
        confidence = ans.confidence;
      }

      evaluations.push({
        ruleId: rule.id,
        label: rule.label,
        triggered: probability >= threshold,
        probability,
        confidence,
        threshold,
        actionGoal: rule.actionGoal,
      });
    }

    return {
      ok: true,
      model: res.model,
      latencyMs: res.latencyMs,
      estimatedCostUsd: res.estimatedCostUsd,
      inputTokens: res.usage.total_input_tokens,
      outputTokens: res.usage.total_output_tokens,
      evaluations,
      fired: evaluations.filter((e) => e.triggered),
    };
  } catch (err) {
    return {
      ok: false,
      model: VIDEO_TRIGGER_MODEL,
      latencyMs: Date.now() - t0,
      estimatedCostUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      evaluations: [],
      fired: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// ---------------------------------------------------------------------------
// Live Video Trigger Watcher (Change-Gated Zero-Idle-Token Background Daemon)
// ---------------------------------------------------------------------------

export interface VideoTriggerWatcherDeps {
  captureFrame?: () => Promise<{
    ok: boolean;
    base64: string;
    mimeType?: "image/jpeg" | "image/png";
    hash: string;
  }>;
  decisionRunner?: typeof createGeminiDecision;
  onTriggerAction?: (
    event: VideoTriggerEvent,
    rule: VideoTriggerRule
  ) => Promise<string | void> | string | void;
}

export interface VideoTriggerWatcherSnapshot {
  running: boolean;
  intervalMs: number;
  maxRollingFrames: number;
  ticksTotal: number;
  skippedUnchangedTicks: number;
  evaluationsRun: number;
  lastLatencyMs: number;
  lastError: string | null;
  rules: VideoTriggerRule[];
  recentEvents: VideoTriggerEvent[];
}

export class LiveVideoTriggerWatcher {
  private rules = new Map<string, VideoTriggerRule>();
  private lastFiredAt = new Map<string, number>();
  private rollingFrames: Array<{
    base64: string;
    mimeType: "image/jpeg" | "image/png";
    hash: string;
    capturedAt: number;
  }> = [];
  private recentEvents: VideoTriggerEvent[] = [];
  private listeners = new Set<(event: VideoTriggerEvent) => void>();

  private running = false;
  private intervalMs = 600;
  private maxRollingFrames = 2;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight = false;
  private lastEvaluatedHash = "";
  private ticksTotal = 0;
  private skippedUnchangedTicks = 0;
  private evaluationsRun = 0;
  private lastLatencyMs = 0;
  private lastError: string | null = null;
  private deps: VideoTriggerWatcherDeps = {};

  constructor(deps?: VideoTriggerWatcherDeps) {
    if (deps) this.deps = deps;
  }

  public setDeps(deps: VideoTriggerWatcherDeps): void {
    this.deps = { ...this.deps, ...deps };
  }

  public addRule(rule: Omit<VideoTriggerRule, "id"> & { id?: string }): VideoTriggerRule {
    const id =
      rule.id?.trim() ||
      `vtrig-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const normalized: VideoTriggerRule = {
      id,
      label: rule.label.trim() || "Video Trigger",
      condition: rule.condition.trim(),
      threshold: rule.threshold ?? 0.82,
      cooldownMs: rule.cooldownMs ?? 8000,
      once: Boolean(rule.once),
      actionGoal: rule.actionGoal?.trim() || undefined,
      actionUrl: rule.actionUrl?.trim() || undefined,
      enabled: rule.enabled !== false,
    };
    this.rules.set(id, normalized);
    return normalized;
  }

  public removeRule(ruleId: string): boolean {
    this.lastFiredAt.delete(ruleId);
    return this.rules.delete(ruleId);
  }

  public clearRules(): void {
    this.rules.clear();
    this.lastFiredAt.clear();
  }

  public listRules(): VideoTriggerRule[] {
    return Array.from(this.rules.values());
  }

  public subscribe(cb: (event: VideoTriggerEvent) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  public start(opts?: { intervalMs?: number; maxRollingFrames?: number }): void {
    if (opts?.intervalMs) {
      this.intervalMs = Math.max(250, Math.min(10_000, opts.intervalMs));
    }
    if (opts?.maxRollingFrames) {
      this.maxRollingFrames = Math.max(1, Math.min(4, opts.maxRollingFrames));
    }
    if (this.running) return;
    this.running = true;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
    if (typeof this.timer === "object" && this.timer !== null && "unref" in this.timer) {
      (this.timer as { unref?: () => void }).unref?.();
    }
    void this.tick();
  }

  public stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public resetForTests(): void {
    this.stop();
    this.rules.clear();
    this.lastFiredAt.clear();
    this.rollingFrames = [];
    this.recentEvents = [];
    this.lastEvaluatedHash = "";
    this.ticksTotal = 0;
    this.skippedUnchangedTicks = 0;
    this.evaluationsRun = 0;
    this.lastLatencyMs = 0;
    this.lastError = null;
  }

  /**
   * Executes one change-gated trigger evaluation cycle.
   * When the captured frame hash matches `lastEvaluatedHash`, returns immediately
   * with 0 API calls and $0 cost.
   */
  public async tick(explicitFrame?: {
    base64: string;
    mimeType?: "image/jpeg" | "image/png";
    hash: string;
  }): Promise<{ skipped: boolean; events: VideoTriggerEvent[] }> {
    if (this.inFlight) return { skipped: true, events: [] };
    const enabledRules = Array.from(this.rules.values()).filter(
      (r) => r.enabled !== false && r.condition.trim().length > 0
    );
    if (enabledRules.length === 0) return { skipped: true, events: [] };

    this.inFlight = true;
    this.ticksTotal += 1;

    try {
      const captured = explicitFrame
        ? {
            ok: true,
            base64: explicitFrame.base64,
            mimeType: explicitFrame.mimeType ?? ("image/jpeg" as const),
            hash: explicitFrame.hash,
          }
        : this.deps.captureFrame
          ? await this.deps.captureFrame()
          : await captureOsRingScreenViaBridge({
              maxWidth: 1024,
              quality: 78,
            }).then((r) => ({
              ok: Boolean(r?.ok && r.base64),
              base64: r?.base64 || "",
              mimeType: "image/jpeg" as const,
              hash: r?.hash || "",
            }));

      if (!captured.ok || !captured.base64) {
        return { skipped: true, events: [] };
      }

      // Strictly change-gated: skip unchanged screen frames (0 tokens / $0!)
      if (captured.hash && captured.hash === this.lastEvaluatedHash) {
        this.skippedUnchangedTicks += 1;
        return { skipped: true, events: [] };
      }

      this.lastEvaluatedHash = captured.hash;
      this.rollingFrames.push({
        base64: captured.base64,
        mimeType: captured.mimeType ?? "image/jpeg",
        hash: captured.hash,
        capturedAt: Date.now(),
      });
      if (this.rollingFrames.length > this.maxRollingFrames) {
        this.rollingFrames = this.rollingFrames.slice(-this.maxRollingFrames);
      }

      const now = Date.now();
      const eligibleRules = enabledRules.filter((rule) => {
        const last = this.lastFiredAt.get(rule.id) ?? 0;
        return now - last >= (rule.cooldownMs ?? 8000);
      });

      if (eligibleRules.length === 0) {
        return { skipped: true, events: [] };
      }

      this.evaluationsRun += 1;
      const result = await evaluateLiveVideoTriggers({
        rules: eligibleRules,
        frames: this.rollingFrames,
        resolution: "low",
        decisionRunner: this.deps.decisionRunner,
      });

      this.lastLatencyMs = result.latencyMs;
      if (!result.ok) {
        this.lastError = result.error ?? "Trigger evaluation failed.";
        return { skipped: false, events: [] };
      }
      this.lastError = null;

      const emitted: VideoTriggerEvent[] = [];
      for (const hit of result.fired) {
        const rule = this.rules.get(hit.ruleId);
        if (!rule) continue;

        this.lastFiredAt.set(rule.id, Date.now());
        if (rule.once) {
          rule.enabled = false;
        }

        const event: VideoTriggerEvent = {
          id: `vevt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          ts: Date.now(),
          ruleId: rule.id,
          label: rule.label,
          probability: hit.probability,
          confidence: hit.confidence,
          latencyMs: result.latencyMs,
          frameHash: captured.hash,
          actionGoal: rule.actionGoal,
        };

        if (this.deps.onTriggerAction) {
          try {
            const taskId = await this.deps.onTriggerAction(event, rule);
            if (typeof taskId === "string" && taskId) {
              event.dispatchedTaskId = taskId;
            }
          } catch {
            // Keep trigger watcher alive even if action handler throws
          }
        }

        emitted.push(event);
        this.recentEvents.push(event);
        if (this.recentEvents.length > 40) {
          this.recentEvents = this.recentEvents.slice(-40);
        }
        this.listeners.forEach((cb) => {
          try {
            cb(event);
          } catch {
            // ignore listener error
          }
        });
      }

      return { skipped: false, events: emitted };
    } finally {
      this.inFlight = false;
    }
  }

  public getSnapshot(): VideoTriggerWatcherSnapshot {
    return {
      running: this.running,
      intervalMs: this.intervalMs,
      maxRollingFrames: this.maxRollingFrames,
      ticksTotal: this.ticksTotal,
      skippedUnchangedTicks: this.skippedUnchangedTicks,
      evaluationsRun: this.evaluationsRun,
      lastLatencyMs: this.lastLatencyMs,
      lastError: this.lastError,
      rules: this.listRules(),
      recentEvents: [...this.recentEvents],
    };
  }
}

const globalVideoEngine = globalThis as unknown as {
  __ricoVideoTriggerWatcher?: LiveVideoTriggerWatcher;
  __ricoRecentVideoAnalyses?: Array<{
    id: string;
    ts: number;
    sourceLabel: string;
    summary: string;
    playbookTitle?: string;
    latencyMs: number;
    agenticZoomCalls: number;
  }>;
};

export function getLiveVideoTriggerWatcher(): LiveVideoTriggerWatcher {
  if (!globalVideoEngine.__ricoVideoTriggerWatcher) {
    globalVideoEngine.__ricoVideoTriggerWatcher = new LiveVideoTriggerWatcher();
  }
  return globalVideoEngine.__ricoVideoTriggerWatcher;
}

export function getRecentVideoAnalyses() {
  return [...(globalVideoEngine.__ricoRecentVideoAnalyses ?? [])];
}

function recordRecentVideoAnalysis(entry: {
  sourceLabel: string;
  summary: string;
  playbookTitle?: string;
  latencyMs: number;
  agenticZoomCalls: number;
}): void {
  const list = globalVideoEngine.__ricoRecentVideoAnalyses ?? [];
  list.push({
    id: `vid-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    ts: Date.now(),
    ...entry,
  });
  globalVideoEngine.__ricoRecentVideoAnalyses = list.slice(-20);
}

// ---------------------------------------------------------------------------
// Pillar 2 — Long-Form Video Analysis (`gemini-helium`, `processing: "agentic"`)
// ---------------------------------------------------------------------------

interface RawVideoAnalysisPayload {
  summary?: string;
  answer?: string;
  detectedApps?: string[];
  keyFacts?: string[];
  moments?: Array<{
    timestamp?: string;
    endTimestamp?: string;
    title?: string;
    detail?: string;
    visualCue?: string;
  }>;
}

/**
 * Analyzes any YouTube video, local MP4/WebM/MOV recording, or inline video clip
 * using `gemini-helium` with native `processing: "agentic"` (dynamic 5–10 FPS
 * server-side adaptive zoom) via Google's Interactions API.
 */
export async function analyzeVideoWithHelium(
  opts: AnalyzeVideoOptions
): Promise<AnalyzeVideoResult> {
  const t0 = Date.now();
  const model = opts.model ?? VIDEO_INTELLIGENCE_MODEL;
  const processing: VideoProcessingMode = opts.processing ?? "agentic";
  const processingMode = describeProcessingMode(processing);
  const sourceLabel = describeVideoSource(opts.source);
  const emptyUsage: VideoAnalysisUsage = {
    totalTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    toolUseTokens: 0,
    thoughtTokens: 0,
  };

  const apiKey = getConfiguredGeminiApiKey(opts.apiKey);
  if (!apiKey && !opts.interactionsClient) {
    return {
      ok: false,
      sourceLabel,
      modelUsed: model,
      processingMode,
      latencyMs: Date.now() - t0,
      agenticZoomCalls: 0,
      summary: "",
      answer: "",
      moments: [],
      detectedApps: [],
      keyFacts: [],
      rawText: "",
      usage: emptyUsage,
      error: "GEMINI_API_KEY is not configured.",
    };
  }

  const ai = apiKey ? new GoogleGenAI({ apiKey }) : null;
  let uploadedFileName: string | undefined;

  try {
    const prepared = await prepareVideoContentBlock(opts.source, processing, ai);
    uploadedFileName = prepared.uploadedFileName;

    const focusPrompt = opts.prompt?.trim()
      ? `USER REQUEST: ${opts.prompt.trim()}`
      : "USER REQUEST: Summarize the video clearly and extract every key moment with exact timestamps.";

    const instruction = [
      "You are Rico's Video Intelligence Engine using adaptive agentic video navigation.",
      "Inspect the video carefully (zooming into timestamps whenever text, UI buttons, numbers, or code appear).",
      focusPrompt,
      "Return STRICT JSON ONLY (no markdown fences) with this exact shape:",
      "{",
      '  "summary": "2-3 crisp sentences summarizing the entire video",',
      '  "answer": "Direct, concrete answer to the user request",',
      '  "detectedApps": ["App or website names visible in the video"],',
      '  "keyFacts": ["Important facts, numbers, URLs, or commands shown"],',
      '  "moments": [',
      '    { "timestamp": "00:00", "endTimestamp": "00:05", "title": "Short title", "detail": "Exact action or event shown", "visualCue": "On-screen text/button/visual cue" }',
      "  ]",
      "}",
    ].join("\n");

    let rawText = "";
    let agenticZoomCalls = 0;
    let usage = emptyUsage;

    const client: VideoInteractionsClientLike =
      opts.interactionsClient ??
      (ai!.interactions as unknown as VideoInteractionsClientLike);

    try {
      const res = await client.create({
        model,
        input: [prepared.block, { type: "text", text: instruction }],
        generation_config: {
          thinking_level: opts.thinkingLevel ?? "low",
        },
      });
      const extracted = extractTextFromInteraction(res);
      rawText = extracted.text;
      agenticZoomCalls = extracted.agenticZoomCalls;
      usage = normalizeUsage(res.usage);
    } catch (interactionErr) {
      // Fallback to `generateContent` with `MediaProcessing.AGENTIC` when inline data is present
      if (!ai || !prepared.inlineData || opts.interactionsClient) {
        throw interactionErr;
      }
      const mp =
        processing === "auto"
          ? MediaProcessing.AUTO
          : processing === "static" || typeof processing === "object"
            ? MediaProcessing.STATIC
            : MediaProcessing.AGENTIC;
      const genRes = await ai.models.generateContent({
        model,
        contents: [
          {
            role: "user",
            parts: [
              {
                inlineData: {
                  data: prepared.inlineData.data,
                  mimeType: prepared.inlineData.mimeType,
                },
                mediaProcessing: mp,
              },
              { text: instruction },
            ],
          },
        ],
      });
      rawText = (genRes.text ?? "").trim();
      usage = {
        totalTokens: genRes.usageMetadata?.totalTokenCount ?? 0,
        inputTokens: genRes.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: genRes.usageMetadata?.candidatesTokenCount ?? 0,
        toolUseTokens: 0,
        thoughtTokens: genRes.usageMetadata?.thoughtsTokenCount ?? 0,
      };
    }

    const parsed = parseLooseJsonObject<RawVideoAnalysisPayload>(rawText);
    const moments: VideoMoment[] = (parsed?.moments ?? [])
      .filter((m) => m && (m.title || m.detail))
      .map((m) => ({
        timestamp: String(m.timestamp || "00:00").trim(),
        endTimestamp: m.endTimestamp ? String(m.endTimestamp).trim() : undefined,
        title: String(m.title || m.detail || "Moment").trim(),
        detail: String(m.detail || m.title || "").trim(),
        visualCue: m.visualCue ? String(m.visualCue).trim() : undefined,
      }));

    const summary = (parsed?.summary || rawText || "Video analyzed.").trim();
    const answer = (parsed?.answer || summary).trim();
    const detectedApps = Array.isArray(parsed?.detectedApps)
      ? parsed.detectedApps.map((s) => String(s).trim()).filter(Boolean)
      : [];
    const keyFacts = Array.isArray(parsed?.keyFacts)
      ? parsed.keyFacts.map((s) => String(s).trim()).filter(Boolean)
      : [];

    const latencyMs = Date.now() - t0;
    recordRecentVideoAnalysis({
      sourceLabel,
      summary,
      latencyMs,
      agenticZoomCalls,
    });

    return {
      ok: true,
      sourceLabel,
      modelUsed: model,
      processingMode,
      latencyMs,
      agenticZoomCalls,
      summary,
      answer,
      moments,
      detectedApps,
      keyFacts,
      rawText,
      usage,
    };
  } catch (err) {
    return {
      ok: false,
      sourceLabel,
      modelUsed: model,
      processingMode,
      latencyMs: Date.now() - t0,
      agenticZoomCalls: 0,
      summary: "",
      answer: "",
      moments: [],
      detectedApps: [],
      keyFacts: [],
      rawText: "",
      usage: emptyUsage,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (uploadedFileName && ai && opts.cleanupUploadedFile !== false) {
      await ai.files.delete({ name: uploadedFileName }).catch(() => {});
    }
  }
}

// ---------------------------------------------------------------------------
// Pillar 3 — Video-to-Action (Watch Tutorial -> Compile Playbook -> Execute)
// ---------------------------------------------------------------------------

interface RawPlaybookPayload {
  title?: string;
  targetApp?: string;
  startUrl?: string | null;
  summary?: string;
  prerequisites?: string[];
  steps?: Array<{
    timestamp?: string;
    action?: string;
    target?: string;
    value?: string;
    expectedOutcome?: string;
    commandHint?: string;
  }>;
}

export function formatPlaybookAsCompiledGoal(
  playbook: Pick<
    VideoActionPlaybook,
    "title" | "targetApp" | "startUrl" | "steps"
  >,
  userGoal?: string
): string {
  const stepLines = playbook.steps.map((s) => {
    const pieces = [`${s.index}. ${s.action}`];
    if (s.target && !s.action.toLowerCase().includes(s.target.toLowerCase())) {
      pieces.push(`(target: ${s.target})`);
    }
    if (s.value) {
      pieces.push(`with "${s.value}"`);
    }
    return pieces.join(" ");
  });

  return [
    userGoal?.trim()
      ? `Execute tutorial "${playbook.title}" in ${playbook.targetApp} (${userGoal.trim()}).`
      : `Execute tutorial "${playbook.title}" in ${playbook.targetApp}.`,
    playbook.startUrl ? `Start URL: ${playbook.startUrl}` : "",
    "Follow these exact steps observed from the video:",
    ...stepLines,
  ]
    .filter(Boolean)
    .join("\n");
}

export function formatPlaybookAsTaughtSkill(
  playbook: Pick<
    VideoActionPlaybook,
    "title" | "targetApp" | "startUrl" | "summary" | "steps"
  >
): string {
  const lines = [
    `Playbook learned from video: ${playbook.title}`,
    playbook.summary ? `Summary: ${playbook.summary}` : "",
    playbook.startUrl ? `Start URL: ${playbook.startUrl}` : "",
    "Steps:",
    ...playbook.steps.map(
      (s) =>
        `${s.index}. [${s.timestamp}] ${s.action}${s.target ? ` -> ${s.target}` : ""}${s.value ? ` ("${s.value}")` : ""}${s.expectedOutcome ? ` | Expect: ${s.expectedOutcome}` : ""}`
    ),
  ];
  return lines.filter(Boolean).join("\n");
}

/**
 * Watches a tutorial video with `gemini-helium` (`processing: "agentic"`) and compiles
 * a structured, deterministic `VideoActionPlaybook` ready for Layer 3 execution and
 * persistent Teach Rico storage.
 */
export async function compilePlaybookFromVideo(
  opts: CompilePlaybookOptions
): Promise<CompilePlaybookResult> {
  const t0 = Date.now();
  const model = opts.model ?? VIDEO_INTELLIGENCE_MODEL;
  const processing: VideoProcessingMode = opts.processing ?? "agentic";
  const processingMode = describeProcessingMode(processing);
  const sourceLabel = describeVideoSource(opts.source);
  const emptyUsage: VideoAnalysisUsage = {
    totalTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    toolUseTokens: 0,
    thoughtTokens: 0,
  };

  const apiKey = getConfiguredGeminiApiKey(opts.apiKey);
  if (!apiKey && !opts.interactionsClient) {
    return {
      ok: false,
      playbook: null,
      modelUsed: model,
      processingMode,
      latencyMs: Date.now() - t0,
      agenticZoomCalls: 0,
      usage: emptyUsage,
      error: "GEMINI_API_KEY is not configured.",
    };
  }

  const ai = apiKey ? new GoogleGenAI({ apiKey }) : null;
  let uploadedFileName: string | undefined;

  try {
    const prepared = await prepareVideoContentBlock(opts.source, processing, ai);
    uploadedFileName = prepared.uploadedFileName;

    const instruction = [
      "You are Rico's Video-to-Action Compiler.",
      "Watch this tutorial/walkthrough video carefully using adaptive agentic zoom so you read every button label, menu item, URL, and typed text accurately.",
      opts.userGoal?.trim()
        ? `USER CUSTOMIZATION: ${opts.userGoal.trim()} (adapt text values/parameters where requested while preserving the workflow steps).`
        : "Extract the exact repeatable UI workflow shown in the video.",
      "Return STRICT JSON ONLY (no markdown fences) with this exact schema:",
      "{",
      '  "title": "Short playbook title",',
      '  "targetApp": "Primary app or website (e.g. Canva, Chrome, Stripe, Excel, VS Code, Desktop)",',
      '  "startUrl": "Optional starting https:// URL if shown, else null",',
      '  "summary": "1-2 sentence summary of what this workflow accomplishes",',
      '  "prerequisites": ["Any required starting state"],',
      '  "steps": [',
      "    {",
      '      "timestamp": "00:00",',
      '      "action": "Concrete imperative UI step (e.g. Click New Slide, Type Rico Q4 Plan)",',
      '      "target": "Exact visible UI button/field/menu label",',
      '      "value": "Exact text/value to type or select (omit if none)",',
      '      "expectedOutcome": "Visible UI result confirming this step succeeded",',
      '      "commandHint": "click | type | paste | press | open | drag | scroll"',
      "    }",
      "  ]",
      "}",
    ].join("\n");

    const client: VideoInteractionsClientLike =
      opts.interactionsClient ??
      (ai!.interactions as unknown as VideoInteractionsClientLike);

    const res = await client.create({
      model,
      input: [prepared.block, { type: "text", text: instruction }],
      generation_config: {
        thinking_level: opts.thinkingLevel ?? "low",
      },
    });

    const { text: rawText, agenticZoomCalls } = extractTextFromInteraction(res);
    const usage = normalizeUsage(res.usage);
    const parsed = parseLooseJsonObject<RawPlaybookPayload>(rawText);

    if (!parsed || !Array.isArray(parsed.steps) || parsed.steps.length === 0) {
      return {
        ok: false,
        playbook: null,
        modelUsed: model,
        processingMode,
        latencyMs: Date.now() - t0,
        agenticZoomCalls,
        usage,
        error: "Could not extract structured action steps from video.",
      };
    }

    const steps: VideoPlaybookStep[] = parsed.steps
      .filter((s) => s && (s.action || s.target))
      .map((s, idx) => ({
        index: idx + 1,
        timestamp: String(s.timestamp || "00:00").trim(),
        action: String(s.action || `Interact with ${s.target}`).trim(),
        target: s.target ? String(s.target).trim() : undefined,
        value: s.value !== undefined && s.value !== null && String(s.value).trim()
          ? String(s.value).trim()
          : undefined,
        expectedOutcome: s.expectedOutcome
          ? String(s.expectedOutcome).trim()
          : undefined,
        commandHint: s.commandHint ? String(s.commandHint).trim() : undefined,
      }));

    const title = String(parsed.title || `Video Playbook (${sourceLabel})`).trim();
    const targetApp = String(parsed.targetApp || "Desktop").trim();
    const startUrl =
      typeof parsed.startUrl === "string" && /^https?:\/\//i.test(parsed.startUrl.trim())
        ? parsed.startUrl.trim()
        : undefined;
    const summary = String(
      parsed.summary || `${steps.length}-step workflow in ${targetApp}.`
    ).trim();
    const prerequisites = Array.isArray(parsed.prerequisites)
      ? parsed.prerequisites.map((p) => String(p).trim()).filter(Boolean)
      : [];

    const playbookBase = {
      title,
      targetApp,
      startUrl,
      summary,
      steps,
    };

    const playbook: VideoActionPlaybook = {
      id: `vplay-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      ...playbookBase,
      sourceLabel,
      prerequisites,
      compiledGoal: formatPlaybookAsCompiledGoal(playbookBase, opts.userGoal),
      taughtSkillInstructions: formatPlaybookAsTaughtSkill(playbookBase),
      createdAt: new Date().toISOString(),
    };

    const latencyMs = Date.now() - t0;
    recordRecentVideoAnalysis({
      sourceLabel,
      summary: playbook.summary,
      playbookTitle: playbook.title,
      latencyMs,
      agenticZoomCalls,
    });

    return {
      ok: true,
      playbook,
      modelUsed: model,
      processingMode,
      latencyMs,
      agenticZoomCalls,
      usage,
    };
  } catch (err) {
    return {
      ok: false,
      playbook: null,
      modelUsed: model,
      processingMode,
      latencyMs: Date.now() - t0,
      agenticZoomCalls: 0,
      usage: emptyUsage,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (uploadedFileName && ai) {
      await ai.files.delete({ name: uploadedFileName }).catch(() => {});
    }
  }
}

/**
 * Full Video-to-Action pipeline:
 *   1. Watches the video with `gemini-helium` (`processing: "agentic"`) -> compiles `VideoActionPlaybook`.
 *   2. Publishes the playbook into Shared Live Working Memory (`getUnifiedLiveBrain`).
 *   3. Optionally saves it into persistent Teach Rico (`.rico-desktop/taught-skills.json`).
 *   4. Optionally dispatches `playbook.compiledGoal` straight into desktop/browser execution!
 */
export async function executeVideoToAction(
  opts: VideoToActionOptions
): Promise<VideoToActionResult> {
  const compiled = await compilePlaybookFromVideo(opts);
  if (!compiled.ok || !compiled.playbook) {
    return {
      ...compiled,
      savedSkill: null,
      dispatchedTaskId: null,
      dispatchedLane: null,
    };
  }

  const playbook = compiled.playbook;

  // Publish into Shared Live Working Memory so any concurrent screen/background task sees it
  getUnifiedLiveBrain().recordBackgroundArtifact(
    `Video Playbook: ${playbook.title}`,
    playbook.taughtSkillInstructions
  );

  let savedSkill: TaughtSkill | null = null;
  if (opts.saveAsTaughtSkill !== false) {
    try {
      const saved = await upsertTaughtSkill({
        title: playbook.title,
        app: playbook.targetApp,
        triggers: [playbook.title.toLowerCase()],
        instructions: playbook.taughtSkillInstructions,
        source: "recorded_run",
      });
      savedSkill = saved.skill;
    } catch {
      // Non-fatal if filesystem is read-only
    }
  }

  let dispatchedTaskId: string | null = null;
  let dispatchedLane: string | null = null;
  if (opts.executeNow !== false && opts.dispatchTask) {
    const dispatched = await opts.dispatchTask({
      goal: playbook.compiledGoal,
      url: playbook.startUrl,
      playbook,
    });
    dispatchedTaskId = dispatched.taskId;
    dispatchedLane = dispatched.lane ?? null;
  }

  return {
    ...compiled,
    savedSkill,
    dispatchedTaskId,
    dispatchedLane,
  };
}
