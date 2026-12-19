import { ExportReceipt, ExportTransaction } from './types';

/**
 * Normalizes ISO or human-readable timestamps (e.g. "Oct 31, 2026, 02:45 PM")
 * into canonical YYYY-MM-DD format for monthly filtering and accounting ledgers.
 */
export function normalizeExportDate(rawDate: string | undefined | null): string {
  if (!rawDate) return '';
  const trimmed = rawDate.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().split('T')[0];
  }
  return trimmed;
}

/**
 * Escapes a single CSV cell according to RFC-4180 rules, with security
 * protection against spreadsheet formula injection (CWE-1236).
 */
export function escapeCsvCell(
  value: string | number | boolean | null | undefined
): string {
  if (value === null || value === undefined) {
    return '';
  }

  let str = String(value);

  // Security: Mitigate CSV / Spreadsheet Formula Injection (CWE-1236)
  // Escape leading '=', '+', '-', '@', '\t', '\r' (including leading whitespace + formula char)
  const formulaTriggers = ['=', '+', '-', '@', '\t', '\r'];
  const trimmedStart = str.trimStart();
  if (
    formulaTriggers.some((trigger) => str.startsWith(trigger)) ||
    ['=', '+', '-', '@'].some((trigger) => trimmedStart.startsWith(trigger))
  ) {
    str = `'${str}`;
  }

  // RFC-4180 escaping: wrap in quotes if contains comma, quote, or newline
  if (
    str.includes(',') ||
    str.includes('"') ||
    str.includes('\n') ||
    str.includes('\r')
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }

  return str;
}

/**
 * Merges transactions with scanned tax receipts before filtering by month.
 * Matched receipts attach their receipt number/reference; standalone receipts
 * become itemized settled receipt rows so no deductible receipt is missed.
 */
export function mergeTransactionsAndReceipts(
  transactions: ExportTransaction[],
  receipts: ExportReceipt[] = []
): ExportTransaction[] {
  const receiptByTxId = new Map<string, ExportReceipt>();
  const standaloneReceipts: ExportReceipt[] = [];

  for (const r of receipts) {
    if (r.matchedTransactionId) {
      receiptByTxId.set(r.matchedTransactionId, r);
    } else {
      standaloneReceipts.push(r);
    }
  }

  const merged: ExportTransaction[] = transactions.map((tx) => {
    const matched = receiptByTxId.get(tx.id);
    const normalizedDate = normalizeExportDate(tx.date);
    if (!matched) {
      return { ...tx, date: normalizedDate };
    }
    const receiptTag = matched.receiptNumber || matched.id;
    const combinedNotes = [tx.notes, `Receipt: ${receiptTag}`]
      .filter(Boolean)
      .join(' | ');
    return {
      ...tx,
      date: normalizedDate,
      isTaxDeductible: matched.isTaxDeductible ?? tx.isTaxDeductible,
      receiptId: receiptTag,
      notes: combinedNotes,
    };
  });

  for (const r of standaloneReceipts) {
    const receiptTag = r.receiptNumber || r.id;
    merged.push({
      id: `receipt-${r.id}`,
      date: normalizeExportDate(r.date),
      vendor: r.vendor,
      category: r.category,
      amount: r.amount,
      currency: r.currency || '$',
      isTaxDeductible: r.isTaxDeductible ?? true,
      status: 'SETTLED',
      receiptId: receiptTag,
      notes: [r.notes, `Receipt: ${receiptTag}`].filter(Boolean).join(' | '),
    });
  }

  return merged;
}

/**
 * Filters transaction list by target month ('YYYY-MM').
 */
export function filterTransactionsByMonth(
  transactions: ExportTransaction[],
  month: string
): ExportTransaction[] {
  if (!month) {
    return transactions.map((tx) => ({
      ...tx,
      date: normalizeExportDate(tx.date),
    }));
  }
  return transactions
    .map((tx) => ({ ...tx, date: normalizeExportDate(tx.date) }))
    .filter((tx) => tx.date.startsWith(month));
}

/**
 * Generates an accountant-ready RFC-4180 compliant CSV string for a given month.
 * Supports both `generateTransactionsCsv(transactions, receipts, month)` (3 args)
 * and `generateTransactionsCsv(transactions, month)` (2 args).
 */
export function generateTransactionsCsv(
  transactions: ExportTransaction[],
  receipts: ExportReceipt[],
  month: string
): string;
export function generateTransactionsCsv(
  transactions: ExportTransaction[],
  month: string
): string;
export function generateTransactionsCsv(
  transactions: ExportTransaction[],
  receiptsOrMonth: ExportReceipt[] | string,
  maybeMonth?: string
): string {
  const receipts = Array.isArray(receiptsOrMonth) ? receiptsOrMonth : [];
  const month =
    typeof receiptsOrMonth === 'string' ? receiptsOrMonth : maybeMonth ?? '';

  const combined = mergeTransactionsAndReceipts(transactions, receipts);
  const filtered = filterTransactionsByMonth(combined, month);

  const headers = [
    'Date',
    'Vendor',
    'Category',
    'Amount',
    'Currency',
    'Tax Deductible',
    'Status',
    'Receipt Ref',
    'Notes',
  ];

  const lines: string[] = [headers.map(escapeCsvCell).join(',')];

  let totalSpend = 0;
  let taxDeductibleSubtotal = 0;
  const currency = filtered[0]?.currency || '$';

  for (const tx of filtered) {
    if (tx.status === 'SETTLED') {
      totalSpend += tx.amount;
      if (tx.isTaxDeductible) {
        taxDeductibleSubtotal += tx.amount;
      }
    }

    const row = [
      tx.date,
      tx.vendor,
      tx.category,
      tx.amount.toFixed(2),
      tx.currency,
      tx.isTaxDeductible ? 'Yes' : 'No',
      tx.status,
      tx.receiptId || '',
      tx.notes || '',
    ];

    lines.push(row.map(escapeCsvCell).join(','));
  }

  // Summary footer rows
  lines.push('');
  lines.push(
    [
      'Total Settled Spend',
      '',
      '',
      totalSpend.toFixed(2),
      currency,
      '',
      '',
      '',
      '',
    ]
      .map(escapeCsvCell)
      .join(',')
  );
  lines.push(
    [
      'Tax Deductible Subtotal',
      '',
      '',
      taxDeductibleSubtotal.toFixed(2),
      currency,
      '',
      '',
      '',
      '',
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return lines.join('\r\n');
}
