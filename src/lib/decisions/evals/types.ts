import type {
  DecisionFeatureKey,
  DecisionProviderId,
  DecisionQuestion,
} from "../types";

export type EvalDomain =
  | "routing"
  | "mandate_intent"
  | "skill_matching"
  | "prompt_injection"
  | "startup_credits"
  | "tax_categorization"
  | "sentinel_noise";

export interface EvalFixture {
  id: string;
  domain: EvalDomain;
  feature: DecisionFeatureKey;
  description: string;
  inputText: string;
  question: DecisionQuestion;
  /** Expected ground-truth answer: boolean for noul, string option for choice. */
  expected: boolean | string;
}

export interface EvalSampleOutcome {
  fixtureId: string;
  domain: EvalDomain;
  correct: boolean;
  predicted: boolean | string;
  expected: boolean | string;
  /** Predicted probability assigned to the positive / selected class in [0, 1]. */
  probability: number;
  confidence: number;
  latencyMs: number;
  usedFallback: boolean;
  estimatedCostUsd: number;
}

export interface CalibrationBin {
  binLabel: string;
  count: number;
  avgConfidence: number;
  empiricalAccuracy: number;
  absGap: number;
}

export interface ProviderEvalSummary {
  providerLabel: string;
  providerId: DecisionProviderId | "heuristics";
  modelId: string;
  totalFixtures: number;
  correctCount: number;
  accuracy: number;
  perDomainAccuracy: Record<EvalDomain, number>;
  latencyP50Ms: number;
  latencyP95Ms: number;
  expectedCalibrationError: number;
  brierScore: number;
  calibrationBins: CalibrationBin[];
  totalEstimatedCostUsd: number;
  estimatedCostPer1kUsd: number;
  fallbackRate: number;
  outcomes: EvalSampleOutcome[];
}

export interface ProviderParityPair {
  providerA: string;
  providerB: string;
  agreementRate: number;
  sharedFixtures: number;
}

export interface DecisionEvalSuiteReport {
  mode: "offline" | "live";
  generatedAt: string;
  summaries: ProviderEvalSummary[];
  parityMatrix: ProviderParityPair[];
}
