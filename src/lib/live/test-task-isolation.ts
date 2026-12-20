import assert from "node:assert/strict";
import { decideTaskLane } from "./lane-router";
import { runParallelChromeTabWorker, type ChromeTabBridgeLike } from "./chrome-tab-worker";
import { runHeliumStreamingTask } from "./helium-streaming-engine";
import { RicoMultiTaskHub } from "./task-hub";
import { parseTargetedStopCommand } from "./user-intent-guard";

async function run() {
  console.log("=== Task Isolation, Per-Task Mouse/Keyboard, Anti-OpenCode Paste & Targeted Stop Tests ===");

  // 1. Targeted stop parser covers all natural phrasings
  {
    assert.deepEqual(parseTargetedStopCommand("stop the game"), { kind: "target", query: "game" });
    assert.deepEqual(parseTargetedStopCommand("stop playing"), { kind: "target", query: "game" });
    assert.deepEqual(parseTargetedStopCommand("cancel muse.ai"), { kind: "target", query: "muse.ai" });
    assert.deepEqual(parseTargetedStopCommand("stop the password game"), {
      kind: "target",
      query: "password game",
    });
    assert.deepEqual(parseTargetedStopCommand("stop this task"), { kind: "current" });
    assert.deepEqual(parseTargetedStopCommand("stop the current task"), { kind: "current" });
    assert.deepEqual(parseTargetedStopCommand("stop task 2"), { kind: "index", index: 2 });
    assert.deepEqual(parseTargetedStopCommand("cancel the third task"), { kind: "index", index: 3 });
    assert.deepEqual(parseTargetedStopCommand("stop the last task"), { kind: "index", index: -1 });
    assert.deepEqual(parseTargetedStopCommand("stop everything"), { kind: "all" });
    assert.deepEqual(parseTargetedStopCommand("stop all tasks"), { kind: "all" });
    assert.deepEqual(parseTargetedStopCommand("stop"), { kind: "bare_stop" });
    assert.equal(parseTargetedStopCommand("stop talking"), null);
    assert.equal(parseTargetedStopCommand("don't stop"), null);
    assert.equal(parseTargetedStopCommand("stop scrolling"), null);
    console.log("PASS 1: parseTargetedStopCommand handles targeted, indexed, current, and global stops");
  }

  // 2. 5 concurrent tasks -> stop ONLY 1 specific task at a time (other 4 stay alive!)
  {
    const abortEvents: string[] = [];
    const resolvers = new Map<string, () => void>();
    const makeBlockingRunner = (label: string) =>
      (signal?: AbortSignal) =>
        new Promise<void>((resolve) => {
          const done = () => {
            resolvers.delete(label);
            resolve();
          };
          resolvers.set(label, done);
          if (signal) {
            signal.addEventListener(
              "abort",
              () => {
                abortEvents.push(label);
                done();
              },
              { once: true }
            );
          }
        });

    const hub = new RicoMultiTaskHub({
      isExtensionConnected: () => true,
      listOpenWindows: async () => [
        {
          hwnd: 4444,
          title: "Untitled - Notepad",
          process_name: "Notepad.exe",
          x: 0,
          y: 0,
          width: 800,
          height: 600,
          is_foreground: false,
        },
      ],
      runHeliumTask: async (opts) => {
        const tag = opts.executionMode === "background" ? "notepad" : "ludo_game";
        await makeBlockingRunner(tag)(opts.abortSignal);
        return {
          ok: !opts.shouldAbort?.(),
          status: opts.shouldAbort?.() ? "stopped" : "completed",
          engine: "gemini-helium-streaming",
          executionMode: opts.executionMode,
          boundHwnd: opts.boundHwnd,
          modelUsed: "mock",
          escalatedToDeep: false,
          strategistUsed: false,
          sidekickChecksRun: 0,
          earlyDoneTriggered: false,
          zoomRecoveries: 0,
          roiAborts: 0,
          traceId: opts.taskId || "t",
          traceUrl: "",
          summary: opts.shouldAbort?.() ? "Stopped." : "Done.",
          steps: [],
          totalMs: 10,
        };
      },
      runChromeTab: async (opts) => {
        const tag = opts.url.includes("muse.ai") ? "muse" : "password_game";
        await makeBlockingRunner(tag)(opts.abortSignal);
        return {
          ok: !opts.shouldAbort(),
          status: opts.shouldAbort() ? "stopped" : "completed",
          summary: opts.shouldAbort() ? "Stopped." : "Done.",
          title: tag,
          url: opts.url,
          tabId: tag === "muse" ? 101 : 102,
          actionsExecuted: 1,
          batchFieldsFilled: 0,
        };
      },
      runBackgroundAi: async (_goal, shouldAbort) => {
        await new Promise<void>((resolve) => {
          const check = setInterval(() => {
            if (shouldAbort()) {
              clearInterval(check);
              abortEvents.push("stripe_research");
              resolve();
            }
          }, 15);
          resolvers.set("stripe_research", () => {
            clearInterval(check);
            resolve();
          });
        });
        return { ok: !shouldAbort(), summary: shouldAbort() ? "Stopped." : "Done." };
      },
    });

    const t1 = hub.startTask({ kind: "visual", goal: "Play Ludo on screen" });
    const t2 = hub.startTask({ kind: "visual", goal: "Send a message on muse.ai to Wasiq" });
    const t3 = hub.startTask({ kind: "visual", goal: "Play the password game on neal.fun" });
    const t4 = hub.startTask({ kind: "visual", goal: "In Notepad write Q4 burn summary" });
    const t5 = hub.startTask({ kind: "background", goal: "Compare Stripe vs Paddle pricing" });

    await new Promise((r) => setTimeout(r, 60));
    assert.equal(hub.getSnapshot().activeCount, 5, "All 5 tasks should be running concurrently");

    // 2A. Stop non-existent query -> stops NOTHING (all 5 still alive!)
    const missRes = hub.stopTasks({ target: "photoshop" });
    assert.equal(missRes.stoppedTasks.length, 0);
    assert.equal(missRes.snapshot.activeCount, 5);

    // 2B. Stop ONLY "muse" -> 4 others keep running!
    const stopMuse = hub.stopTasks({ target: "muse" });
    assert.equal(stopMuse.stoppedTasks.length, 1);
    assert.equal(stopMuse.stoppedTasks[0].id, t2.id);
    assert.equal(stopMuse.snapshot.activeCount, 4);
    assert.ok(abortEvents.includes("muse"), "muse AbortSignal fired immediately");
    assert.ok(!abortEvents.includes("ludo_game"), "Ludo game must stay alive");

    // 2C. Stop ONLY "this task" (currentOnly, foreground screen task = Ludo game) -> 3 others keep running!
    const stopCurrent = hub.stopTasks({ currentOnly: true });
    assert.equal(stopCurrent.stoppedTasks.length, 1);
    assert.equal(stopCurrent.stoppedTasks[0].id, t1.id);
    assert.equal(stopCurrent.snapshot.activeCount, 3);
    assert.ok(abortEvents.includes("ludo_game"), "Ludo AbortSignal fired immediately");

    // 2D. Stop ONLY task #2 of remaining active tasks (Notepad) -> 2 others keep running!
    const stopIdx2 = hub.stopTasks({ index: 2 });
    assert.equal(stopIdx2.stoppedTasks.length, 1);
    assert.equal(stopIdx2.stoppedTasks[0].id, t4.id);
    assert.equal(stopIdx2.snapshot.activeCount, 2);

    // 2E. Stop ONLY "password game" -> Stripe research still running!
    const stopPw = hub.stopTasks({ target: "password game" });
    assert.equal(stopPw.stoppedTasks.length, 1);
    assert.equal(stopPw.stoppedTasks[0].id, t3.id);
    assert.equal(stopPw.snapshot.activeCount, 1);

    // 2F. Stop remaining task by exact ID
    const stopLast = hub.stopTasks({ taskId: t5.id });
    assert.equal(stopLast.stoppedTasks.length, 1);
    assert.equal(stopLast.snapshot.activeCount, 0);

    // Clean up any leftover intervals
    for (const fn of Array.from(resolvers.values())) fn();
    await new Promise((r) => setTimeout(r, 30));
    console.log("PASS 2: 5 concurrent tasks -> targeted stop (name, currentOnly, index, taskId) stops ONLY the chosen task");
  }

  // 3. Dedicated per-tab isolation & existing-tab reuse (muse.ai + game NEVER overlap, works without tab active!)
  {
    // Verify muse.ai routes to chrome_tab (extension on) and background_browser (screen busy & extension off)
    const museChrome = decideTaskLane({
      goal: "Send a message on muse.ai saying hello",
      requestedKind: "visual",
      extensionConnected: true,
      screenBusy: true,
      openWindows: [],
      claimedHwnds: new Set(),
    });
    assert.equal(museChrome.lane, "chrome_tab");
    assert.equal(museChrome.keepsMouseFree, true);

    const museOffline = decideTaskLane({
      goal: "Send a message on muse.ai saying hello",
      requestedKind: "visual",
      extensionConnected: false,
      screenBusy: true,
      openWindows: [],
      claimedHwnds: new Set(),
    });
    assert.equal(museOffline.lane, "background");
    assert.equal(museOffline.kind, "background_browser");
    assert.equal(museOffline.keepsMouseFree, true);

    // Verify two concurrent Chrome Tab workers attach to DIFFERENT exclusive tabIds & never cross-type!
    const typedByTab = new Map<number, string[]>();
    const claimed = new Set<number>();
    const fakeBridge: ChromeTabBridgeLike = {
      isConnected: () => true,
      listTabs: async () => [
        { tabId: 501, windowId: 1, url: "https://muse.ai/chat", title: "Muse AI", active: false },
      ],
      openTab: async (url) => ({ tabId: 502, url, title: "Password Game", active: false }),
      closeTab: async () => true,
      snapshotDom: async (tabId) => ({
        tabId: tabId ?? -1,
        url: tabId === 501 ? "https://muse.ai/chat" : "https://neal.fun/password-game/",
        title: tabId === 501 ? "Muse AI" : "The Password Game",
        capturedAt: new Date().toISOString(),
        elements: [
          {
            ref: "@e1",
            tag: "div",
            role: "textbox",
            label: tabId === 501 ? "Message Muse" : "Choose a password",
            sensitive: false,
            bounds: { x: 10, y: 10, width: 300, height: 40 },
          },
        ],
      }),
      act: async (payload) => {
        const tid = payload.tabId ?? -1;
        const arr = typedByTab.get(tid) ?? [];
        arr.push(payload.text || payload.action);
        typedByTab.set(tid, arr);
        return { ok: true };
      },
    };

    const [museRes, gameRes] = await Promise.all([
      runParallelChromeTabWorker({
        goal: "Message Muse AI: Hi Muse team",
        url: "https://muse.ai",
        bridge: fakeBridge,
        claimedTabIds: claimed,
        onTabOpened: (tid) => claimed.add(tid),
        shouldAbort: () => false,
        onProgress: () => {},
        decideTurn: async ({ history }) =>
          history.length === 0
            ? { actions: [{ op: "type", ref: "@e1", text: "Hi Muse team" }] }
            : { actions: [{ op: "done", answer: "Sent Muse message." }] },
      }),
      runParallelChromeTabWorker({
        goal: "Play Password Game",
        url: "https://neal.fun/password-game/",
        bridge: fakeBridge,
        claimedTabIds: claimed,
        onTabOpened: (tid) => claimed.add(tid),
        shouldAbort: () => false,
        onProgress: () => {},
        decideTurn: async ({ history }) =>
          history.length === 0
            ? { actions: [{ op: "type", ref: "@e1", text: "May12345!" }] }
            : { actions: [{ op: "done", answer: "Played turn." }] },
      }),
    ]);

    assert.equal(museRes.ok, true);
    assert.equal(museRes.tabId, 501, "Muse reused existing background tab 501 without needing it focused");
    assert.equal(gameRes.ok, true);
    assert.equal(gameRes.tabId, 502, "Password Game got its own dedicated tab 502");
    assert.deepEqual(typedByTab.get(501), ["Hi Muse team"], "Muse tab received ONLY Muse text");
    assert.deepEqual(typedByTab.get(502), ["May12345!"], "Game tab received ONLY Game text");
    console.log("PASS 3: Dedicated per-tab virtual mouse/keyboard isolation & background tab reuse verified");
  }

  // 4. Anti-OpenCode guard & consecutive-error bailout (NEVER pastes into OpenCode, NEVER loops forever!)
  {
    let seenForbidden: string[] = [];
    let callCount = 0;
    const res = await runHeliumStreamingTask({
      taskId: "test_opencode_guard",
      goal: "Play the Password Game and paste password",
      maxSteps: 10,
      disableFlightRecorder: true,
      disableSidekick: true,
      disableStrategist: true,
      captureScreen: async () => ({
        ok: true,
        base64: "AAAA",
        mimeType: "image/jpeg",
        width: 1024,
        height: 576,
        screenWidth: 1920,
        screenHeight: 1080,
        hash: `h${callCount}`,
        captureMs: 5,
        activeWindow: "OpenCode — RicoAgent",
        activeHwnd: 9999,
      }),
      streamTurn: async function* () {
        yield {
          raw: 'paste "secret123"',
          normalizedKey: 'paste:"secret123"',
          action: { action: "paste", text: "secret123" },
        };
        return {
          ok: true,
          provider: "mock",
          linesYielded: 1,
          ttftMs: 5,
          totalMs: 10,
          rawLines: ['paste "secret123"'],
        };
      },
      executeAction: async (_act, ctx) => {
        callCount += 1;
        seenForbidden = ctx.forbiddenProcesses ?? [];
        return {
          ok: false,
          wrongWindow: true,
          summary: "Refused OS input — foreground window 'OpenCode' is unrelated.",
          error: "wrong_window",
        };
      },
    });

    assert.ok(seenForbidden.includes("opencode"), "Non-OpenCode tasks MUST forbid pasting/typing into OpenCode");
    assert.equal(res.status, "stopped", "Task must pause/stop cleanly instead of pasting into OpenCode or looping 10 turns");
    assert.equal(callCount, 2, "Must stop cleanly after 2 wrong_window refusals, never looping endlessly");
    assert.match(res.summary, /OpenCode|Paused/i);
    console.log("PASS 4: Anti-OpenCode paste/type guard + clean pause verified (zero OpenCode leaks, zero endless retries)");
  }

  console.log("\n🎉 All Task Isolation, Per-Task Input & Targeted Stop tests PASSED!");
}

run().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
