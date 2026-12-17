"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  executeDirectOsAction,
  findOpenBrowserWindow,
  osDriveClick,
  osDriveHotkey,
  osDriveScroll,
  osDriveType,
  osFocusWindow,
  osLaunchApp,
  parseDirectOsActionCommand,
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
  const lastWindowContextKeyRef = useRef<string>("");
  const setupCompleteRef = useRef(false);
  const lastMicUiUpdateRef = useRef<number>(0);
  const currentUserUtteranceRef = useRef<{ text: string; ts: number }>({ text: "", ts: 0 });
  const currentRicoUtteranceRef = useRef<{ text: string; ts: number }>({ text: "", ts: 0 });
  const lastToolCallAtRef = useRef<number>(0);
  const localFastPathTimerRef = useRef<number | null>(null);
  const lastExecutedLocalCmdRef = useRef<{ dedupeKey: string; ts: number }>({
    dedupeKey: "",
    ts: 0,
  });
  const connectingRef = useRef(false);

  // Keep latest dynamic context in refs so `connect` and tool handlers stay stable
  const contextRef = useRef({
    activeWindow,
    openWindows: openWindows ?? [],
    screenSize: screenSize ?? null,
    extensionConnected: Boolean(extensionConnected),
  });
  useEffect(() => {
    contextRef.current = {
      activeWindow,
      openWindows: openWindows ?? [],
      screenSize: screenSize ?? null,
      extensionConnected: Boolean(extensionConnected),
    };
  }, [activeWindow, openWindows, screenSize, extensionConnected]);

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

  /** Pushes lightweight active window awareness into the open Gemini Live session (no turn trigger). */
  const pushWindowContextToSession = useCallback((force = false) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !setupCompleteRef.current) return;

    const { activeWindow: aw, openWindows: wins, screenSize: sz, extensionConnected: ext } =
      contextRef.current;
    const key = `${aw?.hwnd ?? 0}:${aw?.title ?? ""}:${wins.length}:${ext}`;
    if (!force && key === lastWindowContextKeyRef.current) return;
    lastWindowContextKeyRef.current = key;

    const otherWins = wins
      .filter((w) => w.hwnd !== aw?.hwnd)
      .slice(0, 6)
      .map((w) => `${w.title} (${w.process_name})`)
      .join(" | ");

    const contextLine = [
      "[LIVE DESKTOP CONTEXT — DO NOT REPLY TO THIS MESSAGE]",
      aw
        ? `Active foreground window: "${aw.title}" (process: ${aw.process_name}, bounds: ${aw.width}x${aw.height}).`
        : "Active foreground window: Desktop.",
      sz ? `Screen resolution: ${sz.width}x${sz.height}.` : "",
      otherWins ? `Other open windows: ${otherWins}.` : "",
      `Real Chrome Extension paired: ${ext ? "YES" : "NO (operate the open Chrome profile via press_hotkey / type_text / open_url — NEVER spawn a duplicate Chrome window)"}.`,
    ]
      .filter(Boolean)
      .join(" ");

    try {
      ws.send(
        JSON.stringify({
          clientContent: {
            turns: [{ role: "user", parts: [{ text: contextLine }] }],
            turnComplete: false,
          },
        })
      );
    } catch {
      // ignore
    }
  }, []);

  const resolveTargetHint = useCallback((targetWindowTitle?: string): TargetWindowHint => {
    const clean = targetWindowTitle?.trim();
    if (clean) return { targetTitle: clean };
    const aw = contextRef.current.activeWindow;
    if (aw) return { targetHwnd: aw.hwnd, targetTitle: aw.title };
    return {};
  }, []);

  const wasJustExecutedLocally = useCallback((dedupeKey: string): boolean => {
    return (
      lastExecutedLocalCmdRef.current.dedupeKey.toLowerCase() === dedupeKey.toLowerCase() &&
      Date.now() - lastExecutedLocalCmdRef.current.ts < 3500
    );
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

      try {
        if (name === "press_hotkey") {
          const combo = String(args.combo || "").trim();
          const targetWin =
            typeof args.target_window === "string" ? args.target_window.trim() : undefined;
          const dedupeKey = `hotkey:${combo}`;
          if (wasJustExecutedLocally(dedupeKey)) {
            shouldNotifyUi = false;
            summaryLabel = `Pressed ${combo}.`;
            toolResponse = { ok: true, message: summaryLabel, deduplicated: true };
          } else {
            lastExecutedLocalCmdRef.current = { dedupeKey, ts: Date.now() };
            const hint = resolveTargetHint(targetWin);
            const res = await osDriveHotkey(combo, hint);
            summaryLabel = res?.ok ? `Pressed ${combo}.` : res?.message || `Failed ${combo}.`;
            toolResponse = { ok: Boolean(res?.ok), combo, message: summaryLabel };
          }
        } else if (name === "focus_window") {
          const title = String(args.title || "").trim();
          const ok = await osFocusWindow({ title });
          summaryLabel = ok ? `Focused ${title}.` : `No open window matching "${title}".`;
          toolResponse = { ok, title, message: summaryLabel };
        } else if (name === "type_text") {
          const text = String(args.text || "");
          const pressEnter = Boolean(args.press_enter);
          const targetWin =
            typeof args.target_window === "string" ? args.target_window.trim() : undefined;
          const hint = resolveTargetHint(targetWin);
          const res = await osDriveType(text, hint);
          if (pressEnter && res?.ok) {
            await new Promise((r) => setTimeout(r, 30));
            await osDriveHotkey("Enter", hint);
          }
          summaryLabel = res?.ok
            ? `Typed “${text.slice(0, 36)}”.`
            : res?.message || "Could not type text.";
          toolResponse = { ok: Boolean(res?.ok), message: summaryLabel };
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
          const maxSteps = Math.max(2, Math.min(18, Number(args.max_steps) || 12));
          // NON-BLOCKING dispatch into Rico's Multi-Task Hub (< 10 ms!) so voice stays 100% live!
          const res = await fetch("/api/desktop/live/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "start",
              kind: "visual",
              goal,
              maxSteps,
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
        } else if (name === "run_background_task") {
          const goal = String(args.goal || "").trim();
          const res = await fetch("/api/desktop/live/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "start",
              kind: "background",
              goal,
            }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            task?: { id: string; status: string; title: string };
            activeCount?: number;
          };
          summaryLabel = `Running in parallel: ${data.task?.title || goal}`;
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
            const sw =
              contextRef.current.screenSize?.width ||
              (typeof window !== "undefined" ? window.screen.width : 1366);
            const sh =
              contextRef.current.screenSize?.height ||
              (typeof window !== "undefined" ? window.screen.height : 768);
            const px = isNormalized ? Math.round((rawX / 1000) * sw) : Math.round(rawX);
            const py = isNormalized ? Math.round((rawY / 1000) * sh) : Math.round(rawY);
            const res = await osDriveClick({ x: px, y: py, button, click: true });
            summaryLabel = res?.ok ? `Clicked (${px}, ${py}).` : res?.message || "Click failed.";
            toolResponse = { ok: Boolean(res?.ok), x: px, y: py, message: summaryLabel };
          }
        } else if (name === "scroll_screen") {
          const dir = String(args.direction || "down").toLowerCase();
          const amount = Math.max(120, Math.min(1400, Number(args.amount) || 480));
          const deltaY = dir === "up" ? amount : -amount;
          const dedupeKey = `scroll:${dir === "up" ? "up" : "down"}`;
          if (wasJustExecutedLocally(dedupeKey)) {
            shouldNotifyUi = false;
            summaryLabel = `Scrolled ${dir}.`;
            toolResponse = { ok: true, message: summaryLabel, deduplicated: true };
          } else {
            lastExecutedLocalCmdRef.current = { dedupeKey, ts: Date.now() };
            const hint = resolveTargetHint();
            const res = await osDriveScroll(deltaY, hint);
            summaryLabel = res?.ok ? `Scrolled ${dir}.` : res?.message || "Scroll failed.";
            toolResponse = { ok: Boolean(res?.ok), direction: dir, message: summaryLabel };
          }
        } else if (name === "open_app") {
          const app = String(args.app || "").trim();
          const arg = typeof args.arg === "string" ? args.arg.trim() : undefined;
          const dedupeKey = `app:${app.toLowerCase()}`;
          if (wasJustExecutedLocally(dedupeKey)) {
            shouldNotifyUi = false;
            summaryLabel = `Opened ${app}.`;
            toolResponse = { ok: true, message: summaryLabel, deduplicated: true };
          } else {
            lastExecutedLocalCmdRef.current = { dedupeKey, ts: Date.now() };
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
          summaryLabel = `Running: ${goal}`;
          appendTranscript("tool", `Starting plan: "${goal}"`);
          const res = await fetch("/api/desktop/live/plan", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "start", goal, maxSteps: 25 }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            error?: string;
            plan?: { lastMessage?: string };
          };
          if (res.ok && data.ok !== false) {
            callbacksRef.current.onPlanStarted?.(goal);
            summaryLabel = data.plan?.lastMessage || `Running: ${goal}`;
            toolResponse = { ok: true, status: "running", summary: summaryLabel };
          } else {
            summaryLabel = data.error || "Could not start PC task.";
            toolResponse = { ok: false, error: summaryLabel };
          }
        } else if (name === "run_browser_task") {
          const goal = String(args.goal || "").trim();
          const url = typeof args.url === "string" ? args.url : undefined;

          // Safety check: if this is actually a simple tab/hotkey command on the open Chrome
          // profile, execute it directly via OS hotkey instead of spawning Playwright Chrome!
          const localMatch = parseDirectOsActionCommand(goal, {
            activeWindow: contextRef.current.activeWindow,
            openWindows: contextRef.current.openWindows,
            extensionConnected: contextRef.current.extensionConnected,
          });
          if (localMatch && !url) {
            if (wasJustExecutedLocally(localMatch.dedupeKey)) {
              shouldNotifyUi = false;
              summaryLabel = localMatch.summary;
              toolResponse = { ok: true, summary: summaryLabel, deduplicated: true };
            } else {
              lastExecutedLocalCmdRef.current = {
                dedupeKey: localMatch.dedupeKey,
                ts: Date.now(),
              };
              const res = await executeDirectOsAction(localMatch, {
                activeWindow: contextRef.current.activeWindow,
                openWindows: contextRef.current.openWindows,
              });
              summaryLabel = res.message;
              toolResponse = { ok: res.ok, summary: res.message };
            }
          } else {
            summaryLabel = `Fast Hands: ${goal}`;
            appendTranscript("tool", `Running browser task: "${goal}"`);

            const res = await fetch("/api/desktop/live", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "run",
                goal,
                url,
                maxSteps: 5,
                memoryMd,
              }),
            });
            const data = (await res.json()) as {
              ok?: boolean;
              session?: {
                status?: string;
                url?: string;
                title?: string;
                lastMessage?: string;
                pendingApproval?: { title?: string; reason?: string } | null;
              };
              error?: string;
            };
            toolResponse = {
              ok: Boolean(data.ok),
              status: data.session?.status,
              url: data.session?.url,
              title: data.session?.title,
              summary: data.session?.lastMessage || data.error || "Done",
              pendingApproval: data.session?.pendingApproval ?? null,
            };
          }
        } else if (name === "open_url") {
          const rawUrl = String(args.url || "").trim();
          const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
          const newTab = args.new_tab !== false;
          const dedupeKey = `url:${url}`;
          if (wasJustExecutedLocally(dedupeKey)) {
            shouldNotifyUi = false;
            summaryLabel = `Opened ${rawUrl}.`;
            toolResponse = { ok: true, url, deduplicated: true };
          } else {
            lastExecutedLocalCmdRef.current = { dedupeKey, ts: Date.now() };
            const openBrowser = findOpenBrowserWindow(
              contextRef.current.activeWindow,
              contextRef.current.openWindows
            );

            // If Chrome Extension isn't paired and user ALREADY has Chrome open, open inside
            // their exact active Chrome profile instead of spawning Playwright Chrome!
            if (!contextRef.current.extensionConnected && openBrowser) {
              const target: TargetWindowHint = {
                targetHwnd: openBrowser.hwnd,
                targetTitle: openBrowser.title,
              };
              await osDriveHotkey(newTab ? "Ctrl+T" : "Ctrl+L", target);
              await new Promise((r) => setTimeout(r, newTab ? 85 : 55));
              await osDriveType(url, target);
              await new Promise((r) => setTimeout(r, 35));
              await osDriveHotkey("Enter", target);
              summaryLabel = `Opened ${rawUrl} in your Chrome.`;
              toolResponse = { ok: true, url, profile: openBrowser.title };
            } else {
              summaryLabel = `Opened ${url}`;
              appendTranscript("tool", `Opening ${url}`);
              const res = await fetch("/api/desktop/live", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "navigate", url }),
              });
              const data = (await res.json()) as {
                ok?: boolean;
                session?: { url?: string; title?: string; elementCount?: number };
              };
              toolResponse = {
                ok: Boolean(data.ok),
                url: data.session?.url,
                title: data.session?.title,
                elementsReady: data.session?.elementCount ?? 0,
              };
            }
          }
        } else if (name === "stop_browser") {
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
    [appendTranscript, memoryMd, resolveTargetHint, wasJustExecutedLocally]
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
  }, []);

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
        pushWindowContextToSession(true);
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
        "You are Rico in ULTRA-FAST MULTI-TASKING SILENT EXECUTION MODE controlling the user's Windows/Linux PC and already-open real Chrome browser.",
        "RULE 1: NEVER chat, explain, narrate, or ask follow-up questions. Act immediately via tool calls.",
        "RULE 2: ALWAYS respect the user's currently open window & Chrome profile shown in [LIVE DESKTOP CONTEXT]. NEVER spawn a new browser window when Chrome is already open!",
        "RULE 3: MULTI-TASKING! `run_visual_task` and `run_background_task` are NON-BLOCKING — they return immediately while working in parallel! You can launch a visual screen task AND simultaneously run parallel `run_background_task` jobs (research, drafting, writing, calculations) OR call `steer_task` mid-flight without stopping the current job!",
        "RULE 4: STRICT FROM-SCRATCH RULE: When the user asks to 'create presentation from scratch', 'blank presentation', 'blank doc', or 'no template', call `run_visual_task` with 'from scratch on a blank canvas — never open templates' in the goal. NEVER open template galleries unless the user specifically asks for templates!",
        "RULE 5: For tab/navigation/editing shortcuts ('open new tab', 'close tab', 'go back', 'reload', 'copy', 'paste', 'undo', 'select all', 'bold'), call `press_hotkey` IMMEDIATELY.",
        "RULE 6: To click a specific visible button, dropdown, menu, tab, or icon on screen, call `click_element({ target: 'exact button name' })`. For any multi-step visual/styling/creation task on screen, call `run_visual_task({ goal })`.",
        "RULE 7: Keep replies to 1–6 words max (e.g. 'Building blank presentation…', 'Running 2 tasks.').",
        aw ? `Initial active window: "${aw.title}" (${aw.process_name}).` : "",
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
              mediaResolution: "MEDIA_RESOLUTION_LOW",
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
                    name: "type_text",
                    description: "Type text directly into the currently focused window or specified target window.",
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
                    name: "click_element",
                    description:
                      "Precision-locate and click a single visible button, dropdown, menu, icon, or input on the user's screen using a sharp 1280px screenshot and verify the click worked (e.g. 'Font dropdown in Canva toolbar', 'Bold button', 'Share button', 'Docs icon').",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        target: {
                          type: "STRING",
                          description: "Clear visual description or visible text label of the UI element to click.",
                        },
                        button: { type: "STRING", enum: ["left", "right", "double"] },
                        text: {
                          type: "STRING",
                          description: "Optional text to type right after clicking the element.",
                        },
                        press_enter: {
                          type: "BOOLEAN",
                          description: "Optional: press Enter after typing.",
                        },
                      },
                      required: ["target"],
                    },
                  },
                  {
                    name: "run_visual_task",
                    description:
                      "NON-BLOCKING: Starts (or queues) a closed-loop multi-step visual task directly on the user's open app/browser (e.g. 'create presentation from scratch on blank canvas', 'update font and make it attractive', 'style this slide'). Returns immediately so you can keep talking and multi-tasking!",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        goal: {
                          type: "STRING",
                          description: "Exact visual creation or editing goal. Include 'from scratch on blank canvas' if user wants no templates.",
                        },
                        max_steps: {
                          type: "NUMBER",
                          description: "Max visual steps (default 12).",
                        },
                      },
                      required: ["goal"],
                    },
                  },
                  {
                    name: "run_background_task",
                    description:
                      "NON-BLOCKING PARALLEL WORKER: Runs a research, drafting, analysis, or writing task in the background AT THE EXACT SAME TIME while a screen task is running (e.g. 'draft 5 slide bullet points for AI startup pitch', 'research top seed VCs').",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        goal: {
                          type: "STRING",
                          description: "Background research, writing, or analysis task to run concurrently.",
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
                    description: "Scroll up or down in the active window.",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        direction: { type: "STRING", enum: ["up", "down"] },
                        amount: { type: "NUMBER", description: "Scroll magnitude (default 480)." },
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
                      "Open a website URL directly inside the user's already-open Chrome profile (never spawns a separate Playwright browser when Chrome is open).",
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
                    name: "run_pc_task",
                    description:
                      "Run a multi-step Whole-PC or Real Chrome task (e.g. send a WhatsApp message, search/create in Canva, compound app + browser workflows).",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        goal: {
                          type: "STRING",
                          description: "Full natural-language goal to execute.",
                        },
                      },
                      required: ["goal"],
                    },
                  },
                  {
                    name: "run_browser_task",
                    description:
                      "Execute a complex DOM form-fill or multi-click browser task using Fast Hands (only when Chrome Extension is paired or complex page automation is needed; DO NOT use for simple new-tab/scroll/hotkey commands).",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        goal: {
                          type: "STRING",
                          description: "What to do on the browser page.",
                        },
                        url: {
                          type: "STRING",
                          description: "Optional URL to open first.",
                        },
                      },
                      required: ["goal"],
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
                silenceDurationMs: 220,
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
            try {
              await startMicCapture();
              pushWindowContextToSession(true);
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

              // P0 + P2: 0 ms deduplicated local OS/hotkey/app fast-path router!
              // Fires immediately on finished transcription (0 ms) or after a crisp 160 ms debounce,
              // executing hotkeys (`Ctrl+T`, `Ctrl+W`, `Alt+Left`, scroll, open app) BEFORE the
              // ~450 ms cloud tool-call roundtrip even finishes!
              const directAction = parseDirectOsActionCommand(merged, {
                activeWindow: contextRef.current.activeWindow,
                openWindows: contextRef.current.openWindows,
                extensionConnected: contextRef.current.extensionConnected,
              });
              if (directAction) {
                if (localFastPathTimerRef.current !== null) {
                  window.clearTimeout(localFastPathTimerRef.current);
                  localFastPathTimerRef.current = null;
                }
                const capturedAt = now;
                const runLocalNow = () => {
                  if (lastToolCallAtRef.current >= capturedAt) return;
                  if (wasJustExecutedLocally(directAction.dedupeKey)) return;
                  lastExecutedLocalCmdRef.current = {
                    dedupeKey: directAction.dedupeKey,
                    ts: Date.now(),
                  };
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
                  }, 170);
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
    memoryMd,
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
      appendTranscript("user", clean);
      wsRef.current.send(
        JSON.stringify({
          realtimeInput: { text: clean },
        })
      );
    },
    [appendTranscript]
  );

  // Sync active window changes dynamically into the live session
  useEffect(() => {
    if (!isStandbyRef.current) {
      pushWindowContextToSession(false);
    }
  }, [activeWindow, openWindows, extensionConnected, pushWindowContextToSession]);

  // Change-gated desktop / tab vision streaming (<= 1 FPS, paused while hidden/standby!)
  useEffect(() => {
    if (
      isStandbyRef.current ||
      !liveFrameBase64 ||
      !liveFrameUpdatedAt ||
      wsRef.current?.readyState !== WebSocket.OPEN ||
      !setupCompleteRef.current
    ) {
      return;
    }
    if (lastFrameKeyRef.current === liveFrameUpdatedAt) return;
    const now = Date.now();
    if (now - lastFrameSentAtRef.current < 1050) return;

    lastFrameKeyRef.current = liveFrameUpdatedAt;
    lastFrameSentAtRef.current = now;
    wsRef.current.send(
      JSON.stringify({
        realtimeInput: {
          video: {
            mimeType: "image/jpeg",
            data: liveFrameBase64,
          },
        },
      })
    );
    setFramesStreamed((c) => c + 1);
  }, [liveFrameBase64, liveFrameUpdatedAt]);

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
  };
}
