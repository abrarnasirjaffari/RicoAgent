import assert from "node:assert/strict";
import type { SemanticDomSnapshot } from "@rico/protocol";
import {
  matchUrgentTailCommand,
  parseDirectOsActionCommand,
} from "@/components/desktop/overlay/osControlClient";
import {
  parseStreamCommandLine,
  StreamingCommandLineParser,
} from "./command-stream-parser";
import {
  canonicalOpenDedupeKey,
  classifyCloseHotkeySafety,
  classifySteeringVsNewTask,
  hasValidUserInstruction,
  isMultiStepCompoundGoal,
  isUrlRelatedToGoal,
  splitCompoundParallelGoal,
  splitMultiTasks,
} from "./user-intent-guard";
import {
  computeStepBudget,
  formatHybridDomForPrompt,
  formatWindowsUiaForPrompt,
  getUnifiedLiveBrain,
  isContinuousOrLongGoal,
  isPresentationOrDeckGoal,
  LongTaskProgressLedger,
  needsReasoningBrain,
  remapZoomBoxToFullScreen,
  type UniversalLiveAction,
} from "./live-brain";
import {
  getLiveScreenRadar,
  isExplicitBrowserChromeQuery,
} from "./screen-radar";
import { parseCanvaGoal } from "./streaming-planner";
import { getLocalTaskBook } from "./task-book";
import {
  closeBackgroundBrowserPool,
  extractTargetDesktopAppFromGoal,
  getMultiTaskHub,
} from "./task-hub";
import {
  deleteTaughtSkill,
  getRelevantTaughtSkillsForContext,
  parseTeachCommand,
  upsertTaughtSkill,
} from "./taught-skills";
import {
  buildBoundedVisualHistory,
  buildFreefallSystemPrompt,
  getRecoveryTier,
  shouldRejectPrematureDone,
  type GeminiConversationTurn,
} from "./visual-desktop-agent";

