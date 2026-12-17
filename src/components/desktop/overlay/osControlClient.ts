"use client";

import { isTauriDesktopRuntime } from "@/components/desktop/vaultClient";

export type OsCursorSpeed = "deliberate" | "balanced" | "fast" | "turbo";

export interface OsEngineStatus {
  os: string;
  bridge_url: string;
  cursor_speed: OsCursorSpeed;
  emergency_stopped: boolean;
  user_took_over: boolean;
  supports_background_uia: boolean;
  supports_dxgi_capture: boolean;
}

export interface DesktopWindowInfo {
  hwnd: number;
  title: string;
  process_name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  is_foreground: boolean;
}

export interface UiaElementNode {
  ref_id: string;
  name: string;
  control_type: string;
  automation_id: string;
  rect: { x: number; y: number; width: number; height: number };
  value: string | null;
  is_enabled: boolean;
  is_offscreen: boolean;
  is_sensitive: boolean;
  supports_invoke: boolean;
  supports_value: boolean;
}

export interface UiaTreeSnapshot {
  ok: boolean;
  window_hwnd: number;
  window_title: string;
  process_name: string;
  elements: UiaElementNode[];
  captured_ms: number;
  error: string | null;
}

export interface AppLaunchResult {
  ok: boolean;
  app: string;
  resolved_target: string;
  method: string;
  already_open: boolean;
  message: string;
}

export interface BackgroundActionResult {
  ok: boolean;
  mode: string;
  action: string;
  target: string;
  window_title: string;
  fallback_rect: { x: number; y: number; width: number; height: number } | null;
  message: string;
}

export interface DriveActionResult {
  ok: boolean;
  action: string;
  aborted_by_user: boolean;
  emergency_stopped: boolean;
  message: string;
}

export interface ScreenCaptureResult {
  ok: boolean;
  backend: string;
  changed: boolean;
  hash: string;
  width: number;
  height: number;
  screen_width: number;
  screen_height: number;
  mime_type: string;
  base64: string | null;
  byte_size: number;
  capture_ms: number;
  error: string | null;
}

const OS_BRIDGE_BASE = "http://127.0.0.1:3011";

