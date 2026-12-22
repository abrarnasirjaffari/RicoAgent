import {
  estimateInputTokens,
  runDeterministicDecisionFallback,
} from "./fallback";
import type {
  DecisionAnswer,
  DecisionBatchRequest,
  DecisionBatchResponse,
  DecisionConfig,
  DecisionFeatureKey,
  DecisionFeatureToggles,
  DecisionModelAdapter,
  DecisionProviderId,
  EvaluateDecisionOptions,
  FallbackReason,
  HeuristicFallbackFn,
} from "./types";

const DEFAULT_FEATURE_TOGGLES: DecisionFeatureToggles = {
  router: true,
  skills: true,
  browser: true,
  credits: true,
  ocr: true,
  sentinel: true,
  watchdog: true,
  promptGuard: true,
};

const VALID_PROVIDERS = new Set<DecisionProviderId>([
  "none",
  "google",
  "jev",
  "openai",
  "openrouter",
  "local",
]);

function parseBooleanEnv(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const norm = value.trim().toLowerCase();
  if (norm === "true" || norm === "1" || norm === "yes") return true;
  if (norm === "false" || norm === "0" || norm === "no") return false;
  return fallback;
}

function parseProviderEnv(value: string | undefined): DecisionProviderId {
  if (!value) return "none";
  const norm = value.trim().toLowerCase() as DecisionProviderId;
  return VALID_PROVIDERS.has(norm) ? norm : "none";
}

export function loadDecisionConfigFromEnv(
  env: Record<string, string | undefined> = process.env
): DecisionConfig {
  const timeoutRaw = Number(env.DECISION_MODEL_TIMEOUT_MS);
  const thresholdRaw = Number(env.DECISION_MODEL_CONFIDENCE_THRESHOLD);

  return {
    // Strictly opt-in: defaults to false unless explicitly enabled.
    enabled: parseBooleanEnv(env.DECISION_MODEL_ENABLED, false),
    activeProvider: parseProviderEnv(env.DECISION_MODEL_PROVIDER),
    featureToggles: {
      router: parseBooleanEnv(env.DECISION_FEATURE_ROUTER, true),
      skills: parseBooleanEnv(env.DECISION_FEATURE_SKILLS, true),
      browser: parseBooleanEnv(env.DECISION_FEATURE_BROWSER, true),
      credits: parseBooleanEnv(env.DECISION_FEATURE_CREDITS, true),
      ocr: parseBooleanEnv(env.DECISION_FEATURE_OCR, true),
      sentinel: parseBooleanEnv(env.DECISION_FEATURE_SENTINEL, true),
      watchdog: parseBooleanEnv(env.DECISION_FEATURE_WATCHDOG, true),
      promptGuard: parseBooleanEnv(env.DECISION_FEATURE_PROMPT_GUARD, true),
    },
    confidenceThreshold:
      Number.isFinite(thresholdRaw) && thresholdRaw >= 0 && thresholdRaw <= 1
        ? thresholdRaw
        : 0.7,
    timeoutMs:
      Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 2500,
    byokKeys: {
      google: env.GEMINI_API_KEY || env.GOOGLE_API_KEY || undefined,
      jev: env.TYPESAFE_API_KEY || undefined,
      openai: env.OPENAI_API_KEY || undefined,
      openrouter: env.OPENROUTER_API_KEY || undefined,
    },
    localBaseUrl: env.LOCAL_DECISION_BASE_URL || undefined,
  };
}

function checkAdapterCompatibility(
  adapter: DecisionModelAdapter,
  request: DecisionBatchRequest
): FallbackReason | null {
  const caps = adapter.capabilities;

  if (request.input.text && !caps.supportsText) {
    return "UNSUPPORTED_MODALITY";
  }

  for (const att of request.input.attachments ?? []) {
    if (att.modality === "image" && !(caps.supportsImages || caps.supportsVision)) {
      return "UNSUPPORTED_MODALITY";
    }
    if (att.modality === "pdf" && !caps.supportsPdf) {
      return "UNSUPPORTED_MODALITY";
    }
    if (
      (att.modality === "audio" || att.modality === "video") &&
      !caps.supportsAudioVideo
    ) {
      return "UNSUPPORTED_MODALITY";
    }
  }

  if (request.questions.length > caps.maxQuestionsPerBatch) {
    return "BATCH_LIMIT_EXCEEDED";
  }

  if (estimateInputTokens(request.input) > caps.maxContextTokens) {
    return "CONTEXT_LIMIT_EXCEEDED";
  }

  return null;
}

