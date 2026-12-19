/**
 * Server-side Node client for Rico's local Rust Whole-PC OS Engine loopback bridge
 * (`http://127.0.0.1:3011`). Used by Live Control & Task 4's multi-step planner to
 * launch native apps, inspect Windows UIA `@uN` trees, invoke Background Mode actions,
 * execute Drive Mode `SendInput`, and capture change-gated DXGI screenshots.
 */

function getOsBridgeBase(): string {
  return process.env.RICO_OS_BRIDGE_URL || "http://127.0.0.1:3011";
}

export interface OsBridgeHealth {
  ok: boolean;
  os: string;
  port: number;
  cursorSpeed: "deliberate" | "balanced" | "fast" | "turbo";
  emergencyStopped: boolean;
  userTookOver: boolean;
  overlayExcludedFromCapture?: boolean;
}

export interface OsBridgeLaunchResult {
  ok: boolean;
  app: string;
  resolved_target: string;
  method: string;
  already_open: boolean;
  message: string;
}

export interface OsBridgeWindowInfo {
  hwnd: number;
  title: string;
  process_name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  is_foreground: boolean;
}

export interface OsBridgeUiaNode {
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

export interface OsBridgeUiaSnapshot {
  ok: boolean;
  window_hwnd: number;
  window_title: string;
  process_name: string;
  elements: OsBridgeUiaNode[];
  captured_ms: number;
  error: string | null;
}

export interface OsBridgeBackgroundResult {
  ok: boolean;
  mode: string;
  action: string;
  target: string;
  window_title: string;
  fallback_rect: { x: number; y: number; width: number; height: number } | null;
  message: string;
}

export interface OsBridgeBackgroundRawResult {
  ok: boolean;
  mode: string;
  action: string;
  hwnd: number;
  needs_drive_mode: boolean;
  message: string;
}

export interface OsBridgeWindowCaptureResult {
  ok: boolean;
  backend: string;
  hwnd: number;
  window_x: number;
  window_y: number;
  window_width: number;
  window_height: number;
  width: number;
  height: number;
  hash: string;
  mime_type: string;
  base64: string | null;
  byte_size: number;
  capture_ms: number;
  error: string | null;
}

export interface OsBridgeDriveResult {
  ok: boolean;
  action: string;
  aborted_by_user: boolean;
  emergency_stopped: boolean;
  message: string;
}

export type OsBridgeBatchOp =
  | {
      op: "click";
      x: number;
      y: number;
      normalized?: boolean;
      button?: "left" | "right" | "double";
      label?: string;
    }
  | {
      op: "drag";
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      normalized?: boolean;
      label?: string;
    }
  | { op: "hotkey"; combo: string }
  | { op: "type"; text: string }
  | { op: "paste"; text: string; press_enter?: boolean }
  | { op: "scroll"; delta_y: number }
  | { op: "sleep"; ms: number };

export interface OsBridgeBatchResult {
  ok: boolean;
  executed: number;
  total: number;
  aborted_by_user: boolean;
  emergency_stopped: boolean;
  results: OsBridgeDriveResult[];
  message: string;
}

export interface OsBridgeCaptureResult {
  ok: boolean;
  backend: string;
  changed: boolean;
  hash: string;
  width: number;
  height: number;
  screen_width: number;
  screen_height: number;
  origin_x?: number;
  origin_y?: number;
  mime_type: string;
  base64: string | null;
  byte_size: number;
  capture_ms: number;
  error: string | null;
}

async function requestOsBridge<T>(
  path: string,
  method: "GET" | "POST",
  body?: Record<string, unknown>,
  timeoutMs = 5000
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${getOsBridgeBase()}${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function getOsBridgeHealth(): Promise<OsBridgeHealth | null> {
  return requestOsBridge<OsBridgeHealth>("/health", "GET", undefined, 1200);
}

export async function launchOsAppViaBridge(
  app: string,
  arg?: string
): Promise<OsBridgeLaunchResult | null> {
  return requestOsBridge<OsBridgeLaunchResult>("/launch", "POST", { app, arg });
}

export async function launchChromeWithExtensionViaBridge(opts?: {
  extensionDir?: string;
  url?: string;
}): Promise<OsBridgeLaunchResult | null> {
  return requestOsBridge<OsBridgeLaunchResult>("/launch-chrome", "POST", {
    extensionDir: opts?.extensionDir,
    url: opts?.url,
  });
}

export async function listOsWindowsViaBridge(): Promise<OsBridgeWindowInfo[]> {
  const data = await requestOsBridge<{ windows?: OsBridgeWindowInfo[] }>(
    "/windows",
    "GET"
  );
  return data?.windows ?? [];
}

export async function getActiveOsWindowViaBridge(): Promise<OsBridgeWindowInfo | null> {
  const data = await requestOsBridge<{
    activeWindow?: OsBridgeWindowInfo | null;
    windows?: OsBridgeWindowInfo[];
  }>("/windows", "GET", undefined, 800);
  return data?.activeWindow ?? data?.windows?.[0] ?? null;
}

export async function focusOsWindowViaBridge(opts: {
  hwnd?: number;
  title?: string;
}): Promise<boolean> {
  const res = await requestOsBridge<{ ok?: boolean }>("/focus", "POST", opts);
  return Boolean(res?.ok);
}

export async function windowActionOsViaBridge(opts: {
  action: "minimize" | "maximize" | "restore";
  hwnd?: number;
  title?: string;
}): Promise<{ ok: boolean; window?: OsBridgeWindowInfo; error?: string } | null> {
  return requestOsBridge<{ ok: boolean; window?: OsBridgeWindowInfo; error?: string }>(
    "/window/action",
    "POST",
    opts
  );
}

export async function readOsUiaTreeViaBridge(opts?: {
  hwnd?: number;
  title?: string;
  maxElements?: number;
}): Promise<OsBridgeUiaSnapshot | null> {
  return requestOsBridge<OsBridgeUiaSnapshot>("/uia/tree", "POST", {
    hwnd: opts?.hwnd,
    title: opts?.title,
    maxElements: opts?.maxElements ?? 90,
  });
}

export async function backgroundClickOsViaBridge(opts: {
  target: string;
  hwnd?: number;
  title?: string;
}): Promise<OsBridgeBackgroundResult | null> {
  return requestOsBridge<OsBridgeBackgroundResult>("/uia/click", "POST", opts);
}

export async function backgroundTypeOsViaBridge(opts: {
  target: string;
  text: string;
  hwnd?: number;
  title?: string;
}): Promise<OsBridgeBackgroundResult | null> {
  return requestOsBridge<OsBridgeBackgroundResult>("/uia/type", "POST", opts);
}

export async function backgroundFocusUiaOsViaBridge(opts: {
  target: string;
  hwnd?: number;
  title?: string;
}): Promise<OsBridgeBackgroundResult | null> {
  return requestOsBridge<OsBridgeBackgroundResult>("/uia/focus", "POST", opts);
}

export async function backgroundPointClickOsViaBridge(opts: {
  hwnd: number;
  x: number;
  y: number;
  normalized?: boolean;
  button?: "left" | "right" | "double";
}): Promise<OsBridgeBackgroundRawResult | null> {
  return requestOsBridge<OsBridgeBackgroundRawResult>("/bg/click", "POST", opts);
}

export async function backgroundScrollOsViaBridge(opts: {
  hwnd: number;
  x?: number;
  y?: number;
  normalized?: boolean;
  deltaY: number;
}): Promise<OsBridgeBackgroundRawResult | null> {
  return requestOsBridge<OsBridgeBackgroundRawResult>("/bg/scroll", "POST", opts);
}

export async function backgroundTypeRawOsViaBridge(opts: {
  hwnd: number;
  text: string;
  pressEnter?: boolean;
}): Promise<OsBridgeBackgroundRawResult | null> {
  return requestOsBridge<OsBridgeBackgroundRawResult>("/bg/type", "POST", opts);
}

export async function backgroundKeyOsViaBridge(opts: {
  hwnd: number;
  key: string;
}): Promise<OsBridgeBackgroundRawResult | null> {
  return requestOsBridge<OsBridgeBackgroundRawResult>("/bg/key", "POST", opts);
}

export async function captureWindowOsViaBridge(opts: {
  hwnd: number;
  maxWidth?: number;
}): Promise<OsBridgeWindowCaptureResult | null> {
  return requestOsBridge<OsBridgeWindowCaptureResult>("/capture/window", "POST", {
    hwnd: opts.hwnd,
    maxWidth: opts.maxWidth ?? 960,
  });
}

export async function driveClickOsViaBridge(opts: {
  x: number;
  y: number;
  normalized?: boolean;
  button?: "left" | "right" | "double" | "triple" | "middle";
  click?: boolean;
  label?: string;
  targetHwnd?: number;
  targetTitle?: string;
}): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/click", "POST", opts);
}

export async function driveMoveOsViaBridge(opts: {
  x: number;
  y: number;
  normalized?: boolean;
  label?: string;
  targetHwnd?: number;
  targetTitle?: string;
}): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/move", "POST", opts);
}

export async function driveMouseDownOsViaBridge(opts: {
  x: number;
  y: number;
  normalized?: boolean;
  button?: "left" | "right" | "middle";
  label?: string;
  targetHwnd?: number;
  targetTitle?: string;
}): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/mouse-down", "POST", opts);
}

