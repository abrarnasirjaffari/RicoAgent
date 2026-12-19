import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ConnectionState,
  DashboardSnapshot,
  NetworkEventTarget,
  OfflineCacheOptions,
  OfflineSyncState,
} from './types';
import {
  isWriteActionAllowed,
  MinimalStorage,
  SnapshotCache,
} from './snapshotCache';

export interface OfflineSyncControllerConfig {
  syncFn: () => Promise<Omit<DashboardSnapshot, 'lastSyncedAt'> | null>;
  cacheOptions?: OfflineCacheOptions;
  storage?: MinimalStorage;
  eventTarget?: NetworkEventTarget | null;
  initialOnline?: boolean;
}

/**
 * Coordinates local SnapshotCache persistence, automatic read-only write locks
 * while offline, and clean automatic re-sync as soon as connectivity returns.
 */
export class OfflineSyncController {
  private readonly cache: SnapshotCache;
  private readonly syncFn: OfflineSyncControllerConfig['syncFn'];
  private readonly eventTarget: NetworkEventTarget | null;
  private connectionState: ConnectionState;
  private snapshot: DashboardSnapshot | null;
  private listeners = new Set<(state: OfflineSyncState) => void>();
  private inFlightSync: Promise<boolean> | null = null;

  private readonly handleOnline = () => {
    void this.resync();
  };

  private readonly handleOffline = () => {
    this.setConnectionState('offline');
  };

  constructor(config: OfflineSyncControllerConfig) {
    this.cache = new SnapshotCache(config.cacheOptions, config.storage);
    this.syncFn = config.syncFn;
    this.snapshot = this.cache.load();

    const browserOnline =
      typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
        ? navigator.onLine
        : true;
    const isOnline = config.initialOnline ?? browserOnline;
    this.connectionState = isOnline ? 'live' : 'offline';

    this.eventTarget =
      config.eventTarget !== undefined
        ? config.eventTarget
        : typeof window !== 'undefined'
          ? window
          : null;

    this.eventTarget?.addEventListener('online', this.handleOnline);
    this.eventTarget?.addEventListener('offline', this.handleOffline);
  }

  getState(): OfflineSyncState {
    return {
      connectionState: this.connectionState,
      snapshot: this.snapshot,
      lastSyncedAt: this.snapshot?.lastSyncedAt ?? 0,
      canWrite: isWriteActionAllowed(this.connectionState),
    };
  }

  subscribe(listener: (state: OfflineSyncState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const state = this.getState();
    for (const listener of Array.from(this.listeners)) {
      listener(state);
    }
  }

  private setConnectionState(next: ConnectionState): void {
    if (this.connectionState !== next) {
      this.connectionState = next;
      this.emit();
    }
  }

  recordLiveSnapshot(data: Omit<DashboardSnapshot, 'lastSyncedAt'>): DashboardSnapshot | null {
    const saved = this.cache.save(data);
    if (saved) {
      this.snapshot = saved;
    }
    this.connectionState = 'live';
    this.emit();
    return saved;
  }

  markOffline(): void {
    this.snapshot = this.snapshot ?? this.cache.load();
    this.setConnectionState('offline');
  }

  async resync(): Promise<boolean> {
    if (this.inFlightSync) {
      return this.inFlightSync;
    }

    this.setConnectionState('reconnecting');

    this.inFlightSync = (async () => {
      try {
        const fresh = await this.syncFn();
        if (fresh) {
          const saved = this.cache.save(fresh);
          if (saved) {
            this.snapshot = saved;
          }
        }
        this.connectionState = 'live';
        this.emit();
        return true;
      } catch {
        this.snapshot = this.snapshot ?? this.cache.load();
        this.connectionState = 'offline';
        this.emit();
        return false;
      } finally {
        this.inFlightSync = null;
      }
    })();

    return this.inFlightSync;
  }

  clearOnSignOut(): void {
    this.cache.clear();
    this.snapshot = null;
    this.emit();
  }

  dispose(): void {
    this.eventTarget?.removeEventListener('online', this.handleOnline);
    this.eventTarget?.removeEventListener('offline', this.handleOffline);
    this.listeners.clear();
  }
}

export function useOfflineSync(
  syncFn: () => Promise<Omit<DashboardSnapshot, 'lastSyncedAt'> | null>,
  options?: OfflineCacheOptions
): OfflineSyncState & { retrySync: () => Promise<boolean>; clearCache: () => void } {
  const syncFnRef = useRef(syncFn);
  syncFnRef.current = syncFn;

  const controllerRef = useRef<OfflineSyncController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new OfflineSyncController({
      syncFn: () => syncFnRef.current(),
      cacheOptions: options,
    });
  }

  const [state, setState] = useState<OfflineSyncState>(() =>
    controllerRef.current!.getState()
  );

  useEffect(() => {
    const ctrl = controllerRef.current!;
    const unsubscribe = ctrl.subscribe(setState);
    return () => {
      unsubscribe();
      ctrl.dispose();
    };
  }, []);

  const retrySync = useCallback(async () => {
    return (await controllerRef.current?.resync()) ?? false;
  }, []);

  const clearCache = useCallback(() => {
    controllerRef.current?.clearOnSignOut();
  }, []);

  return {
    ...state,
    retrySync,
    clearCache,
  };
}
