import type {
  DecisionAnswer,
  DecisionApiResponse,
  DecisionContentBlock,
  DecisionQuestion,
  DecisionUsage,
} from "./types";

const DECISIONS_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/decisions";

/**
 * Official Google AI Studio pricing (Dec 2026):
 * gemini-decision-2 & gemini-decision-1 = $0.10 per 1M input tokens, $0 output tokens.
 * Free Tier = $0 (200 RPM, 50K TPM, 10,000 RPD).
 */
export const GEMINI_DECISION_INPUT_COST_PER_MILLION_USD = 0.1;

export interface CreateDecisionOptions {
  model?: "gemini-decision-2" | "gemini-decision-1";
  input: string | DecisionContentBlock[];
  questions: Record<string, DecisionQuestion>;
  apiKey?: string;
  timeoutMs?: number;
  fallbackToDecision1?: boolean;
}

interface RawDecisionApiPayload {
  answers?: Record<string, DecisionAnswer>;
  usage?: Partial<DecisionUsage>;
  error?: {
    code?: string | number;
    message?: string;
    status?: string;
  };
}

export function estimateDecisionCostUsd(totalInputTokens: number): number {
  if (!Number.isFinite(totalInputTokens) || totalInputTokens <= 0) return 0;
  return Number(
    (
      (totalInputTokens / 1_000_000) *
      GEMINI_DECISION_INPUT_COST_PER_MILLION_USD
    ).toFixed(8)
  );
}

/**
 * Sanitizes choice criteria keys to obey Decisions API limits:
 * - 1..128 chars, no leading/trailing whitespace or control chars
 * - 2..255 options per choice question
 */
function sanitizeQuestions(
  questions: Record<string, DecisionQuestion>
): Record<string, DecisionQuestion> {
  const out: Record<string, DecisionQuestion> = {};
  for (const [rawKey, q] of Object.entries(questions)) {
    const key = rawKey.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
    if (!key) continue;

    if (q.type === "choice") {
      const cleanCriteria: Record<string, string> = {};
      let count = 0;
      for (const [optKey, desc] of Object.entries(q.criteria)) {
        if (count >= 255) break;
        const cleanOpt = optKey.replace(/[\r\n\t\x00-\x1f]/g, " ").trim().slice(0, 128);
        if (!cleanOpt) continue;
        cleanCriteria[cleanOpt] = (desc || "").slice(0, 220);
        count++;
      }
      if (count >= 2) {
        out[key] = {
          type: "choice",
          instructions: q.instructions,
          criteria: cleanCriteria,
        };
      }
    } else if (q.type === "score") {
      const levels = q.criteria
        .map((c) => c.trim())
        .filter(Boolean)
        .slice(0, 255);
      if (levels.length >= 2) {
        out[key] = {
          type: "score",
          instructions: q.instructions,
          criteria: levels,
        };
      }
    } else {
      out[key] = q;
    }
  }
  return out;
}

export function getConfiguredGeminiApiKey(overrideKey?: string): string | null {
  const candidate = (overrideKey || process.env.GEMINI_API_KEY || "").trim();
  if (!candidate || candidate === "your_gemini_api_key_here") return null;
  return candidate;
}

/**
 * Direct REST client for Google's Gemini Decisions API (v1beta).
 * Works immediately on Node 22+ with zero SDK version conflicts.
 * Defaults to `gemini-decision-2` (~120–170 ms median, 0 output tokens).
 */
export async function createGeminiDecision(
  opts: CreateDecisionOptions
): Promise<DecisionApiResponse> {
  const apiKey = getConfiguredGeminiApiKey(opts.apiKey);
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not configured. Add it to .env.local or pass apiKey."
    );
  }

  const primaryModel = opts.model ?? "gemini-decision-2";
  const sanitizedQuestions = sanitizeQuestions(opts.questions);
  if (Object.keys(sanitizedQuestions).length === 0) {
    throw new Error("At least one valid decision question is required.");
  }

  const runRequest = async (
    model: "gemini-decision-2" | "gemini-decision-1"
  ): Promise<DecisionApiResponse> => {
    const controller = new AbortController();
    const timeoutMs = opts.timeoutMs ?? 8000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const start = performance.now();

    try {
      const res = await fetch(DECISIONS_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          input: opts.input,
          questions: sanitizedQuestions,
        }),
      });

      const latencyMs = Math.round(performance.now() - start);
      const data = (await res.json().catch(() => ({}))) as RawDecisionApiPayload;

      if (!res.ok) {
        const errMsg =
          data?.error?.message || `HTTP ${res.status} from Gemini Decisions API`;
        const errCode = data?.error?.code ? ` (${data.error.code})` : "";
        throw new Error(`Gemini Decisions [${model}] failed${errCode}: ${errMsg}`);
      }

      const totalInputTokens = data.usage?.total_input_tokens ?? 0;
      const usage: DecisionUsage = {
        total_input_tokens: totalInputTokens,
        total_output_tokens: data.usage?.total_output_tokens ?? 0,
        total_tokens: data.usage?.total_tokens ?? totalInputTokens,
        input_tokens_by_modality: data.usage?.input_tokens_by_modality,
      };

      return {
        model,
        answers: data.answers ?? {},
        usage,
        latencyMs,
        estimatedCostUsd: estimateDecisionCostUsd(totalInputTokens),
      };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await runRequest(primaryModel);
  } catch (err) {
    if (
      opts.fallbackToDecision1 !== false &&
      primaryModel === "gemini-decision-2"
    ) {
      return await runRequest("gemini-decision-1");
    }
    throw err;
  }
}
