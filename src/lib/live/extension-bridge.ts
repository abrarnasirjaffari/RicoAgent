import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import type {
  BrowserControlState,
  ChromeTabInfo,
  CoreToExtensionMessage,
  ExtensionToCoreMessage,
  SemanticDomSnapshot,
} from "@rico/protocol";
import { launchChromeWithExtensionViaBridge } from "./os-bridge-client";

const EXTENSION_BRIDGE_HOST = "127.0.0.1";
const EXTENSION_BRIDGE_PORT = 3010;
const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

interface PendingRequest<T> {
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Encodes a UTF-8 string into an RFC 6455 unmasked server-to-client WebSocket text frame.
 */
function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function encodeWsText(text: string): Buffer {
  return encodeWsFrame(0x1, Buffer.from(text, "utf8"));
}

/**
 * Pure-Node localhost WebSocket bridge on `ws://127.0.0.1:3010/ws/extension`.
 * Zero external dependencies — connects directly to Rico's Chromium Manifest V3
 * Extension so Rico can drive the user's REAL already-logged-in Chrome browser.
 */
class ChromeExtensionBridge {
  private server: Server | null = null;
  private startPromise: Promise<boolean> | null = null;
  private socket: Duplex | null = null;
  private rxBuffer: Buffer = Buffer.alloc(0);
  private fragmentedOpcode: number | null = null;
  private fragmentedChunks: Buffer[] = [];

  private connected = false;
  private extensionVersion: string | null = null;
  private lastSeenAt: number | null = null;
  private activeTabId: number | null = null;
  private lastAutoPairAttemptAt = 0;
  private pending = new Map<string, PendingRequest<ExtensionToCoreMessage>>();
  private connectionListeners = new Set<(connected: boolean) => void>();

  public onUserTakeover?: (tabId: number, trigger: string) => void;
  public onHandBack?: (tabId: number) => void;
  public onEmergencyKill?: (trigger: string) => void;

  public subscribeConnection(cb: (connected: boolean) => void): () => void {
    this.connectionListeners.add(cb);
    return () => {
      this.connectionListeners.delete(cb);
    };
  }

  private notifyConnection(next: boolean): void {
    this.connectionListeners.forEach((cb) => {
      try {
        cb(next);
      } catch {
        // ignore listener error
      }
    });
  }

