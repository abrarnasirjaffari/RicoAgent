import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import type {
  BrowserControlState,
  CoreToExtensionMessage,
  ExtensionToCoreMessage,
  SemanticDomSnapshot,
} from "@rico/protocol";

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
  private socket: Duplex | null = null;
  private rxBuffer: Buffer = Buffer.alloc(0);
  private fragmentedOpcode: number | null = null;
  private fragmentedChunks: Buffer[] = [];

  private connected = false;
  private extensionVersion: string | null = null;
  private lastSeenAt: number | null = null;
  private activeTabId: number | null = null;
  private pending = new Map<string, PendingRequest<ExtensionToCoreMessage>>();

  public onUserTakeover?: (tabId: number, trigger: string) => void;
  public onHandBack?: (tabId: number) => void;
  public onEmergencyKill?: (trigger: string) => void;

  public async ensureStarted(): Promise<boolean> {
    if (this.server) return true;

    return await new Promise<boolean>((resolve) => {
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
        resolve(false);
      });

      srv.listen(EXTENSION_BRIDGE_PORT, EXTENSION_BRIDGE_HOST, () => {
        srv.unref();
        this.server = srv;
        resolve(true);
      });
    });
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

    socket.on("data", (chunk: Buffer) => {
      this.rxBuffer = Buffer.concat([this.rxBuffer, chunk]);
      this.drainFrames();
    });

    const cleanup = () => {
      if (this.socket === socket) {
        this.socket = null;
        this.connected = false;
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

  public async openTab(url: string, newTab = false): Promise<{
    tabId: number;
    url: string;
    title: string;
  }> {
    const res = await this.request<Extract<ExtensionToCoreMessage, { type: "tab_opened" }>>(
      {
        type: "open_tab",
        requestId: `open-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        url,
        newTab,
      },
      12000
    );
    if (!res.ok || typeof res.tabId !== "number") {
      throw new Error(res.error || "Failed to open tab in Chrome");
    }
    this.activeTabId = res.tabId;
    return {
      tabId: res.tabId,
      url: res.url || url,
      title: res.title || url,
    };
  }

  public async snapshotDom(tabId?: number): Promise<SemanticDomSnapshot> {
    const res = await this.request<Extract<ExtensionToCoreMessage, { type: "dom_snapshot" }>>(
      {
        type: "snapshot_dom",
        requestId: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        tabId: tabId ?? this.activeTabId ?? undefined,
      },
      6000
    );
    if (res.snapshot.tabId > 0) {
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
        tabId: payload.tabId ?? this.activeTabId ?? undefined,
        ...payload,
      },
      8000
    );
    return { ok: res.ok, summary: res.summary, error: res.error };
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
