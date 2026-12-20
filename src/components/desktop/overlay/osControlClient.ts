"use client";

import { isTauriDesktopRuntime } from "@/components/desktop/vaultClient";
import { canonicalOpenDedupeKey } from "@/lib/live/user-intent-guard";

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

export interface TargetWindowHint {
  targetHwnd?: number;
  targetTitle?: string;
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

export async function osGetCursorPosition(): Promise<{
  ok: boolean;
  px_x: number;
  px_y: number;
  norm_x: number;
  norm_y: number;
  screen_width: number;
  screen_height: number;
} | null> {
  return postBridge<{
    ok: boolean;
    px_x: number;
    px_y: number;
    norm_x: number;
    norm_y: number;
    screen_width: number;
    screen_height: number;
  }>("/cursor");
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

export async function osGetActiveWindow(): Promise<DesktopWindowInfo | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<DesktopWindowInfo | null>("os_get_active_window");
    } catch {
      // fall through
    }
  }
  const data = await postBridge<{
    activeWindow?: DesktopWindowInfo | null;
    windows?: DesktopWindowInfo[];
  }>("/windows");
  return data?.activeWindow ?? data?.windows?.[0] ?? null;
}

export async function osFocusWindow(opts: {
  hwnd?: number;
  title?: string;
}): Promise<boolean> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("os_focus_window", {
        hwnd: opts.hwnd ?? null,
        title: opts.title ?? null,
      });
      return true;
    } catch {
      // fall through
    }
  }
  const res = await postBridge<{ ok?: boolean }>("/focus", {
    hwnd: opts.hwnd,
    title: opts.title,
  });
  return Boolean(res?.ok);
}

export async function osWindowAction(opts: {
  action: "minimize" | "maximize" | "restore";
  hwnd?: number;
  title?: string;
}): Promise<{ ok: boolean; title?: string }> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const win = await invoke<DesktopWindowInfo>("os_window_action", {
        action: opts.action,
        hwnd: opts.hwnd ?? null,
        title: opts.title ?? null,
      });
      return { ok: true, title: win?.title };
    } catch {
      // fall through
    }
  }
  const res = await postBridge<{ ok?: boolean; window?: DesktopWindowInfo }>("/window/action", {
    action: opts.action,
    hwnd: opts.hwnd,
    title: opts.title,
  });
  return { ok: Boolean(res?.ok), title: res?.window?.title };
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

export async function osDriveClick(
  opts: TargetWindowHint & {
    x: number;
    y: number;
    normalized?: boolean;
    button?: "left" | "right" | "double";
    click?: boolean;
    label?: string;
  }
): Promise<DriveActionResult | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<DriveActionResult>("os_drive_click", {
        x: opts.x,
        y: opts.y,
        normalized: opts.normalized ?? false,
        button: opts.button ?? "left",
        click: opts.click ?? true,
        label: opts.label ?? null,
        targetHwnd: opts.targetHwnd ?? null,
        targetTitle: opts.targetTitle ?? null,
      });
    } catch {
      // fall through
    }
  }
  return postBridge<DriveActionResult>("/drive/click", {
    x: opts.x,
    y: opts.y,
    normalized: opts.normalized ?? false,
    button: opts.button ?? "left",
    click: opts.click ?? true,
    label: opts.label,
    targetHwnd: opts.targetHwnd,
    targetTitle: opts.targetTitle,
  });
}

export async function osDriveType(
  text: string,
  target?: TargetWindowHint
): Promise<DriveActionResult | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<DriveActionResult>("os_drive_type", {
        text,
        targetHwnd: target?.targetHwnd ?? null,
        targetTitle: target?.targetTitle ?? null,
      });
    } catch {
      // fall through
    }
  }
  return postBridge<DriveActionResult>("/drive/type", {
    text,
    targetHwnd: target?.targetHwnd,
    targetTitle: target?.targetTitle,
  });
}

export async function osDriveHotkey(
  combo: string,
  target?: TargetWindowHint
): Promise<DriveActionResult | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<DriveActionResult>("os_drive_hotkey", {
        combo,
        targetHwnd: target?.targetHwnd ?? null,
        targetTitle: target?.targetTitle ?? null,
      });
    } catch {
      // fall through
    }
  }
  return postBridge<DriveActionResult>("/drive/hotkey", {
    combo,
    targetHwnd: target?.targetHwnd,
    targetTitle: target?.targetTitle,
  });
}

export async function osDriveScroll(
  deltaY: number,
  target?: TargetWindowHint
): Promise<DriveActionResult | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<DriveActionResult>("os_drive_scroll", {
        deltaY,
        targetHwnd: target?.targetHwnd ?? null,
        targetTitle: target?.targetTitle ?? null,
      });
    } catch {
      // fall through
    }
  }
  return postBridge<DriveActionResult>("/drive/scroll", {
    deltaY,
    targetHwnd: target?.targetHwnd,
    targetTitle: target?.targetTitle,
  });
}

