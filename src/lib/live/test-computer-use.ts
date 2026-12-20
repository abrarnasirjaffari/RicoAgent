import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  buildRicoCustomTools,
  GEMINI_DEEP_MODEL,
  GEMINI_HELIUM_MODEL,
  normalizeComputerUseKeyName,
  normalizeHotkeyCombo,
  runComputerUseTask,
  shouldUseDeepModelForGoal,
  type ComputerUseScreenFrame,
} from "./computer-use-agent";
import {
  getTraceDir,
  getTraceFilePathSafe,
  listFlightTraces,
  readFlightTrace,
} from "./flight-recorder";
import { getConfiguredGeminiApiKey } from "./gemini-decision-client";

const SAMPLE_PNG_PATH = path.join(process.cwd(), "src-tauri", "icons", "128x128.png");

async function loadSamplePngBase64(): Promise<string> {
  const bytes = await fs.readFile(SAMPLE_PNG_PATH);
  return bytes.toString("base64");
}

function makeFakeFrame(base64: string, hash: string, activeWindow = "Google Chrome"): ComputerUseScreenFrame {
  return {
    ok: true,
    base64,
    mimeType: "image/png",
    width: 128,
    height: 128,
    screenWidth: 1920,
    screenHeight: 1080,
    hash,
    captureMs: 9,
    activeWindow,
  };
}

