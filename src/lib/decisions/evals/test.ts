import assert from "node:assert/strict";
import {
  DecisionModelRegistry,
  type DecisionModelAdapter,
} from "../index";
import {
  ALL_EVAL_DOMAINS,
  DECISION_EVAL_FIXTURES,
  computeCalibrationMetrics,
  computeParityMatrix,
  percentile,
  runDecisionEvalSuite,
} from "./index";

export async function runDecisionEvalTests(): Promise<{
  passed: number;
  failed: number;
  results: Array<{ name: string; success: boolean; error?: string }>;
}> {
  const results: Array<{ name: string; success: boolean; error?: string }> = [];

  const testCases: Array<{ name: string; fn: () => Promise<void> | void }> = [
    {
      name: "1. Fixture catalog covers all 7 required FinOps & security domains",
      fn: () => {
        const covered = new Set(DECISION_EVAL_FIXTURES.map((f) => f.domain));
        for (const domain of ALL_EVAL_DOMAINS) {
          assert.equal(covered.has(domain), true, `Missing eval fixtures for ${domain}`);
        }
        assert.ok(DECISION_EVAL_FIXTURES.length >= 14, "Expected at least 14 labeled fixtures");
      },
    },
    {
      name: "2. Opt-in disabled mode guarantees zero external adapter invocations across all fixtures",
      fn: async () => {
        let calls = 0;
        const registry = new DecisionModelRegistry({
          enabled: false,
          activeProvider: "google",
          byokKeys: { google: "test-key" },
        });
        const spyAdapter: DecisionModelAdapter = {
          provider: "google",
          modelId: "gemini-decision-1",
          capabilities: {
            supportsText: true,
            supportsImages: true,
            supportsPdf: true,
            supportsAudioVideo: true,
            maxQuestionsPerBatch: 1000,
            maxContextTokens: 100000,
          },
          isConfigured: () => true,
          decideBatch: async () => {
            calls++;
            throw new Error("Should never be called when enabled=false");
          },
        };
        registry.registerAdapter(spyAdapter);

        for (const fixture of DECISION_EVAL_FIXTURES) {
          const res = await registry.evaluate({
            feature: fixture.feature,
            request: {
              input: { text: fixture.inputText },
              questions: [fixture.question],
            },
          });
          assert.equal(res.usedFallback, true);
          assert.equal(res.fallbackReason, "DISABLED");
        }
        assert.equal(calls, 0);
      },
    },
    {
      name: "3. Calibration (ECE, Brier), latency P50/P95, and parity calculations are accurate",
      fn: () => {
        assert.equal(percentile([10, 50, 20, 40, 30], 50), 30);
        assert.equal(percentile([10, 50, 20, 40, 30], 95), 50);

        const perfectCal = computeCalibrationMetrics([
          {
            fixtureId: "f1",
            domain: "routing",
            correct: true,
            predicted: true,
            expected: true,
            probability: 1,
            confidence: 1,
            latencyMs: 10,
            usedFallback: false,
            estimatedCostUsd: 0,
          },
        ]);
        assert.equal(perfectCal.ece, 0);
        assert.equal(perfectCal.brierScore, 0);

        const parity = computeParityMatrix([
          {
            label: "A",
            outcomes: [
              {
                fixtureId: "f1",
                domain: "routing",
                correct: true,
                predicted: "browser",
                expected: "browser",
                probability: 0.9,
                confidence: 0.9,
                latencyMs: 10,
                usedFallback: false,
                estimatedCostUsd: 0,
              },
              {
                fixtureId: "f2",
                domain: "routing",
                correct: true,
                predicted: true,
                expected: true,
                probability: 0.9,
                confidence: 0.9,
                latencyMs: 10,
                usedFallback: false,
                estimatedCostUsd: 0,
              },
            ],
          },
          {
            label: "B",
            outcomes: [
              {
                fixtureId: "f1",
                domain: "routing",
                correct: true,
                predicted: "browser",
                expected: "browser",
                probability: 0.88,
                confidence: 0.88,
                latencyMs: 20,
                usedFallback: false,
                estimatedCostUsd: 0,
              },
              {
                fixtureId: "f2",
                domain: "routing",
                correct: false,
                predicted: false,
                expected: true,
                probability: 0.4,
                confidence: 0.6,
                latencyMs: 20,
                usedFallback: false,
                estimatedCostUsd: 0,
              },
            ],
          },
        ]);
        assert.equal(parity[0]?.agreementRate, 0.5);
        assert.equal(parity[0]?.sharedFixtures, 2);
      },
    },
    {
      name: "4. Offline multi-provider eval suite runs deterministically with >=90% accuracy",
      fn: async () => {
        const report = await runDecisionEvalSuite({ mode: "offline" });
        assert.equal(report.mode, "offline");
        assert.ok(report.summaries.length >= 5, "Includes heuristics + 4 mocked providers");
        assert.ok(report.parityMatrix.length > 0, "Includes pairwise parity matrix");

        for (const summary of report.summaries) {
          assert.ok(
            summary.accuracy >= 0.9,
            `${summary.providerLabel} accuracy (${summary.accuracy}) below 0.90`
          );
          assert.ok(
            summary.expectedCalibrationError <= 0.25,
            `${summary.providerLabel} ECE (${summary.expectedCalibrationError}) too high`
          );
        }

        const heuristics = report.summaries[0];
        assert.equal(heuristics?.providerId, "heuristics");
        assert.equal(heuristics?.fallbackRate, 1);
        assert.equal(heuristics?.totalEstimatedCostUsd, 0);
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
  runDecisionEvalTests().then((res) => {
    console.log("\n=== DECISION MODEL EVAL & CALIBRATION TEST RESULTS ===");
    console.log(`Passed: ${res.passed}/${res.passed + res.failed}`);
    for (const r of res.results) {
      console.log(`${r.success ? "PASS" : "FAIL"} ${r.name}`);
      if (r.error) console.error(`   Error: ${r.error}`);
    }
    process.exit(res.failed > 0 ? 1 : 0);
  });
}
