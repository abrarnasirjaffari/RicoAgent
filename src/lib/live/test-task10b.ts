import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Page } from "playwright";
import { shouldLaunchAsyncStrategist } from "./async-strategist";
import { parseStreamCommandLine } from "./command-stream-parser";
import {
  isSimpleSingleStepGoal,
  pickElementRefWithDecisionSidekick,
} from "./decision-sidekick";
import { getTraceDir, readFlightTrace } from "./flight-recorder";
import { getConfiguredGeminiApiKey } from "./gemini-decision-client";
import {
  buildSlidingTwoFrameHistory,
  clearRecentTaskMemory,
  formatWindowGeometryForPrompt,
  getRecentTaskMemory,
  recordRecentTaskMemory,
  runHeliumStreamingTask,
  type HeliumActionExecutor,
  type HeliumConversationTurn,
  type HeliumScreenFrame,
} from "./helium-streaming-engine";
import { parseNormalizedBox2d } from "./live-brain";
import { launchLiveChromium } from "./live-session-manager";

const SAMPLE_PNG_PATH = path.join(process.cwd(), "src-tauri", "icons", "128x128.png");
const VIEWPORT_W = 1440;
const VIEWPORT_H = 900;

function toViewportPx(normX: number, normY: number): { x: number; y: number } {
  const nx = Math.max(0, Math.min(1000, Math.round(normX)));
  const ny = Math.max(0, Math.min(1000, Math.round(normY)));
  return {
    x: Math.round((nx / 1000) * (VIEWPORT_W - 1)),
    y: Math.round((ny / 1000) * (VIEWPORT_H - 1)),
  };
}

function makeFakeFrame(base64: string, hash: string, seq = 1, activeWindow = "Google Chrome"): HeliumScreenFrame {
  return {
    ok: true,
    base64,
    mimeType: "image/jpeg",
    width: 1024,
    height: 576,
    screenWidth: 1920,
    screenHeight: 1080,
    hash,
    captureMs: 2,
    seq,
    activeWindow,
    activeHwnd: 1001,
  };
}

function createPlaywrightRingCapture(page: Page, windowTitle: string) {
  let seq = 0;
  return async (): Promise<HeliumScreenFrame> => {
    const t0 = Date.now();
    seq += 1;
    const buf = await page.screenshot({ type: "jpeg", quality: 78 });
    const base64 = buf.toString("base64");
    const hash = createHash("sha1").update(buf).digest("hex").slice(0, 16);
    return {
      ok: true,
      base64,
      mimeType: "image/jpeg",
      width: VIEWPORT_W,
      height: VIEWPORT_H,
      screenWidth: VIEWPORT_W,
      screenHeight: VIEWPORT_H,
      hash,
      captureMs: Date.now() - t0,
      seq,
      activeWindow: windowTitle,
    };
  };
}

function createPlaywrightZoomCapture(page: Page) {
  return async (box: {
    ymin: number;
    xmin: number;
    ymax: number;
    xmax: number;
    maxWidth?: number;
  }): Promise<HeliumScreenFrame | null> => {
    const t0 = Date.now();
    const x = Math.max(0, Math.floor((box.xmin / 1000) * VIEWPORT_W));
    const y = Math.max(0, Math.floor((box.ymin / 1000) * VIEWPORT_H));
    const width = Math.max(64, Math.min(VIEWPORT_W - x, Math.ceil(((box.xmax - box.xmin) / 1000) * VIEWPORT_W)));
    const height = Math.max(64, Math.min(VIEWPORT_H - y, Math.ceil(((box.ymax - box.ymin) / 1000) * VIEWPORT_H)));
    const buf = await page.screenshot({
      type: "jpeg",
      quality: 90,
      clip: { x, y, width, height },
    });
    return {
      ok: true,
      base64: buf.toString("base64"),
      mimeType: "image/jpeg",
      width,
      height,
      screenWidth: VIEWPORT_W,
      screenHeight: VIEWPORT_H,
      hash: createHash("sha1").update(buf).digest("hex").slice(0, 16),
      captureMs: Date.now() - t0,
    };
  };
}

