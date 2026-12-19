import {
  DisplayMode,
  NativeTrayHandle,
  SpendMetrics,
  TrayBridgeOptions,
  TrayStatusResult,
} from './types';
import { formatTrayStatus } from './formatTrayStatus';

export const DEFAULT_TRAY_ID = 'rico-tray';
export const TRAY_MODE_STORAGE_KEY = 'rico_desktop_tray_pill_mode';

let lastTrayStatus: TrayStatusResult | null = null;
const memoryModeStore = new Map<string, DisplayMode>();

/**
 * Checks if running inside Tauri v2 desktop webview environment.
 */
export function isTauriEnvironment(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

async function resolveDefaultTauriTray(trayId: string): Promise<NativeTrayHandle | null> {
  if (!isTauriEnvironment()) {
    return null;
  }
  const tauriTray = await import('@tauri-apps/api/tray');
  return await tauriTray.TrayIcon.getById(trayId);
}

/**
 * Bridges formatted tray updates to Tauri v2 native system-tray (`TrayIcon.getById('rico-tray')`)
 * or a custom/mock tray handle in tests and browser previews.
 */
export async function updateSystemTray(
  metrics: SpendMetrics,
  options: TrayBridgeOptions = {}
): Promise<TrayStatusResult> {
  const { trayId = DEFAULT_TRAY_ID, resolveTray = resolveDefaultTauriTray, ...pillOptions } =
    options;
  const result = formatTrayStatus(metrics, pillOptions);
  lastTrayStatus = result;

  try {
    const tray = await resolveTray(trayId);
    if (tray) {
      await tray.setTitle(result.title);
      await tray.setTooltip(result.tooltip);
    }
  } catch {
    // Graceful fallback if a platform (e.g. Linux without AppIndicator title support) rejects setTitle
  }

  return result;
}

export function loadTrayDisplayMode(customStorage?: Pick<Storage, 'getItem'>): DisplayMode {
  try {
    const store =
      customStorage ??
      (typeof window !== 'undefined' && window.localStorage ? window.localStorage : null);
    const raw = store ? store.getItem(TRAY_MODE_STORAGE_KEY) : memoryModeStore.get(TRAY_MODE_STORAGE_KEY);
    if (raw === 'full' || raw === 'compact' || raw === 'privacy') {
      return raw;
    }
  } catch {
    // Fall back to default
  }
  return 'full';
}

export function saveTrayDisplayMode(
  mode: DisplayMode,
  customStorage?: Pick<Storage, 'setItem'>
): void {
  memoryModeStore.set(TRAY_MODE_STORAGE_KEY, mode);
  try {
    const store =
      customStorage ??
      (typeof window !== 'undefined' && window.localStorage ? window.localStorage : null);
    store?.setItem(TRAY_MODE_STORAGE_KEY, mode);
  } catch {
    // Non-fatal in private/sandboxed webviews
  }
}

/**
 * Returns latest tray state in mock/test runs.
 */
export function getLastTrayStatus(): TrayStatusResult | null {
  return lastTrayStatus;
}

/**
 * Clears cached bridge state (useful between tests).
 */
export function resetMockTrayState(): void {
  lastTrayStatus = null;
  memoryModeStore.clear();
}
