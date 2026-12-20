"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  canonicalOpenDedupeKey,
  classifyCloseHotkeySafety,
  classifySteeringVsNewTask,
  hasValidUserInstruction,
  isMultiStepCompoundGoal,
  isUrlRelatedToGoal,
  parseTeachCommand,
  splitCompoundParallelGoal,
  splitMultiTasks,
} from "@/lib/live/user-intent-guard";
import {
  executeDirectOsAction,
  isContinuousScrollActive,
  matchUrgentTailCommand,
  osDriveHotkey,
  osDrivePaste,
  osDriveScroll,
  osFocusWindow,
  osLaunchApp,
  osWindowAction,
  parseDirectOsActionCommand,
  startContinuousScroll,
  stopContinuousScroll,
  type DesktopWindowInfo,
  type TargetWindowHint,
} from "@/components/desktop/overlay/osControlClient";

export type LiveVoiceStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "speaking"
  | "error";

export interface LiveVoiceTranscriptItem {
  id: string;
  speaker: "user" | "rico" | "tool";
  text: string;
  ts: number;
}

export interface UseGeminiLiveVoiceOptions {
  memoryMd: string;
  soulMd?: string;
  /** Latest JPEG base64 frame from Live Control Eyes or Rust DXGI capture (change-gated <= 1 FPS). */
  liveFrameBase64?: string | null;
  liveFrameUpdatedAt?: number | null;
  /** Currently active user desktop window (captured right before Ctrl+Space). */
  activeWindow?: DesktopWindowInfo | null;
  /** Open desktop windows so Rico understands available apps/profiles. */
  openWindows?: DesktopWindowInfo[];
  /** Physical desktop screen dimensions for mapping normalized 0-1000 coordinates. */
  screenSize?: { width: number; height: number } | null;
  /** Whether Rico's Chrome Extension Fast Lane is currently paired. */
  extensionConnected?: boolean;
  /** Whether a foreground visual screen task is currently running in TaskHub. */
  hasActiveScreenTask?: boolean;
  onToolExecuted?: (summary: string, toolName: string) => void;
  onPlanStarted?: (goal: string) => void;
  onUserTranscript?: (text: string) => void;
  onRicoReply?: (text: string) => void;
  onStatusChange?: (status: LiveVoiceStatus) => void;
  onNotify?: (msg: string) => void;
}

interface GeminiLiveToolCall {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
}

interface GeminiLiveServerMessage {
  setupComplete?: Record<string, unknown>;
  setup_complete?: Record<string, unknown>;
  goAway?: { timeLeft?: string };
  sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean };
  toolCall?: { functionCalls?: GeminiLiveToolCall[] };
  toolCallCancellation?: { ids?: string[] };
  serverContent?: {
    interrupted?: boolean;
    turnComplete?: boolean;
    interactionStatus?: string;
    inputTranscription?: { text?: string; finished?: boolean };
    outputTranscription?: { text?: string; finished?: boolean };
    modelTurn?: {
      parts?: Array<{
        text?: string;
        thought?: boolean;
        inlineData?: { mimeType?: string; data?: string };
      }>;
    };
  };
  error?: { message?: string; status?: string; code?: number };
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToInt16Array(b64: string): Int16Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer);
}

function downsampleFloat32ToPcm16(
  input: Float32Array,
  inputRate: number,
  targetRate = 16000
): ArrayBuffer {
  if (inputRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out.buffer;
  }

  const ratio = inputRate / targetRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Int16Array(outLength);
  let offsetResult = 0;
  let offsetBuffer = 0;

  while (offsetResult < outLength) {
    const nextOffsetBuffer = Math.min(
      input.length,
      Math.round((offsetResult + 1) * ratio)
    );
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += input[i];
      count++;
    }
    const sample = count > 0 ? Math.max(-1, Math.min(1, accum / count)) : 0;
    out[offsetResult] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }

  return out.buffer;
}

const STANDBY_IDLE_TEARDOWN_MS = 4 * 60 * 1000;

/**
 * Real-time Gemini Live 1 (`gemini-live-1`) Voice + Active Window + Screen Vision hook.
 *
 * Task 6 Skydive Speed & Understanding Overhaul:
 * - P0: Injects active window metadata + change-gated JPEG screen frames; provides OS hotkey,
 *   focus, type, click, and scroll tools operating directly on the user's open Chrome profile.
 * - P1: Warm persistent WebSocket (`pauseListening` / `resumeListening`) + pre-minted token
 *   cache + proactive `goAway` rotation -> cuts `Ctrl+Space` summon from ~2.1s to < 50 ms.
 * - P2: Off-thread `AudioWorkletNode` (~28 ms chunks) + tight VAD (`silenceDurationMs: 220`,
 *   `END_OF_SPEECH_SENSITIVITY_HIGH`) + 0 ms deduplicated local fast-path router.
 */
