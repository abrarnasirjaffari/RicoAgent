"use client";

export interface VaultStoreResult {
  alias: string;
  tokenRef: string;
  storedInOsKeystore: boolean;
}

interface TauriWindow extends Window {
  __TAURI_INTERNALS__?: unknown;
}

/**
 * Returns true when running inside the native Tauri v2 desktop window.
 */
export function isTauriDesktopRuntime(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean((window as TauriWindow).__TAURI_INTERNALS__);
}

/**
 * Stores a secret via Tauri's Agent-Blind Rust OS Keystore command (`vault_store_secret`).
 * When running in browser-only dev preview (outside Tauri), plaintext is intentionally NOT
 * written to localStorage — only an opaque `{{vault:alias}}` reference is returned so secrets
 * are never exposed to web storage or the AI agent.
 */
export async function storeSecretInLocalVault(
  alias: string,
  secretValue: string
): Promise<VaultStoreResult> {
  const cleanAlias = alias.trim().replace(/[^a-zA-Z0-9_.-]/g, "_");
  const tokenRef = `{{vault:${cleanAlias}}}`;

  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const receipt = await invoke<{
        alias: string;
        token_ref: string;
        stored: boolean;
      }>("vault_store_secret", {
        alias: cleanAlias,
        secretValue,
      });
      return {
        alias: receipt.alias,
        tokenRef: receipt.token_ref,
        storedInOsKeystore: Boolean(receipt.stored),
      };
    } catch {
      return {
        alias: cleanAlias,
        tokenRef,
        storedInOsKeystore: false,
      };
    }
  }

  return {
    alias: cleanAlias,
    tokenRef,
    storedInOsKeystore: false,
  };
}

/**
 * Lightweight local probe to check whether the Rico Browser Extension WebSocket bridge
 * is reachable on loopback (`ws://127.0.0.1:17492`). Never throws.
 */
export async function probeExtensionBridge(timeoutMs = 1100): Promise<boolean> {
  if (typeof window === "undefined" || typeof WebSocket === "undefined") {
    return false;
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let socket: WebSocket | null = null;

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (socket) {
        try {
          socket.close();
        } catch {
          // ignore close errors
        }
      }
      resolve(ok);
    };

    const timer = window.setTimeout(() => finish(false), timeoutMs);

    try {
      socket = new WebSocket("ws://127.0.0.1:17492");
      socket.onopen = () => finish(true);
      socket.onerror = () => finish(false);
    } catch {
      finish(false);
    }
  });
}
