"use client";

import { isTauriDesktopRuntime } from "@/components/desktop/vaultClient";
import type {
  OverlayCommandMessage,
  OverlayDockPosition,
  OverlayDrawCommand,
  OverlayPillSyncState,
} from "./overlayTypes";

const BROADCAST_CHANNEL_NAME = "rico-live-overlay-v1";

type ChannelEnvelope =
  | { channel: "draw"; payload: OverlayDrawCommand }
  | { channel: "state"; payload: OverlayPillSyncState }
  | { channel: "command"; payload: OverlayCommandMessage };

function postBrowserFallback(envelope: ChannelEnvelope): void {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") {
    return;
  }
  try {
    const bc = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    bc.postMessage(envelope);
    bc.close();
  } catch {
    // Ignore channel errors in restricted environments
  }
}

export async function showLiveOverlay(): Promise<boolean> {
  if (!isTauriDesktopRuntime()) return false;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<boolean>("show_live_overlay");
  } catch {
    return false;
  }
}

export async function hideLiveOverlay(): Promise<void> {
  if (!isTauriDesktopRuntime()) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke<boolean>("hide_live_overlay");
  } catch {
    // ignore
  }
}

export async function toggleLiveOverlay(): Promise<boolean> {
  if (!isTauriDesktopRuntime()) return false;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<boolean>("toggle_live_overlay");
  } catch {
    return false;
  }
}

export async function isLiveOverlayVisible(): Promise<boolean> {
  if (!isTauriDesktopRuntime()) return false;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<boolean>("is_live_overlay_visible");
  } catch {
    return false;
  }
}

export async function dockOverlayPill(
  position: OverlayDockPosition
): Promise<void> {
  if (!isTauriDesktopRuntime()) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("dock_overlay_pill", { position });
  } catch {
    // ignore
  }
}

export async function resizeOverlayPill(
  width: number,
  height: number
): Promise<void> {
  if (!isTauriDesktopRuntime()) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("resize_overlay_pill", { width, height });
  } catch {
    // ignore
  }
}

export async function startOverlayPillDrag(): Promise<void> {
  if (!isTauriDesktopRuntime()) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().startDragging();
  } catch {
    // ignore
  }
}

export async function summonMainWorkspace(): Promise<void> {
  if (!isTauriDesktopRuntime()) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("summon_main_window");
  } catch {
    // ignore
  }
}

export async function emitOverlayDraw(
  payload: OverlayDrawCommand
): Promise<void> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("emit_overlay_draw", { payload });
      return;
    } catch {
      // fall through to browser channel
    }
  }
  postBrowserFallback({ channel: "draw", payload });
}

export async function emitOverlayState(
  payload: OverlayPillSyncState
): Promise<void> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("emit_overlay_state", { payload });
      return;
    } catch {
      // fall through
    }
  }
  postBrowserFallback({ channel: "state", payload });
}

export async function emitOverlayCommand(
  payload: OverlayCommandMessage
): Promise<void> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("emit_overlay_command", { payload });
      return;
    } catch {
      // fall through
    }
  }
  postBrowserFallback({ channel: "command", payload });
}

export function subscribeOverlayDraw(
  handler: (cmd: OverlayDrawCommand) => void
): () => void {
  let disposed = false;
  let unlistenTauri: (() => void) | null = null;
  let bc: BroadcastChannel | null = null;

  if (typeof BroadcastChannel !== "undefined") {
    try {
      bc = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      bc.onmessage = (event: MessageEvent<ChannelEnvelope>) => {
        if (event.data?.channel === "draw") {
          handler(event.data.payload);
        }
      };
    } catch {
      // ignore
    }
  }

  if (isTauriDesktopRuntime()) {
    void (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (disposed) return;
        unlistenTauri = await listen<OverlayDrawCommand>(
          "rico://overlay-draw",
          (event) => {
            if (event.payload) handler(event.payload);
          }
        );
      } catch {
        // ignore
      }
    })();
  }

  return () => {
    disposed = true;
    try {
      unlistenTauri?.();
    } catch {
      // ignore
    }
    try {
      bc?.close();
    } catch {
      // ignore
    }
  };
}

export function subscribeOverlayState(
  handler: (state: OverlayPillSyncState) => void
): () => void {
  let disposed = false;
  let unlistenTauri: (() => void) | null = null;
  let bc: BroadcastChannel | null = null;

  if (typeof BroadcastChannel !== "undefined") {
    try {
      bc = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      bc.onmessage = (event: MessageEvent<ChannelEnvelope>) => {
        if (event.data?.channel === "state") {
          handler(event.data.payload);
        }
      };
    } catch {
      // ignore
    }
  }

  if (isTauriDesktopRuntime()) {
    void (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (disposed) return;
        unlistenTauri = await listen<OverlayPillSyncState>(
          "rico://overlay-state",
          (event) => {
            if (event.payload) handler(event.payload);
          }
        );
      } catch {
        // ignore
      }
    })();
  }

  return () => {
    disposed = true;
    try {
      unlistenTauri?.();
    } catch {
      // ignore
    }
    try {
      bc?.close();
    } catch {
      // ignore
    }
  };
}

export function subscribeOverlayCommand(
  handler: (cmd: OverlayCommandMessage) => void
): () => void {
  let disposed = false;
  let unlistenTauri: (() => void) | null = null;
  let bc: BroadcastChannel | null = null;

  if (typeof BroadcastChannel !== "undefined") {
    try {
      bc = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      bc.onmessage = (event: MessageEvent<ChannelEnvelope>) => {
        if (event.data?.channel === "command") {
          handler(event.data.payload);
        }
      };
    } catch {
      // ignore
    }
  }

  if (isTauriDesktopRuntime()) {
    void (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (disposed) return;
        unlistenTauri = await listen<OverlayCommandMessage>(
          "rico://overlay-command",
          (event) => {
            if (event.payload) handler(event.payload);
          }
        );
      } catch {
        // ignore
      }
    })();
  }

  return () => {
    disposed = true;
    try {
      unlistenTauri?.();
    } catch {
      // ignore
    }
    try {
      bc?.close();
    } catch {
      // ignore
    }
  };
}
