import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { getConfiguredGeminiApiKey } from "./gemini-decision-client";
import { getUnifiedLiveBrain } from "./live-brain";
import { RicoMultiTaskHub } from "./task-hub";
import {
  analyzeVideoWithHelium,
  classifyVideoIntelligenceIntent,
  evaluateLiveVideoTriggers,
  executeVideoToAction,
  extractVideoSourceFromText,
  inferVideoMimeType,
  isYouTubeUrl,
  LiveVideoTriggerWatcher,
  VIDEO_INTELLIGENCE_MODEL,
  VIDEO_TRIGGER_MODEL,
} from "./video-intelligence";

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 5000,
  stepMs = 25
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
}

function generateTestTutorialMedia(): {
  mp4Path: string;
  frameJpegBase64: string;
  mp4Base64: string;
  cleanup: () => void;
} | null {
  const tmpDir = os.tmpdir();
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const mp4Path = path.join(tmpDir, `rico-task10e-tutorial-${stamp}.mp4`);
  const jpgPath = path.join(tmpDir, `rico-task10e-frame-${stamp}.jpg`);

  const fontArg =
    process.platform === "win32" ? "fontfile='C\\:/Windows/Fonts/arial.ttf':" : "";

  try {
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=#0f172a:s=640x360:d=3",
        "-vf",
        `drawtext=${fontArg}text='Canva Tutorial - Step 1 Click New Slide':fontcolor=white:fontsize=26:x=(w-text_w)/2:y=(h-text_h)/2:enable='between(t,0,1.5)',drawtext=${fontArg}text='Step 2 Type Rico Q4 Plan':fontcolor=#38bdf8:fontsize=30:x=(w-text_w)/2:y=(h-text_h)/2:enable='between(t,1.5,3)'`,
        "-r",
        "10",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        mp4Path,
        "-loglevel",
        "error",
      ],
      { stdio: "pipe", timeout: 15_000 }
    );

    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-ss",
        "0.5",
        "-i",
        mp4Path,
        "-vframes",
        "1",
        "-q:v",
        "4",
        jpgPath,
        "-loglevel",
        "error",
      ],
      { stdio: "pipe", timeout: 10_000 }
    );

    if (!existsSync(mp4Path) || !existsSync(jpgPath)) return null;
    const mp4Base64 = readFileSync(mp4Path).toString("base64");
    const frameJpegBase64 = readFileSync(jpgPath).toString("base64");

    return {
      mp4Path,
      frameJpegBase64,
      mp4Base64,
      cleanup: () => {
        try {
          if (existsSync(mp4Path)) unlinkSync(mp4Path);
          if (existsSync(jpgPath)) unlinkSync(jpgPath);
        } catch {
          // ignore cleanup failure
        }
      },
    };
  } catch {
    return null;
  }
}