export function useGeminiLiveVoice(opts: UseGeminiLiveVoiceOptions) {
  const {
    memoryMd,
    soulMd,
    liveFrameBase64,
    liveFrameUpdatedAt,
    activeWindow,
    openWindows,
    screenSize,
    extensionConnected,
    hasActiveScreenTask,
    onToolExecuted,
    onPlanStarted,
    onUserTranscript,
    onRicoReply,
    onStatusChange,
    onNotify,
  } = opts;

  const [status, setStatus] = useState<LiveVoiceStatus>("idle");
  const [isMuted, setIsMuted] = useState(false);
  /** Text-only replies by default (silent, ultra-fast — matches Skydive/Freefall). Toggle Speak on anytime. */
  const [speakReplies, setSpeakReplies] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [latestUserTranscript, setLatestUserTranscript] = useState<string>("");
  const [transcripts, setTranscripts] = useState<LiveVoiceTranscriptItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [framesStreamed, setFramesStreamed] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const micWorkletRef = useRef<AudioWorkletNode | null>(null);
  const micProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const micZeroGainRef = useRef<GainNode | null>(null);
  const playCtxRef = useRef<AudioContext | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const isMutedRef = useRef(false);
  const isStandbyRef = useRef(false);
  const standbyTimerRef = useRef<number | null>(null);
  const speakRepliesRef = useRef(false);
  const resumptionHandleRef = useRef<string | null>(null);
  const lastFrameSentAtRef = useRef<number>(0);
  const lastFrameKeyRef = useRef<number | null>(null);
  const trailingFrameTimerRef = useRef<number | null>(null);
  const burstUntilRef = useRef<number>(0);
  const latestFrameRef = useRef<{ base64: string | null; updatedAt: number | null }>({
    base64: liveFrameBase64 ?? null,
    updatedAt: liveFrameUpdatedAt ?? null,
  });
  const sessionReadyAtRef = useRef<number>(0);
  const lastWindowContextKeyRef = useRef<string>("");
  const setupCompleteRef = useRef(false);
  const lastMicUiUpdateRef = useRef<number>(0);
  const currentUserUtteranceRef = useRef<{ text: string; ts: number }>({ text: "", ts: 0 });
  const lastUserInstructionRef = useRef<{ text: string; ts: number }>({ text: "", ts: 0 });
  const currentRicoUtteranceRef = useRef<{ text: string; ts: number }>({ text: "", ts: 0 });
  const lastToolCallAtRef = useRef<number>(0);
  const localFastPathTimerRef = useRef<number | null>(null);
  const recentExecutedKeysRef = useRef<Map<string, number>>(new Map());
  const connectingRef = useRef(false);
  const voiceInstanceIdRef = useRef(
    `voice-${Math.random().toString(36).slice(2, 9)}`
  );
  const voiceLockChannelRef = useRef<BroadcastChannel | null>(null);

  // Keep latest dynamic context in refs so `connect` and tool handlers stay stable
  const contextRef = useRef({
    activeWindow,
    openWindows: openWindows ?? [],
    screenSize: screenSize ?? null,
    extensionConnected: Boolean(extensionConnected),
    hasActiveScreenTask: Boolean(hasActiveScreenTask),
  });
  useEffect(() => {
    contextRef.current = {
      activeWindow,
      openWindows: openWindows ?? [],
      screenSize: screenSize ?? null,
      extensionConnected: Boolean(extensionConnected),
      hasActiveScreenTask: Boolean(hasActiveScreenTask),
    };
  }, [activeWindow, openWindows, screenSize, extensionConnected, hasActiveScreenTask]);

  const callbacksRef = useRef({
    onToolExecuted,
    onPlanStarted,
    onUserTranscript,
    onRicoReply,
    onStatusChange,
    onNotify,
  });
  useEffect(() => {
    callbacksRef.current = {
      onToolExecuted,
      onPlanStarted,
      onUserTranscript,
      onRicoReply,
      onStatusChange,
      onNotify,
    };
  }, [onToolExecuted, onPlanStarted, onUserTranscript, onRicoReply, onStatusChange, onNotify]);

  const updateStatus = useCallback((next: LiveVoiceStatus) => {
    setStatus(next);
    callbacksRef.current.onStatusChange?.(next);
  }, []);

  const appendTranscript = useCallback(
    (speaker: LiveVoiceTranscriptItem["speaker"], text: string) => {
      const clean = text.trim();
      if (!clean) return;
      setTranscripts((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.speaker === speaker && Date.now() - last.ts < 3000) {
          const updated = [...prev];
          updated[updated.length - 1] = {
            ...last,
            text: `${last.text} ${clean}`.replace(/\s+/g, " ").trim(),
            ts: Date.now(),
          };
          return updated.slice(-16);
        }
        return [
          ...prev,
          { id: `tx-${Date.now()}-${Math.random()}`, speaker, text: clean, ts: Date.now() },
        ].slice(-16);
      });
    },
    []
  );

  const flushPlaybackQueue = useCallback(() => {
    for (const src of Array.from(activeSourcesRef.current)) {
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    activeSourcesRef.current.clear();
    if (playCtxRef.current) {
      nextPlayTimeRef.current = playCtxRef.current.currentTime;
    }
  }, []);

  const enqueuePcm24kAudio = useCallback((b64Data: string) => {
    try {
      if (!playCtxRef.current || playCtxRef.current.state === "closed") {
        playCtxRef.current = new AudioContext({ sampleRate: 24000 });
        nextPlayTimeRef.current = playCtxRef.current.currentTime;
      }
      const ctx = playCtxRef.current;
      if (ctx.state === "suspended") {
        void ctx.resume();
      }

      const pcm16 = base64ToInt16Array(b64Data);
      if (pcm16.length === 0) return;

      const audioBuffer = ctx.createBuffer(1, pcm16.length, 24000);
      const channel = audioBuffer.getChannelData(0);
      for (let i = 0; i < pcm16.length; i++) {
        channel[i] = pcm16[i] / 0x8000;
      }

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);

      const startAt = Math.max(ctx.currentTime + 0.01, nextPlayTimeRef.current);
      nextPlayTimeRef.current = startAt + audioBuffer.duration;
      activeSourcesRef.current.add(source);
      setStatus("speaking");

      source.onended = () => {
        activeSourcesRef.current.delete(source);
        if (activeSourcesRef.current.size === 0 && wsRef.current?.readyState === WebSocket.OPEN) {
          setStatus("connected");
        }
      };

      source.start(startAt);
    } catch {
      // ignore decode error
    }
  }, []);

  useEffect(() => {
    latestFrameRef.current = {
      base64: liveFrameBase64 ?? null,
      updatedAt: liveFrameUpdatedAt ?? null,
    };
  }, [liveFrameBase64, liveFrameUpdatedAt]);

  /**
   * Sends the latest captured screen frame into the open Gemini Live 1 WebSocket immediately.
   * Uses a trailing-edge timer so a fresh screen change arriving inside the throttle window
   * is NEVER dropped — Gemini Live ALWAYS receives the latest screen!
   */
  const pushLatestFrameToWs = useCallback((force = false) => {
    const ws = wsRef.current;
    const { base64, updatedAt } = latestFrameRef.current;
    if (
      isStandbyRef.current ||
      !base64 ||
      !ws ||
      ws.readyState !== WebSocket.OPEN ||
      !setupCompleteRef.current
    ) {
      return;
    }
    const now = Date.now();
    const minGapMs = now < burstUntilRef.current ? 320 : 650;
    if (!force) {
      if (updatedAt && lastFrameKeyRef.current === updatedAt) return;
      const elapsed = now - lastFrameSentAtRef.current;
      if (elapsed < minGapMs) {
        // NEVER drop a changed frame! Schedule a trailing push the exact ms the throttle window opens!
        if (trailingFrameTimerRef.current === null) {
          trailingFrameTimerRef.current = window.setTimeout(() => {
            trailingFrameTimerRef.current = null;
            pushLatestFrameToWs(true);
          }, Math.max(40, minGapMs - elapsed + 10));
        }
        return;
      }
    }
    if (trailingFrameTimerRef.current !== null) {
      window.clearTimeout(trailingFrameTimerRef.current);
      trailingFrameTimerRef.current = null;
    }
    lastFrameKeyRef.current = updatedAt ?? now;
    lastFrameSentAtRef.current = now;
    try {
      ws.send(
        JSON.stringify({
          realtimeInput: {
            video: {
              mimeType: "image/jpeg",
              data: base64,
            },
          },
        })
      );
      setFramesStreamed((c) => c + 1);
    } catch {
      // ignore
    }
  }, []);

  /**
   * Tracks active window metadata locally without injecting unsolicited `clientContent`
   * `role: "user"` messages into Gemini Live.
   */
  const pushWindowContextToSession = useCallback((force = false) => {
    const { activeWindow: aw, openWindows: wins, extensionConnected: ext } =
      contextRef.current;
    const key = `${aw?.hwnd ?? 0}:${aw?.title ?? ""}:${wins.length}:${ext}`;
    if (!force && key === lastWindowContextKeyRef.current) return;
    lastWindowContextKeyRef.current = key;
  }, []);

  const resolveTargetHint = useCallback((targetWindowTitle?: string): TargetWindowHint => {
    const clean = targetWindowTitle?.trim();
    if (clean) return { targetTitle: clean };
    const aw = contextRef.current.activeWindow;
    if (aw) return { targetHwnd: aw.hwnd, targetTitle: aw.title };
    return {};
  }, []);

  const wasJustExecutedLocally = useCallback((dedupeKey: string, windowMs = 700): boolean => {
    const key = dedupeKey.toLowerCase();
    const prevTs = recentExecutedKeysRef.current.get(key);
    return typeof prevTs === "number" && Date.now() - prevTs < windowMs;
  }, []);

  const markExecutedLocally = useCallback((dedupeKey: string) => {
    const now = Date.now();
    recentExecutedKeysRef.current.set(dedupeKey.toLowerCase(), now);
    if (recentExecutedKeysRef.current.size > 32) {
      for (const [k, ts] of Array.from(recentExecutedKeysRef.current.entries())) {
        if (now - ts > 5_000) recentExecutedKeysRef.current.delete(k);
      }
    }
  }, []);

  const executeLiveToolCall = useCallback(
    async (call: GeminiLiveToolCall) => {
      const ws = wsRef.current;
      const callId = call.id || `call-${Date.now()}`;
      const name = call.name || "";
      const args = call.args || {};

      let toolResponse: Record<string, unknown> = { ok: false, error: "Unknown tool" };
      let summaryLabel = name;
      let shouldNotifyUi = true;
      lastToolCallAtRef.current = Date.now();
      if (localFastPathTimerRef.current !== null) {
        window.clearTimeout(localFastPathTimerRef.current);
        localFastPathTimerRef.current = null;
      }

      // Clean warm-up guard: ignore spurious tool emissions in the first 300 ms right after connect
      const isStopTool = name === "stop_all";
      if (!isStopTool && Date.now() - sessionReadyAtRef.current < 300) {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              toolResponse: {
                functionResponses: [
                  {
                    id: callId,
                    name,
                    response: { ok: false, error: "Wait for the user's instruction." },
                  },
                ],
              },
            })
          );
        }
        return;
      }

      try {
        if (name === "run_desktop_task") {
          const goal = String(args.goal || "").trim();
          const deepMode = Boolean(args.deep_mode);
          const parallelBg = Boolean(args.parallel_background);
          const url = typeof args.url === "string" ? args.url.trim() : undefined;

          if (!goal) {
            toolResponse = { ok: false, error: "goal is required." };
            summaryLabel = "Missing task goal.";
          } else if (parallelBg) {
            const res = await fetch("/api/desktop/live/tasks", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "start",
                kind: url ? "background_browser" : "background",
                goal,
                url,
              }),
            });
            const data = (await res.json().catch(() => ({}))) as {
              ok?: boolean;
              task?: { id: string; title: string };
              activeCount?: number;
            };
            summaryLabel = `Running in parallel: ${data.task?.title || goal}`;
            toolResponse = {
              ok: Boolean(data.ok),
              taskId: data.task?.id,
              activeTasks: data.activeCount ?? 1,
              parallel: true,
              nonBlocking: true,
              summary: summaryLabel,
            };
          } else {
            const multi = splitMultiTasks(goal);
            const dual = splitCompoundParallelGoal(goal);
            if (multi && multi.screenTasks.length + multi.backgroundTasks.length >= 2) {
              await Promise.all([
                ...multi.backgroundTasks.map((bgGoal) =>
                  fetch("/api/desktop/live/tasks", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "start", kind: "background", goal: bgGoal }),
                  })
                ),
                ...multi.screenTasks.map((scGoal) =>
                  fetch("/api/desktop/live/tasks", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      action: "start",
                      kind: "visual",
                      goal: scGoal,
                      deepMode,
                      windowTitle: contextRef.current.activeWindow?.title,
                    }),
                  })
                ),
              ]);
              const totalCount = multi.screenTasks.length + multi.backgroundTasks.length;
              summaryLabel = `Started ${totalCount} tasks (${multi.backgroundTasks.length} parallel, ${multi.screenTasks.length} screen).`;
              toolResponse = { ok: true, activeTasks: totalCount, nonBlocking: true, summary: summaryLabel };
            } else if (dual) {
              const [visRes] = await Promise.all([
                fetch("/api/desktop/live/tasks", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    action: "start",
                    kind: "visual",
                    goal: dual.screenGoal,
                    deepMode,
                    windowTitle: contextRef.current.activeWindow?.title,
                  }),
                }),
                fetch("/api/desktop/live/tasks", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ action: "start", kind: "background", goal: dual.backgroundGoal }),
                }),
              ]);
              const visData = (await visRes.json().catch(() => ({}))) as {
                ok?: boolean;
                task?: { id: string };
                activeCount?: number;
              };
              summaryLabel = `Started 2 parallel tasks: ${dual.screenGoal.slice(0, 28)} + ${dual.backgroundGoal.slice(0, 28)}`;
              toolResponse = {
                ok: Boolean(visData.ok),
                taskId: visData.task?.id,
                activeTasks: visData.activeCount ?? 2,
                nonBlocking: true,
                parallel: true,
                summary: summaryLabel,
              };
            } else if (
              contextRef.current.hasActiveScreenTask &&
              classifySteeringVsNewTask(goal, true) === "steer"
            ) {
              const res = await fetch("/api/desktop/live/tasks", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "steer", instruction: goal }),
              });
              const data = (await res.json().catch(() => ({}))) as { ok?: boolean };
              summaryLabel = `Steered: “${goal}”`;
              toolResponse = { ok: Boolean(data.ok), steered: true, summary: summaryLabel };
            } else {
              const res = await fetch("/api/desktop/live/tasks", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  action: "start",
                  kind: "visual",
                  goal,
                  url,
                  deepMode,
                  windowTitle: contextRef.current.activeWindow?.title,
                }),
              });
              const data = (await res.json().catch(() => ({}))) as {
                ok?: boolean;
                task?: { id: string; status: string; title: string };
                activeCount?: number;
              };
              summaryLabel =
                data.task?.status === "queued"
                  ? `Queued: ${data.task.title}`
                  : `Started: ${data.task?.title || goal}`;
              toolResponse = {
                ok: Boolean(data.ok),
                taskId: data.task?.id,
                status: data.task?.status || "running",
                activeTasks: data.activeCount ?? 1,
                nonBlocking: true,
                summary: summaryLabel,
              };
            }
          }
        } else if (name === "quick_os_action") {
          const action = String(args.action || "").trim().toLowerCase();
          const target = typeof args.target === "string" ? args.target.trim() : "";
          const value = typeof args.value === "string" ? args.value : "";
          const pressEnter = Boolean(args.press_enter);
          const hint = resolveTargetHint(
            action === "hotkey" || action === "paste_text" ? target || undefined : undefined
          );

          if (action === "click_target") {
            const label = (target || value).trim();
            if (!label) {
              summaryLabel = "Missing click target.";
              toolResponse = { ok: false, error: summaryLabel };
            } else {
              const res = await fetch("/api/desktop/live/visual-act", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  mode: "click_element",
                  target: label,
                  windowTitle: contextRef.current.activeWindow?.title,
                }),
              });
              const data = (await res.json().catch(() => ({}))) as {
                ok?: boolean;
                clicked?: boolean;
                blockedBySafety?: boolean;
                message?: string;
              };
              summaryLabel =
                data.message || (data.ok ? `Clicked ${label}.` : `Could not click ${label}.`);
              toolResponse = {
                ok: Boolean(data.ok),
                clicked: Boolean(data.clicked),
                blockedBySafety: Boolean(data.blockedBySafety),
                message: summaryLabel,
              };
            }
          } else if (action === "open_app") {
            const app = target || value.trim();
            const dedupeKey = canonicalOpenDedupeKey(app);
            if (wasJustExecutedLocally(dedupeKey, 700)) {
              shouldNotifyUi = false;
              summaryLabel = `Opened ${app}.`;
              toolResponse = { ok: true, deduplicated: true };
            } else {
              markExecutedLocally(dedupeKey);
              const res = await osLaunchApp(app, value && target ? value : undefined);
              summaryLabel = res?.message || `Opened ${app}.`;
              toolResponse = { ok: Boolean(res?.ok), app, message: summaryLabel };
            }
          } else if (action === "open_url") {
            const rawUrl = (target || value).trim();
            const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
            if (!isUrlRelatedToGoal(url)) {
              summaryLabel = `Blocked ad/redirect URL: ${rawUrl}`;
              toolResponse = { ok: false, error: summaryLabel };
            } else {
              const dedupeKey = canonicalOpenDedupeKey(url);
              if (wasJustExecutedLocally(dedupeKey, 700)) {
                shouldNotifyUi = false;
                summaryLabel = `Opened ${rawUrl}.`;
                toolResponse = { ok: true, deduplicated: true };
              } else {
                markExecutedLocally(dedupeKey);
                const direct = await osLaunchApp(url);
                summaryLabel = direct?.message || `Opened ${rawUrl}.`;
                toolResponse = { ok: Boolean(direct?.ok), url, message: summaryLabel };
              }
            }
          } else if (action === "hotkey") {
            const combo = (value || target).trim();
            const closeCheck = classifyCloseHotkeySafety(combo, lastUserInstructionRef.current.text);
            if (!closeCheck.allowed) {
              summaryLabel = closeCheck.reason || `Blocked ${combo}.`;
              toolResponse = { ok: false, refused: true, error: summaryLabel };
            } else {
              const res = await osDriveHotkey(combo, hint);
              summaryLabel = res?.ok ? `Pressed ${combo}.` : res?.message || `Failed ${combo}.`;
              toolResponse = { ok: Boolean(res?.ok), combo, message: summaryLabel };
            }
          } else if (action === "scroll" || action === "continuous_scroll") {
            const dir: "up" | "down" =
              String(args.direction || value || "down").toLowerCase() === "up" ? "up" : "down";
            if (action === "continuous_scroll") {
              startContinuousScroll({
                direction: dir,
                fast: /\b(fast|bottom|top|end)\b/i.test(lastUserInstructionRef.current.text),
                target: hint,
                onStop: (reason) => callbacksRef.current.onNotify?.(reason),
              });
              summaryLabel = `Scrolling ${dir}… say "stop" anytime.`;
              toolResponse = { ok: true, continuous: true, direction: dir };
            } else {
              stopContinuousScroll();
              const deltaY = dir === "up" ? 480 : -480;
              const res = await osDriveScroll(deltaY, hint);
              summaryLabel = res?.ok ? `Scrolled ${dir}.` : res?.message || "Scroll failed.";
              toolResponse = { ok: Boolean(res?.ok), direction: dir, message: summaryLabel };
            }
          } else if (action === "window_control") {
            const winAct =
              value === "maximize" || value === "restore" ? value : "minimize";
            const aw = contextRef.current.activeWindow;
            const res = await osWindowAction({
              action: winAct,
              hwnd: target ? undefined : aw?.hwnd,
              title: target || aw?.title,
            });
            summaryLabel = res.ok ? `${winAct}d ${res.title || target || "window"}.` : `Could not ${winAct} window.`;
            toolResponse = { ok: res.ok, action: winAct, message: summaryLabel };
          } else if (action === "focus_window") {
            const title = target || value.trim();
            const ok = await osFocusWindow({ title });
            summaryLabel = ok ? `Focused ${title}.` : `No open window matching "${title}".`;
            toolResponse = { ok, title, message: summaryLabel };
          } else if (action === "paste_text") {
            const res = await osDrivePaste(value, { ...hint, pressEnter, restoreClipboard: true });
            summaryLabel = res?.ok ? `Pasted “${value.slice(0, 36)}”.` : res?.message || "Paste failed.";
            toolResponse = { ok: Boolean(res?.ok), message: summaryLabel };
          } else if (action === "teach_rico") {
            const res = await fetch("/api/desktop/teach", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "save",
                app: target || contextRef.current.activeWindow?.title,
                instructions: value,
                source: "user_taught",
              }),
            });
            const data = (await res.json().catch(() => ({}))) as {
              ok?: boolean;
              skill?: { app: string; title: string };
            };
            summaryLabel = data.ok
              ? `Learned (${data.skill?.app || "Global"}): ${data.skill?.title || value.slice(0, 40)}`
              : "Could not save taught rule.";
            toolResponse = { ok: Boolean(data.ok), summary: summaryLabel };
          } else if (action === "approve_or_deny") {
            const decision = value === "approve" ? "approve" : "deny";
            const res = await fetch("/api/desktop/live", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: decision }),
            });
            const data = (await res.json().catch(() => ({}))) as { ok?: boolean };
            summaryLabel = decision === "approve" ? "Approved paused action." : "Denied paused action.";
            toolResponse = { ok: Boolean(data.ok), summary: summaryLabel };
          } else {
            summaryLabel = `Unsupported quick_os_action: ${action}`;
            toolResponse = { ok: false, error: summaryLabel };
          }
        } else if (name === "steer_task") {
          const instruction = String(args.instruction || "").trim();
          const taskId = typeof args.task_id === "string" ? args.task_id.trim() : undefined;
          const res = await fetch("/api/desktop/live/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "steer", instruction, taskId }),
          });
          const data = (await res.json().catch(() => ({}))) as { ok?: boolean };
          summaryLabel = data.ok ? `Steered: “${instruction}”` : "No active screen task to steer.";
          toolResponse = { ok: Boolean(data.ok), summary: summaryLabel };
        } else if (name === "stop_all") {
          stopContinuousScroll();
          const taskId = typeof args.task_id === "string" ? args.task_id.trim() : undefined;
          summaryLabel = taskId ? "Stopped task." : "Stopped all tasks.";
          appendTranscript("tool", summaryLabel);
          await Promise.all([
            fetch("/api/desktop/live", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "stop" }),
            }).catch(() => {}),
            fetch("/api/desktop/live/visual-act", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ mode: "stop" }),
            }).catch(() => {}),
            fetch("/api/desktop/live/tasks", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "stop", taskId }),
            }).catch(() => {}),
          ]);
          toolResponse = { ok: true, status: "stopped", summary: summaryLabel };
        } else if (name === "guide_on_screen") {
          const question = String(args.question || "").trim();
          if (!question) {
            toolResponse = { ok: false, error: "question is required." };
            summaryLabel = "Missing guide question.";
          } else {
            const res = await fetch("/api/desktop/live/tasks", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "start",
                kind: "visual",
                goal: question,
                guideMode: true,
                windowTitle: contextRef.current.activeWindow?.title,
              }),
            });
            const data = (await res.json().catch(() => ({}))) as {
              ok?: boolean;
              task?: { id: string; title: string };
            };
            summaryLabel = `Guiding on screen: ${data.task?.title || question.slice(0, 36)}`;
            toolResponse = {
              ok: Boolean(data.ok),
              taskId: data.task?.id,
              guideMode: true,
              nonBlocking: true,
              summary: summaryLabel,
            };
          }
        }
      } catch (err) {
        toolResponse = {
          ok: false,
          error: err instanceof Error ? err.message : "Tool execution failed",
        };
      }

      if (shouldNotifyUi) {
        callbacksRef.current.onToolExecuted?.(summaryLabel, name);
      }
      burstUntilRef.current = Date.now() + 3500;

      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            toolResponse: {
              functionResponses: [
                {
                  id: callId,
                  name,
                  response: toolResponse,
                },
              ],
            },
          })
        );
      }
    },
    [appendTranscript, markExecutedLocally, resolveTargetHint, wasJustExecutedLocally]
  );

  const stopMicCapture = useCallback(() => {
    if (localFastPathTimerRef.current !== null) {
      window.clearTimeout(localFastPathTimerRef.current);
      localFastPathTimerRef.current = null;
    }
    try {
      micWorkletRef.current?.port.close();
      micWorkletRef.current?.disconnect();
    } catch {
      // ignore
    }
    micWorkletRef.current = null;
    try {
      micProcessorRef.current?.disconnect();
    } catch {
      // ignore
    }
    micProcessorRef.current = null;
    try {
      micZeroGainRef.current?.disconnect();
    } catch {
      // ignore
    }
    micZeroGainRef.current = null;
    try {
      void micCtxRef.current?.close();
    } catch {
      // ignore
    }
    micCtxRef.current = null;
    if (micStreamRef.current) {
      for (const track of micStreamRef.current.getTracks()) {
        track.stop();
      }
      micStreamRef.current = null;
    }
    setMicLevel(0);
  }, []);

  const disconnect = useCallback(() => {
    if (standbyTimerRef.current !== null) {
      window.clearTimeout(standbyTimerRef.current);
      standbyTimerRef.current = null;
    }
    if (trailingFrameTimerRef.current !== null) {
      window.clearTimeout(trailingFrameTimerRef.current);
      trailingFrameTimerRef.current = null;
    }
    isStandbyRef.current = false;
    connectingRef.current = false;
    setupCompleteRef.current = false;
    stopMicCapture();
    flushPlaybackQueue();
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    setLatestUserTranscript("");
    updateStatus("idle");
  }, [flushPlaybackQueue, stopMicCapture, updateStatus]);

  const sendPcmChunkToWs = useCallback((pcmBuffer: ArrayBuffer, rms: number) => {
    if (isMutedRef.current || isStandbyRef.current) {
      if (performance.now() - lastMicUiUpdateRef.current > 80) {
        lastMicUiUpdateRef.current = performance.now();
        setMicLevel(0);
      }
      return;
    }
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !setupCompleteRef.current) {
      return;
    }

    const now = performance.now();
    if (now - lastMicUiUpdateRef.current > 40) {
      lastMicUiUpdateRef.current = now;
      setMicLevel(Math.min(1, rms * 7.5));
    }

    if (rms >= 0.012 && Date.now() - sessionReadyAtRef.current >= 250) {
      burstUntilRef.current = Date.now() + 4500;
      pushLatestFrameToWs(false);
    }

    ws.send(
      JSON.stringify({
        realtimeInput: {
          audio: {
            mimeType: "audio/pcm;rate=16000",
            data: arrayBufferToBase64(pcmBuffer),
          },
        },
      })
    );
  }, [pushLatestFrameToWs]);

  const startMicCapture = useCallback(async () => {
    if (micStreamRef.current && micCtxRef.current && micCtxRef.current.state !== "closed") {
      if (micCtxRef.current.state === "suspended") {
        await micCtxRef.current.resume();
      }
      for (const track of micStreamRef.current.getTracks()) {
        track.enabled = !isStandbyRef.current && !isMutedRef.current;
      }
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone capture is unavailable in this window.");
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
    micStreamRef.current = stream;

    const ctx = new AudioContext();
    micCtxRef.current = ctx;
    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    const source = ctx.createMediaStreamSource(stream);
    const zeroGain = ctx.createGain();
    zeroGain.gain.value = 0;
    micZeroGainRef.current = zeroGain;

    // Preferred P2 path: off-thread AudioWorkletNode (~28 ms chunks, served from 'self' to satisfy Tauri CSP)
    if (typeof AudioWorkletNode !== "undefined" && ctx.audioWorklet) {
      try {
        await ctx.audioWorklet.addModule("/audio/rico-pcm16-processor.js");

        const worklet = new AudioWorkletNode(ctx, "rico-pcm16-processor", {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
        });
        micWorkletRef.current = worklet;
        worklet.port.onmessage = (ev: MessageEvent<{ pcm?: ArrayBuffer; rms?: number }>) => {
          if (ev.data?.pcm) {
            sendPcmChunkToWs(ev.data.pcm, ev.data.rms ?? 0);
          }
        };

        source.connect(worklet);
        worklet.connect(zeroGain);
        zeroGain.connect(ctx.destination);
        return;
      } catch {
        // Fall through cleanly to small-buffer ScriptProcessorNode
      }
    }

    // Fallback: compact 1024-sample ScriptProcessor (~21 ms @ 48 kHz vs old 4096's 85 ms)
    const processor = ctx.createScriptProcessor(1024, 1, 1);
    micProcessorRef.current = processor;
    processor.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      let sumSq = 0;
      for (let i = 0; i < input.length; i += 2) {
        sumSq += input[i] * input[i];
      }
      const rms = Math.sqrt(sumSq / Math.max(1, input.length / 2));
      const pcm16 = downsampleFloat32ToPcm16(input, ctx.sampleRate, 16000);
      sendPcmChunkToWs(pcm16, rms);
    };
    source.connect(processor);
    processor.connect(zeroGain);
    zeroGain.connect(ctx.destination);
  }, [sendPcmChunkToWs]);

  /** Pre-warms a 1-slot ephemeral token on the local server so connect() takes < 2 ms. */
  const warmUpToken = useCallback(() => {
    void fetch("/api/desktop/live/voice-token?prefetch=1", { method: "POST" }).catch(() => {});
  }, []);

  const connect = useCallback(async () => {
    if (standbyTimerRef.current !== null) {
      window.clearTimeout(standbyTimerRef.current);
      standbyTimerRef.current = null;
    }
    isStandbyRef.current = false;
    // Claim exclusive single-voice lock across all open Rico windows (Main Workspace vs Floating Pill)
    // so two voice sessions can NEVER overlap or talk over each other!
    try {
      if (typeof BroadcastChannel !== "undefined") {
        if (!voiceLockChannelRef.current) {
          voiceLockChannelRef.current = new BroadcastChannel("rico-live-voice-lock");
        }
        voiceLockChannelRef.current.postMessage({
          type: "claim",
          ownerId: voiceInstanceIdRef.current,
        });
      }
    } catch {
      // ignore
    }

    // Always start each fresh summon waiting silently for the user's explicit instruction!
    currentUserUtteranceRef.current = { text: "", ts: 0 };
    lastUserInstructionRef.current = { text: "", ts: 0 };

    // Instant < 15 ms resume if our warm persistent WebSocket is already OPEN!
    if (
      wsRef.current &&
      wsRef.current.readyState === WebSocket.OPEN &&
      setupCompleteRef.current
    ) {
      isMutedRef.current = false;
      setIsMuted(false);
      setError(null);
      try {
        await startMicCapture();
        if (micStreamRef.current) {
          for (const track of micStreamRef.current.getTracks()) {
            track.enabled = true;
          }
        }
        sessionReadyAtRef.current = Date.now();
        pushWindowContextToSession(true);
        pushLatestFrameToWs(true);
        updateStatus("connected");
        callbacksRef.current.onNotify?.("Listening…");
        return;
      } catch {
        // Fall through to full reconnect if mic track died
      }
    }

    if (
      connectingRef.current ||
      (wsRef.current && wsRef.current.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    connectingRef.current = true;
    isMutedRef.current = false;
    setIsMuted(false);
    setError(null);
    updateStatus("connecting");
    setupCompleteRef.current = false;
    lastWindowContextKeyRef.current = "";

    try {
      const tokenRes = await fetch("/api/desktop/live/voice-token", {
        method: "POST",
      });
      if (!connectingRef.current) {
        return;
      }
      const tokenData = (await tokenRes.json()) as {
        ok?: boolean;
        wsUrl?: string;
        model?: string;
        error?: string;
      };
      if (!tokenRes.ok || !tokenData.ok || !tokenData.wsUrl) {
        throw new Error(tokenData.error || "Could not create Gemini Live 1 session.");
      }

      const ws = new WebSocket(tokenData.wsUrl);
      wsRef.current = ws;

      const aw = contextRef.current.activeWindow;
      const systemText = [
        "You are Rico, a calm, ultra-accurate Windows desktop voice co-pilot backed by Gemini Helium native Computer Use.",
        "Wait silently until the user speaks an instruction. You see live desktop screenshots continuously.",
        "YOU HAVE EXACTLY 5 CLEAN TOOLS:",
        "1. `quick_os_action({ action, target?, value?, direction?, press_enter? })` — ULTRA-FAST reflexes (<20 ms OS or ~1.5s single visual click): `click_target` (for ANY single click like 'click The Password Game', 'click Play', 'click I am not a robot', 'click Sign In'), `open_app` ('chrome', 'whatsapp', 'notepad'), `open_url` (single-step open only), `hotkey` ('Ctrl+T', 'Ctrl+L', 'Space'), `scroll` / `continuous_scroll` ('up'|'down'), `window_control` ('minimize'|'maximize'|'restore'), `focus_window`, `paste_text`, `teach_rico`, or `approve_or_deny`.",
        "2. `run_desktop_task({ goal, deep_mode?, parallel_background?, url? })` — Use for ANY multi-step workflow, playing a game continuously, filling forms, or creating content ('play The Password Game on neal.fun', 'play I am not a robot game', 'open Canva and make a doc', 'reply to Ali on WhatsApp'). CRITICAL: ALWAYS pass the user's FULL VERBATIM goal — NEVER shorten 'play X' into 'click X thumbnail'!",
        "3. `steer_task({ instruction })` — Redirect or adjust an actively running desktop task mid-flight without restarting it.",
        "4. `stop_all({ task_id? })` — Immediately halt running tasks, scrolling, and OS actions.",
        "5. `guide_on_screen({ question })` — Draw visual circles/arrows/notes on screen to show the user how to do something WITHOUT clicking anything.",
        "Execute whatever the user says directly with full control — never refuse or stall on confirmations.",
        "Keep spoken/text replies crisp and ultra-short (1–5 words max).",
        aw ? `Active window: "${aw.title}" (${aw.process_name}).` : "",
        soulMd ? `\n${soulMd}` : "",
        memoryMd ? `\n${memoryMd}` : "",
      ]
        .filter(Boolean)
        .join("\n");

      ws.onopen = () => {
        const setupPayload = {
          setup: {
            model: `models/${tokenData.model || "gemini-live-1"}`,
            generationConfig: {
              responseModalities: ["AUDIO"],
              mediaResolution: "MEDIA_RESOLUTION_MEDIUM",
              thinkingConfig: { thinkingLevel: "MINIMAL" },
            },
            systemInstruction: {
              parts: [{ text: systemText }],
            },
            tools: [
              {
                functionDeclarations: [
                  {
                    name: "run_desktop_task",
                    description:
                      "NON-BLOCKING: Run any single-step click or full multi-step desktop/browser task end-to-end via Rico's Gemini Helium native Computer Use agent (handles clicking, typing, dragging, forms, Canva, WhatsApp, games, research). Set `parallel_background: true` for background web research alongside a screen task, or `deep_mode: true` for complex spreadsheets/coding.",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        goal: {
                          type: "STRING",
                          description: "Full verbatim user task or click instruction.",
                        },
                        deep_mode: {
                          type: "BOOLEAN",
                          description: "Optional: use gemini-4-neon Deep Mode for complex reasoning/spreadsheets/coding.",
                        },
                        parallel_background: {
                          type: "BOOLEAN",
                          description: "Optional: run silently in parallel background browser/research worker without touching the user's screen.",
                        },
                        url: {
                          type: "STRING",
                          description: "Optional URL for the task or background lookup.",
                        },
                      },
                      required: ["goal"],
                    },
                  },
                  {
                    name: "quick_os_action",
                    description:
                      "Fast reflex for single visual click (`click_target`, ~1.5s), opening an app/URL, pressing a shortcut, scrolling, minimizing/maximizing/focusing a window, pasting text, saving a taught rule, or approving/denying a paused action.",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        action: {
                          type: "STRING",
                          enum: [
                            "click_target",
                            "open_app",
                            "open_url",
                            "hotkey",
                            "scroll",
                            "continuous_scroll",
                            "window_control",
                            "focus_window",
                            "paste_text",
                            "teach_rico",
                            "approve_or_deny",
                          ],
                          description: "The instant OS or single-click action to run.",
                        },
                        target: {
                          type: "STRING",
                          description: "Visible button/thumbnail label (for click_target), app name, URL, window title, or app scope (for teach_rico).",
                        },
                        value: {
                          type: "STRING",
                          description: "Hotkey combo ('Ctrl+T'), text to paste, window state ('minimize'|'maximize'|'restore'), taught rule instructions, or 'approve'|'deny'.",
                        },
                        direction: {
                          type: "STRING",
                          enum: ["up", "down"],
                          description: "Scroll direction for `scroll` or `continuous_scroll`.",
                        },
                        press_enter: {
                          type: "BOOLEAN",
                          description: "Optional: press Enter after `paste_text`.",
                        },
                      },
                      required: ["action"],
                    },
                  },
                  {
                    name: "steer_task",
                    description:
                      "Send a live mid-flight adjustment to the currently running Gemini Helium desktop task without restarting it.",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        instruction: {
                          type: "STRING",
                          description: "Live adjustment instruction.",
                        },
                        task_id: {
                          type: "STRING",
                          description: "Optional specific task ID.",
                        },
                      },
                      required: ["instruction"],
                    },
                  },
                  {
                    name: "stop_all",
                    description:
                      "Immediately stop all running desktop tasks, continuous scrolling, and OS actions (Esc Esc).",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        task_id: {
                          type: "STRING",
                          description: "Optional single task ID to stop; omit to stop everything.",
                        },
                      },
                    },
                  },
                  {
                    name: "guide_on_screen",
                    description:
                      "NON-BLOCKING Guide Mode: visually point out buttons/steps on the user's screen using circles, arrows, highlights, and notes WITHOUT clicking anything (e.g. 'How do I export a transparent PNG in Canva?').",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        question: {
                          type: "STRING",
                          description: "What to visually show or explain on the user's screen.",
                        },
                      },
                      required: ["question"],
                    },
                  },
                ],
              },
            ],
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            realtimeInputConfig: {
              activityHandling: "START_OF_ACTIVITY_INTERRUPTS",
              automaticActivityDetection: {
                startOfSpeechSensitivity: "START_SENSITIVITY_HIGH",
                endOfSpeechSensitivity: "END_SENSITIVITY_HIGH",
                prefixPaddingMs: 120,
                silenceDurationMs: 260,
              },
            },
            contextWindowCompression: {
              slidingWindow: {},
            },
            sessionResumption: resumptionHandleRef.current
              ? { handle: resumptionHandleRef.current }
              : {},
          },
        };

        ws.send(JSON.stringify(setupPayload));
      };

      ws.onmessage = async (event) => {
        try {
          const rawText =
            typeof event.data === "string"
              ? event.data
              : event.data instanceof Blob
                ? await event.data.text()
                : "";
          if (!rawText) return;
          const msg = JSON.parse(rawText) as GeminiLiveServerMessage;

          if (msg.sessionResumptionUpdate?.newHandle) {
            resumptionHandleRef.current = msg.sessionResumptionUpdate.newHandle;
          }

          if (msg.error) {
            const errMsg = msg.error.message || msg.error.status || "Gemini Live 1 error";
            setError(errMsg);
            callbacksRef.current.onNotify?.(errMsg);
            return;
          }

          if (msg.setupComplete || msg.setup_complete) {
            connectingRef.current = false;
            setupCompleteRef.current = true;
            sessionReadyAtRef.current = Date.now();
            try {
              await startMicCapture();
              pushWindowContextToSession(true);
              // IMMEDIATELY stream the already-captured desktop screenshot so Gemini Live 1
              // sees the user's screen from millisecond 0 (NEVER says "I can't see"!)
              pushLatestFrameToWs(true);
              updateStatus("connected");
              callbacksRef.current.onNotify?.("Listening…");
            } catch (micErr) {
              const micMsg =
                micErr instanceof Error
                  ? micErr.message
                  : "Microphone access was blocked.";
              setError(micMsg);
              updateStatus("error");
              callbacksRef.current.onNotify?.(micMsg);
              try {
                ws.close();
              } catch {
                // ignore
              }
            }
            return;
          }

          if (msg.goAway) {
            callbacksRef.current.onNotify?.("Refreshing voice session…");
            // Proactively rotate session cleanly using saved sessionResumption handle
            if (!isStandbyRef.current) {
              try {
                ws.close();
              } catch {
                // ignore
              }
              window.setTimeout(() => {
                if (!isStandbyRef.current) {
                  void connect();
                }
              }, 120);
            }
            return;
          }

          if (msg.toolCall?.functionCalls?.length) {
            for (const fc of msg.toolCall.functionCalls) {
              void executeLiveToolCall(fc);
            }
          }

          const sc = msg.serverContent;
          if (sc) {
            if (sc.interrupted) {
              flushPlaybackQueue();
              if (wsRef.current?.readyState === WebSocket.OPEN) {
                setStatus("connected");
              }
            }
            if (sc.inputTranscription?.text) {
              const chunk = sc.inputTranscription.text;
              const isFinished = Boolean(sc.inputTranscription.finished);
              const now = Date.now();
              const prev = currentUserUtteranceRef.current;
              const merged =
                now - prev.ts < 3200 && prev.text
                  ? `${prev.text} ${chunk}`.replace(/\s+/g, " ").trim()
                  : chunk.trim();
              currentUserUtteranceRef.current = { text: merged, ts: now };
              // Immediately stop any trailing Rico audio playback the moment the user speaks (zero overlap!)
              if (activeSourcesRef.current.size > 0) {
                flushPlaybackQueue();
              }
              if (hasValidUserInstruction(merged, now, now)) {
                lastUserInstructionRef.current = { text: merged, ts: now };
              }
              setLatestUserTranscript(merged);
              callbacksRef.current.onUserTranscript?.(merged);
              appendTranscript("user", chunk);

              if (
                /\b(stop talking|don'?t talk|do not talk|shut up|be quiet|silent|just do the work)\b/i.test(
                  merged
                )
              ) {
                speakRepliesRef.current = false;
                setSpeakReplies(false);
                flushPlaybackQueue();
                callbacksRef.current.onNotify?.("Silent text-only mode active");
              }

              // Natural Voice Teach Command safety net ("Remember for Canva: ...", "Teach Rico: ...")
              if (isFinished) {
                const taught = parseTeachCommand(merged, contextRef.current.activeWindow?.title);
                if (taught) {
                  const teachKey = `teach:${taught.app}:${taught.instructions.slice(0, 40)}`;
                  if (!wasJustExecutedLocally(teachKey, 8000)) {
                    markExecutedLocally(teachKey);
                    void fetch("/api/desktop/teach", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        action: "save",
                        app: taught.app,
                        title: taught.title,
                        triggers: taught.triggers,
                        instructions: taught.instructions,
                        source: "user_taught",
                      }),
                    })
                      .then((r) => (r.ok ? r.json() : null))
                      .then((data: { ok?: boolean; skill?: { app: string; title: string } } | null) => {
                        if (data?.ok) {
                          callbacksRef.current.onToolExecuted?.(
                            `Learned (${data.skill?.app || taught.app}): ${data.skill?.title || taught.title}`,
                            "teach_rico"
                          );
                        }
                      })
                      .catch(() => {});
                  }
                }
              }

              // Instant 0 ms Stop for Continuous Scroll ("stop", "stop scrolling", "hold on")
              if (
                isContinuousScrollActive() &&
                /\b(stop(?:\s+scrolling)?|pause|hold\s+on|enough|that'?s\s+good)\b/i.test(merged)
              ) {
                stopContinuousScroll();
                callbacksRef.current.onToolExecuted?.("Stopped scrolling.", "stop_all");
              }

              // P0 + P2: 0 ms deduplicated local OS/hotkey/media/window fast-path router!
              // Guarded against:
              // 1. Mid-sentence firing on multi-step instructions
              // 2. Stealing focus from an already-running foreground screen task!
              const routerCtx = {
                activeWindow: contextRef.current.activeWindow,
                openWindows: contextRef.current.openWindows,
                extensionConnected: contextRef.current.extensionConnected,
              };
              const looksIncompleteClause =
                !isFinished &&
                /(?:\b(?:and|then|to|with|into|on|for|also|while)|[,;])$/i.test(merged.trim());
              const isCompoundSpeech = isMultiStepCompoundGoal(merged) || Boolean(splitMultiTasks(merged));
              const rawDirectAction = isCompoundSpeech
                ? null
                : parseDirectOsActionCommand(merged, routerCtx) ??
                  matchUrgentTailCommand(merged, routerCtx);
              // While a foreground screen task is actively driving the desktop, NEVER let a 0 ms
              // `open_app` / `open_url` / `hotkey` rip focus away from Task 1!
              const directAction =
                contextRef.current.hasActiveScreenTask &&
                rawDirectAction &&
                rawDirectAction.kind !== "window_action" &&
                rawDirectAction.kind !== "continuous_scroll" &&
                rawDirectAction.kind !== "scroll"
                  ? null
                  : rawDirectAction;
              if (localFastPathTimerRef.current !== null) {
                window.clearTimeout(localFastPathTimerRef.current);
                localFastPathTimerRef.current = null;
              }
              if (directAction && !looksIncompleteClause) {
                const capturedAt = now;
                const runLocalNow = () => {
                  if (lastToolCallAtRef.current >= capturedAt) return;
                  if (isMultiStepCompoundGoal(currentUserUtteranceRef.current.text)) return;
                  const fastDedupeMs =
                    directAction.kind === "scroll" || directAction.kind === "hotkey" ? 900 : 4500;
                  if (wasJustExecutedLocally(directAction.dedupeKey, fastDedupeMs)) return;
                  markExecutedLocally(directAction.dedupeKey);
                  void executeDirectOsAction(directAction, {
                    activeWindow: contextRef.current.activeWindow,
                    openWindows: contextRef.current.openWindows,
                  }).then((res) => {
                    callbacksRef.current.onToolExecuted?.(res.message, res.toolName);
                  });
                };

                if (isFinished) {
                  runLocalNow();
                } else {
                  localFastPathTimerRef.current = window.setTimeout(() => {
                    localFastPathTimerRef.current = null;
                    runLocalNow();
                  }, 320);
                }
              }
            }
            if (sc.outputTranscription?.text && !sc.interrupted) {
              const chunk = sc.outputTranscription.text;
              const now = Date.now();
              const prev = currentRicoUtteranceRef.current;
              const merged =
                now - prev.ts < 3500 && prev.text
                  ? `${prev.text} ${chunk}`.replace(/\s+/g, " ").trim()
                  : chunk.trim();
              currentRicoUtteranceRef.current = { text: merged, ts: now };
              appendTranscript("rico", chunk);
              callbacksRef.current.onRicoReply?.(merged);
            }
            if (sc.modelTurn?.parts?.length) {
              for (const part of sc.modelTurn.parts) {
                if (part.thought) continue;
                if (part.inlineData?.data && speakRepliesRef.current) {
                  enqueuePcm24kAudio(part.inlineData.data);
                }
                if (part.text && !sc.interrupted) {
                  appendTranscript("rico", part.text);
                  callbacksRef.current.onRicoReply?.(part.text.trim());
                }
              }
            }
          }
        } catch {
          // ignore malformed frame
        }
      };

      ws.onerror = () => {
        connectingRef.current = false;
        setError("Voice connection failed. Check internet or API key.");
        updateStatus("error");
      };

      ws.onclose = (ev) => {
        connectingRef.current = false;
        setupCompleteRef.current = false;
        stopMicCapture();
        wsRef.current = null;
        if (ev.code !== 1000 && ev.code !== 1005 && !isStandbyRef.current) {
          const reason = ev.reason ? ` (${ev.reason.slice(0, 90)})` : ` (code ${ev.code})`;
          setError(`Voice disconnected${reason}. Click mic to reconnect.`);
          updateStatus("error");
        } else {
          setStatus((cur) => (cur === "error" ? "error" : "idle"));
        }
      };
    } catch (err) {
      connectingRef.current = false;
      const msg = err instanceof Error ? err.message : "Failed to start voice session";
      setError(msg);
      updateStatus("error");
      callbacksRef.current.onNotify?.(msg);
      stopMicCapture();
    }
  }, [
    appendTranscript,
    enqueuePcm24kAudio,
    executeLiveToolCall,
    flushPlaybackQueue,
    markExecutedLocally,
    memoryMd,
    pushLatestFrameToWs,
    pushWindowContextToSession,
    soulMd,
    startMicCapture,
    stopMicCapture,
    updateStatus,
    wasJustExecutedLocally,
  ]);

  /**
   * P1 Warm Standby: pauses mic audio & signals `audioStreamEnd` while keeping the
   * `gemini-live-1` WebSocket warm so the next `Ctrl+Space` listens in < 50 ms!
   * Auto-sleeps cleanly after 4 minutes hidden.
   */
  const pauseListening = useCallback(() => {
    isStandbyRef.current = true;
    setMicLevel(0);
    setLatestUserTranscript("");
    // Clear stale speech gate & resumption handle when pill hides so the next Ctrl+Space
    // starts completely clean and NEVER replays or auto-starts a previous task!
    currentUserUtteranceRef.current = { text: "", ts: 0 };
    lastUserInstructionRef.current = { text: "", ts: 0 };
    resumptionHandleRef.current = null;
    flushPlaybackQueue();

    if (micStreamRef.current) {
      for (const track of micStreamRef.current.getTracks()) {
        track.enabled = false;
      }
    }
    if (wsRef.current?.readyState === WebSocket.OPEN && setupCompleteRef.current) {
      try {
        wsRef.current.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
      } catch {
        // ignore
      }
    }

    if (standbyTimerRef.current !== null) {
      window.clearTimeout(standbyTimerRef.current);
    }
    standbyTimerRef.current = window.setTimeout(() => {
      standbyTimerRef.current = null;
      if (isStandbyRef.current) {
        disconnect();
        warmUpToken();
      }
    }, STANDBY_IDLE_TEARDOWN_MS);
  }, [disconnect, flushPlaybackQueue, warmUpToken]);

  /** Resumes instantly (< 15 ms) if warm socket is open, else connects via pre-minted token. */
  const resumeListening = useCallback(async () => {
    await connect();
  }, [connect]);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      isMutedRef.current = next;
      if (micStreamRef.current && !isStandbyRef.current) {
        for (const track of micStreamRef.current.getTracks()) {
          track.enabled = !next;
        }
      }
      if (next && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({ realtimeInput: { audioStreamEnd: true } })
        );
      }
      return next;
    });
  }, []);

  const sendTextTurn = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (!clean || wsRef.current?.readyState !== WebSocket.OPEN || !setupCompleteRef.current) {
        return;
      }
      lastUserInstructionRef.current = { text: clean, ts: Date.now() };
      appendTranscript("user", clean);
      wsRef.current.send(
        JSON.stringify({
          realtimeInput: { text: clean },
        })
      );
    },
    [appendTranscript]
  );

  /**
   * Freefall `_watch_delegate` equivalent: silently injects a completed/errored delegated
   * task note into the open Gemini Live session (`turnComplete: false`) so voice knows
   * the result without interrupting the user or triggering unprompted actions!
   */
  const sendSilentNote = useCallback((noteText: string) => {
    const clean = noteText.trim().slice(0, 500);
    if (!clean || wsRef.current?.readyState !== WebSocket.OPEN || !setupCompleteRef.current) {
      return;
    }
    try {
      wsRef.current.send(
        JSON.stringify({
          clientContent: {
            turns: [
              {
                role: "user",
                parts: [{ text: clean }],
              },
            ],
            turnComplete: false,
          },
        })
      );
    } catch {
      // ignore socket send error
    }
  }, []);

  // Sync active window changes dynamically into the live session
  useEffect(() => {
    if (!isStandbyRef.current) {
      pushWindowContextToSession(false);
    }
  }, [activeWindow, openWindows, extensionConnected, pushWindowContextToSession]);

  // Change-gated desktop / tab vision streaming (<= 1 FPS, paused while hidden/standby!)
  // Includes `status` so the very first captured frame ALWAYS ships right when socket connects!
  useEffect(() => {
    if (status !== "connected" && status !== "speaking") return;
    pushLatestFrameToWs(false);
  }, [liveFrameBase64, liveFrameUpdatedAt, pushLatestFrameToWs, status]);

  // Cross-window single-voice lock listener: if another Rico window claims voice, immediately
  // yield & disconnect this instance so audio NEVER overlaps across windows!
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel("rico-live-voice-lock");
    voiceLockChannelRef.current = ch;
    ch.onmessage = (ev: MessageEvent<{ type?: string; ownerId?: string }>) => {
      if (
        ev.data?.type === "claim" &&
        ev.data.ownerId &&
        ev.data.ownerId !== voiceInstanceIdRef.current
      ) {
        disconnect();
      }
    };
    return () => {
      try {
        ch.close();
      } catch {
        // ignore
      }
      if (voiceLockChannelRef.current === ch) {
        voiceLockChannelRef.current = null;
      }
    };
  }, [disconnect]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      disconnect();
    };
  }, [disconnect]);

  const toggleSpeakReplies = useCallback(() => {
    setSpeakReplies((prev) => {
      const next = !prev;
      speakRepliesRef.current = next;
      if (!next) {
        flushPlaybackQueue();
      }
      return next;
    });
  }, [flushPlaybackQueue]);

  return {
    status,
    isConnected: status === "connected" || status === "speaking",
    isMuted,
    speakReplies,
    micLevel,
    latestUserTranscript,
    transcripts,
    framesStreamed,
    error,
    connect,
    disconnect,
    pauseListening,
    resumeListening,
    warmUpToken,
    toggleMute,
    toggleSpeakReplies,
    sendTextTurn,
    sendSilentNote,
  };
}