async function postBridge<T>(path: string, body?: Record<string, unknown>): Promise<T | null> {
  try {
    const res = await fetch(`${OS_BRIDGE_BASE}${path}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function osGetStatus(): Promise<OsEngineStatus | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<OsEngineStatus>("os_get_status");
    } catch {
      // fall through
    }
  }
  return postBridge<OsEngineStatus>("/status");
}

export async function osSetCursorSpeed(speed: OsCursorSpeed): Promise<OsCursorSpeed> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const res = await invoke<string>("os_set_cursor_speed", { speed });
      return (res as OsCursorSpeed) || speed;
    } catch {
      // fall through
    }
  }
  await postBridge("/speed", { speed });
  return speed;
}

export async function osLaunchApp(
  appName: string,
  arg?: string
): Promise<AppLaunchResult | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<AppLaunchResult>("os_launch_app", {
        appName,
        arg: arg ?? null,
      });
    } catch {
      // fall through
    }
  }
  return postBridge<AppLaunchResult>("/launch", { app: appName, arg });
}

export async function osListWindows(): Promise<DesktopWindowInfo[]> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<DesktopWindowInfo[]>("os_list_windows");
    } catch {
      // fall through
    }
  }
  const data = await postBridge<{ windows?: DesktopWindowInfo[] }>("/windows");
  return data?.windows ?? [];
}

export async function osReadUiTree(opts?: {
  hwnd?: number;
  title?: string;
  maxElements?: number;
}): Promise<UiaTreeSnapshot | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<UiaTreeSnapshot>("os_read_ui_tree", {
        hwnd: opts?.hwnd ?? null,
        title: opts?.title ?? null,
        maxElements: opts?.maxElements ?? 90,
      });
    } catch {
      // fall through
    }
  }
  return postBridge<UiaTreeSnapshot>("/uia/tree", {
    hwnd: opts?.hwnd,
    title: opts?.title,
    maxElements: opts?.maxElements ?? 90,
  });
}

export async function osBackgroundClick(opts: {
  target: string;
  hwnd?: number;
  title?: string;
}): Promise<BackgroundActionResult | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<BackgroundActionResult>("os_background_click", {
        hwnd: opts.hwnd ?? null,
        title: opts.title ?? null,
        target: opts.target,
      });
    } catch {
      // fall through
    }
  }
  return postBridge<BackgroundActionResult>("/uia/click", opts);
}

export async function osBackgroundType(opts: {
  target: string;
  text: string;
  hwnd?: number;
  title?: string;
}): Promise<BackgroundActionResult | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<BackgroundActionResult>("os_background_type", {
        hwnd: opts.hwnd ?? null,
        title: opts.title ?? null,
        target: opts.target,
        text: opts.text,
      });
    } catch {
      // fall through
    }
  }
  return postBridge<BackgroundActionResult>("/uia/type", opts);
}

export async function osDriveClick(opts: {
  x: number;
  y: number;
  button?: "left" | "right" | "double";
  click?: boolean;
  label?: string;
}): Promise<DriveActionResult | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<DriveActionResult>("os_drive_click", {
        x: opts.x,
        y: opts.y,
        button: opts.button ?? "left",
        click: opts.click ?? true,
        label: opts.label ?? null,
      });
    } catch {
      // fall through
    }
  }
  return postBridge<DriveActionResult>("/drive/click", opts);
}

export async function osDriveType(text: string): Promise<DriveActionResult | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<DriveActionResult>("os_drive_type", { text });
    } catch {
      // fall through
    }
  }
  return postBridge<DriveActionResult>("/drive/type", { text });
}

export async function osDriveHotkey(combo: string): Promise<DriveActionResult | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<DriveActionResult>("os_drive_hotkey", { combo });
    } catch {
      // fall through
    }
  }
  return postBridge<DriveActionResult>("/drive/hotkey", { combo });
}

export async function osCaptureScreen(opts?: {
  maxWidth?: number;
  force?: boolean;
}): Promise<ScreenCaptureResult | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<ScreenCaptureResult>("os_capture_screen", {
        maxWidth: opts?.maxWidth ?? 1280,
        force: opts?.force ?? false,
      });
    } catch {
      // fall through
    }
  }
  return postBridge<ScreenCaptureResult>("/capture", {
    maxWidth: opts?.maxWidth ?? 1280,
    force: opts?.force ?? false,
  });
}

export async function osTriggerEmergencyStop(reason = "User Stop"): Promise<void> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("os_trigger_emergency_stop", { reason });
      return;
    } catch {
      // fall through
    }
  }
  await postBridge("/stop", { reason });
}

const WEB_DESTINATIONS = new Set([
  "canva",
  "gmail",
  "youtube",
  "github",
  "stripe",
  "aws",
  "vercel",
  "google",
  "twitter",
  "x",
  "linkedin",
  "reddit",
  "chatgpt",
  "claude",
  "linear",
  "jira",
  "salesforce",
  "quickbooks",
  "hackernews",
  "hn",
]);

/**
 * Parses a quick 0 ms native app launch command for ANY desktop app on your PC:
 * - "open whatsapp", "open chrome", "open opencode", "open figma", "open cursor", "open downloads"
 * Leaves web destinations ("open canva", "open github.com") and compound multi-step
 * instructions ("open whatsapp, write message...") for Chrome Fast Lane / Streaming Planner.
 */
export function parseDirectOsAppCommand(
  input: string
): { app: string; arg?: string } | null {
  const clean = input.trim();
  // Compound multi-step commands belong to the Streaming Planner
  if (/[,;]|(?:\s+(?:and|then|to|with|saying)\s+)/i.test(clean)) {
    return null;
  }

  const match = clean.match(
    /^(?:open|launch|start|focus|switch to)\s+([A-Za-z0-9 ._+-]{2,40})$/i
  );
  if (!match) return null;

  const target = match[1].trim();
  const lower = target.toLowerCase();
  // Websites / domains stay in Chrome Fast Lane
  if (lower.includes(".") || WEB_DESTINATIONS.has(lower)) {
    return null;
  }
  return { app: target };
}