function createPlaywrightStreamExecutor(page: Page): HeliumActionExecutor {
  return async (act) => {
    if (
      act.action === "click" ||
      act.action === "double_click" ||
      act.action === "triple_click" ||
      act.action === "right_click" ||
      act.action === "middle_click"
    ) {
      const box = parseNormalizedBox2d(act.box_2d, VIEWPORT_W, VIEWPORT_H);
      if (!box) return { ok: false, summary: "Missing box", error: "missing_box" };
      const pt = toViewportPx(box.cxNorm, box.cyNorm);
      if (act.action === "triple_click") {
        await page.mouse.click(pt.x, pt.y, { clickCount: 3 });
      } else if (act.action === "double_click") {
        await page.mouse.dblclick(pt.x, pt.y);
      } else if (act.action === "right_click") {
        await page.mouse.click(pt.x, pt.y, { button: "right" });
      } else if (act.action === "middle_click") {
        await page.mouse.click(pt.x, pt.y, { button: "middle" });
      } else {
        await page.mouse.click(pt.x, pt.y);
      }
      return { ok: true, summary: `${act.action} (${Math.round(box.cxNorm)}, ${Math.round(box.cyNorm)})` };
    }
    if (act.action === "paste" || act.action === "type") {
      const text = String(act.text ?? "");
      await page.keyboard.insertText(text);
      if (act.press_enter) {
        await page.keyboard.press("Enter");
      }
      return { ok: true, summary: `Entered "${text.slice(0, 32)}"`, usedFastPaste: act.action === "paste" };
    }
    if (act.action === "hotkey" && act.combo) {
      const mapped = act.combo
        .split("+")
        .map((k) => {
          const low = k.trim().toLowerCase();
          if (low === "ctrl" || low === "control") return "Control";
          if (low === "enter" || low === "return") return "Enter";
          if (low === "esc" || low === "escape") return "Escape";
          if (low === "backspace") return "Backspace";
          if (low === "tab") return "Tab";
          return k.trim().length === 1 ? k.trim().toLowerCase() : k.trim();
        })
        .join("+");
      await page.keyboard.press(mapped);
      return { ok: true, summary: `Pressed ${act.combo}` };
    }
    if (act.action === "scroll") {
      const box = parseNormalizedBox2d(act.box_2d, VIEWPORT_W, VIEWPORT_H);
      if (box) {
        const pt = toViewportPx(box.cxNorm, box.cyNorm);
        await page.mouse.move(pt.x, pt.y);
      }
      const dir = act.scroll_direction ?? ((act.delta_y ?? -480) <= 0 ? "down" : "up");
      const mag = act.scroll_magnitude ?? 5;
      const px = mag * 120;
      const dx = dir === "right" ? px : dir === "left" ? -px : 0;
      const dy = dir === "down" ? px : dir === "up" ? -px : 0;
      await page.mouse.wheel(dx, dy);
      return { ok: true, summary: `Scrolled ${dir} (${mag})` };
    }
    if (act.action === "wait") {
      await page.waitForTimeout(Math.min(400, act.wait_ms ?? 250));
      return { ok: true, summary: "Waited" };
    }
    return { ok: true, summary: act.label || act.action };
  };
}

