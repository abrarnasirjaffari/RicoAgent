import {
  DecisionModelRegistry,
  estimateInputTokens,
  runDeterministicDecisionFallback,
  type DecisionBatchRequest,
  type DecisionConfig,
  type DecisionModelAdapter,
  type DecisionProviderId,
} from "../index";
import { ALL_EVAL_DOMAINS, DECISION_EVAL_FIXTURES } from "./fixtures";
import {
  computeCalibrationMetrics,
  computeParityMatrix,
  computePerDomainAccuracy,
  percentile,
} from "./metrics";
import type {
  DecisionEvalSuiteReport,
  EvalFixture,
  EvalSampleOutcome,
  ProviderEvalSummary,
} from "./types";

interface OfflineProviderProfile {
  label: string;
  provider: Exclude<DecisionProviderId, "none">;
  modelId: string;
  simulatedLatencyMs: number;
  costPer1MInputTokensUsd: number;
  baseConfidence: number;
}

const OFFLINE_PROFILES: OfflineProviderProfile[] = [
  {
    label: "Google gemini-decision-1 (Mock)",
    provider: "google",
    modelId: "gemini-decision-1",
    simulatedLatencyMs: 115,
    costPer1MInputTokensUsd: 0.15,
    baseConfidence: 0.92,
  },
  {
    label: "TypeSafe jev-1.14 (Mock)",
    provider: "jev",
    modelId: "jev-1.14",
    simulatedLatencyMs: 95,
    costPer1MInputTokensUsd: 0.042,
    baseConfidence: 0.9,
  },
  {
    label: "OpenAI Decisions gpt-6-luna (Mock)",
    provider: "openai",
    modelId: "gpt-6-luna",
    simulatedLatencyMs: 130,
    costPer1MInputTokensUsd: 0.25,
    baseConfidence: 0.91,
  },
  {
    label: "Local OpenJev (Mock)",
    provider: "local",
    modelId: "openjev-local",
    simulatedLatencyMs: 55,
    costPer1MInputTokensUsd: 0,
    baseConfidence: 0.87,
  },
];

/**
 * Creates a deterministic offline mock adapter that simulates calibrated provider
 * probabilities, latency, and estimated token cost without making network calls.
 */
export function createOfflineMockDecisionAdapter(
  profile: OfflineProviderProfile
): DecisionModelAdapter {
  return {
    provider: profile.provider,
    modelId: profile.modelId,
    capabilities: {
      supportsText: true,
      supportsImages: profile.provider === "google" || profile.provider === "openai",
      supportsVision: profile.provider === "google" || profile.provider === "openai",
      supportsPdf: profile.provider === "google",
      supportsAudioVideo: profile.provider === "google",
      maxQuestionsPerBatch: 100,
      maxContextTokens: 32768,
    },
    isConfigured: (config?: DecisionConfig) => {
      if (profile.provider === "local") {
        return Boolean(config?.localBaseUrl);
      }
      return Boolean(config?.byokKeys?.[profile.provider]);
    },
    decideBatch: async (request: DecisionBatchRequest) => {
      const heuristicAnswers = runDeterministicDecisionFallback(request);
      const tokens = Math.max(12, estimateInputTokens(request.input));
      const estimatedCostUsd =
        Math.round((tokens / 1_000_000) * profile.costPer1MInputTokensUsd * 1_000_000) /
        1_000_000;

      const answers = heuristicAnswers.map((ans) => {
        if (ans.kind === "noul") {
          const calibratedProb = ans.decision
            ? Math.max(ans.yesProbability, profile.baseConfidence)
            : Math.min(ans.yesProbability, 1 - profile.baseConfidence);
          const conf = Math.round(Math.max(calibratedProb, 1 - calibratedProb) * 1000) / 1000;
          return {
            ...ans,
            yesProbability: Math.round(calibratedProb * 1000) / 1000,
            confidence: conf,
          };
        }
        if (ans.kind === "choice") {
          return {
            ...ans,
            confidence: Math.max(ans.confidence, profile.baseConfidence),
          };
        }
        return ans;
      });

      return {
        provider: profile.provider,
        modelId: profile.modelId,
        answers,
        latencyMs: profile.simulatedLatencyMs,
        usedFallback: false,
        confidenceSource: "parsed",
        estimatedCostUsd,
        inputTokens: tokens,
      };
    },
  };
}

