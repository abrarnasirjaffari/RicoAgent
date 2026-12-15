import assert from "node:assert/strict";
import { formatFiat } from "./format-number";

const symbols = {
  PKR: "PKR\u00a0", AED: "AED\u00a0", INR: "₹", CAD: "CA$", AUD: "A$",
  EUR: "€", GBP: "£", USD: "$", JPY: "¥",
} as const;

for (const currency of Object.keys(symbols) as Array<keyof typeof symbols>) {
  const prefix = symbols[currency];
  const amount = currency === "JPY" ? "1,235" : "1,234.50";
  assert.equal(formatFiat(1234.5, { currency }), prefix + amount);
  assert.equal(formatFiat(-1234.5, { currency }), "-" + prefix + amount);
  assert.equal(formatFiat(-0, { currency }), prefix + (currency === "JPY" ? "0" : "0.00"));
}

assert.equal(formatFiat(0.49, { currency: "JPY", signed: true }), "+<¥1");
assert.equal(formatFiat(-0.5, { currency: "JPY" }), "-¥1");
assert.equal(formatFiat(1500, { currency: "JPY", context: "compact" }), "¥1.5K");
assert.equal(formatFiat(5, { currency: "JPY", currencySymbol: "円" }), "円5");
assert.equal(formatFiat(0.001), "<$0.01");
assert.equal(formatFiat(1), "$1.00");
assert.equal(formatFiat(NaN, { currency: "EUR" }), "--");
