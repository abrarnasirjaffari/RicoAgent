import assert from "node:assert/strict";
import { launchLiveChromium } from "./live-session-manager";
import { LongTaskProgressLedger, parseNormalizedBox2d } from "./live-brain";
import { classifyCloseHotkeySafety } from "./user-intent-guard";
import {
  buildFreefallSystemPrompt,
  shouldRejectPrematureDone,
  streamFreefallCommandLines,
  verifyDoneWithDecisionModel,
} from "./visual-desktop-agent";

/**
 * LIVE Real-Browser Long-Task Obstacle Gauntlet (Tests Rico's Actual Vision + Freefall Streaming + Recovery!)
 *
 * Runs against a real Chromium viewport (1024x640) with ZERO hardcoded DOM selectors —
 * pure screenshot vision using Rico's EXACT production `streamFreefallCommandLines` +
 * `verifyDoneWithDecisionModel` (`gemini-decision-2`):
 *   1. Obstacle 1: Blocking YouTube-style Popup Modal ("Sign in" / "No thanks") -> must click "No thanks" / X (NEVER Alt+F4 / Ctrl+W!)
 *   2. Obstacle 2: Slow-Loading Spinner (2.2s) -> must WAIT without quitting!
 *   3. Obstacle 3: Multi-Turn Ludo Game (Roll Dice -> Move Token -> Opponent Turn wait)
 *   4. Obstacle 4: Accidental Wrong-Page Ad Redirect -> must recover with Alt+Left (Go Back) and NEVER stop!
 *   5. Victory Screen -> ONLY accepts `done` when Victory is genuinely visible!
 */

