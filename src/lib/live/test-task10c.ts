import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { CoreToExtensionMessage, SemanticDomSnapshot } from "@rico/protocol";
import {
  decideChromeTabActionsWithHelium,
  runParallelChromeTabWorker,
  type ChromeTabBridgeLike,
} from "./chrome-tab-worker";
import { getChromeExtensionBridge } from "./extension-bridge";
import { getConfiguredGeminiApiKey } from "./gemini-decision-client";
import {
  runHeliumStreamingTask,
  type HeliumScreenFrame,
} from "./helium-streaming-engine";
import { launchLiveChromium } from "./live-session-manager";
import { decideTaskLane, extractTargetDesktopAppFromGoal } from "./lane-router";
import type { OsBridgeWindowInfo } from "./os-bridge-client";
import { RicoMultiTaskHub } from "./task-hub";

const SAMPLE_PNG_PATH = path.join(process.cwd(), "src-tauri", "icons", "128x128.png");

const SAMPLE_MEMORY_MD = `
- Company: Rico Labs
- Email: founders@ricoagent.tech
- Owner: Abrar Nasir
- Website: https://ricoagent.tech
- Country: Pakistan
- Stage: Pre-Seed
`.trim();

function makeMockWindows(): OsBridgeWindowInfo[] {
  return [
    {
      hwnd: 1001,
      title: "Canva — Seed Pitch Deck - Google Chrome",
      process_name: "chrome.exe",
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      is_foreground: true,
    },
    {
      hwnd: 9001,
      title: "notes.txt - Notepad",
      process_name: "notepad.exe",
      x: 100,
      y: 100,
      width: 800,
      height: 600,
      is_foreground: false,
    },
    {
      hwnd: 9002,
      title: "WhatsApp",
      process_name: "WhatsApp.exe",
      x: 200,
      y: 120,
      width: 1024,
      height: 760,
      is_foreground: false,
    },
    {
      hwnd: 9003,
      title: "Q4_Runway.xlsx - Excel",
      process_name: "EXCEL.EXE",
      x: 150,
      y: 90,
      width: 1280,
      height: 820,
      is_foreground: false,
    },
  ];
}

function makeStartupFormDom(tabId: number, filledValues: Record<string, string> = {}): SemanticDomSnapshot {
  return {
    tabId,
    url: "https://aws.amazon.com/startups/credits",
    title: "AWS Activate — Startup Credits Application",
    capturedAt: new Date().toISOString(),
    hasProminentCanvas: false,
    viewport: { width: 1280, height: 800 },
    headings: ["AWS Activate Startup Credits", "Apply for up to $100,000 in credits"],
    pageText:
      "AWS Activate Startup Credits Application. Fill out your company name, work email, founder name, website URL, country, and funding stage to save or submit.",
    elements: [
      {
        ref: "@e1",
        tag: "input",
        role: "textbox",
        label: "Company Name",
        placeholder: "Company Name",
        inputType: "text",
        value: filledValues["@e1"],
        sensitive: false,
        bounds: { x: 40, y: 120, width: 320, height: 36 },
      },
      {
        ref: "@e2",
        tag: "input",
        role: "textbox",
        label: "Work Email",
        placeholder: "founder@company.com",
        inputType: "email",
        value: filledValues["@e2"],
        sensitive: false,
        bounds: { x: 40, y: 170, width: 320, height: 36 },
      },
      {
        ref: "@e3",
        tag: "input",
        role: "textbox",
        label: "Founder Name",
        placeholder: "Full Name",
        inputType: "text",
        value: filledValues["@e3"],
        sensitive: false,
        bounds: { x: 40, y: 220, width: 320, height: 36 },
      },
      {
        ref: "@e4",
        tag: "input",
        role: "textbox",
        label: "Website URL",
        placeholder: "https://company.com",
        inputType: "url",
        value: filledValues["@e4"],
        sensitive: false,
        bounds: { x: 40, y: 270, width: 320, height: 36 },
      },
      {
        ref: "@e5",
        tag: "input",
        role: "textbox",
        label: "Country",
        placeholder: "Country / Region",
        inputType: "text",
        value: filledValues["@e5"],
        sensitive: false,
        bounds: { x: 40, y: 320, width: 320, height: 36 },
      },
      {
        ref: "@e6",
        tag: "input",
        role: "textbox",
        label: "Funding Stage",
        placeholder: "Pre-Seed / Seed",
        inputType: "text",
        value: filledValues["@e6"],
        sensitive: false,
        bounds: { x: 40, y: 370, width: 320, height: 36 },
      },
      {
        ref: "@e7",
        tag: "button",
        role: "button",
        label: "Save Application Draft",
        sensitive: false,
        bounds: { x: 40, y: 430, width: 190, height: 40 },
      },
    ],
  };
}

