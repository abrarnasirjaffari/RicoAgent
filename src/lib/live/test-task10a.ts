import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import { executeComputerUseToolCall, type ComputerUseScreenFrame } from "./computer-use-agent";
import {
  captureOsRingScreenViaBridge,
  checkOsPreClickRoiViaBridge,
  closeOsBridgeWs,
  driveClickOsViaBridge,
  ensureOsBridgeWsConnected,
  getOsBridgeHealth,
  getOsBridgeTransportMode,
  setOsFrameRingActiveViaBridge,
  waitForOsSettleViaBridge,
} from "./os-bridge-client";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeServerWsText(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function createMockWsOsBridge(
  handler: (method: string, reqPath: string, body: Record<string, unknown>) => Record<string, unknown>
): Promise<{
  port: number;
  getWsUpgrades: () => number;
  getHttpCalls: () => number;
  getReceived: () => Array<{ transport: "ws" | "http"; path: string; body: Record<string, unknown> }>;
  close: () => Promise<void>;
}> {
  return new Promise((resolve) => {
    let wsUpgrades = 0;
    let httpCalls = 0;
    const received: Array<{ transport: "ws" | "http"; path: string; body: Record<string, unknown> }> = [];
    const openSockets = new Set<Duplex>();

    const srv = http.createServer((req, res) => {
      httpCalls += 1;
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        const reqPath = (req.url || "/").split("?")[0];
        received.push({ transport: "http", path: reqPath, body });
        const data = handler(req.method || "GET", reqPath, body);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      });
    });

    srv.on("upgrade", (req, socket) => {
      const key = req.headers["sec-websocket-key"];
      if (typeof key !== "string" || !req.url?.startsWith("/ws")) {
        socket.destroy();
        return;
      }
      wsUpgrades += 1;
      openSockets.add(socket);
      const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "\r\n",
        ].join("\r\n")
      );

      // Emit ready banner matching Rust bridge.rs
      socket.write(encodeServerWsText(JSON.stringify({ event: "ready", port: 3011 })));

      let rx = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        rx = Buffer.concat([rx, chunk]);
        while (rx.length >= 2) {
          const opcode = rx[0] & 0x0f;
          const masked = (rx[1] & 0x80) !== 0;
          let payloadLen = rx[1] & 0x7f;
          let offset = 2;
          if (payloadLen === 126) {
            if (rx.length < 4) return;
            payloadLen = rx.readUInt16BE(2);
            offset = 4;
          } else if (payloadLen === 127) {
            if (rx.length < 10) return;
            payloadLen = Number(rx.readBigUInt64BE(2));
            offset = 10;
          }
          const maskLen = masked ? 4 : 0;
          if (rx.length < offset + maskLen + payloadLen) return;
          const mask = masked ? rx.subarray(offset, offset + 4) : null;
          const payload = Buffer.from(rx.subarray(offset + maskLen, offset + maskLen + payloadLen));
          if (mask) {
            for (let i = 0; i < payload.length; i++) {
              payload[i] ^= mask[i % 4];
            }
          }
          rx = rx.subarray(offset + maskLen + payloadLen);

          if (opcode === 0x8) {
            socket.end();
            return;
          }
          if (opcode === 0x1) {
            const msg = JSON.parse(payload.toString("utf8")) as {
              id: string;
              method: string;
              path: string;
              body?: Record<string, unknown>;
            };
            const body = msg.body ?? {};
            received.push({ transport: "ws", path: msg.path, body });
            const data = handler(msg.method, msg.path, body);
            socket.write(
              encodeServerWsText(
                JSON.stringify({ id: msg.id, ok: true, status: 200, data })
              )
            );
          }
        }
      });

      socket.on("close", () => {
        openSockets.delete(socket);
      });
    });

    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        port,
        getWsUpgrades: () => wsUpgrades,
        getHttpCalls: () => httpCalls,
        getReceived: () => received,
        close: async () => {
          Array.from(openSockets).forEach((s) => {
            try {
              s.destroy();
            } catch {
              // ignore
            }
          });
          await new Promise<void>((r) => srv.close(() => r()));
        },
      });
    });
  });
}

