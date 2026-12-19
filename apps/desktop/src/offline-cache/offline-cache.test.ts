import assert from 'node:assert';
import {
  SnapshotCache,
  saveSnapshot,
  loadSnapshot,
  clearSnapshot,
  sanitizeSnapshotData,
  isWriteActionAllowed,
  guardWriteAction,
  DEFAULT_SNAPSHOT_STORAGE_KEY,
  MinimalStorage,
} from './snapshotCache';
import { OfflineSyncController } from './offlineSyncController';
import { formatLastSynced } from './timeAgo';
import { DashboardSnapshot, NetworkEventTarget } from './types';

class MemoryStorage implements MinimalStorage {
  private store = new Map<string, string>();

  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
}

class FakeNetworkEvents implements NetworkEventTarget {
  private handlers = {
    online: new Set<() => void>(),
    offline: new Set<() => void>(),
  };

  addEventListener(type: 'online' | 'offline', listener: () => void): void {
    this.handlers[type].add(listener);
  }

  removeEventListener(type: 'online' | 'offline', listener: () => void): void {
    this.handlers[type].delete(listener);
  }

  dispatch(type: 'online' | 'offline'): void {
    for (const fn of Array.from(this.handlers[type])) {
      fn();
    }
  }
}

async function runTests(): Promise<void> {
  console.log('🧪 Running [Desktop] Offline Snapshot Cache Unit Tests...\n');

  // 1. Time-ago Formatting
  {
    const now = 1_000_000_000_000;
    assert.strictEqual(formatLastSynced(now, now), 'just now');
    assert.strictEqual(formatLastSynced(now - 30 * 1000, now), 'just now');
    assert.strictEqual(formatLastSynced(now - 60 * 1000, now), '1m ago');
    assert.strictEqual(formatLastSynced(now - 12 * 60 * 1000, now), '12m ago');
    assert.strictEqual(formatLastSynced(now - 2 * 3600 * 1000, now), '2h ago');
    assert.strictEqual(formatLastSynced(now - 48 * 3600 * 1000, now), '2d ago');
    assert.strictEqual(formatLastSynced(0, now), 'never');
    assert.strictEqual(formatLastSynced(NaN, now), 'never');
    console.log('  ✓ formatLastSynced accurately handles intervals from seconds to days');
  }

  // 2. Typed SnapshotCache Class & Functional Helpers
  {
    const testStorage = new MemoryStorage();
    const cache = new SnapshotCache({}, testStorage);
    const sampleData: Omit<DashboardSnapshot, 'lastSyncedAt'> = {
      monthlyBurn: 142.5,
      budgetCeiling: 300,
      currency: '$',
      mandates: [
        {
          id: 'man_1',
          vendor: 'Vercel Inc.',
          monthlyLimit: 50,
          currentSpend: 20,
          currency: '$',
          status: 'ACTIVE',
        },
      ],
      upcomingRenewals: [
        {
          id: 'ren_1',
          serviceName: 'Linear',
          amount: 30,
          renewalDate: '2026-12-05',
          daysRemaining: 6,
        },
      ],
      activeMandatesCount: 1,
      heldPaymentsCount: 0,
    };

    const saved = cache.save(sampleData);
    assert.ok(saved, 'SnapshotCache.save should return persisted snapshot');
    assert.strictEqual(saveSnapshot(sampleData, {}, testStorage), true);

    const loaded = loadSnapshot({}, testStorage);
    assert.ok(loaded, 'Loaded snapshot should not be null');
    assert.strictEqual(loaded?.monthlyBurn, 142.5);
    assert.strictEqual(loaded?.budgetCeiling, 300);
    assert.strictEqual(loaded?.mandates[0].vendor, 'Vercel Inc.');
    assert.strictEqual(loaded?.upcomingRenewals.length, 1);
    console.log('  ✓ SnapshotCache persists and reconstitutes dashboard state');
  }

  // 3. Deep Recursive Security Scrubbing (Never Caches Tokens or Payment Credentials)
  {
    const unsafeData: Record<string, unknown> = {
      monthlyBurn: 200,
      budgetCeiling: 500,
      token: 'super_secret_jwt_token',
      sessionToken: 'sess_abc123',
      cookieHeader: 'rico_auth_session=xyz',
      apiKey: 'sk-live-999999999',
      cardNumber: '4111222233334444',
      cvv: '123',
      mandates: [
        {
          id: 'm1',
          vendor: 'Cursor',
          monthlyLimit: 20,
          currentSpend: 20,
          currency: '$',
          status: 'ACTIVE',
          authToken: 'nested_leaked_token',
          secret: 'nested_secret',
        },
      ],
    };

    const sanitized = sanitizeSnapshotData(unsafeData) as unknown as Record<string, unknown>;
    assert.ok(sanitized);
    assert.strictEqual(sanitized.token, undefined);
    assert.strictEqual(sanitized.sessionToken, undefined);
    assert.strictEqual(sanitized.cookieHeader, undefined);
    assert.strictEqual(sanitized.apiKey, undefined);
    assert.strictEqual(sanitized.cardNumber, undefined);
    assert.strictEqual(sanitized.cvv, undefined);
    const nestedMandate = (sanitized.mandates as Array<Record<string, unknown>>)[0];
    assert.strictEqual(nestedMandate.authToken, undefined, 'Nested authToken must be scrubbed');
    assert.strictEqual(nestedMandate.secret, undefined, 'Nested secret must be scrubbed');
    console.log('  ✓ sanitizeSnapshotData recursively scrubs top-level and nested credentials');
  }

  // 4. Corrupted JSON Recovery
  {
    const testStorage = new MemoryStorage();
    testStorage.setItem(DEFAULT_SNAPSHOT_STORAGE_KEY, '{ invalid json syntax !!!');

    const loaded = loadSnapshot({}, testStorage);
    assert.strictEqual(loaded, null, 'Corrupt JSON should safely return null without throwing');
    assert.strictEqual(
      testStorage.getItem(DEFAULT_SNAPSHOT_STORAGE_KEY),
      null,
      'Corrupt item should be purged'
    );
    console.log('  ✓ SnapshotCache recovers gracefully from corrupted storage payload');
  }

  // 5. Clear Cache on Sign-Out
  {
    const testStorage = new MemoryStorage();
    saveSnapshot(
      {
        monthlyBurn: 100,
        budgetCeiling: 200,
        currency: '$',
        mandates: [],
        upcomingRenewals: [],
        activeMandatesCount: 0,
        heldPaymentsCount: 0,
      },
      {},
      testStorage
    );

    assert.ok(testStorage.getItem(DEFAULT_SNAPSHOT_STORAGE_KEY));
    clearSnapshot({}, testStorage);
    assert.strictEqual(testStorage.getItem(DEFAULT_SNAPSHOT_STORAGE_KEY), null);
    assert.strictEqual(loadSnapshot({}, testStorage), null);
    console.log('  ✓ clearSnapshot completely wipes cache on sign-out');
  }

  // 6. Offline Write Lock & Automatic Reconnect Re-Sync
  {
    assert.strictEqual(isWriteActionAllowed('live'), true);
    assert.strictEqual(isWriteActionAllowed('offline'), false);
    assert.strictEqual(isWriteActionAllowed('reconnecting'), false);
    assert.strictEqual(guardWriteAction('offline', 'Approve Once').allowed, false);

    const testStorage = new MemoryStorage();
    const netEvents = new FakeNetworkEvents();
    let syncCalls = 0;

    const controller = new OfflineSyncController({
      storage: testStorage,
      eventTarget: netEvents,
      initialOnline: true,
      syncFn: async () => {
        syncCalls += 1;
        return {
          monthlyBurn: 95,
          budgetCeiling: 250,
          currency: '$',
          mandates: [],
          upcomingRenewals: [],
          activeMandatesCount: 2,
          heldPaymentsCount: 0,
        };
      },
    });

    // Simulate airplane mode / Wi-Fi drop
    netEvents.dispatch('offline');
    assert.strictEqual(controller.getState().connectionState, 'offline');
    assert.strictEqual(controller.getState().canWrite, false, 'Write actions disabled offline');

    // Simulate Wi-Fi / server connectivity returning
    netEvents.dispatch('online');
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.strictEqual(syncCalls, 1, 'Controller should auto-resync when connectivity returns');
    assert.strictEqual(controller.getState().connectionState, 'live');
    assert.strictEqual(controller.getState().canWrite, true, 'Write actions re-enabled on live');
    assert.strictEqual(controller.getState().snapshot?.monthlyBurn, 95);

    controller.clearOnSignOut();
    assert.strictEqual(controller.getState().snapshot, null);
    controller.dispose();
    console.log('  ✓ OfflineSyncController disables writes offline and auto-resyncs on reconnect');
  }

  console.log('\n🎉 All [Desktop] Offline Snapshot Cache tests passed successfully!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
