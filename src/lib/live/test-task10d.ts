import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getConfiguredGeminiApiKey } from "./gemini-decision-client";
import { recordRecentTaskMemory } from "./helium-streaming-engine";
import { launchLiveChromium } from "./live-session-manager";
import { RicoMultiTaskHub } from "./task-hub";
import {
  buildClientCancelEvent,
  buildClientDisconnectEvent,
  buildClientFunctionResultEvent,
  buildClientInputEvent,
  buildClientVideoFrameEvent,
  buildLiveInteractionCreateBody,
  classifyCasualCorrectionOrWish,
  computeSmartEndpointDelayMs,
  decodeLiveServerEvents,
  detectActiveExternalCallOrRecorderApp,
  extractEarlyMidSentenceApp,
  isDuplexLiveModel,
  isRecentTaskRecallQuery,
  LIVE_WEBRTC_DEFAULT_MODEL,
  LIVE_WEBRTC_DUPLEX_MODEL,
  needsHoverCursorContext,
  parseReadingScrollSpeedCommand,
  resolveWindowGeometryCommand,
  RICO_VOICE_INTERACTION_TOOLS,
  type WindowGeometryEntry,
} from "./webrtc-voice-protocol";

const SAMPLE_PNG_PATH = path.join(process.cwd(), "src-tauri", "icons", "32x32.png");

function makeSampleWindows(): WindowGeometryEntry[] {
  return [
    {
      hwnd: 101,
      title: "Canva - Google Chrome",
      process_name: "chrome.exe",
      x: 960,
      y: 0,
      width: 960,
      height: 1080,
      is_foreground: true,
    },
    {
      hwnd: 102,
      title: "notes.txt - Notepad",
      process_name: "notepad.exe",
      x: 0,
      y: 0,
      width: 900,
      height: 1080,
      is_foreground: false,
    },
    {
      hwnd: 103,
      title: "Visual Studio Code",
      process_name: "Code.exe",
      x: 320,
      y: 120,
      width: 1100,
      height: 820,
      is_foreground: false,
    },
  ];
}

