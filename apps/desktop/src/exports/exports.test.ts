import assert from 'node:assert';
import {
  escapeCsvCell,
  filterTransactionsByMonth,
  generateTransactionsCsv,
  normalizeExportDate,
} from './csvGenerator';
import {
  escapeHtml,
  generateMonthlyStatementHtml,
} from './statementGenerator';
import {
  ExportReceipt,
  ExportTransaction,
  MonthlyExportSummary,
} from './types';

console.log('🧪 Running [Desktop] Monthly Accountant Export Unit Tests...\n');

// 1. CSV Cell Escaping & Security Formula Injection Protection
{
  assert.strictEqual(escapeCsvCell('Vercel Inc.'), 'Vercel Inc.');
  assert.strictEqual(escapeCsvCell(142.5), '142.5');
  assert.strictEqual(escapeCsvCell(null), '');
  assert.strictEqual(escapeCsvCell(undefined), '');

  // RFC-4180 comma, quote, and newline wrapping
  assert.strictEqual(
    escapeCsvCell('Software, Tools & Subscriptions'),
    '"Software, Tools & Subscriptions"'
  );
  assert.strictEqual(
    escapeCsvCell('He said "Hello"'),
    '"He said ""Hello"""'
  );
  assert.strictEqual(escapeCsvCell('Line1\nLine2'), '"Line1\nLine2"');

  // Security: Formula Injection Mitigation (CWE-1236)
  assert.strictEqual(escapeCsvCell('=SUM(A1:A10)'), "'=SUM(A1:A10)");
  assert.strictEqual(escapeCsvCell('+cmd|/C calc'), "'+cmd|/C calc");
  assert.strictEqual(escapeCsvCell('-2+5'), "'-2+5");
  assert.strictEqual(escapeCsvCell('@SUM'), "'@SUM");
  assert.strictEqual(escapeCsvCell('  =1+1'), "'  =1+1");
  assert.strictEqual(
    escapeCsvCell('=HYPERLINK("http://evil.example","Click")'),
    '"\'=HYPERLINK(""http://evil.example"",""Click"")"'
  );
  console.log(
    '  ✓ escapeCsvCell properly handles RFC-4180 escaping and mitigates formula injection'
  );
}

// 2. Date Normalization & Monthly Filtering
{
  assert.strictEqual(
    normalizeExportDate('Oct 31, 2026, 02:45 PM'),
    '2026-10-31'
  );
  assert.strictEqual(normalizeExportDate('2026-11-15T09:30:00Z'), '2026-11-15');

  const txs: ExportTransaction[] = [
    {
      id: '1',
      date: '2026-11-01',
      vendor: 'GitHub',
      category: 'Dev',
      amount: 20,
      currency: '$',
      isTaxDeductible: true,
      status: 'SETTLED',
    },
    {
      id: '2',
      date: '2026-11-15',
      vendor: 'Cursor',
      category: 'Dev',
      amount: 20,
      currency: '$',
      isTaxDeductible: true,
      status: 'SETTLED',
    },
    {
      id: '3',
      date: 'Oct 28, 2026, 11:15 AM',
      vendor: 'AWS',
      category: 'Hosting',
      amount: 100,
      currency: '$',
      isTaxDeductible: true,
      status: 'SETTLED',
    },
  ];

  const nov = filterTransactionsByMonth(txs, '2026-11');
  assert.strictEqual(nov.length, 2);
  assert.strictEqual(nov[0].vendor, 'GitHub');
  assert.strictEqual(nov[1].vendor, 'Cursor');

  const oct = filterTransactionsByMonth(txs, '2026-10');
  assert.strictEqual(oct.length, 1);
  assert.strictEqual(oct[0].vendor, 'AWS');
  assert.strictEqual(oct[0].date, '2026-10-28');

  const empty = filterTransactionsByMonth(txs, '2026-09');
  assert.strictEqual(empty.length, 0);
  console.log(
    '  ✓ filterTransactionsByMonth normalizes timestamps and isolates matching billing cycles'
  );
}

