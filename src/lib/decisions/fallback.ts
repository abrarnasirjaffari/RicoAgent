import type {
  ChoiceAnswer,
  ChoiceQuestion,
  DecisionAnswer,
  DecisionBatchRequest,
  DecisionInput,
  NoulAnswer,
  NoulQuestion,
  RubricAnswer,
  RubricQuestion,
} from "./types";

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Rough token count estimator (~4 characters per token) for pre-flight context checks.
 */
export function estimateInputTokens(input: DecisionInput): number {
  const textLen = (input.text ?? "").length + (input.systemContext ?? "").length;
  const attachmentCost = (input.attachments ?? []).length * 512;
  return Math.ceil(textLen / 4) + attachmentCost;
}

function countMatches(haystackLower: string, signals: string[] | undefined): number {
  if (!signals || signals.length === 0) return 0;
  let hits = 0;
  for (const sig of signals) {
    const clean = sig.trim().toLowerCase();
    if (clean && haystackLower.includes(clean)) {
      hits++;
    }
  }
  return hits;
}

function evaluateNoulHeuristic(
  textLower: string,
  question: NoulQuestion
): NoulAnswer {
  const posHits = countMatches(textLower, question.positiveSignals);
  const negHits = countMatches(textLower, question.negativeSignals);

  let yesProbability = 0.5;
  if (posHits > 0 || negHits > 0) {
    const net = posHits - negHits;
    yesProbability = clamp01(0.5 + Math.tanh(net * 0.75) * 0.45);
  }

  const decision = yesProbability >= 0.5;
  const confidence = round3(Math.max(yesProbability, 1 - yesProbability));

  return {
    questionId: question.id,
    kind: "noul",
    decision,
    yesProbability: round3(yesProbability),
    confidence,
  };
}

function evaluateChoiceHeuristic(
  textLower: string,
  question: ChoiceQuestion
): ChoiceAnswer {
  const options = question.options.length > 0 ? question.options : ["default"];
  const rawScores = new Map<string, number>();

  let total = 0;

  for (const option of options) {
    const explicitSignals = question.optionSignals?.[option];
    const fallbackTokens = option
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3);
    const signals = explicitSignals && explicitSignals.length > 0 ? explicitSignals : fallbackTokens;
    const hits = countMatches(textLower, signals);
    const score = 1 + hits * 2.5;
    rawScores.set(option, score);
    total += score;
  }

  const probabilities: Record<string, number> = {};
  let bestOption = options[0];
  let bestProb = -1;

  for (const option of options) {
    const prob = round3((rawScores.get(option) ?? 1) / (total || 1));
    probabilities[option] = prob;
    if (prob > bestProb) {
      bestProb = prob;
      bestOption = option;
    }
  }

  return {
    questionId: question.id,
    kind: "choice",
    selectedOption: bestOption,
    probabilities,
    confidence: round3(clamp01(bestProb)),
  };
}

function evaluateRubricHeuristic(
  textLower: string,
  question: RubricQuestion
): RubricAnswer {
  const span = Math.max(1, question.scaleMax - question.scaleMin);
  const hits = countMatches(textLower, question.positiveSignals);
  const totalSignals = Math.max(1, question.positiveSignals?.length ?? 0);

  const normalizedScore =
    question.positiveSignals && question.positiveSignals.length > 0
      ? clamp01(hits / totalSignals)
      : 0.5;

  const score = round3(question.scaleMin + normalizedScore * span);
  const confidence = question.positiveSignals?.length ? round3(0.55 + normalizedScore * 0.35) : 0.5;

  return {
    questionId: question.id,
    kind: "rubric",
    score,
    normalizedScore: round3(normalizedScore),
    confidence,
  };
}

/**
 * Zero-cost deterministic fallback used whenever Decision Models are disabled,
 * unconfigured, offline, timed out, or incompatible with the requested modality.
 */
export function runDeterministicDecisionFallback(
  request: DecisionBatchRequest
): DecisionAnswer[] {
  const textLower = (request.input.text ?? "").toLowerCase();

  return request.questions.map((question) => {
    switch (question.kind) {
      case "noul":
        return evaluateNoulHeuristic(textLower, question);
      case "choice":
        return evaluateChoiceHeuristic(textLower, question);
      case "rubric":
        return evaluateRubricHeuristic(textLower, question);
    }
  });
}
