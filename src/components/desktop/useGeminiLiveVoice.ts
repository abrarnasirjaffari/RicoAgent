"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  osLaunchApp,
  parseDirectOsAppCommand,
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
  /** Optional latest JPEG base64 frame from Live Control Eyes (change-gated <= 1 FPS). */
  liveFrameBase64?: string | null;
  liveFrameUpdatedAt?: number | null;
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

/** Downsamples Float32 mic audio (typically 48 kHz) to 16 kHz mono Int16 PCMLE. */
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

/**
 * Real-time Gemini Live 1 (`gemini-live-1`) Voice + Change-Gated Tab Vision hook.
 *
 * Ported from Freefall's `gemini_live.py` + Google's Dec 2026 Live API spec:
 * - Short-lived ephemeral token minted server-side (API key never touches browser)
 * - 16 kHz PCM16LE mic streaming + 24 kHz PCM16LE playback with instant barge-in flush
 * - Change-gated Live Control Eyes video frames (<= 1 FPS, MEDIA_RESOLUTION_LOW)
 * - `contextWindowCompression` (survives >2 min audio+video) + `sessionResumption` (survives >10 min)
 * - Parallel tool calling straight into Rico's Fast Hands (`/api/desktop/live`)
 */
export function useGeminiLiveVoice(opts: UseGeminiLiveVoiceOptions) {
  const {
    memoryMd,
    soulMd,
    liveFrameBase64,
    liveFrameUpdatedAt,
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
  const micProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const micZeroGainRef = useRef<GainNode | null>(null);
  const playCtxRef = useRef<AudioContext | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const isMutedRef = useRef(false);
  const speakRepliesRef = useRef(false);
  const resumptionHandleRef = useRef<string | null>(null);
  const lastFrameSentAtRef = useRef<number>(0);
  const lastFrameKeyRef = useRef<number | null>(null);
  const setupCompleteRef = useRef(false);
  const lastMicUiUpdateRef = useRef<number>(0);
  const currentUserUtteranceRef = useRef<{ text: string; ts: number }>({ text: "", ts: 0 });
  const currentRicoUtteranceRef = useRef<{ text: string; ts: number }>({ text: "", ts: 0 });
  const lastToolCallAtRef = useRef<number>(0);
  const fallbackAppTimerRef = useRef<number | null>(null);
  const lastLaunchedAppRef = useRef<{ app: string; ts: number }>({ app: "", ts: 0 });
  const connectingRef = useRef(false);

  // Keep latest callbacks in refs so `connect` stays stable and never reconnects on parent re-renders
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

  const executeLiveToolCall = useCallback(
    async (call: GeminiLiveToolCall) => {
      const ws = wsRef.current;
      const callId = call.id || `call-${Date.now()}`;
      const name = call.name || "";
      const args = call.args || {};

      let toolResponse: Record<string, unknown> = { ok: false, error: "Unknown tool" };
      let summaryLabel = name;
      lastToolCallAtRef.current = Date.now();
      if (fallbackAppTimerRef.current !== null) {
        window.clearTimeout(fallbackAppTimerRef.current);
        fallbackAppTimerRef.current = null;
      }

      try {
        if (name === "open_app") {
          const app = String(args.app || "").trim();
          const arg = typeof args.arg === "string" ? args.arg.trim() : undefined;
          const now = Date.now();
          if (
            lastLaunchedAppRef.current.app.toLowerCase() === app.toLowerCase() &&
            now - lastLaunchedAppRef.current.ts < 2500
          ) {
            summaryLabel = `Opened ${app}.`;
            toolResponse = { ok: true, message: summaryLabel, deduplicated: true };
          } else {
            lastLaunchedAppRef.current = { app, ts: now };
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
        } else if (name === "open_url") {
          const url = String(args.url || "").trim();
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
        } else if (name === "stop_browser") {
          summaryLabel = "Emergency stopped browser";
          appendTranscript("tool", "Stopped all browser actions");
          await fetch("/api/desktop/live", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "stop" }),
          });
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

      callbacksRef.current.onToolExecuted?.(summaryLabel, name);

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
    [appendTranscript, memoryMd]
  );

  const stopMicCapture = useCallback(() => {
    if (fallbackAppTimerRef.current !== null) {
      window.clearTimeout(fallbackAppTimerRef.current);
      fallbackAppTimerRef.current = null;
    }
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

  const startMicCapture = useCallback(async () => {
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
    // Crucial in Tauri WebView2 / Chromium when voice auto-starts via global hotkey (Ctrl+Space):
    // AudioContext can start suspended until explicitly resumed!
    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    micProcessorRef.current = processor;

    // Route through a silent GainNode (gain = 0) so the audio graph pumps cleanly with zero speaker echo
    const zeroGain = ctx.createGain();
    zeroGain.gain.value = 0;
    micZeroGainRef.current = zeroGain;

    processor.onaudioprocess = (ev) => {
      if (isMutedRef.current) {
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

      const input = ev.inputBuffer.getChannelData(0);
      let sumSq = 0;
      for (let i = 0; i < input.length; i += 4) {
        sumSq += input[i] * input[i];
      }
      const rms = Math.sqrt(sumSq / Math.max(1, input.length / 4));
      const now = performance.now();
      if (now - lastMicUiUpdateRef.current > 50) {
        lastMicUiUpdateRef.current = now;
        setMicLevel(Math.min(1, rms * 7.5));
      }

      const pcm16 = downsampleFloat32ToPcm16(input, ctx.sampleRate, 16000);
      ws.send(
        JSON.stringify({
          realtimeInput: {
            audio: {
              mimeType: "audio/pcm;rate=16000",
              data: arrayBufferToBase64(pcm16),
            },
          },
        })
      );
    };

    source.connect(processor);
    processor.connect(zeroGain);
    zeroGain.connect(ctx.destination);
  }, []);

  const connect = useCallback(async () => {
    if (
      connectingRef.current ||
      (wsRef.current &&
        (wsRef.current.readyState === WebSocket.OPEN ||
          wsRef.current.readyState === WebSocket.CONNECTING))
    ) {
      return;
    }
    connectingRef.current = true;
    setError(null);
    updateStatus("connecting");
    setupCompleteRef.current = false;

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

      const systemText = [
        "You are Rico in ULTRA-FAST SILENT EXECUTION MODE controlling the user's Windows/Linux PC and real Chrome browser.",
        "RULE 1: NEVER chat, explain, narrate, or ask follow-up questions. Act immediately.",
        "RULE 2: To open, launch, or switch to ANY desktop app (chrome, whatsapp, excel, vscode, notepad, downloads, opencode, figma, cursor, explorer, settings, etc.), call `open_app` IMMEDIATELY.",
        "RULE 3: For multi-step PC or messaging tasks (e.g. 'open WhatsApp and message Wasiq...', 'open Canva and make a pitch deck'), call `run_pc_task` IMMEDIATELY.",
        "RULE 4: For opening a specific website or clicking/filling on an open browser page, call `open_url` or `run_browser_task` IMMEDIATELY.",
        "RULE 5: Keep any reply to 1–4 words max (e.g. 'Opened Chrome.', 'Done.', 'Paused: approve?').",
        "RULE 6: If the user says 'stop talking', 'don't talk', 'quiet', or 'just do the work', reply with ONLY 'Ok.' and execute silently.",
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
                      "Execute a browser action using Rico's Fast Hands (gemini-decision-2) + Eyes on the active tab (clicking, scrolling, filling forms from MEMORY.md).",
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
                    name: "open_url",
                    description: "Navigate the Live Control browser to a specific URL.",
                    parameters: {
                      type: "OBJECT",
                      properties: {
                        url: { type: "STRING", description: "Website URL to open." },
                      },
                      required: ["url"],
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
                silenceDurationMs: 350,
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
            setupCompleteRef.current = true;
            try {
              await startMicCapture();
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

              // Fast safety net: if the user clearly says "open chrome" / "open whatsapp" etc.,
              // schedule a 550 ms local launch fallback in case Gemini Live replies in text without a tool call.
              const cleanedForApp = merged.replace(/[.!?,]+$/g, "").trim();
              const directCmd = parseDirectOsAppCommand(cleanedForApp);
              if (directCmd) {
                if (fallbackAppTimerRef.current !== null) {
                  window.clearTimeout(fallbackAppTimerRef.current);
                }
                const capturedAt = now;
                fallbackAppTimerRef.current = window.setTimeout(() => {
                  fallbackAppTimerRef.current = null;
                  if (lastToolCallAtRef.current >= capturedAt) return;
                  const alreadyRan =
                    lastLaunchedAppRef.current.app.toLowerCase() ===
                      directCmd.app.toLowerCase() &&
                    Date.now() - lastLaunchedAppRef.current.ts < 2500;
                  if (alreadyRan) return;
                  lastLaunchedAppRef.current = { app: directCmd.app, ts: Date.now() };
                  void osLaunchApp(directCmd.app, directCmd.arg).then((res) => {
                    if (res) {
                      callbacksRef.current.onToolExecuted?.(res.message, "open_app");
                    }
                  });
                }, 550);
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

      ws.onclose = () => {
        connectingRef.current = false;
        setupCompleteRef.current = false;
        stopMicCapture();
        wsRef.current = null;
        setStatus((cur) => (cur === "error" ? "error" : "idle"));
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
    soulMd,
    startMicCapture,
    stopMicCapture,
    updateStatus,
  ]);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      isMutedRef.current = next;
      if (next && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({ realtimeInput: { audioStreamEnd: true } })
        );
      }
      return next;
    });
  }, []);

  const sendTextTurn = useCallback((text: string) => {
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
  }, [appendTranscript]);

  // Change-gated tab vision streaming (<= 1 FPS, only when Eyes frame actually changed!)
  useEffect(() => {
    if (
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
    toggleMute,
    toggleSpeakReplies,
    sendTextTurn,
  };
}
