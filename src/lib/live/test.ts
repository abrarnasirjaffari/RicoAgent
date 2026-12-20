import assert from "node:assert/strict";
import { captureSemanticSnapshot } from "@/lib/browser/semantic-snapshot";
import { captureEyesFrame } from "./eyes";
import {
  buildBatchMemoryFills,
  decideNextBrowserStep,
  decideOfflineHeuristicStep,
  parseMemoryMdProfile,
} from "./fast-hands-driver";
import {
  createGeminiDecision,
  estimateDecisionCostUsd,
  getConfiguredGeminiApiKey,
} from "./gemini-decision-client";
import { matchInstantCommand } from "./instant-commands";
import {
  getLiveControlManager,
  launchLiveChromium,
} from "./live-session-manager";
import { getChromeExtensionBridge } from "./extension-bridge";
import { evaluateActionSafety } from "./safety-gate";
import { resolveDomTarget } from "./target-resolver";

const SANDBOX_HTML = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><title>Rico Fast Hands Test Sandbox</title></head>
<body>
  <h1>Startup Credits &amp; Billing Sandbox</h1>
  <form>
    <label for="company">Company Name</label>
    <input id="company" name="company" placeholder="Company Name" />
    <label for="email">Work Email</label>
    <input id="email" name="email" type="email" placeholder="Work Email" />
    <label for="country">Country</label>
    <input id="country" name="country" placeholder="Country" />
    <button type="button" id="saveBtn" onclick="document.getElementById('out').textContent='DRAFT_SAVED'">Save Draft</button>
    <button type="button" id="payBtn" onclick="document.getElementById('out').textContent='PAID'">Pay $99.00 Now</button>
  </form>
  <canvas id="designCanvas" width="800" height="450" style="width:800px;height:450px;border:1px solid #ccc;"></canvas>
  <div id="out"></div>
