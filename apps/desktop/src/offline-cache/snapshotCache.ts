import { DashboardSnapshot, ConnectionState, OfflineCacheOptions } from './types';
import { formatLastSynced } from './timeAgo';

export const DEFAULT_SNAPSHOT_STORAGE_KEY = 'rico_desktop_dashboard_snapshot';

const FORBIDDEN_CREDENTIAL_KEYS = new Set([
  'token',
  'sessiontoken',
  'authtoken',
  'accesstoken',
  'refreshtoken',
  'cookie',
  'cookieheader',
  'authorization',
  'apikey',
  'password',
  'secret',
  'cardnumber',
  'cvv',
  'credentials',
]);

export interface MinimalStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const memoryStore = new Map<string, string>();

function getStorage(customStorage?: MinimalStorage): MinimalStorage {
  if (customStorage) return customStorage;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      return window.localStorage;
    } catch {
      // Fall through to memoryStore on access denial
    }
  }
  return {
    getItem: (key: string) => memoryStore.get(key) ?? null,
    setItem: (key: string, val: string) => {
      memoryStore.set(key, val);
    },
    removeItem: (key: string) => {
      memoryStore.delete(key);
    },
  };
}

function scrubCredentialsDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => scrubCredentialsDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const cleaned: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_CREDENTIAL_KEYS.has(key.toLowerCase())) {
        continue;
      }
      cleaned[key] = scrubCredentialsDeep(val);
    }
    return cleaned as T;
  }
  return value;
}

/**
 * Sanitizes and strips any sensitive auth/payment credentials before caching to disk.
 */
export function sanitizeSnapshotData(data: unknown): DashboardSnapshot | null {
  if (!data || typeof data !== 'object') {
    return null;
  }

  const raw = scrubCredentialsDeep(data as Record<string, unknown>);

  if (typeof raw.monthlyBurn !== 'number' || !Number.isFinite(raw.monthlyBurn)) {
    return null;
  }
  if (typeof raw.budgetCeiling !== 'number' || !Number.isFinite(raw.budgetCeiling)) {
    return null;
  }

  const mandates = Array.isArray(raw.mandates) ? raw.mandates : [];
  const upcomingRenewals = Array.isArray(raw.upcomingRenewals) ? raw.upcomingRenewals : [];

  return {
    monthlyBurn: Math.max(0, raw.monthlyBurn),
    budgetCeiling: Math.max(0, raw.budgetCeiling),
    currency: typeof raw.currency === 'string' && raw.currency ? raw.currency : '$',
    mandates,
    upcomingRenewals,
    lastSyncedAt:
      typeof raw.lastSyncedAt === 'number' && Number.isFinite(raw.lastSyncedAt)
        ? raw.lastSyncedAt
        : Date.now(),
    activeMandatesCount:
      typeof raw.activeMandatesCount === 'number'
        ? raw.activeMandatesCount
        : mandates.filter((m) => m?.status !== 'PAUSED').length,
    heldPaymentsCount:
      typeof raw.heldPaymentsCount === 'number' ? raw.heldPaymentsCount : 0,
  };
}

/**
 * Typed SnapshotCache store persisting non-sensitive dashboard state locally.
 * Never writes session tokens, cookies, API keys, or payment credentials to disk.
 */
export class SnapshotCache {
  private readonly storageKey: string;
  private readonly maxStaleMs?: number;
  private readonly storage?: MinimalStorage;

  constructor(options: OfflineCacheOptions = {}, customStorage?: MinimalStorage) {
    this.storageKey = options.storageKey || DEFAULT_SNAPSHOT_STORAGE_KEY;
    this.maxStaleMs = options.maxStaleMs;
    this.storage = customStorage;
  }

  save(
    data: Omit<DashboardSnapshot, 'lastSyncedAt'> & { lastSyncedAt?: number }
  ): DashboardSnapshot | null {
    try {
      const store = getStorage(this.storage);
      const snapshot: DashboardSnapshot = {
        ...data,
        lastSyncedAt:
          typeof data.lastSyncedAt === 'number' && data.lastSyncedAt > 0
            ? data.lastSyncedAt
            : Date.now(),
      };
      const sanitized = sanitizeSnapshotData(snapshot);
      if (!sanitized) return null;
      store.setItem(this.storageKey, JSON.stringify(sanitized));
      return sanitized;
    } catch {
      return null;
    }
  }

  load(now: number = Date.now()): DashboardSnapshot | null {
    const store = getStorage(this.storage);
    try {
      const raw = store.getItem(this.storageKey);
      if (!raw) return null;

      const parsed: unknown = JSON.parse(raw);
      const sanitized = sanitizeSnapshotData(parsed);

      if (!sanitized) {
        store.removeItem(this.storageKey);
        return null;
      }

      if (this.maxStaleMs && now - sanitized.lastSyncedAt > this.maxStaleMs) {
        return null;
      }

      return sanitized;
    } catch {
      try {
        store.removeItem(this.storageKey);
      } catch {
        // Ignore secondary storage errors
      }
      return null;
    }
  }

  clear(): void {
    try {
      getStorage(this.storage).removeItem(this.storageKey);
    } catch {
      // Ignore storage errors
    }
  }

  getLastSyncedLabel(now: number = Date.now()): string {
    const cached = this.load(now);
    return formatLastSynced(cached?.lastSyncedAt ?? 0, now);
  }
}

export function saveSnapshot(
  data: Omit<DashboardSnapshot, 'lastSyncedAt'>,
  options: OfflineCacheOptions = {},
  customStorage?: MinimalStorage
): boolean {
  const cache = new SnapshotCache(options, customStorage);
  return cache.save(data) !== null;
}

export function loadSnapshot(
  options: OfflineCacheOptions = {},
  customStorage?: MinimalStorage
): DashboardSnapshot | null {
  const cache = new SnapshotCache(options, customStorage);
  return cache.load();
}

export function clearSnapshot(
  options: OfflineCacheOptions = {},
  customStorage?: MinimalStorage
): void {
  const cache = new SnapshotCache(options, customStorage);
  cache.clear();
}

/**
 * Guards write operations (`Approve Once`, `Cancel Trial`, etc.) when offline.
 */
export function isWriteActionAllowed(connectionState: ConnectionState): boolean {
  return connectionState === 'live';
}

export function guardWriteAction(
  connectionState: ConnectionState,
  actionLabel: string = 'Write action'
): { allowed: boolean; reason?: string } {
  if (isWriteActionAllowed(connectionState)) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: `${actionLabel} is disabled while Rico Desktop is ${connectionState} (read-only snapshot mode).`,
  };
}
