/**
 * Server-side Node client for Rico's local Rust Whole-PC OS Engine loopback bridge
 * (`http://127.0.0.1:3011` + persistent WebSocket `ws://127.0.0.1:3011/ws`).
 *
 * Task 10A upgrade:
 * - Uses a persistent multiplexed loopback WebSocket (`ws://127.0.0.1:3011/ws`) by default
 *   to eliminate per-call `Connection: close` TCP handshakes and keep the continuous 1024px
 *   JPEG DXGI frame ring warm, with transparent automatic fallback to HTTP REST.
 * - Exposes the continuous 1024px JPEG frame ring (`/capture/ring`), 6 ms 48×48px pre-click
 *   ROI guard (`/capture/roi` + guarded `/drive/click`), and native change-gated UI settle
 *   (`/capture/settle`, replacing hardcoded `sleep(120..800)` padding).
 */

function getOsBridgeBase(): string {
  return process.env.RICO_OS_BRIDGE_URL || "http://127.0.0.1:3011";
}

function toOsBridgeWsUrl(httpBase: string): string {
  const clean = httpBase.replace(/\/+$/, "");
  if (clean.startsWith("https://")) return `wss://${clean.slice(8)}/ws`;
  if (clean.startsWith("http://")) return `ws://${clean.slice(7)}/ws`;
  return `ws://${clean}/ws`;
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
}

export interface OsBridgeFrameRingStats {
  active: boolean;
  seq: number;
  ring_size: number;
  capacity: number;
  last_hash: string;
  width: number;
  height: number;
  age_ms: number;
}

export interface OsBridgeHealth {
  ok: boolean;
  os: string;
  port: number;
  wsUrl?: string;
  cursorSpeed: "deliberate" | "balanced" | "fast" | "turbo";
  emergencyStopped: boolean;
  userTookOver: boolean;
  overlayExcludedFromCapture?: boolean;
  frameRing?: OsBridgeFrameRingStats;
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
  wrong_window?: boolean;
  stale_roi?: boolean;
  roi_diff_pct?: number;
  roi_hash?: string;
  expected_roi_hash?: string | null;
  roi_check_ms?: number;
  message: string;
}

export interface OsBridgeDriveTargetGuard {
  targetHwnd?: number;
  targetTitle?: string;
  strictTarget?: boolean;
  forbiddenProcesses?: string[];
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
  seq?: number;
  age_ms?: number;
  error: string | null;
}

export interface OsBridgeRoiResult {
  ok: boolean;
  x: number;
  y: number;
  box_size: number;
  roi_hash: string;
  frame_hash: string;
  seq: number;
  stale: boolean;
  diff_pct: number;
  expected_roi_hash: string | null;
  capture_ms: number;
  error: string | null;
}

export interface OsBridgeSettleResult {
  ok: boolean;
  settled: boolean;
  changed: boolean;
  hash: string;
  seq: number;
  waited_ms: number;
}

// --- Persistent Loopback WebSocket Transport Pool (Task 10A) ---

interface PendingWsRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class PersistentOsBridgeSocket {
  private readonly wsUrl: string;
  private ws: WebSocket | null = null;
  private connectPromise: Promise<boolean> | null = null;
  private unsupportedUntil = 0;
  private nextId = 1;
  private pending = new Map<string, PendingWsRpc>();

  constructor(httpBase: string) {
    this.wsUrl = toOsBridgeWsUrl(httpBase);
  }

  public isOpen(): boolean {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  public isInCooldown(): boolean {
    return Date.now() < this.unsupportedUntil;
  }

  public async connect(timeoutMs = 180): Promise<boolean> {
    if (this.isOpen()) return true;
    if (process.env.RICO_OS_BRIDGE_WS === "0") return false;
    if (typeof globalThis.WebSocket !== "function") return false;
    if (this.isInCooldown()) return false;
    if (this.connectPromise) return this.connectPromise;

    this.connectPromise = new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(handshakeTimer);
        this.connectPromise = null;
        if (!ok) {
          // Back off briefly if bridge is offline or plain HTTP mock server
          this.unsupportedUntil = Date.now() + 8000;
        }
        resolve(ok);
      };

      const handshakeTimer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        done(false);
      }, timeoutMs);
      unrefTimer(handshakeTimer);

      let ws: WebSocket;
      try {
        ws = new WebSocket(this.wsUrl);
      } catch {
        done(false);
        return;
      }

      ws.addEventListener("open", () => {
        if (settled) {
          try {
            ws.close();
          } catch {
            // ignore
          }
          return;
        }
        this.ws = ws;
        this.unsupportedUntil = 0;
        done(true);
      });

      ws.addEventListener("message", (event) => {
        const raw = typeof event.data === "string" ? event.data : "";
        if (!raw) return;
        let msg: { id?: string; ok?: boolean; status?: number; data?: unknown };
        try {
          msg = JSON.parse(raw) as { id?: string; ok?: boolean; status?: number; data?: unknown };
        } catch {
          return;
        }
        if (!msg.id) return;
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok === false && typeof msg.status === "number" && msg.status >= 400) {
          entry.resolve(null);
        } else {
          entry.resolve(msg.data ?? null);
        }
      });

      ws.addEventListener("error", () => {
        if (!settled) {
          done(false);
        }
      });

      ws.addEventListener("close", () => {
        if (this.ws === ws) {
          this.ws = null;
        }
        Array.from(this.pending.entries()).forEach(([id, entry]) => {
          clearTimeout(entry.timer);
          entry.reject(new Error("OS bridge WebSocket closed"));
          this.pending.delete(id);
        });
        if (!settled) {
          done(false);
        }
      });
    });

    return this.connectPromise;
  }

  public async request<T>(
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
    timeoutMs = 5000
  ): Promise<T | null> {
    if (!this.isOpen()) {
      const ok = await this.connect(160);
      if (!ok || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return null;
      }
    }

    const id = `r${this.nextId++}`;
    return await new Promise<T | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`OS bridge WS RPC timeout (${method} ${path})`));
      }, timeoutMs);
      unrefTimer(timer);

      this.pending.set(id, {
        resolve: (val) => resolve(val as T | null),
        reject,
        timer,
      });

      try {
        this.ws!.send(
          JSON.stringify({
            id,
            method,
            path,
            body: body ?? {},
          })
        );
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public close(): void {
    const ws = this.ws;
    this.ws = null;
    this.connectPromise = null;
    Array.from(this.pending.entries()).forEach(([id, entry]) => {
      clearTimeout(entry.timer);
      entry.reject(new Error("OS bridge WebSocket closed"));
      this.pending.delete(id);
    });
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
  }
}