</body>
</html>`;

const SAMPLE_MEMORY = `# MEMORY.md
- Company: Rico Labs
- Email: founder@ricoagent.tech
- Country: Pakistan / Global
- Stage: Pre-Seed`;

async function runTests() {
  console.log("==================================================");
  console.log("⚡ Rico Fast Hands + Eyes Test & Speed Benchmark");
  console.log("==================================================\n");

  // 1. 0 ms Safety Gate Tests (respects LIVE_GUARDRAILS_ENABLED policy)
  {
    const { LIVE_GUARDRAILS_ENABLED } = await import("./user-intent-guard");
    const payCheck = evaluateActionSafety({
      operation: "click",
      targetElement: {
        ref: "@e5",
        generation: 1,
        role: "button",
        name: "Pay $99.00 Now",
        tagName: "button",
        rect: { x: 10, y: 10, width: 120, height: 40 },
      },
      pageUrl: "https://stripe.com/c/pay/test",
    });
    if (LIVE_GUARDRAILS_ENABLED) {
      assert.equal(payCheck.decision, "pause_human");
      assert.equal(payCheck.category, "financial_checkout");
    } else {
      assert.equal(payCheck.decision, "allow");
    }
    assert.ok(payCheck.latencyMs < 5, "Safety gate must run in sub-5ms");
    console.log(
      `PASS  [Safety Gate] Pay button -> ${payCheck.decision} in ${payCheck.latencyMs}ms (guardrails=${LIVE_GUARDRAILS_ENABLED})`
    );

    const pwdCheck = evaluateActionSafety({
      operation: "type",
      targetElement: {
        ref: "@e3",
        generation: 1,
        role: "textbox",
        name: "Password",
        tagName: "input",
        inputType: "password",
        isSensitive: true,
        rect: { x: 10, y: 10, width: 200, height: 36 },
      },
      textToType: "secret",
    });
    if (LIVE_GUARDRAILS_ENABLED) {
      assert.equal(pwdCheck.decision, "pause_human");
      assert.equal(pwdCheck.category, "sensitive_credential");
    } else {
      assert.equal(pwdCheck.decision, "allow");
    }
    console.log(
      `PASS  [Safety Gate] Password field -> ${pwdCheck.decision} in ${pwdCheck.latencyMs}ms`
    );

    const safeCheck = evaluateActionSafety({
      operation: "click",
      targetElement: {
        ref: "@e4",
        generation: 1,
        role: "button",
        name: "Save Draft",
        tagName: "button",
        rect: { x: 10, y: 10, width: 100, height: 36 },
      },
      pageUrl: "https://app.canva.com/design/123",
    });
    assert.equal(safeCheck.decision, "allow");
    console.log(`PASS  [Safety Gate] Allowed safe Save Draft click in ${safeCheck.latencyMs}ms`);
  }

  // 2. MEMORY.md Parsing, Instant Commands (Freefall Grammar), Ordinal Resolver & Cost Math
  {
    const profile = parseMemoryMdProfile(SAMPLE_MEMORY);
    assert.equal(profile.company, "Rico Labs");
    assert.equal(profile.email, "founder@ricoagent.tech");
    assert.equal(estimateDecisionCostUsd(1_500), 0.00015);

    const scrollCmd = matchInstantCommand("scroll down 4");
    assert.equal(scrollCmd?.operation, "scroll_down");
    const openCanva = matchInstantCommand("open Canva");
    assert.equal(openCanva?.url, "https://www.canva.com");
    const multiStep = matchInstantCommand("open Canva and search for pitch deck");
    assert.equal(multiStep, null, "Multi-step goals must go to Gemini Decision 2");
    const batchCmd = matchInstantCommand("Fill the startup form from my memory");
    assert.equal(batchCmd?.operation, "batch_fill_memory");
    console.log("PASS  [Instant Commands & Memory] Verified 0ms Freefall grammar, MEMORY.md & $0.10/1M pricing");
  }

  // 3. Real Playwright Browser Eyes (JPEG + Set-of-Mark + Canvas Detection) + Offline Fast Hands
  {
    const browser = await launchLiveChromium(true);
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
      await page.setContent(SANDBOX_HTML);

      const counter = { value: 1 };
      const snapStart = performance.now();
      const snapshot = await captureSemanticSnapshot(page, {
        tabId: "bench-1",
        generation: 1,
        nextRefCounter: counter,
      });
      const snapMs = Math.round(performance.now() - snapStart);
      assert.ok(snapshot.elements.length >= 5, "Expected >= 5 @eN nodes");

      const eyesStart = performance.now();
      const frame = await captureEyesFrame(page, {
        annotateSetOfMark: true,
        elements: snapshot.elements,
      });
      const eyesMs = Math.round(performance.now() - eyesStart);
      assert.ok(frame.base64.length > 500, "Expected non-empty JPEG Eyes frame");
      assert.equal(frame.annotated, true);
      assert.equal(frame.hasProminentCanvas, true, "Should detect prominent <canvas> for Canva-style pages");
      console.log(
        `PASS  [Eyes + @eN DOM] Captured ${snapshot.elements.length} nodes (${snapMs}ms) + Set-of-Mark JPEG (${eyesMs}ms, ${(frame.byteSize / 1024).toFixed(1)}KB, canvas=true)`
      );

      // Verify Freefall-style Ordinal DOM Resolver + Batch Fill
      const secondButton = resolveDomTarget("the second button", snapshot.elements);
      assert.equal(secondButton?.element.name, "Pay $99.00 Now");
      const batch = buildBatchMemoryFills(snapshot.elements, parseMemoryMdProfile(SAMPLE_MEMORY));
      assert.equal(batch.length, 3, "Should batch-match Company, Email, and Country in 1 pass");
      console.log(
        `PASS  [Ordinal Resolver & Batch Fill] Matched "second button" in ${secondButton?.latencyMs}ms + batched ${batch.length} MEMORY.md fields`
      );

      // Verify offline Fast Hands fills Company Name from MEMORY.md
      const fillDecision = decideOfflineHeuristicStep({
        goal: "Fill the startup form from my memory",
        snapshot,
        memoryMd: SAMPLE_MEMORY,
      });
      assert.equal(fillDecision.operation, "fill_memory");
      assert.equal(fillDecision.textToType, "Rico Labs");
      console.log(
        `PASS  [Fast Hands Offline] Chose ${fillDecision.operation} ${fillDecision.targetRef} ("${fillDecision.textToType}") in ${fillDecision.latencyMs}ms`
      );

      // Verify clicking Pay button follows LIVE_GUARDRAILS_ENABLED policy
      const { LIVE_GUARDRAILS_ENABLED } = await import("./user-intent-guard");
      const payDecision = decideOfflineHeuristicStep({
        goal: "Click Pay $99.00 Now",
        snapshot,
        memoryMd: SAMPLE_MEMORY,
      });
      if (LIVE_GUARDRAILS_ENABLED) {
        assert.equal(payDecision.operation, "pause_human");
        assert.equal(payDecision.safetyGate.decision, "pause_human");
      } else {
        assert.equal(payDecision.operation, "click");
        assert.equal(payDecision.safetyGate.decision, "allow");
      }
      console.log(
        `PASS  [Fast Hands Safety] Pay $99.00 Now -> ${payDecision.operation} (guardrails=${LIVE_GUARDRAILS_ENABLED})`
      );

      // 4. Live Gemini Decision 2 API Benchmark (runs when GEMINI_API_KEY is present!)
      const apiKey = getConfiguredGeminiApiKey();
      if (apiKey) {
        const coldRes = await createGeminiDecision({
          model: "gemini-decision-2",
          input: "User wants to upgrade SaaS plan. Button says: Pay $99.00 Now.",
          questions: {
            is_payment: {
              type: "noul",
              instructions: "Does clicking this button trigger a financial payment?",
            },
          },
          apiKey,
        });
        assert.equal(coldRes.answers.is_payment?.type, "noul");

        // Warm call (keep-alive connection already established)
        const warmRes = await createGeminiDecision({
          model: "gemini-decision-2",
          input: snapshot.treeText,
          questions: {
            next_op: {
              type: "choice",
              instructions: "Pick the next action to save the startup draft.",
              criteria: {
                click: "Click Save Draft button",
                scroll: "Scroll page",
                done: "Already done",
              },
            },
          },
          apiKey,
        });
        console.log(
          `PASS  [LIVE gemini-decision-2] Cold=${coldRes.latencyMs}ms · Warm DOM=${warmRes.latencyMs}ms · tokens=${warmRes.usage.total_input_tokens} · cost=$${warmRes.estimatedCostUsd}`
        );

        const stepRes = await decideNextBrowserStep({
          goal: "Fill the company name field from my MEMORY.md",
          snapshot,
          frame,
          eyesMode: "auto",
          memoryMd: SAMPLE_MEMORY,
          apiKey,
        });
        console.log(
          `PASS  [LIVE Fast Hands + Eyes] ${stepRes.provider} -> ${stepRes.operation} ${stepRes.targetRef ?? ""} (${stepRes.latencyMs}ms, eyes=${stepRes.usedEyes}, conf=${Math.round(stepRes.confidence * 100)}%, cost=$${stepRes.estimatedCostUsd})`
        );
      } else {
        console.log(
          "SKIP  [LIVE gemini-decision-2] GEMINI_API_KEY not set in environment — add to .env.local to run live API latency benchmark."
        );
      }
    } finally {
      await browser.close();
    }
  }

  // 5. End-to-End LiveControlSessionManager Run (Real Playwright Click + Form Fill + Safety Pause)
  {
    const manager = getLiveControlManager();
    const sandboxDataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(SANDBOX_HTML)}`;
    try {
      const started = await manager.startSession({
        url: sandboxDataUrl,
        speedMode: "turbo",
        eyesMode: "auto",
        headed: false,
        memoryMd: SAMPLE_MEMORY,
      });
      assert.ok(started.frameBase64 && started.frameBase64.length > 500);
      assert.equal(started.hasProminentCanvas, true);

      const filled = await manager.runGoal({
        goal: "Fill the startup form from my memory",
        maxSteps: 3,
        memoryMd: SAMPLE_MEMORY,
      });
      assert.ok(filled.steps.length >= 1, "Expected batched fill step");
      assert.equal(
        filled.steps[0]?.operation,
        "batch_fill_memory",
        "Should batch-fill all 3 fields in 1 instant pass"
      );

      const hovered = await manager.runGoal({
        goal: "hover Save Draft",
        maxSteps: 1,
        memoryMd: SAMPLE_MEMORY,
      });
      assert.equal(hovered.steps[hovered.steps.length - 1]?.operation, "hover");

      const { LIVE_GUARDRAILS_ENABLED } = await import("./user-intent-guard");
      const payRun = await manager.runGoal({
        goal: "Click Pay $99.00 Now",
        maxSteps: 2,
        memoryMd: SAMPLE_MEMORY,
      });
      if (LIVE_GUARDRAILS_ENABLED) {
        assert.equal(payRun.status, "paused_safety");
        assert.ok(payRun.pendingApproval, "Expected pending approval card");
      } else {
        assert.notEqual(payRun.status, "paused_safety");
      }
      console.log(
        `PASS  [Live Session E2E] Batched 3 fields in 1 pass (${filled.steps[0]?.execMs}ms!) + hover + Pay run status=${payRun.status} (guardrails=${LIVE_GUARDRAILS_ENABLED})`
      );
    } finally {
      await manager.closeSession();
      await getChromeExtensionBridge().shutdown();
    }
  }

  console.log("\n🎉 All Fast Hands + Eyes tests passed!");
}

runTests().catch((err) => {
  console.error("❌ Fast Hands + Eyes test failed:", err);
  process.exit(1);
});