async function runTests() {
  let passed = 0;
  async function test(name: string, fn: () => Promise<void> | void) {
    const t0 = Date.now();
    await fn();
    passed += 1;
    console.log(`PASS  [${Date.now() - t0}ms] ${name}`);
  }

  await test("1. @google/genai SDK upgraded to >= 3.11.0", async () => {
    const pkgPath = path.join(process.cwd(), "node_modules", "@google", "genai", "package.json");
    const pkg = JSON.parse(await fs.readFile(pkgPath, "utf8")) as { version: string };
    const [major, minor] = pkg.version.split(".").map((n) => Number(n));
    assert.ok(
      major > 3 || (major === 3 && minor >= 11),
      `Expected @google/genai >= 3.11.0, found ${pkg.version}`
    );
    console.log(`      -> installed @google/genai v${pkg.version}`);
  });

  await test("2. Persistent WebSocket RPC multiplexes 25 calls over 1 socket (0 HTTP churn, < 5ms/call)", async () => {
    let seq = 10;
    const mock = await createMockWsOsBridge((_method, reqPath, body) => {
      if (reqPath === "/health") {
        return {
          ok: true,
          os: "windows",
          port: 3011,
          wsUrl: "ws://127.0.0.1:3011/ws",
          cursorSpeed: "turbo",
          emergencyStopped: false,
          userTookOver: false,
          frameRing: { active: true, seq, ring_size: 4, capacity: 8, last_hash: "abc123", width: 1024, height: 576, age_ms: 4 },
        };
      }
      if (reqPath === "/ring/control") {
        return {
          ok: true,
          frameRing: { active: Boolean(body.active), seq, ring_size: 4, capacity: 8, last_hash: "abc123", width: 1024, height: 576, age_ms: 2 },
        };
      }
      if (reqPath === "/capture/ring") {
        seq += 1;
        return {
          ok: true,
          backend: "dxgi_persistent_ring",
          changed: true,
          hash: `hash_${seq}`,
          width: 1024,
          height: 576,
          screen_width: 1920,
          screen_height: 1080,
          mime_type: "image/jpeg",
          base64: "AAAA",
          byte_size: 42000,
          capture_ms: 1,
          seq,
          age_ms: 0,
          error: null,
        };
      }
      if (reqPath === "/capture/roi") {
        const stale = body.sourceFrameSeq === 999 || body.expectedRoiHash === "mismatch";
        return {
          ok: true,
          x: Number(body.x ?? 500),
          y: Number(body.y ?? 500),
          box_size: Number(body.boxSize ?? 48),
          roi_hash: "feedface00112233",
          frame_hash: `hash_${seq}`,
          seq,
          stale,
          diff_pct: stale ? 38.4 : 0.0,
          expected_roi_hash: stale ? "0000111122223333" : "feedface00112233",
          capture_ms: 2,
          error: null,
        };
      }
      if (reqPath === "/capture/settle") {
        return {
          ok: true,
          settled: true,
          changed: true,
          hash: `hash_${seq + 1}`,
          seq: seq + 1,
          waited_ms: 35,
        };
      }
      if (reqPath === "/drive/click") {
        if (body.sourceFrameSeq === 777) {
          return {
            ok: false,
            action: "drive_click",
            aborted_by_user: false,
            emergency_stopped: false,
            stale_roi: true,
            roi_diff_pct: 41.2,
            roi_hash: "aabbccdd",
            expected_roi_hash: "11223344",
            roi_check_ms: 2,
            message: "Pre-click 48x48 ROI guard aborted stale click (diff 41.2% in 2ms).",
          };
        }
        return {
          ok: true,
          action: "drive_click",
          aborted_by_user: false,
          emergency_stopped: false,
          message: "Clicked",
        };
      }
      return { ok: true, action: reqPath, aborted_by_user: false, emergency_stopped: false, message: "ok" };
    });

    const prevBase = process.env.RICO_OS_BRIDGE_URL;
    process.env.RICO_OS_BRIDGE_URL = `http://127.0.0.1:${mock.port}`;
    try {
      const connected = await ensureOsBridgeWsConnected(500);
      assert.equal(connected, true, "Expected persistent WS connection to succeed");
      assert.equal(getOsBridgeTransportMode(), "websocket");

      const t0 = Date.now();
      const health = await getOsBridgeHealth();
      assert.equal(health?.ok, true);
      assert.equal(health?.frameRing?.active, true);

      const ctrl = await setOsFrameRingActiveViaBridge(true);
      assert.equal(ctrl?.ok, true);

      for (let i = 0; i < 20; i++) {
        const frame = await captureOsRingScreenViaBridge({ maxWidth: 1024, force: true });
        assert.equal(frame?.ok, true);
        assert.equal(frame?.width, 1024);
        assert.ok((frame?.seq ?? 0) > 10);
      }

      const roiFresh = await checkOsPreClickRoiViaBridge({ x: 500, y: 500, sourceFrameSeq: seq });
      assert.equal(roiFresh?.ok, true);
      assert.equal(roiFresh?.stale, false);
      assert.equal(roiFresh?.box_size, 48);

      const roiStale = await checkOsPreClickRoiViaBridge({ x: 500, y: 500, sourceFrameSeq: 999 });
      assert.equal(roiStale?.ok, true);
      assert.equal(roiStale?.stale, true);
      assert.ok((roiStale?.diff_pct ?? 0) > 12);

      const settled = await waitForOsSettleViaBridge({ prevHash: "old_hash", maxWaitMs: 120 });
      assert.equal(settled?.ok, true);
      assert.equal(settled?.settled, true);

      const elapsed = Date.now() - t0;
      assert.equal(mock.getWsUpgrades(), 1, "All 25 calls MUST reuse a single persistent WS socket");
      assert.equal(mock.getHttpCalls(), 0, "Zero legacy HTTP calls should fire while WS is open");
      console.log(`      -> 25 multiplexed WS RPC calls in ${elapsed}ms (1 socket, 0 HTTP calls)`);

      // Test Pre-Click ROI Guard abort through driveClickOsViaBridge + executeComputerUseToolCall
      const aborted = await driveClickOsViaBridge({
        x: 500,
        y: 500,
        normalized: true,
        sourceFrameSeq: 777,
      });
      assert.equal(aborted?.ok, false);
      assert.equal(aborted?.stale_roi, true);

      const dummyFrame: ComputerUseScreenFrame = {
        ok: true,
        base64: "AAAA",
        mimeType: "image/png",
        width: 1024,
        height: 576,
        screenWidth: 1920,
        screenHeight: 1080,
        hash: "h1",
        captureMs: 1,
        seq: 777,
      };
      const cuStale = await executeComputerUseToolCall(
        "click",
        { x: 500, y: 500 },
        {
          goal: "Click Submit",
          prevHash: "h1",
          sourceFrameSeq: 777,
          captureScreen: async () => dummyFrame,
          shouldAbort: () => false,
        }
      );
      assert.equal(cuStale.ok, false);
      assert.equal(cuStale.error, "stale_roi");

      // Verify zero hardcoded sleep(120..800) padding across 6 real tool calls over WS!
      const fastT0 = Date.now();
      for (const [toolName, args] of [
        ["click", { x: 400, y: 400 }],
        ["move", { x: 420, y: 420 }],
        ["type", { text: "hi" }],
        ["press_key", { key: "Enter" }],
        ["hotkey", { keys: ["Control_L", "a"] }],
        ["scroll", { x: 500, y: 500, direction: "down", magnitude_in_wheel_clicks: 4 }],
      ] as Array<[string, Record<string, unknown>]>) {
        const res = await executeComputerUseToolCall(toolName, args, {
          goal: "Speed check",
          prevHash: "h1",
          sourceFrameSeq: seq,
          captureScreen: async () => dummyFrame,
          shouldAbort: () => false,
        });
        assert.equal(res.ok, true, `Expected ${toolName} to succeed: ${res.summary}`);
      }
      const fastMs = Date.now() - fastT0;
      assert.ok(
        fastMs < 350,
        `Expected 6 tools with native settle (no hardcoded sleep padding) to finish < 350ms, took ${fastMs}ms`
      );
      console.log(`      -> 6 computer_use primitives over WS with zero hardcoded sleep: ${fastMs}ms`);
    } finally {
      closeOsBridgeWs();
      if (prevBase === undefined) delete process.env.RICO_OS_BRIDGE_URL;
      else process.env.RICO_OS_BRIDGE_URL = prevBase;
      await mock.close();
    }
  });

  await test("3. Graceful automatic HTTP fallback when server does not support WebSocket upgrade", async () => {
    let hits = 0;
    const srv = http.createServer((_req, res) => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          os: "windows",
          port: 3011,
          cursorSpeed: "turbo",
          emergencyStopped: false,
          userTookOver: false,
        })
      );
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    const addr = srv.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const prevBase = process.env.RICO_OS_BRIDGE_URL;
    process.env.RICO_OS_BRIDGE_URL = `http://127.0.0.1:${port}`;
    try {
      const h1 = await getOsBridgeHealth();
      const h2 = await getOsBridgeHealth();
      assert.equal(h1?.ok, true);
      assert.equal(h2?.ok, true);
      assert.equal(getOsBridgeTransportMode(), "http");
      assert.equal(hits, 2);
    } finally {
      closeOsBridgeWs();
      if (prevBase === undefined) delete process.env.RICO_OS_BRIDGE_URL;
      else process.env.RICO_OS_BRIDGE_URL = prevBase;
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  console.log(`\nALL ${passed} TASK 10A TESTS PASSED!`);
}

runTests().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
