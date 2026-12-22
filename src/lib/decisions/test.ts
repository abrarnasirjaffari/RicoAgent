import assert from "node:assert/strict";
import {
  DecisionModelRegistry,
  loadDecisionConfigFromEnv,
  type DecisionBatchRequest,
  type DecisionModelAdapter,
} from "./index";

function createMockAdapter(
  overrides: Partial<DecisionModelAdapter> = {}
): DecisionModelAdapter {
  return {
    provider: "jev",
    modelId: "jev-1.14",
    capabilities: {
      supportsText: true,
      supportsImages: false,
      supportsPdf: false,
      supportsAudioVideo: false,
      maxQuestionsPerBatch: 10,
      maxContextTokens: 8192,
    },
    isConfigured: (config) => Boolean(config?.byokKeys?.jev),
    decideBatch: async (req) => ({
      provider: "jev",
      modelId: "jev-1.14",
      latencyMs: 42,
      usedFallback: false,
      estimatedCostUsd: 0.00001,
      answers: req.questions.map((q) => {
        if (q.kind === "noul") {
          return {
            questionId: q.id,
            kind: "noul",
            decision: true,
            yesProbability: 0.94,
            confidence: 0.94,
          };
        }
        if (q.kind === "choice") {
          return {
            questionId: q.id,
            kind: "choice",
            selectedOption: q.options[0],
            probabilities: Object.fromEntries(
              q.options.map((opt, idx) => [opt, idx === 0 ? 0.91 : 0.09])
            ),
            confidence: 0.91,
          };
        }
        return {
          questionId: q.id,
          kind: "rubric",
          score: q.scaleMax,
          normalizedScore: 1,
          confidence: 0.89,
        };
      }),
    }),
    ...overrides,
  };
}

