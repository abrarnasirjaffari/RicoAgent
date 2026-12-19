import assert from "node:assert/strict";
import { escapeCsvCell, serializeCsv, serializeJson } from "./export-utils";

function runExportUtilsTests() {
  // 1. Standard values
  assert.equal(escapeCsvCell("Netflix"), "Netflix");
  assert.equal(escapeCsvCell(19.99), "19.99");
  assert.equal(escapeCsvCell(true), "true");
  assert.equal(escapeCsvCell(null), "");
  assert.equal(escapeCsvCell(undefined), "");

  // 2. Commas, quotes, and newlines
  assert.equal(escapeCsvCell("Acme, Inc."), '"Acme, Inc."');
  assert.equal(escapeCsvCell('He said "ok"'), '"He said ""ok"""');
  assert.equal(escapeCsvCell("Line 1\nLine 2"), '"Line 1\nLine 2"');

  // 3. CSV formula injection protection (=, +, -, @, tab, CR)
  assert.equal(escapeCsvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
  assert.equal(escapeCsvCell("+1+2"), "'+1+2");
  assert.equal(escapeCsvCell("-2+3"), "'-2+3");
  assert.equal(escapeCsvCell("@SUM(A1:A10)"), "'@SUM(A1:A10)");
  assert.equal(escapeCsvCell("\t=1+1"), "'\t=1+1");
  assert.equal(escapeCsvCell("=HYPERLINK(\"http://evil.test\",\"click\")"), '"\'=HYPERLINK(""http://evil.test"",""click"")"');

  // 4. Full CSV serialization
  const csv = serializeCsv(
    ["Vendor", "Amount", "Note"],
    [
      ["Spotify", 11.99, "Monthly, student"],
      ["=EVIL()", 50, 'Said "hi"'],
    ]
  );
  assert.equal(
    csv,
    [
      "Vendor,Amount,Note",
      'Spotify,11.99,"Monthly, student"',
      '\'=EVIL(),50,"Said ""hi"""',
    ].join("\n")
  );

  // 5. Pretty JSON serialization
  const json = serializeJson([{ id: "m-1", service: "Netflix", maxPrice: 20 }]);
  const parsed = JSON.parse(json);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].service, "Netflix");

  console.log("✅ All CSV/JSON export & formula-injection protection tests passed!");
}

runExportUtilsTests();
