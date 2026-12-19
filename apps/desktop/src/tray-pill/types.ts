/**
 * Tray Pill & System-Tray Burn Tooltip Types
 * Scoped strictly to apps/desktop/src/tray-pill/
 */

export type SpendStatusState = 'calm' | 'near_limit' | 'hold_required';

export type DisplayMode = 'full' | 'compact' | 'privacy';

export interface SpendMetrics {
  currentBurn: number;
  budgetCeiling: number;
  currency?: string;
  activeMandatesCount: number;
  anomalyHoldsCount: number;
  pendingTransactionsCount?: number;
}

export interface TrayPillOptions {
  mode?: DisplayMode;
  thresholdPercent?: number;
  showStatusEmoji?: boolean;
  /** When true in Privacy Mode, temporarily reveals dollar amounts (e.g. on hover/click). */
  revealed?: boolean;
}

export interface TrayStatusResult {
  title: string;
  revealedTitle: string;
  tooltip: string;
  status: SpendStatusState;
  burnFormatted: string;
  ceilingFormatted: string;
  burnPercentage: number;
  hasHolds: boolean;
  hasNearLimit: boolean;
}

export interface NativeTrayHandle {
  setTitle(title: string | null): Promise<void>;
  setTooltip(tooltip: string | null): Promise<void>;
}

export interface TrayBridgeOptions extends TrayPillOptions {
  trayId?: string;
  resolveTray?: (trayId: string) => Promise<NativeTrayHandle | null>;
}