export async function driveMouseUpOsViaBridge(opts: {
  x: number;
  y: number;
  normalized?: boolean;
  button?: "left" | "right" | "middle";
  label?: string;
  targetHwnd?: number;
  targetTitle?: string;
}): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/mouse-up", "POST", opts);
}

export async function driveKeyDownOsViaBridge(
  key: string,
  target?: { targetHwnd?: number; targetTitle?: string }
): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/key-down", "POST", {
    key,
    ...target,
  });
}

export async function driveKeyUpOsViaBridge(
  key: string,
  target?: { targetHwnd?: number; targetTitle?: string }
): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/key-up", "POST", {
    key,
    ...target,
  });
}

export async function resumeOsEngineViaBridge(): Promise<void> {
  await requestOsBridge("/resume", "POST", {});
}

export async function driveTypeOsViaBridge(
  text: string,
  target?: { targetHwnd?: number; targetTitle?: string }
): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/type", "POST", {
    text,
    ...target,
  });
}

export async function driveHotkeyOsViaBridge(
  combo: string,
  target?: { targetHwnd?: number; targetTitle?: string }
): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/hotkey", "POST", {
    combo,
    ...target,
  });
}

export async function driveScrollOsViaBridge(
  deltaY: number,
  target?: { targetHwnd?: number; targetTitle?: string }
): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/scroll", "POST", {
    deltaY,
    ...target,
  });
}

