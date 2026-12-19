import React, { useState } from 'react';
import {
  ExportReceipt,
  ExportTransaction,
  MonthlyExportSummary,
} from './types';
import {
  generateTransactionsCsv,
  mergeTransactionsAndReceipts,
  normalizeExportDate,
} from './csvGenerator';
import { generateMonthlyStatementHtml } from './statementGenerator';
import { downloadBlob, openPrintableStatement } from './downloadHelper';

export interface MonthlyExportMenuProps {
  transactions: ExportTransaction[];
  receipts?: ExportReceipt[];
  availableMonths?: string[];
  currentMonth?: string;
  organizationName?: string;
  savingsReclaimed?: number;
  currency?: string;
  className?: string;
}

function formatMonthLabel(m: string, current: string): string {
  if (/^\d{4}-\d{2}$/.test(m)) {
    const [year, month] = m.split('-');
    const monthNames = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ];
    const idx = parseInt(month, 10) - 1;
    const name = idx >= 0 && idx < 12 ? `${monthNames[idx]} ${year}` : m;
    return m === current ? `${name} (Current)` : name;
  }
  return m;
}

export const MonthlyExportMenu: React.FC<MonthlyExportMenuProps> = ({
  transactions,
  receipts = [],
  availableMonths,
  currentMonth,
  organizationName = 'Personal Workspace',
  savingsReclaimed = 0,
  currency = '$',
  className = '',
}) => {
  const defaultMonth =
    currentMonth || new Date().toISOString().substring(0, 7);
  const [selectedMonth, setSelectedMonth] = useState<string>(defaultMonth);
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);

  const combined = mergeTransactionsAndReceipts(transactions, receipts);

  const rawMonths =
    availableMonths ||
    Array.from(
      new Set(
        combined
          .map((tx) => normalizeExportDate(tx.date).substring(0, 7))
          .filter((d) => /^\d{4}-\d{2}$/.test(d))
      )
    );

  const months = [...rawMonths];
  if (!months.includes(defaultMonth)) {
    months.unshift(defaultMonth);
  }
  months.sort().reverse();

  const computeSummary = (m: string): MonthlyExportSummary => {
    const monthTxs = combined.filter(
      (tx) => tx.date && tx.date.startsWith(m)
    );
    const settled = monthTxs.filter((tx) => tx.status === 'SETTLED');
    const totalSpend = settled.reduce((acc, tx) => acc + tx.amount, 0);
    const taxDeductibleTotal = settled
      .filter((tx) => tx.isTaxDeductible)
      .reduce((acc, tx) => acc + tx.amount, 0);
    const blockedChargesCount = monthTxs.filter(
      (tx) => tx.status === 'BLOCKED_ANOMALY'
    ).length;

    return {
      month: m,
      totalSpend,
      taxDeductibleTotal,
      savingsReclaimed,
      blockedChargesCount,
      currency,
      organizationName,
      generatedAt: new Date().toISOString().split('T')[0],
    };
  };

  const handleExportCsv = () => {
    const csvContent = generateTransactionsCsv(
      transactions,
      receipts,
      selectedMonth
    );
    const filename = `rico-expenses-${selectedMonth}.csv`;
    downloadBlob(csvContent, filename, 'text/csv;charset=utf-8;');
    setDownloadNotice(`Downloaded ${filename}`);
    setTimeout(() => setDownloadNotice(null), 3500);
  };

  const handlePrintStatement = () => {
    const summary = computeSummary(selectedMonth);
    const htmlContent = generateMonthlyStatementHtml(
      summary,
      transactions,
      receipts
    );
    const opened = openPrintableStatement(htmlContent, selectedMonth);
    if (opened) {
      setDownloadNotice(`Opened printable statement (${selectedMonth})`);
    } else {
      setDownloadNotice(`Saved rico-statement-${selectedMonth}.html`);
    }
    setTimeout(() => setDownloadNotice(null), 3500);
  };

  return (
    <section
      className={`space-y-2.5 rounded-2xl border border-[#DCE7F3] bg-white p-3.5 text-sm shadow-sm ${className}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-[#52637A]">
          Accountant Export
        </span>
        <select
          aria-label="Billing month for accountant export"
          value={selectedMonth}
          onChange={(e) => setSelectedMonth(e.target.value)}
          className="rounded-lg border border-[#DCE7F3] bg-[#F8FAFC] px-2 py-1 font-mono text-xs font-medium text-[#0F172A] focus:border-[#2563EB] focus:outline-none"
        >
          {months.map((m) => (
            <option key={m} value={m}>
              {formatMonthLabel(m, defaultMonth)}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={handleExportCsv}
          className="flex items-center justify-center gap-1.5 rounded-lg border border-[#DCE7F3] bg-[#F8FAFC] px-3 py-1.5 text-xs font-medium text-[#0F172A] transition hover:border-[#93C5FD] hover:bg-[#EFF6FF] hover:text-[#1D4ED8]"
        >
          <span aria-hidden="true">📥</span> Download CSV
        </button>

        <button
          type="button"
          onClick={handlePrintStatement}
          className="flex items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#1D4ED8]"
        >
          <span aria-hidden="true">🖨️</span> Print / PDF
        </button>
      </div>

      {downloadNotice && (
        <div className="rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] px-2.5 py-1 text-center font-mono text-[11px] text-[#15803D]">
          ✓ {downloadNotice}
        </div>
      )}
    </section>
  );
};