export async function runDecisionModelTests(): Promise<{
  passed: number;
  failed: number;
  results: Array<{ name: string; success: boolean; error?: string }>;
}> {
  const results: Array<{ name: string; success: boolean; error?: string }> = [];

  const testCases: Array<{ name: string; fn: () => Promise<void> | void }> = [
    {
      name: "1. Default config is strictly opt-in disabled (enabled=false, provider=none)",
      fn: () => {
        const cfg = loadDecisionConfigFromEnv({});
        assert.equal(cfg.enabled, false);
        assert.equal(cfg.activeProvider, "none");
        assert.equal(cfg.confidenceThreshold, 0.7);
      },
    },
    {
      name: "2. Disabled mode falls back to deterministic heuristics without calling adapter",
      fn: async () => {
        let adapterCalled = false;
        const registry = new DecisionModelRegistry({ enabled: false, activeProvider: "jev" });
        registry.registerAdapter(
          createMockAdapter({
            decideBatch: async (req) => {
              adapterCalled = true;
              return createMockAdapter().decideBatch(req);
            },
          })
        );

        const res = await registry.evaluate({
          feature: "router",
          request: {
            input: { text: "Check my AWS startup credit eligibility" },
            questions: [
              {
                id: "q_credit",
                kind: "noul",
                prompt: "Is this a startup credit inquiry?",
                positiveSignals: ["startup credit", "aws"],
              },
            ],
          },
        });

        assert.equal(adapterCalled, false);
        assert.equal(res.usedFallback, true);
        assert.equal(res.fallbackReason, "DISABLED");
        assert.equal(res.confidenceSource, "fallback");
        assert.equal(res.provider, "heuristics");
        assert.equal(res.answers[0]?.kind, "noul");
        if (res.answers[0]?.kind === "noul") {
          assert.equal(res.answers[0].decision, true);
        }
      },
    },
    {
      name: "3. Per-feature toggle off falls back cleanly even when globally enabled",
      fn: async () => {
        const registry = new DecisionModelRegistry({
          enabled: true,
          activeProvider: "jev",
          byokKeys: { jev: "ts_live_key" },
          featureToggles: {
            router: false,
            skills: true,
            browser: true,
            credits: true,
            ocr: true,
            sentinel: true,
            watchdog: true,
            promptGuard: true,
          },
        });
        registry.registerAdapter(createMockAdapter());

        const res = await registry.evaluate({
          feature: "router",
          request: {
            input: { text: "Open browser tab" },
            questions: [{ id: "q1", kind: "noul", prompt: "Route to browser?" }],
          },
        });

        assert.equal(res.usedFallback, true);
        assert.equal(res.fallbackReason, "FEATURE_DISABLED");
      },
    },
    {
      name: "4. Missing BYOK API key triggers MISSING_CONFIGURATION fallback",
      fn: async () => {
        const registry = new DecisionModelRegistry({
          enabled: true,
          activeProvider: "jev",
          byokKeys: {},
        });
        registry.registerAdapter(createMockAdapter());

        const res = await registry.evaluate({
          feature: "skills",
          request: {
            input: { text: "Help with IRS Schedule C tax write-off" },
            questions: [{ id: "q_tax", kind: "noul", prompt: "Tax query?" }],
          },
        });

        assert.equal(res.usedFallback, true);
        assert.equal(res.fallbackReason, "MISSING_CONFIGURATION");
      },
    },
    {
      name: "5. Capability checks (PDF modality & batch limit) fall back safely",
      fn: async () => {
        const registry = new DecisionModelRegistry({
          enabled: true,
          activeProvider: "jev",
          byokKeys: { jev: "ts_live_key" },
        });
        registry.registerAdapter(createMockAdapter());

        const pdfRes = await registry.evaluate({
          feature: "ocr",
          request: {
            input: {
              text: "Invoice #104",
              attachments: [{ modality: "pdf", mimeType: "application/pdf", data: "JVBERi0=" }],
            },
            questions: [{ id: "q1", kind: "noul", prompt: "Is this an invoice?" }],
          },
        });
        assert.equal(pdfRes.usedFallback, true);
        assert.equal(pdfRes.fallbackReason, "UNSUPPORTED_MODALITY");

        const tooManyQuestions: DecisionBatchRequest = {
          input: { text: "Check many rules" },
          questions: Array.from({ length: 12 }, (_, idx) => ({
            id: `q_${idx}`,
            kind: "noul",
            prompt: `Check ${idx}`,
          })),
        };
        const batchRes = await registry.evaluate({
          feature: "skills",
          request: tooManyQuestions,
        });
        assert.equal(batchRes.usedFallback, true);
        assert.equal(batchRes.fallbackReason, "BATCH_LIMIT_EXCEEDED");

        // Adapter declaring supportsVision=true should accept image attachments
        registry.registerAdapter(
          createMockAdapter({
            capabilities: {
              supportsText: true,
              supportsImages: false,
              supportsVision: true,
              supportsPdf: false,
              supportsAudioVideo: false,
              maxQuestionsPerBatch: 10,
              maxContextTokens: 8192,
            },
          })
        );
        const visionRes = await registry.evaluate({
          feature: "browser",
          request: {
            input: {
              text: "Pick the checkout button ref",
              attachments: [{ modality: "image", mimeType: "image/png", data: "iVBORw0=" }],
            },
            questions: [
              { id: "q_dom", kind: "choice", prompt: "Which ref?", options: ["@e4", "@e9"] },
            ],
          },
        });
        assert.equal(visionRes.usedFallback, false);
        assert.equal(visionRes.answers[0]?.kind, "choice");
      },
    },
    {
      name: "6. Confidence threshold gating & refusal fall back without throwing",
      fn: async () => {
        const registry = new DecisionModelRegistry({
          enabled: true,
          activeProvider: "jev",
          byokKeys: { jev: "ts_live_key" },
          confidenceThreshold: 0.8,
        });

        registry.registerAdapter(
          createMockAdapter({
            decideBatch: async () => ({
              provider: "jev",
              modelId: "jev-1.14",
              latencyMs: 30,
              usedFallback: false,
              answers: [
                {
                  questionId: "q_low",
                  kind: "noul",
                  decision: true,
                  yesProbability: 0.55,
                  confidence: 0.55,
                },
              ],
            }),
          })
        );

        const lowConf = await registry.evaluate({
          feature: "promptGuard",
          request: {
            input: { text: "Normal merchant pricing text" },
            questions: [{ id: "q_low", kind: "noul", prompt: "Prompt injection?" }],
          },
        });
        assert.equal(lowConf.usedFallback, true);
        assert.equal(lowConf.fallbackReason, "LOW_CONFIDENCE");

        registry.registerAdapter(
          createMockAdapter({
            decideBatch: async () => ({
              provider: "jev",
              modelId: "jev-1.14",
              latencyMs: 25,
              usedFallback: false,
              answers: [
                {
                  questionId: "q_refuse",
                  kind: "noul",
                  decision: false,
                  yesProbability: 0,
                  confidence: 1,
                  refused: true,
                  refusalReason: "Policy refusal",
                },
              ],
            }),
          })
        );

        const refused = await registry.evaluate({
          feature: "promptGuard",
          request: {
            input: { text: "Suspicious payload" },
            questions: [{ id: "q_refuse", kind: "noul", prompt: "Injection?" }],
          },
        });
        assert.equal(refused.usedFallback, true);
        assert.equal(refused.fallbackReason, "REFUSED_BY_MODEL");
      },
    },
    {
      name: "7. Timeout and network errors degrade cleanly to heuristics without throwing",
      fn: async () => {
        const registry = new DecisionModelRegistry({
          enabled: true,
          activeProvider: "jev",
          byokKeys: { jev: "ts_live_key" },
          timeoutMs: 25,
        });

        registry.registerAdapter(
          createMockAdapter({
            decideBatch: async () =>
              new Promise((resolve) =>
                setTimeout(
                  () =>
                    resolve({
                      provider: "jev",
                      modelId: "jev-1.14",
                      latencyMs: 200,
                      usedFallback: false,
                      answers: [],
                    }),
                  150
                )
              ),
          })
        );

        const timedOut = await registry.evaluate({
          feature: "sentinel",
          request: {
            input: { text: "Price jumped 40%" },
            questions: [{ id: "q1", kind: "noul", prompt: "Real spike?" }],
          },
        });
        assert.equal(timedOut.usedFallback, true);
        assert.equal(timedOut.fallbackReason, "TIMEOUT");

        registry.registerAdapter(
          createMockAdapter({
            decideBatch: async () => {
              throw new Error("ECONNREFUSED");
            },
          })
        );

        const errored = await registry.evaluate({
          feature: "sentinel",
          request: {
            input: { text: "Price jumped 40%" },
            questions: [{ id: "q1", kind: "noul", prompt: "Real spike?" }],
          },
        });
        assert.equal(errored.usedFallback, true);
        assert.equal(errored.fallbackReason, "PROVIDER_ERROR");
      },
    },
    {
      name: "8. Enabled & configured adapter executes noul, choice, and rubric batch cleanly",
      fn: async () => {
        const registry = new DecisionModelRegistry({
          enabled: true,
          activeProvider: "jev",
          byokKeys: { jev: "ts_live_key" },
          confidenceThreshold: 0.75,
        });
        registry.registerAdapter(createMockAdapter());

        const res = await registry.evaluate({
          feature: "router",
          request: {
            input: { text: "Audit our SaaS renewals and open spreadsheet view" },
            questions: [
              { id: "q_noul", kind: "noul", prompt: "Needs SaaS audit?" },
              {
                id: "q_choice",
                kind: "choice",
                prompt: "Best workspace surface?",
                options: ["excel", "chat", "browser"],
              },
              {
                id: "q_rubric",
                kind: "rubric",
                prompt: "Confidence score",
                scaleMin: 1,
                scaleMax: 5,
              },
            ],
          },
        });

        assert.equal(res.usedFallback, false);
        assert.equal(res.provider, "jev");
        assert.equal(res.answers.length, 3);
        assert.equal(res.answers[0]?.kind, "noul");
        assert.equal(res.answers[1]?.kind, "choice");
        assert.equal(res.answers[2]?.kind, "rubric");
      },
    },
  ];

  let passed = 0;
  let failed = 0;
  for (const tc of testCases) {
    try {
      await tc.fn();
      results.push({ name: tc.name, success: true });
      passed++;
    } catch (err) {
      results.push({
        name: tc.name,
        success: false,
        error: err instanceof Error ? err.message : String(err),
      });
      failed++;
    }
  }

  return { passed, failed, results };
}

if (process.argv[1]?.includes("test")) {
  runDecisionModelTests().then((res) => {
    console.log("\n=== DECISION MODEL ADAPTER & FALLBACK TEST RESULTS ===");
    console.log(`Passed: ${res.passed}/${res.passed + res.failed}`);
    for (const r of res.results) {
      console.log(`${r.success ? "PASS" : "FAIL"} ${r.name}`);
      if (r.error) console.error(`   Error: ${r.error}`);
    }
    process.exit(res.failed > 0 ? 1 : 0);
  });
}