class DecisionTimeoutError extends Error {
  constructor(ms: number) {
    super(`Decision model request timed out after ${ms}ms`);
    this.name = "DecisionTimeoutError";
  }
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (timeoutMs <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new DecisionTimeoutError(timeoutMs)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export class DecisionModelRegistry {
  private adapters = new Map<DecisionProviderId, DecisionModelAdapter>();
  private config: DecisionConfig;

  constructor(initialConfig?: Partial<DecisionConfig>) {
    this.config = this.mergeConfig(loadDecisionConfigFromEnv(), initialConfig);
  }

  private mergeConfig(
    base: DecisionConfig,
    override?: Partial<DecisionConfig>
  ): DecisionConfig {
    if (!override) return base;
    return {
      ...base,
      ...override,
      featureToggles: {
        ...DEFAULT_FEATURE_TOGGLES,
        ...base.featureToggles,
        ...(override.featureToggles ?? {}),
      },
      byokKeys: {
        ...(base.byokKeys ?? {}),
        ...(override.byokKeys ?? {}),
      },
    };
  }

  public getConfig(): DecisionConfig {
    return {
      ...this.config,
      featureToggles: { ...this.config.featureToggles },
      byokKeys: { ...(this.config.byokKeys ?? {}) },
    };
  }

  public setConfig(update: Partial<DecisionConfig>): DecisionConfig {
    this.config = this.mergeConfig(this.config, update);
    return this.getConfig();
  }

  public setFeatureEnabled(feature: DecisionFeatureKey, enabled: boolean): void {
    this.config.featureToggles[feature] = enabled;
  }

  public registerAdapter(adapter: DecisionModelAdapter): void {
    this.adapters.set(adapter.provider, adapter);
  }

  public unregisterAdapter(provider: Exclude<DecisionProviderId, "none">): boolean {
    return this.adapters.delete(provider);
  }

  public getAdapter(
    provider: DecisionProviderId = this.config.activeProvider
  ): DecisionModelAdapter | undefined {
    if (provider === "none") return undefined;
    return this.adapters.get(provider);
  }

  public listAdapters(): DecisionModelAdapter[] {
    return Array.from(this.adapters.values());
  }

  public reset(override?: Partial<DecisionConfig>): void {
    this.adapters.clear();
    this.config = this.mergeConfig(
      {
        enabled: false,
        activeProvider: "none",
        featureToggles: { ...DEFAULT_FEATURE_TOGGLES },
        confidenceThreshold: 0.7,
        timeoutMs: 2500,
        byokKeys: {},
      },
      override
    );
  }

  private async runFallback(
    request: DecisionBatchRequest,
    reason: FallbackReason,
    startTime: number,
    heuristicFallback?: HeuristicFallbackFn
  ): Promise<DecisionBatchResponse> {
    const fn = heuristicFallback ?? runDeterministicDecisionFallback;
    const answers = await fn(request);
    return {
      provider: "heuristics",
      modelId: "deterministic-heuristics-v1",
      answers,
      latencyMs: Math.max(0, Date.now() - startTime),
      usedFallback: true,
      fallbackReason: reason,
      confidenceSource: "fallback",
      estimatedCostUsd: 0,
    };
  }

  /**
   * Executes a batched decision request through the active opt-in provider,
   * automatically falling back to local heuristics on any disabled flag,
   * missing key, unsupported capability, timeout, refusal, low confidence, or error.
   * Never throws.
   */
  public async evaluate(
    options: EvaluateDecisionOptions
  ): Promise<DecisionBatchResponse> {
    const startTime = Date.now();
    const { feature, request, heuristicFallback } = options;

    if (!this.config.enabled) {
      return this.runFallback(request, "DISABLED", startTime, heuristicFallback);
    }

    if (!this.config.featureToggles[feature]) {
      return this.runFallback(
        request,
        "FEATURE_DISABLED",
        startTime,
        heuristicFallback
      );
    }

    if (this.config.activeProvider === "none") {
      return this.runFallback(
        request,
        "PROVIDER_NONE",
        startTime,
        heuristicFallback
      );
    }

    const adapter = this.adapters.get(this.config.activeProvider);
    if (!adapter) {
      return this.runFallback(
        request,
        "ADAPTER_NOT_REGISTERED",
        startTime,
        heuristicFallback
      );
    }

    if (!adapter.isConfigured(this.config)) {
      return this.runFallback(
        request,
        "MISSING_CONFIGURATION",
        startTime,
        heuristicFallback
      );
    }

    const compatIssue = checkAdapterCompatibility(adapter, request);
    if (compatIssue) {
      return this.runFallback(request, compatIssue, startTime, heuristicFallback);
    }

    const effectiveTimeout = options.timeoutMs ?? this.config.timeoutMs;
    const minConfidence =
      request.minConfidence ?? this.config.confidenceThreshold;

    try {
      const response = await runWithTimeout(
        adapter.decideBatch(request),
        effectiveTimeout
      );

      if (!response.answers || response.answers.length !== request.questions.length) {
        return this.runFallback(
          request,
          "PROVIDER_ERROR",
          startTime,
          heuristicFallback
        );
      }

      if (response.answers.some((a: DecisionAnswer) => a.refused === true)) {
        return this.runFallback(
          request,
          "REFUSED_BY_MODEL",
          startTime,
          heuristicFallback
        );
      }

      if (response.answers.some((a: DecisionAnswer) => a.confidence < minConfidence)) {
        return this.runFallback(
          request,
          "LOW_CONFIDENCE",
          startTime,
          heuristicFallback
        );
      }

      return {
        ...response,
        latencyMs: Math.max(0, response.latencyMs || Date.now() - startTime),
        usedFallback: false,
      };
    } catch (err) {
      const reason: FallbackReason =
        err instanceof DecisionTimeoutError ? "TIMEOUT" : "PROVIDER_ERROR";
      return this.runFallback(request, reason, startTime, heuristicFallback);
    }
  }
}

export const decisionModelRegistry = new DecisionModelRegistry();
