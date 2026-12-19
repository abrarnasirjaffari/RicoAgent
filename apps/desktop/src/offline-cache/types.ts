/**
 * Offline Snapshot Cache & Stale-Sync Banner Types
 * Scoped strictly to apps/desktop/src/offline-cache/
 */

export type ConnectionState = 'live' | 'reconnecting' | 'offline';

export interface CachedMandateSummary {
  id: string;
  vendor: string;
  monthlyLimit: number;
  currentSpend: number;
  currency: string;
  status: 'ACTIVE' | 'PAUSED' | 'ANOMALY_HOLD';
}

export interface CachedRenewal {
  id: string;
  serviceName: string;
  amount: number;
  renewalDate: string;
  daysRemaining: number;
}

export interface DashboardSnapshot {
  monthlyBurn: number;
  budgetCeiling: number;
  currency: string;
  mandates: CachedMandateSummary[];
  upcomingRenewals: CachedRenewal[];
  lastSyncedAt: number; // Unix epoch ms
  activeMandatesCount: number;
  heldPaymentsCount: number;
}

export interface OfflineCacheOptions {
  storageKey?: string;
  maxStaleMs?: number; // e.g. 7 days before deemed expired
}

export interface NetworkEventTarget {
  addEventListener(type: 'online' | 'offline', listener: () => void): void;
  removeEventListener(type: 'online' | 'offline', listener: () => void): void;
}

export interface OfflineSyncState {
  connectionState: ConnectionState;
  snapshot: DashboardSnapshot | null;
  lastSyncedAt: number;
  canWrite: boolean;
}