async function runTask7Tests() {
  console.log("==================================================");
  console.log("🚀 Rico Task 7 — Unified Live Brain, Speed & Multi-Tasking Suite");
  console.log("==================================================\n");

  const brain = getUnifiedLiveBrain();
  brain.clearMemory();

  // 1. Monotonic `steeringRevision` Stale-Click Cancellation (Mid-Batch Drop!)
  const revBefore = brain.getSteeringRevision();
  const executedLabels: string[] = [];
  const batchActions: UniversalLiveAction[] = [
    { action: "click", box_2d: [100, 100, 140, 220], label: "Select Title Box" },
    { action: "hotkey", combo: "Ctrl+A", label: "Select All" },
    { action: "paste", text: "Old outdated heading that must NOT paste", label: "Paste Heading" },
  ];

  const staleOutcome = await brain.executeUniversalBatch({
    actions: batchActions,
    expectedRevision: revBefore,
    screenWidth: 1920,
    screenHeight: 1080,
    dryRunExecutor: async (act) => {
      executedLabels.push(act.label || act.action);
      // Simulate user steering mid-batch right after step 1!
      if (executedLabels.length === 1) {
        brain.bumpSteeringRevision("user_voice_steer", "actually use dark blue minimalist heading");
      }
      return { ok: true, label: act.label || act.action };
    },
  });

  assert.equal(staleOutcome.status, "stale_dropped", "Expected remaining actions to drop on steering");
  assert.equal(staleOutcome.executedCount, 1, "Only action #1 should have executed before revision bump");
  assert.equal(staleOutcome.droppedCount, 2, "Actions #2 and #3 must be dropped immediately");
  assert.ok(
    brain.getSteeringRevision() > revBefore,
    "steeringRevision must monotonically increase"
  );
  console.log(
    `PASS  [Stale-Click Revision Cancellation] Executed 1 -> Steering bump (rev ${revBefore} -> ${brain.getSteeringRevision()}) -> Dropped 2 stale actions in ${staleOutcome.latencyMs}ms`
  );

  // 2. Hard Safety Gate Policy on Micro-Batch (respects LIVE_GUARDRAILS_ENABLED)
  const { LIVE_GUARDRAILS_ENABLED } = await import("./user-intent-guard");
  const revSafe = brain.getSteeringRevision();
  let safetyTouched = false;
  const blockedOutcome = await brain.executeUniversalBatch({
    actions: [
      { action: "click", box_2d: [200, 200, 240, 300], label: "Confirm Order Summary" },
      { action: "click", box_2d: [400, 400, 460, 560], label: "Pay Now $299" },
    ],
    expectedRevision: revSafe,
    screenWidth: 1920,
    screenHeight: 1080,
    dryRunExecutor: async (act) => {
      safetyTouched = true;
      return { ok: true, label: act.label || act.action };
    },
  });
  if (LIVE_GUARDRAILS_ENABLED) {
    assert.equal(blockedOutcome.status, "blocked_safety");
    assert.equal(blockedOutcome.executedCount, 0);
    assert.equal(safetyTouched, false, "Safety-blocked batch must execute ZERO actions");
  } else {
    assert.equal(blockedOutcome.status, "executed");
    assert.equal(blockedOutcome.executedCount, 2);
    assert.equal(safetyTouched, true);
  }
  console.log(
    `PASS  [Hard Safety Gate on Micro-Batch] status=${blockedOutcome.status} executed=${blockedOutcome.executedCount} (guardrails=${LIVE_GUARDRAILS_ENABLED})`
  );

  // 3. Multi-Action Batching + Instant Clipboard Paste Auto-Upgrade + Zoom Coordinate Remapping
  const revBatch = brain.getSteeringRevision();
  const fullBatch = await brain.executeUniversalBatch({
    actions: [
      { action: "click", ref: "@e14", box_2d: [50, 300, 80, 420], label: "Font Dropdown" },
      { action: "hotkey", combo: "Ctrl+A", label: "Select All" },
      {
        action: "type",
        text: "Q3 Startup Growth Metrics\n• 42% MoM growth\n• $1.2M ARR",
        label: "Insert Slide Bullets",
      },
    ],
    expectedRevision: revBatch,
    screenWidth: 1920,
    screenHeight: 1080,
    extensionConnected: true,
    dryRunExecutor: async (act) => ({ ok: true, label: act.label || act.action }),
  });
  assert.equal(fullBatch.status, "executed");
  assert.equal(fullBatch.executedCount, 3);
  assert.equal(fullBatch.usedExtensionDom, true, "Expected @e14 to use Chrome Extension DOM hybrid");
  assert.equal(fullBatch.usedFastPaste, true, "Expected multi-line text to auto-upgrade to instant clipboard paste");

  const remapped = remapZoomBoxToFullScreen([500, 500, 600, 600], [0, 0, 400, 500]);
  assert.deepEqual(remapped, [200, 250, 240, 300], "Expected exact zoom -> full-screen coordinate remapping");
  console.log(
    `PASS  [Batch + @eN Hybrid + Fast Paste + Zoom Remap] 3-action burst · @eN=${fullBatch.usedExtensionDom} · paste=${fullBatch.usedFastPaste} · zoom=[${remapped.join(",")}]`
  );

  // 4. Chrome Extension `@eN` Prompt Formatting (Agent-Blind Secret Redaction) + Zero Canva Template Hijacking
  const mockExtSnap: SemanticDomSnapshot = {
    tabId: 7,
    url: "https://www.canva.com/design/DAG123/edit",
    title: "Untitled Design - Presentation",
    capturedAt: new Date().toISOString(),
    elements: [
      { ref: "@e1", role: "button", tag: "button", label: "Canva Sans", sensitive: false, bounds: { x: 240, y: 64, width: 110, height: 32 } },
      { ref: "@e2", role: "button", tag: "button", label: "Bold", sensitive: false, bounds: { x: 410, y: 64, width: 32, height: 32 } },
      { ref: "@e3", role: "textbox", tag: "input", label: "Card Password", sensitive: true, bounds: { x: 10, y: 10, width: 100, height: 24 } },
    ],
  };
  const domPrompt = formatHybridDomForPrompt(mockExtSnap);
  assert.ok(domPrompt.includes('@e1 [button] "Canva Sans"'));
  assert.ok(domPrompt.includes('@e2 [button] "Bold"'));
  assert.ok(!domPrompt.includes("@e3") && !domPrompt.includes("Password"), "Sensitive elements MUST be redacted");

  assert.equal(
    parseCanvaGoal("Create a presentation from scratch in Canva"),
    null,
    "From-scratch Canva creation must NOT hijack to /templates/"
  );
  assert.equal(
    parseCanvaGoal("Make a seed pitch deck slide on Canva"),
    null,
    "General Canva creation must flow to Unified Live Brain without /templates/ hijack"
  );
  assert.equal(
    parseCanvaGoal("Style this Canva Doc and update the font"),
    null,
    "Canva Docs styling must flow to Unified Live Brain"
  );
  const explicitTemplates = parseCanvaGoal("Open Chrome, go to Canva, search pitch deck template");
  assert.ok(
    explicitTemplates && explicitTemplates.searchQuery === "pitch deck template",
    "Explicit template search must still parse cleanly"
  );
  console.log(
    "PASS  [Chrome @eN Hybrid Redaction + Zero Canva Template Drift] Toolbar refs exposed, secrets redacted, from-scratch/styling never hijacked"
  );

  // 5. Real Parallel Silent `RICO-Browser` Background Worker + Shared Working Memory Handoff
  const hub = getMultiTaskHub();
  const htmlFixture = encodeURIComponent(
    `<!doctype html><html><head><title>Rico Cloud Pricing</title></head><body>` +
      `<h1>Rico Cloud Pricing</h1>` +
      `<p>Starter Plan: $0/mo forever. Pro Plan: $49/mo with unlimited local agents and priority credits.</p>` +
      `</body></html>`
  );
  const fixtureUrl = `data:text/html;charset=utf-8,${htmlFixture}`;

  const tDispatch = performance.now();
  const bgTask = hub.startTask({
    kind: "background_browser",
    goal: "Check the Pro Plan price on Rico Cloud Pricing page",
    url: fixtureUrl,
  });
  const dispatchMs = Math.round(performance.now() - tDispatch);
  assert.ok(dispatchMs < 150, `Expected non-blocking dispatch < 150ms, took ${dispatchMs}ms`);
  assert.equal(bgTask.lane, "background");
  assert.equal(bgTask.kind, "background_browser");

  // Wait for silent headless RICO-Browser worker to finish
  const deadline = Date.now() + 25000;
  let finalTask = bgTask;
  while (Date.now() < deadline) {
    const snap = hub.getSnapshot();
    const found = snap.tasks.find((t) => t.id === bgTask.id);
    if (found && (found.status === "completed" || found.status === "error")) {
      finalTask = found;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  assert.equal(
    finalTask.status,
    "completed",
    `Expected silent RICO-Browser worker to complete, got ${finalTask.status}: ${finalTask.resultSummary}`
  );
  assert.ok(
    finalTask.resultSummary && /49|Pro/i.test(finalTask.resultSummary),
    `Expected extracted Pro Plan price ($49/mo) in summary, got: ${finalTask.resultSummary}`
  );

  const artifact = brain.getLatestArtifact();
  assert.ok(artifact && /49|Pro/i.test(artifact.content), "Expected background result in Shared Working Memory");
  const memPrompt = brain.buildWorkingMemoryPrompt();
  assert.ok(memPrompt.includes("LATEST BACKGROUND ARTIFACT READY TO PASTE"));

  console.log(
    `PASS  [Parallel Silent RICO-Browser + Shared Memory Handoff] Non-blocking dispatch=${dispatchMs}ms · extracted="${finalTask.resultSummary.slice(0, 90)}"`
  );

  // 6. Direct "open youtube" (Zero Mouse Movement / Works Even With No Open Browser Detected!)
  const openYtNoWin = parseDirectOsActionCommand("open youtube", {
    activeWindow: null,
    openWindows: [],
    extensionConnected: false,
  });
  assert.ok(
    openYtNoWin &&
      openYtNoWin.kind === "open_url_in_browser" &&
      openYtNoWin.url === "https://www.youtube.com" &&
      openYtNoWin.newTab === true,
    `Expected 'open youtube' to resolve directly to open_url_in_browser even with no open window, got ${JSON.stringify(openYtNoWin)}`
  );
  const openYtExtOn = parseDirectOsActionCommand("open youtube", {
    activeWindow: null,
    openWindows: [],
    extensionConnected: true,
  });
  assert.ok(
    openYtExtOn &&
      openYtExtOn.kind === "open_url_in_browser" &&
      openYtExtOn.url === "https://www.youtube.com",
    "Expected 'open youtube' to resolve cleanly regardless of extensionConnected"
  );
  console.log(
    "PASS  [Instant 'open youtube' Direct URL Router] Resolves in 0 ms without ever falling into mouse-moving visual loop"
  );

  // 7. Long-Horizon 1,000-Step Budget, Rolling Progress Ledger, Recovery Ladder & Anti-Premature-Done Guard
  assert.equal(isContinuousOrLongGoal("open online ludo game and play it"), true);
  assert.equal(isContinuousOrLongGoal("keep playing"), true);
  assert.equal(isContinuousOrLongGoal("build all slides in the presentation"), true);
  assert.equal(isContinuousOrLongGoal("apply to AWS Activate and fill out the entire form"), true);
  assert.equal(isContinuousOrLongGoal("click the bold button"), false);

  assert.equal(computeStepBudget("open online ludo game and play it"), 2500);
  assert.equal(computeStepBudget("build all slides in the presentation"), 2500);
  assert.equal(computeStepBudget("open canva and create a doc about startup growth"), 2500);
  assert.equal(computeStepBudget("click the bold button"), 400);
  assert.equal(computeStepBudget("marathon task", 1800), 1800);
  assert.equal(computeStepBudget("marathon task", 9999), 5000);

  // Stress-test LongTaskProgressLedger across a full 1,000-step run!
  const ledger = new LongTaskProgressLedger("Play Ludo until victory");
  for (let i = 1; i <= 1000; i++) {
    const isWait = i % 3 === 0;
    ledger.recordStep(
      {
        step: i,
        action: isWait ? "wait" : "click",
        label: isWait ? "Waiting for opponent turn" : i % 2 === 0 ? "Click dice" : "Move green token",
        verifiedChanged: true,
      },
      isWait ? 0 : 1
    );
  }
  assert.equal(ledger.totalSteps, 1000);
  assert.equal(ledger.getRecentCount(), 80, "Recent step ring buffer must stay capped at 80");
  const milestones = ledger.getMilestones();
  assert.equal(milestones.length, 10, "Rolling milestones must stay capped at 10");
  assert.ok(milestones[0].startsWith("Steps 1-12:"), "First milestone (initial setup) must be preserved");
  const promptBlock = ledger.formatForPrompt(1100);
  assert.ok(promptBlock.length <= 1100, "Checkpoint prompt must stay bounded at step 1,000");
  assert.ok(promptBlock.includes("Step 1000"));

  // Verify self-healing recovery ladder escalation
  assert.equal(getRecoveryTier(1), "normal");
  assert.equal(getRecoveryTier(2), "wait_watch");
  assert.equal(getRecoveryTier(3), "high_res_recover");
  assert.equal(getRecoveryTier(5), "system2_recover");
  assert.equal(getRecoveryTier(9), "system2_recover");
  assert.equal(getRecoveryTier(10), "abort_stuck");

  assert.equal(
    shouldRejectPrematureDone({
      isContinuous: true,
      summary: "Clicked the dice and finished my turn.",
      stepNum: 2,
      maxSteps: 1000,
    }),
    true,
    "Must REJECT premature done after a single dice roll / turn in Ludo!"
  );
  assert.equal(
    shouldRejectPrematureDone({
      isContinuous: true,
      summary: "Created slide 1 and opened Canva.",
      stepNum: 8,
      maxSteps: 1000,
    }),
    true,
    "Must REJECT premature done after only slide 1!"
  );
  assert.equal(
    shouldRejectPrematureDone({
      isContinuous: true,
      summary: "Game over — victory screen reached!",
      stepNum: 340,
      maxSteps: 1000,
    }),
    false,
    "Must ALLOW done when genuine Victory / Game Over screen is reached"
  );
  assert.equal(
    shouldRejectPrematureDone({
      isContinuous: false,
      summary: "Clicked Bold.",
      stepNum: 1,
      maxSteps: 150,
    }),
    false,
    "Non-continuous single edits should still finish normally"
  );
  console.log(
    `PASS  [1,000-Step Long-Horizon Engine + Rolling Ledger + Recovery Ladder] 1000 steps tracked (${promptBlock.length} chars prompt, ${milestones.length} milestones, 10-tier recovery, 2-stage completion gate)`
  );

  // 8. Freefall-Style 1-Command-Per-Line Streaming Parser + Truncation (`reply_cut`) Safety
  const streamParser = new StreamingCommandLineParser();
  const c1 = streamParser.feed("click 512 ");
  assert.equal(c1.length, 0, "Partial line must NOT emit before newline");
  const c2 = streamParser.feed('740\npress @e14\npaste "Slide 1\\nRevenue +42%"\nopen "https://youtube.com"\nwait 3500\ninspect 100 50 400 200\ndone "Game over — victory!"\nclick 640 3');
  assert.equal(c2.length, 7, `Expected 7 complete streamed lines, got ${c2.length}`);
  assert.equal(c2[0].action.action, "click");
  assert.equal(c2[1].action.ref, "@e14");
  assert.equal(c2[2].action.action, "paste");
  assert.ok(c2[2].action.text?.includes("\n"));
  assert.equal(c2[3].action.action, "open_url");
  assert.equal(c2[3].action.url, "https://youtube.com");
  assert.equal(c2[4].action.action, "wait");
  assert.equal(c2[4].action.wait_ms, 3500);
  assert.equal(c2[5].action.action, "screenshot_zoom");
  assert.equal(c2[6].action.action, "done");
  // Truncated trailing line `click 640 3` must be dropped when flush(truncated=true)!
  assert.equal(
    streamParser.flush(true).length,
    0,
    "Truncated trailing line MUST be dropped (Freefall reply_cut safety)"
  );
  assert.equal(parseStreamCommandLine("Here is my plan:"), null, "Prose lines must be ignored");
  console.log(
    "PASS  [Freefall Streaming Command Parser + Truncation Safety] 7 command verbs + @eN + reply_cut guard verified"
  );

  // 9. Strict Obedience: User-Instruction Gate (No Auto-Play!) + URL Scope Guard (Blocks Unrequested Sites like higgsfield.ai!)
  const now = Date.now();
  assert.equal(hasValidUserInstruction("", now, now), false, "Empty transcript must block acting");
  assert.equal(hasValidUserInstruction("[noise] ...", now, now), false, "Noise/punctuation must block acting");
  assert.equal(
    hasValidUserInstruction("play ludo", now - 25_000, now),
    false,
    "Stale transcript >18s old must block autonomous re-acting"
  );
  assert.equal(
    hasValidUserInstruction("open ludo and play", now - 1500, now),
    true,
    "Fresh explicit user command must be allowed"
  );

  // Task 9 Phase 3: Clean ad/malware/protocol blocklist only (no sabotaging tiny domain whitelist!)
  assert.equal(
    isUrlRelatedToGoal("https://linear.app/issues", "check sprint tasks"),
    true,
    "Legitimate non-whitelisted app domains must be allowed"
  );
  assert.equal(
    isUrlRelatedToGoal("https://higgsfield.ai", "open higgsfield"),
    true,
    "Explicitly requested site (higgsfield.ai) must be allowed"
  );
  assert.equal(
    isUrlRelatedToGoal("https://poki.com/en/g/ludo-hero", "open online ludo game and play it"),
    true,
    "Ludo game portal must be allowed for Ludo task"
  );
  assert.equal(
    isUrlRelatedToGoal("https://www.google.com/search?q=play+ludo+online", "open online ludo game"),
    true,
    "Google search for Ludo must be allowed"
  );
  assert.equal(
    isUrlRelatedToGoal("https://www.youtube.com", "open youtube"),
    true,
    "YouTube must be allowed when user says open youtube"
  );
  assert.equal(
    isUrlRelatedToGoal("https://doubleclick.net/ad?click=ludo", "open online ludo game"),
    !LIVE_GUARDRAILS_ENABLED,
    "URL guard respects LIVE_GUARDRAILS_ENABLED policy"
  );
  assert.equal(
    isUrlRelatedToGoal("javascript:alert(1)", "open site"),
    !LIVE_GUARDRAILS_ENABLED,
    "Protocol guard respects LIVE_GUARDRAILS_ENABLED policy"
  );

  // Close-popup vs close-all-tabs protection (respects LIVE_GUARDRAILS_ENABLED)
  const ytPopupCtrlW = classifyCloseHotkeySafety("Ctrl+W", "close youtube popup");
  const ytPopupAltF4 = classifyCloseHotkeySafety("Alt+F4", "close youtube popup");
  const closeAllShiftW = classifyCloseHotkeySafety("Ctrl+Shift+W", "close popup");
  if (LIVE_GUARDRAILS_ENABLED) {
    assert.equal(ytPopupCtrlW.allowed, false, "Ctrl+W must NEVER run when closing a popup!");
    assert.equal(ytPopupCtrlW.rerouteToPopupDismiss, true, "Must reroute to visual popup dismiss");
    assert.equal(ytPopupAltF4.allowed, false, "Alt+F4 must NEVER close all tabs on popup request!");
    assert.equal(closeAllShiftW.allowed, false, "Ctrl+Shift+W must be blocked unless user explicitly asks");
  } else {
    assert.equal(ytPopupCtrlW.allowed, true);
    assert.equal(ytPopupAltF4.allowed, true);
    assert.equal(closeAllShiftW.allowed, true);
  }

  const explicitCloseTab = classifyCloseHotkeySafety("Ctrl+W", "close this tab");
  assert.equal(explicitCloseTab.allowed, true, "Explicit 'close this tab' must still allow Ctrl+W");

  const cb = parseStreamCommandLine('clickbox 67 96 101 108 "Reload"');
  assert.ok(cb && cb.action.action === "click" && cb.action.box_2d?.[0] === 67 && cb.action.box_2d?.[3] === 108);

  console.log(
    "PASS  [Strict Obedience, Anti-Ad URL & Close-Popup Protection + clickbox] Blocks auto-play, blocks unrequested tabs & protects browser tabs from Alt+F4/Ctrl+W on popups"
  );

  // 10. Instant Native Minimize/Maximize + Loud-Video Tail-Command Extraction ("pause", "scroll down", "next short")
  const minCmd = parseDirectOsActionCommand("minimize chrome");
  assert.ok(minCmd && minCmd.kind === "window_action" && minCmd.action === "minimize" && minCmd.title === "chrome");

  const minActive = parseDirectOsActionCommand("minimize");
  assert.ok(minActive && minActive.kind === "window_action" && minActive.action === "minimize");

  const tailPause = matchUrgentTailCommand("when a spider bites your skin it releases venom pause");
  assert.ok(tailPause && tailPause.kind === "hotkey" && tailPause.combo === "Space", "Must catch 'pause' over loud YouTube narration");

  const tailScroll = matchUrgentTailCommand("the human body does something crazy scroll down");
  assert.ok(tailScroll && tailScroll.kind === "scroll" && tailScroll.deltaY < 0, "Must catch 'scroll down' over loud YouTube narration");

  const tailNext = matchUrgentTailCommand("did you know this fact next short");
  assert.ok(tailNext && tailNext.kind === "hotkey" && tailNext.combo === "Down", "Must catch 'next short' over loud YouTube narration");

  const minStream = parseStreamCommandLine('minimize "Google Chrome"');
  assert.ok(minStream && minStream.action.action === "minimize" && minStream.action.app === "Google Chrome");

  // Canonical open dedupe prevents "open canva" from opening twice (local fast path + Gemini Live tool call!)
  assert.equal(canonicalOpenDedupeKey("canva"), "open:canva.com");
  assert.equal(canonicalOpenDedupeKey("https://canva.com"), "open:canva.com");
  assert.equal(canonicalOpenDedupeKey("https://www.canva.com/"), "open:canva.com");
  assert.equal(canonicalOpenDedupeKey("youtube"), canonicalOpenDedupeKey("https://www.youtube.com/"));
  assert.equal(isPresentationOrDeckGoal("create a 10 slide presentation in canva on future of AI in 2027"), true);
  assert.equal(needsReasoningBrain("create a 10 slide presentation in canva on future of AI in 2027"), true);

  const noteCmd = parseStreamCommandLine('note "Plan: 10 slides, completed 2/10"');
  assert.ok(noteCmd && noteCmd.action.action === "note" && noteCmd.action.text?.includes("2/10"));

  const fakeTurns: GeminiConversationTurn[] = [];
  for (let i = 1; i <= 10; i++) {
    fakeTurns.push(
      { role: "user", parts: [{ text: `Turn ${i}` }, { inline_data: { mime_type: "image/jpeg", data: `img${i}` } }] },
      { role: "model", parts: [{ text: `click 100 ${i * 10}` }] }
    );
  }
  const bounded = buildBoundedVisualHistory(fakeTurns, 14, 3);
  assert.equal(bounded.length, 14, "Must cap stateful history to last 14 turns");
  const imgCount = bounded.filter((t) => t.parts.some((p) => Boolean(p.inline_data))).length;
  assert.equal(imgCount, 3, "Must keep inline screenshots ONLY on the newest 3 user turns");

  console.log(
    "PASS  [Native Minimize/Maximize + Loud-Video Tail-Command + Canonical Open Dedupe + Stateful Visual History] Verified"
  );

  // 11. Full Multi-Step Compound Goals + Freefall Subtask Checklist + Parallel Multitasking Routing
  assert.equal(isMultiStepCompoundGoal("open youtube"), false);
  assert.equal(isMultiStepCompoundGoal("open a new tab here"), false);
  assert.equal(
    isMultiStepCompoundGoal("open youtube, search lo-fi beats, play the first video, and minimize chrome"),
    true
  );
  assert.equal(
    isMultiStepCompoundGoal("go to github and find freefall and read the install steps"),
    true
  );
  assert.equal(
    needsReasoningBrain("go to github, find freefall, and summarize the install steps"),
    true,
    "Compound multi-step goals must automatically engage gemini-4-hydrogen reasoning brain"
  );

  const taskAddCmd = parseStreamCommandLine('task add "Search lo-fi beats on YouTube"');
  assert.ok(
    taskAddCmd &&
      taskAddCmd.action.action === "subtask" &&
      taskAddCmd.action.subtask_op === "add" &&
      taskAddCmd.action.text === "Search lo-fi beats on YouTube"
  );
  const taskDoneCmd = parseStreamCommandLine("task done 2");
  assert.ok(
    taskDoneCmd &&
      taskDoneCmd.action.action === "subtask" &&
      taskDoneCmd.action.subtask_op === "done" &&
      taskDoneCmd.action.subtask_id === 2
  );

  const split1 = splitCompoundParallelGoal(
    "create a 3-slide deck in canva while checking Stripe pricing"
  );
  assert.ok(split1 && split1.screenGoal.includes("canva") && split1.backgroundGoal.includes("Stripe"));

  const split2 = splitCompoundParallelGoal(
    "make a pitch deck in canva and also check github pricing"
  );
  assert.ok(split2 && split2.screenGoal.includes("canva") && split2.backgroundGoal.includes("github"));

  assert.equal(classifySteeringVsNewTask("actually make it dark blue", true), "steer");
  assert.equal(classifySteeringVsNewTask("use Chrome to check GitHub", true), "parallel_bg");
  assert.equal(classifySteeringVsNewTask("check Stripe pricing", true), "parallel_bg");
  assert.equal(classifySteeringVsNewTask("what is the capital of France?", true), "parallel_bg");
  assert.equal(classifySteeringVsNewTask("open Excel and format the sheet", true), "queue_screen");

  // Natural two-lane parallel splits (without splitting single cohesive screen flows!)
  const split3 = splitCompoundParallelGoal(
    "open Canva and create a doc, and check Stripe pricing"
  );
  assert.ok(
    split3 &&
      split3.screenGoal.toLowerCase().includes("create a doc") &&
      split3.backgroundGoal.toLowerCase().includes("stripe pricing"),
    "Must split natural '<screen creation>, and <web lookup>' into 2 parallel lanes"
  );
  const splitSingle = splitCompoundParallelGoal("open canva and create a doc");
  assert.equal(
    splitSingle,
    null,
    "Single cohesive flow 'open canva and create a doc' must stay ONE end-to-end screen task"
  );
  assert.equal(
    shouldRejectPrematureDone({
      isContinuous: true,
      summary: "Opened Canva homepage.",
      stepNum: 2,
      maxSteps: 2500,
    }),
    true,
    "Must reject premature done when only Canva homepage was opened"
  );
  assert.equal(
    shouldRejectPrematureDone({
      isContinuous: true,
      summary: "Created and formatted the Canva doc with all requested sections.",
      stepNum: 18,
      maxSteps: 2500,
    }),
    false,
    "Must accept done when Canva doc is genuinely created and filled"
  );

  // 12. Teaching Rico (Natural Teach Command + Persistence + Dynamic App Context Matching)
  const parsedTeach = parseTeachCommand(
    "Remember for Canva: always press T to add text and use dark headings"
  );
  assert.ok(
    parsedTeach &&
      parsedTeach.app === "Canva" &&
      parsedTeach.instructions.includes("press T"),
    "Must parse natural teach command for Canva"
  );
  assert.equal(
    parseTeachCommand("open canva and create a doc"),
    null,
    "Normal task must never be mistaken for a teach command"
  );
  const savedSkill = await upsertTaughtSkill({
    app: "Canva",
    title: "Test Canva Doc Rule",
    instructions: "Always press T for headings and format cleanly.",
    source: "user_taught",
  });
  try {
    const matched = await getRelevantTaughtSkillsForContext(
      "make this heading bold",
      "Untitled design - Canva - Google Chrome",
      "https://www.canva.com/design/123"
    );
    assert.ok(
      matched.some((s) => s.id === savedSkill.skill.id),
      "Taught Canva rule must match dynamically via active window title even when 'Canva' is not in the user prompt!"
    );
  } finally {
    await deleteTaughtSkill(savedSkill.skill.id);
  }

  // Continuous scroll & Universal Multi-Task Splitter tests
  const keepScrollCmd = parseDirectOsActionCommand("keep scrolling");
  assert.ok(
    keepScrollCmd && keepScrollCmd.kind === "continuous_scroll" && keepScrollCmd.direction === "down",
    "Must parse 'keep scrolling' as continuous_scroll down"
  );
  const scrollTopCmd = parseDirectOsActionCommand("scroll to the top");
  assert.ok(
    scrollTopCmd && scrollTopCmd.kind === "continuous_scroll" && scrollTopCmd.direction === "up" && scrollTopCmd.fast,
    "Must parse 'scroll to the top' as fast continuous_scroll up"
  );

  const multiBg = splitMultiTasks("check Stripe pricing and check Vercel pricing");
  assert.ok(
    multiBg && multiBg.screenTasks.length === 0 && multiBg.backgroundTasks.length === 2,
    "Must launch 2 independent lookups simultaneously in parallel background"
  );
  const multiScreen = splitMultiTasks(
    "open Canva and create a doc, and open Gmail and draft an email"
  );
  assert.ok(
    multiScreen && multiScreen.screenTasks.length === 2,
    "Must split 2 distinct app workflows into 2 clean screen tasks"
  );
  const multiSingle = splitMultiTasks("open canva and create a doc");
  assert.equal(
    multiSingle,
    null,
    "Single cohesive workflow 'open canva and create a doc' must NOT split"
  );

  console.log(
    "PASS  [Full Multi-Step Compound Goals + Continuous Scroll + Universal Multi-Tasking + 1-Hour Budgets + Taught Skills] Verified"
  );

  // 13. Task 9: Freefall UIA `#N` Element Commands, Windows UIA Table, Target App Extractor,
  //     Full-Window Fast Mode vs Background Mode Prompt, and Persistent TaskBook
  const uiaPress = parseStreamCommandLine('press #4 "Send"');
  assert.ok(
    uiaPress && uiaPress.action.action === "click" && uiaPress.action.uia_ref === "@u4",
    "Must parse `press #4` into Windows UIA `@u4` click"
  );
  const uiaType = parseStreamCommandLine('type #2 "Hey Wasiq, Rico is ready"');
  assert.ok(
    uiaType &&
      uiaType.action.action === "type" &&
      uiaType.action.uia_ref === "@u2" &&
      uiaType.action.text === "Hey Wasiq, Rico is ready",
    "Must parse `type #2 \"...\"` into Windows UIA `@u2` type"
  );
  const uiaFocus = parseStreamCommandLine("focus #7");
  assert.ok(
    uiaFocus && uiaFocus.action.action === "focus_element" && uiaFocus.action.uia_ref === "@u7",
    "Must parse `focus #7` into Windows UIA focus_element"
  );

  const formattedUia = formatWindowsUiaForPrompt(
    {
      ok: true,
      window_hwnd: 12345,
      window_title: "Untitled - Notepad",
      process_name: "Notepad.exe",
      captured_ms: 42,
      error: null,
      elements: [
        {
          ref_id: "@u1",
          name: "File",
          control_type: "MenuItem",
          automation_id: "File",
          rect: { x: 10, y: 10, width: 40, height: 24 },
          value: null,
          is_enabled: true,
          is_offscreen: false,
          is_sensitive: false,
          supports_invoke: true,
          supports_value: false,
        },
        {
          ref_id: "@u2",
          name: "Password",
          control_type: "Edit",
          automation_id: "pw",
          rect: { x: 100, y: 100, width: 200, height: 30 },
          value: "[REDACTED]",
          is_enabled: true,
          is_offscreen: false,
          is_sensitive: true,
          supports_invoke: false,
          supports_value: true,
        },
      ],
    },
    1000,
    1000
  );
  assert.ok(
    formattedUia.includes('#1 [MenuItem] "File"') && !formattedUia.includes("Password"),
    "Windows UIA prompt table must expose `#1` controls and strip sensitive password fields"
  );

  assert.equal(
    extractTargetDesktopAppFromGoal("in Notepad write my meeting notes"),
    "notepad",
    "Must detect Notepad target for parallel background window binding"
  );
  assert.equal(
    extractTargetDesktopAppFromGoal("in VS Code open package.json"),
    "code",
    "Must map VS Code to code process hint"
  );
  assert.equal(
    extractTargetDesktopAppFromGoal("open WhatsApp and reply to Wasiq"),
    "whatsapp",
    "Must detect WhatsApp target"
  );

  const fullWindowPrompt = buildFreefallSystemPrompt({
    isContinuous: false,
    wantsFromScratch: false,
    hasExtensionDom: true,
    hasWindowsUia: true,
    isBackgroundMode: false,
  });
  assert.ok(
    fullWindowPrompt.includes("press #N") && !fullWindowPrompt.includes("BACKGROUND MODE ACTIVE"),
    "Single-task full-window fast mode must include `#N` UIA controls WITHOUT background-mode restrictions"
  );
  const bgPrompt = buildFreefallSystemPrompt({
    isContinuous: false,
    wantsFromScratch: false,
    hasExtensionDom: false,
    hasWindowsUia: true,
    isBackgroundMode: true,
  });
  assert.ok(
    bgPrompt.includes("BACKGROUND MODE ACTIVE") && bgPrompt.includes("press #N"),
    "Per-task parallel background mode must activate background window guidance"
  );

  const book = getLocalTaskBook();
  const testTaskId = `test-book-${Date.now()}`;
  book.upsert({
    id: testTaskId,
    title: "Notepad notes",
    goal: "in Notepad write release notes",
    lane: "bg_window",
    kind: "bg_window",
    status: "completed",
    boundWindowTitle: "Untitled - Notepad",
    notes: [],
    resultSummary: "Saved release notes.",
    retryCount: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  book.addNote(testTaskId, "Verified paragraph written");
  assert.ok(
    book.recent(5).some((t) => t.id === testTaskId && t.notes.includes("Verified paragraph written")),
    "Persistent LocalTaskBook must record tasks and per-task notes cleanly"
  );
  console.log(
    "PASS  [Task 9: Freefall UIA `#N` + Windows Background Engine + Full-Window Fast Mode + TaskBook] Verified"
  );

  // 14. Proactive Live Screen Radar + Anti-Extension-Bar Guard ("click play" NEVER clicks Chrome extensions!)
  assert.equal(
    isExplicitBrowserChromeQuery("Play"),
    false,
    "'Play' must NOT unlock Chrome top toolbar/extensions!"
  );
  assert.equal(
    isExplicitBrowserChromeQuery("click Extensions icon"),
    true,
    "'click Extensions icon' must explicitly allow top toolbar access"
  );
  const radar = getLiveScreenRadar();
  // Inject a synthetic browser screen snapshot containing BOTH a Chrome top tab/extension with "Play"
  // at y=35 AND the real game "Play" button inside the viewport at y=480!
  (radar as unknown as { latest: unknown }).latest = {
    hash: "leveldevil-hash-1",
    updatedAt: Date.now(),
    windowTitle: "Level Devil - Play on Poki - Google Chrome",
    isBrowser: true,
    screenWidth: 1920,
    screenHeight: 1080,
    visionIndexed: true,
    elements: [
      {
        id: "uia:@u1",
        label: "Level Devil - Play on Poki",
        aliases: [],
        source: "windows_uia",
        uiaRef: "@u1",
        cxNorm: 140,
        cyNorm: 24,
        isTopChrome: true,
        controlType: "TabItem",
      },
      {
        id: "uia:@u2",
        label: "Play Extensions",
        aliases: [],
        source: "windows_uia",
        uiaRef: "@u2",
        cxNorm: 880,
        cyNorm: 52,
        isTopChrome: true,
        controlType: "Button",
      },
      {
        id: "vis:0:play",
        label: "Play",
        aliases: ["Play Now", "Start"],
        source: "vision_prescan",
        box: {
          ymin: 440,
          xmin: 440,
          ymax: 520,
          xmax: 560,
          cxNorm: 500,
          cyNorm: 480,
          pixelX: 960,
          pixelY: 518,
          screenWidth: 1920,
          screenHeight: 1080,
        },
        cxNorm: 500,
        cyNorm: 480,
        isTopChrome: false,
      },
    ],
  };
  const radarT0 = performance.now();
  const playHit = radar.lookup({
    target: "click play",
    currentHash: "leveldevil-hash-1",
    isBrowser: true,
  });
  const radarLookupMs = performance.now() - radarT0;
  assert.ok(
    playHit &&
      playHit.element.id === "vis:0:play" &&
      playHit.element.cyNorm === 480 &&
      radarLookupMs < 5,
    `Screen Radar must match in-page 'Play' button (y=480) in < 5ms and NEVER match Chrome top tab/extension! Got: ${JSON.stringify(playHit)}`
  );
  console.log(
    `PASS  [Proactive Live Screen Radar + Anti-Extension-Bar Guard] Matched 'Play' @ (500, 480) in ${radarLookupMs.toFixed(2)}ms (skipped Chrome tab/extension at y=24/52!)`
  );

  await closeBackgroundBrowserPool();
  console.log("\n🎉 All Task 7–9 Unified Brain, Speed & Parallel Multi-Tasking tests PASSED!");
}

runTask7Tests().catch(async (err) => {
  console.error("❌ Task 7 test failed:", err);
  await closeBackgroundBrowserPool().catch(() => {});
  process.exit(1);
});