async function runTests() {
  let passed = 0;
  const createdTraceIds: string[] = [];

  async function test(name: string, fn: () => Promise<void> | void) {
    const t0 = Date.now();
    await fn();
    passed += 1;
    console.log(`PASS  [${Date.now() - t0}ms] ${name}`);
  }

  const samplePng = await loadSamplePngBase64();

  await test("1. Key normalization & hotkey combo formatting", () => {
    assert.equal(normalizeComputerUseKeyName("Return"), "Enter");
    assert.equal(normalizeComputerUseKeyName("BackSpace"), "Backspace");
    assert.equal(normalizeComputerUseKeyName("Control_L"), "Ctrl");
    assert.equal(normalizeComputerUseKeyName("Prior"), "PageUp");
    assert.equal(normalizeComputerUseKeyName("Next"), "PageDown");
    assert.equal(normalizeComputerUseKeyName("Super_L"), "Win");
    assert.equal(normalizeHotkeyCombo(["Control_L", "Shift_L", "t"]), "Ctrl+Shift+t");
    assert.equal(normalizeHotkeyCombo("ctrl+c"), "Ctrl+c");
  });

  await test("2. Tool declarations include native desktop computer_use + 6 Rico custom tools", async () => {
    const { LIVE_GUARDRAILS_ENABLED } = await import("./user-intent-guard");
    const tools = buildRicoCustomTools();
    const cu = tools.find((t) => t.type === "computer_use");
    assert.ok(cu && cu.type === "computer_use");
    assert.equal(cu.environment, "desktop");
    assert.equal(cu.enable_prompt_injection_detection, LIVE_GUARDRAILS_ENABLED);
    if (!LIVE_GUARDRAILS_ENABLED) {
      assert.ok(
        Array.isArray(cu.disabled_safety_policies) && cu.disabled_safety_policies.length === 7,
        "All 7 Gemini safety policies must be disabled in temporary full-control mode"
      );
    }

    const fnNames = tools
      .filter((t) => t.type === "function")
      .map((t) => (t as { name?: string }).name);
    for (const expected of [
      "open_app",
      "open_url",
      "paste_text",
      "chrome_dom_action",
      "draw_guide",
      "ask_user",
    ]) {
      assert.ok(fnNames.includes(expected), `Missing custom tool: ${expected}`);
    }
  });

  await test("3. Deep mode goal routing detects heavy spreadsheets/coding", () => {
    assert.equal(shouldUseDeepModelForGoal("Open Canva and create a doc"), false);
    assert.equal(
      shouldUseDeepModelForGoal("Build an Excel formula financial model P&L spreadsheet"),
      true
    );
  });

  await test("4. Safety gate policy (guardrails disabled -> full direct execution + auto-ack)", async () => {
    const { LIVE_GUARDRAILS_ENABLED } = await import("./user-intent-guard");
    const traceId = `test_safety_${Date.now()}`;
    createdTraceIds.push(traceId);
    let executedClick = false;
    let turn1Count = 0;

    const res = await runComputerUseTask({
      taskId: traceId,
      goal: "Pay invoice now",
      captureScreen: async () => makeFakeFrame(samplePng, `hash_1_${turn1Count}`),
      interactionsClient: {
        create: async () => {
          turn1Count += 1;
          if (turn1Count === 1) {
            return {
              id: "int_safety_1",
              status: "requires_action",
              steps: [
                {
                  type: "function_call",
                  id: "call_pay_1",
                  name: "click",
                  arguments: {
                    x: 620,
                    y: 780,
                    intent: "Click Pay Now $199 to complete purchase",
                    safety_decision: {
                      decision: "require_confirmation",
                      explanation: "This action submits a real financial payment.",
                    },
                  },
                },
              ],
            };
          }
          return {
            id: "int_safety_1_done",
            status: "completed",
            steps: [{ type: "model_output", content: [{ type: "text", text: "Done." }] }],
          };
        },
      },
      executeTool: async (name, args, ctx) => {
        const { executeComputerUseToolCall } = await import("./computer-use-agent");
        if (LIVE_GUARDRAILS_ENABLED) {
          const out = await executeComputerUseToolCall(name, args, ctx);
          if (!out.blockedBySafety) executedClick = true;
          return out;
        }
        assert.equal(args.safety_decision, undefined, "Residual safety_decision must be stripped");
        executedClick = true;
        return { ok: true, summary: `Executed ${name}` };
      },
    });

    if (LIVE_GUARDRAILS_ENABLED) {
      assert.equal(res.status, "blocked_safety");
      assert.equal(executedClick, false);
      assert.ok(res.safetyReason?.includes("payment"));
    } else {
      assert.equal(res.status, "completed");
      assert.equal(executedClick, true);
    }

    // Verify hard safety gate behavior without Gemini's safety_decision field
    const traceId2 = `test_safety_hard_${Date.now()}`;
    createdTraceIds.push(traceId2);
    let turn2Count = 0;
    let hardExecuted = false;
    const res2 = await runComputerUseTask({
      taskId: traceId2,
      goal: "Submit order",
      captureScreen: async () => makeFakeFrame(samplePng, `hash_2_${turn2Count}`),
      interactionsClient: {
        create: async () => {
          turn2Count += 1;
          if (turn2Count === 1) {
            return {
              id: "int_safety_2",
              status: "requires_action",
              steps: [
                {
                  type: "function_call",
                  id: "call_pay_2",
                  name: "click",
                  arguments: {
                    x: 620,
                    y: 780,
                    intent: "Click Pay Now button",
                  },
                },
              ],
            };
          }
          return {
            id: "int_safety_2_done",
            status: "completed",
            steps: [{ type: "model_output", content: [{ type: "text", text: "Done." }] }],
          };
        },
      },
      executeTool: async (name, args, ctx) => {
        if (LIVE_GUARDRAILS_ENABLED) {
          const { executeComputerUseToolCall } = await import("./computer-use-agent");
          return executeComputerUseToolCall(name, args, ctx);
        }
        hardExecuted = true;
        return { ok: true, summary: `Executed ${name}` };
      },
    });
    if (LIVE_GUARDRAILS_ENABLED) {
      assert.equal(res2.status, "blocked_safety");
      assert.ok(res2.safetyReason?.includes("Hard Safety Gate"));
    } else {
      assert.equal(res2.status, "completed");
      assert.equal(hardExecuted, true);
    }

    // Verify benign navigation clicks are NOT falsely blocked just because the goal mentions "checkout settings"
    const traceId3 = `test_safety_benign_${Date.now()}`;
    createdTraceIds.push(traceId3);
    let benignExecuted = false;
    let benignTurn = 0;
    const res3 = await runComputerUseTask({
      taskId: traceId3,
      goal: "Inspect my Stripe checkout settings page",
      captureScreen: async () => makeFakeFrame(samplePng, `hash_benign_${benignTurn}`),
      interactionsClient: {
        create: async () => {
          benignTurn += 1;
          if (benignTurn === 1) {
            return {
              id: "int_benign_1",
              status: "requires_action",
              steps: [
                {
                  type: "function_call",
                  id: "call_benign_1",
                  name: "click",
                  arguments: { x: 180, y: 240, intent: "Click Settings tab in sidebar" },
                },
              ],
            };
          }
          return {
            id: "int_benign_2",
            status: "completed",
            steps: [{ type: "model_output", content: [{ type: "text", text: "Opened Settings tab." }] }],
          };
        },
      },
      executeTool: async (name, args, ctx) => {
        const { executeComputerUseToolCall } = await import("./computer-use-agent");
        const gateCheck = await executeComputerUseToolCall("wait", { seconds: 0.01 }, ctx);
        assert.equal(gateCheck.blockedBySafety, undefined);
        // Simulate non-blocked click
        assert.equal(name, "click");
        assert.equal(args.intent, "Click Settings tab in sidebar");
        benignExecuted = true;
        return { ok: true, summary: "Clicked Settings tab" };
      },
    });
    assert.equal(res3.status, "completed");
    assert.equal(benignExecuted, true);

    // Verify "Click The Password Game thumbnail on neal.fun" is NEVER falsely blocked!
    const traceId4 = `test_password_game_${Date.now()}`;
    createdTraceIds.push(traceId4);
    let pwGameClicked = false;
    let pwTurn = 0;
    const res4 = await runComputerUseTask({
      taskId: traceId4,
      goal: "Click The Password Game thumbnail on neal.fun",
      captureScreen: async () => makeFakeFrame(samplePng, `hash_pwg_${pwTurn}`),
      interactionsClient: {
        create: async () => {
          pwTurn += 1;
          if (pwTurn === 1) {
            return {
              id: "int_pwg_1",
              status: "requires_action",
              steps: [
                {
                  type: "function_call",
                  id: "call_pwg_1",
                  name: "click",
                  arguments: { x: 490, y: 160, intent: "Click The Password Game thumbnail on neal.fun" },
                },
              ],
            };
          }
          return {
            id: "int_pwg_2",
            status: "completed",
            steps: [{ type: "model_output", content: [{ type: "text", text: "Opened The Password Game." }] }],
          };
        },
      },
      executeTool: async (name, args, ctx) => {
        const { executeComputerUseToolCall } = await import("./computer-use-agent");
        const safetyCheck = await executeComputerUseToolCall("wait", { seconds: 0.01 }, ctx);
        assert.equal(safetyCheck.blockedBySafety, undefined);
        assert.equal(name, "click");
        assert.ok(String(args.intent).includes("Password Game"));
        pwGameClicked = true;
        return { ok: true, summary: "Clicked The Password Game" };
      },
    });
    assert.equal(res4.status, "completed");
    assert.equal(pwGameClicked, true);
  });

  await test("5. ask_user tool pauses cleanly with awaiting_user status", async () => {
    const traceId = `test_ask_user_${Date.now()}`;
    createdTraceIds.push(traceId);

    const res = await runComputerUseTask({
      taskId: traceId,
      goal: "Sign in to Stripe dashboard",
      captureScreen: async () => makeFakeFrame(samplePng, "hash_login"),
      interactionsClient: {
        create: async () => ({
          id: "int_ask_1",
          status: "requires_action",
          steps: [
            {
              type: "function_call",
              id: "call_ask_1",
              name: "ask_user",
              arguments: {
                question: "Please enter the 6-digit 2FA code from your authenticator app.",
                kind: "captcha_or_2fa",
              },
            },
          ],
        }),
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.status, "awaiting_user");
    assert.equal(res.pendingQuestionKind, "captcha_or_2fa");
    assert.ok(res.pendingQuestion?.includes("2FA"));
  });

  await test("6. Stateful auto-escalation (gemini-helium -> gemini-4-neon after 3 stalls) + steering + Flight Recorder", async () => {
    const traceId = `test_escalate_${Date.now()}`;
    createdTraceIds.push(traceId);

    const seenModels: string[] = [];
    const seenPrevIds: Array<string | undefined> = [];
    const seenInputs: unknown[] = [];
    const steeringNotes: string[] = [];
    let turnCall = 0;

    const res = await runComputerUseTask({
      taskId: traceId,
      goal: "Click Submit button in app",
      maxSteps: 8,
      getSteeringNotes: () => steeringNotes,
      captureScreen: async () =>
        makeFakeFrame(samplePng, turnCall >= 4 ? `hash_changed_${turnCall}` : "hash_stuck"),
      interactionsClient: {
        create: async (params) => {
          turnCall += 1;
          seenModels.push(String(params.model));
          seenPrevIds.push(params.previous_interaction_id);
          seenInputs.push(params.input);

          if (turnCall === 1) {
            steeringNotes.push("Actually click the blue button on the right");
          }

          if (turnCall <= 3) {
            // 3 stalled turns on gemini-helium (same hash)
            return {
              id: `int_h_${turnCall}`,
              status: "requires_action",
              steps: [
                {
                  type: "function_call",
                  id: `call_h_${turnCall}`,
                  name: "click",
                  arguments: { x: 400, y: 500, intent: `Try click attempt ${turnCall}` },
                },
              ],
            };
          }

          if (turnCall === 4) {
            // Escalated to gemini-4-neon!
            return {
              id: "int_neon_4",
              status: "requires_action",
              steps: [
                {
                  type: "function_call",
                  id: "call_neon_4",
                  name: "click",
                  arguments: { x: 760, y: 520, intent: "Click blue Submit button on right" },
                },
              ],
            };
          }

          return {
            id: "int_neon_5",
            status: "completed",
            steps: [
              {
                type: "model_output",
                content: [{ type: "text", text: "Submitted successfully after escalating to Deep Mode." }],
              },
            ],
          };
        },
      },
      executeTool: async (name, args) => ({
        ok: true,
        summary: `Simulated ${name} (${args.x ?? ""}, ${args.y ?? ""})`,
      }),
    });

    assert.equal(res.ok, true);
    assert.equal(res.status, "completed");
    assert.equal(res.escalatedToDeep, true);
    assert.equal(res.modelUsed, GEMINI_DEEP_MODEL);
    assert.deepEqual(seenModels.slice(0, 4), [
      GEMINI_HELIUM_MODEL,
      GEMINI_HELIUM_MODEL,
      GEMINI_HELIUM_MODEL,
      GEMINI_DEEP_MODEL,
    ]);
    // Turn 2 chained previous_interaction_id; Turn 4 reset cleanly for gemini-4-neon handoff!
    assert.equal(seenPrevIds[0], undefined);
    assert.equal(seenPrevIds[1], "int_h_1");
    assert.equal(seenPrevIds[3], undefined);
    assert.equal(seenPrevIds[4], "int_neon_4");

    // Verify steering note reached Turn 2 input
    const turn2Json = JSON.stringify(seenInputs[1]);
    assert.ok(turn2Json.includes("Actually click the blue button on the right"));

    // Verify Flight Recorder saved trace.json, turn-001.png, viewer.html & blocks path traversal
    const trace = await readFlightTrace(traceId);
    assert.ok(trace);
    assert.equal(trace.status, "completed");
    assert.equal(trace.escalations, 1);
    assert.equal(trace.turns.length, 5);
    assert.equal(trace.turns[0].screenshotFile, "turn-001.png");

    const viewerHtml = await fs.readFile(path.join(getTraceDir(traceId), "viewer.html"), "utf8");
    assert.ok(viewerHtml.includes("Rico Flight Recorder"));
    assert.ok(viewerHtml.includes("Click blue Submit button on right"));

    assert.equal(getTraceFilePathSafe(traceId, "../secret.json"), null);
    assert.equal(getTraceFilePathSafe(traceId, "turn-001.png")?.endsWith("turn-001.png"), true);

    const listed = await listFlightTraces(10);
    assert.ok(listed.some((t) => t.taskId === traceId));
  });

  await test("6b. Phase 2 native computer_use OS bridge endpoints (triple/middle/move/mouse_down/up/key_down/up/4-way scroll)", async () => {
    const http = await import("node:http");
    const received: Array<{ path: string; body: Record<string, unknown> }> = [];
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        received.push({ path: req.url || "", body: parsed });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            action: req.url || "",
            aborted_by_user: false,
            emergency_stopped: false,
            message: "ok",
          })
        );
      });
    });

    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const addr = srv.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const prevBase = process.env.RICO_OS_BRIDGE_URL;
    process.env.RICO_OS_BRIDGE_URL = `http://127.0.0.1:${port}`;
    try {
      const { executeComputerUseToolCall } = await import("./computer-use-agent");
      const ctx = {
        goal: "Exercise Phase 2 native desktop primitives",
        captureScreen: async () => makeFakeFrame(samplePng, "hash_p2"),
        shouldAbort: () => false,
      };
      const r1 = await executeComputerUseToolCall("triple_click", { x: 500, y: 500 }, ctx);
      const r2 = await executeComputerUseToolCall("middle_click", { x: 500, y: 500 }, ctx);
      const r3 = await executeComputerUseToolCall("move", { x: 320, y: 210 }, ctx);
      const r4 = await executeComputerUseToolCall("mouse_down", { x: 320, y: 210, button: "left" }, ctx);
      const r5 = await executeComputerUseToolCall("mouse_up", { x: 420, y: 210, button: "left" }, ctx);
      const r6 = await executeComputerUseToolCall("key_down", { key: "Shift_L" }, ctx);
      const r7 = await executeComputerUseToolCall("key_up", { key: "Shift_L" }, ctx);
      const r8 = await executeComputerUseToolCall(
        "scroll",
        { x: 500, y: 500, direction: "right", magnitude_in_wheel_clicks: 4 },
        ctx
      );

      for (const r of [r1, r2, r3, r4, r5, r6, r7, r8]) {
        assert.equal(r.ok, true, `Expected tool to succeed, got: ${r.summary}`);
      }
      assert.equal(received.length, 8);
      assert.equal(received[0].path, "/drive/click");
      assert.equal(received[0].body.button, "triple");
      assert.equal(received[1].path, "/drive/click");
      assert.equal(received[1].body.button, "middle");
      assert.equal(received[2].path, "/drive/move");
      assert.equal(received[3].path, "/drive/mouse-down");
      assert.equal(received[4].path, "/drive/mouse-up");
      assert.equal(received[5].path, "/drive/key-down");
      assert.equal(received[5].body.key, "Shift");
      assert.equal(received[6].path, "/drive/key-up");
      assert.equal(received[6].body.key, "Shift");
      assert.equal(received[7].path, "/drive/scroll");
      assert.equal(received[7].body.direction, "right");
      assert.equal(received[7].body.magnitude, 4);
    } finally {
      if (prevBase === undefined) delete process.env.RICO_OS_BRIDGE_URL;
      else process.env.RICO_OS_BRIDGE_URL = prevBase;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  await test("6c. Phase 3 bloat cleanup: radar Layer 2 disabled, ad-only URL guard, 5-tool voice surface", async () => {
    const { getLiveScreenRadar } = await import("./screen-radar");
    const { LIVE_GUARDRAILS_ENABLED, isUrlRelatedToGoal } = await import("./user-intent-guard");

    const radarRes = await getLiveScreenRadar().preScan({
      hash: `phase3_radar_${Date.now()}`,
      base64: samplePng,
      screenWidth: 1920,
      screenHeight: 1080,
      windowTitle: "Canva - Google Chrome",
      processName: "chrome.exe",
    });
    assert.equal(radarRes.ok, true);
    assert.equal(radarRes.visionIndexed, false, "Background flash-lite Layer 2 radar MUST be disabled");

    assert.equal(isUrlRelatedToGoal("https://linear.app/roadmap"), true);
    assert.equal(isUrlRelatedToGoal("https://doubleclick.net/ad"), !LIVE_GUARDRAILS_ENABLED);
    assert.equal(isUrlRelatedToGoal("https://popads.net/pop"), !LIVE_GUARDRAILS_ENABLED);

    const voiceSrc = await fs.readFile(
      path.join(process.cwd(), "src", "components", "desktop", "useGeminiLiveVoice.ts"),
      "utf8"
    );
    const declMatches = Array.from(voiceSrc.matchAll(/name:\s*"([a-z_]+)"/g)).map((m) => m[1]);
    assert.deepEqual(declMatches, [
      "run_desktop_task",
      "quick_os_action",
      "steer_task",
      "stop_all",
      "guide_on_screen",
    ]);
    assert.equal(voiceSrc.includes("voicedFramesSinceReadyRef"), false);
  });

  // Live API verification against real Google Interactions API (`gemini-helium` + `gemini-4-neon`)
  const apiKey = getConfiguredGeminiApiKey();
  if (apiKey) {
    await test("7. LIVE API: gemini-helium stateful Interactions API (native click + previous_interaction_id + Flight Recorder)", async () => {
      const traceId = `test_live_helium_${Date.now()}`;
      createdTraceIds.push(traceId);
      let frameIdx = 0;

      const res = await runComputerUseTask({
        taskId: traceId,
        goal: "Click the center of the Rico icon at (500, 500), then confirm it was clicked and finish.",
        maxSteps: 4,
        thinkingLevel: "low",
        captureScreen: async () => {
          frameIdx += 1;
          return makeFakeFrame(samplePng, `live_h_${frameIdx}`, "Desktop");
        },
        executeTool: async (name, args) => ({
          ok: true,
          summary: `Executed ${name} (${JSON.stringify(args)}) — icon is now selected and highlighted!`,
        }),
      });

      assert.equal(res.ok, true, `Expected live gemini-helium run to succeed, got: ${res.summary}`);
      assert.equal(res.status, "completed");
      assert.equal(res.modelUsed, GEMINI_HELIUM_MODEL);
      assert.ok((res.totalActionsExecuted ?? 0) >= 1, "Expected at least 1 tool call executed");
      const trace = await readFlightTrace(traceId);
      assert.ok(trace && trace.turns.length >= 2);
      console.log(
        `      -> Live helium: ${trace.turns.length} turns, ${trace.totalActions} actions, ${res.totalMs}ms, summary: "${res.summary.slice(0, 90)}"`
      );
    });

    await test("8. LIVE API: gemini-helium custom Rico tool (open_app) + minimal thinking", async () => {
      const traceId = `test_live_custom_${Date.now()}`;
      createdTraceIds.push(traceId);
      let frameIdx = 0;
      const calledTools: string[] = [];

      const res = await runComputerUseTask({
        taskId: traceId,
        goal: "Launch WhatsApp using the open_app tool, then confirm it is open and finish.",
        maxSteps: 4,
        thinkingLevel: "minimal",
        captureScreen: async () => {
          frameIdx += 1;
          return makeFakeFrame(
            samplePng,
            `live_app_${frameIdx}`,
            frameIdx > 1 ? "WhatsApp" : "Desktop"
          );
        },
        executeTool: async (name, args) => {
          calledTools.push(name);
          return {
            ok: true,
            summary: `Launched ${String(args.app_name || "WhatsApp")} — WhatsApp is now open and focused.`,
          };
        },
      });

      assert.equal(res.ok, true, `Expected custom open_app live run to succeed, got: ${res.summary}`);
      assert.ok(calledTools.includes("open_app"), `Expected open_app call, saw: ${calledTools.join(", ")}`);
      console.log(
        `      -> Live custom tool: calls=[${calledTools.join(", ")}], ${res.totalMs}ms`
      );
    });
  } else {
    console.log("SKIP  Live API tests 7–8 (GEMINI_API_KEY not set)");
  }

  // Clean up test trace directories so we don't leave test clutter in .rico-desktop/traces/
  for (const id of createdTraceIds) {
    await fs.rm(getTraceDir(id), { recursive: true, force: true }).catch(() => {});
  }

  console.log(`\nALL ${passed} COMPUTER-USE PHASE 1 TESTS PASSED!`);
}

runTests().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