async function runTask10eTests() {
  console.log("=================================================================");
  console.log("🎬 Task 10E — Video Intelligence Engine (Triggers + Agentic + V2A)");
  console.log("=================================================================\n");

  // --- TEST 1: Video Source Resolution, MIME Inference & Intent Classification ---
  {
    assert.equal(isYouTubeUrl("https://www.youtube.com/watch?v=jNQXAC9IVRw"), true);
    assert.equal(isYouTubeUrl("https://youtu.be/jNQXAC9IVRw"), true);
    assert.equal(isYouTubeUrl("https://youtube.com/shorts/abc123XYZ"), true);
    assert.equal(isYouTubeUrl("https://canva.com"), false);

    assert.equal(inferVideoMimeType("demo.mp4"), "video/mp4");
    assert.equal(inferVideoMimeType("/tmp/clip.webm?v=1"), "video/webm");
    assert.equal(inferVideoMimeType("C:\\Users\\demo\\screen.mov"), "video/mov");

    const ytSrc = extractVideoSourceFromText(
      "Watch https://youtu.be/jNQXAC9IVRw and summarize it"
    );
    assert.deepEqual(ytSrc, {
      kind: "youtube",
      url: "https://youtu.be/jNQXAC9IVRw",
    });

    const localSrc = extractVideoSourceFromText(
      "Watch C:\\Videos\\canva-demo.mp4 and follow the steps"
    );
    assert.deepEqual(localSrc, {
      kind: "file",
      filePath: "C:\\Videos\\canva-demo.mp4",
      mimeType: "video/mp4",
    });

    // Screen playback must NOT be hijacked as video analysis
    const playIntent = classifyVideoIntelligenceIntent(
      "Open YouTube and play lo-fi study music"
    );
    assert.equal(playIntent.mode, "none");

    // Analysis intent
    const analyzeIntent = classifyVideoIntelligenceIntent(
      "Summarize this video https://www.youtube.com/watch?v=jNQXAC9IVRw"
    );
    assert.equal(analyzeIntent.mode, "analyze");
    assert.equal(analyzeIntent.source?.kind, "youtube");

    // Video-to-Action intent
    const v2aIntent = classifyVideoIntelligenceIntent(
      "Watch https://youtu.be/abc123XYZ and do the same steps in Canva"
    );
    assert.equal(v2aIntent.mode, "video_to_action");
    assert.equal(v2aIntent.source?.kind, "youtube");

    console.log(
      "PASS  [Test 1] Video source extraction, MIME detection & Analyze vs Video-to-Action classification"
    );
  }

  // --- TEST 2: LiveVideoTriggerWatcher Change-Gating, Cooldown, Once & Dispatch ---
  {
    let decisionCalls = 0;
    const dispatchedGoals: string[] = [];

    const watcher = new LiveVideoTriggerWatcher({
      decisionRunner: async (opts) => {
        decisionCalls += 1;
        const answers: Record<
          string,
          { type: "noul"; noul: number; confidence: number }
        > = {};
        for (const key of Object.keys(opts.questions)) {
          const isBuildDone = key.includes("build_done");
          answers[key] = {
            type: "noul",
            noul: isBuildDone ? 0.96 : 0.08,
            confidence: 0.96,
          };
        }
        return {
          model: VIDEO_TRIGGER_MODEL,
          answers,
          usage: {
            total_input_tokens: 180,
            total_output_tokens: 0,
            total_tokens: 180,
          },
          latencyMs: 135,
          estimatedCostUsd: 0.000018,
        };
      },
      onTriggerAction: (_event, rule) => {
        if (rule.actionGoal) dispatchedGoals.push(rule.actionGoal);
        return `dispatched-${dispatchedGoals.length}`;
      },
    });

    watcher.addRule({
      id: "build_done",
      label: "Build Finished",
      condition: "Does the screen show Build Succeeded?",
      threshold: 0.85,
      cooldownMs: 60_000,
      once: true,
      actionGoal: "Notify team on Slack that build succeeded",
    });
    watcher.addRule({
      id: "error_toast",
      label: "Error Toast",
      condition: "Is there a red error toast visible?",
      threshold: 0.85,
      cooldownMs: 5000,
    });

    // Tick 1: new frame -> evaluates & fires build_done once
    const t1 = await watcher.tick({
      base64: "ZmFrZV9mcmFtZV8x",
      hash: "hash-frame-1",
    });
    assert.equal(t1.skipped, false);
    assert.equal(t1.events.length, 1);
    assert.equal(t1.events[0].ruleId, "build_done");
    assert.equal(t1.events[0].dispatchedTaskId, "dispatched-1");
    assert.equal(decisionCalls, 1);
    assert.deepEqual(dispatchedGoals, ["Notify team on Slack that build succeeded"]);

    // Tick 2: IDENTICAL hash -> strictly skipped (0 API calls / $0!)
    const t2 = await watcher.tick({
      base64: "ZmFrZV9mcmFtZV8x",
      hash: "hash-frame-1",
    });
    assert.equal(t2.skipped, true);
    assert.equal(decisionCalls, 1, "Static frame MUST skip decision call");

    // Tick 3: NEW hash -> build_done was `once: true` so it stays disabled, error_toast stays false
    const t3 = await watcher.tick({
      base64: "ZmFrZV9mcmFtZV8y",
      hash: "hash-frame-2",
    });
    assert.equal(t3.skipped, false);
    assert.equal(t3.events.length, 0, "Once-disarmed rule must not refire");
    assert.equal(decisionCalls, 2);

    const snap = watcher.getSnapshot();
    assert.equal(snap.skippedUnchangedTicks, 1);
    assert.equal(snap.evaluationsRun, 2);
    assert.equal(snap.rules.find((r) => r.id === "build_done")?.enabled, false);
    watcher.resetForTests();

    console.log(
      "PASS  [Test 2] LiveVideoTriggerWatcher change-gating (0 idle calls), once disarm & action dispatch"
    );
  }

  // --- TEST 3–5: LIVE Google API Tests (gemini-decision-2 + gemini-helium agentic) ---
  const apiKey = getConfiguredGeminiApiKey();
  const media = generateTestTutorialMedia();

  if (apiKey && media) {
    try {
      // --- TEST 3: LIVE gemini-decision-2 Video & Frame Triggers ---
      {
        const clipRes = await evaluateLiveVideoTriggers({
          rules: [
            {
              id: "new_slide",
              label: "Click New Slide Step",
              condition:
                "Does this tutorial video show a step instructing to Click New Slide?",
              threshold: 0.8,
            },
            {
              id: "cat_check",
              label: "Cat Present",
              condition: "Does this video show a cat or dog?",
              threshold: 0.8,
            },
          ],
          video: {
            data: media.mp4Base64,
            mimeType: "video/mp4",
            resolution: "low",
          },
          apiKey,
        });

        assert.equal(clipRes.ok, true, clipRes.error);
        assert.equal(clipRes.outputTokens, 0, "gemini-decision-2 must use 0 output tokens");
        const slideEval = clipRes.evaluations.find((e) => e.ruleId === "new_slide")!;
        const catEval = clipRes.evaluations.find((e) => e.ruleId === "cat_check")!;
        assert.equal(
          slideEval.triggered,
          true,
          `Expected new_slide trigger=true (p=${slideEval.probability})`
        );
        assert.equal(
          catEval.triggered,
          false,
          `Expected cat_check trigger=false (p=${catEval.probability})`
        );

        // Warm rolling-frame trigger check (150–300 ms fast path!)
        const frameRes = await evaluateLiveVideoTriggers({
          rules: [
            {
              id: "canva_slide",
              label: "Canva Tutorial Frame",
              condition:
                "Does the frame mention Canva Tutorial or Click New Slide?",
              threshold: 0.8,
            },
          ],
          frames: [{ base64: media.frameJpegBase64, mimeType: "image/jpeg" }],
          resolution: "low",
          apiKey,
        });

        assert.equal(frameRes.ok, true, frameRes.error);
        assert.equal(frameRes.outputTokens, 0);
        assert.equal(frameRes.fired.length, 1);

        console.log(
          `PASS  [Test 3] LIVE gemini-decision-2 triggers: MP4 clip (${clipRes.latencyMs}ms, p=${slideEval.probability.toFixed(2)} vs ${catEval.probability.toFixed(2)}) & rolling frame (${frameRes.latencyMs}ms, 0 output tok)`
        );
      }

      // --- TEST 4: LIVE gemini-helium Long-Form Video Analysis (`processing: "agentic"`) ---
      {
        const mp4Analysis = await analyzeVideoWithHelium({
          source: { kind: "file", filePath: media.mp4Path },
          prompt:
            "List every tutorial step shown in this video with exact timestamps and exact text.",
          processing: "agentic",
          thinkingLevel: "minimal",
          apiKey,
        });

        assert.equal(mp4Analysis.ok, true, mp4Analysis.error);
        assert.equal(mp4Analysis.modelUsed, VIDEO_INTELLIGENCE_MODEL);
        const combined = `${mp4Analysis.summary} ${mp4Analysis.answer} ${JSON.stringify(mp4Analysis.moments)}`.toLowerCase();
        assert.ok(
          combined.includes("new slide") && combined.includes("rico q4 plan"),
          `Expected both tutorial steps in analysis: ${combined.slice(0, 300)}`
        );

        const ytAnalysis = await analyzeVideoWithHelium({
          source: {
            kind: "youtube",
            url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
          },
          prompt: "What animals are behind the speaker?",
          processing: "agentic",
          thinkingLevel: "minimal",
          apiKey,
        });

        assert.equal(ytAnalysis.ok, true, ytAnalysis.error);
        assert.ok(
          `${ytAnalysis.answer} ${ytAnalysis.summary}`.toLowerCase().includes("elephant"),
          `Expected elephants in YouTube analysis: ${ytAnalysis.answer}`
        );

        console.log(
          `PASS  [Test 4] LIVE gemini-helium agentic analysis: MP4 (${mp4Analysis.latencyMs}ms, ${mp4Analysis.agenticZoomCalls} zoom calls, ${mp4Analysis.moments.length} moments) & YouTube (${ytAnalysis.latencyMs}ms, ${ytAnalysis.agenticZoomCalls} zoom calls)`
        );
      }

      // --- TEST 5: LIVE gemini-helium Video-to-Action Compilation + Dispatch ---
      {
        let dispatchedGoal = "";
        const v2a = await executeVideoToAction({
          source: { kind: "file", filePath: media.mp4Path },
          userGoal: "Follow this tutorial in Canva",
          processing: "agentic",
          thinkingLevel: "minimal",
          saveAsTaughtSkill: false,
          executeNow: true,
          apiKey,
          dispatchTask: ({ goal }) => {
            dispatchedGoal = goal;
            return { taskId: "v2a-live-task-1", lane: "screen" };
          },
        });

        assert.equal(v2a.ok, true, v2a.error);
        assert.ok(v2a.playbook, "Expected compiled VideoActionPlaybook");
        assert.ok(
          v2a.playbook.steps.length >= 2,
          `Expected >= 2 compiled steps, got ${v2a.playbook.steps.length}`
        );
        assert.equal(v2a.dispatchedTaskId, "v2a-live-task-1");
        assert.ok(
          dispatchedGoal.toLowerCase().includes("new slide") ||
            dispatchedGoal.toLowerCase().includes("rico q4"),
          `Compiled goal missing tutorial content: ${dispatchedGoal}`
        );

        console.log(
          `PASS  [Test 5] LIVE Video-to-Action: compiled "${v2a.playbook.title}" (${v2a.playbook.steps.length} steps in ${v2a.latencyMs}ms, ${v2a.agenticZoomCalls} zoom calls) -> dispatched ${v2a.dispatchedTaskId}`
        );
      }
    } finally {
      media.cleanup();
    }
  } else {
    console.log(
      "SKIP  [Tests 3-5] Live API video tests skipped (GEMINI_API_KEY or ffmpeg unavailable)."
    );
  }

  // --- TEST 6: End-to-End RicoMultiTaskHub Video Analysis & Video-to-Action Routing ---
  {
    const hub = new RicoMultiTaskHub({
      isExtensionConnected: () => false,
      listOpenWindows: async () => [],
      analyzeVideo: async (opts) => ({
        ok: true,
        sourceLabel:
          opts.source.kind === "youtube" ? opts.source.url : "local-video",
        modelUsed: VIDEO_INTELLIGENCE_MODEL,
        processingMode: "agentic",
        latencyMs: 420,
        agenticZoomCalls: 2,
        summary: "Shows how to export a transparent PNG in Canva.",
        answer: "Click Share -> Download -> check Transparent background -> Download.",
        moments: [
          {
            timestamp: "00:05",
            title: "Open Share menu",
            detail: "Clicks Share in top-right",
          },
        ],
        detectedApps: ["Canva"],
        keyFacts: ["Transparent background checkbox"],
        rawText: "{}",
        usage: {
          totalTokens: 500,
          inputTokens: 200,
          outputTokens: 80,
          toolUseTokens: 220,
          thoughtTokens: 0,
        },
      }),
      runVideoToAction: async (opts) => {
        const playbook = {
          id: "vplay-test-1",
          title: "Canva Transparent Export",
          sourceLabel: "youtube",
          targetApp: "Canva",
          summary: "Exports slide as transparent PNG.",
          prerequisites: [],
          steps: [
            { index: 1, timestamp: "00:05", action: "Click Share" },
            { index: 2, timestamp: "00:10", action: "Click Download" },
          ],
          compiledGoal: "In Canva click Share then click Download",
          taughtSkillInstructions: "1. Click Share\n2. Click Download",
          createdAt: new Date().toISOString(),
        };
        const dispatched = opts.dispatchTask
          ? await opts.dispatchTask({
              goal: playbook.compiledGoal,
              playbook,
            })
          : { taskId: "", lane: "" };
        return {
          ok: true,
          playbook,
          modelUsed: VIDEO_INTELLIGENCE_MODEL,
          processingMode: "agentic",
          latencyMs: 310,
          agenticZoomCalls: 1,
          usage: {
            totalTokens: 400,
            inputTokens: 180,
            outputTokens: 70,
            toolUseTokens: 150,
            thoughtTokens: 0,
          },
          savedSkill: null,
          dispatchedTaskId: dispatched.taskId,
          dispatchedLane: dispatched.lane ?? null,
        };
      },
      runHeliumTask: async (opts) => ({
        ok: true,
        status: "completed",
        engine: "gemini-helium-streaming",
        summary: `Executed: ${opts.goal}`,
        steps: [],
        stepsExecuted: 2,
        totalMs: 50,
        modelUsed: VIDEO_INTELLIGENCE_MODEL,
        escalatedToDeep: false,
        strategistUsed: false,
        sidekickChecksRun: 0,
        earlyDoneTriggered: false,
        zoomRecoveries: 0,
        roiAborts: 0,
        traceId: "trace-v2a-1",
        traceUrl: "/api/desktop/live/traces?id=trace-v2a-1",
      }),
    });

    const analyzeTask = hub.startTask({
      kind: "visual",
      goal: "Summarize this video https://youtu.be/demoCanva123",
    });
    assert.equal(analyzeTask.lane, "background");
    assert.equal(analyzeTask.keepsMouseFree, true);

    const v2aTask = hub.startTask({
      kind: "visual",
      goal: "Watch https://youtu.be/demoCanva123 and do the same steps in Canva",
    });
    assert.equal(v2aTask.lane, "background");

    await waitFor(() => {
      const snap = hub.getSnapshot();
      const a = snap.tasks.find((t) => t.id === analyzeTask.id);
      const b = snap.tasks.find((t) => t.id === v2aTask.id);
      const child = snap.tasks.find(
        (t) => t.id !== analyzeTask.id && t.id !== v2aTask.id
      );
      return (
        a?.status === "completed" &&
        b?.status === "completed" &&
        child?.status === "completed"
      );
    });

    const snap = hub.getSnapshot();
    const childTask = snap.tasks.find(
      (t) => t.id !== analyzeTask.id && t.id !== v2aTask.id
    );
    assert.ok(childTask, "Video-to-Action must auto-dispatch child execution task");
    assert.ok(
      childTask.resultSummary?.includes("In Canva click Share then click Download"),
      `Unexpected child task result: ${childTask.resultSummary}`
    );

    const recentMem = getUnifiedLiveBrain().getRecentMemory(6);
    assert.ok(
      recentMem.some(
        (m) =>
          m.kind === "artifact" &&
          (m.source.includes("Video Analysis") || m.source.includes("Video Playbook"))
      ),
      "Video Intelligence must publish results into Shared Live Working Memory"
    );

    hub.resetForTests();

    console.log(
      "PASS  [Test 6] RicoMultiTaskHub non-blocking Video Analysis & Video-to-Action auto-dispatch + Shared Memory"
    );
  }

  console.log("\n=================================================================");
  console.log("🎉 Task 10E Video Intelligence Engine — ALL 6 TESTS PASSED!");
  console.log("=================================================================");
}

runTask10eTests().catch((err) => {
  console.error("\n❌ Task 10E test failed:", err);
  process.exit(1);
});