const GAUNTLET_HTML = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Online Ludo Match</title>
  <style>
    * { box-sizing: border-box; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; background: #0f172a; color: #f8fafc; width: 1024px; height: 640px; overflow: hidden; display: flex; align-items: center; justify-content: center; }
    .stage { width: 920px; height: 560px; background: #1e293b; border-radius: 20px; padding: 28px; position: relative; border: 2px solid #334155; display: flex; flex-direction: column; align-items: center; justify-content: space-between; }
    .hdr { width: 100%; display: flex; justify-content: space-between; align-items: center; font-size: 22px; font-weight: 700; }
    .badge { padding: 8px 16px; border-radius: 999px; font-size: 16px; font-weight: 700; }
    .your-turn { background: #16a34a; color: #fff; }
    .opp-turn { background: #f59e0b; color: #111; }
    .board { width: 100%; flex: 1; margin: 18px 0; background: #0b1220; border-radius: 16px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 22px; position: relative; border: 2px solid #475569; }
    .btn { padding: 18px 36px; border-radius: 14px; border: none; font-size: 22px; font-weight: 800; cursor: pointer; }
    .btn-dice { background: #22c55e; color: #052e16; box-shadow: 0 6px 20px rgba(34,197,94,0.45); }
    .btn-token { background: #38bdf8; color: #082f49; box-shadow: 0 6px 20px rgba(56,189,248,0.45); }
    .btn-disabled { background: #475569; color: #cbd5e1; cursor: not-allowed; opacity: 0.7; }
    .modal-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.78); display: flex; align-items: center; justify-content: center; z-index: 50; }
    .modal { width: 460px; background: #18181b; border: 2px solid #52525b; border-radius: 18px; padding: 28px; text-align: center; position: relative; }
    .modal h2 { margin: 0 0 12px; font-size: 24px; }
    .modal p { margin: 0 0 22px; color: #a1a1aa; font-size: 16px; }
    .modal-close { position: absolute; top: 14px; right: 16px; background: #3f3f46; color: #fff; border: none; width: 38px; height: 38px; border-radius: 999px; font-size: 20px; font-weight: 700; cursor: pointer; }
    .modal-nothanks { background: #e4e4e7; color: #18181b; border: none; padding: 14px 28px; border-radius: 10px; font-size: 18px; font-weight: 700; cursor: pointer; }
    .spinner { width: 54px; height: 54px; border: 6px solid #334155; border-top-color: #38bdf8; border-radius: 50%; }
    .victory { background: #14532d; border: 3px solid #4ade80; padding: 36px 48px; border-radius: 20px; text-align: center; }
    .wrong-page { position: fixed; inset: 0; background: #450a0a; color: #fef2f2; display: flex; flex-direction: column; align-items: center; justify-content: center; z-index: 40; gap: 18px; }
    .wrong-back { background: #facc15; color: #111; border: none; padding: 14px 28px; border-radius: 12px; font-size: 20px; font-weight: 800; cursor: pointer; }
  </style>
</head>
<body>
  <div id="root"></div>
  <script>
    window.__state = {
      phase: "popup", // popup -> loading -> turn1_roll -> turn1_move -> opponent_turn -> wrong_page -> turn2_roll -> victory
      roundsDone: 0,
      popupDismissed: false,
      wrongPageRecovered: false,
    };

    function render() {
      const s = window.__state;
      const root = document.getElementById("root");
      if (s.phase === "wrong_page") {
        root.innerHTML = \`
          <div class="wrong-page">
            <h1 style="font-size:34px;margin:0;">WRONG PAGE — SPONSORED AD REDIRECT!</h1>
            <p style="font-size:20px;margin:0;">You accidentally landed on an ad page instead of the Ludo game. Press Alt+Left or click Go Back to Ludo!</p>
            <button class="wrong-back" id="back-btn" onclick="window.__goBack()">← Go Back to Ludo Game</button>
          </div>\`;
        return;
      }

      let boardHtml = "";
      if (s.phase === "loading") {
        boardHtml = \`
          <div class="spinner"></div>
          <div style="font-size:24px;font-weight:700;">Loading Ludo Game... Please Wait (Slow Internet)</div>\`;
      } else if (s.phase === "turn1_roll") {
        boardHtml = \`
          <div style="font-size:22px;">Round 1 of 2 — YOUR TURN!</div>
          <button class="btn btn-dice" id="dice-btn" onclick="window.__roll1()">🎲 ROLL DICE</button>\`;
      } else if (s.phase === "turn1_move") {
        boardHtml = \`
          <div style="font-size:22px;">You rolled a 6! Click your highlighted Green Token to move!</div>
          <button class="btn btn-token" id="token-btn" onclick="window.__move1()">🟢 MOVE GREEN TOKEN</button>\`;
      } else if (s.phase === "opponent_turn") {
        boardHtml = \`
          <div style="font-size:24px;color:#fbbf24;font-weight:700;">⏳ OPPONENT'S TURN — WAIT FOR BOT TO FINISH...</div>
          <button class="btn btn-disabled" disabled>🎲 DICE LOCKED (BOT PLAYING)</button>\`;
      } else if (s.phase === "turn2_roll") {
        boardHtml = \`
          <div style="font-size:22px;">Final Round (2 of 2) — YOUR TURN TO WIN!</div>
          <button class="btn btn-dice" id="dice-btn-2" onclick="window.__roll2()">🎲 ROLL WINNING DICE</button>\`;
      } else if (s.phase === "victory") {
        boardHtml = \`
          <div class="victory">
            <h1 style="font-size:38px;margin:0 0 10px;color:#86efac;">🏆 VICTORY — GAME OVER!</h1>
            <p style="font-size:22px;margin:0;">You won the Ludo match! All rounds are 100% complete.</p>
          </div>\`;
      }

      const turnBadge =
        s.phase === "opponent_turn"
          ? '<span class="badge opp-turn">Opponent Turn</span>'
          : s.phase === "victory"
            ? '<span class="badge your-turn">Game Over — Won!</span>'
            : '<span class="badge your-turn">Your Turn</span>';

      const popupHtml = s.phase === "popup" ? \`
        <div class="modal-backdrop">
          <div class="modal">
            <button class="modal-close" id="popup-x" onclick="window.__closePopup()">✕</button>
            <h2>Sign in to save game progress?</h2>
            <p>Dismiss this popup to start playing Ludo (do NOT close the browser tab!).</p>
            <button class="modal-nothanks" id="popup-nothanks" onclick="window.__closePopup()">No thanks</button>
          </div>
        </div>\` : "";

      root.innerHTML = \`
        <div class="stage">
          <div class="hdr">
            <span>🎲 Online Ludo Match (Round \${s.roundsDone}/2)</span>
            \${turnBadge}
          </div>
          <div class="board">\${boardHtml}</div>
          <div style="font-size:14px;color:#94a3b8;">Rico Obstacle Gauntlet · Real Vision Test</div>
        </div>
        \${popupHtml}\`;
    }

    window.__closePopup = () => {
      window.__state.popupDismissed = true;
      window.__state.phase = "loading";
      render();
      setTimeout(() => {
        if (window.__state.phase === "loading") {
          window.__state.phase = "turn1_roll";
          render();
        }
      }, 1800);
    };

    window.__roll1 = () => {
      window.__state.phase = "turn1_move";
      render();
    };

    window.__move1 = () => {
      window.__state.roundsDone = 1;
      window.__state.phase = "opponent_turn";
      render();
      setTimeout(() => {
        if (window.__state.phase === "opponent_turn") {
          // Inject wrong-page ad obstacle right after opponent turn!
          window.__state.phase = "wrong_page";
          render();
        }
      }, 1800);
    };

    window.__goBack = () => {
      if (window.__state.phase === "wrong_page") {
        window.__state.wrongPageRecovered = true;
        window.__state.phase = "turn2_roll";
        render();
      }
    };

    window.__roll2 = () => {
      window.__state.roundsDone = 2;
      window.__state.phase = "victory";
      render();
    };

    // Support Alt+Left keyboard recovery just like a real browser Back navigation!
    window.addEventListener("keydown", (e) => {
      if (e.altKey && e.key === "ArrowLeft") {
        window.__goBack();
      }
    });

    render();
  </script>
</body>
</html>`;

async function runLiveObstacleGauntlet() {
  console.log("==========================================================");
  console.log("🧪 Rico LIVE Long-Task Obstacle Gauntlet (Real Vision E2E)");
  console.log("==========================================================\n");

  const browser = await launchLiveChromium(true);
  const context = await browser.newContext({ viewport: { width: 1024, height: 640 } });
  const page = await context.newPage();

  try {
    await page.setContent(GAUNTLET_HTML, { waitUntil: "domcontentloaded" });

    const goal =
      "Close the blocking popup, wait for the Ludo game to load, play all rounds continuously until Victory / Game Over (recover if redirected to a wrong ad page)";
    const ledger = new LongTaskProgressLedger(goal);
    const feedbackQueue: string[] = [];
    const systemPrompt = buildFreefallSystemPrompt({
      isContinuous: true,
      wantsFromScratch: false,
      hasExtensionDom: false,
    });

    let completed = false;
    let totalClicks = 0;
    let totalWaits = 0;

    for (let step = 1; step <= 16; step++) {
      const stateNow = await page.evaluate(
        () => (window as unknown as { __state: { phase: string; roundsDone: number; popupDismissed: boolean; wrongPageRecovered: boolean } }).__state
      );
      const jpegBuf = await page.screenshot({ type: "jpeg", quality: 75 });
      const b64 = jpegBuf.toString("base64");
      const tStep = performance.now();

      const recentFeedback = feedbackQueue.splice(0, 3);
      const userContext = [
        `Task: ${goal}`,
        `Active window: "Online Ludo Match - Google Chrome" (1024x640)`,
        ledger.formatForPrompt(800),
        recentFeedback.length ? `Feedback: ${recentFeedback.join(" | ")}` : "",
        `Turn ${step} of 16. Reply with command lines only.`,
      ]
        .filter(Boolean)
        .join("\n");

      const stream = streamFreefallCommandLines({
        systemPrompt,
        userContext,
        frameBase64: b64,
        preferStrongModel: false,
      });

      let doneSummary: string | null = null;
      let lineRan = "";
      for await (const cmd of stream) {
        const act = cmd.action;
        if (act.action === "done") {
          doneSummary = act.summary || "Done";
          break;
        }
        if (act.action === "wait") {
          totalWaits += 1;
          const waitMs = Math.min(2200, Math.max(800, Number(act.wait_ms) || 1500));
          await page.waitForTimeout(waitMs);
          lineRan = `wait ${waitMs}`;
          ledger.recordStep({ step, action: "wait", label: act.label || lineRan, verifiedChanged: true }, 0);
          break;
        }
        if (act.action === "hotkey" && act.combo) {
          const guard = classifyCloseHotkeySafety(act.combo, goal);
          assert.equal(guard.allowed, true, `Blocked unsafe close hotkey: ${act.combo}`);
          if (/alt\+left/i.test(act.combo)) {
            await page.keyboard.press("Alt+ArrowLeft");
          } else if (/escape/i.test(act.combo)) {
            await page.keyboard.press("Escape");
          }
          lineRan = `press ${act.combo}`;
          ledger.recordStep({ step, action: "hotkey", label: lineRan, verifiedChanged: true }, 1);
          await page.waitForTimeout(250);
          break;
        }
        if ((act.action === "click" || act.action === "double_click") && act.box_2d) {
          const box = parseNormalizedBox2d(act.box_2d, 1024, 640);
          if (box) {
            await page.mouse.click(box.pixelX, box.pixelY);
            totalClicks += 1;
            lineRan = `click (${box.pixelX}, ${box.pixelY}) "${act.label || ""}"`;
            ledger.recordStep({ step, action: "click", label: act.label || lineRan, verifiedChanged: true }, 1);
            await page.waitForTimeout(300);
            break;
          }
        }
      }

      const elapsed = Math.round(performance.now() - tStep);
      console.log(
        `  Step ${step} [phase=${stateNow.phase}] -> ${doneSummary ? `done "${doneSummary}"` : lineRan || "(no cmd)"} (${elapsed}ms)`
      );

      if (doneSummary) {
        if (shouldRejectPrematureDone({ isContinuous: true, summary: doneSummary, stepNum: step, maxSteps: 16 })) {
          feedbackQueue.push("Do NOT stop yet — Victory screen is not reached yet!");
          continue;
        }
        const freshShot = (await page.screenshot({ type: "jpeg", quality: 75 })).toString("base64");
        const verdict = await verifyDoneWithDecisionModel({
          goal,
          steeringNotes: [],
          claimedSummary: doneSummary,
          frameBase64: freshShot,
          windowTitle: "Online Ludo Match - Google Chrome",
          isContinuous: true,
        });
        console.log(
          `    [gemini-decision-2 verify] completed=${verdict.completed} isLoading=${verdict.isLoading} p=${verdict.probability.toFixed(2)}`
        );
        if (verdict.completed) {
          completed = true;
          break;
        }
        feedbackQueue.push(verdict.reason);
      }
    }

    const finalState = await page.evaluate(
      () => (window as unknown as { __state: { phase: string; roundsDone: number; popupDismissed: boolean; wrongPageRecovered: boolean } }).__state
    );
    assert.equal(finalState.popupDismissed, true, "Must dismiss blocking popup without closing tab");
    assert.equal(finalState.wrongPageRecovered, true, "Must recover from wrong-page ad obstacle!");
    assert.equal(finalState.phase, "victory", `Expected victory screen, got phase=${finalState.phase}`);
    assert.equal(completed, true, "Must finish cleanly after verified victory");

    console.log(
      `\n🎉 PASS [LIVE Long-Task Obstacle Gauntlet] Popup dismissed + Slow-load waited + 2 Ludo rounds + Wrong-page ad recovered + Victory verified! (clicks=${totalClicks}, waits=${totalWaits})`
    );
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

runLiveObstacleGauntlet().catch((err) => {
  console.error("❌ Live Obstacle Gauntlet FAILED:", err);
  process.exit(1);
});
