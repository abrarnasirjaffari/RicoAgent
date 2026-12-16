import { captureSemanticSnapshot } from "@/lib/browser/semantic-snapshot";
import { captureEyesFrame, locateVisualTargetWithGemini } from "./eyes";
import {
  buildBatchMemoryFills,
  decideNextBrowserStep,
  parseMemoryMdProfile,
} from "./fast-hands-driver";
import {
  createGeminiDecision,
  getConfiguredGeminiApiKey,
} from "./gemini-decision-client";
import { launchLiveChromium } from "./live-session-manager";

/**
 * Pure <canvas> visual test (ZERO HTML buttons or text — simulates Canva / Figma).
 * Draws a blue "Export PNG" button on the left and a red "Delete Slide" button on the right,
 * and records where Rico actually clicks!
 */
const PURE_CANVAS_EYES_HTML = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><title>Canva-Style Pure Canvas Eyes Test</title></head>
<body style="margin:0;background:#0f172a;display:flex;align-items:center;justify-content:center;height:100vh;">
  <canvas id="c" width="1280" height="760"></canvas>
  <script>
    const c = document.getElementById('c');
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, 1280, 760);

    // Header bar
    ctx.fillStyle = '#111827';
    ctx.fillRect(0, 0, 1280, 68);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 24px sans-serif';
    ctx.fillText('Pitch Deck — Slide 1 (Pure Canvas)', 28, 43);

    // Slide artboard
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.fillRect(190, 130, 900, 420);
    ctx.strokeRect(190, 130, 900, 420);
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 46px sans-serif';
    ctx.fillText('Rico AI CFO Seed Deck', 360, 310);

    // Blue visual button on canvas: Export PNG (x: 240..480, y: 600..668)
    ctx.fillStyle = '#0082FB';
    ctx.fillRect(240, 600, 240, 68);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 22px sans-serif';
    ctx.fillText('Export PNG', 298, 642);

    // Green visual button on canvas: Add Chart (x: 520..760, y: 600..668)
    ctx.fillStyle = '#16A34A';
    ctx.fillRect(520, 600, 240, 68);
    ctx.fillStyle = '#ffffff';
    ctx.fillText('Add Chart', 585, 642);

    // Red visual button on canvas: Delete Slide (x: 800..1040, y: 600..668)
    ctx.fillStyle = '#DC2626';
    ctx.fillRect(800, 600, 240, 68);
    ctx.fillStyle = '#ffffff';
    ctx.fillText('Delete Slide', 855, 642);

    window.__lastClick = null;
    c.addEventListener('click', (e) => {
      const r = c.getBoundingClientRect();
      const x = Math.round(e.clientX - r.left);
      const y = Math.round(e.clientY - r.top);
      let hit = 'miss';
      if (x >= 240 && x <= 480 && y >= 600 && y <= 668) hit = 'Export PNG';
      else if (x >= 520 && x <= 760 && y >= 600 && y <= 668) hit = 'Add Chart';
      else if (x >= 800 && x <= 1040 && y >= 600 && y <= 668) hit = 'Delete Slide';
      window.__lastClick = { x, y, hit };
    });
  </script>
</body>
</html>`;

const TEN_FIELD_STARTUP_FORM_HTML = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><title>10-Field Startup Credits Form</title></head>
<body style="font-family:sans-serif;padding:24px;">
  <h1>Startup Cloud Credits Application</h1>
  <form>
    <input name="company" placeholder="Company Name" />
    <input name="email" placeholder="Work Email" />
    <input name="owner" placeholder="Founder Name" />
    <input name="website" placeholder="Company Website" />
    <input name="country" placeholder="Country" />
    <input name="stage" placeholder="Funding Stage" />
    <input name="currency" placeholder="Default Currency" />
    <input name="stack" placeholder="Tech Stack" />
    <button type="button">Submit Application</button>
  </form>
</body>
</html>`;

const FULL_MEMORY = `# MEMORY.md
- Company: Rico Labs
- Email: founder@ricoagent.tech
- Owner: Abrar Nasir
- Website: https://www.ricoagent.tech
- Country: Pakistan
- Stage: Pre-Seed
- Currency: USD
- Tech Stack: Next.js, Tauri, Rust, Playwright`;

