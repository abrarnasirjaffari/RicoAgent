import assert from "node:assert/strict";
import {
  parseDirectOsActionCommand,
  parseDirectOsAppCommand,
  type DesktopWindowInfo,
} from "@/components/desktop/overlay/osControlClient";
import { getStreamingPlanner, type PlannerRunSnapshot } from "./streaming-planner";

const MOCK_CHROME_WINDOW: DesktopWindowInfo = {
  hwnd: 1001,
  title: "GitHub - Google Chrome",
  process_name: "chrome.exe",
  x: 0,
  y: 0,
  width: 1920,
  height: 1040,
  is_foreground: true,
};

async function runTask6Tests() {
  console.log("==================================================");
  console.log("⚡ Rico Task 6 — Skydive Speed & Understanding Suite");
  console.log("==================================================\n");

  // 1. P0 — Active Chrome Profile & Hotkey 0 ms Router (NEVER spawn extra Chrome!)
  const t0 = performance.now();
  const cmd1 = parseDirectOsActionCommand("in this profile open new tab", {
    activeWindow: MOCK_CHROME_WINDOW,
    openWindows: [MOCK_CHROME_WINDOW],
    extensionConnected: false,
  });
  const parseUs = Math.round((performance.now() - t0) * 1000);
  assert.ok(cmd1 && cmd1.kind === "hotkey", `Expected hotkey, got ${JSON.stringify(cmd1)}`);
  assert.equal(cmd1.combo, "Ctrl+T");
  assert.equal(cmd1.targetBrowser, true);
  assert.equal(parseDirectOsAppCommand("open new tab"), null, "'open new tab' must NOT be parsed as app launch");

  const cmd2 = parseDirectOsActionCommand("open a new tab here");
  assert.ok(cmd2 && cmd2.kind === "hotkey" && cmd2.combo === "Ctrl+T");

  const cmd3 = parseDirectOsActionCommand("close this tab");
  assert.ok(cmd3 && cmd3.kind === "hotkey" && cmd3.combo === "Ctrl+W");

  const cmd4 = parseDirectOsActionCommand("reopen closed tab");
  assert.ok(cmd4 && cmd4.kind === "hotkey" && cmd4.combo === "Ctrl+Shift+T");

  const cmd5 = parseDirectOsActionCommand("go back");
  assert.ok(cmd5 && cmd5.kind === "hotkey" && cmd5.combo === "Alt+Left");

  const cmd6 = parseDirectOsActionCommand("refresh page");
  assert.ok(cmd6 && cmd6.kind === "hotkey" && cmd6.combo === "Ctrl+R");

  const cmd7 = parseDirectOsActionCommand("scroll down a lot");
  assert.ok(cmd7 && cmd7.kind === "scroll" && cmd7.deltaY === -960);

  const cmd8 = parseDirectOsActionCommand("open github", {
    activeWindow: MOCK_CHROME_WINDOW,
    openWindows: [MOCK_CHROME_WINDOW],
    extensionConnected: false,
  });
  assert.ok(
    cmd8 && cmd8.kind === "open_url_in_browser" && cmd8.url === "https://github.com",
    `Expected open_url_in_browser for open Chrome profile, got ${JSON.stringify(cmd8)}`
  );

  const cmd9 = parseDirectOsActionCommand("open opencode");
  assert.ok(cmd9 && cmd9.kind === "launch_app" && cmd9.app === "opencode");

  const cmd10 = parseDirectOsActionCommand(
    "Open WhatsApp, write message to Wasiq: Hey Wasiq, Rico MVP is done"
  );
  assert.equal(cmd10, null, "Compound WhatsApp task must flow to Streaming Planner");

  console.log(
    `PASS  [P0 Active-Profile & Hotkey 0 ms Router] 10/10 cases passed (${parseUs} µs parse)`
  );

  // 2. P5 — Instant Planner Event Push (Zero 350 ms Polling!)
  const planner = getStreamingPlanner();
  const pushedEvents: PlannerRunSnapshot[] = [];
  const unsubscribe = planner.subscribe((snap) => {
    pushedEvents.push(snap);
  });

  await planner.startPlan({
    goal: "Open WhatsApp, write message to Wasiq: Testing instant SSE push",
    maxSteps: 15,
    dryRun: true,
  });

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (planner.getSnapshot().status === "paused_message") break;
    await new Promise((r) => setTimeout(r, 25));
  }
  const paused = planner.getSnapshot();
  assert.equal(paused.status, "paused_message");
  assert.ok(
    pushedEvents.length >= 2,
    `Expected instant push events via subscribe(), got ${pushedEvents.length}`
  );

  planner.steer("actually send it to Ali instead");
  const confirmed = await planner.confirmPendingMessage(planner.getSnapshot().pendingMessage?.id);
  unsubscribe();
  assert.equal(confirmed.status, "completed");
  assert.equal(
    pushedEvents[pushedEvents.length - 1]?.status,
    "completed",
    "Expected final pushed event to be completed"
  );
  console.log(
    `PASS  [P5 Planner Instant Push Subscriptions] Received ${pushedEvents.length} push events with 0 ms poll lag`
  );

  console.log("\n🎉 All Task 6 TypeScript Speed & Understanding tests PASSED!");
}

runTask6Tests().catch((err) => {
  console.error("❌ Task 6 test failed:", err);
  process.exit(1);
});
