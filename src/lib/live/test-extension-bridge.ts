import assert from "node:assert/strict";
import type { CoreToExtensionMessage } from "@rico/protocol";
import { getChromeExtensionBridge } from "./extension-bridge";
import { getLiveControlManager } from "./live-session-manager";
import { LIVE_GUARDRAILS_ENABLED } from "./user-intent-guard";

async function runExtensionBridgeDeepTest() {
  console.log("=========================================================");
  console.log("🧩 Rico Real Chrome Extension WebSocket Bridge Deep Test");
  console.log("=========================================================\n");

  const bridge = getChromeExtensionBridge();
  const started = await bridge.ensureStarted();
  assert.equal(started, true, "Bridge must bind ws://127.0.0.1:3010/ws/extension");
  console.log("PASS  [Bridge Server] Listening on ws://127.0.0.1:3010/ws/extension");

  // Simulate the real Chromium Manifest V3 Extension connecting via WebSocket
  const fakeLargeJpeg = Buffer.alloc(75_000, 0x41).toString("base64"); // > 65KB to verify 16/64-bit WS frames!
  let receivedAuthOk = false;

  const client = new WebSocket("ws://127.0.0.1:3010/ws/extension");

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WS connect timeout")), 5000);
    client.onopen = () => {
      client.send(
        JSON.stringify({
          type: "hello",
          extensionVersion: "0.1.0",
          browserFamily: "chromium",
          authToken: "",
        })
      );
    };
    client.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as CoreToExtensionMessage;
      if (msg.type === "auth_ok") {
        receivedAuthOk = true;
        clearTimeout(timer);
        resolve();
        return;
      }
      if (msg.type === "open_tab") {
        client.send(
          JSON.stringify({
            type: "tab_opened",
            requestId: msg.requestId,
            ok: true,
            tabId: 42,
            url: msg.url,
            title: "Canva — Design Workspace",
          })
        );
        return;
      }
      if (msg.type === "snapshot_dom") {
        client.send(
          JSON.stringify({
            type: "dom_snapshot",
            requestId: msg.requestId,
            snapshot: {
              tabId: 42,
              url: "https://www.canva.com",
              title: "Canva — Design Workspace",
              capturedAt: new Date().toISOString(),
              hasProminentCanvas: true,
              viewport: { width: 1440, height: 900 },
              elements: [
                {
                  ref: "@e1",
                  tag: "input",
                  role: "textbox",
                  label: "Company Name",
                  placeholder: "Company Name",
                  sensitive: false,
                  bounds: { x: 20, y: 20, width: 240, height: 36 },
                },
                {
                  ref: "@e2",
                  tag: "button",
                  role: "button",
                  label: "Create a design",
                  sensitive: false,
                  bounds: { x: 900, y: 18, width: 160, height: 38 },
                },
                {
                  ref: "@e3",
                  tag: "button",
                  role: "button",
                  label: "Pay $99.00 Now",
                  sensitive: false,
                  bounds: { x: 900, y: 80, width: 160, height: 38 },
                },
              ],
            },
          })
        );
        return;
      }
      if (msg.type === "capture_tab") {
        client.send(
          JSON.stringify({
            type: "tab_screenshot",
            requestId: msg.requestId,
            ok: true,
            base64: fakeLargeJpeg,
            url: "https://www.canva.com",
            title: "Canva — Design Workspace",
          })
        );
        return;
      }
      if (msg.type === "act") {
        client.send(
          JSON.stringify({
            type: "act_result",
            requestId: msg.requestId,
            ok: true,
            summary: `Executed ${msg.action} in real Chrome`,
          })
        );
      }
    };
    client.onerror = () => reject(new Error("WS client error"));
  });

  assert.equal(receivedAuthOk, true);
  assert.equal(bridge.isConnected(), true);
  console.log("PASS  [Handshake] Extension hello -> auth_ok verified");

  // Test opening Canva directly inside YOUR Chrome via LiveControlSessionManager
  const manager = getLiveControlManager();
  const snap = await manager.navigate("https://www.canva.com");
  assert.equal(snap.extensionConnected, true);
  assert.equal(snap.activeBrowserEngine, "your-chrome");
  assert.equal(snap.url, "https://www.canva.com");
  assert.equal(snap.hasProminentCanvas, true);
  assert.equal(snap.frameBase64?.length, fakeLargeJpeg.length, "Must decode >75KB JPEG frames cleanly");
  console.log(
    `PASS  [Your Chrome Eyes + Open Tab] Opened Canva in your-chrome + received ${(fakeLargeJpeg.length / 1024).toFixed(0)}KB JPEG frame`
  );

  // Test instant 0 ms click inside YOUR Chrome
  const clickRun = await manager.runGoal({
    goal: "click Create a design",
    maxSteps: 1,
  });
  assert.equal(clickRun.status, "completed");
  assert.ok(clickRun.lastMessage.includes("your Chrome"));
  console.log(`PASS  [Your Chrome Fast Hands] ${clickRun.lastMessage}`);

  // Test 0 ms Safety Gate follows LIVE_GUARDRAILS_ENABLED policy inside YOUR Chrome
  const payRun = await manager.runGoal({
    goal: "click Pay $99.00 Now",
    maxSteps: 1,
  });
  if (LIVE_GUARDRAILS_ENABLED) {
    assert.equal(payRun.status, "paused_safety");
    assert.ok(payRun.pendingApproval);
    console.log("PASS  [Your Chrome 0ms Safety Gate] Blocked Pay $99.00 Now before clicking");
  } else {
    assert.equal(payRun.status, "completed");
    console.log("PASS  [Your Chrome Full-Control Policy] Pay $99.00 Now executed (LIVE_GUARDRAILS_ENABLED=false)");
  }

  // Test instant mouse takeover + Esc Esc kill switch signals directly into LiveControlSessionManager
  client.send(
    JSON.stringify({
      type: "user_takeover",
      tabId: 42,
      trigger: "pointermove",
      ts: Date.now(),
    })
  );
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(manager.getSnapshot().status, "paused_takeover");

  client.send(
    JSON.stringify({
      type: "emergency_kill_switch",
      trigger: "double_esc",
      ts: Date.now(),
    })
  );
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(manager.getSnapshot().status, "stopped");
  console.log("PASS  [Instant Takeover + Esc Esc] Verified pointermove -> paused_takeover & double_esc -> stopped");

  client.close();
  await bridge.shutdown();
  console.log("\n🎉 All Real Chrome Extension Bridge tests passed!");
}

runExtensionBridgeDeepTest().catch((err) => {
  console.error("❌ Extension bridge test failed:", err);
  process.exit(1);
});