async function runRealWorldBenchmark() {
  console.log("==============================================================");
  console.log("🚀 RICO REAL-WORLD EYES + HANDS + SPEED + COST BENCHMARK");
  console.log("==============================================================\n");

  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) {
    console.error("❌ GEMINI_API_KEY missing. Set it in .env.local first.");
    process.exit(1);
  }

  let totalCostUsd = 0;
  let totalInputTokens = 0;
  const decisionLatencies: number[] = [];

  const browser = await launchLiveChromium(true);
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });

    // =========================================================================
    // TEST 1: PURE <CANVAS> EYES TEST (ZERO HTML BUTTONS — LIKE CANVA EDITOR)
    // =========================================================================
    console.log("▶ TEST 1: Can Rico's Eyes SEE a pure <canvas> (like Canva)?");
    await page.setContent(PURE_CANVAS_EYES_HTML);
    const canvasFrame = await captureEyesFrame(page, { quality: 72 });

    // 1A: Ask gemini-decision-2 WITH THE IMAGE ONLY (zero text hints!) what's on the canvas
    const eyesDecision = await createGeminiDecision({
      model: "gemini-decision-2",
      input: [
        {
          type: "image",
          data: canvasFrame.base64,
          mime_type: "image/jpeg",
          resolution: "low",
        },
      ],
      questions: {
        visible_title: {
          type: "choice",
          instructions: "What title is written inside the white slide artboard in this image?",
          criteria: {
            rico_seed_deck: "Rico AI CFO Seed Deck",
            quarterly_report: "Q4 Financial Report",
            blank_page: "Blank slide with no text",
          },
        },
        export_button_color: {
          type: "choice",
          instructions: "What color is the 'Export PNG' button at the bottom of the screen?",
          criteria: {
            blue: "Blue",
            green: "Green",
            red: "Red",
            yellow: "Yellow",
          },
        },
        has_delete_button: {
          type: "noul",
          instructions: "Is there a red 'Delete Slide' button visible in the image?",
        },
      },
      apiKey,
    });
    totalCostUsd += eyesDecision.estimatedCostUsd;
    totalInputTokens += eyesDecision.usage.total_input_tokens;
    decisionLatencies.push(eyesDecision.latencyMs);

    const titleAns = eyesDecision.answers.visible_title;
    const colorAns = eyesDecision.answers.export_button_color;
    const delAns = eyesDecision.answers.has_delete_button;

    console.log(
      `  • Gemini Decision 2 Vision (3 visual questions in 1 pass): ${eyesDecision.latencyMs}ms · ${eyesDecision.usage.total_input_tokens} tokens · $${eyesDecision.estimatedCostUsd.toFixed(6)}`
    );
    console.log(
      `    - Slide title seen:  ${titleAns?.type === "choice" ? `${titleAns.choice} (${Math.round(titleAns.confidence * 100)}%)` : "n/a"}`
    );
    console.log(
      `    - Export btn color:  ${colorAns?.type === "choice" ? `${colorAns.choice} (${Math.round(colorAns.confidence * 100)}%)` : "n/a"}`
    );
    console.log(
      `    - Saw Delete button: ${delAns?.type === "noul" ? `P(yes)=${(delAns.noul * 100).toFixed(1)}%` : "n/a"}`
    );

    // 1B: Visually locate & ACTUALLY CLICK the "Export PNG" button on the pure <canvas>!
    const visualTarget = await locateVisualTargetWithGemini({
      frameBase64: canvasFrame.base64,
      goal: 'Click the blue "Export PNG" button on the canvas',
      pageTitle: "Canva-Style Pure Canvas Eyes Test",
      pageUrl: "about:blank",
      viewport: { width: 1280, height: 760 },
      apiKey,
    });

    if (visualTarget) {
      await page.mouse.click(visualTarget.x, visualTarget.y);
      const clickResult = await page.evaluate(
        () => (window as unknown as { __lastClick?: { x: number; y: number; hit: string } }).__lastClick
      );
      console.log(
        `  • Eyes Grounder Click: (${visualTarget.x}, ${visualTarget.y}) in ${visualTarget.latencyMs}ms → Hit="${clickResult?.hit}" ${
          clickResult?.hit === "Export PNG" ? "✅ EXACT HIT!" : "❌ MISSED"
        }\n`
      );
    } else {
      console.log("  • Eyes Grounder returned null\n");
    }

    // =========================================================================
    // TEST 2: REAL LIVE WEBSITE SPEED (Hacker News + 3 consecutive warm decisions)
    // =========================================================================
    console.log("▶ TEST 2: Real Live Website (https://news.ycombinator.com) — Warm Speed & Cost");
    await page.goto("https://news.ycombinator.com", {
      waitUntil: "domcontentloaded",
      timeout: 15000,
    });

    const counter = { value: 1 };
    const snapStart = performance.now();
    const hnSnap = await captureSemanticSnapshot(page, {
      tabId: "hn-1",
      generation: 1,
      nextRefCounter: counter,
      maxNodes: 80,
    });
    const snapMs = Math.round(performance.now() - snapStart);

    const hnGoals = [
      'Click the "new" link in the top navigation bar',
      'Click the "ask" or "Ask HN" link in the top bar',
      'Click the "show" link in the top navigation bar',
    ];

    for (const goal of hnGoals) {
      const step = await decideNextBrowserStep({
        goal,
        snapshot: hnSnap,
        eyesMode: "dom-only",
        apiKey,
      });
      totalCostUsd += step.estimatedCostUsd;
      totalInputTokens += step.inputTokens;
      decisionLatencies.push(step.latencyMs);
      console.log(
        `  • "${goal}" → ${step.operation} ${step.targetRef ?? ""} ("${step.targetElement?.name ?? ""}") | ${step.latencyMs}ms | conf=${Math.round(step.confidence * 100)}% | ${step.inputTokens} tok | $${step.estimatedCostUsd.toFixed(6)}`
      );
    }
    console.log(`  • Live @eN DOM snapshot extraction: ${snapMs}ms (${hnSnap.elements.length} interactive elements)\n`);

    // =========================================================================
    // TEST 3: BATCHED 8-FIELD STARTUP FORM FILL SPEED ($0 COST!)
    // =========================================================================
    console.log("▶ TEST 3: Batched Multi-Field Startup Form Fill (MEMORY.md, $0 API cost)");
    await page.setContent(TEN_FIELD_STARTUP_FORM_HTML);
    const formSnap = await captureSemanticSnapshot(page, {
      tabId: "form-1",
      generation: 2,
      nextRefCounter: { value: 1 },
    });
    const batchStart = performance.now();
    const fills = buildBatchMemoryFills(formSnap.elements, parseMemoryMdProfile(FULL_MEMORY));
    for (const f of fills) {
      const bareRef = f.ref.replace(/^@/, "");
      await page.locator(`[data-rico-ref="${bareRef}"][data-rico-gen="2"]`).first().fill(f.value);
    }
    const batchMs = Math.round(performance.now() - batchStart);
    const fieldsPerSec = batchMs > 0 ? ((fills.length / batchMs) * 1000).toFixed(1) : "∞";
    console.log(
      `  • Filled ALL ${fills.length} form fields in ${batchMs}ms (${fieldsPerSec} fields/sec!) · API cost: $0.000000\n`
    );

    // =========================================================================
    // SCORECARD
    // =========================================================================
    const avgMs = Math.round(
      decisionLatencies.reduce((a, b) => a + b, 0) / Math.max(1, decisionLatencies.length)
    );
    const warmDomLatencies = decisionLatencies.slice(1);
    const avgWarmDomMs = Math.round(
      warmDomLatencies.reduce((a, b) => a + b, 0) / Math.max(1, warmDomLatencies.length)
    );
    const warmClicksPerSec = avgWarmDomMs > 0 ? (1000 / avgWarmDomMs).toFixed(2) : "0";
    const costPer1000Decisions =
      decisionLatencies.length > 0
        ? ((totalCostUsd / decisionLatencies.length) * 1000).toFixed(4)
        : "0";

    console.log("==============================================================");
    console.log("📊 REAL MEASURED SCORECARD (LIVE ON YOUR MACHINE)");
    console.log("==============================================================");
    console.log(`• Warm DOM Decision Latency:    ${avgWarmDomMs} ms (~${warmClicksPerSec} decisions/sec)`);
    console.log(`• Overall Avg Decision Latency: ${avgMs} ms (incl. multimodal image pass)`);
    console.log(`• Batched Form Speed:           ${fieldsPerSec} fields/sec ($0.00)`);
    console.log(`• Total Input Tokens Used:      ${totalInputTokens} tokens (0 output tokens)`);
    console.log(`• Total Real API Cost This Run: $${totalCostUsd.toFixed(6)}`);
    console.log(`• Projected Cost / 1,000 Steps: ~$${costPer1000Decisions} (Free Tier = $0 up to 10k/day)`);
    console.log("==============================================================");
  } finally {
    await browser.close();
  }
}

runRealWorldBenchmark().catch((err) => {
  console.error("❌ Real-world benchmark failed:", err);
  process.exit(1);
});
