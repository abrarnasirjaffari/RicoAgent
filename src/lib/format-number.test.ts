import { formatFiat, formatPercent, formatRawDecimal } from "./format-number";

/**
 * Edge-case unit tests for format-number.ts (issue #99).
 * Guards number/currency display against visual bugs for zero, negatives,
 * NaN/Infinity, tiny decimals, and large values.
 * Run with: npm run test:format-number
 */

let passed = 0;
let failed = 0;

function check(name: string, actual: string, expected: string) {
  if (actual === expected) {
    passed++;
    console.log(`✅ ${name}: ${JSON.stringify(actual)}`);
  } else {
    failed++;
    console.error(
      `❌ ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

console.log("==================================================");
console.log("🧪 Testing format-number edge cases");
console.log("==================================================");

// --- formatFiat: zero and signed zero ---
check("fiat zero", formatFiat(0), "$0.00");
check("fiat negative zero has no minus sign", formatFiat(-0), "$0.00");

// --- formatFiat: invalid values ---
check("fiat NaN", formatFiat(NaN), "--");
check("fiat Infinity", formatFiat(Infinity), "--");
check("fiat -Infinity", formatFiat(-Infinity), "--");
check("fiat null", formatFiat(null), "--");
check("fiat undefined", formatFiat(undefined), "--");

// --- formatFiat: tiny decimals ---
check("fiat tiny positive", formatFiat(0.0004), "<$0.01");
check("fiat tiny negative", formatFiat(-0.0004), "-<$0.01");
check("fiat tiny positive signed", formatFiat(0.0004, { signed: true }), "+<$0.01");
check("fiat tiny negative signed", formatFiat(-0.0004, { signed: true }), "-<$0.01");
check("fiat half cent rounds up", formatFiat(0.005), "$0.01");
check("fiat negative half cent rounds away from zero", formatFiat(-0.005), "-$0.01");

// --- formatFiat: negatives and grouping ---
check("fiat negative with grouping", formatFiat(-1234.5), "-$1,234.50");
check("fiat large detailed", formatFiat(1_500_000), "$1,500,000.00");
check("fiat custom currency symbol", formatFiat(500, { currencySymbol: "Rs " }), "Rs 500.00");

// --- formatFiat: compact context ---
check("fiat compact thousands", formatFiat(1000, { context: "compact" }), "$1K");
check("fiat compact millions", formatFiat(1_500_000, { context: "compact" }), "$1.5M");
check("fiat compact negative millions", formatFiat(-1_500_000, { context: "compact" }), "-$1.5M");
check(
  "fiat compact signed millions",
  formatFiat(1_234_567, { context: "compact", signed: true }),
  "+$1.2M"
);
// Regression: rounding must promote to the next tier, never show 1000K/1000M.
check("fiat compact just below 1M stays K", formatFiat(999_949, { context: "compact" }), "$999.9K");
check("fiat compact 999,999 promotes to 1M", formatFiat(999_999, { context: "compact" }), "$1M");
check(
  "fiat compact 999,999,999 promotes to 1B",
  formatFiat(999_999_999, { context: "compact" }),
  "$1B"
);

// --- formatPercent ---
check("percent zero", formatPercent(0), "0.00%");
check("percent negative zero has no minus sign", formatPercent(-0), "0.00%");
check("percent NaN", formatPercent(NaN), "--");
check("percent Infinity", formatPercent(Infinity), "--");
check("percent tiny positive", formatPercent(0.0004), "<0.01%");
check("percent tiny negative signed", formatPercent(-0.0004, { signed: true }), "-<0.01%");
check("percent rounds to 2 decimals", formatPercent(12.345), "12.35%");
check("percent hundreds use 1 decimal", formatPercent(150), "150.0%");
check("percent thousands grouped, 0 decimals", formatPercent(1500), "1,500%");
check("percent negative signed", formatPercent(-5, { signed: true }), "-5.00%");
check("percent positive signed", formatPercent(5, { signed: true }), "+5.00%");
check("percent explicit decimals", formatPercent(12.6, { decimals: 0 }), "13%");

// --- formatRawDecimal ---
check("raw zero", formatRawDecimal(0), "0");
check("raw negative zero", formatRawDecimal(-0), "0");
check("raw NaN is empty", formatRawDecimal(NaN), "");
check("raw Infinity is empty", formatRawDecimal(Infinity), "");
check("raw plain decimal", formatRawDecimal(1.5), "1.5");
check("raw large value has no scientific notation", formatRawDecimal(1e21), "1000000000000000000000");
check("raw tiny value has no scientific notation", formatRawDecimal(1.5e-7), "0.00000015");
check(
  "raw large negative has no scientific notation",
  formatRawDecimal(-2.5e22),
  "-25000000000000000000000"
);

console.log("==================================================");
console.log(`📊 format-number tests: ${passed} passed, ${failed} failed`);
console.log("==================================================");

if (failed > 0) {
  throw new Error(`${failed} format-number test(s) failed`);
}
console.log("🎉 All format-number edge-case tests PASSED!");
