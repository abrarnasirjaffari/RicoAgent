/**
 * Monthly Accountant Export Types
 * Scoped strictly to apps/desktop/src/exports/
 */

export interface ExportTransaction {
  id: string;
  date: string; // YYYY-MM-DD (or parseable date string)
  vendor: string;
  category: string;
  amount: number;
  currency: string;
  isTaxDeductible: boolean;
  status: 'SETTLED' | 'BLOCKED_ANOMALY' | 'REFUNDED';
  receiptUrl?: string;
  receiptId?: string;
  notes?: string;
}

export interface ExportReceipt {
  id: string;
  date: string; // YYYY-MM-DD (or parseable date string)
  vendor: string;
  category: string;
  amount: number;
  currency: string;
  isTaxDeductible?: boolean;
  receiptNumber?: string;
  matchedTransactionId?: string;
  notes?: string;
}

export interface MonthlyExportSummary {
  month: string; // YYYY-MM
  totalSpend: number;
  taxDeductibleTotal: number;
  savingsReclaimed: number;
  blockedChargesCount: number;
  currency: string;
  organizationName?: string;
  generatedAt?: string;
}
