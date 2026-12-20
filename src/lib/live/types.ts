import type { SemanticElementNode, HelpTheAgentWallState } from "@/lib/browser/types";

export type DecisionModelId =
  | "gemini-decision-2"
  | "gemini-decision-1"
  | "instant-command"
  | "offline-heuristic";

export type EyesMode = "auto" | "always" | "dom-only";
export type BrowserSpeedMode = "turbo" | "human-paced";
export type BrowserTargetMode = "auto" | "your-chrome" | "rico-window";

export type ImageResolution = "low" | "medium" | "high" | "ultra_high";

export type VideoMimeType =
  | "video/mp4"
  | "video/mpeg"
  | "video/mpg"
  | "video/mov"
  | "video/avi"
  | "video/x-flv"
  | "video/webm"
  | "video/wmv"
  | "video/3gpp";

export type VideoProcessingMode =
  | "agentic"
  | "auto"
  | "static"
  | {
      type: "static";
      fps?: number;
      content_layers?: Array<"frames" | "audio" | "transcript">;
    };

export type DecisionContentBlock =
  | { type: "text"; text: string }
  | {
      type: "image";
      data?: string;
      uri?: string;
      mime_type: "image/jpeg" | "image/png" | "image/webp";
      resolution?: ImageResolution;
    }
  | {
      type: "video";
      data?: string;
      uri?: string;
      mime_type?: VideoMimeType;
      resolution?: ImageResolution;
      processing?: VideoProcessingMode;
    }
  | {
      type: "document";
      data?: string;
      uri?: string;
      mime_type: "application/pdf";
      resolution?: "low" | "medium" | "high";
    };

export type DecisionQuestion =
  | {
      type: "noul";
      instructions: string;
      criteria?: {
        true_description?: string;
        false_description?: string;
      };
    }
  | {
      type: "choice";
      instructions: string;
      criteria: Record<string, string>;
    }
  | {
      type: "score";
      instructions: string;
      criteria: string[];
    };

export type DecisionAnswer =
  | {
      type: "noul";
      noul: number;
      confidence: number;
    }
  | {
      type: "choice";
      choice: string;
      probabilities: Record<string, number>;
      confidence: number;
    }
  | {
      type: "score";
      score: number;
      legend?: Record<string, string>;
      probabilities: Record<string, number>;
      confidence: number;
    };

export interface DecisionUsage {
  total_input_tokens: number;
  total_output_tokens: number;
  total_tokens: number;
  input_tokens_by_modality?: Array<{ modality: string; tokens: number }>;
}

export interface DecisionApiResponse {
  model: DecisionModelId;
  answers: Record<string, DecisionAnswer>;
  usage: DecisionUsage;
  latencyMs: number;
  estimatedCostUsd: number;
}

export type FastHandsOperation =
  | "click"
  | "double_click"
  | "right_click"
  | "hover"
  | "drag"
  | "fill_memory"
  | "batch_fill_memory"
  | "type"
  | "select"
  | "press"
  | "scroll_down"
  | "scroll_up"
  | "go_back"
  | "go_forward"
  | "reload"
  | "navigate"
  | "wait_settle"
  | "pause_human"
  | "escalate_vision"
  | "done";

export type DetectedWallKind =
  | "none"
  | "captcha"
  | "login_wall"
  | "two_factor"
  | "cookie_banner"
  | "payment_checkout";

export interface SafetyGateResult {
  decision: "allow" | "pause_human" | "block";
  category:
    | "safe"
    | "financial_checkout"
    | "destructive_action"
    | "sensitive_credential"
    | "external_submit";
  reason: string;
  matchedRule?: string;
  latencyMs: number;
}

export interface VisionFrame {
  /** Base64 JPEG data (no data: prefix). */
  base64: string;
  mimeType: "image/jpeg";
  width: number;
  height: number;
  byteSize: number;
  /** Short hash for frame-diffing / change-gating. */
  hash: string;
  /** Whether Set-of-Mark @eN badges were drawn onto this frame. */
  annotated: boolean;
  /** True if the page contains a prominent <canvas> (e.g. Canva / Figma). */
  hasProminentCanvas: boolean;
  capturedAt: number;
}

export interface VisualCoordinateTarget {
  x: number;
  y: number;
  action: "click" | "double_click" | "type";
  text?: string;
  label: string;
  confidence: number;
  latencyMs: number;
  provider: string;
}

export interface FastHandsStepDecision {
  operation: FastHandsOperation;
  targetRef?: string;
  targetElement?: SemanticElementNode;
  memoryField?: string;
  textToType?: string;
  keyCombo?: string;
  scrollDeltaY?: number;
  navigateUrl?: string;
  dragCoords?: { x1: number; y1: number; x2: number; y2: number };
  batchFills?: Array<{ ref: string; field: string; value: string; label: string }>;
  visualTarget?: VisualCoordinateTarget;
  wallType: DetectedWallKind;
  isFinancialRisk: boolean;
  goalComplete: boolean;
  confidence: number;
  reason: string;
  provider: DecisionModelId;
  usedEyes: boolean;
  latencyMs: number;
  inputTokens: number;
  estimatedCostUsd: number;
  safetyGate: SafetyGateResult;
}

export type LiveSessionStatus =
  | "idle"
  | "starting"
  | "running"
  | "paused_takeover"
  | "paused_safety"
  | "paused_wall"
  | "completed"
  | "stopped"
  | "error";

export interface LiveStepRecord {
  stepNumber: number;
  timestamp: string;
  operation: FastHandsOperation;
  targetRef?: string;
  targetLabel?: string;
  summary: string;
  provider: DecisionModelId;
  usedEyes: boolean;
  latencyMs: number;
  execMs: number;
  confidence: number;
  inputTokens: number;
  estimatedCostUsd: number;
  safetyDecision: SafetyGateResult["decision"];
  wallType: DetectedWallKind;
}

export interface LivePendingApproval {
  id: string;
  title: string;
  reason: string;
  category: SafetyGateResult["category"];
  targetRef?: string;
  targetLabel?: string;
  url: string;
  operation: FastHandsOperation;
  textToType?: string;
  createdAt: string;
}

export interface LiveCursorState {
  x: number;
  y: number;
  action: "move" | "click" | "type" | "scroll";
  label: string;
  timestamp: number;
}

export interface LiveControlSessionSnapshot {
  sessionId: string | null;
  status: LiveSessionStatus;
  url: string;
  title: string;
  goal: string;
  speedMode: BrowserSpeedMode;
  eyesMode: EyesMode;
  headed: boolean;
  browserTarget: BrowserTargetMode;
  activeBrowserEngine: "your-chrome" | "rico-window";
  extensionConnected: boolean;
  extensionWsUrl: string;
  hasGeminiApiKey: boolean;
  activeDecisionModel: DecisionModelId;
  hasProminentCanvas: boolean;
  elementCount: number;
  viewport: { width: number; height: number };
  /** Latest Eyes JPEG frame as base64 (no data: prefix). */
  frameBase64: string | null;
  frameUpdatedAt: number | null;
  cursor: LiveCursorState | null;
  wall: HelpTheAgentWallState | null;
  pendingApproval: LivePendingApproval | null;
  steps: LiveStepRecord[];
  lastMessage: string;
  error: string | null;
  metrics: {
    totalSteps: number;
    avgDecisionMs: number;
    avgStepMs: number;
    clicksPerSec: number;
    totalInputTokens: number;
    totalCostUsd: number;
    eyesFramesSent: number;
  };
}
