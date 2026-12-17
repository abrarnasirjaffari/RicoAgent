import assert from "node:assert/strict";
import {
  applySteeringToWhatsApp,
  getStreamingPlanner,
  parseCanvaGoal,
  parseWhatsAppGoal,
} from "./streaming-planner";
import {
  getRelevantAppNotesForContext,
  loadAppNotes,
  upsertAppNote,
} from "./app-notes";
import { getLiveControlManager } from "./live-session-manager";

async function waitForStatus(
  planner: ReturnType<typeof getStreamingPlanner>,
  targetStatuses: string[],
  timeoutMs = 25000
) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const snap = planner.getSnapshot();
    if (targetStatuses.includes(snap.status)) return snap;
    await new Promise((r) => setTimeout(r, 150));
  }
  return planner.getSnapshot();
}

async function runPlannerSuite() {
  console.log("==================================================");
  console.log("🚀 Rico Task 4 — Streaming Planner, Steering, WhatsApp & Canva E2E");
  console.log("==================================================\n");

  // 1. WhatsApp 0 ms Goal Parser + Live Mid-Task Steering
  const wa1 = parseWhatsAppGoal(
    "Open WhatsApp, write message to Wasiq: Hey Wasiq, Rico MVP is done"
  );
  assert.ok(wa1, "Expected WhatsApp goal to parse cleanly");
  assert.equal(wa1.recipient, "Wasiq");
  assert.equal(wa1.message, "Hey Wasiq, Rico MVP is done");

  const steeredRecipient = applySteeringToWhatsApp(
    wa1,
    "actually send it to Ali instead"
  );
  assert.equal(steeredRecipient.changedField, "recipient");
  assert.equal(steeredRecipient.updated.recipient, "Ali");

  const steeredMsg = applySteeringToWhatsApp(
    steeredRecipient.updated,
    "change message to We ship tonight!"
  );
  assert.equal(steeredMsg.changedField, "message");
  assert.equal(steeredMsg.updated.message, "We ship tonight!");
  console.log(
    `PASS  [WhatsApp Parser + Live Steering] Wasiq -> Ali · "${steeredMsg.updated.message}"`
  );

  // 2. Canva 0 ms Goal Parser
  const canva = parseCanvaGoal(
    "Open Chrome, go to Canva, search pitch deck template"
  );
  assert.ok(canva, "Expected Canva goal to parse cleanly");
  assert.equal(canva.searchQuery, "pitch deck template");
  console.log(`PASS  [Canva Parser] query="${canva.searchQuery}"`);

  // 3. End-to-End Continuous WhatsApp Flow (Dry-Run Safe: verifies 3s Countdown + Live Steering + Confirm/Cancel!)
  const planner = getStreamingPlanner();
  await planner.startPlan({
    goal: "Open WhatsApp, write message to Wasiq: Hey Wasiq, Rico MVP is done",
    maxSteps: 25,
    dryRun: true,
  });

  const pausedSnap = await waitForStatus(planner, ["paused_message", "completed", "error"], 10000);
  assert.equal(
    pausedSnap.status,
    "paused_message",
    `Expected paused_message for 3s countdown, got ${pausedSnap.status} (${pausedSnap.error})`
  );
  assert.ok(pausedSnap.pendingMessage, "Expected pendingMessage payload for 3s countdown pill");
  assert.equal(pausedSnap.pendingMessage.recipient, "Wasiq");
  assert.equal(pausedSnap.pendingMessage.totalSeconds, 3);

  // Steer mid-countdown: switch recipient to Ali without restarting!
  const steeredSnap = planner.steer("actually send it to Ali instead");
  assert.equal(steeredSnap.pendingMessage?.recipient, "Ali");

  // Confirm 3-second countdown
  const sentSnap = await planner.confirmPendingMessage(steeredSnap.pendingMessage?.id);
  assert.equal(sentSnap.status, "completed");
  assert.equal(sentSnap.pendingMessage, null);
  console.log(
    `PASS  [WhatsApp 3s Countdown + Mid-Task Steering E2E] Paused on Wasiq -> Steered live to Ali -> Confirmed cleanly (${sentSnap.steps.length} steps)`
  );

  // 4. Live Real Canva Flow (Visible Chrome Fast Lane + DOM/Eyes!)
  await planner.startPlan({
    goal: "Open Chrome, go to Canva, search pitch deck template",
    maxSteps: 20,
  });
  const canvaSnap = await waitForStatus(
    planner,
    ["completed", "paused_safety", "error", "stopped"],
    30000
  );
  assert.ok(
    canvaSnap.status === "completed" || canvaSnap.status === "paused_safety",
    `Expected Canva flow to complete or safety-pause, got ${canvaSnap.status} (${canvaSnap.error})`
  );
  assert.ok(canvaSnap.steps.length >= 2, "Expected multi-step Canva execution log");
  console.log(
    `PASS  [LIVE Canva Flow] status=${canvaSnap.status} · lane=${canvaSnap.activeLane} · steps=${canvaSnap.steps.length} · last="${canvaSnap.lastMessage}"`
  );

  // 5. Per-App Custom Instructions (`app-notes.json`) roundtrip + selective matching
  const notesInitial = await loadAppNotes();
  assert.ok(notesInitial.notes.whatsapp, "Expected default WhatsApp note");
  await upsertAppNote("OpenCode", "Keep terminal builds running undisturbed.");
  const matched = await getRelevantAppNotesForContext("Open OpenCode and check git status");
  assert.ok(
    matched.some((n) => n.app.toLowerCase() === "opencode"),
    "Expected OpenCode custom instruction to match selectively"
  );
  assert.ok(
    !matched.some((n) => n.app.toLowerCase() === "whatsapp"),
    "Expected unrelated WhatsApp instructions NOT to bloat prompt"
  );
  console.log(
    `PASS  [Per-App Custom Instructions] app-notes.json persisted & selectively matched (${matched.length} relevant rule)`
  );

  // Clean up any opened browser window from the test
  await getLiveControlManager().closeSession();
  console.log("\n🎉 All Task 4 & Skydive Parity tests PASSED!");
}

runPlannerSuite().catch(async (err) => {
  console.error("❌ Task 4 planner test failed:", err);
  await getLiveControlManager().closeSession().catch(() => {});
  process.exit(1);
});
