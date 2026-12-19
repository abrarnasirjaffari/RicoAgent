import { SpendMetrics, TrayPillOptions, TrayStatusResult, SpendStatusState } from './types';

const ISO_CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  CAD: 'CA$',
  AUD: 'A$',
};

export function resolveCurrencySymbol(currency: string = '$'): string {
  const trimmed = currency.trim();
  if (!trimmed) return '$';
  const upper = trimmed.toUpperCase();
  return ISO_CURRENCY_SYMBOLS[upper] ?? trimmed;
}

/**
 * Formats a monetary number with appropriate currency symbol and decimals.
 */
export function formatCurrency(amount: number, currency: string = '$'): string {
  const safeAmount = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  const symbol = resolveCurrencySymbol(currency);
  const roundedCents = Math.round(safeAmount * 100) / 100;
  const isWhole = Math.abs(roundedCents - Math.round(roundedCents)) < 1e-9;
  const numStr = isWhole ? Math.round(roundedCents).toString() : roundedCents.toFixed(2);
  return `${symbol}${numStr}`;
}

/**
 * Calculates current spend threshold state.
 * - 'hold_required': when anomalyHoldsCount > 0 (ANOMALY_HOLD priority)
 * - 'near_limit': when currentBurn >= thresholdPercent (default 80%) of budgetCeiling
 * - 'calm': otherwise
 */
export function calculateStatusState(
  metrics: SpendMetrics,
  thresholdPercent: number = 80
): SpendStatusState {
  if (metrics.anomalyHoldsCount > 0) {
    return 'hold_required';
  }

  if (metrics.budgetCeiling > 0) {
    const ratio = (metrics.currentBurn / metrics.budgetCeiling) * 100;
    if (ratio >= thresholdPercent) {
      return 'near_limit';
    }
  }

  return 'calm';
}

/**
 * Formats macOS/Linux menu-bar title or compact display pill.
 * In 'privacy' mode, masks dollar amounts as '••••' unless `revealed` is true.
 */
export function formatTrayTitle(
  metrics: SpendMetrics,
  options: TrayPillOptions = {}
): string {
  const {
    mode = 'full',
    thresholdPercent = 80,
    showStatusEmoji = true,
    revealed = false,
  } = options;
  const status = calculateStatusState(metrics, thresholdPercent);
  const currency = metrics.currency || '$';

  let text = '';

  if (mode === 'privacy' && !revealed) {
    text = '••••';
  } else if (mode === 'compact') {
    text = formatCurrency(metrics.currentBurn, currency);
  } else {
    text = `${formatCurrency(metrics.currentBurn, currency)} / ${formatCurrency(metrics.budgetCeiling, currency)}`;
  }

  if (showStatusEmoji) {
    if (status === 'hold_required') {
      return `⚠️ ${text}`;
    }
    if (status === 'near_limit') {
      return `⚡ ${text}`;
    }
  }

  return text;
}

/**
 * Formats multi-line hover tooltip for Windows, Linux, and macOS system trays.
 */
export function formatTrayTooltip(
  metrics: SpendMetrics,
  options: TrayPillOptions = {}
): string {
  const { thresholdPercent = 80 } = options;
  const status = calculateStatusState(metrics, thresholdPercent);
  const currency = metrics.currency || '$';

  const burn = formatCurrency(metrics.currentBurn, currency);
  const ceiling = formatCurrency(metrics.budgetCeiling, currency);
  const percentage =
    metrics.budgetCeiling > 0
      ? Math.min(999, Math.round((metrics.currentBurn / metrics.budgetCeiling) * 100))
      : 0;

  const header =
    status === 'hold_required'
      ? '⚠️ Rico Spend Monitor — Action Required'
      : status === 'near_limit'
        ? '⚡ Rico Spend Monitor — Near Limit'
        : 'Rico Spend Monitor — Calm';

  const burnLine = `Monthly Burn: ${burn} / ${ceiling} (${percentage}%)`;
  const mandatesLine = `Active Mandates: ${metrics.activeMandatesCount} tracked`;

  const holdsLine =
    metrics.anomalyHoldsCount > 0
      ? `⚠️ Held Payments: ${metrics.anomalyHoldsCount} pending review`
      : 'Held Payments: None (all safe)';

  return `${header}\n${burnLine}\n${mandatesLine}\n${holdsLine}`;
}

/**
 * Unified entry point to compute all status & formatted strings.
 */
export function formatTrayStatus(
  metrics: SpendMetrics,
  options: TrayPillOptions = {}
): TrayStatusResult {
  const { thresholdPercent = 80 } = options;
  const status = calculateStatusState(metrics, thresholdPercent);
  const currency = metrics.currency || '$';
  const burnPercentage =
    metrics.budgetCeiling > 0
      ? Math.round((metrics.currentBurn / metrics.budgetCeiling) * 100)
      : 0;

  return {
    title: formatTrayTitle(metrics, options),
    revealedTitle: formatTrayTitle(metrics, { ...options, revealed: true }),
    tooltip: formatTrayTooltip(metrics, options),
    status,
    burnFormatted: formatCurrency(metrics.currentBurn, currency),
    ceilingFormatted: formatCurrency(metrics.budgetCeiling, currency),
    burnPercentage,
    hasHolds: metrics.anomalyHoldsCount > 0,
    hasNearLimit: status === 'near_limit',
  };
}
