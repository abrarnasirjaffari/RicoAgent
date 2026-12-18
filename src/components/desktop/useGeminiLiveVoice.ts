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
  findOpenBrowserWindow,
  isContinuousScrollActive,
  matchUrgentTailCommand,
  osDriveClick,
  osDriveDrag,
  osDriveHotkey,
  osDrivePaste,
  osDriveScroll,
  osDriveType,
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
  const voicedFramesSinceReadyRef = useRef<number>(0);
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

  const wasJustExecutedLocally = useCallback((dedupeKey: string, windowMs = 5500): boolean => {
    const key = dedupeKey.toLowerCase();
    const prevTs = recentExecutedKeysRef.current.get(key);
    return typeof prevTs === "number" && Date.now() - prevTs < windowMs;
  }, []);

  const markExecutedLocally = useCallback((dedupeKey: string) => {
    const now = Date.now();
    recentExecutedKeysRef.current.set(dedupeKey.toLowerCase(), now);
    if (recentExecutedKeysRef.current.size > 32) {
      for (const [k, ts] of Array.from(recentExecutedKeysRef.current.entries())) {
        if (now - ts > 10_000) recentExecutedKeysRef.current.delete(k);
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

      // USER-ACTIVITY GATE (fixes BOTH unprompted startup auto-play AND false refusals!):
      // Gemini Live 1 often emits `toolCall` BEFORE `inputTranscription` text arrives,
      // so accept tools whenever EITHER real transcription arrived OR real mic voice energy
      // occurred after connect + 350 ms warm-up!
      const isStopTool = name === "stop_browser" || name === "stop_task";
      const hasTranscript = hasValidUserInstruction(
        lastUserInstructionRef.current.text,
        lastUserInstructionRef.current.ts
      );
      const hasRealMicVoice =
        voicedFramesSinceReadyRef.current >= 2 &&
        Date.now() - sessionReadyAtRef.current >= 350;

      if (!isStopTool && !hasTranscript && !hasRealMicVoice) {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              toolResponse: {
                functionResponses: [
                  {
                    id: callId,
                    name,
                    response: {
                      ok: false,
                      refused: true,
                      error:
                        "REFUSED: Wait silently until the user speaks an instruction.",
                    },
                  },
                ],
              },
            })
          );
        }
        return;
      }

      try {
        if (name === "press_hotkey") {
          const combo = String(args.combo || "").trim();
          const targetWin =
            typeof args.target_window === "string" ? args.target_window.trim() : undefined;

          // HARD PROTECTIVE GUARD: NEVER let `Alt+F4` / `Ctrl+Shift+W` close all tabs, and
          // NEVER let `Ctrl+W` close a tab when the user asked to close a popup/modal/ad!
          const closeCheck = classifyCloseHotkeySafety(
            combo,
            lastUserInstructionRef.current.text
          );
          if (!closeCheck.allowed) {
            if (closeCheck.rerouteToPopupDismiss) {
              callbacksRef.current.onNotify?.("Closing popup visually…");
              const visRes = await fetch("/api/desktop/live/visual-act", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  mode: "click_element",
                  target:
                    "Close (X), No thanks, Dismiss, Skip, or Not now button on the popup modal",
                  windowTitle: contextRef.current.activeWindow?.title,
                }),
              });
              const visData = (await visRes.json().catch(() => ({}))) as {
                ok?: boolean;
                message?: string;
              };
              summaryLabel =
                visData.message ||
                (visData.ok ? "Dismissed popup." : "Could not find popup close button.");
              toolResponse = {
                ok: Boolean(visData.ok),
                reroutedFrom: combo,
                message: summaryLabel,
              };
            } else {
              summaryLabel = closeCheck.reason || `Blocked destructive shortcut ${combo}.`;
              toolResponse = {
                ok: false,
                refused: true,
                error: summaryLabel,
              };
            }
          } else {
            const dedupeKey = `hotkey:${combo}`;
            if (wasJustExecutedLocally(dedupeKey, 900)) {
              shouldNotifyUi = false;
              summaryLabel = `Pressed ${combo}.`;
              toolResponse = { ok: true, message: summaryLabel, deduplicated: true };
            } else {
              markExecutedLocally(dedupeKey);
              const hint = resolveTargetHint(targetWin);
              let res = await osDriveHotkey(combo, hint);
              if (!res?.ok && !res?.aborted_by_user && !res?.emergency_stopped) {
                await new Promise((r) => setTimeout(r, 80));
                res = await osDriveHotkey(combo, hint);
              }
              summaryLabel = res?.ok ? `Pressed ${combo}.` : res?.message || `Failed ${combo}.`;
              toolResponse = { ok: Boolean(res?.ok), combo, message: summaryLabel };
            }
          }
        } else if (name === "focus_window") {
          const title = String(args.title || "").trim();
          const ok = await osFocusWindow({ title });
          summaryLabel = ok ? `Focused ${title}.` : `No open window matching "${title}".`;
          toolResponse = { ok, title, message: summaryLabel };
        } else if (name === "window_control") {
          const action =
            args.action === "maximize" || args.action === "restore"
              ? args.action
              : "minimize";
          const title = typeof args.title === "string" ? args.title.trim() : undefined;
          const dedupeKey = `win:${action}:${(title || "active").toLowerCase()}`;
          if (wasJustExecutedLocally(dedupeKey)) {
            shouldNotifyUi = false;
            summaryLabel = `${action === "minimize" ? "Minimized" : action === "maximize" ? "Maximized" : "Restored"} window.`;
            toolResponse = { ok: true, action, deduplicated: true };
          } else {
            markExecutedLocally(dedupeKey);
            const aw = contextRef.current.activeWindow;
            const res = await osWindowAction({
              action,
              hwnd: title ? undefined : aw?.hwnd,
              title: title || aw?.title,
            });
            summaryLabel = res.ok
              ? `${action === "minimize" ? "Minimized" : action === "maximize" ? "Maximized" : "Restored"} ${res.title || title || "window"}.`
              : `Could not ${action} window.`;
            toolResponse = { ok: res.ok, action, title: res.title || title, message: summaryLabel };
          }
        } else if (name === "paste_text") {
          const text = String(args.text || "");
          const pressEnter = Boolean(args.press_enter);
          const targetWin =
            typeof args.target_window === "string" ? args.target_window.trim() : undefined;
          const dedupeKey = `text:${text.trim().slice(0, 60).toLowerCase()}`;
          if (wasJustExecutedLocally(dedupeKey)) {
            shouldNotifyUi = false;
            summaryLabel = `Already entered text (skipped duplicate).`;
            toolResponse = { ok: true, deduplicated: true, message: summaryLabel };
          } else {
            markExecutedLocally(dedupeKey);
            const hint = resolveTargetHint(targetWin);
            let res = await osDrivePaste(text, {
              ...hint,
              pressEnter,
              restoreClipboard: true,
            });
            if (!res?.ok && !res?.aborted_by_user && !res?.emergency_stopped) {
              await new Promise((r) => setTimeout(r, 80));
              res = await osDrivePaste(text, {
                ...hint,
                pressEnter,
                restoreClipboard: true,
              });
            }
            summaryLabel = res?.ok
              ? `Pasted “${text.slice(0, 36)}”.`
              : res?.message || "Could not paste text.";
            toolResponse = { ok: Boolean(res?.ok), message: summaryLabel };
          }
        } else if (name === "drag_on_screen") {
          const x1 = Number(args.x1 ?? 0);
          const y1 = Number(args.y1 ?? 0);
          const x2 = Number(args.x2 ?? 0);
          const y2 = Number(args.y2 ?? 0);
          const label = typeof args.label === "string" ? args.label : "Drag";
          const hint = resolveTargetHint();
          let res = await osDriveDrag({
            x1,
            y1,
            x2,
            y2,
            normalized: true,
            label,
            ...hint,
          });
          if (!res?.ok && !res?.aborted_by_user && !res?.emergency_stopped) {
            await new Promise((r) => setTimeout(r, 80));
            res = await osDriveDrag({
              x1,
              y1,
              x2,
              y2,
              normalized: true,
              label,
              ...hint,
            });
          }
          summaryLabel = res?.ok ? `Dragged ${label}.` : res?.message || "Drag failed.";
          toolResponse = { ok: Boolean(res?.ok), message: summaryLabel };
        } else if (name === "type_text") {
          const text = String(args.text || "");
          const pressEnter = Boolean(args.press_enter);
          const targetWin =
            typeof args.target_window === "string" ? args.target_window.trim() : undefined;
          const dedupeKey = `text:${text.trim().slice(0, 60).toLowerCase()}`;
          if (wasJustExecutedLocally(dedupeKey)) {
            shouldNotifyUi = false;
            summaryLabel = `Already entered text (skipped duplicate).`;
            toolResponse = { ok: true, deduplicated: true, message: summaryLabel };
          } else {
            markExecutedLocally(dedupeKey);
            const hint = resolveTargetHint(targetWin);
            let res =
              text.length >= 8 || text.includes("\n")
                ? await osDrivePaste(text, { ...hint, pressEnter, restoreClipboard: true })
                : await osDriveType(text, hint);
            if (!res?.ok && !res?.aborted_by_user && !res?.emergency_stopped) {
              await new Promise((r) => setTimeout(r, 80));
              res =
                text.length >= 8 || text.includes("\n")
                  ? await osDrivePaste(text, { ...hint, pressEnter, restoreClipboard: true })
                  : await osDriveType(text, hint);
            }
            if (pressEnter && res?.ok && text.length < 8 && !text.includes("\n")) {
              await new Promise((r) => setTimeout(r, 40));
              await osDriveHotkey("Enter", hint);
            }
            summaryLabel = res?.ok
              ? `Typed “${text.slice(0, 36)}”.`
              : res?.message || "Could not type text.";
            toolResponse = { ok: Boolean(res?.ok), message: summaryLabel };
          }
        } else if (name === "click_box") {
          // FREEFALL ACCURACY RULE + MILLISECOND LIVE SCREEN RADAR:
          // Audio-first `gemini-live-1` often hallucinates rough coordinates (e.g. hitting Chrome's
          // top extension bar when you say "click play"). Whenever a button label is given,
          // ALWAYS resolve through Rico's < 1 ms Live Screen Radar + Anti-Extension-Bar Grounder FIRST!
          const ymin = Number(args.ymin ?? 0);
          const xmin = Number(args.xmin ?? 0);
          const ymax = Number(args.ymax ?? 0);
          const xmax = Number(args.xmax ?? 0);
          const label = String(args.label || "").trim();
          const button =
            args.button === "right" || args.button === "double" ? args.button : "left";
          const text = typeof args.text === "string" ? args.text : undefined;
          const pressEnter = Boolean(args.press_enter);
          burstUntilRef.current = Date.now() + 4000;

          const hasMeaningfulLabel =
            label.length >= 2 && !/^(target|element|button|area|spot|here)$/i.test(label);

          if (hasMeaningfulLabel) {
            const res = await fetch("/api/desktop/live/visual-act", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                mode: "click_element",
                target: label,
                button,
                text,
                pressEnter,
                windowTitle: contextRef.current.activeWindow?.title,
              }),
            });
            const data = (await res.json().catch(() => ({}))) as {
              ok?: boolean;
              clicked?: boolean;
              verifiedChanged?: boolean;
              blockedBySafety?: boolean;
              label?: string;
              message?: string;
            };
            summaryLabel =
              data.message || (data.ok ? `Clicked ${label}.` : `Could not click ${label}.`);
            toolResponse = {
              ok: Boolean(data.ok),
              clicked: Boolean(data.clicked),
              verifiedChanged: Boolean(data.verifiedChanged),
              blockedBySafety: Boolean(data.blockedBySafety),
              label: data.label || label,
              message: summaryLabel,
            };
          } else {
            const cxNorm = Math.max(0, Math.min(1000, (xmin + xmax) / 2));
            const cyNorm = Math.max(0, Math.min(1000, (ymin + ymax) / 2));
            const activeWinTitle = contextRef.current.activeWindow?.title || "";
            const inChrome = /\b(chrome|edge|brave|arc|opera|vivaldi)\b/i.test(
              `${contextRef.current.activeWindow?.process_name || ""} ${activeWinTitle}`
            );
            if (inChrome && cyNorm < 110) {
              summaryLabel = "Skipped top browser toolbar — tell me the exact button name.";
              toolResponse = { ok: false, error: summaryLabel };
            } else {
              const hint = resolveTargetHint();
              const clickRes = await osDriveClick({
                x: cxNorm,
                y: cyNorm,
                normalized: true,
                button,
                click: true,
                label: label || "target",
                ...hint,
              });
              if (clickRes?.ok && text) {
                await new Promise((r) => setTimeout(r, 35));
                await osDrivePaste(text, { ...hint, pressEnter, restoreClipboard: true });
              }
              summaryLabel = clickRes?.ok ? `Clicked ${label || "target"}.` : "Click failed.";
              toolResponse = { ok: Boolean(clickRes?.ok), clicked: Boolean(clickRes?.ok), label };
            }
          }
          pushLatestFrameToWs(true);
        } else if (name === "click_element") {
          const target = String(args.target || "").trim();
          const button =
            args.button === "right" || args.button === "double" ? args.button : "left";
          const text = typeof args.text === "string" ? args.text : undefined;
          const pressEnter = Boolean(args.press_enter);
          callbacksRef.current.onNotify?.(`Locating ${target}…`);
          const res = await fetch("/api/desktop/live/visual-act", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              mode: "click_element",
              target,
              button,
              text,
              pressEnter,
              windowTitle: contextRef.current.activeWindow?.title,
            }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            clicked?: boolean;
            verifiedChanged?: boolean;
            blockedBySafety?: boolean;
            label?: string;
            message?: string;
          };
          summaryLabel = data.message || (data.ok ? `Clicked ${target}.` : `Could not click ${target}.`);
          toolResponse = {
            ok: Boolean(data.ok),
            clicked: Boolean(data.clicked),
            verifiedChanged: Boolean(data.verifiedChanged),
            blockedBySafety: Boolean(data.blockedBySafety),
            label: data.label || target,
            message: summaryLabel,
          };
        } else if (name === "run_visual_task") {
          const goal = String(args.goal || "").trim();
          const dedupeKey = `vtask:${goal.toLowerCase().slice(0, 60)}`;
          if (wasJustExecutedLocally(dedupeKey)) {
            shouldNotifyUi = false;
            summaryLabel = `Already running: ${goal.slice(0, 36)}`;
            toolResponse = { ok: true, deduplicated: true, summary: summaryLabel };
          } else {
            markExecutedLocally(dedupeKey);
            const multi = splitMultiTasks(goal);
            const dual = splitCompoundParallelGoal(goal);
            const isLongGoal = (g: string) =>
              /\b(play|keep\s+playing|keep\s+going|continue|don'?t\s+stop|until|ludo|chess|2048|game|rounds?|turns?|dice|all\s+slides|full\s+presentation|entire\s+deck|create\s+(?:a\s+)?(?:doc|document|report|presentation|deck|design|spreadsheet)|make\s+(?:a\s+)?(?:doc|document|report|presentation|deck|design)|build\s+(?:a\s+)?(?:doc|presentation|deck|report)|end\s+to\s+end|apply\s+to|fill\s+(?:out\s+)?(?:all|the\s+entire)|organize\s+all)\b/i.test(
                g
              );
            const requestedSteps = Number(args.max_steps);
            const resolveSteps = (g: string) =>
              Math.max(
                2,
                Math.min(
                  5000,
                  Number.isFinite(requestedSteps) && requestedSteps > 0
                    ? requestedSteps
                    : isLongGoal(g)
                      ? 2500
                      : 400
                )
              );

            if (multi && multi.screenTasks.length + multi.backgroundTasks.length >= 2) {
              const dispatches: Array<Promise<Response>> = [
                ...multi.backgroundTasks.map((bgGoal) =>
                  fetch("/api/desktop/live/tasks", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      action: "start",
                      kind: "background",
                      goal: bgGoal,
                    }),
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
                      maxSteps: resolveSteps(scGoal),
                      windowTitle: contextRef.current.activeWindow?.title,
                    }),
                  })
                ),
              ];
              await Promise.all(dispatches);
              const totalCount = multi.screenTasks.length + multi.backgroundTasks.length;
              summaryLabel = `Started ${totalCount} tasks (${multi.backgroundTasks.length} parallel, ${multi.screenTasks.length} screen).`;
              toolResponse = {
                ok: true,
                activeTasks: totalCount,
                nonBlocking: true,
                parallel: multi.backgroundTasks.length > 0,
                summary: summaryLabel,
              };
            } else if (dual) {
              const [visRes] = await Promise.all([
                fetch("/api/desktop/live/tasks", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    action: "start",
                    kind: "visual",
                    goal: dual.screenGoal,
                    maxSteps: resolveSteps(dual.screenGoal),
                    windowTitle: contextRef.current.activeWindow?.title,
                  }),
                }),
                fetch("/api/desktop/live/tasks", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    action: "start",
                    kind: "background",
                    goal: dual.backgroundGoal,
                  }),
                }),
              ]);
              const visData = (await visRes.json().catch(() => ({}))) as {
                ok?: boolean;
                task?: { id: string; status: string; title: string };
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
            } else if (contextRef.current.hasActiveScreenTask) {
              const route = classifySteeringVsNewTask(goal, true);
              if (route === "steer") {
                const res = await fetch("/api/desktop/live/tasks", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ action: "steer", instruction: goal }),
                });
                const data = (await res.json().catch(() => ({}))) as { ok?: boolean };
                summaryLabel = `Steered: “${goal}”`;
                toolResponse = { ok: Boolean(data.ok), steered: true, summary: summaryLabel };
              } else if (route === "parallel_bg") {
                const res = await fetch("/api/desktop/live/tasks", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ action: "start", kind: "background", goal }),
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
                  status: "running",
                  activeTasks: data.activeCount ?? 2,
                  nonBlocking: true,
                  parallel: true,
                  summary: summaryLabel,
                };
              } else {
                const res = await fetch("/api/desktop/live/tasks", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    action: "start",
                    kind: "visual",
                    goal,
                    maxSteps: resolveSteps(goal),
                    windowTitle: contextRef.current.activeWindow?.title,
                  }),
                });
                const data = (await res.json().catch(() => ({}))) as {
                  ok?: boolean;
                  task?: { id: string; status: string; title: string };
                  activeCount?: number;
                };
                summaryLabel = `Queued: ${data.task?.title || goal} (${data.activeCount ?? 2} tasks active)`;
                toolResponse = {
                  ok: Boolean(data.ok),
                  taskId: data.task?.id,
                  status: data.task?.status || "queued",
                  activeTasks: data.activeCount ?? 2,
                  nonBlocking: true,
                  summary: summaryLabel,
                };
              }
            } else {
              // NON-BLOCKING dispatch into Rico's Multi-Task Hub (< 10 ms!) so voice stays 100% live!
              const res = await fetch("/api/desktop/live/tasks", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  action: "start",
                  kind: "visual",
                  goal,
                  maxSteps: resolveSteps(goal),
                  windowTitle: contextRef.current.activeWindow?.title,
                }),
              });
              const data = (await res.json().catch(() => ({}))) as {
                ok?: boolean;
                task?: { id: string; status: string; title: string };
                activeCount?: number;
                error?: string;
              };
              summaryLabel =
                data.task?.status === "queued"
                  ? `Queued: ${data.task.title} (${data.activeCount ?? 2} tasks active)`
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
        } else if (name === "run_background_task") {
          const goal = String(args.goal || "").trim();
          const url = typeof args.url === "string" ? args.url.trim() : undefined;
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
            task?: { id: string; status: string; title: string; kind?: string };
            activeCount?: number;
          };
          summaryLabel =
            data.task?.kind === "background_browser"
              ? `Silent browser: ${data.task?.title || goal}`
              : `Running in parallel: ${data.task?.title || goal}`;
          toolResponse = {
            ok: Boolean(data.ok),
            taskId: data.task?.id,
            status: "running",
            activeTasks: data.activeCount ?? 1,
            nonBlocking: true,
            summary: summaryLabel,
          };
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
        } else if (name === "stop_task") {
          stopContinuousScroll();
          const taskId = typeof args.task_id === "string" ? args.task_id.trim() : undefined;
          await fetch("/api/desktop/live/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "stop", taskId }),
          }).catch(() => {});
          summaryLabel = taskId ? "Stopped task." : "Stopped all tasks.";
          toolResponse = { ok: true, summary: summaryLabel };
        } else if (name === "click_at") {
          const label = typeof args.label === "string" ? args.label.trim() : "";
          const button =
            args.button === "right" || args.button === "double" ? args.button : "left";
          // Auto-upgrade labeled click_at calls to our crisp 1280px visual grounder so clicks never miss!
          if (label) {
            callbacksRef.current.onNotify?.(`Locating ${label}…`);
            const res = await fetch("/api/desktop/live/visual-act", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                mode: "click_element",
                target: label,
                button,
                windowTitle: contextRef.current.activeWindow?.title,
              }),
            });
            const data = (await res.json().catch(() => ({}))) as {
              ok?: boolean;
              clicked?: boolean;
              verifiedChanged?: boolean;
              message?: string;
            };
            summaryLabel = data.message || `Clicked ${label}.`;
            toolResponse = {
              ok: Boolean(data.ok),
              clicked: Boolean(data.clicked),
              verifiedChanged: Boolean(data.verifiedChanged),
              message: summaryLabel,
            };
          } else {
            const rawX = Number(args.x ?? 0);
            const rawY = Number(args.y ?? 0);
            const isNormalized = Boolean(args.normalized ?? (rawX <= 1000 && rawY <= 1000));
            const hint = resolveTargetHint();
            const res = await osDriveClick({
              x: rawX,
              y: rawY,
              normalized: isNormalized,
              button,
              click: true,
              ...hint,
            });
            summaryLabel = res?.ok ? `Clicked.` : res?.message || "Click failed.";
            toolResponse = { ok: Boolean(res?.ok), x: rawX, y: rawY, message: summaryLabel };
          }
        } else if (name === "scroll_screen") {
          const dir: "up" | "down" =
            String(args.direction || "down").toLowerCase() === "up" ? "up" : "down";
          const continuous =
            Boolean(args.continuous) ||
            /\b(keep\s+scrolling|scroll\s+continuously|auto\s*scroll|to\s+(?:the\s+)?(?:bottom|top|end)|keep\s+going\s+(?:down|up))\b/i.test(
              lastUserInstructionRef.current.text
            );
          const hint = resolveTargetHint();
          if (continuous) {
            const dedupeKey = `cscroll:${dir}`;
            if (wasJustExecutedLocally(dedupeKey, 1500)) {
              shouldNotifyUi = false;
              summaryLabel = `Scrolling ${dir}…`;
              toolResponse = { ok: true, continuous: true, deduplicated: true, message: summaryLabel };
            } else {
              markExecutedLocally(dedupeKey);
              const fast = /\b(fast|bottom|top|end|all\s+the\s+way)\b/i.test(
                lastUserInstructionRef.current.text
              );
              startContinuousScroll({
                direction: dir,
                fast,
                target: hint,
                onStop: (reason) => callbacksRef.current.onNotify?.(reason),
              });
              summaryLabel = `Scrolling ${dir}… say "stop" anytime.`;
              toolResponse = { ok: true, continuous: true, direction: dir, message: summaryLabel };
            }
          } else {
            stopContinuousScroll();
            const amount = Math.max(120, Math.min(1400, Number(args.amount) || 480));
            const deltaY = dir === "up" ? amount : -amount;
            const dedupeKey = `scroll:${dir}`;
            if (wasJustExecutedLocally(dedupeKey, 900)) {
              shouldNotifyUi = false;
              summaryLabel = `Scrolled ${dir}.`;
              toolResponse = { ok: true, message: summaryLabel, deduplicated: true };
            } else {
              markExecutedLocally(dedupeKey);
              let res = await osDriveScroll(deltaY, hint);
              if (!res?.ok && !res?.aborted_by_user && !res?.emergency_stopped) {
                await new Promise((r) => setTimeout(r, 80));
                res = await osDriveScroll(deltaY, hint);
              }
              summaryLabel = res?.ok ? `Scrolled ${dir}.` : res?.message || "Scroll failed.";
              toolResponse = { ok: Boolean(res?.ok), direction: dir, message: summaryLabel };
            }
          }
        } else if (name === "teach_rico") {
          const instructions = String(args.instructions || "").trim();
          const app =
            typeof args.app === "string" && args.app.trim()
              ? args.app.trim()
              : contextRef.current.activeWindow?.title;
          const title = typeof args.title === "string" ? args.title.trim() : undefined;
          const triggers = Array.isArray(args.triggers)
            ? args.triggers.map((t) => String(t)).filter(Boolean)
            : undefined;
          const res = await fetch("/api/desktop/teach", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "save",
              app,
              title,
              triggers,
              instructions,
              source: "user_taught",
            }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            skill?: { app: string; title: string };
            error?: string;
          };
          summaryLabel = data.ok
            ? `Learned (${data.skill?.app || "Global"}): ${data.skill?.title || instructions.slice(0, 42)}`
            : data.error || "Could not save taught rule.";
          toolResponse = { ok: Boolean(data.ok), summary: summaryLabel };
        } else if (name === "open_app") {
          const app = String(args.app || "").trim();
          const arg = typeof args.arg === "string" ? args.arg.trim() : undefined;
          const dedupeKey = canonicalOpenDedupeKey(app);
          if (wasJustExecutedLocally(dedupeKey)) {
            shouldNotifyUi = false;
            summaryLabel = `Opened ${app}.`;
            toolResponse = { ok: true, message: summaryLabel, deduplicated: true };
          } else if (contextRef.current.hasActiveScreenTask) {
            // NEVER rip focus away from a running foreground screen task! Queue cleanly in TaskHub.
            markExecutedLocally(dedupeKey);
            const res = await fetch("/api/desktop/live/tasks", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "start",
                kind: "visual",
                goal: lastUserInstructionRef.current.text.trim() || `Open ${app}`,
                maxSteps: 400,
              }),
            });
            const data = (await res.json().catch(() => ({}))) as {
              ok?: boolean;
              task?: { id: string; title: string };
            };
            summaryLabel = `Queued: Open ${app} (runs right after current task).`;
            toolResponse = {
              ok: Boolean(data.ok),
              queued: true,
              taskId: data.task?.id,
              message: summaryLabel,
            };
          } else {
            markExecutedLocally(dedupeKey);
            appendTranscript("tool", `Opening ${app}…`);
            const res = await osLaunchApp(app, arg);
            if (res) {
              summaryLabel = res.message || `Opened ${app}.`;
              toolResponse = {
                ok: res.ok,
                app: res.app,
                alreadyOpen: res.already_open,
                message: res.message,
              };
            } else {
              summaryLabel = `Could not reach local OS launcher for ${app}.`;
              toolResponse = { ok: false, error: summaryLabel };
            }
          }
        } else if (name === "run_pc_task") {
          const goal = String(args.goal || "").trim();
          // ONE unified Freefall+Skydive brain for ALL PC/WhatsApp/Canva/desktop tasks!
          const isLong =
            /\b(play|keep\s+playing|keep\s+going|continue|don'?t\s+stop|until|ludo|chess|2048|game|rounds?|turns?|dice|all\s+slides|full\s+presentation|entire\s+deck|create\s+(?:a\s+)?(?:doc|document|report|presentation|deck|design|spreadsheet)|make\s+(?:a\s+)?(?:doc|document|report|presentation|deck|design)|end\s+to\s+end|apply\s+to|fill\s+(?:out\s+)?(?:all|the\s+entire)|organize\s+all)\b/i.test(
              goal
            );
          const res = await fetch("/api/desktop/live/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "start",
              kind: "visual",
              goal,
              maxSteps: isLong ? 2500 : 400,
              windowTitle: contextRef.current.activeWindow?.title,
            }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            task?: { id: string; status: string; title: string; lane?: string };
            activeCount?: number;
          };
          summaryLabel = `Started: ${data.task?.title || goal}`;
          toolResponse = {
            ok: Boolean(data.ok),
            taskId: data.task?.id,
            lane: data.task?.lane,
            status: data.task?.status || "running",
            nonBlocking: true,
            summary: summaryLabel,
          };
        } else if (name === "run_browser_task") {
          const goal = String(args.goal || "").trim();
          const url = typeof args.url === "string" ? args.url : undefined;
          const fullGoal = url ? `Open ${url} and ${goal}` : goal;

          // Safety check: if this is actually a simple tab/hotkey command on the open Chrome
          // profile, execute it directly via OS hotkey instead of spawning Playwright Chrome!
          const localMatch = parseDirectOsActionCommand(goal, {
            activeWindow: contextRef.current.activeWindow,
            openWindows: contextRef.current.openWindows,
            extensionConnected: contextRef.current.extensionConnected,
          });
          if (localMatch && !url && !isMultiStepCompoundGoal(goal)) {
            if (wasJustExecutedLocally(localMatch.dedupeKey)) {
              shouldNotifyUi = false;
              summaryLabel = localMatch.summary;
              toolResponse = { ok: true, summary: summaryLabel, deduplicated: true };
            } else {
              markExecutedLocally(localMatch.dedupeKey);
              const res = await executeDirectOsAction(localMatch, {
                activeWindow: contextRef.current.activeWindow,
                openWindows: contextRef.current.openWindows,
              });
              summaryLabel = res.message;
              toolResponse = { ok: res.ok, summary: res.message };
            }
          } else {
            // Route ALL browser tasks through the ONE Unified TaskHub (full-screen fast for single tasks,
            // parallel Chrome Tab / Background lane when multi-tasking — never trapped in a 5-step cap!)
            const res = await fetch("/api/desktop/live/tasks", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "start",
                kind: "visual",
                goal: fullGoal,
                url,
                maxSteps: 2500,
                windowTitle: contextRef.current.activeWindow?.title,
              }),
            });
            const data = (await res.json().catch(() => ({}))) as {
              ok?: boolean;
              task?: { id: string; status: string; title: string; lane?: string };
              activeCount?: number;
            };
            summaryLabel = `Started: ${data.task?.title || fullGoal}`;
            toolResponse = {
              ok: Boolean(data.ok),
              taskId: data.task?.id,
              lane: data.task?.lane,
              status: data.task?.status || "running",
              nonBlocking: true,
              summary: summaryLabel,
            };
          }
        } else if (name === "open_url") {
          const rawUrl = String(args.url || "").trim();
          const lowerRaw = rawUrl.toLowerCase().replace(/^https?:\/\//i, "").replace(/^www\./i, "");
          const knownMap: Record<string, string> = {
            youtube: "https://www.youtube.com",
            "youtube.com": "https://www.youtube.com",
            gmail: "https://mail.google.com",
            canva: "https://www.canva.com",
            github: "https://github.com",
            google: "https://www.google.com",
          };
          const url =
            knownMap[lowerRaw] ||
            (/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
          const newTab = args.new_tab !== false;
          const dedupeKey = canonicalOpenDedupeKey(url);
          const spokenScope = lastUserInstructionRef.current.text.trim();
          if (spokenScope.length >= 3 && !isUrlRelatedToGoal(url, spokenScope)) {
            shouldNotifyUi = false;
            summaryLabel = `Blocked unrequested URL: ${rawUrl}`;
            toolResponse = {
              ok: false,
              refused: true,
              error: `REFUSED: The user did not ask to open "${url}". Only open sites the user explicitly requested.`,
            };
          } else if (wasJustExecutedLocally(dedupeKey)) {
            shouldNotifyUi = false;
            summaryLabel = `Opened ${rawUrl}.`;
            toolResponse = { ok: true, url, deduplicated: true };
          } else if (
            contextRef.current.hasActiveScreenTask &&
            classifySteeringVsNewTask(spokenScope || url, true) === "parallel_bg"
          ) {
            // Do NOT steal the active window/game on screen! Open lookup URLs silently in parallel!
            markExecutedLocally(dedupeKey);
            const res = await fetch("/api/desktop/live/tasks", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "start",
                kind: "background_browser",
                goal: spokenScope || `Check ${rawUrl}`,
                url,
              }),
            });
            const data = (await res.json().catch(() => ({}))) as {
              ok?: boolean;
              task?: { id: string; title: string };
            };
            summaryLabel = `Silent browser: ${data.task?.title || rawUrl}`;
            toolResponse = {
              ok: Boolean(data.ok),
              taskId: data.task?.id,
              url,
              parallel: true,
              nonBlocking: true,
              summary: summaryLabel,
            };
          } else if (wasJustExecutedLocally("open_url:any_tab", 3500)) {
            // Hard Single-Tab Utterance Guard: NEVER let one spoken request like "open leveldevil game"
            // fire 2-3 rapid `open_url` calls and spawn 3 duplicate tabs!
            shouldNotifyUi = false;
            summaryLabel = `Already opened a tab for ${rawUrl}.`;
            toolResponse = {
              ok: true,
              deduplicated: true,
              url,
              note: "A tab was just opened for this request — wait for it to load instead of opening another tab.",
            };
          } else {
            markExecutedLocally(dedupeKey);
            markExecutedLocally("open_url:any_tab");

            // If Chrome is ALREADY open on a blank "New Tab", reuse that tab directly (Ctrl+L -> paste -> Enter)
            // instead of spawning an extra duplicate tab!
            const openBrowserNow = findOpenBrowserWindow(
              contextRef.current.activeWindow,
              contextRef.current.openWindows
            );
            const isOnBlankNewTab = Boolean(
              openBrowserNow?.title && /\bnew\s+tab\b/i.test(openBrowserNow.title)
            );
            let openedViaOs = false;
            if (isOnBlankNewTab && openBrowserNow) {
              const target: TargetWindowHint = {
                targetHwnd: openBrowserNow.hwnd,
                targetTitle: openBrowserNow.title,
              };
              await osDriveHotkey("Ctrl+L", target);
              await new Promise((r) => setTimeout(r, 60));
              const pasted = await osDrivePaste(url, {
                ...target,
                pressEnter: true,
                restoreClipboard: true,
              });
              if (pasted?.ok) {
                openedViaOs = true;
                summaryLabel = `Opened ${rawUrl} in current tab.`;
                toolResponse = { ok: true, url, reusedBlankTab: true };
              }
            }

            // Primary 100%-reliable instant path for newTab: native OS launcher (`chrome.exe <url>`)
            if (!openedViaOs && newTab && !contextRef.current.extensionConnected) {
              const direct = await osLaunchApp(url);
              if (direct?.ok) {
                openedViaOs = true;
                summaryLabel = direct.message || `Opened ${rawUrl}.`;
                toolResponse = { ok: true, url, method: direct.method };
              }
            }

            if (!openedViaOs && contextRef.current.extensionConnected) {
              const controller = new AbortController();
              const timer = window.setTimeout(() => controller.abort(), 2500);
              try {
                const res = await fetch("/api/desktop/live", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  signal: controller.signal,
                  body: JSON.stringify({ action: "navigate", url }),
                });
                const data = (await res.json()) as {
                  ok?: boolean;
                  session?: { url?: string; title?: string; elementCount?: number };
                };
                if (res.ok && data.ok) {
                  openedViaOs = true;
                  summaryLabel = `Opened ${data.session?.title || rawUrl}.`;
                  toolResponse = {
                    ok: true,
                    url: data.session?.url || url,
                    title: data.session?.title,
                  };
                }
              } catch {
                // Fall through immediately to native OS launcher — never hang!
              } finally {
                window.clearTimeout(timer);
              }
            }

            if (!openedViaOs) {
              const openBrowser = findOpenBrowserWindow(
                contextRef.current.activeWindow,
                contextRef.current.openWindows
              );
              if (!newTab && openBrowser) {
                const target: TargetWindowHint = {
                  targetHwnd: openBrowser.hwnd,
                  targetTitle: openBrowser.title,
                };
                await osDriveHotkey("Ctrl+L", target);
                await new Promise((r) => setTimeout(r, 80));
                await osDriveHotkey("Ctrl+A", target);
                await new Promise((r) => setTimeout(r, 25));
                const pasted = await osDrivePaste(url, {
                  ...target,
                  pressEnter: true,
                  restoreClipboard: true,
                });
                if (!pasted?.ok) {
                  const fallback = await osLaunchApp(url);
                  summaryLabel = fallback?.ok
                    ? fallback.message || `Opened ${rawUrl}.`
                    : `Could not open ${rawUrl}.`;
                  toolResponse = { ok: Boolean(fallback?.ok), url, message: summaryLabel };
                } else {
                  summaryLabel = `Opened ${rawUrl} in your Chrome.`;
                  toolResponse = { ok: true, url, profile: openBrowser.title };
                }
              } else {
                const fallback = await osLaunchApp(url);
                summaryLabel = fallback?.ok
                  ? fallback.message || `Opened ${rawUrl}.`
                  : `Could not open ${rawUrl}.`;
                toolResponse = { ok: Boolean(fallback?.ok), url, message: summaryLabel };
              }
            }
          }
        } else if (name === "stop_browser") {
          stopContinuousScroll();
          summaryLabel = "Stopped.";
          appendTranscript("tool", "Stopped all actions");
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
          toolResponse = { ok: true, status: "stopped" };
        } else if (name === "approve_or_deny_action") {
          const decision = args.decision === "approve" ? "approve" : "deny";
          summaryLabel =
            decision === "approve" ? "Approved paused action" : "Denied paused action";
          appendTranscript("tool", summaryLabel);
          const res = await fetch("/api/desktop/live", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: decision }),
          });
          const data = (await res.json()) as {
            ok?: boolean;
            session?: { lastMessage?: string; status?: string };
          };
          toolResponse = {
            ok: Boolean(data.ok),
            status: data.session?.status,
            summary: data.session?.lastMessage,
          };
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
      // Keep 2.5 FPS burst vision active for 3.5s after every tool call so Rico sees the
      // screen reaction immediately without waiting!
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
    [appendTranscript, markExecutedLocally, pushLatestFrameToWs, resolveTargetHint, wasJustExecutedLocally]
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

    // Track real speech presence AFTER session warmup (never drop silence frames so
    // Gemini Live server VAD always detects end-of-speech accurately!)
    if (rms >= 0.0012 && Date.now() - sessionReadyAtRef.current >= 250) {
      voicedFramesSinceReadyRef.current += 1;
      // The exact instant the user starts speaking, switch live vision into fast burst FPS
      // and push the newest screen frame so Gemini Live ALWAYS sees what's on screen right now!
      if (rms >= 0.012) {
        burstUntilRef.current = Date.now() + 4500;
        pushLatestFrameToWs(false);
      }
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
    voicedFramesSinceReadyRef.current = 0;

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
        "You are Rico, a calm, obedient real-time PC co-pilot watching the user's live Windows screen continuously and operating it simply with mouse & keyboard.",
        "RULE 0 (ABSOLUTE OBEDIENCE): Wait silently until the user explicitly asks you to do something. Never act on your own just because an app or game is on screen. Do ONLY what the user asked.",
        "RULE 1 (ALWAYS LOOK AT THE LIVE SCREEN): You continuously receive fresh live screenshots of the user's screen every second. Look at what is actually on screen RIGHT NOW before acting — NEVER say 'I cannot see your screen'.",
        "RULE 2 (SIMPLE HUMAN MOUSE & KEYBOARD CONTROL — WORKS ON ANY APP WITHOUT APP-SPECIFIC TRAINING):",
        "  - MOUSE: Click anything you see using `click_box({ ymin, xmin, ymax, xmax, label })` (0-1000 scale). Use `drag_on_screen` to move/resize/select. Use `scroll_screen` to scroll up/down (it automatically places the cursor inside the active window and verifies the page moved).",
        "  - KEYBOARD: Click an input box or editor first if nothing is focused, then use `type_text` (short words/keys) or `paste_text` (sentences/paragraphs). Use `press_hotkey` for universal shortcuts (`Ctrl+T` new tab, `Ctrl+W` close tab, `Ctrl+L` address bar, `Ctrl+A` select all, `Ctrl+C`/`Ctrl+V`/`Ctrl+Z`, `Alt+Left` back, `Ctrl+R` reload, `Enter`, `Escape`, `PageDown`, `PageUp`, `Space`).",
        "  - VERIFY & ADAPT: If a tool reports it didn't work, immediately look at the screen and try a different mouse or keyboard approach — never claim success when nothing happened!",
        "RULE 3 (SINGLE ACTION vs FULL END-TO-END TASK — ZERO DUPLICATE TABS!):",
        "  - Single quick action ('scroll down', 'click Play', 'click Sign In', 'open new tab', 'open youtube', 'open leveldevil game', 'minimize chrome', 'pause'): call the direct tool ONCE (`click_box` with exact visible label like 'Play', `scroll_screen`, `press_hotkey`, `open_url`, `open_app`, `window_control`). For 'open <game/site>' call `open_url` ONCE with ONE best URL (e.g. 'https://poki.com/en/g/level-devil' or Google search) — NEVER open multiple tabs or also call `run_visual_task` just to open a page!",
        "  - ANY multi-step, creation, or long task ('open canva and create a doc', 'make a presentation', 'play Ludo', 'write an email', 'fill out this form'): call `run_visual_task({ goal: '<FULL VERBATIM USER REQUEST>' })` IMMEDIATELY so Rico keeps going end-to-end until 100% finished (even if it takes an hour)! Never stop after just calling `open_url`.",
        "RULE 4 (REAL PARALLEL MULTI-TASKING): `run_visual_task` and `run_background_task` are NON-BLOCKING. When the user asks for two things at once, or asks a question/lookup while a screen task is running, call `run_background_task` in parallel right alongside `run_visual_task` — or `steer_task` if adjusting the active screen task.",
        "RULE 5 (POPUPS vs TABS): Close popups/modals/ads by clicking their visible X/Dismiss/No thanks button via `click_box` (or `Escape`) — NEVER press `Ctrl+W` or `Alt+F4` on popups.",
        "RULE 6 (TEACHING): If the user says 'Remember...' or 'Teach Rico...', call `teach_rico({ app, title, instructions })`. Keep spoken/text replies ultra-short (1-5 words max).",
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
                    name: "press_hotkey",
                    description:
                      "Press an OS/browser keyboard shortcut directly in the user's currently active window or open Chrome profile (e.g. 'Ctrl+T' for new tab, 'Ctrl+W' close tab, 'Ctrl+Shift+T' reopen tab, 'Ctrl+L' address bar, 'Alt+Left' back, 'Ctrl+R' reload, 'Ctrl+C', 'Ctrl+V', 'Enter').",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        combo: {
                          type: "STRING",
                          description: "Shortcut combo like 'Ctrl+T', 'Ctrl+W', 'Alt+Left', 'Enter'.",
                        },
                        target_window: {
                          type: "STRING",
                          description: "Optional window title/process hint to focus first (e.g. 'Chrome').",
                        },
                      },
                      required: ["combo"],
                    },
                  },
                  {
                    name: "window_control",
                    description:
                      "Instantly minimize, maximize, or restore the active desktop window or a named window via native Windows API (takes 2 ms, NEVER moves the mouse or misses the titlebar icon!).",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        action: {
                          type: "STRING",
                          enum: ["minimize", "maximize", "restore"],
                          description: "Window state change to perform.",
                        },
                        title: {
                          type: "STRING",
                          description: "Optional window title or app name (omit for currently active window).",
                        },
                      },
                      required: ["action"],
                    },
                  },
                  {
                    name: "focus_window",
                    description: "Focus an already-open desktop window by title or app name without launching a duplicate.",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        title: {
                          type: "STRING",
                          description: "Partial window title or app name (e.g. 'Chrome', 'WhatsApp', 'VS Code').",
                        },
                      },
                      required: ["title"],
                    },
                  },
                  {
                    name: "paste_text",
                    description:
                      "Instant ~15 ms clipboard paste (Ctrl+V) of paragraphs, bullet lists, or multi-word text into the active focused input/editor without slow key-by-key typing.",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        text: { type: "STRING", description: "Text to paste instantaneously." },
                        press_enter: {
                          type: "BOOLEAN",
                          description: "Optional: press Enter right after pasting.",
                        },
                        target_window: {
                          type: "STRING",
                          description: "Optional window title to focus first.",
                        },
                      },
                      required: ["text"],
                    },
                  },
                  {
                    name: "drag_on_screen",
                    description:
                      "Drag on screen from normalized (x1, y1) to (x2, y2) in 0..1000 scale (e.g. moving/resizing elements on a Canva slide or selecting a region).",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        x1: { type: "NUMBER", description: "Start X (0..1000)." },
                        y1: { type: "NUMBER", description: "Start Y (0..1000)." },
                        x2: { type: "NUMBER", description: "End X (0..1000)." },
                        y2: { type: "NUMBER", description: "End Y (0..1000)." },
                        label: { type: "STRING", description: "Short description of drag action." },
                      },
                      required: ["x1", "y1", "x2", "y2"],
                    },
                  },
                  {
                    name: "type_text",
                    description: "Type short text (or auto-paste long text) directly into the currently focused window.",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        text: { type: "STRING", description: "Text to type." },
                        press_enter: {
                          type: "BOOLEAN",
                          description: "Whether to press Enter right after typing.",
                        },
                        target_window: {
                          type: "STRING",
                          description: "Optional window title to focus first.",
                        },
                      },
                      required: ["text"],
                    },
                  },
                  {
                    name: "click_box",
                    description:
                      "Click, double-click, or right-click ANY visible button, input, link, tab, icon, or popup X you see on the live screen using its tight 0-1000 bounding box [ymin, xmin, ymax, xmax]. Automatically verifies the screen changed and retries with high-res zoom if needed!",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        ymin: { type: "NUMBER", description: "Top edge (0-1000)." },
                        xmin: { type: "NUMBER", description: "Left edge (0-1000)." },
                        ymax: { type: "NUMBER", description: "Bottom edge (0-1000)." },
                        xmax: { type: "NUMBER", description: "Right edge (0-1000)." },
                        label: { type: "STRING", description: "Visible label/name of the button." },
                        button: { type: "STRING", enum: ["left", "right", "double"] },
                        text: { type: "STRING", description: "Optional text to paste after clicking." },
                        press_enter: { type: "BOOLEAN", description: "Optional: press Enter after pasting." },
                      },
                      required: ["ymin", "xmin", "ymax", "xmax", "label"],
                    },
                  },
                  {
                    name: "run_visual_task",
                    description:
                      "NON-BLOCKING: Starts (or queues) a long-horizon closed-loop visual task directly on the user's open app/browser (e.g. 'play Ludo continuously until game over', 'create full 10-slide presentation from scratch and export PDF', 'fill out entire application form'). Supports 1,000–2,000 steps with rolling checkpoints, self-healing recovery, automatic turn-waiting, and strict completion verification!",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        goal: {
                          type: "STRING",
                          description: "Exact visual creation, editing, workflow, or continuous gameplay goal.",
                        },
                        max_steps: {
                          type: "NUMBER",
                          description: "Max visual steps (default 1000 for long/game/end-to-end tasks, 150 for standard tasks, up to 2000).",
                        },
                      },
                      required: ["goal"],
                    },
                  },
                  {
                    name: "run_background_task",
                    description:
                      "NON-BLOCKING PARALLEL WORKER: Runs a research, drafting, or silent RICO-Browser web lookup task in the background AT THE EXACT SAME TIME while a foreground visual task runs on screen. Output is saved to Shared Working Memory so screen tasks can paste it immediately!",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        goal: {
                          type: "STRING",
                          description: "Background research, writing, or live webpage lookup task to run concurrently.",
                        },
                        url: {
                          type: "STRING",
                          description: "Optional URL to open silently in background RICO-Browser without touching the user's mouse.",
                        },
                      },
                      required: ["goal"],
                    },
                  },
                  {
                    name: "steer_task",
                    description:
                      "Send a live mid-flight adjustment to the currently running screen task without restarting it (e.g. 'use dark blue background', 'make the font Poppins instead').",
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
                    name: "stop_task",
                    description: "Stop a specific running/queued task by task_id, or omit task_id to stop all tasks.",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        task_id: { type: "STRING" },
                      },
                    },
                  },
                  {
                    name: "scroll_screen",
                    description:
                      "Scroll up or down in the active window. Set `continuous: true` whenever the user says 'keep scrolling', 'scroll continuously', or 'scroll to the bottom/top' so Rico keeps scrolling smoothly until they say 'stop' or reach the end!",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        direction: { type: "STRING", enum: ["up", "down"] },
                        amount: { type: "NUMBER", description: "Scroll magnitude (default 480)." },
                        continuous: {
                          type: "BOOLEAN",
                          description: "Set true to keep scrolling continuously until the user says stop or reaches bottom/top.",
                        },
                      },
                      required: ["direction"],
                    },
                  },
                  {
                    name: "open_app",
                    description:
                      "Launch or focus any native desktop app or folder on the user's PC immediately (e.g. 'chrome', 'whatsapp', 'excel', 'vscode', 'notepad', 'downloads', 'opencode', 'figma', 'slack', 'explorer').",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        app: {
                          type: "STRING",
                          description: "App or folder name to open (e.g. 'chrome', 'whatsapp', 'notepad').",
                        },
                        arg: {
                          type: "STRING",
                          description: "Optional URL or file argument.",
                        },
                      },
                      required: ["app"],
                    },
                  },
                  {
                    name: "open_url",
                    description:
                      "Open a website URL directly inside the user's already-open Chrome profile (for single-step 'open X' only — use `run_visual_task` if there are follow-up steps after opening!).",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        url: { type: "STRING", description: "Website URL to open." },
                        new_tab: { type: "BOOLEAN", description: "Open in a new tab (default true)." },
                      },
                      required: ["url"],
                    },
                  },
                  {
                    name: "teach_rico",
                    description:
                      "Permanently save a rule, preference, or step-by-step workflow taught by the user (e.g. 'For Canva, always press T to add text', 'Whenever I say create a doc, open Canva Docs and format headings').",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        app: {
                          type: "STRING",
                          description: "Target app or site (e.g. 'Canva', 'WhatsApp', 'Gmail', 'Global').",
                        },
                        title: {
                          type: "STRING",
                          description: "Short name for this taught workflow or rule.",
                        },
                        instructions: {
                          type: "STRING",
                          description: "Exact instructions or steps Rico should follow from now on.",
                        },
                      },
                      required: ["instructions"],
                    },
                  },
                  {
                    name: "stop_browser",
                    description: "Immediately stop all running browser actions (Esc Esc).",
                  },
                  {
                    name: "approve_or_deny_action",
                    description:
                      "Only call when the user explicitly confirms allowing or denying a paused payment/sensitive action.",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        decision: {
                          type: "STRING",
                          enum: ["approve", "deny"],
                        },
                      },
                      required: ["decision"],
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
            voicedFramesSinceReadyRef.current = 0;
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
                callbacksRef.current.onToolExecuted?.("Stopped scrolling.", "stop_task");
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