const globalWsPool = globalThis as unknown as {
  __ricoOsBridgeWsPool?: Map<string, PersistentOsBridgeSocket>;
};

function getWsPool(): Map<string, PersistentOsBridgeSocket> {
  if (!globalWsPool.__ricoOsBridgeWsPool) {
    globalWsPool.__ricoOsBridgeWsPool = new Map();
  }
  return globalWsPool.__ricoOsBridgeWsPool;
}

function getPersistentSocketForCurrentBase(): PersistentOsBridgeSocket {
  const base = getOsBridgeBase();
  const pool = getWsPool();
  let sock = pool.get(base);
  if (!sock) {
    sock = new PersistentOsBridgeSocket(base);
    pool.set(base, sock);
  }
  return sock;
}

export async function ensureOsBridgeWsConnected(timeoutMs = 250): Promise<boolean> {
  return getPersistentSocketForCurrentBase().connect(timeoutMs);
}

export function isOsBridgeWsConnected(): boolean {
  return getPersistentSocketForCurrentBase().isOpen();
}

export function getOsBridgeTransportMode(): "websocket" | "http" {
  return isOsBridgeWsConnected() ? "websocket" : "http";
}

export function closeOsBridgeWs(): void {
  const pool = getWsPool();
  Array.from(pool.values()).forEach((sock) => {
    sock.close();
  });
  pool.clear();
}

async function requestOsBridgeHttp<T>(
  path: string,
  method: "GET" | "POST",
  body?: Record<string, unknown>,
  timeoutMs = 5000
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  unrefTimer(timer);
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

function shouldAutoConnectWs(httpBase: string): boolean {
  if (process.env.RICO_OS_BRIDGE_WS === "0") return false;
  if (process.env.RICO_OS_BRIDGE_WS === "1") return true;
  // Auto-upgrade to persistent WS on Rico's standard loopback OS bridge (port 3011).
  // Ephemeral test mock servers can opt in explicitly via `ensureOsBridgeWsConnected()`
  // or `RICO_OS_BRIDGE_WS=1`, keeping legacy HTTP-only mock tests 100% deterministic.
  return /^https?:\/\/(?:127\.0\.0\.1|localhost):3011(?:\/|$)/i.test(httpBase.trim());
}

async function requestOsBridge<T>(
  path: string,
  method: "GET" | "POST",
  body?: Record<string, unknown>,
  timeoutMs = 5000
): Promise<T | null> {
  const base = getOsBridgeBase();
  const sock = getPersistentSocketForCurrentBase();
  const canUseWs =
    process.env.RICO_OS_BRIDGE_WS !== "0" &&
    (sock.isOpen() || (shouldAutoConnectWs(base) && !sock.isInCooldown()));
  if (canUseWs) {
    try {
      const wsResult = await sock.request<T>(method, path, body, timeoutMs);
      if (wsResult !== null) {
        return wsResult;
      }
      // If WS is open and returned explicit null (e.g. 400/404), don't duplicate via HTTP
      if (sock.isOpen()) {
        return null;
      }
    } catch {
      // Fall through cleanly to HTTP REST
    }
  }
  return requestOsBridgeHttp<T>(path, method, body, timeoutMs);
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
  button?: "left" | "right" | "double" | "triple";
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
    maxWidth: opts.maxWidth ?? 1024,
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
  strictTarget?: boolean;
  forbiddenProcesses?: string[];
  /** Task 10A: Optional 6 ms 48×48px Pre-Click ROI Guard referencing the frame ring seq */
  sourceFrameSeq?: number;
  /** Task 10A: Optional explicit 48×48px ROI hash to verify before clicking */
  expectedRoiHash?: string;
  roiBoxSize?: number;
  roiMaxDiffPct?: number;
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
  target?: OsBridgeDriveTargetGuard
): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/type", "POST", {
    text,
    ...target,
  });
}