// 3. 3-Argument generateTransactionsCsv(transactions, receipts, month) & Totals
{
  const txs: ExportTransaction[] = [
    {
      id: 'tx-1',
      date: '2026-11-02',
      vendor: 'OpenAI API',
      category: 'AI',
      amount: 50,
      currency: '$',
      isTaxDeductible: true,
      status: 'SETTLED',
      notes: 'API tokens',
    },
    {
      id: 'tx-2',
      date: '2026-11-10',
      vendor: 'Spotify',
      category: 'Entertainment',
      amount: 12,
      currency: '$',
      isTaxDeductible: false,
      status: 'SETTLED',
    },
    {
      id: 'tx-3',
      date: '2026-11-18',
      vendor: 'Suspicious Cloud',
      category: 'Unknown',
      amount: 199,
      currency: '$',
      isTaxDeductible: false,
      status: 'BLOCKED_ANOMALY',
      notes: 'Blocked by sentinel',
    },
  ];

  const receipts: ExportReceipt[] = [
    {
      id: 'rcpt-1',
      matchedTransactionId: 'tx-1',
      receiptNumber: 'INV-9001',
      date: '2026-11-02',
      vendor: 'OpenAI API',
      category: 'AI',
      amount: 50,
      currency: '$',
      isTaxDeductible: true,
    },
    {
      id: 'rcpt-2',
      receiptNumber: 'INV-9002',
      date: '2026-11-22',
      vendor: 'Cloudflare',
      category: 'Infrastructure',
      amount: 25,
      currency: '$',
      isTaxDeductible: true,
      notes: 'Scanned PDF invoice',
    },
  ];

  const csv = generateTransactionsCsv(txs, receipts, '2026-11');
  assert.ok(
    csv.includes(
      'Date,Vendor,Category,Amount,Currency,Tax Deductible,Status,Receipt Ref,Notes'
    )
  );
  assert.ok(
    csv.includes(
      '2026-11-02,OpenAI API,AI,50.00,$,Yes,SETTLED,INV-9001,API tokens | Receipt: INV-9001'
    )
  );
  assert.ok(
    csv.includes(
      '2026-11-22,Cloudflare,Infrastructure,25.00,$,Yes,SETTLED,INV-9002,Scanned PDF invoice | Receipt: INV-9002'
    )
  );
  assert.ok(
    csv.includes(
      '2026-11-18,Suspicious Cloud,Unknown,199.00,$,No,BLOCKED_ANOMALY,,Blocked by sentinel'
    )
  );

  // Settled spend = 50 (OpenAI) + 12 (Spotify) + 25 (Cloudflare receipt) = 87.00 (blocked 199 excluded)
  assert.ok(csv.includes('Total Settled Spend,,,87.00,$'));
  // Tax deductible subtotal = 50 + 25 = 75.00
  assert.ok(csv.includes('Tax Deductible Subtotal,,,75.00,$'));
  console.log(
    '  ✓ generateTransactionsCsv(transactions, receipts, month) reconciles receipts and totals'
  );
}

// 4. Empty Month Handling
{
  const csv = generateTransactionsCsv([], [], '2026-12');
  assert.ok(
    csv.includes(
      'Date,Vendor,Category,Amount,Currency,Tax Deductible,Status,Receipt Ref,Notes'
    )
  );
  assert.ok(csv.includes('Total Settled Spend,,,0.00,$'));
  assert.ok(csv.includes('Tax Deductible Subtotal,,,0.00,$'));
  console.log(
    '  ✓ generateTransactionsCsv handles empty months gracefully without errors'
  );
}

// 5. Printable HTML Statement Generation & XSS Sanitization
{
  assert.strictEqual(
    escapeHtml('<script>alert("xss")</script>'),
    '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'
  );

  const summary: MonthlyExportSummary = {
    month: '2026-11',
    totalSpend: 142,
    taxDeductibleTotal: 110,
    savingsReclaimed: 45,
    blockedChargesCount: 1,
    currency: '$',
    organizationName: 'Acme <script>alert(1)</script> Studio',
  };

  const txs: ExportTransaction[] = [
    {
      id: '1',
      date: '2026-11-05',
      vendor: 'Anthropic Claude',
      category: 'AI Tools',
      amount: 110,
      currency: '$',
      isTaxDeductible: true,
      status: 'SETTLED',
      receiptId: 'ORD-101',
    },
    {
      id: '2',
      date: '2026-11-12',
      vendor: '<img src=x onerror=alert(2)>',
      category: 'Scam',
      amount: 300,
      currency: '$',
      isTaxDeductible: false,
      status: 'BLOCKED_ANOMALY',
    },
  ];

  const html = generateMonthlyStatementHtml(summary, txs);
  assert.ok(html.includes('Rico Expense Statement — 2026-11'));
  assert.ok(!html.includes('<script>alert(1)</script>'), 'Script tag must be escaped');
  assert.ok(!html.includes('<img src=x'), 'Malicious HTML tag must be escaped');
  assert.ok(html.includes('Acme &lt;script&gt;alert(1)&lt;/script&gt; Studio'));
  assert.ok(html.includes('(ORD-101)'));
  assert.ok(html.includes('$142.00'));
  assert.ok(html.includes('$110.00'));
  assert.ok(html.includes('$45.00'));
  assert.ok(html.includes('1 anomaly'));
  assert.ok(html.includes('@media print'));
  console.log(
    '  ✓ generateMonthlyStatementHtml produces print-ready HTML and strictly escapes XSS'
  );
  console.log(
    '\n🎉 All [Desktop] Monthly Accountant Export tests passed successfully!'
  );
}