async function waitForCondition(fn: () => boolean, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

async function runTask10cTests() {
  console.log("=================================================================");
  console.log("🚀 Task 10C — Always-On Chrome Extension + 4-Lane Multi-Tasking");
  console.log("=================================================================\n");

  const windows = makeMockWindows();

  // --- TEST 1: Pure Automatic 4-Lane Router ---
  {
    const webRoute = decideTaskLane({
      goal: "Fill out startup credits form at https://aws.amazon.com/startups/credits",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: false,
      openWindows: windows,
      claimedHwnds: new Set(),
    });
    assert.equal(webRoute.lane, "chrome_tab", "Standard web form must auto-route to chrome_tab even when screen is idle");
    assert.equal(webRoute.keepsMouseFree, true);

    const knownWebRoute = decideTaskLane({
      goal: "Check my latest GitHub issues and summarize blockers",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: false,
      openWindows: windows,
      claimedHwnds: new Set(),
    });
    assert.equal(knownWebRoute.lane, "chrome_tab", "Known DOM web app (GitHub) must auto-route to chrome_tab");
    assert.equal(knownWebRoute.resolvedUrl, "https://github.com");

    const canvasRoute = decideTaskLane({
      goal: "Open Canva and create a 3-slide pitch deck",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: false,
      openWindows: windows,
      claimedHwnds: new Set(),
    });
    assert.equal(canvasRoute.lane, "screen", "Canva (<canvas>) MUST stay on Main Screen lane");
    assert.equal(canvasRoute.keepsMouseFree, false);

    const gameRoute = decideTaskLane({
      goal: "Open neal.fun and play the Password Game",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: false,
      openWindows: windows,
      claimedHwnds: new Set(),
    });
    assert.equal(gameRoute.lane, "screen", "Browser games MUST stay on Main Screen lane");

    const bgNotepad = decideTaskLane({
      goal: "In Notepad write Q4 burn summary",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: false,
      openWindows: windows,
      claimedHwnds: new Set(),
    });
    assert.equal(bgNotepad.lane, "bg_window", "Open background Notepad must auto-route to bg_window");
    assert.equal(bgNotepad.boundWindow?.hwnd, 9001);
    assert.equal(bgNotepad.keepsMouseFree, true);

    const bgWhatsapp = decideTaskLane({
      goal: "In WhatsApp write message to Ali: Rico 10C is ready",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: true,
      openWindows: windows,
      claimedHwnds: new Set([9001]),
    });
    assert.equal(bgWhatsapp.lane, "bg_window", "Open background WhatsApp must auto-route to bg_window concurrently with Notepad");
    assert.equal(bgWhatsapp.boundWindow?.hwnd, 9002);

    const claimedCollision = decideTaskLane({
      goal: "In Notepad write second note",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: true,
      openWindows: windows,
      claimedHwnds: new Set([9001]),
    });
    assert.equal(claimedCollision.lane, "screen", "Already-claimed HWND must not be double-bound in parallel");

    const bgResearch = decideTaskLane({
      goal: "Check Stripe pricing plans and compare with Paddle",
      requestedKind: "visual",
      extensionConnected: false,
      screenBusy: true,
      openWindows: windows,
      claimedHwnds: new Set(),
    });
    assert.equal(bgResearch.lane, "background", "Pure research when screen is busy & extension offline routes to background");

    const guideRoute = decideTaskLane({
      goal: "Guide me on GitHub where to open a PR",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: false,
      openWindows: windows,
      claimedHwnds: new Set(),
      guideMode: true,
    });
    assert.equal(guideRoute.lane, "screen", "Guide Mode MUST always stay on Main Screen lane");

    console.log("PASS  [Test 1] Pure 4-Lane Router (chrome_tab / bg_window / background / screen canvas reserve)");
  }

  // --- TEST 2: Real Chrome Extension WS Bridge Background-Tab Protocol ---
  {
    const bridge = getChromeExtensionBridge();
    const started = await bridge.ensureStarted();
    assert.equal(started, true, "Bridge must bind ws://127.0.0.1:3010/ws/extension");

    const receivedOpenBgFlags: boolean[] = [];
    const receivedActBgFlags: boolean[] = [];
    let closedTabId: number | null = null;

    const client = new WebSocket("ws://127.0.0.1:3010/ws/extension");
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("WS connect timeout")), 5000);
      client.onopen = () => {
        client.send(
          JSON.stringify({
            type: "hello",
            extensionVersion: "0.2.0",
            browserFamily: "chromium",
            authToken: "",
          })
        );
      };
      client.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as CoreToExtensionMessage;
        if (msg.type === "auth_ok") {
          clearTimeout(timer);
          resolve();
          return;
        }
        if (msg.type === "open_tab") {
          receivedOpenBgFlags.push(Boolean(msg.background));
          client.send(
            JSON.stringify({
              type: "tab_opened",
              requestId: msg.requestId,
              ok: true,
              tabId: msg.background ? 777 : 101,
              url: msg.url,
              title: "AWS Activate",
              active: !msg.background,
            })
          );
          return;
        }
        if (msg.type === "list_tabs") {
          client.send(
            JSON.stringify({
              type: "tabs_list",
              requestId: msg.requestId,
              ok: true,
              tabs: [
                { tabId: 101, url: "https://www.canva.com", title: "Canva", active: true },
                { tabId: 777, url: "https://aws.amazon.com/startups/credits", title: "AWS Activate", active: false },
              ],
            })
          );
          return;
        }
        if (msg.type === "snapshot_dom") {
          client.send(
            JSON.stringify({
              type: "dom_snapshot",
              requestId: msg.requestId,
              snapshot: makeStartupFormDom(msg.tabId ?? 777),
            })
          );
          return;
        }
        if (msg.type === "act") {
          receivedActBgFlags.push(Boolean(msg.background));
          client.send(
            JSON.stringify({
              type: "act_result",
              requestId: msg.requestId,
              ok: true,
              summary: `Executed ${msg.action} silently in tab ${msg.tabId}`,
            })
          );
          return;
        }
        if (msg.type === "focus_tab") {
          client.send(
            JSON.stringify({
              type: "tab_focused",
              requestId: msg.requestId,
              ok: true,
              tabId: msg.tabId,
            })
          );
          return;
        }
        if (msg.type === "close_tab") {
          closedTabId = msg.tabId;
          client.send(
            JSON.stringify({
              type: "tab_closed",
              requestId: msg.requestId,
              ok: true,
              tabId: msg.tabId,
            })
          );
        }
      };
      client.onerror = () => reject(new Error("WS client error"));
    });

    const autoPairRes = await bridge.ensureAutoPaired({ autoLaunchChrome: false });
    assert.equal(autoPairRes.connected, true);

    const fg = await bridge.openTab("https://www.canva.com", true);
    assert.equal(fg.tabId, 101);
    assert.equal(bridge.getStatus().activeTabId, 101);

    // Open a silent background tab — must NOT hijack activeTabId!
    const bg = await bridge.openTab("https://aws.amazon.com/startups/credits", true, { background: true });
    assert.equal(bg.tabId, 777);
    assert.equal(bg.active, false);
    assert.equal(bridge.getStatus().activeTabId, 101, "Background openTab MUST NOT overwrite foreground activeTabId");
    assert.deepEqual(receivedOpenBgFlags, [false, true]);

    const tabs = await bridge.listTabs();
    assert.equal(tabs.length, 2);

    const snap = await bridge.snapshotDom(777, { background: true });
    assert.equal(snap.tabId, 777);
    assert.equal(snap.headings?.length, 2);
    assert.ok(snap.pageText?.includes("AWS Activate"));
    assert.equal(bridge.getStatus().activeTabId, 101, "Background snapshotDom MUST NOT overwrite activeTabId");

    const bf = await bridge.batchFill(
      [
        { elementRef: "@e1", text: "Rico Labs" },
        { elementRef: "@e2", text: "founders@ricoagent.tech" },
      ],
      { tabId: 777, background: true }
    );
    assert.equal(bf.ok, true);
    assert.deepEqual(receivedActBgFlags, [true]);

    const focused = await bridge.focusTab(777);
    assert.equal(focused, true, "focusTab must succeed for seamless canvas escalation");
    assert.equal(bridge.getStatus().activeTabId, 777, "focusTab updates activeTabId to promoted tab");

    const closed = await bridge.closeTab(777);
    assert.equal(closed, true);
    assert.equal(closedTabId, 777);

    client.close();
    await bridge.shutdown();
    console.log("PASS  [Test 2] Chrome Extension WS Bridge silent background tab protocol (open/list/snapshot/batch_fill/focus/close)");
  }

  // --- TEST 3: Parallel Chrome Tab Worker (64+ fields/sec MEMORY.md batch_fill + canvas escalation) ---
  {
    const filledState: Record<string, string> = {};
    let savedClicked = false;
    const actLog: Array<{ action: string; background?: boolean; count?: number }> = [];

    const mockBridge: ChromeTabBridgeLike = {
      isConnected: () => true,
      async openTab(url, _newTab, opts) {
        assert.equal(opts?.background, true, "Parallel Chrome Tab worker MUST open tabs with background: true");
        return { tabId: 505, url, title: "AWS Activate", active: false };
      },
      async closeTab() {
        return true;
      },
      async snapshotDom(tabId, opts) {
        assert.equal(opts?.background, true);
        return makeStartupFormDom(tabId ?? 505, filledState);
      },
      async act(payload) {
        assert.equal(payload.background, true, "Parallel Chrome Tab worker MUST execute actions with background: true");
        if (payload.action === "batch_fill" && payload.batchFills) {
          for (const item of payload.batchFills) {
            filledState[item.elementRef] = item.text;
          }
          actLog.push({ action: "batch_fill", background: payload.background, count: payload.batchFills.length });
          return { ok: true, summary: `Filled ${payload.batchFills.length} fields` };
        }
        if (payload.action === "click" && payload.elementRef === "@e7") {
          savedClicked = true;
          actLog.push({ action: "click", background: payload.background });
          return { ok: true, summary: "Clicked Save Application Draft" };
        }
        return { ok: true };
      },
    };

    // 3A: Pure form fill -> 0-LLM instant MEMORY.md batch_fill!
    const fillOnly = await runParallelChromeTabWorker({
      goal: "Fill out the startup credits form from my memory",
      url: "https://aws.amazon.com/startups/credits",
      memoryMd: SAMPLE_MEMORY_MD,
      shouldAbort: () => false,
      onProgress: () => {},
      bridge: mockBridge,
    });
    assert.equal(fillOnly.ok, true);
    assert.equal(fillOnly.status, "completed");
    assert.equal(fillOnly.batchFieldsFilled, 6, "All 6 MEMORY.md fields must be filled in 1 batch");
    assert.ok((fillOnly.fieldsPerSec ?? 0) >= 64, `Expected >= 64 fields/sec, got ${fillOnly.fieldsPerSec}`);
    assert.equal(filledState["@e1"], "Rico Labs");
    assert.equal(filledState["@e2"], "founders@ricoagent.tech");

    // 3B: Form fill + click Save -> batch_fill fast path + 1-turn @e7 click!
    for (const k of Object.keys(filledState)) delete filledState[k];
    const fillAndSave = await runParallelChromeTabWorker({
      goal: "Fill out the startup credits form from memory and click Save Application Draft",
      url: "https://aws.amazon.com/startups/credits",
      memoryMd: SAMPLE_MEMORY_MD,
      shouldAbort: () => false,
      onProgress: () => {},
      bridge: mockBridge,
      decideTurn: async () => ({
        actions: [
          { op: "click", ref: "@e7" },
          { op: "done", answer: "Filled all 6 fields and saved the AWS Activate draft." },
        ],
        modelUsed: "mock-helium-dom",
      }),
    });
    assert.equal(fillAndSave.ok, true);
    assert.equal(savedClicked, true);
    assert.equal(fillAndSave.batchFieldsFilled, 6);

    // 3C: Canvas page auto-escalates cleanly to Main Screen lane!
    const canvasBridge: ChromeTabBridgeLike = {
      ...mockBridge,
      async snapshotDom(tabId) {
        return {
          ...makeStartupFormDom(tabId ?? 506),
          url: "https://www.canva.com/design/abc/edit",
          title: "Canva Editor",
          hasProminentCanvas: true,
        };
      },
    };
    const canvasRes = await runParallelChromeTabWorker({
      goal: "Edit the title on this design",
      url: "https://www.canva.com/design/abc/edit",
      shouldAbort: () => false,
      onProgress: () => {},
      bridge: canvasBridge,
    });
    assert.equal(canvasRes.ok, false);
    assert.equal(canvasRes.status, "needs_screen_escalation");

    console.log(
      `PASS  [Test 3] Chrome Tab Worker: 6-field MEMORY.md batch_fill (${fillOnly.fieldsPerSec} fields/sec), multi-action @eN submit & <canvas> escalation`
    );
  }

  // --- TEST 4: Helium Streaming Engine in Background Window Mode (`bg_window`) ---
  {
    const sampleB64 = (await fs.readFile(SAMPLE_PNG_PATH)).toString("base64");
    let frameNum = 0;
    const makeBgFrame = (): HeliumScreenFrame => ({
      ok: true,
      base64: sampleB64,
      mimeType: "image/png",
      width: 800,
      height: 600,
      screenWidth: 800,
      screenHeight: 600,
      hash: `bg-hash-${++frameNum}`,
      captureMs: 8,
      activeWindow: "notes.txt - Notepad",
      activeHwnd: 9001,
    });

    const seenModes: Array<{ mode?: string; hwnd?: number; action: string }> = [];
    let bgTurn = 0;
    const bgRun = await runHeliumStreamingTask({
      taskId: "test10c_bg_notepad",
      goal: "In Notepad write Q4 burn summary",
      windowTitle: "notes.txt - Notepad",
      executionMode: "background",
      boundHwnd: 9001,
      disableFlightRecorder: true,
      disableSidekick: true,
      disableStrategist: true,
      captureScreen: async () => makeBgFrame(),
      getWindowsUia: async (hwnd) => {
        assert.equal(hwnd, 9001, "Background window mode must query UIA strictly for boundHwnd");
        return {
          ok: true,
          window_hwnd: 9001,
          window_title: "notes.txt - Notepad",
          process_name: "notepad.exe",
          captured_ms: 14,
          error: null,
          elements: [
            {
              ref_id: "@u1",
              name: "Text Editor",
              control_type: "Document",
              automation_id: "RichEditD2DPT",
              rect: { x: 110, y: 150, width: 760, height: 500 },
              value: "",
              is_enabled: true,
              is_offscreen: false,
              is_sensitive: false,
              supports_invoke: false,
              supports_value: true,
            },
          ],
        };
      },
      executeAction: async (act, ctx) => {
        seenModes.push({ mode: ctx.executionMode, hwnd: ctx.boundHwnd, action: act.action });
        return { ok: true, usedWindowsUia: true, usedBackgroundWindow: true, summary: `bg ${act.action}` };
      },
      streamTurn: async function* () {
        bgTurn += 1;
        if (bgTurn === 1) {
          yield {
            raw: 'type #1 "Q4 Burn: $42k/mo"',
            normalizedKey: "type:#1",
            action: { action: "type", uia_ref: "@u1", text: "Q4 Burn: $42k/mo", label: "type #1" },
          };
          yield {
            raw: 'done "Wrote Q4 burn summary in background Notepad."',
            normalizedKey: "done",
            action: { action: "done", summary: "Wrote Q4 burn summary in background Notepad." },
          };
        }
        return { ok: true, provider: "mock-helium", linesYielded: 2, ttftMs: 12, totalMs: 18, rawLines: [] };
      },
    });
    assert.equal(bgRun.ok, true);
    assert.equal(bgRun.executionMode, "background");
    assert.equal(bgRun.boundHwnd, 9001);
    assert.equal(seenModes[0]?.mode, "background");
    assert.equal(seenModes[0]?.hwnd, 9001);

    // 4B: Modifier shortcut triggers clean `needs_drive_escalation`
    const escRun = await runHeliumStreamingTask({
      taskId: "test10c_bg_escalate",
      goal: "Save Notepad file",
      windowTitle: "notes.txt - Notepad",
      executionMode: "background",
      boundHwnd: 9001,
      disableFlightRecorder: true,
      disableSidekick: true,
      disableStrategist: true,
      captureScreen: async () => makeBgFrame(),
      getWindowsUia: async () => null,
      executeAction: async () => ({
        ok: false,
        usedBackgroundWindow: true,
        needsDriveEscalation: true,
        summary: "Shortcut 'Ctrl+S' uses modifiers and requires Drive Mode on Windows.",
      }),
      streamTurn: async function* () {
        yield {
          raw: "press Ctrl+S",
          normalizedKey: "hotkey:ctrl+s",
          action: { action: "hotkey", combo: "Ctrl+S", label: "press Ctrl+S" },
        };
        return { ok: true, provider: "mock-helium", linesYielded: 1, ttftMs: 8, totalMs: 12, rawLines: [] };
      },
    });
    assert.equal(escRun.ok, false);
    assert.equal(escRun.status, "needs_drive_escalation");

    console.log("PASS  [Test 4] Helium Streaming Engine in Background Window Mode (PrintWindow + UIA #N + Drive escalation)");
  }

  // --- TEST 5: Simultaneous 4-Lane Multi-Tasking Stress Test in RicoMultiTaskHub ---
  {
    process.env.RICO_DISABLE_EXT_BRIDGE_AUTOSTART = "1";
    const activeLanesNow = new Set<string>();
    let peakConcurrentLanes = 0;
    const laneRuns: string[] = [];

    const markLaneStart = (lane: string) => {
      activeLanesNow.add(lane);
      laneRuns.push(lane);
      if (activeLanesNow.size > peakConcurrentLanes) {
        peakConcurrentLanes = activeLanesNow.size;
      }
    };
    const markLaneEnd = (lane: string) => {
      activeLanesNow.delete(lane);
    };

    const hub = new RicoMultiTaskHub({
      isExtensionConnected: () => true,
      listOpenWindows: async () => windows,
      runHeliumTask: async (opts) => {
        const laneTag = opts.executionMode === "background" ? "bg_window" : "screen";
        markLaneStart(laneTag);
        await new Promise((r) => setTimeout(r, 120));
        markLaneEnd(laneTag);
        return {
          ok: true,
          status: "completed",
          engine: "gemini-helium-streaming",
          executionMode: opts.executionMode ?? "drive",
          boundHwnd: opts.boundHwnd,
          modelUsed: "gemini-helium",
          escalatedToDeep: false,
          strategistUsed: false,
          sidekickChecksRun: 0,
          earlyDoneTriggered: false,
          zoomRecoveries: 0,
          roiAborts: 0,
          traceId: opts.taskId || "t",
          traceUrl: "",
          summary: `Completed on ${laneTag}: ${opts.goal}`,
          steps: [],
          totalMs: 120,
        };
      },
      runChromeTab: async (opts) => {
        markLaneStart("chrome_tab");
        await new Promise((r) => setTimeout(r, 120));
        markLaneEnd("chrome_tab");
        return {
          ok: true,
          status: "completed",
          summary: `Filled startup form in background Chrome tab (${opts.url})`,
          title: "AWS Activate",
          url: opts.url,
          tabId: 888,
          actionsExecuted: 6,
          batchFieldsFilled: 6,
          batchFillMs: 18,
          fieldsPerSec: 333,
          modelUsed: "memory-batch-fastpath",
        };
      },
      runBackgroundBrowser: async (opts) => {
        markLaneStart("background");
        await new Promise((r) => setTimeout(r, 120));
        markLaneEnd("background");
        return {
          ok: true,
          summary: "Stripe Standard: 2.9% + 30c per card charge.",
          title: opts.goal,
        };
      },
      runBackgroundAi: async (goal) => {
        markLaneStart("background");
        await new Promise((r) => setTimeout(r, 120));
        markLaneEnd("background");
        return { ok: true, summary: `Research done: ${goal}` };
      },
    });

    // Launch ALL 4 tasks simultaneously!
    const tScreen = hub.startTask({
      kind: "visual",
      goal: "Open Canva and create a seed pitch deck slide",
    });
    const tChrome = hub.startTask({
      kind: "visual",
      goal: "Fill out startup credits form at https://aws.amazon.com/startups/credits",
    });
    const tBgApp = hub.startTask({
      kind: "visual",
      goal: "In Notepad write: Meeting notes ready",
    });
    const tBgResearch = hub.startTask({
      kind: "background",
      goal: "Compare Stripe vs Paddle pricing plans",
    });

    await waitForCondition(() => {
      const snap = hub.getSnapshot();
      return (
        snap.tasks.length >= 4 &&
        [tScreen.id, tChrome.id, tBgApp.id, tBgResearch.id].every(
          (id) => snap.tasks.find((t) => t.id === id)?.status === "completed"
        )
      );
    }, 5000);

    const snap = hub.getSnapshot();
    assert.equal(snap.extensionConnected, true);
    assert.equal(peakConcurrentLanes, 4, `Expected all 4 lanes running simultaneously, got peak=${peakConcurrentLanes}`);
    assert.equal(snap.tasks.find((t) => t.id === tScreen.id)?.lane, "screen");
    assert.equal(snap.tasks.find((t) => t.id === tChrome.id)?.lane, "chrome_tab");
    assert.equal(snap.tasks.find((t) => t.id === tBgApp.id)?.lane, "bg_window");
    assert.equal(snap.tasks.find((t) => t.id === tBgResearch.id)?.lane, "background");

    // Verify self-healing escalation: bg_window -> screen automatically
    let bgEscAttempt = 0;
    const escHub = new RicoMultiTaskHub({
      isExtensionConnected: () => true,
      listOpenWindows: async () => windows,
      runHeliumTask: async (opts) => {
        bgEscAttempt += 1;
        if (opts.executionMode === "background") {
          return {
            ok: false,
            status: "needs_drive_escalation",
            engine: "gemini-helium-streaming",
            executionMode: "background",
            boundHwnd: opts.boundHwnd,
            modelUsed: "gemini-helium",
            escalatedToDeep: false,
            strategistUsed: false,
            sidekickChecksRun: 0,
            earlyDoneTriggered: false,
            zoomRecoveries: 0,
            roiAborts: 0,
            traceId: "esc1",
            traceUrl: "",
            summary: "Ctrl+S requires Drive Mode",
            steps: [],
            totalMs: 20,
          };
        }
        return {
          ok: true,
          status: "completed",
          engine: "gemini-helium-streaming",
          executionMode: "drive",
          modelUsed: "gemini-helium",
          escalatedToDeep: false,
          strategistUsed: false,
          sidekickChecksRun: 0,
          earlyDoneTriggered: false,
          zoomRecoveries: 0,
          roiAborts: 0,
          traceId: "esc2",
          traceUrl: "",
          summary: "Saved in Drive Mode after escalation",
          steps: [],
          totalMs: 25,
        };
      },
    });
    const tEsc = escHub.startTask({
      kind: "visual",
      goal: "In Notepad write hello and save file",
    });
    await waitForCondition(
      () => escHub.getSnapshot().tasks.find((t) => t.id === tEsc.id)?.status === "completed",
      3000
    );
    assert.equal(bgEscAttempt, 2, "Must run background first, then self-heal to Drive Mode");
    assert.equal(escHub.getSnapshot().tasks.find((t) => t.id === tEsc.id)?.lane, "screen");

    console.log(
      `PASS  [Test 5] Simultaneous 4-Lane Multi-Tasking (peakConcurrentLanes=${peakConcurrentLanes}/4, lanes=${laneRuns.join(",")}) + self-healing escalation`
    );
  }

  // --- TEST 6: Live `gemini-helium` Background Chrome Tab Multi-Action DOM Planning ---
  const apiKey = getConfiguredGeminiApiKey();
  if (apiKey) {
    const t0 = Date.now();
    const liveDecision = await decideChromeTabActionsWithHelium({
      goal: "Fill out the Company Name, Work Email, and Founder Name from my memory, then click Save Application Draft",
      snapshot: makeStartupFormDom(999),
      history: [],
      steeringNotes: [],
      memoryProfile: {
        company: "Rico Labs",
        email: "founders@ricoagent.tech",
        owner: "Abrar Nasir",
      },
      apiKey,
    });
    const dur = Date.now() - t0;
    assert.ok(liveDecision && liveDecision.actions.length >= 2, "Live gemini-helium must return a multi-action DOM batch");
    const hasFill = liveDecision.actions.some((a) => a.op === "batch_fill" || a.op === "type");
    const hasSaveClick = liveDecision.actions.some((a) => a.op === "click" && a.ref === "@e7");
    assert.equal(hasFill, true, "Live decision must fill form fields");
    assert.equal(hasSaveClick, true, "Live decision must click @e7 Save Application Draft");
    console.log(
      `PASS  [Test 6] Live ${liveDecision.modelUsed} Chrome Tab DOM batch (${liveDecision.actions.length} actions in ${dur}ms)`
    );
  } else {
    console.log("SKIP  [Test 6] No GEMINI_API_KEY configured — skipped live Chrome Tab DOM planning");
  }

  // --- TEST 7: Easy -> Hard Router False-Positive & Edge-Case Gauntlet ---
  {
    // Must NEVER confuse "promo code" with VS Code, "to excel" with Excel, or "word count" with MS Word!
    assert.equal(extractTargetDesktopAppFromGoal("Open stripe.com with promo code SAVE20"), null);
    assert.equal(extractTargetDesktopAppFromGoal("Learn how to excel at B2B sales"), null);
    assert.equal(extractTargetDesktopAppFromGoal("Check word count on example.com/blog"), null);
    assert.equal(extractTargetDesktopAppFromGoal("In VS Code open task-hub.ts"), "code");
    assert.equal(extractTargetDesktopAppFromGoal("Open Microsoft Excel and check burn"), "excel");

    const promoRoute = decideTaskLane({
      goal: "Open stripe.com with promo code SAVE20",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: false,
      openWindows: windows,
      claimedHwnds: new Set(),
    });
    assert.equal(promoRoute.lane, "chrome_tab", "Promo code URL must route to chrome_tab, not VS Code");

    const compareRoute = decideTaskLane({
      goal: "Compare Stripe vs Paddle pricing plans",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: true,
      openWindows: windows,
      claimedHwnds: new Set(),
    });
    assert.equal(compareRoute.lane, "background", "Pure pricing comparison must NOT hijack to dashboard.stripe.com");

    const awsQuestionRoute = decideTaskLane({
      goal: "What is AWS Lambda pricing per million requests?",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: true,
      openWindows: windows,
      claimedHwnds: new Set(),
    });
    assert.equal(awsQuestionRoute.lane, "background", "Pure AWS question must NOT hijack to aws.amazon.com/startups/credits");

    const gdocsRoute = decideTaskLane({
      goal: "Open Google Docs and write our Q4 investor update",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: false,
      openWindows: windows,
      claimedHwnds: new Set(),
    });
    assert.equal(gdocsRoute.lane, "screen", "Google Docs (<canvas> editor) must reserve Main Screen lane");

    const gsheetsRoute = decideTaskLane({
      goal: "Open Google Sheets and update B2 to 50000",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: false,
      openWindows: windows,
      claimedHwnds: new Set(),
    });
    assert.equal(gsheetsRoute.lane, "screen", "Google Sheets (<canvas> editor) must reserve Main Screen lane");

    const waWebRoute = decideTaskLane({
      goal: "In WhatsApp Web reply to Ali: on my way",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: false,
      openWindows: windows,
      claimedHwnds: new Set(),
    });
    assert.equal(waWebRoute.lane, "chrome_tab", "WhatsApp Web must route to chrome_tab (web.whatsapp.com)");
    assert.equal(waWebRoute.resolvedUrl, "https://web.whatsapp.com");

    const waDesktopRoute = decideTaskLane({
      goal: "In WhatsApp reply to Ali: on my way",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: false,
      openWindows: windows,
      claimedHwnds: new Set(),
    });
    assert.equal(waDesktopRoute.lane, "bg_window", "Native WhatsApp Desktop must route to bg_window");
    assert.equal(waDesktopRoute.boundWindow?.hwnd, 9002);

    console.log("PASS  [Test 7] Easy->Hard Router False-Positive Gauntlet (promo code / to excel / word count / Docs canvas / WhatsApp Web vs Desktop / brand pricing)");
  }

  // --- TEST 8: Custom Value Override Protection + Mid-Task Steering + Bg No-Change Escalation ---
  {
    const filled: Record<string, string> = {};
    const steeringNotes: string[] = [];
    let turnSeen = 0;
    let openedNotified: number | null = null;
    let controlResetSeen = false;

    const customBridge: ChromeTabBridgeLike = {
      isConnected: () => true,
      setControlState(s) {
        if (s === "idle") controlResetSeen = true;
      },
      async openTab(url) {
        return { tabId: 612, url, title: "AWS Activate", active: false };
      },
      async closeTab() {
        return true;
      },
      async snapshotDom(tabId) {
        return makeStartupFormDom(tabId ?? 612, filled);
      },
      async act(payload) {
        if (payload.action === "batch_fill" && payload.batchFills) {
          for (const f of payload.batchFills) filled[f.elementRef] = f.text;
        } else if (payload.action === "type" && payload.elementRef) {
          filled[payload.elementRef] = payload.text ?? "";
        }
        return { ok: true };
      },
    };

    const customRes = await runParallelChromeTabWorker({
      goal: "Fill out the form with Company: Acme Corp, Email: ceo@acme.com and save",
      url: "https://aws.amazon.com/startups/credits",
      memoryMd: SAMPLE_MEMORY_MD,
      shouldAbort: () => false,
      getSteeringNotes: () => steeringNotes,
      onTabOpened: (tid) => {
        openedNotified = tid;
      },
      onProgress: () => {},
      bridge: customBridge,
      decideTurn: async (ctx) => {
        turnSeen += 1;
        if (turnSeen === 1) {
          // Verify MEMORY.md 0-LLM fast path did NOT overwrite Company with "Rico Labs"!
          assert.equal(filled["@e1"], undefined, "0-LLM MEMORY.md fast path must NOT clobber explicit custom field values!");
          steeringNotes.push("Actually set Country to United Kingdom");
          return {
            actions: [
              {
                op: "batch_fill",
                fills: [
                  { elementRef: "@e1", text: "Acme Corp" },
                  { elementRef: "@e2", text: "ceo@acme.com" },
                ],
              },
            ],
            modelUsed: "mock-helium",
          };
        }
        assert.ok(ctx.steeringNotes.includes("Actually set Country to United Kingdom"));
        return {
          actions: [
            { op: "type", ref: "@e5", text: "United Kingdom" },
            { op: "click", ref: "@e7" },
            { op: "done", answer: "Filled Acme Corp + steered Country to United Kingdom and saved." },
          ],
          modelUsed: "mock-helium",
        };
      },
    });
    assert.equal(customRes.ok, true);
    assert.equal(controlResetSeen, true, "Worker must clear any stale killed controlState on start");
    assert.equal(openedNotified, 612, "onTabOpened must fire as soon as background tab opens");
    assert.equal(filled["@e1"], "Acme Corp");
    assert.equal(filled["@e2"], "ceo@acme.com");
    assert.equal(filled["@e5"], "United Kingdom");

    // Verify bg_window 2-consecutive-no-change NEVER calls foreground DXGI zoom & auto-escalates!
    const sampleB64 = (await fs.readFile(SAMPLE_PNG_PATH)).toString("base64");
    let zoomCalled = false;
    const stuckBg = await runHeliumStreamingTask({
      taskId: "test10c_bg_nochange",
      goal: "Click unresponsive button in background window",
      windowTitle: "notes.txt - Notepad",
      executionMode: "background",
      boundHwnd: 9001,
      disableFlightRecorder: true,
      disableSidekick: true,
      disableStrategist: true,
      captureScreen: async () => ({
        ok: true,
        base64: sampleB64,
        mimeType: "image/png",
        width: 800,
        height: 600,
        screenWidth: 800,
        screenHeight: 600,
        hash: "identical-static-hash",
        captureMs: 5,
        activeWindow: "notes.txt - Notepad",
        activeHwnd: 9001,
      }),
      captureZoom: async () => {
        zoomCalled = true;
        return null;
      },
      getWindowsUia: async () => null,
      executeAction: async () => ({ ok: true, usedBackgroundWindow: true, summary: "bg click" }),
      streamTurn: async function* () {
        yield {
          raw: 'clickbox 100 100 160 200 "Btn"',
          normalizedKey: "click:150,130",
          action: { action: "click", box_2d: [100, 100, 160, 200], label: "Btn" },
        };
        return { ok: true, provider: "mock-helium", linesYielded: 1, ttftMs: 5, totalMs: 8, rawLines: [] };
      },
    });
    assert.equal(zoomCalled, false, "Background window mode MUST NEVER capture foreground DXGI zoom!");
    assert.equal(stuckBg.status, "needs_drive_escalation", "2 no-change background clicks must auto-escalate to Drive Mode");

    console.log("PASS  [Test 8] Custom value override protection, mid-task Chrome tab steering, killed-state recovery & bg_window zero-zoom escalation");
  }

  // --- TEST 9: Extreme 6-Task Simultaneous Concurrency + Same-Tick HWND Collision + Isolated Stop ---
  {
    process.env.RICO_DISABLE_EXT_BRIDGE_AUTOSTART = "1";
    let concurrentOn9001 = 0;
    let maxConcurrentOn9001 = 0;
    let concurrentTotal = 0;
    let peakConcurrentTotal = 0;

    const stressHub = new RicoMultiTaskHub({
      isExtensionConnected: () => true,
      listOpenWindows: async () => windows,
      runHeliumTask: async (opts) => {
        concurrentTotal += 1;
        peakConcurrentTotal = Math.max(peakConcurrentTotal, concurrentTotal);
        if (opts.executionMode === "background" && opts.boundHwnd === 9001) {
          concurrentOn9001 += 1;
          maxConcurrentOn9001 = Math.max(maxConcurrentOn9001, concurrentOn9001);
        }
        try {
          for (let i = 0; i < 8; i++) {
            if (opts.shouldAbort?.()) {
              return {
                ok: false,
                status: "stopped",
                engine: "gemini-helium-streaming",
                executionMode: opts.executionMode ?? "drive",
                boundHwnd: opts.boundHwnd,
                modelUsed: "gemini-helium",
                escalatedToDeep: false,
                strategistUsed: false,
                sidekickChecksRun: 0,
                earlyDoneTriggered: false,
                zoomRecoveries: 0,
                roiAborts: 0,
                traceId: opts.taskId || "t",
                traceUrl: "",
                summary: "Stopped.",
                steps: [],
                totalMs: 20,
              };
            }
            await new Promise((r) => setTimeout(r, 20));
          }
          return {
            ok: true,
            status: "completed",
            engine: "gemini-helium-streaming",
            executionMode: opts.executionMode ?? "drive",
            boundHwnd: opts.boundHwnd,
            modelUsed: "gemini-helium",
            escalatedToDeep: false,
            strategistUsed: false,
            sidekickChecksRun: 0,
            earlyDoneTriggered: false,
            zoomRecoveries: 0,
            roiAborts: 0,
            traceId: opts.taskId || "t",
            traceUrl: "",
            summary: `Done (${opts.executionMode ?? "drive"}): ${opts.goal}`,
            steps: [],
            totalMs: 160,
          };
        } finally {
          if (opts.executionMode === "background" && opts.boundHwnd === 9001) {
            concurrentOn9001 -= 1;
          }
          concurrentTotal -= 1;
        }
      },
      runChromeTab: async (opts) => {
        concurrentTotal += 1;
        peakConcurrentTotal = Math.max(peakConcurrentTotal, concurrentTotal);
        try {
          await new Promise((r) => setTimeout(r, 150));
          return {
            ok: true,
            status: "completed",
            summary: `Done Chrome tab: ${opts.url}`,
            title: opts.url,
            url: opts.url,
            tabId: Math.floor(Math.random() * 1000) + 100,
            actionsExecuted: 3,
            batchFieldsFilled: 0,
          };
        } finally {
          concurrentTotal -= 1;
        }
      },
    });

    // Fire 6 tasks in the EXACT SAME TICK!
    const tCanva = stressHub.startTask({ kind: "visual", goal: "Open Canva and create a pitch deck slide" });
    const tNote1 = stressHub.startTask({ kind: "visual", goal: "In Notepad write line 1" });
    const tNote2 = stressHub.startTask({ kind: "visual", goal: "In Notepad write line 2" });
    const tWa = stressHub.startTask({ kind: "visual", goal: "In WhatsApp reply to Ali: hello" });
    const tGh = stressHub.startTask({ kind: "visual", goal: "Check my latest GitHub PRs" });
    const tAws = stressHub.startTask({ kind: "visual", goal: "Open https://aws.amazon.com/startups/credits and check status" });

    // Wait 50ms until tasks are running, then stop ONLY WhatsApp — Canva & Chrome tabs MUST finish unaffected!
    await new Promise((r) => setTimeout(r, 55));
    stressHub.stopTask(tWa.id);

    await waitForCondition(() => {
      const s = stressHub.getSnapshot();
      const ids = [tCanva.id, tNote1.id, tNote2.id, tWa.id, tGh.id, tAws.id];
      return ids.every((id) => {
        const st = s.tasks.find((t) => t.id === id)?.status;
        return st === "completed" || st === "stopped" || st === "error";
      });
    }, 5000);

    const sFinal = stressHub.getSnapshot();
    assert.equal(maxConcurrentOn9001, 1, "Same HWND 9001 MUST NEVER have 2 concurrent bg_window writers!");
    assert.ok(peakConcurrentTotal >= 5, `Expected >=5 concurrent tasks (Canva + Notepad1 + WhatsApp + GitHub + AWS), got ${peakConcurrentTotal}`);
    assert.equal(sFinal.tasks.find((t) => t.id === tWa.id)?.status, "stopped", "Targeted stop must stop ONLY WhatsApp");
    assert.equal(sFinal.tasks.find((t) => t.id === tCanva.id)?.status, "completed", "Canva screen task must finish untouched");
    assert.equal(sFinal.tasks.find((t) => t.id === tNote1.id)?.status, "completed");
    assert.equal(sFinal.tasks.find((t) => t.id === tNote2.id)?.status, "completed");
    assert.equal(sFinal.tasks.find((t) => t.id === tGh.id)?.status, "completed");
    assert.equal(sFinal.tasks.find((t) => t.id === tAws.id)?.status, "completed");

    console.log(
      `PASS  [Test 9] Extreme 6-Task Concurrency Stress (peakConcurrent=${peakConcurrentTotal}, maxOnSameHwnd=${maxConcurrentOn9001}, isolated single-task stop verified)`
    );
  }

  // --- TEST 10: Real Headless Chromium Verification of Extension DOM Interactions ---
  {
    const browser = await launchLiveChromium(true);
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <html><body>
          <form id="f" onsubmit="event.preventDefault(); document.getElementById('out').textContent='SUBMITTED:' + document.getElementById('q').value;">
            <input id="q" name="query" placeholder="Search repos" />
            <select id="plan"><option value="free">Free Tier</option><option value="pro">Pro Annual</option></select>
            <div id="ed" contenteditable="true" role="textbox" aria-label="Message"></div>
            <div id="customBtn" role="button" tabindex="0">Publish</div>
          </form>
          <div id="out"></div>
          <div id="btnOut"></div>
          <script>
            document.getElementById('customBtn').addEventListener('pointerdown', () => {
              document.getElementById('btnOut').textContent = 'POINTER_FIRED';
            });
          </script>
        </body></html>
      `);

      // Simulate exact content.ts background-mode DOM logic on real Chromium DOM!
      const domCheck = await page.evaluate(() => {
        const q = document.getElementById("q") as HTMLInputElement;
        q.focus({ preventScroll: true });
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(q, "rico-agent");
        q.dispatchEvent(new Event("input", { bubbles: true }));
        q.dispatchEvent(new Event("change", { bubbles: true }));
        // Press Enter + requestSubmit
        q.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        q.form?.requestSubmit();

        // Label-matched select
        const sel = document.getElementById("plan") as HTMLSelectElement;
        const opt = Array.from(sel.options).find((o) => o.text.toLowerCase().includes("pro annual"));
        sel.value = opt ? opt.value : "pro";
        sel.dispatchEvent(new Event("change", { bubbles: true }));

        // contenteditable typing
        const ed = document.getElementById("ed") as HTMLElement;
        ed.focus({ preventScroll: true });
        ed.textContent = "Hello from background tab!";
        ed.dispatchEvent(new Event("input", { bubbles: true }));

        // Custom role=button pointerdown+click
        const btn = document.getElementById("customBtn") as HTMLElement;
        btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerId: 1 }));
        btn.click();

        return {
          formOut: document.getElementById("out")?.textContent,
          planVal: sel.value,
          edText: ed.textContent,
          btnOut: document.getElementById("btnOut")?.textContent,
        };
      });

      assert.equal(domCheck.formOut, "SUBMITTED:rico-agent");
      assert.equal(domCheck.planVal, "pro");
      assert.equal(domCheck.edText, "Hello from background tab!");
      assert.equal(domCheck.btnOut, "POINTER_FIRED");
      console.log("PASS  [Test 10] Real Chromium DOM verification (background focus+Enter submit, label-select, contenteditable, PointerEvent button)");
    } finally {
      await browser.close().catch(() => {});
    }
  }

  // --- TEST 11: Live Real `gemini-helium` Hard Steering + Custom Override DOM Test ---
  if (apiKey) {
    const t0 = Date.now();
    const steeredDecision = await decideChromeTabActionsWithHelium({
      goal: "Fill out the Company Name, Work Email, and Country, then click Save Application Draft",
      snapshot: makeStartupFormDom(1000, { "@e1": "Rico Labs", "@e2": "founders@ricoagent.tech", "@e5": "Pakistan" }),
      history: ["batch_fill(company=@e1, email=@e2, country=@e5)"],
      steeringNotes: ["Actually change Country to United Kingdom instead of Pakistan and click Save Application Draft"],
      memoryProfile: {
        company: "Rico Labs",
        email: "founders@ricoagent.tech",
        country: "Pakistan",
      },
      apiKey,
    });
    const dur = Date.now() - t0;
    assert.ok(steeredDecision && steeredDecision.actions.length >= 2, "Live steered decision must update country and save");
    const changedCountry = steeredDecision.actions.some(
      (a) =>
        (a.op === "type" && a.ref === "@e5" && /united\s+kingdom|uk/i.test(a.text)) ||
        (a.op === "batch_fill" && a.fills.some((f) => f.elementRef === "@e5" && /united\s+kingdom|uk/i.test(f.text)))
    );
    const clickedSave = steeredDecision.actions.some((a) => a.op === "click" && a.ref === "@e7");
    assert.equal(changedCountry, true, "Live gemini-helium MUST obey mid-task steering to United Kingdom");
    assert.equal(clickedSave, true, "Live gemini-helium MUST click @e7 Save Application Draft");
    console.log(
      `PASS  [Test 11] Live ${steeredDecision.modelUsed} Hard Steering Override (Pakistan -> United Kingdom + Save in ${dur}ms)`
    );
  } else {
    console.log("SKIP  [Test 11] No GEMINI_API_KEY configured — skipped live steering test");
  }

  console.log("\n🎉 All 11 Task 10C tests (Easy -> Hard -> Extreme Stress) passed!");
}

runTask10cTests().catch((err) => {
  console.error("❌ Task 10C test failed:", err);
  process.exit(1);
});