export async function driveHotkeyOsViaBridge(
  combo: string,
  target?: OsBridgeDriveTargetGuard
): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/hotkey", "POST", {
    combo,
    ...target,
  });
}

export async function driveScrollOsViaBridge(
  deltaY: number,
  target?: OsBridgeDriveTargetGuard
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
  strictTarget?: boolean;
  forbiddenProcesses?: string[];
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
    strictTarget?: boolean;
    forbiddenProcesses?: string[];
  }
): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/paste", "POST", {
    text,
    pressEnter: opts?.pressEnter ?? false,
    restoreClipboard: opts?.restoreClipboard ?? true,
    targetHwnd: opts?.targetHwnd,
    targetTitle: opts?.targetTitle,
    strictTarget: opts?.strictTarget,
    forbiddenProcesses: opts?.forbiddenProcesses,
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
  strictTarget?: boolean;
  forbiddenProcesses?: string[];
}): Promise<OsBridgeDriveResult | null> {
  return requestOsBridge<OsBridgeDriveResult>("/drive/drag", "POST", opts);
}

export async function driveBatchOsViaBridge(
  actions: OsBridgeBatchOp[],
  target?: OsBridgeDriveTargetGuard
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

/**
 * Task 10A: Reads the latest 1024px JPEG frame directly from the continuous DXGI frame ring
 * (0 ms when steady, ~10–21 ms on fresh GPU paint; returns monotonic `seq` for pre-click ROI guard).
 */
export async function captureOsRingScreenViaBridge(opts?: {
  maxWidth?: number;
  force?: boolean;
  quality?: number;
}): Promise<OsBridgeCaptureResult | null> {
  return requestOsBridge<OsBridgeCaptureResult>("/capture/ring", "POST", {
    maxWidth: opts?.maxWidth ?? 1024,
    force: opts?.force ?? true,
    ...(typeof opts?.quality === "number" ? { quality: opts.quality } : {}),
  });
}

/**
 * Task 10A: 6 ms 48×48px Pre-Click ROI Guard — verifies the 48×48px region under `(x, y)`
 * has not shifted since `sourceFrameSeq` (or `expectedRoiHash`) before clicking.
 */
export async function checkOsPreClickRoiViaBridge(opts: {
  x: number;
  y: number;
  normalized?: boolean;
  boxSize?: number;
  sourceFrameSeq?: number;
  expectedRoiHash?: string;
  maxDiffPct?: number;
}): Promise<OsBridgeRoiResult | null> {
  return requestOsBridge<OsBridgeRoiResult>("/capture/roi", "POST", {
    x: opts.x,
    y: opts.y,
    normalized: opts.normalized ?? true,
    boxSize: opts.boxSize ?? 48,
    ...(typeof opts.sourceFrameSeq === "number" ? { sourceFrameSeq: opts.sourceFrameSeq } : {}),
    ...(opts.expectedRoiHash ? { expectedRoiHash: opts.expectedRoiHash } : {}),
    ...(typeof opts.maxDiffPct === "number" ? { maxDiffPct: opts.maxDiffPct } : {}),
  });
}

/**
 * Task 10A: Native Rust change-gated UI settle (replaces hardcoded `sleep(120..800)` delays).
 * Polls DXGI at 15 ms intervals with zero image encoding and returns immediately once the screen
 * changes from `prevHash` and remains settled for `settleMs` (default 40 ms).
 */
export async function waitForOsSettleViaBridge(opts?: {
  prevHash?: string;
  minWaitMs?: number;
  maxWaitMs?: number;
  settleMs?: number;
}): Promise<OsBridgeSettleResult | null> {
  const maxWait = opts?.maxWaitMs ?? 320;
  return requestOsBridge<OsBridgeSettleResult>(
    "/capture/settle",
    "POST",
    {
      ...(opts?.prevHash ? { prevHash: opts.prevHash } : {}),
      minWaitMs: opts?.minWaitMs ?? 20,
      maxWaitMs: maxWait,
      settleMs: opts?.settleMs ?? 40,
    },
    Math.max(1500, maxWait + 1200)
  );
}

export async function setOsFrameRingActiveViaBridge(
  active: boolean
): Promise<{ ok: boolean; frameRing: OsBridgeFrameRingStats } | null> {
  return requestOsBridge<{ ok: boolean; frameRing: OsBridgeFrameRingStats }>(
    "/ring/control",
    "POST",
    { active }
  );
}

export async function getOsFrameRingStatsViaBridge(): Promise<{
  ok: boolean;
  frameRing: OsBridgeFrameRingStats;
} | null> {
  return requestOsBridge<{ ok: boolean; frameRing: OsBridgeFrameRingStats }>(
    "/ring/stats",
    "GET"
  );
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
    maxWidth: opts.maxWidth ?? 1440,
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