  public async ensureStarted(): Promise<boolean> {
    if (this.server) return true;
    if (this.startPromise) return this.startPromise;

    this.startPromise = new Promise<boolean>((resolve) => {
      const srv = createServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            service: "rico-extension-bridge",
            connected: this.connected,
            extensionVersion: this.extensionVersion,
          })
        );
      });

      srv.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        const urlPath = req.url || "";
        if (!urlPath.startsWith("/ws/extension")) {
          socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
          socket.destroy();
          return;
        }

        const key = req.headers["sec-websocket-key"];
        if (typeof key !== "string" || !key) {
          socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
          socket.destroy();
          return;
        }

        const accept = createHash("sha1")
          .update(key + WS_MAGIC_GUID)
          .digest("base64");

        socket.write(
          [
            "HTTP/1.1 101 Switching Protocols",
            "Upgrade: websocket",
            "Connection: Upgrade",
            `Sec-WebSocket-Accept: ${accept}`,
            "\r\n",
          ].join("\r\n")
        );

        this.attachClientSocket(socket, head);
      });

      srv.on("error", () => {
        // Port already bound by another local Rico process — non-fatal
        this.startPromise = null;
        resolve(false);
      });

      srv.listen(EXTENSION_BRIDGE_PORT, EXTENSION_BRIDGE_HOST, () => {
        srv.unref();
        this.server = srv;
        this.startPromise = null;
        resolve(true);
      });
    });

    return this.startPromise;
  }

  /**
   * Task 10C: Always-On Chrome Extension Auto-Pairing.
   * - Guarantees `ws://127.0.0.1:3010/ws/extension` is listening.
   * - If already connected, returns immediately in < 1 ms.
   * - When `autoLaunchChrome` is true (and cooldown elapsed), launches real Chrome
   *   with `--load-extension=<extension/dist>` via the local Rust OS bridge and waits
   *   briefly for the extension handshake so the user never has to manually pair!
   */
  public async ensureAutoPaired(opts?: {
    autoLaunchChrome?: boolean;
    url?: string;
    waitForConnectMs?: number;
    force?: boolean;
  }): Promise<{ started: boolean; connected: boolean; launchedChrome: boolean; message: string }> {
    const started = await this.ensureStarted();
    if (this.isConnected()) {
      return {
        started: true,
        connected: true,
        launchedChrome: false,
        message: "Chrome Extension is paired and connected.",
      };
    }

    const shouldLaunch =
      Boolean(opts?.autoLaunchChrome) && process.env.RICO_AUTO_PAIR_CHROME !== "0";
    if (!shouldLaunch) {
      return {
        started,
        connected: this.isConnected(),
        launchedChrome: false,
        message: started
          ? "Extension WebSocket bridge listening on ws://127.0.0.1:3010/ws/extension."
          : "Extension bridge port busy.",
      };
    }

    const now = Date.now();
    const cooldownMs = 60_000;
    if (!opts?.force && now - this.lastAutoPairAttemptAt < cooldownMs) {
      return {
        started,
        connected: this.isConnected(),
        launchedChrome: false,
        message: "Auto-pair recently attempted; waiting for Chrome Extension to connect.",
      };
    }
    this.lastAutoPairAttemptAt = now;

    const extDistDir = path.join(process.cwd(), "extension", "dist");
    const extensionDir = existsSync(extDistDir) ? extDistDir : undefined;

    let launchedChrome = false;
    try {
      const launchRes = await launchChromeWithExtensionViaBridge({
        extensionDir,
        url: opts?.url,
      });
      launchedChrome = Boolean(launchRes?.ok);
    } catch {
      launchedChrome = false;
    }

    const waitMs = Math.max(0, Math.min(8000, opts?.waitForConnectMs ?? 2400));
    if (launchedChrome && waitMs > 0 && !this.isConnected()) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          unsub();
          resolve();
        }, waitMs);
        if (typeof timer === "object" && timer !== null && "unref" in timer) {
          (timer as { unref?: () => void }).unref?.();
        }
        const unsub = this.subscribeConnection((isConn) => {
          if (isConn) {
            clearTimeout(timer);
            unsub();
            resolve();
          }
        });
      });
    }

    return {
      started,
      connected: this.isConnected(),
      launchedChrome,
      message: this.isConnected()
        ? "Auto-paired your real Chrome Extension!"
        : launchedChrome
          ? "Launched real Chrome with Rico Extension — waiting for handshake."
          : "Extension bridge listening; open Chrome with Rico Extension to pair.",
    };
  }

  private attachClientSocket(socket: Duplex, head: Buffer): void {
    if (this.socket && this.socket !== socket) {
      try {
        this.socket.destroy();
      } catch {
        // ignore
      }
    }

    this.socket = socket;
    this.rxBuffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
    this.fragmentedOpcode = null;
    this.fragmentedChunks = [];
    this.connected = true;
    this.lastSeenAt = Date.now();
    this.notifyConnection(true);

    socket.on("data", (chunk: Buffer) => {
      this.rxBuffer = Buffer.concat([this.rxBuffer, chunk]);
      this.drainFrames();
    });

    const cleanup = () => {
      if (this.socket === socket) {
        this.socket = null;
        this.connected = false;
        this.notifyConnection(false);
        this.rejectAllPending(new Error("Chrome Extension disconnected"));
      }
    };

    socket.on("close", cleanup);
    socket.on("error", cleanup);

    if (this.rxBuffer.length > 0) {
      this.drainFrames();
    }
  }

  private drainFrames(): void {
    while (this.rxBuffer.length >= 2) {
      const b0 = this.rxBuffer[0];
      const b1 = this.rxBuffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.rxBuffer.length < 4) return;
        payloadLen = this.rxBuffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.rxBuffer.length < 10) return;
        payloadLen = Number(this.rxBuffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (this.rxBuffer.length < offset + maskLen + payloadLen) {
        return; // wait for more TCP bytes
      }

      const maskKey = masked
        ? this.rxBuffer.subarray(offset, offset + 4)
        : null;
      offset += maskLen;

      const payload = Buffer.from(
        this.rxBuffer.subarray(offset, offset + payloadLen)
      );
      this.rxBuffer = this.rxBuffer.subarray(offset + payloadLen);

      if (maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i & 3];
        }
      }

      // Control frames
      if (opcode === 0x8) {
        // Close
        this.socket?.end(encodeWsFrame(0x8, Buffer.alloc(0)));
        this.connected = false;
        return;
      }
      if (opcode === 0x9) {
        // Ping -> Pong
        this.socket?.write(encodeWsFrame(0xa, payload));
        continue;
      }
      if (opcode === 0xa) {
        // Pong
        this.lastSeenAt = Date.now();
        continue;
      }

      // Data frames (support fragmentation for large screenshots)
      if (opcode !== 0x0) {
        this.fragmentedOpcode = opcode;
        this.fragmentedChunks = [payload];
      } else {
        this.fragmentedChunks.push(payload);
      }

      if (fin && this.fragmentedOpcode === 0x1) {
        const fullText = Buffer.concat(this.fragmentedChunks).toString("utf8");
        this.fragmentedOpcode = null;
        this.fragmentedChunks = [];
        this.handleExtensionMessage(fullText);
      }
    }
  }

  private handleExtensionMessage(raw: string): void {
    this.lastSeenAt = Date.now();
    let msg: ExtensionToCoreMessage;
    try {
      msg = JSON.parse(raw) as ExtensionToCoreMessage;
    } catch {
      return;
    }

    if (msg.type === "hello") {
      this.extensionVersion = msg.extensionVersion;
      this.send({ type: "auth_ok", sessionId: `ext-${Date.now()}` });
      return;
    }

    if (msg.type === "user_takeover") {
      this.onUserTakeover?.(msg.tabId, msg.trigger);
      return;
    }

    if (msg.type === "hand_back_to_rico") {
      this.onHandBack?.(msg.tabId);
      return;
    }

    if (msg.type === "emergency_kill_switch") {
      this.onEmergencyKill?.(msg.trigger);
      return;
    }

    if ("requestId" in msg && typeof msg.requestId === "string") {
      const pending = this.pending.get(msg.requestId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(msg.requestId);
        pending.resolve(msg);
      }
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [, p] of Array.from(this.pending.entries())) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  public isConnected(): boolean {
    return this.connected && Boolean(this.socket && !this.socket.destroyed);
  }

  public getStatus() {
    return {
      connected: this.isConnected(),
      wsUrl: `ws://${EXTENSION_BRIDGE_HOST}:${EXTENSION_BRIDGE_PORT}/ws/extension`,
      extensionVersion: this.extensionVersion,
      activeTabId: this.activeTabId,
      lastSeenAt: this.lastSeenAt,
    };
  }

  public send(msg: CoreToExtensionMessage): boolean {
    if (!this.isConnected() || !this.socket) return false;
    try {
      this.socket.write(encodeWsText(JSON.stringify(msg)));
      return true;
    } catch {
      this.connected = false;
      return false;
    }
  }

  private request<T extends ExtensionToCoreMessage>(
    msg: CoreToExtensionMessage & { requestId: string },
    timeoutMs = 10000
  ): Promise<T> {
    if (!this.isConnected()) {
      return Promise.reject(new Error("Chrome Extension is not connected."));
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(msg.requestId);
        reject(new Error(`Extension request ${msg.type} timed out`));
      }, timeoutMs);

      this.pending.set(msg.requestId, {
        resolve: resolve as (v: ExtensionToCoreMessage) => void,
        reject,
        timer,
      });

      if (!this.send(msg)) {
        clearTimeout(timer);
        this.pending.delete(msg.requestId);
        reject(new Error("Failed to send message to Chrome Extension"));
      }
    });
  }

  public async openTab(
    url: string,
    newTab = false,
    opts?: { background?: boolean }
  ): Promise<{
    tabId: number;
    url: string;
    title: string;
    active: boolean;
  }> {
    const background = Boolean(opts?.background);
    const res = await this.request<Extract<ExtensionToCoreMessage, { type: "tab_opened" }>>(
      {
        type: "open_tab",
        requestId: `open-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        url,
        newTab: background ? true : newTab,
        background,
      },
      18000
    );
    if (!res.ok || typeof res.tabId !== "number") {
      throw new Error(res.error || "Failed to open tab in Chrome");
    }
    if (!background) {
      this.activeTabId = res.tabId;
    }
    return {
      tabId: res.tabId,
      url: res.url || url,
      title: res.title || url,
      active: res.active ?? !background,
    };
  }

  public async focusTab(tabId: number): Promise<boolean> {
    try {
      const res = await this.request<Extract<ExtensionToCoreMessage, { type: "tab_focused" }>>(
        {
          type: "focus_tab",
          requestId: `focus-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          tabId,
        },
        4000
      );
      if (res.ok) {
        this.activeTabId = tabId;
      }
      return Boolean(res.ok);
    } catch {
      return false;
    }
  }

  public async closeTab(tabId: number): Promise<boolean> {
    try {
      const res = await this.request<Extract<ExtensionToCoreMessage, { type: "tab_closed" }>>(
        {
          type: "close_tab",
          requestId: `close-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          tabId,
        },
        4000
      );
      if (this.activeTabId === tabId) {
        this.activeTabId = null;
      }
      return Boolean(res.ok);
    } catch {
      return false;
    }
  }

  public async listTabs(): Promise<ChromeTabInfo[]> {
    try {
      const res = await this.request<Extract<ExtensionToCoreMessage, { type: "tabs_list" }>>(
        {
          type: "list_tabs",
          requestId: `tabs-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        },
        4000
      );
      return res.ok ? res.tabs : [];
    } catch {
      return [];
    }
  }

  public async snapshotDom(
    tabId?: number,
    opts?: { background?: boolean }
  ): Promise<SemanticDomSnapshot> {
    const background = Boolean(opts?.background);
    const res = await this.request<Extract<ExtensionToCoreMessage, { type: "dom_snapshot" }>>(
      {
        type: "snapshot_dom",
        requestId: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        tabId: tabId ?? (background ? undefined : this.activeTabId ?? undefined),
        background,
      },
      6000
    );
    if (!background && res.snapshot.tabId > 0) {
      this.activeTabId = res.snapshot.tabId;
    }
    return res.snapshot;
  }

  public async captureTabScreenshot(tabId?: number): Promise<{
    base64: string;
    url: string;
    title: string;
  } | null> {
    try {
      const res = await this.request<Extract<ExtensionToCoreMessage, { type: "tab_screenshot" }>>(
        {
          type: "capture_tab",
          requestId: `cap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          tabId: tabId ?? this.activeTabId ?? undefined,
        },
        5000
      );
      if (!res.ok || !res.base64) return null;
      return {
        base64: res.base64,
        url: res.url || "",
        title: res.title || "",
      };
    } catch {
      return null;
    }
  }

  public async act(
    payload: Omit<Extract<CoreToExtensionMessage, { type: "act" }>, "type" | "requestId">
  ): Promise<{ ok: boolean; summary?: string; error?: string }> {
    const res = await this.request<Extract<ExtensionToCoreMessage, { type: "act_result" }>>(
      {
        type: "act",
        requestId: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        tabId: payload.tabId ?? (payload.background ? undefined : this.activeTabId ?? undefined),
        ...payload,
      },
      8000
    );
    return { ok: res.ok, summary: res.summary, error: res.error };
  }

  public async batchFill(
    batchFills: Array<{ elementRef: string; text: string }>,
    opts?: { tabId?: number; background?: boolean; allowSensitive?: boolean }
  ): Promise<{ ok: boolean; summary?: string; error?: string }> {
    return this.act({
      action: "batch_fill",
      tabId: opts?.tabId,
      background: opts?.background,
      allowSensitive: opts?.allowSensitive,
      batchFills,
    });
  }

  public setControlState(state: BrowserControlState): void {
    this.send({ type: "set_control_state", state });
  }

  public emergencyStop(reason: string): void {
    this.send({ type: "emergency_stop", reason });
  }

  public async shutdown(): Promise<void> {
    this.rejectAllPending(new Error("Bridge shutting down"));
    this.socket?.destroy();
    this.socket = null;
    this.connected = false;
    if (this.server) {
      await new Promise<void>((resolve) => this.server?.close(() => resolve()));
      this.server = null;
    }
  }
}

const globalForBridge = globalThis as unknown as {
  __ricoChromeExtensionBridge?: ChromeExtensionBridge;
};

export function getChromeExtensionBridge(): ChromeExtensionBridge {
  if (!globalForBridge.__ricoChromeExtensionBridge) {
    globalForBridge.__ricoChromeExtensionBridge = new ChromeExtensionBridge();
  }
  return globalForBridge.__ricoChromeExtensionBridge;
}