export async function driveScrollAtOsViaBridge(opts: {
  x?: number;
  y?: number;
  normalized?: boolean;
  direction: "up" | "down" | "left" | "right";
  magnitude?: number;
  targetHwnd?: number;
  targetTitle?: string;
}): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/scroll", "POST", {
    ...opts,
    normalized: opts.normalized ?? true,
    magnitude: opts.magnitude ?? 5,
  });
}

export async function drivePasteOsViaBridge(
  text: string,
  opts?: {
    pressEnter?: boolean;
    restoreClipboard?: boolean;
    targetHwnd?: number;
    targetTitle?: string;
  }
): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/paste", "POST", {
    text,
    pressEnter: opts?.pressEnter ?? false,
    restoreClipboard: opts?.restoreClipboard ?? true,
    targetHwnd: opts?.targetHwnd,
    targetTitle: opts?.targetTitle,
  });
}

export async function driveDragOsViaBridge(opts: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  normalized?: boolean;
  label?: string;
  targetHwnd?: number;
  targetTitle?: string;
}): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/drag", "POST", opts);
}

export async function driveBatchOsViaBridge(
  actions: OsBridgeBatchOp[],
  target?: { targetHwnd?: number; targetTitle?: string }
): Promise<OsBridgeBatchResult | null> {
  return requestOsBridge<OsBridgeBatchResult>(
    "/drive/batch",
    "POST",
    {
      actions,
      ...target,
    },
    8000
  );
}

export async function captureOsScreenViaBridge(opts?: {
  maxWidth?: number;
  force?: boolean;
  quality?: number;
  format?: "jpeg" | "png";
}): Promise<OsBridgeCaptureResult | null> {
  return requestOsBridge<OsBridgeCaptureResult>("/capture", "POST", {
    maxWidth: opts?.maxWidth ?? 1440,
    force: opts?.force ?? false,
    ...(typeof opts?.quality === "number" ? { quality: opts.quality } : {}),
    ...(opts?.format ? { format: opts.format } : {}),
  });
}

export async function captureOsZoomViaBridge(opts: {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
  maxWidth?: number;
}): Promise<OsBridgeCaptureResult | null> {
  return requestOsBridge<OsBridgeCaptureResult>("/capture/zoom", "POST", {
    ymin: opts.ymin,
    xmin: opts.xmin,
    ymax: opts.ymax,
    xmax: opts.xmax,
    maxWidth: opts.maxWidth ?? 1024,
  });
}

export async function setOverlayCaptureVisibilityViaBridge(
  excluded: boolean
): Promise<{ ok: boolean; excludedFromCapture: boolean } | null> {
  return requestOsBridge<{ ok: boolean; excludedFromCapture: boolean }>(
    "/overlay/capture-visibility",
    "POST",
    { excluded }
  );
}

export async function drawOverlayOsViaBridge(
  payload: Record<string, unknown>
): Promise<{ ok: boolean; error?: string } | null> {
  return requestOsBridge<{ ok: boolean; error?: string }>(
    "/overlay/draw",
    "POST",
    payload,
    2000
  );
}

export async function stopOsEngineViaBridge(): Promise<void> {
  await requestOsBridge("/stop", "POST", {});
}
