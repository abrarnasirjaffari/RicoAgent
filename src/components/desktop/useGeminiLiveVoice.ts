"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  canonicalOpenDedupeKey,
  classifyCloseHotkeySafety,
  classifySteeringVsNewTask,
  hasValidUserInstruction,
  isMultiStepCompoundGoal,
  isUrlRelatedToGoal,
  parseTargetedStopCommand,
  parseTeachCommand,
  splitCompoundParallelGoal,
  splitMultiTasks,
} from "@/lib/live/user-intent-guard";
import {
  buildClientCancelEvent,
  buildClientDisconnectEvent,
  buildClientFunctionResultEvent,
  buildClientInputEvent,
  buildClientVideoFrameEvent,
  classifyCasualCorrectionOrWish,
  computeSmartEndpointDelayMs,
  decodeLiveServerEvents,
  detectActiveExternalCallOrRecorderApp,
  extractEarlyMidSentenceApp,
  isRecentTaskRecallQuery,
  LIVE_WEBRTC_DEFAULT_MODEL,
  needsHoverCursorContext,
  parseReadingScrollSpeedCommand,
  resolveWindowGeometryCommand,
  RICO_VOICE_INTERACTION_TOOLS,
  type LiveInteractionServerEvent,
  type LiveVoiceEngineMode,
  type LiveVoiceTransportMode,
} from "@/lib/live/webrtc-voice-protocol";
import {
  adjustContinuousScrollPace,
  executeDirectOsAction,
  isContinuousScrollActive,
  matchUrgentTailCommand,
  osDriveHotkey,
  osDrivePaste,
  osDriveScroll,
  osFocusWindow,
  osGetCursorPosition,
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
  /** Open desktop windows so Rico understands available apps/profiles and geometry. */
  openWindows?: DesktopWindowInfo[];
  /** Physical desktop screen dimensions for mapping normalized 0-1000 coordinates. */
  screenSize?: { width: number; height: number } | null;
  /** Whether Rico's Chrome Extension Fast Lane is currently paired. */
  extensionConnected?: boolean;
  /** Whether a foreground visual screen task is currently running in TaskHub. */
  hasActiveScreenTask?: boolean;
  /** Optional initial voice engine mode (`standard` = gemini-live-1 WebRTC, `duplex` = gemini-live-duplex-1 WebRTC). */
  initialVoiceMode?: LiveVoiceEngineMode;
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

interface GeminiLiveWsServerMessage {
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
const MAX_WEBRTC_SCTP_IMAGE_CHARS = 180_000;

/**
 * Task 10D — Full-Duplex WebRTC Live Voice Co-Pilot (`gemini-live-1` & `gemini-live-duplex-1`)
 * with automatic graceful WebSocket fallback (`BidiGenerateContentConstrained`), `open-sky`-style
 * non-blocking 2-part delegation into TaskHub's 4 lanes, zero-lag barge-in/cancel, and all
 * 7 `shreyvaughn/osmodive` human-UX polish upgrades.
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
    initialVoiceMode = "standard",
    onToolExecuted,
    onPlanStarted,
    onUserTranscript,
    onRicoReply,
    onStatusChange,
    onNotify,
  } = opts;

  const [status, setStatus] = useState<LiveVoiceStatus>("idle");
  const [transportMode, setTransportMode] = useState<LiveVoiceTransportMode>("idle");
  const [voiceMode, setVoiceMode] = useState<LiveVoiceEngineMode>(initialVoiceMode);
  const [activeModel, setActiveModel] = useState<string>(LIVE_WEBRTC_DEFAULT_MODEL);
  const [isMuted, setIsMuted] = useState(false);
  /** Text-only replies by default (silent, ultra-fast — matches Skydive/Freefall). Toggle Speak on anytime. */
  const [speakReplies, setSpeakReplies] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [latestUserTranscript, setLatestUserTranscript] = useState<string>("");
  const [transcripts, setTranscripts] = useState<LiveVoiceTranscriptItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [framesStreamed, setFramesStreamed] = useState(0);

  // WebRTC transport refs (Primary Task 10D path)
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcOutRef = useRef<RTCDataChannel | null>(null);
  const dcInRef = useRef<RTCDataChannel | null>(null);
  const remoteAudioElRef = useRef<HTMLAudioElement | null>(null);
  const interactionIdRef = useRef<string | null>(null);
  const isDuplexSessionRef = useRef<boolean>(false);
  const voiceModeRef = useRef<LiveVoiceEngineMode>(initialVoiceMode);
  const transportModeRef = useRef<LiveVoiceTransportMode>("idle");
  const transcriptSourcesRef = useRef<Map<string, "user" | "model">>(new Map());
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const micMeterRafRef = useRef<number | null>(null);

  // Legacy WebSocket fallback refs
  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const micWorkletRef = useRef<AudioWorkletNode | null>(null);
  const micProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const micZeroGainRef = useRef<GainNode | null>(null);
  const playCtxRef = useRef<AudioContext | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

  // Shared session state refs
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
  const connectGenerationRef = useRef(0);
  const lastYieldedCallAppRef = useRef<string | null>(null);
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

  const setActiveTransport = useCallback((mode: LiveVoiceTransportMode) => {
    transportModeRef.current = mode;
    setTransportMode(mode);
  }, []);

  const getActiveWebRtcChannel = useCallback((): RTCDataChannel | null => {
    if (dcInRef.current && dcInRef.current.readyState === "open") {
      return dcInRef.current;
    }
    if (dcOutRef.current && dcOutRef.current.readyState === "open") {
      return dcOutRef.current;
    }
    return null;
  }, []);

  const sendWebRtcEvent = useCallback(
    (payload: Record<string, unknown>): boolean => {
      const ch = getActiveWebRtcChannel();
      if (!ch) return false;
      try {
        ch.send(JSON.stringify(payload));
        return true;
      } catch {
        return false;
      }
    },
    [getActiveWebRtcChannel]
  );

  const isLiveTransportOpen = useCallback((): boolean => {
    if (transportModeRef.current === "webrtc") {
      return Boolean(getActiveWebRtcChannel() && setupCompleteRef.current);
    }
    return Boolean(
      wsRef.current &&
        wsRef.current.readyState === WebSocket.OPEN &&
        setupCompleteRef.current
    );
  }, [getActiveWebRtcChannel]);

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
    // Zero-lag WebRTC barge-in: instantly mute remote audio track playback
    if (remoteAudioElRef.current) {
      remoteAudioElRef.current.muted = true;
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
   * Streams the latest captured screen JPEG into whichever transport is active
   * (WebRTC `"events"` data channel via `input.video.append` OR WebSocket fallback).
   * Uses a trailing-edge timer so fresh changes inside the throttle window are NEVER dropped.
   */
  const pushLatestFrameToSession = useCallback(
    (force = false) => {
      const { base64, updatedAt } = latestFrameRef.current;
      if (isStandbyRef.current || !base64 || !isLiveTransportOpen()) {
        return;
      }
      const now = Date.now();
      const minGapMs = now < burstUntilRef.current ? 250 : 450;
      if (!force) {
        if (updatedAt && lastFrameKeyRef.current === updatedAt) return;
        const elapsed = now - lastFrameSentAtRef.current;
        if (elapsed < minGapMs) {
          if (trailingFrameTimerRef.current === null) {
            trailingFrameTimerRef.current = window.setTimeout(() => {
              trailingFrameTimerRef.current = null;
              pushLatestFrameToSession(true);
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

      if (transportModeRef.current === "webrtc") {
        // Respect WebRTC SCTP maxMessageSize safely
        if (base64.length <= MAX_WEBRTC_SCTP_IMAGE_CHARS) {
          if (sendWebRtcEvent(buildClientVideoFrameEvent(base64, "image/jpeg"))) {
            setFramesStreamed((c) => c + 1);
          }
        }
        return;
      }

      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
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
      }
    },
    [isLiveTransportOpen, sendWebRtcEvent]
  );

  /**
   * Silently syncs active window geometry metadata into the WebRTC Live Interaction
   * (`mode: "silent"`) when the foreground app switches, so Rico always knows open
   * windows & positions without triggering unprompted speech!
   */
  const pushWindowContextToSession = useCallback(
    (force = false) => {
      const { activeWindow: aw, openWindows: wins, extensionConnected: ext } =
        contextRef.current;
      const key = `${aw?.hwnd ?? 0}:${aw?.title ?? ""}:${wins.length}:${ext}`;
      if (!force && key === lastWindowContextKeyRef.current) return;
      lastWindowContextKeyRef.current = key;

      if (
        transportModeRef.current === "webrtc" &&
        !isDuplexSessionRef.current &&
        isLiveTransportOpen() &&
        aw
      ) {
        const winSummary = wins
          .slice(0, 5)
          .map((w, i) => `#${i + 1} "${w.title.slice(0, 32)}" [${w.x},${w.y} ${w.width}x${w.height}]`)
          .join("; ");
        sendWebRtcEvent(
          buildClientInputEvent(
            `[Context update — do NOT speak unless asked]: Active="${aw.title.slice(0, 48)}" (${aw.process_name}), ChromeExt=${ext ? "paired" : "off"}. Windows: ${winSummary}`,
            "silent"
          )
        );
      }
    },
    [isLiveTransportOpen, sendWebRtcEvent]
  );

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

  const sendToolResponseToSession = useCallback(
    (callId: string, name: string, response: Record<string, unknown>) => {
      if (transportModeRef.current === "webrtc") {
        sendWebRtcEvent(
          buildClientFunctionResultEvent(callId, name, response, response.ok === false)
        );
        return;
      }
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            toolResponse: {
              functionResponses: [{ id: callId, name, response }],
            },
          })
        );
      }
    },
    [sendWebRtcEvent]
  );

  /**
   * Executes one of Rico's 5 clean voice tools (`open-sky` 2-part non-blocking delegation
   * into TaskHub's 4 lanes, plus osmodive cursor-point & partial-fix steering).
   */
  const executeLiveToolCall = useCallback(
    async (call: GeminiLiveToolCall) => {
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
        sendToolResponseToSession(callId, name, {
          ok: false,
          error: "Wait for the user's instruction.",
        });
        return;
      }

      try {
        if (name === "run_desktop_task") {
          const goal = String(args.goal || "").trim();
          const deepMode = Boolean(args.deep_mode);
          const parallelBg = Boolean(args.parallel_background);
          const url = typeof args.url === "string" ? args.url.trim() : undefined;

          // Deduplicate accidental double-invocation of the exact same task within 6 seconds
          const taskDedupeKey = `task:${goal.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`;
          const prevTaskTs = recentExecutedKeysRef.current.get(taskDedupeKey) ?? 0;
          if (goal && Date.now() - prevTaskTs < 6000) {
            toolResponse = {
              ok: true,
              deduplicated: true,
              summary: `Already running: ${goal}`,
            };
            summaryLabel = `Already running: ${goal}`;
            sendToolResponseToSession(callId, name, toolResponse);
            return;
          }
          if (goal) {
            recentExecutedKeysRef.current.set(taskDedupeKey, Date.now());
          }

          // osmodive UX #2: Attach live mouse pointer coordinates when user says "this" / "here"!
          let cursorPoint: { x: number; y: number } | undefined;
          if (needsHoverCursorContext(goal)) {
            const cur = await osGetCursorPosition().catch(() => null);
            if (cur?.ok) {
              cursorPoint = { x: cur.norm_x, y: cur.norm_y };
            }
          }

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
              task?: { id: string; title: string; lane?: string };
              activeCount?: number;
            };
            summaryLabel = `Running in parallel: ${data.task?.title || goal}`;
            toolResponse = {
              ok: Boolean(data.ok),
              taskId: data.task?.id,
              lane: data.task?.lane,
              activeTasks: data.activeCount ?? 1,
              parallel: true,
              nonBlocking: true,
              summary: summaryLabel,
            };
          } else {
            // osmodive UX #5: Casual wish / partial-fix correction steers active task cleanly!
            const casualFix = classifyCasualCorrectionOrWish(
              goal,
              contextRef.current.hasActiveScreenTask
            );
            const multi = splitMultiTasks(goal);
            const dual = splitCompoundParallelGoal(goal);

            if (casualFix && contextRef.current.hasActiveScreenTask) {
              const res = await fetch("/api/desktop/live/tasks", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  action: "steer",
                  instruction: casualFix.normalizedInstruction,
                }),
              });
              const data = (await res.json().catch(() => ({}))) as { ok?: boolean };
              summaryLabel = `Adjusting: “${goal}”`;
              toolResponse = { ok: Boolean(data.ok), steered: true, summary: summaryLabel };
            } else if (multi && multi.screenTasks.length + multi.backgroundTasks.length >= 2) {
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
                      cursorPoint,
                      windowTitle: contextRef.current.activeWindow?.title,
                    }),
                  })
                ),
              ]);
              const totalCount = multi.screenTasks.length + multi.backgroundTasks.length;
              summaryLabel = `Started ${totalCount} tasks (${multi.backgroundTasks.length} parallel, ${multi.screenTasks.length} routed).`;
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
                    cursorPoint,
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
                  cursorPoint,
                  windowTitle: contextRef.current.activeWindow?.title,
                }),
              });
              const data = (await res.json().catch(() => ({}))) as {
                ok?: boolean;
                task?: { id: string; status: string; title: string; lane?: string };
                activeCount?: number;
              };
              summaryLabel =
                data.task?.status === "queued"
                  ? `Queued: ${data.task.title}`
                  : `Started: ${data.task?.title || goal}`;
              toolResponse = {
                ok: Boolean(data.ok),
                taskId: data.task?.id,
                lane: data.task?.lane,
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
            if (wasJustExecutedLocally(dedupeKey, 1500)) {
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
              if (wasJustExecutedLocally(dedupeKey, 1500)) {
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
              const slow = /\b(slow|slowly|gently|reading)\b/i.test(lastUserInstructionRef.current.text);
              const fast = /\b(fast|bottom|top|end)\b/i.test(lastUserInstructionRef.current.text);
              startContinuousScroll({
                direction: dir,
                pace: slow ? "slow" : fast ? "fast" : "normal",
                target: hint,
                onStop: (reason) => callbacksRef.current.onNotify?.(reason),
              });
              summaryLabel = `Scrolling ${dir}${slow ? " slowly" : ""}… say "faster", "slower", or "stop".`;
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
          summaryLabel = data.ok ? `Steered: “${instruction}”` : "No active task to steer.";
          toolResponse = { ok: Boolean(data.ok), summary: summaryLabel };
        } else if (name === "stop_all") {
          const taskId = typeof args.task_id === "string" ? args.task_id.trim() : undefined;
          const target = typeof args.target === "string" ? args.target.trim() : undefined;
          const taskIndex =
            typeof args.task_index === "number" && Number.isFinite(args.task_index)
              ? Math.trunc(args.task_index)
              : undefined;
          const currentOnly = Boolean(args.current_only);
          const isTargeted = Boolean(taskId || target || taskIndex || currentOnly);

          if (isTargeted) {
            const res = await fetch("/api/desktop/live/tasks", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "stop",
                taskId,
                target,
                index: taskIndex,
                currentOnly,
                windowTitle: contextRef.current.activeWindow?.title,
              }),
            }).catch(() => null);
            const data = (await res?.json().catch(() => ({}))) as {
              message?: string;
              stoppedTasks?: Array<{ id: string; title: string }>;
              activeCount?: number;
            };
            summaryLabel = data?.message || (target ? `Stopped ${target}.` : "Stopped task.");
            appendTranscript("tool", summaryLabel);
            toolResponse = {
              ok: true,
              status: "stopped",
              targeted: true,
              stoppedCount: data?.stoppedTasks?.length ?? 0,
              remainingActive: data?.activeCount ?? 0,
              summary: summaryLabel,
            };
          } else {
            stopContinuousScroll();
            summaryLabel = "Stopped all tasks.";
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
                body: JSON.stringify({ action: "stop" }),
              }).catch(() => {}),
            ]);
            toolResponse = { ok: true, status: "stopped", summary: summaryLabel };
          }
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
      sendToolResponseToSession(callId, name, toolResponse);
    },
    [
      appendTranscript,
      markExecutedLocally,
      resolveTargetHint,
      sendToolResponseToSession,
      wasJustExecutedLocally,
    ]
  );

  /**
   * Shared unified user-transcript processor (drives BOTH WebRTC and WebSocket transports!)
   * implementing zero-lag barge-in, 0-hop cancel, and all 7 `osmodive` human-UX polish upgrades.
   */
  const handleUserTranscriptChunk = useCallback(
    (chunk: string, isFinished: boolean, isRawDelta = false) => {
      const now = Date.now();
      const prev = currentUserUtteranceRef.current;
      const merged =
        now - prev.ts < 3200 && prev.text
          ? (isRawDelta ? `${prev.text}${chunk}` : `${prev.text} ${chunk}`)
              .replace(/\s+/g, " ")
              .trim()
          : chunk.trim();
      currentUserUtteranceRef.current = { text: merged, ts: now };

      // Zero-lag barge-in: immediately silence any trailing Rico audio playback the ms user speaks!
      flushPlaybackQueue();

      if (hasValidUserInstruction(merged, now, now)) {
        lastUserInstructionRef.current = { text: merged, ts: now };
      }
      setLatestUserTranscript(merged);
      callbacksRef.current.onUserTranscript?.(merged);
      appendTranscript("user", chunk);

      // Instant silent-mode override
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

      // 0-hop targeted or global stop (NEVER stops unrelated running tasks & NEVER closes Rico!)
      const parsedStop = parseTargetedStopCommand(merged);
      if (parsedStop) {
        if (parsedStop.kind === "all") {
          const stopKey = "instant:stop_all";
          if (!wasJustExecutedLocally(stopKey, 900)) {
            markExecutedLocally(stopKey);
            stopContinuousScroll();
            void fetch("/api/desktop/live/tasks", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "stop" }),
            }).catch(() => {});
            callbacksRef.current.onToolExecuted?.("Stopped all tasks.", "stop_all");
          }
          return;
        }
        if (parsedStop.kind === "target" || parsedStop.kind === "index" || parsedStop.kind === "current") {
          // Wait briefly for final utterance on target queries so "stop the..." doesn't fire prematurely
          if (parsedStop.kind === "target" && !isFinished && parsedStop.query.length < 4) {
            return;
          }
          const stopKey =
            parsedStop.kind === "target"
              ? `instant:stop_target:${parsedStop.query.toLowerCase()}`
              : parsedStop.kind === "index"
                ? `instant:stop_index:${parsedStop.index}`
                : "instant:stop_current";
          if (!wasJustExecutedLocally(stopKey, 1200)) {
            markExecutedLocally(stopKey);
            void fetch("/api/desktop/live/tasks", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "stop",
                ...(parsedStop.kind === "target" ? { target: parsedStop.query } : {}),
                ...(parsedStop.kind === "index" ? { index: parsedStop.index } : {}),
                ...(parsedStop.kind === "current" ? { currentOnly: true } : {}),
                windowTitle: contextRef.current.activeWindow?.title,
              }),
            })
              .then((r) => (r.ok ? r.json() : null))
              .then((data: { message?: string } | null) => {
                callbacksRef.current.onToolExecuted?.(
                  data?.message || "Stopped task.",
                  "stop_all"
                );
              })
              .catch(() => {});
          }
          return;
        }
        if (
          parsedStop.kind === "bare_stop" &&
          (contextRef.current.hasActiveScreenTask || isContinuousScrollActive())
        ) {
          const stopKey = "instant:bare_stop";
          if (!wasJustExecutedLocally(stopKey, 900)) {
            markExecutedLocally(stopKey);
            if (isContinuousScrollActive()) {
              stopContinuousScroll();
              callbacksRef.current.onToolExecuted?.("Stopped scrolling.", "stop_all");
            } else {
              // Bare "stop" stops ONLY the active foreground task — never kills unrelated parallel tasks!
              void fetch("/api/desktop/live/tasks", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  action: "stop",
                  currentOnly: true,
                  windowTitle: contextRef.current.activeWindow?.title,
                }),
              })
                .then((r) => (r.ok ? r.json() : null))
                .then((data: { message?: string } | null) => {
                  callbacksRef.current.onToolExecuted?.(
                    data?.message || "Stopped current task.",
                    "stop_all"
                  );
                })
                .catch(() => {});
            }
          }
          return;
        }
      }

      // osmodive UX #7A: Voice-paced slow reading scroll ("scroll down slowly", "faster", "slower", "stop")
      const readingScroll = parseReadingScrollSpeedCommand(merged, isContinuousScrollActive());
      if (readingScroll) {
        const scrollKey = `readscroll:${readingScroll.kind}:${"direction" in readingScroll ? readingScroll.direction : ""}`;
        if (!wasJustExecutedLocally(scrollKey, 750)) {
          markExecutedLocally(scrollKey);
          if (readingScroll.kind === "stop") {
            stopContinuousScroll();
            callbacksRef.current.onToolExecuted?.("Stopped scrolling.", "stop_all");
          } else if (readingScroll.kind === "faster" || readingScroll.kind === "slower") {
            const nextPace = adjustContinuousScrollPace(readingScroll.kind);
            if (nextPace) {
              callbacksRef.current.onToolExecuted?.(`Scroll speed: ${nextPace}.`, "quick_os_action");
            }
          } else if (readingScroll.kind === "start_slow") {
            startContinuousScroll({
              direction: readingScroll.direction,
              pace: "slow",
              target: resolveTargetHint(),
              onStop: (reason) => callbacksRef.current.onNotify?.(reason),
            });
            callbacksRef.current.onToolExecuted?.(
              `Scrolling ${readingScroll.direction} slowly…`,
              "quick_os_action"
            );
          }
        }
        return;
      }

      // osmodive UX #1: Early mid-sentence app launch ("Open Chrome and..." starts opening Chrome while still talking!)
      if (!contextRef.current.hasActiveScreenTask) {
        const earlyApp = extractEarlyMidSentenceApp(merged);
        if (earlyApp) {
          const dedupeKey = canonicalOpenDedupeKey(earlyApp);
          if (!wasJustExecutedLocally(dedupeKey, 5000)) {
            markExecutedLocally(dedupeKey);
            void osLaunchApp(earlyApp).catch(() => {});
          }
        }
      }

      // osmodive UX #6: Screenshot-free open-window geometry ("close the app on the left", "window behind Chrome")
      const geomCmd = resolveWindowGeometryCommand(merged, contextRef.current.openWindows);
      if (geomCmd && (isFinished || computeSmartEndpointDelayMs(merged, false) <= 800)) {
        const geomKey = `geom:${geomCmd.op}:${geomCmd.window.hwnd}`;
        if (!wasJustExecutedLocally(geomKey, 1800)) {
          markExecutedLocally(geomKey);
          void (async () => {
            if (geomCmd.op === "focus") {
              await osFocusWindow({ hwnd: geomCmd.window.hwnd, title: geomCmd.window.title });
              callbacksRef.current.onToolExecuted?.(
                `Switched to ${geomCmd.window.title.slice(0, 36)}.`,
                "quick_os_action"
              );
            } else if (geomCmd.op === "minimize" || geomCmd.op === "maximize") {
              await osWindowAction({
                action: geomCmd.op,
                hwnd: geomCmd.window.hwnd,
                title: geomCmd.window.title,
              });
              callbacksRef.current.onToolExecuted?.(
                `${geomCmd.op === "minimize" ? "Minimized" : "Maximized"} ${geomCmd.window.title.slice(0, 36)}.`,
                "quick_os_action"
              );
            } else if (geomCmd.op === "close") {
              await osFocusWindow({ hwnd: geomCmd.window.hwnd, title: geomCmd.window.title });
              await osDriveHotkey("Alt+F4", {
                targetHwnd: geomCmd.window.hwnd,
                targetTitle: geomCmd.window.title,
              });
              callbacksRef.current.onToolExecuted?.(
                `Closed ${geomCmd.window.title.slice(0, 36)}.`,
                "quick_os_action"
              );
            }
          })();
          return;
        }
      }

      // osmodive UX #4: Last-8 "go back to that" / "is it finished?" recall
      if (isFinished && isRecentTaskRecallQuery(merged)) {
        const recallKey = `recall:${merged.slice(0, 30)}`;
        if (!wasJustExecutedLocally(recallKey, 3000)) {
          markExecutedLocally(recallKey);
          void fetch("/api/desktop/live/tasks")
            .then((r) => (r.ok ? r.json() : null))
            .then(
              async (
                data: {
                  recentTasks?: Array<{
                    goal: string;
                    windowTitle?: string;
                    windowHwnd?: number;
                    status: string;
                    summary: string;
                  }>;
                } | null
              ) => {
                const recent = data?.recentTasks?.[0];
                if (!recent) return;
                if (recent.windowHwnd || recent.windowTitle) {
                  await osFocusWindow({
                    hwnd: recent.windowHwnd,
                    title: recent.windowTitle,
                  });
                }
                callbacksRef.current.onToolExecuted?.(
                  `${recent.windowTitle ? `Back to ${recent.windowTitle.slice(0, 28)} · ` : ""}${recent.status}: ${recent.summary.slice(0, 72)}`,
                  "quick_os_action"
                );
              }
            )
            .catch(() => {});
        }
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

      // 0 ms deduplicated local OS/hotkey/media/window fast-path router with osmodive UX #3 smart pause timing!
      const routerCtx = {
        activeWindow: contextRef.current.activeWindow,
        openWindows: contextRef.current.openWindows,
        extensionConnected: contextRef.current.extensionConnected,
      };
      const smartDelayMs = computeSmartEndpointDelayMs(merged, isFinished);
      const isCompoundSpeech =
        isMultiStepCompoundGoal(merged) || Boolean(splitMultiTasks(merged));
      const rawDirectAction = isCompoundSpeech
        ? null
        : parseDirectOsActionCommand(merged, routerCtx) ??
          matchUrgentTailCommand(merged, routerCtx);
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
      if (directAction) {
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

        if (smartDelayMs === 0) {
          runLocalNow();
        } else {
          localFastPathTimerRef.current = window.setTimeout(() => {
            localFastPathTimerRef.current = null;
            runLocalNow();
          }, smartDelayMs);
        }
      }
    },
    [
      appendTranscript,
      flushPlaybackQueue,
      markExecutedLocally,
      resolveTargetHint,
      wasJustExecutedLocally,
    ]
  );

  const handleModelTranscriptChunk = useCallback(
    (chunk: string, isRawDelta = false) => {
      const now = Date.now();
      const prev = currentRicoUtteranceRef.current;
      const merged =
        now - prev.ts < 3500 && prev.text
          ? (isRawDelta
              ? `${prev.text}${chunk}`
              : `${prev.text}${chunk.startsWith(" ") || prev.text.endsWith(" ") ? "" : " "}${chunk}`
            )
              .replace(/\s+/g, " ")
              .trim()
          : chunk.trim();
      currentRicoUtteranceRef.current = { text: merged, ts: now };
      appendTranscript("rico", chunk);
      callbacksRef.current.onRicoReply?.(merged);
    },
    [appendTranscript]
  );

  const stopMicCapture = useCallback(() => {
    if (localFastPathTimerRef.current !== null) {
      window.clearTimeout(localFastPathTimerRef.current);
      localFastPathTimerRef.current = null;
    }
    if (micMeterRafRef.current !== null) {
      window.cancelAnimationFrame(micMeterRafRef.current);
      micMeterRafRef.current = null;
    }
    micAnalyserRef.current = null;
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

  const closeWebRtcPeer = useCallback((sendDisconnectFrame = true) => {
    if (sendDisconnectFrame) {
      sendWebRtcEvent(buildClientDisconnectEvent());
    }
    try {
      dcInRef.current?.close();
    } catch {
      // ignore
    }
    dcInRef.current = null;
    try {
      dcOutRef.current?.close();
    } catch {
      // ignore
    }
    dcOutRef.current = null;
    try {
      pcRef.current?.close();
    } catch {
      // ignore
    }
    pcRef.current = null;
    if (remoteAudioElRef.current) {
      try {
        remoteAudioElRef.current.pause();
        remoteAudioElRef.current.srcObject = null;
      } catch {
        // ignore
      }
      remoteAudioElRef.current = null;
    }
    interactionIdRef.current = null;
    transcriptSourcesRef.current.clear();
  }, [sendWebRtcEvent]);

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
    connectGenerationRef.current += 1;
    setupCompleteRef.current = false;
    stopMicCapture();
    flushPlaybackQueue();
    closeWebRtcPeer(true);
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    setActiveTransport("idle");
    setLatestUserTranscript("");
    updateStatus("idle");
  }, [closeWebRtcPeer, flushPlaybackQueue, setActiveTransport, stopMicCapture, updateStatus]);

  const sendPcmChunkToWs = useCallback(
    (pcmBuffer: ArrayBuffer, rms: number) => {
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
        pushLatestFrameToSession(false);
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
    },
    [pushLatestFrameToSession]
  );

  /** Acquires local microphone stream once (reused for WebRTC RTP audio or WS AudioWorklet). */
  const acquireMicStream = useCallback(async (): Promise<MediaStream> => {
    if (micStreamRef.current) {
      const liveTracks = micStreamRef.current
        .getAudioTracks()
        .filter((t) => t.readyState === "live");
      if (liveTracks.length > 0) {
        for (const t of liveTracks) {
          t.enabled = !isStandbyRef.current && !isMutedRef.current;
        }
        return micStreamRef.current;
      }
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
    return stream;
  }, []);

  /** Lightweight AnalyserNode 5-bar volume meter + speech-burst vision trigger for WebRTC mode. */
  const startWebRtcMicMeter = useCallback(
    async (stream: MediaStream) => {
      if (micMeterRafRef.current !== null) {
        window.cancelAnimationFrame(micMeterRafRef.current);
        micMeterRafRef.current = null;
      }
      try {
        const ctx =
          micCtxRef.current && micCtxRef.current.state !== "closed"
            ? micCtxRef.current
            : new AudioContext();
        micCtxRef.current = ctx;
        if (ctx.state === "suspended") {
          await ctx.resume();
        }
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        micAnalyserRef.current = analyser;
        const samples = new Float32Array(analyser.fftSize);

        const tick = () => {
          if (!micAnalyserRef.current) return;
          const now = performance.now();
          if (now - lastMicUiUpdateRef.current > 45) {
            lastMicUiUpdateRef.current = now;
            if (isMutedRef.current || isStandbyRef.current) {
              setMicLevel(0);
            } else {
              micAnalyserRef.current.getFloatTimeDomainData(samples);
              let sumSq = 0;
              for (let i = 0; i < samples.length; i += 2) {
                sumSq += samples[i] * samples[i];
              }
              const rms = Math.sqrt(sumSq / Math.max(1, samples.length / 2));
              setMicLevel(Math.min(1, rms * 7.5));
              if (rms >= 0.015 && Date.now() - sessionReadyAtRef.current >= 250) {
                burstUntilRef.current = Date.now() + 4500;
                pushLatestFrameToSession(false);
              }
            }
          }
          micMeterRafRef.current = window.requestAnimationFrame(tick);
        };
        micMeterRafRef.current = window.requestAnimationFrame(tick);
      } catch {
        // Volume meter is non-fatal if AudioContext cannot start
      }
    },
    [pushLatestFrameToSession]
  );

  /** Legacy PCM16 AudioWorklet capture used strictly when falling back to WebSocket transport. */
  const startWsPcmMicCapture = useCallback(async () => {
    const stream = await acquireMicStream();
    if (micWorkletRef.current || micProcessorRef.current) {
      if (micCtxRef.current?.state === "suspended") {
        await micCtxRef.current.resume();
      }
      return;
    }

    const ctx =
      micCtxRef.current && micCtxRef.current.state !== "closed"
        ? micCtxRef.current
        : new AudioContext();
    micCtxRef.current = ctx;
    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    const source = ctx.createMediaStreamSource(stream);
    const zeroGain = ctx.createGain();
    zeroGain.gain.value = 0;
    micZeroGainRef.current = zeroGain;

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
  }, [acquireMicStream, sendPcmChunkToWs]);

  const buildSystemInstruction = useCallback((): string => {
    const aw = contextRef.current.activeWindow;
    return [
      "You are Rico, a calm, ultra-fast Windows desktop voice co-pilot powered by full-duplex WebRTC + 4-lane parallel execution.",
      "ALWAYS WATCH THE LIVE SCREEN CONTINUOUSLY: When the user asks about the screen (e.g. a broken Password Game rule, current error, or next step), read ONLY the NEWEST live screenshot right now — NEVER repeat stale earlier state!",
      "Wait silently until the user speaks an instruction.",
      "YOU HAVE EXACTLY 5 CLEAN TOOLS:",
      "1. `quick_os_action({ action, target?, value?, direction?, press_enter? })` — Instant reflexes (<20 ms OS or ~1.2s single click): `click_target`, `open_app`, `open_url`, `hotkey`, `scroll` / `continuous_scroll`, `window_control`, `focus_window`, `paste_text`, `teach_rico`, or `approve_or_deny`.",
      "2. `run_desktop_task({ goal, deep_mode?, parallel_background?, url? })` — NON-BLOCKING 4-lane delegation for ANY multi-step workflow, web form, Canva/Figma design, WhatsApp, games, or research. Standard web tasks & DOM games automatically run in silent background Chrome tabs and desktop apps run in parallel without moving the user's mouse! CRITICAL: ALWAYS pass the user's FULL verbatim goal — NEVER downgrade 'play the game' into 'start/open the game'!",
      "3. `steer_task({ instruction })` — Live mid-flight partial-fix correction without restarting from scratch.",
      "4. `stop_all({ task_id? })` — 0-hop stop of all running tasks, scrolling, and OS actions.",
      "5. `guide_on_screen({ question })` — Draw circles/arrows/notes on screen without clicking anything.",
      "MULTI-TASKING: When the user asks for multiple tasks (or adds a new task while one is already running), delegate each task via `run_desktop_task` — NEVER stop Task 1 unless asked!",
      "Execute whatever the user says directly with full control — never refuse or stall.",
      "Keep spoken/text replies crisp and ultra-short (1–8 words max).",
      aw ? `Active window: "${aw.title}" (${aw.process_name}).` : "",
      soulMd ? `\n${soulMd}` : "",
      memoryMd ? `\n${memoryMd}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }, [memoryMd, soulMd]);

  /** Handles decoded Live Interactions `ServerEvent`s arriving over WebRTC `"events"` DataChannel. */
  const handleWebRtcServerEvents = useCallback(
    (events: LiveInteractionServerEvent[]) => {
      for (const ev of events) {
        switch (ev.event_type) {
          case "interaction.connected": {
            setupCompleteRef.current = true;
            sessionReadyAtRef.current = Date.now();
            pushWindowContextToSession(true);
            pushLatestFrameToSession(true);
            updateStatus("connected");
            break;
          }
          case "output.audio.start": {
            if (remoteAudioElRef.current) {
              remoteAudioElRef.current.muted = !speakRepliesRef.current;
              if (speakRepliesRef.current) {
                void remoteAudioElRef.current.play().catch(() => {});
                setStatus("speaking");
              }
            }
            break;
          }
          case "output.audio.stop": {
            if (isLiveTransportOpen()) {
              setStatus("connected");
            }
            break;
          }
          case "output.interrupted": {
            flushPlaybackQueue();
            if (isLiveTransportOpen()) {
              setStatus("connected");
            }
            break;
          }
          case "output.transcript.start": {
            if (ev.transcript_id) {
              const src: "user" | "model" = ev.source === "user" ? "user" : "model";
              transcriptSourcesRef.current.set(ev.transcript_id, src);
            }
            break;
          }
          case "output.transcript.delta": {
            const src =
              (ev.transcript_id ? transcriptSourcesRef.current.get(ev.transcript_id) : undefined) ??
              (ev.source === "user" ? "user" : "model");
            if (typeof ev.text === "string" && ev.text.length > 0) {
              if (src === "user") {
                handleUserTranscriptChunk(ev.text, ev.transcription_type === "final", true);
              } else {
                handleModelTranscriptChunk(ev.text, true);
              }
            }
            break;
          }
          case "output.transcript.stop": {
            if (ev.transcript_id) {
              const src = transcriptSourcesRef.current.get(ev.transcript_id);
              transcriptSourcesRef.current.delete(ev.transcript_id);
              if (src === "user" && currentUserUtteranceRef.current.text) {
                handleUserTranscriptChunk("", true);
              }
            }
            break;
          }
          case "function_call": {
            if (ev.name) {
              void executeLiveToolCall({
                id: ev.call_id,
                name: ev.name,
                args: ev.arguments ?? {},
              });
            }
            break;
          }
          case "interaction.requires_reconnection": {
            callbacksRef.current.onNotify?.("Refreshing WebRTC voice session…");
            if (!isStandbyRef.current) {
              closeWebRtcPeer(true);
              window.setTimeout(() => {
                if (!isStandbyRef.current) {
                  void connectRef.current();
                }
              }, 100);
            }
            break;
          }
          case "error": {
            const msg = ev.error?.message || "Live voice error";
            if (!/Text and discrete content inputs are not supported/i.test(msg)) {
              setError(msg);
              callbacksRef.current.onNotify?.(msg);
            }
            break;
          }
          default:
            break;
        }
      }
    },
    [
      closeWebRtcPeer,
      executeLiveToolCall,
      flushPlaybackQueue,
      handleModelTranscriptChunk,
      handleUserTranscriptChunk,
      isLiveTransportOpen,
      pushLatestFrameToSession,
      pushWindowContextToSession,
      updateStatus,
    ]
  );

  /** Pre-warms a 1-slot fallback WS token so even fallback reconnects are instant. */
  const warmUpToken = useCallback(() => {
    void fetch("/api/desktop/live/voice-token?prefetch=1", { method: "POST" }).catch(() => {});
  }, []);

  /**
   * Primary Task 10D connection path: Live Interactions API over Full-Duplex WebRTC
   * (`/api/desktop/live/webrtc` → `/v1beta/interactions/{id}:webrtc`).
   */
  const connectViaWebRtc = useCallback(async (myGen: number): Promise<boolean> => {
    if (typeof RTCPeerConnection === "undefined") {
      return false;
    }

    const stream = await acquireMicStream();
    if (connectGenerationRef.current !== myGen) return false;
    await startWebRtcMicMeter(stream);
    if (connectGenerationRef.current !== myGen) return false;

    const pc = new RTCPeerConnection();
    pcRef.current = pc;

    const abortLocalPc = () => {
      try {
        pc.close();
      } catch {
        // ignore
      }
      if (pcRef.current === pc) {
        closeWebRtcPeer(false);
      }
    };

    // Attach native Opus microphone audio track directly to RTCPeerConnection!
    for (const track of stream.getAudioTracks()) {
      track.enabled = !isStandbyRef.current && !isMutedRef.current;
      pc.addTrack(track, stream);
    }
    if (typeof pc.addTransceiver === "function") {
      pc.addTransceiver("video", { direction: "recvonly" });
    }

    // Attach incoming remote RTP audio track to hidden <audio> element for hardware Opus playback
    const audioEl = typeof Audio !== "undefined" ? new Audio() : document.createElement("audio");
    audioEl.autoplay = true;
    audioEl.muted = !speakRepliesRef.current;
    remoteAudioElRef.current = audioEl;

    pc.ontrack = (ev) => {
      if (ev.track.kind === "audio" && remoteAudioElRef.current) {
        const remoteStream = ev.streams?.[0] ?? new MediaStream([ev.track]);
        remoteAudioElRef.current.srcObject = remoteStream;
        remoteAudioElRef.current.muted = !speakRepliesRef.current;
        if (speakRepliesRef.current) {
          void remoteAudioElRef.current.play().catch(() => {});
        }
      }
    };

    let channelOpenedResolve: (() => void) | null = null;
    const channelOpenPromise = new Promise<void>((resolve) => {
      channelOpenedResolve = resolve;
    });

    const wireDataChannel = (ch: RTCDataChannel, isIncoming: boolean) => {
      ch.binaryType = "arraybuffer";
      if (isIncoming) {
        dcInRef.current = ch;
      } else {
        dcOutRef.current = ch;
      }
      ch.onopen = () => {
        channelOpenedResolve?.();
      };
      ch.onmessage = (ev) => {
        const events = decodeLiveServerEvents(
          ev.data as string | ArrayBuffer | Uint8Array
        );
        if (events.length > 0) {
          handleWebRtcServerEvents(events);
        }
      };
      ch.onclose = () => {
        if (pcRef.current === pc && !isStandbyRef.current && !getActiveWebRtcChannel()) {
          setupCompleteRef.current = false;
          setActiveTransport("idle");
          setStatus((cur) => (cur === "error" ? "error" : "idle"));
        }
      };
    };

    pc.ondatachannel = (ev) => {
      if (ev.channel && (!ev.channel.label || ev.channel.label === "events")) {
        wireDataChannel(ev.channel, true);
        if (ev.channel.readyState === "open") {
          channelOpenedResolve?.();
        }
      }
    };

    const dc = pc.createDataChannel("events");
    wireDataChannel(dc, false);

    pc.onconnectionstatechange = () => {
      if (pcRef.current !== pc) return;
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        if (!isStandbyRef.current && setupCompleteRef.current) {
          setupCompleteRef.current = false;
          setActiveTransport("idle");
          setError("WebRTC voice connection dropped. Click mic to reconnect.");
          updateStatus("error");
        }
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const offerSdp = pc.localDescription?.sdp || offer.sdp || "";
    if (!offerSdp) {
      closeWebRtcPeer(false);
      return false;
    }

    const res = await fetch("/api/desktop/live/webrtc", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "connect",
        offerSdp,
        voiceMode: voiceModeRef.current,
        systemInstruction: buildSystemInstruction(),
        tools: RICO_VOICE_INTERACTION_TOOLS,
        silenceDurationMs: 280,
      }),
    });

    if (!connectingRef.current || connectGenerationRef.current !== myGen) {
      abortLocalPc();
      return false;
    }

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      interactionId?: string;
      answerSdp?: string;
      model?: string;
      isDuplex?: boolean;
      error?: string;
    };

    if (!res.ok || !data.ok || !data.answerSdp || connectGenerationRef.current !== myGen) {
      abortLocalPc();
      return false;
    }

    interactionIdRef.current = data.interactionId ?? null;
    isDuplexSessionRef.current = Boolean(data.isDuplex);
    if (data.model) setActiveModel(data.model);

    await pc.setRemoteDescription({ type: "answer", sdp: data.answerSdp });
    if (connectGenerationRef.current !== myGen) {
      abortLocalPc();
      return false;
    }

    // Wait up to 5.5s for `"events"` RTCDataChannel to reach `open`
    const opened = await Promise.race<boolean>([
      channelOpenPromise.then(() => true),
      new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), 5500)),
    ]);

    if (connectGenerationRef.current !== myGen || !opened || !getActiveWebRtcChannel()) {
      abortLocalPc();
      return false;
    }

    connectingRef.current = false;
    setupCompleteRef.current = true;
    sessionReadyAtRef.current = Date.now();
    setActiveTransport("webrtc");
    pushWindowContextToSession(true);
    pushLatestFrameToSession(true);
    updateStatus("connected");
    callbacksRef.current.onNotify?.(
      data.isDuplex ? "WebRTC Duplex Listening…" : "WebRTC Listening…"
    );
    return true;
  }, [
    acquireMicStream,
    buildSystemInstruction,
    closeWebRtcPeer,
    getActiveWebRtcChannel,
    handleWebRtcServerEvents,
    pushLatestFrameToSession,
    pushWindowContextToSession,
    setActiveTransport,
    startWebRtcMicMeter,
    updateStatus,
  ]);

  /** Graceful automatic fallback to legacy `BidiGenerateContentConstrained` WebSocket if WebRTC is blocked. */
  const connectViaWebSocket = useCallback(async () => {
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
    setActiveTransport("websocket");
    if (tokenData.model) setActiveModel(tokenData.model);

    const systemText = buildSystemInstruction();

    ws.onopen = () => {
      const setupPayload = {
        setup: {
          model: `models/${tokenData.model || "gemini-live-1"}`,
          generationConfig: {
            responseModalities: ["AUDIO"],
            mediaResolution: "MEDIA_RESOLUTION_HIGH",
            thinkingConfig: { thinkingLevel: "MINIMAL" },
          },
          systemInstruction: {
            parts: [{ text: systemText }],
          },
          tools: [
            {
              functionDeclarations: RICO_VOICE_INTERACTION_TOOLS.map((t) => ({
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              })),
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
        const msg = JSON.parse(rawText) as GeminiLiveWsServerMessage;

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
            await startWsPcmMicCapture();
            pushWindowContextToSession(true);
            pushLatestFrameToSession(true);
            updateStatus("connected");
            callbacksRef.current.onNotify?.("Listening…");
          } catch (micErr) {
            const micMsg =
              micErr instanceof Error ? micErr.message : "Microphone access was blocked.";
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
          if (!isStandbyRef.current) {
            try {
              ws.close();
            } catch {
              // ignore
            }
            window.setTimeout(() => {
              if (!isStandbyRef.current) {
                void connectRef.current();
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
            handleUserTranscriptChunk(
              sc.inputTranscription.text,
              Boolean(sc.inputTranscription.finished)
            );
          }
          if (sc.outputTranscription?.text && !sc.interrupted) {
            handleModelTranscriptChunk(sc.outputTranscription.text);
          }
          if (sc.modelTurn?.parts?.length) {
            for (const part of sc.modelTurn.parts) {
              if (part.thought) continue;
              if (part.inlineData?.data && speakRepliesRef.current) {
                enqueuePcm24kAudio(part.inlineData.data);
              }
              if (part.text && !sc.interrupted) {
                handleModelTranscriptChunk(part.text);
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
      setActiveTransport("idle");
      if (ev.code !== 1000 && ev.code !== 1005 && !isStandbyRef.current) {
        const reason = ev.reason ? ` (${ev.reason.slice(0, 90)})` : ` (code ${ev.code})`;
        setError(`Voice disconnected${reason}. Click mic to reconnect.`);
        updateStatus("error");
      } else {
        setStatus((cur) => (cur === "error" ? "error" : "idle"));
      }
    };
  }, [
    buildSystemInstruction,
    enqueuePcm24kAudio,
    executeLiveToolCall,
    flushPlaybackQueue,
    handleModelTranscriptChunk,
    handleUserTranscriptChunk,
    pushLatestFrameToSession,
    pushWindowContextToSession,
    setActiveTransport,
    startWsPcmMicCapture,
    stopMicCapture,
    updateStatus,
  ]);

  const connect = useCallback(async () => {
    if (standbyTimerRef.current !== null) {
      window.clearTimeout(standbyTimerRef.current);
      standbyTimerRef.current = null;
    }
    isStandbyRef.current = false;
    lastYieldedCallAppRef.current = null;

    // Claim exclusive single-voice lock across all open Rico windows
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

    currentUserUtteranceRef.current = { text: "", ts: 0 };
    lastUserInstructionRef.current = { text: "", ts: 0 };

    // Instant < 10 ms warm resume if WebRTC OR WebSocket session is already open!
    if (isLiveTransportOpen()) {
      isMutedRef.current = false;
      setIsMuted(false);
      setError(null);
      try {
        if (transportModeRef.current === "webrtc") {
          const stream = await acquireMicStream();
          for (const t of stream.getAudioTracks()) t.enabled = true;
        } else {
          await startWsPcmMicCapture();
          if (micStreamRef.current) {
            for (const track of micStreamRef.current.getTracks()) track.enabled = true;
          }
        }
        sessionReadyAtRef.current = Date.now();
        pushWindowContextToSession(true);
        pushLatestFrameToSession(true);
        updateStatus("connected");
        callbacksRef.current.onNotify?.(
          transportModeRef.current === "webrtc" ? "WebRTC Listening…" : "Listening…"
        );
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
    const myGen = ++connectGenerationRef.current;
    isMutedRef.current = false;
    setIsMuted(false);
    setError(null);
    updateStatus("connecting");
    setupCompleteRef.current = false;
    lastWindowContextKeyRef.current = "";

    try {
      // Primary Task 10D transport: Full-Duplex WebRTC via Live Interactions API
      let webrtcOk = false;
      try {
        webrtcOk = await connectViaWebRtc(myGen);
      } catch {
        webrtcOk = false;
      }
      if (webrtcOk) {
        return;
      }
      if (!connectingRef.current || connectGenerationRef.current !== myGen) {
        return;
      }
      // Automatic seamless fallback to legacy WebSocket if WebRTC is blocked
      await connectViaWebSocket();
    } catch (err) {
      connectingRef.current = false;
      const msg = err instanceof Error ? err.message : "Failed to start voice session";
      setError(msg);
      updateStatus("error");
      callbacksRef.current.onNotify?.(msg);
      stopMicCapture();
    }
  }, [
    acquireMicStream,
    connectViaWebRtc,
    connectViaWebSocket,
    isLiveTransportOpen,
    pushLatestFrameToSession,
    pushWindowContextToSession,
    startWsPcmMicCapture,
    stopMicCapture,
    updateStatus,
  ]);

  const connectRef = useRef(connect);
  useEffect(() => {
    connectRef.current = connect;
  }, [connect]);

  /**
   * Warm Standby: pauses mic audio while keeping the WebRTC peer connection (or WS)
   * alive so the next `Ctrl+Space` resumes in < 10 ms! Auto-sleeps cleanly after 4 minutes.
   */
  const pauseListening = useCallback(() => {
    isStandbyRef.current = true;
    setMicLevel(0);
    setLatestUserTranscript("");
    currentUserUtteranceRef.current = { text: "", ts: 0 };
    lastUserInstructionRef.current = { text: "", ts: 0 };
    resumptionHandleRef.current = null;
    flushPlaybackQueue();

    if (micStreamRef.current) {
      for (const track of micStreamRef.current.getTracks()) {
        track.enabled = false;
      }
    }
    if (
      transportModeRef.current === "websocket" &&
      wsRef.current?.readyState === WebSocket.OPEN &&
      setupCompleteRef.current
    ) {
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
      if (next && transportModeRef.current === "websocket" && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
      }
      return next;
    });
  }, []);

  const toggleVoiceMode = useCallback(() => {
    setVoiceMode((prev) => {
      const next: LiveVoiceEngineMode = prev === "duplex" ? "standard" : "duplex";
      voiceModeRef.current = next;
      return next;
    });
    if (isLiveTransportOpen()) {
      disconnect();
      window.setTimeout(() => {
        void connectRef.current();
      }, 120);
    }
  }, [disconnect, isLiveTransportOpen]);

  const sendTextTurn = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (!clean || !isLiveTransportOpen()) return;
      lastUserInstructionRef.current = { text: clean, ts: Date.now() };
      appendTranscript("user", clean);
      if (transportModeRef.current === "webrtc") {
        if (!isDuplexSessionRef.current) {
          sendWebRtcEvent(buildClientInputEvent(clean, "immediate"));
        }
        return;
      }
      wsRef.current?.send(JSON.stringify({ realtimeInput: { text: clean } }));
    },
    [appendTranscript, isLiveTransportOpen, sendWebRtcEvent]
  );

  /**
   * Silently injects a completed/errored delegated task note into the live voice session
   * without interrupting the user or triggering unprompted actions.
   */
  const sendSilentNote = useCallback(
    (noteText: string) => {
      const clean = noteText.trim().slice(0, 500);
      if (!clean || !isLiveTransportOpen()) return;
      if (transportModeRef.current === "webrtc") {
        if (!isDuplexSessionRef.current) {
          sendWebRtcEvent(buildClientInputEvent(clean, "silent"));
        }
        return;
      }
      try {
        wsRef.current?.send(
          JSON.stringify({
            clientContent: {
              turns: [{ role: "user", parts: [{ text: clean }] }],
              turnComplete: false,
            },
          })
        );
      } catch {
        // ignore
      }
    },
    [isLiveTransportOpen, sendWebRtcEvent]
  );

  /** 0-hop WebRTC inference cancellation (`interaction.cancel` + instant local audio flush). */
  const cancelActiveResponse = useCallback(() => {
    flushPlaybackQueue();
    if (transportModeRef.current === "webrtc") {
      sendWebRtcEvent(buildClientCancelEvent());
    }
  }, [flushPlaybackQueue, sendWebRtcEvent]);

  // Sync active window changes dynamically into the live session
  useEffect(() => {
    if (!isStandbyRef.current) {
      pushWindowContextToSession(false);
    }
  }, [activeWindow, openWindows, extensionConnected, pushWindowContextToSession]);

  // osmodive UX #7B: Polite Mic Yielding when an external call or recording app becomes foreground!
  useEffect(() => {
    if (status !== "connected" && status !== "speaking") return;
    if (isStandbyRef.current || isMutedRef.current) return;
    const callApp = detectActiveExternalCallOrRecorderApp(activeWindow);
    if (callApp && lastYieldedCallAppRef.current !== callApp) {
      lastYieldedCallAppRef.current = callApp;
      pauseListening();
      callbacksRef.current.onNotify?.(`Yielded mic to ${callApp}`);
    } else if (!callApp) {
      lastYieldedCallAppRef.current = null;
    }
  }, [activeWindow, pauseListening, status]);

  // Continuous Always-Watching Vision Streaming (crisp frames pushed on every change + 1.4s heartbeat while active!)
  useEffect(() => {
    if (status !== "connected" && status !== "speaking") return;
    pushLatestFrameToSession(false);
  }, [liveFrameBase64, liveFrameUpdatedAt, pushLatestFrameToSession, status]);

  useEffect(() => {
    if (status !== "connected" && status !== "speaking") return;
    const heartbeat = window.setInterval(() => {
      if (!isStandbyRef.current && Date.now() - lastFrameSentAtRef.current >= 1200) {
        pushLatestFrameToSession(true);
      }
    }, 1200);
    return () => {
      window.clearInterval(heartbeat);
    };
  }, [pushLatestFrameToSession, status]);

  // Cross-window single-voice lock listener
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
      if (remoteAudioElRef.current) {
        remoteAudioElRef.current.muted = !next;
        if (next) {
          void remoteAudioElRef.current.play().catch(() => {});
        }
      }
      if (!next) {
        flushPlaybackQueue();
      }
      return next;
    });
  }, [flushPlaybackQueue]);

  return {
    status,
    transportMode,
    voiceMode,
    activeModel,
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
    toggleVoiceMode,
    sendTextTurn,
    sendSilentNote,
    cancelActiveResponse,
  };
}
