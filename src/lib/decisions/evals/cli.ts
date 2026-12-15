import { runDecisionEvalSuite } from "./runner";

function formatPct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const mode = args.has("--live") ? "live" : "offline";

  console.log("===================================================================");
  console.log(`Rico Decision Model Eval & Calibration Suite (${mode.toUpperCase()} MODE)`);
  console.log("===================================================================\n");

  const report = await runDecisionEvalSuite({ mode });

  console.log(
    "Provider                               | Acc    | P50ms | P95ms | ECE    | Brier  | Est $/1k | Fallback"
  );
  console.log(
    "---------------------------------------+--------+-------+-------+--------+--------+----------+---------"
  );

  for (const s of report.summaries) {
    const row = [
      s.providerLabel.padEnd(38),
      formatPct(s.accuracy).padStart(6),
      String(s.latencyP50Ms).padStart(5),
      String(s.latencyP95Ms).padStart(5),
      s.expectedCalibrationError.toFixed(3).padStart(6),
      s.brierScore.toFixed(3).padStart(6),
      `$${s.estimatedCostPer1kUsd.toFixed(4)}`.padStart(8),
      formatPct(s.fallbackRate).padStart(8),
    ].join(" | ");
    console.log(row);
  }

  console.log("\n=== Multi-Provider Parity Agreement ===");
  for (const pair of report.parityMatrix) {
    console.log(
      `- ${pair.providerA} vs ${pair.providerB}: ${formatPct(pair.agreementRate)} (${pair.sharedFixtures} fixtures)`
    );
  }

  const baseline = report.summaries[0];
  if (!baseline || baseline.accuracy < 0.85) {
    console.error("\nFAIL: Baseline heuristics accuracy fell below 85% threshold.");
    process.exit(1);
  }
  console.log("\nEval benchmark complete.");
}

main().catch((err) => {
  console.error("Decision eval CLI failed:", err);
  process.exit(1);
});