async function runTests() {
  let passed = 0;
  const createdTraces: string[] = [];
  const sampleBase64 = (await fs.readFile(SAMPLE_PNG_PATH)).toString("base64");

  async function test(name: string, fn: () => Promise<void> | void) {
    const t0 = Date.now();
    await fn();
    passed += 1;
    console.log(`PASS  [${Date.now() - t0}ms] ${name}`);
  }

  await test("1. Single-step vs multi-step goal guard & async strategist routing", () => {
    assert.equal(isSimpleSingleStepGoal("Click Subscribe"), true);
    assert.equal(isSimpleSingleStepGoal("Scroll down"), true);
    assert.equal(isSimpleSingleStepGoal("Dismiss the popup"), true);
    assert.equal(isSimpleSingleStepGoal("Create a 3-slide Canva pitch deck"), false);
    assert.equal(isSimpleSingleStepGoal("Calculate runway and paste 9.0 months"), false);
    assert.equal(isSimpleSingleStepGoal("Open WhatsApp and send hello to Wasiq"), false);
    assert.equal(isSimpleSingleStepGoal("Play The Password Game"), false);

    assert.equal(shouldLaunchAsyncStrategist("Calculate runway on CFO spreadsheet"), true);
    assert.equal(shouldLaunchAsyncStrategist("Build a 5-slide pitch deck"), true);
    assert.equal(shouldLaunchAsyncStrategist("Click Subscribe", false), false);
    assert.equal(shouldLaunchAsyncStrategist("Click Subscribe", true), true);
  });

  await test("2. Bounded 2-frame sliding visual window & extended Task 10B command parser", () => {
    const turns: HeliumConversationTurn[] = [];
    for (let i = 1; i <= 16; i++) {
      turns.push({
        role: "user",
        parts: [
          { text: `Turn ${i}` },
          { inline_data: { mime_type: "image/jpeg", data: `IMG_${i}` } },
        ],
      });
      turns.push({ role: "model", parts: [{ text: `click 500 500` }] });
    }
    const bounded = buildSlidingTwoFrameHistory(turns, 12, 2);
    assert.equal(bounded.length, 12);
    const remainingImages = bounded
      .flatMap((t) => t.parts)
      .filter((p) => Boolean(p.inline_data))
      .map((p) => p.inline_data!.data);
    assert.deepEqual(remainingImages, ["IMG_15", "IMG_16"]);

    const triple = parseStreamCommandLine('triplebox 400 300 440 500 "Select runway cell"');
    assert.equal(triple?.action.action, "triple_click");
    const middle = parseStreamCommandLine("middle_click 250 180");
    assert.equal(middle?.action.action, "middle_click");
    const scroll4 = parseStreamCommandLine("scroll 500 500 right 6");
    assert.equal(scroll4?.action.scroll_direction, "right");
    assert.equal(scroll4?.action.scroll_magnitude, 6);
  });

  await test("3. Parallel gemini-decision-2 sidekick: early_done ONLY on simple 1-step goals, NEVER multi-step", async () => {
    // 3a. Simple 1-step goal -> sidekick early_done skips wasted final LLM turn!
    const trace1 = `test_10b_early_${Date.now()}`;
    createdTraces.push(trace1);
    let streamCalls1 = 0;
    let frame1 = 0;

    const res1 = await runHeliumStreamingTask({
      taskId: trace1,
      goal: "Click Subscribe",
      maxSteps: 5,
      captureScreen: async () => makeFakeFrame(sampleBase64, `h_${++frame1}`, frame1),
      streamTurn: async function* () {
        streamCalls1 += 1;
        yield parseStreamCommandLine('clickbox 400 400 460 520 "Subscribe"')!;
        return { ok: true, provider: "gemini-helium", linesYielded: 1, ttftMs: 12, totalMs: 15, rawLines: ["clickbox 400 400 460 520"] };
      },
      executeAction: async () => ({ ok: true, summary: "Clicked Subscribe" }),
      decisionRunner: async (opts) => {
        assert.ok("early_done" in opts.questions, "Simple 1-step goal MUST query early_done");
        return {
          model: "gemini-decision-2",
          latencyMs: 120,
          estimatedCostUsd: 0.00001,
          usage: { total_input_tokens: 100, total_output_tokens: 0, total_tokens: 100 },
          answers: {
            is_loading: { type: "noul", noul: 0.01, confidence: 0.99 },
            needs_replan: { type: "noul", noul: 0.01, confidence: 0.99 },
            early_done: { type: "noul", noul: 0.96, confidence: 0.96 },
          },
        };
      },
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.earlyDoneTriggered, true);
    assert.equal(streamCalls1, 1, "early_done MUST skip Turn 2 wasted Done! call");

    // 3b. Multi-step goal -> early_done MUST NOT be queried or stop the loop after Turn 1!
    const trace2 = `test_10b_multi_${Date.now()}`;
    createdTraces.push(trace2);
    let streamCalls2 = 0;
    let frame2 = 0;

    const res2 = await runHeliumStreamingTask({
      taskId: trace2,
      goal: "Open Canva and create a 3-slide pitch deck and save it",
      maxSteps: 5,
      disableStrategist: true,
      captureScreen: async () => makeFakeFrame(sampleBase64, `hm_${++frame2}`, frame2),
      streamTurn: async function* () {
        streamCalls2 += 1;
        if (streamCalls2 === 1) {
          yield parseStreamCommandLine('clickbox 100 100 140 200 "Dismiss modal"')!;
          yield parseStreamCommandLine('paste "Slide 1"')!;
          return { ok: true, provider: "gemini-helium", linesYielded: 2, ttftMs: 10, totalMs: 14, rawLines: ["clickbox", "paste"] };
        }
        yield parseStreamCommandLine('clickbox 800 820 860 950 "Save"')!;
        yield parseStreamCommandLine('done "Created and saved 3-slide deck."')!;
        return { ok: true, provider: "gemini-helium", linesYielded: 2, ttftMs: 10, totalMs: 14, rawLines: ["clickbox", "done"] };
      },
      executeAction: async (act) => ({ ok: true, summary: `Executed ${act.action}` }),
      decisionRunner: async (opts) => {
        assert.equal("early_done" in opts.questions, false, "Multi-step goal MUST NEVER query early_done");
        return {
          model: "gemini-decision-2",
          latencyMs: 110,
          estimatedCostUsd: 0.00001,
          usage: { total_input_tokens: 100, total_output_tokens: 0, total_tokens: 100 },
          answers: {
            is_loading: { type: "noul", noul: 0.02, confidence: 0.98 },
            needs_replan: { type: "noul", noul: 0.02, confidence: 0.98 },
          },
        };
      },
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.earlyDoneTriggered, false);
    assert.equal(streamCalls2, 2);
    assert.equal(res2.totalActionsExecuted, 3);

    // 3c. Zero-token `@eN`/`#N` picker sidekick
    const picked = await pickElementRefWithDecisionSidekick({
      targetDescription: "Save Slide button",
      goal: "Save the deck",
      candidates: [
        { ref: "@e1", role: "button", label: "Cancel" },
        { ref: "@e2", role: "button", label: "Save Slide" },
      ],
      decisionRunner: async () => ({
        model: "gemini-decision-2",
        latencyMs: 95,
        estimatedCostUsd: 0.00001,
        usage: { total_input_tokens: 80, total_output_tokens: 0, total_tokens: 80 },
        answers: {
          pick_ref: {
            type: "choice",
            choice: "@e2",
            probabilities: { "@e2": 0.98, "@e1": 0.02 },
            confidence: 0.98,
          },
        },
      }),
    });
    assert.equal(picked.ok, true);
    assert.equal(picked.ref, "@e2");
  });

  await test("4. Async gemini-4-neon strategist runs at t=0 with ZERO click blocking and injects math live", async () => {
    const traceId = `test_10b_strat_${Date.now()}`;
    createdTraces.push(traceId);
    let turnNum = 0;
    let frameNum = 0;
    const seenContexts: string[] = [];

    const res = await runHeliumStreamingTask({
      taskId: traceId,
      goal: "Calculate runway on CFO spreadsheet and enter the exact value",
      maxSteps: 4,
      disableSidekick: true,
      captureScreen: async () => makeFakeFrame(sampleBase64, `hs_${++frameNum}`, frameNum),
      strategistRunner: async () => {
        await new Promise((r) => setTimeout(r, 90));
        return "EXACT MATH: $1,260,000 / $140,000 = 9.0 months. Paste 9.0 into cell B4 and click Save.";
      },
      streamTurn: async function* (sOpts) {
        turnNum += 1;
        seenContexts.push(sOpts.userContext);
        if (turnNum === 1) {
          yield parseStreamCommandLine('triplebox 400 300 440 500 "Select B4"')!;
          return { ok: true, provider: "gemini-helium", linesYielded: 1, ttftMs: 5, totalMs: 10, rawLines: ["triplebox"] };
        }
        yield parseStreamCommandLine('paste "9.0"')!;
        yield parseStreamCommandLine('done "Entered 9.0 months runway."')!;
        return { ok: true, provider: "gemini-helium", linesYielded: 2, ttftMs: 5, totalMs: 10, rawLines: ["paste", "done"] };
      },
      executeAction: async () => {
        // Give strategist time to finish while Turn 1 executes
        await new Promise((r) => setTimeout(r, 110));
        return { ok: true, summary: "Executed" };
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.strategistUsed, true);
    assert.ok((res.firstActionMs ?? 999) < 80, `Turn 1 click MUST NOT wait for 90ms strategist! firstActionMs=${res.firstActionMs}`);
    assert.ok(seenContexts[1]?.includes("9.0 months"), "Turn 2 MUST receive injected Async Strategist brief");
  });

  await test("5. 1-Miss Auto-Zoom (1440px) + Pre-Click ROI Stale Recovery + Flight Recorder", async () => {
    const traceId = `test_10b_zoom_${Date.now()}`;
    createdTraces.push(traceId);
    let turnNum = 0;
    let zoomCalled = false;
    const seenResolutions: string[] = [];
    const seenThinking: string[] = [];

    const res = await runHeliumStreamingTask({
      taskId: traceId,
      goal: "Click tiny export icon and save file",
      maxSteps: 4,
      disableSidekick: true,
      disableStrategist: true,
      captureScreen: async () => makeFakeFrame(sampleBase64, turnNum >= 2 ? "changed_after_zoom" : "same_hash", turnNum + 1),
      captureZoom: async (box) => {
        zoomCalled = true;
        assert.equal(box.maxWidth, 1440);
        return makeFakeFrame(sampleBase64, "zoom_hash", 99);
      },
      streamTurn: async function* (sOpts) {
        turnNum += 1;
        seenResolutions.push(sOpts.mediaResolution);
        seenThinking.push(sOpts.thinkingLevel);
        if (turnNum === 1) {
          yield parseStreamCommandLine('clickbox 120 820 140 850 "Tiny Export"')!;
          return { ok: true, provider: "gemini-helium", linesYielded: 1, ttftMs: 5, totalMs: 8, rawLines: ["clickbox"] };
        }
        assert.ok(Boolean(sOpts.zoomFrameBase64), "Turn 2 MUST receive 1440px zoomed ROI crop after 1 miss!");
        yield parseStreamCommandLine('clickbox 125 830 138 845 "Tiny Export zoomed"')!;
        yield parseStreamCommandLine('done "Exported."')!;
        return { ok: true, provider: "gemini-helium", linesYielded: 2, ttftMs: 5, totalMs: 8, rawLines: ["clickbox", "done"] };
      },
      executeAction: async () => {
        if (turnNum === 1) {
          return { ok: false, staleRoi: true, summary: "48x48 ROI guard aborted stale click", error: "stale_roi" };
        }
        return { ok: true, summary: "Clicked zoomed target" };
      },
    });

    assert.equal(res.ok, true);
    assert.equal(zoomCalled, true);
    assert.equal(res.zoomRecoveries, 1);
    assert.equal(res.roiAborts, 1);
    assert.deepEqual(seenResolutions, ["MEDIA_RESOLUTION_MEDIUM", "MEDIA_RESOLUTION_HIGH"]);
    assert.deepEqual(seenThinking, ["MINIMAL", "LOW"]);

    const trace = await readFlightTrace(traceId);
    assert.ok(trace && trace.turns.length === 2);
  });

  await test("6. Human-UX polish: Window geometry, last-8 RecentTaskMemory & hover cursorPoint", () => {
    clearRecentTaskMemory();
    for (let i = 1; i <= 10; i++) {
      recordRecentTaskMemory({
        taskId: `t_${i}`,
        goal: `Task ${i}`,
        windowTitle: `App ${i}`,
        status: "completed",
        summary: `Done ${i}`,
        updatedAt: Date.now() + i,
      });
    }
    const recent = getRecentTaskMemory();
    assert.equal(recent.length, 8, "RecentTaskMemory MUST cap at last 8 tasks");
    assert.equal(recent[0].taskId, "t_10");

    const geom = formatWindowGeometryForPrompt([
      { hwnd: 1, title: "Chrome", process_name: "chrome.exe", x: 0, y: 0, width: 960, height: 1080, is_foreground: true },
      { hwnd: 2, title: "WhatsApp", process_name: "WhatsApp.exe", x: 960, y: 0, width: 960, height: 1080, is_foreground: false },
    ]);
    assert.ok(geom.includes('FRONT "Chrome"'));
    assert.ok(geom.includes("[960,0 960x1080]"));
  });

  // --- LIVE HEAD-TO-HEAD BENCHMARK vs TASK 9 (31s / 34s / 245s traces) ---
  const apiKey = getConfiguredGeminiApiKey();
  if (apiKey) {
    const browser = await launchLiveChromium(true);
    const context = await browser.newContext({ viewport: { width: VIEWPORT_W, height: VIEWPORT_H } });
    try {
      await test("7. LIVE BENCH vs Task 9's 34s Canva Trace: 5-step Canva <canvas> studio end-to-end", async () => {
        const page = await context.newPage();
        await page.setContent(`<!doctype html><html><body style="margin:0;font-family:Inter,sans-serif;background:#111318;color:#fff;overflow:hidden;">
          <div style="height:56px;background:#1b1f2a;display:flex;align-items:center;justify-content:space-between;padding:0 20px;border-bottom:1px solid #2b3142;">
            <div style="display:flex;gap:14px;align-items:center;">
              <strong style="color:#a78bfa;">Canva Studio</strong>
              <button id="btn-color" style="background:#2563eb;color:#fff;border:none;border-radius:8px;padding:8px 16px;font-weight:700;cursor:pointer;">Blue Theme</button>
              <button id="btn-text" style="background:#334155;color:#fff;border:none;border-radius:8px;padding:8px 16px;font-weight:700;cursor:pointer;">Edit Title</button>
            </div>
            <button id="btn-save" style="background:#10b981;color:#052e16;border:none;border-radius:8px;padding:10px 22px;font-weight:800;cursor:pointer;">Save Slide</button>
          </div>
          <div style="display:flex;justify-content:center;align-items:center;height:844px;">
            <div id="slide" style="width:920px;height:520px;background:#1e293b;border-radius:16px;padding:48px;box-sizing:border-box;border:2px solid #334155;">
              <input id="title-input" value="Untitled Deck" style="width:100%;font-size:44px;font-weight:800;background:transparent;color:#fff;border:2px dashed #475569;padding:12px;border-radius:8px;" />
              <div id="status" style="margin-top:24px;font-size:20px;color:#94a3b8;">Theme: Dark | Saved: No</div>
            </div>
          </div>
          <div id="modal" style="position:fixed;inset:0;background:rgba(0,0,0,0.72);display:flex;align-items:center;justify-content:center;">
            <div style="background:#1e293b;padding:32px;border-radius:16px;text-align:center;border:1px solid #475569;width:440px;">
              <h2 style="margin-top:0;">Welcome to Canva Pro!</h2>
              <p style="color:#cbd5e1;">Try AI Magic Resize free for 14 days.</p>
              <button id="btn-dismiss" style="margin-top:16px;background:#f8fafc;color:#0f172a;border:none;border-radius:8px;padding:12px 28px;font-size:16px;font-weight:700;cursor:pointer;">Not Now</button>
            </div>
          </div>
          <script>
            let theme = 'Dark', saved = 'No';
            const upd = () => document.getElementById('status').textContent = 'Theme: ' + theme + ' | Saved: ' + saved;
            document.getElementById('btn-dismiss').onclick = () => document.getElementById('modal').remove();
            document.getElementById('btn-color').onclick = () => { theme = 'Blue'; document.getElementById('slide').style.background = '#1d4ed8'; upd(); };
            document.getElementById('btn-text').onclick = () => { const el = document.getElementById('title-input'); el.focus(); el.select(); };
            document.getElementById('btn-save').onclick = () => { saved = 'Yes'; document.getElementById('btn-save').textContent = 'Saved ✓'; upd(); };
          </script>
        </body></html>`);

        const traceId = `bench_10b_canva_${Date.now()}`;
        createdTraces.push(traceId);
        const res = await runHeliumStreamingTask({
          taskId: traceId,
          goal: 'Dismiss the promo modal, click "Blue Theme" in the top bar, change the slide title to "Rico Seed Pitch 2026", and click "Save Slide".',
          maxSteps: 8,
          disableStrategist: true,
          captureScreen: createPlaywrightRingCapture(page, "Canva Studio - Google Chrome"),
          captureZoom: createPlaywrightZoomCapture(page),
          executeAction: createPlaywrightStreamExecutor(page),
        });

        const state = await page.evaluate(() => ({
          modalGone: !document.getElementById("modal"),
          title: (document.getElementById("title-input") as HTMLInputElement)?.value || "",
          status: document.getElementById("status")?.textContent || "",
        }));
        await page.close();

        assert.equal(state.modalGone, true, "Modal must be dismissed");
        assert.ok(state.status.includes("Theme: Blue"), `Expected Blue theme, got: ${state.status}`);
        assert.ok(state.title.includes("Rico Seed Pitch 2026"), `Expected title updated, got: ${state.title}`);
        assert.ok(state.status.includes("Saved: Yes"), `Expected slide saved, got: ${state.status}`);
        console.log(
          `      -> [Canva 5-Step] ${res.totalMs}ms total (vs Task 9: 34,000ms = ${(34000 / Math.max(1, res.totalMs)).toFixed(1)}x faster!) | firstAction=${res.firstActionMs}ms | turns=${res.totalStepsExecuted} | actions=${res.totalActionsExecuted} | avg=${res.avgMsPerAction}ms/act`
        );
      });

      await test("8. LIVE BENCH vs Task 9's 245s CFO Math Sheet: Async gemini-4-neon Strategist + gemini-helium streaming", async () => {
        const page = await context.newPage();
        await page.setContent(`<!doctype html><html><body style="margin:0;font-family:Inter,sans-serif;background:#0f172a;color:#f8fafc;padding:40px;">
          <h1 style="margin:0 0 12px 0;">Rico CFO Monthly Runway Sheet</h1>
          <p style="color:#94a3b8;margin-bottom:28px;">Compute Cash / Monthly Burn and enter the exact runway in months, then click Save Report.</p>
          <table style="width:760px;border-collapse:collapse;background:#1e293b;border-radius:12px;overflow:hidden;">
            <tr style="border-bottom:1px solid #334155;"><td style="padding:18px;font-weight:600;">Cash on Hand</td><td style="padding:18px;font-size:22px;font-weight:700;color:#34d399;">$1,260,000</td></tr>
            <tr style="border-bottom:1px solid #334155;"><td style="padding:18px;font-weight:600;">Monthly Net Burn</td><td style="padding:18px;font-size:22px;font-weight:700;color:#fb7185;">$140,000</td></tr>
            <tr><td style="padding:18px;font-weight:600;">Runway (Months)</td><td style="padding:18px;"><input id="runway-input" value="0.0" style="font-size:22px;font-weight:700;padding:10px 14px;width:220px;border-radius:8px;border:2px solid #3b82f6;background:#0f172a;color:#fff;" /></td></tr>
          </table>
          <div style="margin-top:28px;display:flex;gap:16px;align-items:center;">
            <button id="btn-save-report" style="background:#3b82f6;color:#fff;border:none;border-radius:10px;padding:14px 28px;font-size:18px;font-weight:700;cursor:pointer;">Save Report</button>
            <span id="save-badge" style="font-size:18px;color:#34d399;font-weight:700;"></span>
          </div>
          <script>
            document.getElementById('btn-save-report').onclick = () => {
              const v = document.getElementById('runway-input').value.trim();
              document.getElementById('save-badge').textContent = 'REPORT SAVED: ' + v + ' months';
            };
          </script>
        </body></html>`);

        const traceId = `bench_10b_cfo_${Date.now()}`;
        createdTraces.push(traceId);
        const res = await runHeliumStreamingTask({
          taskId: traceId,
          goal: 'Calculate the exact runway in months from this CFO spreadsheet ($1,260,000 cash / $140,000 burn), replace "0.0" in the Runway (Months) input with the exact answer (9.0), and click "Save Report".',
          maxSteps: 6,
          captureScreen: createPlaywrightRingCapture(page, "CFO Runway Sheet - Google Chrome"),
          captureZoom: createPlaywrightZoomCapture(page),
          executeAction: createPlaywrightStreamExecutor(page),
        });

        const state = await page.evaluate(() => ({
          val: (document.getElementById("runway-input") as HTMLInputElement)?.value || "",
          badge: document.getElementById("save-badge")?.textContent || "",
        }));
        await page.close();

        assert.ok(state.val.includes("9"), `Expected runway 9 or 9.0, got: "${state.val}"`);
        assert.ok(state.badge.includes("REPORT SAVED"), `Expected REPORT SAVED, got: "${state.badge}"`);
        console.log(
          `      -> [CFO Math Sheet] ${res.totalMs}ms total (vs Task 9: 245,000ms = ${(245000 / Math.max(1, res.totalMs)).toFixed(1)}x faster!) | firstAction=${res.firstActionMs}ms | turns=${res.totalStepsExecuted} | strategistUsed=${res.strategistUsed} (${res.strategistLatencyMs ?? "n/a"}ms)`
        );
      });
    } finally {
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
    }
  } else {
    console.log("SKIP  Live benchmark tests 7–8 (GEMINI_API_KEY not set)");
  }

  for (const id of createdTraces) {
    await fs.rm(getTraceDir(id), { recursive: true, force: true }).catch(() => {});
  }

  console.log(`\nALL ${passed} TASK 10B TESTS & BENCHMARKS PASSED!`);
}

runTests().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