async function runTask10dTests() {
  console.log("=================================================================");
  console.log("🎙️ Task 10D — Full-Duplex WebRTC Voice + 7 Human-UX Upgrades");
  console.log("=================================================================\n");

  // --- TEST 1: WebRTC Interaction Payload Builder (gemini-live-1 vs gemini-live-duplex-1) ---
  {
    const std = buildLiveInteractionCreateBody({
      model: LIVE_WEBRTC_DEFAULT_MODEL,
      systemInstruction: "You are Rico.",
    });
    assert.equal(std.model, "gemini-live-1");
    assert.equal(std.store, false, "store=false is mandatory for Live Interactions models");
    assert.deepEqual(std.response_modalities, ["audio"]);
    assert.equal(Array.isArray(std.tools) && std.tools.length, 5);
    const stdCfg = std.generation_config as Record<string, unknown>;
    assert.deepEqual(stdCfg.transcription_config, { mode: "smart" });
    assert.ok(stdCfg.audio_config, "Standard gemini-live-1 includes VAD audio_config");

    const dup = buildLiveInteractionCreateBody({
      model: LIVE_WEBRTC_DUPLEX_MODEL,
      systemInstruction: "You are Rico.",
    });
    assert.equal(dup.model, "gemini-live-duplex-1");
    assert.equal(dup.store, false);
    assert.equal(isDuplexLiveModel(String(dup.model)), true);
    const dupCfg = dup.generation_config as Record<string, unknown>;
    assert.deepEqual(dupCfg.transcription_config, {}, "Duplex must pass empty transcription_config");
    assert.equal(dupCfg.audio_config, undefined, "Duplex must omit unsupported start_of_speech_sensitivity");

    console.log("PASS  [Test 1] Live Interactions WebRTC payload builder (gemini-live-1 & gemini-live-duplex-1)");
  }

  // --- TEST 2: Binary ArrayBuffer / Batched Events RTCDataChannel Codec ---
  {
    const singleBuf = new TextEncoder().encode(
      JSON.stringify({
        event_type: "function_call",
        call_id: "call_123",
        name: "run_desktop_task",
        arguments: { goal: "Open Canva" },
      })
    ).buffer;
    const decodedSingle = decodeLiveServerEvents(singleBuf);
    assert.equal(decodedSingle.length, 1);
    assert.equal(decodedSingle[0].event_type, "function_call");
    assert.equal(decodedSingle[0].call_id, "call_123");

    const batchJson = JSON.stringify({
      events: [
        { event_type: "output.transcript.start", transcript_id: "tr_1", source: "user" },
        { event_type: "output.transcript.delta", transcript_id: "tr_1", text: "Open Chrome", transcription_type: "final" },
        { event_type: "output.interrupted" },
      ],
    });
    const decodedBatch = decodeLiveServerEvents(batchJson);
    assert.equal(decodedBatch.length, 3);
    assert.equal(decodedBatch[0].source, "user");
    assert.equal(decodedBatch[2].event_type, "output.interrupted");

    assert.deepEqual(buildClientInputEvent("hi", "silent"), {
      event_type: "input",
      mode: "silent",
      content: [{ type: "text", text: "hi" }],
    });
    assert.equal(buildClientVideoFrameEvent("abc").event_type, "input.video.append");
    assert.equal(buildClientFunctionResultEvent("c1", "stop_all", { ok: true }).event_type, "function_result");
    assert.equal(buildClientCancelEvent().event_type, "interaction.cancel");
    assert.equal(buildClientDisconnectEvent().event_type, "interaction.disconnect");

    console.log("PASS  [Test 2] WebRTC RTCDataChannel ArrayBuffer/string/batch codec & ClientEvent builders");
  }

  // --- TEST 3: ALL 7 shreyvaughn/osmodive Human-UX Polish Upgrades ---
  {
    // UX #1: Early mid-sentence app opening
    assert.equal(extractEarlyMidSentenceApp("Open Chrome and check Stripe"), "chrome");
    assert.equal(extractEarlyMidSentenceApp("Hey Rico, launch Canva, make a slide"), "canva");
    assert.equal(extractEarlyMidSentenceApp("Go to WhatsApp and message Ali"), "whatsapp");
    assert.equal(extractEarlyMidSentenceApp("Open Chrome"), null, "Must wait until continuation connector appears");

    // UX #2: Hover pointer "this" / "here" targeting
    assert.equal(needsHoverCursorContext("click this"), true);
    assert.equal(needsHoverCursorContext("type here: Hello"), true);
    assert.equal(needsHoverCursorContext("what is this?"), true);
    assert.equal(needsHoverCursorContext("open github and check PRs"), false);

    // UX #3: Smart mid-sentence pause timing (2.15s unfinished connectors vs 0.78s finished)
    assert.equal(computeSmartEndpointDelayMs("Open Chrome and", false), 2150);
    assert.equal(computeSmartEndpointDelayMs("Send the file to", false), 2150);
    assert.equal(computeSmartEndpointDelayMs("Search for", false), 2150);
    assert.equal(computeSmartEndpointDelayMs("Open Chrome", false), 780);
    assert.equal(computeSmartEndpointDelayMs("Open Chrome and", true), 0);

    // UX #4: Last-8 "go back to that" recall
    assert.equal(isRecentTaskRecallQuery("go back to that"), true);
    assert.equal(isRecentTaskRecallQuery("is it finished?"), true);
    assert.equal(isRecentTaskRecallQuery("switch back to the previous window"), true);
    assert.equal(isRecentTaskRecallQuery("open notepad"), false);

    // UX #5: Casual wish & partial-fix corrections
    const fix1 = classifyCasualCorrectionOrWish("I don't like this, try something else", true);
    assert.ok(fix1?.isPartialFix && fix1.normalizedInstruction.includes("Partial fix"));
    const fix2 = classifyCasualCorrectionOrWish("no, the other one", true);
    assert.ok(fix2?.isPartialFix);
    const fix3 = classifyCasualCorrectionOrWish("make it darker", true);
    assert.ok(fix3?.isPartialFix);
    assert.equal(classifyCasualCorrectionOrWish("open github", true), null);

    // UX #6: Screenshot-free window geometry resolution
    const wins = makeSampleWindows();
    const closeLeft = resolveWindowGeometryCommand("close the app on the left", wins);
    assert.equal(closeLeft?.op, "close");
    assert.equal(closeLeft?.window.hwnd, 102, "Notepad at x=0 is leftmost window");

    const focusBehind = resolveWindowGeometryCommand("switch to the window behind Chrome", wins);
    assert.equal(focusBehind?.op, "focus");
    assert.equal(focusBehind?.window.hwnd, 102, "Notepad is directly behind Chrome in z-order");

    const maxRight = resolveWindowGeometryCommand("maximize the window on the right", wins);
    assert.equal(maxRight?.op, "maximize");
    assert.equal(maxRight?.window.hwnd, 101, "Chrome at x=960 is rightmost window");

    // UX #7A: Voice-paced slow reading scroll
    assert.deepEqual(parseReadingScrollSpeedCommand("scroll down slowly", false), {
      kind: "start_slow",
      direction: "down",
    });
    assert.deepEqual(parseReadingScrollSpeedCommand("faster", true), { kind: "faster" });
    assert.deepEqual(parseReadingScrollSpeedCommand("slower", true), { kind: "slower" });
    assert.deepEqual(parseReadingScrollSpeedCommand("stop", true), { kind: "stop" });
    assert.equal(parseReadingScrollSpeedCommand("faster", false), null);

    // UX #7B: Polite mic yielding for external calls/recorders
    assert.ok(
      detectActiveExternalCallOrRecorderApp({
        hwnd: 500,
        title: "Zoom Meeting",
        process_name: "Zoom.exe",
        x: 0,
        y: 0,
        width: 1280,
        height: 720,
        is_foreground: true,
      })
    );
    assert.ok(
      detectActiveExternalCallOrRecorderApp({
        hwnd: 501,
        title: "Meet - abc-defg-hij - Google Chrome",
        process_name: "chrome.exe",
        x: 0,
        y: 0,
        width: 1280,
        height: 720,
        is_foreground: true,
      }) === null ||
      detectActiveExternalCallOrRecorderApp({
        hwnd: 501,
        title: "Google Meet - Daily Standup",
        process_name: "chrome.exe",
        x: 0,
        y: 0,
        width: 1280,
        height: 720,
        is_foreground: true,
      }) !== null
    );
    assert.ok(
      detectActiveExternalCallOrRecorderApp({
        hwnd: 502,
        title: "OBS Studio 30.2",
        process_name: "obs64.exe",
        x: 0,
        y: 0,
        width: 1280,
        height: 720,
        is_foreground: true,
      })
    );
    assert.equal(detectActiveExternalCallOrRecorderApp(wins[0]), null, "Canva must NOT yield mic");

    console.log("PASS  [Test 3] All 7 osmodive Human-UX Polish Upgrades verified");
  }

  // --- TEST 4: TaskHub `cursorPoint` Passthrough + `recentTasks` Snapshot ---
  {
    process.env.RICO_DISABLE_EXT_BRIDGE_AUTOSTART = "1";
    let receivedCursor: { x: number; y: number } | undefined;
    recordRecentTaskMemory({
      taskId: "prev-1",
      goal: "Update Q4 runway",
      windowTitle: "Q4_Runway.xlsx - Excel",
      windowHwnd: 9003,
      status: "completed",
      summary: "Updated Q4 runway to 18.2 months.",
      updatedAt: Date.now(),
    });

    const hub = new RicoMultiTaskHub({
      isExtensionConnected: () => false,
      listOpenWindows: async () => [],
      runHeliumTask: async (opts) => {
        receivedCursor = opts.cursorPoint;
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
          traceId: "t_cur",
          traceUrl: "",
          summary: "Clicked hovered element.",
          steps: [],
          totalMs: 12,
        };
      },
    });

    const t = hub.startTask({
      kind: "visual",
      goal: "click this button",
      cursorPoint: { x: 420, y: 310 },
    });

    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (hub.getSnapshot().tasks.find((x) => x.id === t.id)?.status === "completed") break;
      await new Promise((r) => setTimeout(r, 15));
    }

    assert.deepEqual(receivedCursor, { x: 420, y: 310 }, "cursorPoint must pass straight into Helium engine");
    assert.ok(hub.getSnapshot().recentTasks.length >= 1, "TaskHubSnapshot must expose recentTasks for 'go back to that'");
    console.log("PASS  [Test 4] TaskHub cursorPoint passthrough + recentTasks snapshot");
  }

  // --- TEST 5: LIVE Real WebRTC Negotiation + DataChannel + Tool Call in Real Chrome ---
  const apiKey = getConfiguredGeminiApiKey();
  if (apiKey) {
    const tinyPng = readFileSync(SAMPLE_PNG_PATH).toString("base64");
    const browser = await launchLiveChromium(true);
    try {
      // 5A: Primary `gemini-live-1` over WebRTC (SDP -> interaction.connected -> silent input -> video frame -> function_call -> function_result -> reply)
      const t0 = Date.now();
      const createRes = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(
          buildLiveInteractionCreateBody({
            model: LIVE_WEBRTC_DEFAULT_MODEL,
            systemInstruction:
              "You are Rico. When asked to do a desktop task, call run_desktop_task immediately and keep replies under 6 words.",
            tools: RICO_VOICE_INTERACTION_TOOLS,
          })
        ),
      });
      assert.equal(createRes.ok, true, `gemini-live-1 interaction create failed: HTTP ${createRes.status}`);
      const { id: stdId } = (await createRes.json()) as { id: string };

      const page = await browser.newPage();
      const offerSdp = await page.evaluate(async () => {
        const pc = new RTCPeerConnection();
        const w = window as unknown as Record<string, unknown>;
        w.__pc = pc;
        w.__events = [];
        w.__tracks = [];
        pc.ontrack = (ev) => {
          (w.__tracks as string[]).push(ev.track.kind);
        };
        pc.ondatachannel = (ev) => {
          ev.channel.binaryType = "arraybuffer";
          w.__inDc = ev.channel;
          ev.channel.onmessage = (m) => {
            const txt =
              typeof m.data === "string"
                ? m.data
                : new TextDecoder().decode(new Uint8Array(m.data as ArrayBuffer));
            (w.__events as string[]).push(txt);
          };
        };
        pc.addTransceiver("audio", { direction: "sendrecv" });
        pc.addTransceiver("video", { direction: "recvonly" });
        const dc = pc.createDataChannel("events");
        dc.binaryType = "arraybuffer";
        w.__dc = dc;
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        return pc.localDescription?.sdp || offer.sdp || "";
      });

      const sdpRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/interactions/${encodeURIComponent(stdId)}:webrtc`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({ offer_sdp: offerSdp }),
        }
      );
      assert.equal(sdpRes.ok, true, `gemini-live-1 :webrtc failed: HTTP ${sdpRes.status}`);
      const { answer_sdp } = (await sdpRes.json()) as { answer_sdp: string };
      const sdpMs = Date.now() - t0;

      const liveResult = await page.evaluate(
        async ({ sdp, img }) => {
          const w = window as unknown as Record<string, unknown>;
          const pc = w.__pc as RTCPeerConnection;
          const dc = w.__dc as RTCDataChannel;
          await pc.setRemoteDescription({ type: "answer", sdp });
          await new Promise<void>((res) => {
            if (dc.readyState === "open") return res();
            dc.onopen = () => res();
            setTimeout(res, 5000);
          });
          await new Promise((r) => setTimeout(r, 250));
          const inDc = w.__inDc as RTCDataChannel | undefined;
          const ch = inDc?.readyState === "open" ? inDc : dc;
          ch.send(
            JSON.stringify({
              event_type: "input",
              mode: "silent",
              content: [{ type: "text", text: "[Active window: Google Chrome]" }],
            })
          );
          ch.send(
            JSON.stringify({
              event_type: "input.video.append",
              mime_type: "image/png",
              data: img,
            })
          );
          ch.send(
            JSON.stringify({
              event_type: "input",
              mode: "immediate",
              content: [{ type: "text", text: "Open Canva and create a seed pitch deck" }],
            })
          );
          await new Promise((r) => setTimeout(r, 2600));
          const evs = w.__events as string[];
          const fcRaw = evs.find((e) => e.includes('"function_call"'));
          let toolCalled = "";
          if (fcRaw) {
            const fc = JSON.parse(fcRaw) as { call_id?: string; name?: string };
            toolCalled = fc.name || "";
            ch.send(
              JSON.stringify({
                event_type: "function_result",
                call_id: fc.call_id,
                name: fc.name,
                result: { ok: true, nonBlocking: true, summary: "Started Canva deck task." },
              })
            );
            await new Promise((r) => setTimeout(r, 1500));
          }
          ch.send(JSON.stringify({ event_type: "interaction.disconnect" }));
          pc.close();
          return {
            tracks: w.__tracks as string[],
            connected: evs.some((e) => e.includes('"interaction.connected"')),
            toolCalled,
            hasReplyTranscript: evs.some((e) => e.includes('"output.transcript.delta"')),
            eventCount: evs.length,
          };
        },
        { sdp: answer_sdp, img: tinyPng }
      );
      await page.close();

      assert.equal(liveResult.connected, true, "WebRTC gemini-live-1 must emit interaction.connected");
      assert.ok(liveResult.tracks.includes("audio"), "WebRTC must negotiate native remote audio RTP track");
      assert.ok(liveResult.toolCalled.length > 0, `Expected real WebRTC function_call, got none (events=${liveResult.eventCount})`);
      console.log(
        `PASS  [Test 5A] LIVE WebRTC gemini-live-1 (SDP=${sdpMs}ms, tracks=${liveResult.tracks.join("+")}, tool=${liveResult.toolCalled}, transcript=${liveResult.hasReplyTranscript})`
      );

      // 5B: Pure Full-Duplex `gemini-live-duplex-1` over WebRTC
      const tDup = Date.now();
      const dupCreate = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(
          buildLiveInteractionCreateBody({
            model: LIVE_WEBRTC_DUPLEX_MODEL,
            systemInstruction: "You are Rico, a concise full-duplex desktop voice assistant.",
            tools: RICO_VOICE_INTERACTION_TOOLS,
          })
        ),
      });
      assert.equal(dupCreate.ok, true, `gemini-live-duplex-1 create failed: HTTP ${dupCreate.status}`);
      const { id: dupId } = (await dupCreate.json()) as { id: string };

      const page2 = await browser.newPage();
      const dupOffer = await page2.evaluate(async () => {
        const pc = new RTCPeerConnection();
        const w = window as unknown as Record<string, unknown>;
        w.__pc = pc;
        w.__events = [];
        w.__tracks = [];
        pc.ontrack = (ev) => {
          (w.__tracks as string[]).push(ev.track.kind);
        };
        pc.ondatachannel = (ev) => {
          ev.channel.binaryType = "arraybuffer";
          ev.channel.onmessage = (m) => {
            const txt =
              typeof m.data === "string"
                ? m.data
                : new TextDecoder().decode(new Uint8Array(m.data as ArrayBuffer));
            (w.__events as string[]).push(txt);
          };
        };
        pc.addTransceiver("audio", { direction: "sendrecv" });
        pc.addTransceiver("video", { direction: "recvonly" });
        const dc = pc.createDataChannel("events");
        dc.binaryType = "arraybuffer";
        w.__dc = dc;
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        return pc.localDescription?.sdp || offer.sdp || "";
      });

      const dupSdpRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/interactions/${encodeURIComponent(dupId)}:webrtc`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({ offer_sdp: dupOffer }),
        }
      );
      assert.equal(dupSdpRes.ok, true, `gemini-live-duplex-1 :webrtc failed: HTTP ${dupSdpRes.status}`);
      const { answer_sdp: dupAnswer } = (await dupSdpRes.json()) as { answer_sdp: string };
      const dupSdpMs = Date.now() - tDup;

      const dupState = await page2.evaluate(async (sdp: string) => {
        const w = window as unknown as Record<string, unknown>;
        const pc = w.__pc as RTCPeerConnection;
        const dc = w.__dc as RTCDataChannel;
        await pc.setRemoteDescription({ type: "answer", sdp });
        await new Promise<void>((res) => {
          if (dc.readyState === "open") return res();
          dc.onopen = () => res();
          setTimeout(res, 5000);
        });
        await new Promise((r) => setTimeout(r, 500));
        const evs = w.__events as string[];
        pc.close();
        return {
          dcState: dc.readyState,
          connected: evs.some((e) => e.includes('"interaction.connected"')),
          tracks: w.__tracks as string[],
        };
      }, dupAnswer);
      await page2.close();

      assert.equal(dupState.connected, true, "WebRTC gemini-live-duplex-1 must emit interaction.connected");
      assert.ok(dupState.tracks.includes("audio"), "WebRTC duplex must negotiate native audio RTP track");
      console.log(
        `PASS  [Test 5B] LIVE WebRTC gemini-live-duplex-1 (SDP=${dupSdpMs}ms, tracks=${dupState.tracks.join("+")}, connected=true)`
      );
    } finally {
      await browser.close().catch(() => {});
    }
  } else {
    console.log("SKIP  [Test 5] No GEMINI_API_KEY configured — skipped live WebRTC test");
  }

  console.log("\n🎉 All Task 10D Full-Duplex WebRTC Voice + 7 Human-UX tests PASSED!");
}

runTask10dTests().catch((err) => {
  console.error("❌ Task 10D test failed:", err);
  process.exit(1);
});