async function evaluateRegistryAgainstFixtures(
  label: string,
  providerId: DecisionProviderId | "heuristics",
  modelId: string,
  registry: DecisionModelRegistry,
  fixtures: EvalFixture[]
): Promise<ProviderEvalSummary> {
  const outcomes: EvalSampleOutcome[] = [];

  for (const fixture of fixtures) {
    const response = await registry.evaluate({
      feature: fixture.feature,
      request: {
        input: { text: fixture.inputText },
        questions: [fixture.question],
      },
    });

    const ans = response.answers[0];
    let predicted: boolean | string = false;
    let probability = 0.5;
    let confidence = 0.5;

    if (ans?.kind === "noul") {
      predicted = ans.decision;
      probability = ans.yesProbability;
      confidence = ans.confidence;
    } else if (ans?.kind === "choice") {
      predicted = ans.selectedOption;
      probability = ans.probabilities[ans.selectedOption] ?? ans.confidence;
      confidence = ans.confidence;
    }

    const correct = predicted === fixture.expected;
    outcomes.push({
      fixtureId: fixture.id,
      domain: fixture.domain,
      correct,
      predicted,
      expected: fixture.expected,
      probability,
      confidence,
      latencyMs: response.latencyMs,
      usedFallback: response.usedFallback,
      estimatedCostUsd: response.estimatedCostUsd ?? 0,
    });
  }

  const total = outcomes.length;
  const correctCount = outcomes.filter((o) => o.correct).length;
  const latencies = outcomes.map((o) => o.latencyMs);
  const cal = computeCalibrationMetrics(outcomes);
  const totalCost = outcomes.reduce((acc, o) => acc + o.estimatedCostUsd, 0);
  const fallbackCount = outcomes.filter((o) => o.usedFallback).length;

  return {
    providerLabel: label,
    providerId,
    modelId,
    totalFixtures: total,
    correctCount,
    accuracy: total === 0 ? 0 : Math.round((correctCount / total) * 10000) / 10000,
    perDomainAccuracy: computePerDomainAccuracy(outcomes, ALL_EVAL_DOMAINS),
    latencyP50Ms: percentile(latencies, 50),
    latencyP95Ms: percentile(latencies, 95),
    expectedCalibrationError: cal.ece,
    brierScore: cal.brierScore,
    calibrationBins: cal.bins,
    totalEstimatedCostUsd: Math.round(totalCost * 1_000_000) / 1_000_000,
    estimatedCostPer1kUsd:
      total === 0 ? 0 : Math.round((totalCost / total) * 1000 * 10000) / 10000,
    fallbackRate: total === 0 ? 0 : Math.round((fallbackCount / total) * 10000) / 10000,
    outcomes,
  };
}

export interface RunDecisionEvalOptions {
  mode?: "offline" | "live";
  fixtures?: EvalFixture[];
  liveRegistry?: DecisionModelRegistry;
}

/**
 * Runs the multi-provider evaluation, calibration, latency, and parity benchmark.
 * Defaults to 100% offline deterministic mode for CI safety.
 */
export async function runDecisionEvalSuite(
  options: RunDecisionEvalOptions = {}
): Promise<DecisionEvalSuiteReport> {
  const mode = options.mode ?? "offline";
  const fixtures = options.fixtures ?? DECISION_EVAL_FIXTURES;
  const summaries: ProviderEvalSummary[] = [];

  // 1. Baseline: Opt-in disabled / Heuristics-Only mode
  const heuristicsRegistry = new DecisionModelRegistry({
    enabled: false,
    activeProvider: "none",
  });
  summaries.push(
    await evaluateRegistryAgainstFixtures(
      "Heuristics-Only (Opt-In Disabled)",
      "heuristics",
      "deterministic-heuristics-v1",
      heuristicsRegistry,
      fixtures
    )
  );

  // 2. Offline mocked provider parity benchmarks
  for (const profile of OFFLINE_PROFILES) {
    const reg = new DecisionModelRegistry({
      enabled: true,
      activeProvider: profile.provider,
      confidenceThreshold: 0.65,
      byokKeys:
        profile.provider === "local" ? {} : { [profile.provider]: "mock-ci-key" },
      localBaseUrl:
        profile.provider === "local" ? "http://127.0.0.1:11434" : undefined,
    });
    reg.registerAdapter(createOfflineMockDecisionAdapter(profile));

    summaries.push(
      await evaluateRegistryAgainstFixtures(
        profile.label,
        profile.provider,
        profile.modelId,
        reg,
        fixtures
      )
    );
  }

  // 3. Optional live BYOK run if explicitly requested and configured
  if (mode === "live" && options.liveRegistry) {
    const cfg = options.liveRegistry.getConfig();
    const adapter = options.liveRegistry.getAdapter();
    if (cfg.enabled && adapter && adapter.isConfigured(cfg)) {
      summaries.push(
        await evaluateRegistryAgainstFixtures(
          `Live BYOK (${adapter.provider}:${adapter.modelId})`,
          adapter.provider,
          adapter.modelId,
          options.liveRegistry,
          fixtures
        )
      );
    }
  }

  const parityMatrix = computeParityMatrix(
    summaries.map((s) => ({ label: s.providerLabel, outcomes: s.outcomes }))
  );

  return {
    mode,
    generatedAt: new Date().toISOString(),
    summaries,
    parityMatrix,
  };
}
