/**
 * Pluggable Decision Model Adapter Types (BYOK System-1 Control Plane)
 *
 * Decision models are 100% opt-in and advisory only.
 * They must never replace or bypass deterministic payment guardrails in
 * src/lib/safety/ or src/lib/payments/.
 */

export type DecisionProviderId =
  | "none"
  | "google"
  | "jev"
  | "openai"
  | "openrouter"
  | "local";

export type DecisionFeatureKey =
  | "router"
  | "skills"
  | "browser"
  | "credits"
  | "ocr"
  | "sentinel"
  | "watchdog"
  | "promptGuard";

export type DecisionModality = "text" | "image" | "pdf" | "audio" | "video";

export interface DecisionAttachment {
  modality: Exclude<DecisionModality, "text">;
  mimeType: string;
  /** Base64-encoded payload or remote URL depending on provider support. */
  data: string;
}

export interface DecisionInput {
  text?: string;
  attachments?: DecisionAttachment[];
  systemContext?: string;
}

export interface NoulQuestion {
  id: string;
  kind: "noul";
  prompt: string;
  /** Optional keywords/patterns used by the deterministic heuristic fallback. */
  positiveSignals?: string[];
  negativeSignals?: string[];
}

export interface ChoiceQuestion {
  id: string;
  kind: "choice";
  prompt: string;
  options: string[];
  /** Optional per-option signal keywords for deterministic heuristic fallback. */
  optionSignals?: Record<string, string[]>;
}

export interface RubricQuestion {
  id: string;
  kind: "rubric";
  prompt: string;
  scaleMin: number;
  scaleMax: number;
  criteria?: string;
  positiveSignals?: string[];
}

export type DecisionQuestion =
  | NoulQuestion
  | ChoiceQuestion
  | RubricQuestion;

export interface NoulAnswer {
  questionId: string;
  kind: "noul";
  decision: boolean;
  /** Calibrated probability of "yes" in [0, 1]. */
  yesProbability: number;
  /** Calibrated confidence score in [0, 1]. */
  confidence: number;
  refused?: boolean;
  refusalReason?: string;
}

export interface ChoiceAnswer {
  questionId: string;
  kind: "choice";
  selectedOption: string;
  /** Probability distribution across provided options. */
  probabilities: Record<string, number>;
  confidence: number;
  refused?: boolean;
  refusalReason?: string;
}

export interface RubricAnswer {
  questionId: string;
  kind: "rubric";
  score: number;
  /** Normalized score in [0, 1] across [scaleMin, scaleMax]. */
  normalizedScore: number;
  confidence: number;
  refused?: boolean;
  refusalReason?: string;
}

export type DecisionAnswer = NoulAnswer | ChoiceAnswer | RubricAnswer;

export interface DecisionProviderCapabilities {
  supportsText: boolean;
  supportsImages: boolean;
  /** Optional alias for Vision / multimodal browser action loops. */
  supportsVision?: boolean;
  supportsPdf: boolean;
  supportsAudioVideo: boolean;
  maxQuestionsPerBatch: number;
  maxContextTokens: number;
}

export type ConfidenceSource = "logprobs" | "parsed" | "fallback";

export interface DecisionBatchRequest {
  input: DecisionInput;
  questions: DecisionQuestion[];
  /** Optional override for confidence threshold in [0, 1]. */
  minConfidence?: number;
}

export interface DecisionBatchResponse {
  provider: DecisionProviderId | "heuristics";
  modelId: string;
  answers: DecisionAnswer[];
  latencyMs: number;
  usedFallback: boolean;
  fallbackReason?: FallbackReason;
  confidenceSource?: ConfidenceSource;
  estimatedCostUsd?: number;
  inputTokens?: number;
}

export type FallbackReason =
  | "DISABLED"
  | "FEATURE_DISABLED"
  | "PROVIDER_NONE"
  | "ADAPTER_NOT_REGISTERED"
  | "MISSING_CONFIGURATION"
  | "UNSUPPORTED_MODALITY"
  | "BATCH_LIMIT_EXCEEDED"
  | "CONTEXT_LIMIT_EXCEEDED"
  | "LOW_CONFIDENCE"
  | "TIMEOUT"
  | "PROVIDER_ERROR"
  | "REFUSED_BY_MODEL";

export type DecisionFeatureToggles = Record<DecisionFeatureKey, boolean>;

export interface DecisionConfig {
  /** Strictly opt-in: defaults to false so Rico runs zero-cost locally out of the box. */
  enabled: boolean;
  activeProvider: DecisionProviderId;
  featureToggles: DecisionFeatureToggles;
  /** Minimum calibrated confidence in [0, 1] required before accepting a model decision. */
  confidenceThreshold: number;
  /** Timeout in ms before safely degrading to local heuristics. */
  timeoutMs: number;
  /** Optional BYOK API keys keyed by provider ID. */
  byokKeys?: Partial<Record<DecisionProviderId, string>>;
  /** Optional local endpoint URL (e.g. Ollama / Clef / OpenJev). */
  localBaseUrl?: string;
}

export type HeuristicFallbackFn = (
  request: DecisionBatchRequest
) => Promise<DecisionAnswer[]> | DecisionAnswer[];

export interface DecisionModelAdapter {
  readonly provider: Exclude<DecisionProviderId, "none">;
  readonly modelId: string;
  readonly capabilities: DecisionProviderCapabilities;
  isConfigured(config?: DecisionConfig): boolean;
  decideBatch(request: DecisionBatchRequest): Promise<DecisionBatchResponse>;
}

export interface EvaluateDecisionOptions {
  feature: DecisionFeatureKey;
  request: DecisionBatchRequest;
  heuristicFallback?: HeuristicFallbackFn;
  timeoutMs?: number;
}
