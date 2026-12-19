/**
 * Safe CSV & JSON export utilities for Mandates, Transactions, and Audit Logs.
 * Protects against CSV formula injection (OWASP CSV Injection: =, +, -, @, tab, CR).
 */

const FORMULA_PREFIX_RE = /^[\t\r]*[=+\-@]|^[\t\r]/;

/**
 * Escapes a single CSV cell value:
 * - Numeric primitives are emitted directly as finite numbers.
 * - String values starting with formula-injection triggers (`=`, `+`, `-`, `@`,
 *   `\t`, `\r`) are neutralized with a leading single quote (`'`).
 * - Values containing commas, double quotes, or line breaks are wrapped in
 *   double quotes with internal quotes doubled.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }

  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }

  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }

  let str = String(value);

  if (FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }

  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }

  return str;
}

/**
 * Serializes column headers and rows into RFC 4180 CSV with formula protection.
 */
export function serializeCsv(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>
): string {
  const headerLine = headers.map((h) => escapeCsvCell(h)).join(",");
  const bodyLines = rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(","));
  return [headerLine, ...bodyLines].join("\n");
}

/**
 * Serializes structured records into pretty-printed JSON.
 */
export function serializeJson(data: unknown): string {
  return JSON.stringify(data, null, 2);
}

/**
 * Triggers a browser file download for a generated CSV or JSON string.
 */
export function downloadTextFile(
  content: string,
  filename: string,
  mimeType: string
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