export async function osDrivePaste(
  text: string,
  opts?: TargetWindowHint & { pressEnter?: boolean; restoreClipboard?: boolean }
): Promise<DriveActionResult | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<DriveActionResult>("os_drive_paste", {
        text,
        pressEnter: opts?.pressEnter ?? false,
        restoreClipboard: opts?.restoreClipboard ?? true,
        targetHwnd: opts?.targetHwnd ?? null,
        targetTitle: opts?.targetTitle ?? null,
      });
    } catch {
      // fall through
    }
  }
  return postBridge<DriveActionResult>("/drive/paste", {
    text,
    pressEnter: opts?.pressEnter ?? false,
    restoreClipboard: opts?.restoreClipboard ?? true,
    targetHwnd: opts?.targetHwnd,
    targetTitle: opts?.targetTitle,
  });
}

export async function osDriveDrag(opts: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  normalized?: boolean;
  label?: string;
} & TargetWindowHint): Promise<DriveActionResult | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<DriveActionResult>("os_drive_drag", {
        x1: opts.x1,
        y1: opts.y1,
        x2: opts.x2,
        y2: opts.y2,
        normalized: opts.normalized ?? true,
        label: opts.label ?? null,
        targetHwnd: opts.targetHwnd ?? null,
        targetTitle: opts.targetTitle ?? null,
      });
    } catch {
      // fall through
    }
  }
  return postBridge<DriveActionResult>("/drive/drag", {
    x1: opts.x1,
    y1: opts.y1,
    x2: opts.x2,
    y2: opts.y2,
    normalized: opts.normalized ?? true,
    label: opts.label,
    targetHwnd: opts.targetHwnd,
    targetTitle: opts.targetTitle,
  });
}

export async function osCaptureScreen(opts?: {
  maxWidth?: number;
  force?: boolean;
}): Promise<ScreenCaptureResult | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<ScreenCaptureResult>("os_capture_screen", {
        maxWidth: opts?.maxWidth ?? 1024,
        force: opts?.force ?? false,
      });
    } catch {
      // fall through
    }
  }
  return postBridge<ScreenCaptureResult>("/capture", {
    maxWidth: opts?.maxWidth ?? 1024,
    force: opts?.force ?? false,
  });
}

export async function osCaptureZoom(opts: {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
  maxWidth?: number;
}): Promise<ScreenCaptureResult | null> {
  if (isTauriDesktopRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<ScreenCaptureResult>("os_capture_zoom", {
        ymin: opts.ymin,
        xmin: opts.xmin,
        ymax: opts.ymax,
        xmax: opts.xmax,
        maxWidth: opts.maxWidth ?? 1024,
      });
    } catch {
      // fall through
    }
  }
  return postBridge<ScreenCaptureResult>("/capture/zoom", {
    ymin: opts.ymin,
    xmin: opts.xmin,
    ymax: opts.ymax,
    xmax: opts.xmax,
    maxWidth: opts.maxWidth ?? 1024,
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

const QUICK_WEB_URLS: Record<string, string> = {
  canva: "https://www.canva.com",
  gmail: "https://mail.google.com",
  youtube: "https://www.youtube.com",
  yt: "https://www.youtube.com",
  "you tube": "https://www.youtube.com",
  github: "https://github.com",
  stripe: "https://dashboard.stripe.com",
  aws: "https://aws.amazon.com/startups/credits",
  vercel: "https://vercel.com",
  google: "https://www.google.com",
  twitter: "https://x.com",
  x: "https://x.com",
  linkedin: "https://www.linkedin.com",
  reddit: "https://www.reddit.com",
  netflix: "https://www.netflix.com",
  twitch: "https://www.twitch.tv",
  instagram: "https://www.instagram.com",
  facebook: "https://www.facebook.com",
  amazon: "https://www.amazon.com",
  poki: "https://poki.com",
  chatgpt: "https://chatgpt.com",
  claude: "https://claude.ai",
  linear: "https://linear.app",
  jira: "https://www.atlassian.com/software/jira",
  salesforce: "https://login.salesforce.com",
  quickbooks: "https://quickbooks.intuit.com",
  hackernews: "https://news.ycombinator.com",
  hn: "https://news.ycombinator.com",
  drive: "https://drive.google.com",
  "google drive": "https://drive.google.com",
  calendar: "https://calendar.google.com",
  "google calendar": "https://calendar.google.com",
  "google docs": "https://docs.google.com",
  "google sheets": "https://sheets.google.com",
  "google slides": "https://slides.google.com",
  "whatsapp web": "https://web.whatsapp.com",
  notion: "https://www.notion.so",
};

const WEB_DESTINATIONS = new Set(Object.keys(QUICK_WEB_URLS));

const NON_APP_PHRASES = new Set([
  "tab",
  "new tab",
  "a new tab",
  "another tab",
  "window",
  "new window",
  "a new window",
  "incognito",
  "incognito window",
  "new incognito window",
  "private window",
  "this tab",
  "this profile",
  "current tab",
  "next tab",
  "previous tab",
  "last tab",
  "closed tab",
  "address bar",
  "url bar",
]);

export function isBrowserWindow(win?: DesktopWindowInfo | null): boolean {
  if (!win) return false;
  const hay = `${win.process_name} ${win.title}`.toLowerCase();
  return /\b(chrome|msedge|edge|brave|firefox|opera|vivaldi|arc|chromium)\b/.test(hay);
}

export function findOpenBrowserWindow(
  activeWindow?: DesktopWindowInfo | null,
  openWindows?: DesktopWindowInfo[]
): DesktopWindowInfo | null {
  if (isBrowserWindow(activeWindow)) return activeWindow!;
  if (openWindows?.length) {
    const chrome = openWindows.find((w) =>
      `${w.process_name} ${w.title}`.toLowerCase().includes("chrome")
    );
    if (chrome) return chrome;
    const anyBrowser = openWindows.find((w) => isBrowserWindow(w));
    if (anyBrowser) return anyBrowser;
  }
  return null;
}

export type DirectOsAction =
  | {
      kind: "hotkey";
      combo: string;
      targetBrowser?: boolean;
      summary: string;
      dedupeKey: string;
    }
  | {
      kind: "scroll";
      deltaY: number;
      summary: string;
      dedupeKey: string;
    }
  | {
      kind: "continuous_scroll";
      direction: "up" | "down";
      fast?: boolean;
      summary: string;
      dedupeKey: string;
    }
  | {
      kind: "open_url_in_browser";
      url: string;
      newTab: boolean;
      summary: string;
      dedupeKey: string;
    }
  | {
      kind: "find_on_page";
      query: string;
      summary: string;
      dedupeKey: string;
    }
  | {
      kind: "type_text";
      text: string;
      pressEnter?: boolean;
      summary: string;
      dedupeKey: string;
    }
  | {
      kind: "focus_window";
      title: string;
      summary: string;
      dedupeKey: string;
    }
  | {
      kind: "window_action";
      action: "minimize" | "maximize" | "restore";
      title?: string;
      summary: string;
      dedupeKey: string;
    }
  | {
      kind: "launch_app";
      app: string;
      arg?: string;
      summary: string;
      dedupeKey: string;
    };

function normalizeSpokenCombo(raw: string): string | null {
  const tokens = raw
    .trim()
    .toLowerCase()
    .replace(/\bcontrol\b/g, "ctrl")
    .replace(/\bcommand\b/g, "ctrl")
    .replace(/\bescape\b/g, "esc")
    .replace(/\breturn\b/g, "enter")
    .replace(/\s*\+\s*/g, "+")
    .split(/[+\s]+/)
    .filter(Boolean);
  if (tokens.length === 0 || tokens.length > 4) return null;

  const validSingle = new Set([
    "ctrl",
    "shift",
    "alt",
    "win",
    "enter",
    "tab",
    "esc",
    "space",
    "backspace",
    "delete",
    "up",
    "down",
    "left",
    "right",
    "home",
    "end",
    "pageup",
    "pagedown",
    "f1",
    "f2",
    "f3",
    "f4",
    "f5",
    "f6",
    "f7",
    "f8",
    "f9",
    "f10",
    "f11",
    "f12",
    "+",
    "-",
    "=",
  ]);

  const mapped: string[] = [];
  for (const tok of tokens) {
    if (validSingle.has(tok)) {
      mapped.push(tok[0].toUpperCase() + tok.slice(1));
    } else if (/^[a-z0-9]$/.test(tok)) {
      mapped.push(tok.toUpperCase());
    } else {
      return null;
    }
  }
  return mapped.join("+");
}

function resolveQuickUrl(dest: string): string | null {
  const clean = dest
    .trim()
    .replace(/^the\s+/i, "")
    .replace(/[.!?,]+$/, "")
    .trim();
  const lower = clean.toLowerCase();
  if (QUICK_WEB_URLS[lower]) return QUICK_WEB_URLS[lower];
  if (/^https?:\/\/\S+$/i.test(clean)) return clean;
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?$/i.test(clean)) {
    return `https://${clean}`;
  }
  return null;
}

/**
 * 0 ms Local OS & Active-Browser-Profile Command Router.
 * Handles everyday tab/hotkey/scroll/URL/app commands directly against the user's
 * ALREADY-OPEN Chrome profile or active desktop window in < 25 ms — NEVER spawning
 * a separate Playwright Chrome window!
 */
export function parseDirectOsActionCommand(
  rawInput: string,
  opts?: {
    activeWindow?: DesktopWindowInfo | null;
    openWindows?: DesktopWindowInfo[];
    extensionConnected?: boolean;
  }
): DirectOsAction | null {
  const stripped = rawInput
    .trim()
    .replace(/^(?:please\s+|hey\s+rico[,\s]+|rico[,\s]+|can you\s+|could you\s+)+/i, "")
    .replace(/\s+please[.!?]*$/i, "")
    .replace(/[.!?]+$/g, "")
    .trim();
  if (!stripped || stripped.length > 140) return null;

  // Strip contextual profile/window prefixes like "in this profile ", "in this chrome ", "here "
  const clean = stripped
    .replace(
      /^(?:in\s+(?:this|my|the|current)\s+(?:chrome\s+|browser\s+)?(?:profile|window|browser|tab)[,\s]+|here[,\s]+)/i,
      ""
    )
    .replace(
      /\s+(?:in\s+(?:this|my|the|current)\s+(?:chrome\s+|browser\s+)?(?:profile|window|browser)|here)$/i,
      ""
    )
    .trim();
  const lower = clean.toLowerCase();

  // 1. Browser tab & navigation hotkeys (operates directly on user's open Chrome profile!)
  if (/^(?:open\s+)?(?:a\s+|another\s+)?new\s+tab$/i.test(lower)) {
    return {
      kind: "hotkey",
      combo: "Ctrl+T",
      targetBrowser: true,
      summary: "Opened new tab.",
      dedupeKey: "hotkey:Ctrl+T",
    };
  }
  if (/^close\s+(?:this\s+|the\s+|current\s+)?tab$/i.test(lower)) {
    return {
      kind: "hotkey",
      combo: "Ctrl+W",
      targetBrowser: true,
      summary: "Closed tab.",
      dedupeKey: "hotkey:Ctrl+W",
    };
  }
  if (/^(?:reopen|restore|undo\s+close)\s+(?:the\s+|last\s+)?(?:closed\s+)?tab$/i.test(lower)) {
    return {
      kind: "hotkey",
      combo: "Ctrl+Shift+T",
      targetBrowser: true,
      summary: "Reopened closed tab.",
      dedupeKey: "hotkey:Ctrl+Shift+T",
    };
  }
  if (/^(?:switch\s+to\s+|go\s+to\s+)?next\s+tab$/i.test(lower)) {
    return {
      kind: "hotkey",
      combo: "Ctrl+Tab",
      targetBrowser: true,
      summary: "Switched to next tab.",
      dedupeKey: "hotkey:Ctrl+Tab",
    };
  }
  if (/^(?:switch\s+to\s+|go\s+to\s+)?(?:prev|previous|last)\s+tab$/i.test(lower)) {
    return {
      kind: "hotkey",
      combo: "Ctrl+Shift+Tab",
      targetBrowser: true,
      summary: "Switched to previous tab.",
      dedupeKey: "hotkey:Ctrl+Shift+Tab",
    };
  }
  if (/^(?:open\s+)?(?:a\s+)?new\s+(?:incognito|private)\s+window$/i.test(lower) || /^open\s+incognito$/i.test(lower)) {
    return {
      kind: "hotkey",
      combo: "Ctrl+Shift+N",
      targetBrowser: true,
      summary: "Opened Incognito window.",
      dedupeKey: "hotkey:Ctrl+Shift+N",
    };
  }
  if (/^(?:open\s+)?(?:a\s+)?new\s+window$/i.test(lower)) {
    return {
      kind: "hotkey",
      combo: "Ctrl+N",
      targetBrowser: true,
      summary: "Opened new window.",
      dedupeKey: "hotkey:Ctrl+N",
    };
  }
  if (/^(?:go\s+)?back(?:\s+(?:a\s+)?page)?$/i.test(lower)) {
    return {
      kind: "hotkey",
      combo: "Alt+Left",
      targetBrowser: true,
      summary: "Went back.",
      dedupeKey: "hotkey:Alt+Left",
    };
  }
  if (/^(?:go\s+)?forward(?:\s+(?:a\s+)?page)?$/i.test(lower)) {
    return {
      kind: "hotkey",
      combo: "Alt+Right",
      targetBrowser: true,
      summary: "Went forward.",
      dedupeKey: "hotkey:Alt+Right",
    };
  }
  if (/^(?:reload|refresh)(?:\s+(?:the\s+|this\s+)?(?:page|tab))?$/i.test(lower)) {
    return {
      kind: "hotkey",
      combo: "Ctrl+R",
      targetBrowser: true,
      summary: "Reloaded page.",
      dedupeKey: "hotkey:Ctrl+R",
    };
  }
  if (/^(?:focus\s+)?(?:address|url|search)\s+bar$/i.test(lower)) {
    return {
      kind: "hotkey",
      combo: "Ctrl+L",
      targetBrowser: true,
      summary: "Focused address bar.",
      dedupeKey: "hotkey:Ctrl+L",
    };
  }

  // 2. Open URL/site directly in user's ALREADY-OPEN Chrome profile (when extension isn't paired
  // or user explicitly says "in a new tab" / "in this profile")!
  const openUrlNewTabMatch = clean.match(
    /^(?:open|go\s+to|visit|navigate\s+to)\s+(.+?)\s+in\s+(?:a\s+)?new\s+tab$/i
  );
  if (openUrlNewTabMatch) {
    const resolved = resolveQuickUrl(openUrlNewTabMatch[1]);
    if (resolved) {
      return {
        kind: "open_url_in_browser",
        url: resolved,
        newTab: true,
        summary: `Opened ${openUrlNewTabMatch[1].trim()} in a new tab.`,
        dedupeKey: canonicalOpenDedupeKey(resolved),
      };
    }
  }

  const openSimpleUrlMatch = clean.match(/^(?:open|go\s+to|visit|navigate\s+to)\s+([A-Za-z0-9 .:/_-]{2,64})$/i);
  if (
    openSimpleUrlMatch &&
    !/[,;]|\s+(?:and|then)\s+/i.test(openSimpleUrlMatch[1])
  ) {
    const resolved = resolveQuickUrl(openSimpleUrlMatch[1]);
    if (resolved) {
      const hasBrowser = Boolean(
        findOpenBrowserWindow(opts?.activeWindow, opts?.openWindows)
      );
      return {
        kind: "open_url_in_browser",
        url: resolved,
        newTab: true,
        summary: hasBrowser
          ? `Opened ${openSimpleUrlMatch[1].trim()} in your browser.`
          : `Opened ${openSimpleUrlMatch[1].trim()}.`,
        dedupeKey: canonicalOpenDedupeKey(resolved),
      };
    }
  }

  // 3. Window minimize / maximize / restore (2 ms native Win32 ShowWindow — never misses!)
  const winActMatch = clean.match(
    /^(minimise|minimize|maximise|maximize|restore|unminimize|unminimise)(?:\s+(?:this|the|current))?(?:\s+(?:window|app|browser))?(?:\s+([A-Za-z0-9 ._+-]{2,36}))?$/i
  );
  if (winActMatch && !/[,;]|\s+(?:and|then)\s+/i.test(clean)) {
    const rawVerb = winActMatch[1].toLowerCase();
    const action: "minimize" | "maximize" | "restore" =
      rawVerb.startsWith("min")
        ? "minimize"
        : rawVerb.startsWith("max")
          ? "maximize"
          : "restore";
    const maybeTarget = winActMatch[2]?.trim();
    const cleanedTarget =
      maybeTarget && !/^(?:it|window|this|current|app|screen)$/i.test(maybeTarget)
        ? maybeTarget
        : undefined;
    return {
      kind: "window_action",
      action,
      title: cleanedTarget,
      summary: cleanedTarget
        ? `${action === "minimize" ? "Minimized" : action === "maximize" ? "Maximized" : "Restored"} ${cleanedTarget}.`
        : `${action === "minimize" ? "Minimized" : action === "maximize" ? "Maximized" : "Restored"} window.`,
      dedupeKey: `win:${action}:${(cleanedTarget || "active").toLowerCase()}`,
    };
  }

  // 3b. Instant Media & YouTube Shorts controls (0 ms — works even over loud speaker playback!)
  if (/^(?:pause|resume|play)(?:\s+(?:the\s+|this\s+)?(?:video|short|youtube|it))?$/i.test(lower)) {
    return {
      kind: "hotkey",
      combo: "Space",
      targetBrowser: true,
      summary: lower.startsWith("pause") ? "Paused video." : "Toggled play/pause.",
      dedupeKey: "hotkey:Space:media",
    };
  }
  if (/^(?:mute|unmute)(?:\s+(?:the\s+|this\s+)?(?:video|short|youtube|audio|sound|it))?$/i.test(lower)) {
    return {
      kind: "hotkey",
      combo: "M",
      targetBrowser: true,
      summary: lower.startsWith("unmute") ? "Unmuted video." : "Muted video.",
      dedupeKey: "hotkey:M:media",
    };
  }
  if (/^(?:next\s+(?:short|video|reel)|swipe\s+down)$/i.test(lower)) {
    return {
      kind: "hotkey",
      combo: "Down",
      targetBrowser: true,
      summary: "Next Short.",
      dedupeKey: "hotkey:Down:short",
    };
  }
  if (/^(?:prev|previous)\s+(?:short|video|reel)$/i.test(lower)) {
    return {
      kind: "hotkey",
      combo: "Up",
      targetBrowser: true,
      summary: "Previous Short.",
      dedupeKey: "hotkey:Up:short",
    };
  }

  // 3c. Continuous Scroll ("keep scrolling", "keep scrolling down/up", "scroll to bottom/top")
  const contScrollMatch = lower.match(
    /^(?:keep\s+(?:on\s+)?scrolling(?:\s+(up|down))?(?:\s+(?:slowly|fast|continuously))?|scroll\s+(up|down)\s+continuously|auto\s*scroll(?:\s+(up|down))?|keep\s+going\s+(up|down)|scroll\s+(?:all\s+the\s+way\s+)?to\s+(?:the\s+)?(bottom|top|end))$/i
  );
  if (contScrollMatch) {
    const dirToken = (
      contScrollMatch[1] ||
      contScrollMatch[2] ||
      contScrollMatch[3] ||
      contScrollMatch[4] ||
      contScrollMatch[5] ||
      "down"
    ).toLowerCase();
    const direction: "up" | "down" = dirToken === "up" || dirToken === "top" ? "up" : "down";
    const fast = /\b(fast|bottom|top|end|all\s+the\s+way)\b/i.test(lower);
    return {
      kind: "continuous_scroll",
      direction,
      fast,
      summary: `Scrolling ${direction}… say "stop" anytime.`,
      dedupeKey: `cscroll:${direction}`,
    };
  }

  // 3d. Single Scroll commands (works in ANY app — Chrome, PDF, Notion, VS Code, Excel!)
  if (/^scroll$/i.test(lower)) {
    return {
      kind: "scroll",
      deltaY: -480,
      summary: "Scrolled down.",
      dedupeKey: "scroll:down",
    };
  }
  const scrollMatch = lower.match(
    /^scroll\s+(up|down)(?:\s+(a\s+little|a\s+bit|more|a\s+lot|fast))?$/i
  );
  if (scrollMatch) {
    const isDown = scrollMatch[1] === "down";
    const mod = scrollMatch[2] || "";
    const mag = mod.includes("lot") || mod.includes("fast") ? 960 : mod.includes("little") || mod.includes("bit") ? 240 : 480;
    const deltaY = isDown ? -mag : mag;
    return {
      kind: "scroll",
      deltaY,
      summary: `Scrolled ${isDown ? "down" : "up"}.`,
      dedupeKey: `scroll:${scrollMatch[1]}`,
    };
  }
  if (/^page\s+down$/i.test(lower)) {
    return { kind: "hotkey", combo: "PageDown", summary: "Paged down.", dedupeKey: "hotkey:PageDown" };
  }
  if (/^page\s+up$/i.test(lower)) {
    return { kind: "hotkey", combo: "PageUp", summary: "Paged up.", dedupeKey: "hotkey:PageUp" };
  }

  // 4. Universal OS shortcuts
  if (/^copy(?:\s+(?:that|this|it))?$/i.test(lower)) {
    return { kind: "hotkey", combo: "Ctrl+C", summary: "Copied.", dedupeKey: "hotkey:Ctrl+C" };
  }
  if (/^paste(?:\s+(?:that|this|it))?$/i.test(lower)) {
    return { kind: "hotkey", combo: "Ctrl+V", summary: "Pasted.", dedupeKey: "hotkey:Ctrl+V" };
  }
  if (/^undo(?:\s+(?:that|it))?$/i.test(lower)) {
    return { kind: "hotkey", combo: "Ctrl+Z", summary: "Undid last action.", dedupeKey: "hotkey:Ctrl+Z" };
  }
  if (/^redo(?:\s+(?:that|it))?$/i.test(lower)) {
    return { kind: "hotkey", combo: "Ctrl+Y", summary: "Redid action.", dedupeKey: "hotkey:Ctrl+Y" };
  }
  if (/^select\s+all$/i.test(lower)) {
    return { kind: "hotkey", combo: "Ctrl+A", summary: "Selected all.", dedupeKey: "hotkey:Ctrl+A" };
  }
  if (/^zoom\s+in$/i.test(lower)) {
    return { kind: "hotkey", combo: "Ctrl+=", targetBrowser: true, summary: "Zoomed in.", dedupeKey: "hotkey:Ctrl+=" };
  }
  if (/^zoom\s+out$/i.test(lower)) {
    return { kind: "hotkey", combo: "Ctrl+-", targetBrowser: true, summary: "Zoomed out.", dedupeKey: "hotkey:Ctrl+-" };
  }

  const pressMatch = clean.match(/^press\s+(?:the\s+)?(.+?)(?:\s+key)?$/i);
  if (pressMatch && !/[,;]|\s+(?:and|then)\s+/i.test(pressMatch[1])) {
    const combo = normalizeSpokenCombo(pressMatch[1]);
    if (combo) {
      return {
        kind: "hotkey",
        combo,
        summary: `Pressed ${combo}.`,
        dedupeKey: `hotkey:${combo}`,
      };
    }
  }

  const findMatch = clean.match(/^(?:find|search\s+on\s+page\s+for)\s+["'“]?([^"'”]{1,60})["'”]?$/i);
  if (findMatch && !/\b(?:and|then)\b/i.test(findMatch[1])) {
    const query = findMatch[1].trim();
    return {
      kind: "find_on_page",
      query,
      summary: `Finding “${query}”.`,
      dedupeKey: `find:${query.toLowerCase()}`,
    };
  }

  // 5. Direct native app launch ("open chrome", "open whatsapp", "open opencode", etc.)
  const appCmd = parseDirectOsAppCommand(clean);
  if (appCmd) {
    return {
      kind: "launch_app",
      app: appCmd.app,
      arg: appCmd.arg,
      summary: `Opened ${appCmd.app}.`,
      dedupeKey: canonicalOpenDedupeKey(appCmd.app),
    };
  }

  return null;
}

// Non-blocking Continuous Scroll Controller ("keep scrolling", "scroll down slowly", "faster", "slower", "scroll to bottom")
export type ContinuousScrollPace = "slow" | "normal" | "fast";

let activeScrollRunId = 0;
let activeScrollRunning = false;
let activeScrollPace: ContinuousScrollPace = "normal";

function scrollParamsForPace(
  direction: "up" | "down",
  pace: ContinuousScrollPace
): { deltaY: number; intervalMs: number } {
  const sign = direction === "up" ? 1 : -1;
  if (pace === "slow") {
    return { deltaY: sign * 240, intervalMs: 900 };
  }
  if (pace === "fast") {
    return { deltaY: sign * 720, intervalMs: 260 };
  }
  return { deltaY: sign * 480, intervalMs: 520 };
}

export function isContinuousScrollActive(): boolean {
  return activeScrollRunning;
}

export function getContinuousScrollPace(): ContinuousScrollPace {
  return activeScrollPace;
}

export function adjustContinuousScrollPace(
  change: "faster" | "slower"
): ContinuousScrollPace | null {
  if (!activeScrollRunning) return null;
  if (change === "faster") {
    activeScrollPace = activeScrollPace === "slow" ? "normal" : "fast";
  } else {
    activeScrollPace = activeScrollPace === "fast" ? "normal" : "slow";
  }
  return activeScrollPace;
}

export function stopContinuousScroll(): boolean {
  const wasActive = activeScrollRunning;
  activeScrollRunId += 1;
  activeScrollRunning = false;
  return wasActive;
}

export function startContinuousScroll(opts: {
  direction: "up" | "down";
  fast?: boolean;
  pace?: ContinuousScrollPace;
  target?: TargetWindowHint;
  onStop?: (reason: string) => void;
}): void {
  const runId = ++activeScrollRunId;
  activeScrollRunning = true;
  activeScrollPace = opts.pace ?? (opts.fast ? "fast" : "normal");

  void (async () => {
    let unchangedStreak = 0;
    try {
      for (let tick = 0; tick < 360; tick++) {
        if (activeScrollRunId !== runId) return;
        const { deltaY, intervalMs } = scrollParamsForPace(opts.direction, activeScrollPace);
        const res = await osDriveScroll(deltaY, opts.target);
        if (activeScrollRunId !== runId) return;

        if (res?.emergency_stopped || res?.aborted_by_user) {
          activeScrollRunning = false;
          opts.onStop?.("Stopped scrolling.");
          return;
        }
        if (!res?.ok) {
          unchangedStreak += 1;
          if (unchangedStreak >= 2) {
            activeScrollRunning = false;
            opts.onStop?.(
              opts.direction === "down" ? "Reached the bottom." : "Reached the top."
            );
            return;
          }
        } else {
          unchangedStreak = 0;
        }
        await new Promise((r) => setTimeout(r, intervalMs));
      }
      if (activeScrollRunId === runId) {
        activeScrollRunning = false;
        opts.onStop?.("Stopped scrolling.");
      }
    } catch {
      if (activeScrollRunId === runId) {
        activeScrollRunning = false;
      }
    }
  })();
}

/**
 * Executes a `DirectOsAction` immediately against the user's real active window /
 * open Chrome profile via the native Rust OS Engine.
 */
export async function executeDirectOsAction(
  action: DirectOsAction,
  opts?: {
    activeWindow?: DesktopWindowInfo | null;
    openWindows?: DesktopWindowInfo[];
  }
): Promise<{ ok: boolean; message: string; toolName: string }> {
  const resolveTargetHint = (preferBrowser?: boolean): TargetWindowHint => {
    if (preferBrowser) {
      const b = findOpenBrowserWindow(opts?.activeWindow, opts?.openWindows);
      if (b) return { targetHwnd: b.hwnd, targetTitle: b.title };
    }
    if (opts?.activeWindow) {
      return {
        targetHwnd: opts.activeWindow.hwnd,
        targetTitle: opts.activeWindow.title,
      };
    }
    return {};
  };

  switch (action.kind) {
    case "hotkey": {
      const target = resolveTargetHint(action.targetBrowser);
      const res = await osDriveHotkey(action.combo, target);
      return {
        ok: Boolean(res?.ok),
        message: res?.ok ? action.summary : res?.message || `Could not press ${action.combo}.`,
        toolName: "press_hotkey",
      };
    }
    case "scroll": {
      stopContinuousScroll();
      const target = resolveTargetHint(false);
      const res = await osDriveScroll(action.deltaY, target);
      return {
        ok: Boolean(res?.ok),
        message: res?.ok ? action.summary : res?.message || "Could not scroll.",
        toolName: "scroll_screen",
      };
    }
    case "continuous_scroll": {
      const target = resolveTargetHint(false);
      startContinuousScroll({
        direction: action.direction,
        fast: action.fast,
        target,
      });
      return {
        ok: true,
        message: action.summary,
        toolName: "scroll_screen",
      };
    }
    case "open_url_in_browser": {
      // Primary 100%-reliable path for opening a site in a new tab: native OS URL launcher
      // (`chrome.exe <url>` / ShellExecuteW). Chrome's single-instance IPC opens a new tab
      // right inside the user's already-open profile in ~30 ms with ZERO focus/hotkey race
      // and ZERO mouse movement!
      if (action.newTab) {
        const directLaunch = await osLaunchApp(action.url);
        if (directLaunch?.ok) {
          return {
            ok: true,
            message: directLaunch.message || action.summary,
            toolName: "open_url",
          };
        }
      }

      const target = resolveTargetHint(true);
      if (target.targetHwnd || target.targetTitle) {
        if (action.newTab) {
          await osDriveHotkey("Ctrl+T", target);
          await new Promise((r) => setTimeout(r, 110));
        } else {
          await osDriveHotkey("Ctrl+L", target);
          await new Promise((r) => setTimeout(r, 80));
        }
        // Always paste atomically (NEVER type char-by-char into Chrome's Omnibox, which
        // can autocomplete "h" to a bookmarked URL like https://higgsfield.ai/...)!
        await osDriveHotkey("Ctrl+A", target);
        await new Promise((r) => setTimeout(r, 25));
        const pasted = await osDrivePaste(action.url, {
          ...target,
          pressEnter: true,
          restoreClipboard: true,
        });
        if (pasted?.ok) {
          return { ok: true, message: action.summary, toolName: "open_url" };
        }
      }
      const launch = await osLaunchApp("chrome", action.url);
      return {
        ok: Boolean(launch?.ok),
        message: launch?.message || action.summary,
        toolName: "open_url",
      };
    }
    case "find_on_page": {
      const target = resolveTargetHint(false);
      await osDriveHotkey("Ctrl+F", target);
      await new Promise((r) => setTimeout(r, 55));
      await osDriveType(action.query, target);
      return { ok: true, message: action.summary, toolName: "press_hotkey" };
    }
    case "type_text": {
      const target = resolveTargetHint(false);
      const res = await osDriveType(action.text, target);
      if (action.pressEnter) {
        await new Promise((r) => setTimeout(r, 30));
        await osDriveHotkey("Enter", target);
      }
      return {
        ok: Boolean(res?.ok),
        message: res?.ok ? action.summary : res?.message || "Could not type text.",
        toolName: "type_text",
      };
    }
    case "focus_window": {
      const ok = await osFocusWindow({ title: action.title });
      return {
        ok,
        message: ok ? action.summary : `No open window matching "${action.title}".`,
        toolName: "focus_window",
      };
    }
    case "window_action": {
      const target = action.title
        ? { title: action.title }
        : opts?.activeWindow
          ? { hwnd: opts.activeWindow.hwnd, title: opts.activeWindow.title }
          : {};
      const res = await osWindowAction({
        action: action.action,
        hwnd: target.hwnd,
        title: target.title,
      });
      return {
        ok: res.ok,
        message: res.ok ? action.summary : `Could not ${action.action} window.`,
        toolName: "window_control",
      };
    }
    case "launch_app": {
      const res = await osLaunchApp(action.app, action.arg);
      return {
        ok: Boolean(res?.ok),
        message: res?.message || action.summary,
        toolName: "open_app",
      };
    }
  }
}

/**
 * Parses a quick 0 ms native app launch command for ANY desktop app on your PC:
 * - "open whatsapp", "open chrome", "open opencode", "open figma", "open cursor", "open downloads"
 * Leaves web destinations ("open canva", "open github.com"), tab commands ("open new tab"),
 * and compound multi-step instructions ("open whatsapp, write message...") to their dedicated routers.
 */
export function parseDirectOsAppCommand(
  input: string
): { app: string; arg?: string } | null {
  const clean = input.trim();
  // Compound multi-step commands belong to the Streaming Planner
  if (/[,;]|(?:\s+(?:and|then|to|with|saying|in)\s+)/i.test(clean)) {
    return null;
  }

  const match = clean.match(
    /^(?:open|launch|start|focus|switch to)\s+([A-Za-z0-9 ._+-]{2,40})$/i
  );
  if (!match) return null;

  const target = match[1].trim();
  const lower = target.toLowerCase();
  if (NON_APP_PHRASES.has(lower)) {
    return null;
  }
  // Websites / domains stay in Chrome Fast Lane / active browser URL router
  if (lower.includes(".") || WEB_DESTINATIONS.has(lower)) {
    return null;
  }
  return { app: target };
}

/**
 * Extracts an urgent media/scroll/window command from the TAIL (last 1–4 words) of a noisy
 * live transcript so saying "pause", "scroll down", "next short", "mute", or "minimize"
 * over a loud YouTube Short still executes instantaneously on the first try!
 */
export function matchUrgentTailCommand(
  rawTranscript: string,
  opts?: {
    activeWindow?: DesktopWindowInfo | null;
    openWindows?: DesktopWindowInfo[];
    extensionConnected?: boolean;
  }
): DirectOsAction | null {
  const words = rawTranscript
    .replace(/[.!?,;:"'“”]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return null;

  // Try tail windows of length 3, 2, 1 (only safe unambiguous urgent controls!)
  for (const len of [3, 2, 1]) {
    if (words.length < len) continue;
    const tail = words.slice(-len).join(" ");
    if (
      !/^(?:(?:rico\s+)?(?:pause(?:\s+(?:video|short|it))?|mute(?:\s+(?:video|short|it))?|unmute|scroll(?:\s+(?:down|up))?|next\s+(?:short|video)|previous\s+(?:short|video)|minimize(?:\s+(?:window|chrome|this))?|maximize(?:\s+(?:window|chrome|this))?))$/i.test(
        tail
      )
    ) {
      continue;
    }
    const parsed = parseDirectOsActionCommand(tail, opts);
    if (parsed) return parsed;
  }
  return null;
}
