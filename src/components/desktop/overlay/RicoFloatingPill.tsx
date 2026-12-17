"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import {
  ArrowUp,
  Check,
  Eraser,
  ExternalLink,
  Keyboard,
  Mic,
  MicOff,
  MoreHorizontal,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { LiveControlSessionSnapshot } from "@/lib/live/types";
import type { ManagedTaskSnapshot } from "@/lib/live/task-hub";
import { useGeminiLiveVoice } from "@/components/desktop/useGeminiLiveVoice";
import { isTauriDesktopRuntime } from "@/components/desktop/vaultClient";
import {
  executeDirectOsAction,
  osCaptureScreen,
  osGetActiveWindow,
  osGetStatus,
  osListWindows,
  osSetCursorSpeed,
  osTriggerEmergencyStop,
  parseDirectOsActionCommand,
  type DesktopWindowInfo,
  type OsCursorSpeed,
} from "./osControlClient";
import {
  dockOverlayPill,
  emitOverlayCommand,
  emitOverlayDraw,
  hideLiveOverlay,
  resizeOverlayPill,
  startOverlayPillDrag,
  subscribeOverlayState,
  summonMainWorkspace,
} from "./overlayClient";
import type {
  OverlayAnswerTheme,
  OverlayDockPosition,
  OverlayMode,
  OverlayPendingApproval,
  OverlayPendingMessage,
  OverlayStatus,
} from "./overlayTypes";

const PILL_WIDTH_COMPACT = 460;
const PILL_WIDTH_EXPANDED = 560;
const PILL_COMPACT_HEIGHT = 72;

const ANSWER_THEME_STYLES: Record<
  OverlayAnswerTheme,
  { card: string; meta: string; dot: string; label: string }
> = {
  obsidian: {
    card: "bg-[#12141A]/95 text-white border-white/15",
    meta: "text-white/55",
    dot: "bg-[#1E222B] ring-white/50",
    label: "Obsidian",
  },
  frost: {
    card: "bg-white/95 text-[#111318] border-[#D7DEE8]",
    meta: "text-[#5F6673]",
    dot: "bg-white ring-[#94A3B8]",
    label: "Frost",
  },
  midnight: {
    card: "bg-[#0B1E3B]/95 text-[#E0F2FE] border-[#38BDF8]/30",
    meta: "text-[#7DD3FC]/80",
    dot: "bg-[#0284C7] ring-[#7DD3FC]",
    label: "Midnight",
  },
  amber: {
    card: "bg-[#261907]/95 text-[#FEF3C7] border-[#FBBF24]/35",
    meta: "text-[#FCD34D]/80",
    dot: "bg-[#D97706] ring-[#FCD34D]",
    label: "Amber",
  },
};

const WAVE_WEIGHTS = [0.42, 0.78, 1.0, 0.72, 0.45];

function looksLikeBrowserOrActionGoal(text: string): boolean {
  return /\b(open|go to|visit|navigate|click|scroll|search|fill|apply|type|press|message|whatsapp|canva|stripe|aws|gmail|tab|reload|back|submit|buy|checkout|update|change|style|format|font|bold|italic|color|colour|size|align|center|heading|attractive|prettier|design|export|download|insert|delete|select|write|paragraph)\b/i.test(
    text
  );
}

function looksLikeVisualScreenEditGoal(text: string): boolean {
  return /\b(font|bold|italic|underline|color|colour|style|format|attractive|prettier|heading|size|align|center|spacing|bullet|highlight|export|download|share|click|button|dropdown|menu|toolbar|slide|slides|presentation|deck|doc|paragraph|select|rename|from\s+scratch|blank|play|keep\s+playing|keep\s+going|continue|ludo|chess|game|dice|roll|turn|piece|token|move)\b/i.test(
    text
  );
}

function isLongOrContinuousPrompt(text: string): boolean {
  return /\b(play|keep\s+playing|keep\s+going|continue|don'?t\s+stop|until|ludo|chess|game|rounds?|turns?|dice|all\s+slides|full\s+presentation|entire\s+deck|complete\s+(?:the\s+)?(?:whole|entire|full)|end\s+to\s+end|apply\s+to|fill\s+(?:out\s+)?(?:all|the\s+entire)|organize\s+all)\b/i.test(
    text
  );
}

function looksLikeMultiStepPlanGoal(text: string): boolean {
  const clean = text.trim();
  if (/\bwhats\s?app\b/i.test(clean) && /\b(message|write|send|text|say)\b/i.test(clean)) {
    return true;
  }
  // Only route Canva to template-search planner when user EXPLICITLY asks to search/browse templates;
  // all blank creation, slide building, and Canva Docs styling flows directly into the Unified Live Brain!
  if (
    /\bcanva\b/i.test(clean) &&
    /\b(template|templates)\b/i.test(clean) &&
    /\b(search|find|browse|look\s+for)\b/i.test(clean) &&
    !/\b(from\s+scratch|blank|empty|no\s+template|without\s+template)\b/i.test(clean)
  ) {
    return true;
  }
  return false;
}

export function RicoFloatingPill() {
  const [input, setInput] = useState("");
  const [typingMode, setTypingMode] = useState(false);
  const [mode, setMode] = useState<OverlayMode>("act");
  const [status, setStatus] = useState<OverlayStatus>("idle");
  const [heardText, setHeardText] = useState<string | null>(null);
  const [answerText, setAnswerText] = useState<string | null>(null);
  const [answerTheme, setAnswerTheme] = useState<OverlayAnswerTheme>("obsidian");
  const [stepSummary, setStepSummary] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [costLabel, setCostLabel] = useState<string>("$0.00 Free Tier");
  const [extensionConnected, setExtensionConnected] = useState(false);
  const [dock, setDock] = useState<OverlayDockPosition>("top-center");
  const [cursorSpeed, setCursorSpeed] = useState<OsCursorSpeed>("turbo");
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showAppNotes, setShowAppNotes] = useState(false);
  const [appNotesMap, setAppNotesMap] = useState<
    Record<string, { app: string; instructions: string }>
  >({});
  const [selectedNoteApp, setSelectedNoteApp] = useState("WhatsApp");
  const [noteDraft, setNoteDraft] = useState("");
  const [inkActive, setInkActive] = useState(false);
  const [pendingApproval, setPendingApproval] =
    useState<OverlayPendingApproval | null>(null);
  const [pendingMessage, setPendingMessage] =
    useState<OverlayPendingMessage | null>(null);
  const [msgCountdown, setMsgCountdown] = useState<number>(0);
  const [planRunning, setPlanRunning] = useState(false);
  const [managedTasks, setManagedTasks] = useState<ManagedTaskSnapshot[]>([]);
  const [pillVisible, setPillVisible] = useState(false);
  const [activeWindow, setActiveWindow] = useState<DesktopWindowInfo | null>(null);
  const [openWindows, setOpenWindows] = useState<DesktopWindowInfo[]>([]);
  const [liveDesktopFrame, setLiveDesktopFrame] = useState<{
    base64: string;
    updatedAt: number;
    screenWidth: number;
    screenHeight: number;
  } | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastEscRef = useRef<number>(0);
  const autoConnectedOnceRef = useRef(false);
  const lastToolResultAtRef = useRef<number>(0);
  const burstSignalRef = useRef({ micLevel: 0, activeTasks: 0 });
  const [answerHovered, setAnswerHovered] = useState(false);

  const refreshDesktopContext = useCallback(
    async (opts?: { forceFrame?: boolean; knownActive?: DesktopWindowInfo | null }) => {
      if (opts?.knownActive) {
        setActiveWindow(opts.knownActive);
      }
      const [wins, aw, shot] = await Promise.all([
        osListWindows().catch(() => [] as DesktopWindowInfo[]),
        opts?.knownActive ? Promise.resolve(opts.knownActive) : osGetActiveWindow().catch(() => null),
        osCaptureScreen({ maxWidth: 960, force: Boolean(opts?.forceFrame) }).catch(() => null),
      ]);
      if (wins.length > 0) setOpenWindows(wins);
      if (aw) {
        setActiveWindow(aw);
      } else if (wins.length > 0) {
        setActiveWindow(wins.find((w) => w.is_foreground) ?? wins[0]);
      }
      if (shot?.ok && shot.base64) {
        setLiveDesktopFrame({
          base64: shot.base64,
          updatedAt: Date.now(),
          screenWidth: shot.screen_width || 1920,
          screenHeight: shot.screen_height || 1080,
        });
      }
    },
    []
  );

  useEffect(() => {
    document.documentElement.classList.add("rico-overlay-transparent");
    return () => {
      document.documentElement.classList.remove("rico-overlay-transparent");
    };
  }, []);

  // Hydrate OS cursor speed & softly check Chrome Extension status
  useEffect(() => {
    let cancelled = false;
    void osGetStatus().then((st) => {
      if (!cancelled && st?.cursor_speed) {
        setCursorSpeed(st.cursor_speed);
      }
    });
    const probe = async () => {
      try {
        const res = await fetch("/api/desktop/live", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          session?: LiveControlSessionSnapshot;
        };
        if (cancelled) return;
        if (typeof data.session?.extensionConnected === "boolean") {
          setExtensionConnected(data.session.extensionConnected);
        }
      } catch {
        // ignore
      }
    };
    void probe();
    const timer = window.setInterval(() => void probe(), 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  // Live voice hook (gemini-live-1, warm standby, AudioWorklet, active window + change-gated Eyes)
  const liveVoice = useGeminiLiveVoice({
    memoryMd: "",
    soulMd: "",
    liveFrameBase64: liveDesktopFrame?.base64 ?? null,
    liveFrameUpdatedAt: liveDesktopFrame?.updatedAt ?? null,
    activeWindow,
    openWindows,
    screenSize: liveDesktopFrame
      ? { width: liveDesktopFrame.screenWidth, height: liveDesktopFrame.screenHeight }
      : null,
    extensionConnected,
    onUserTranscript: (spoken) => {
      setHeardText(spoken);
      setAnswerText(null);
    },
    onRicoReply: (reply) => {
      // Don't overwrite a crisp local tool confirmation that just arrived
      if (Date.now() - lastToolResultAtRef.current < 2500) return;
      if (reply.trim()) {
        setAnswerText(reply.trim());
      }
    },
    onPlanStarted: (goal) => {
      setPlanRunning(true);
      setStatus("acting");
      setStepSummary(`Running: ${goal}`);
    },
    onToolExecuted: (summary, toolName) => {
      lastToolResultAtRef.current = Date.now();
      setAnswerText(summary);
      setStepSummary(null);
      setLatencyMs(null);
      if (
        toolName === "open_app" ||
        toolName === "press_hotkey" ||
        toolName === "scroll_screen" ||
        toolName === "focus_window" ||
        toolName === "type_text" ||
        toolName === "paste_text" ||
        toolName === "drag_on_screen" ||
        toolName === "click_at"
      ) {
        setCostLabel("Local OS");
      }
      setStatus("idle");
    },
    onNotify: (msg) => {
      if (msg && msg !== "Listening…") {
        setStepSummary(msg);
      }
    },
  });

  const {
    disconnect: disconnectVoice,
    pauseListening,
    resumeListening,
    warmUpToken,
  } = liveVoice;

  // Pre-warm a 1-slot ephemeral token on mount so first Ctrl+Space connects in < 2 ms!
  useEffect(() => {
    warmUpToken();
  }, [warmUpToken]);

  // Auto-start / instant warm-resume listening on Ctrl+Space inside Tauri,
  // and enter warm standby (muted mic, open socket) when hidden!
  useEffect(() => {
    if (!isTauriDesktopRuntime()) {
      setPillVisible(true);
      if (!autoConnectedOnceRef.current) {
        autoConnectedOnceRef.current = true;
        void refreshDesktopContext({ forceFrame: true });
        void resumeListening();
      }
      return;
    }

    let disposed = false;
    const unlisteners: Array<() => void> = [];
    void (async () => {
      try {
        const [{ listen }, { getCurrentWindow }] = await Promise.all([
          import("@tauri-apps/api/event"),
          import("@tauri-apps/api/window"),
        ]);
        if (disposed) return;

        // Only auto-connect mic on mount if the pill window is actually visible right now
        const visibleNow = await getCurrentWindow().isVisible().catch(() => false);
        if (!disposed && visibleNow && !autoConnectedOnceRef.current) {
          autoConnectedOnceRef.current = true;
          setPillVisible(true);
          void refreshDesktopContext({ forceFrame: true });
          void resumeListening();
        }

        const uVis = await listen<{
          visible?: boolean;
          activeWindow?: DesktopWindowInfo | null;
        }>("rico://overlay-visibility", (ev) => {
          if (ev.payload?.visible) {
            autoConnectedOnceRef.current = true;
            setPillVisible(true);
            setShowMoreMenu(false);
            setShowAppNotes(false);
            setTypingMode(false);
            setHeardText(null);
            void refreshDesktopContext({
              forceFrame: true,
              knownActive: ev.payload.activeWindow ?? null,
            });
            void resumeListening();
          } else {
            setPillVisible(false);
            pauseListening();
            setShowMoreMenu(false);
            setShowAppNotes(false);
          }
        });

        const uStop = await listen("rico://emergency-stop", () => {
          setPlanRunning(false);
          setStatus("idle");
          setStepSummary(null);
          setPendingApproval(null);
          setPendingMessage(null);
          setInkActive(false);
          disconnectVoice();
        });

        const uTakeover = await listen<{ detail?: string }>(
          "rico://user-takeover",
          (ev) => {
            setStatus("idle");
            setStepSummary(null);
            setAnswerText(
              `Paused — you took control (${ev.payload?.detail || "input detected"}).`
            );
          }
        );

        unlisteners.push(uVis, uStop, uTakeover);
      } catch {
        // ignore
      }
    })();

    return () => {
      disposed = true;
      for (const u of unlisteners) {
        try {
          u();
        } catch {
          // ignore
        }
      }
    };
  }, [disconnectVoice, pauseListening, refreshDesktopContext, resumeListening]);

  // Adaptive Burst FPS desktop watcher (2.5 FPS for 3.5s after any action/speech, 1 FPS idle,
  // always change-gated at 6 ms DXGI cost!) so Rico is genuinely watching in real time like Skydive!
  useEffect(() => {
    if (!pillVisible) return;
    if (liveVoice.status !== "connected" && liveVoice.status !== "speaking") return;
    let cancelled = false;
    let timer: number | null = null;
    void refreshDesktopContext({ forceFrame: true });
    const schedule = () => {
      if (cancelled) return;
      const inBurst =
        Date.now() - lastToolResultAtRef.current < 3500 ||
        burstSignalRef.current.micLevel > 0.03 ||
        burstSignalRef.current.activeTasks > 0;
      const delayMs = inBurst ? 400 : 1000;
      timer = window.setTimeout(async () => {
        if (cancelled) return;
        await refreshDesktopContext({ forceFrame: false });
        schedule();
      }, delayMs);
    };
    schedule();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [liveVoice.status, pillVisible, refreshDesktopContext]);

  // Focus text input automatically whenever typing mode opens
  useEffect(() => {
    if (typingMode) {
      window.setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [typingMode]);

  // Subscribe to state pushes from Main Window / Live Control
  useEffect(() => {
    return subscribeOverlayState((next) => {
      if (next.status) setStatus(next.status);
      if (next.mode) setMode(next.mode);
      if (next.answerText !== undefined) setAnswerText(next.answerText);
      if (next.stepSummary !== undefined) setStepSummary(next.stepSummary);
      if (next.latencyMs !== undefined) setLatencyMs(next.latencyMs);
      if (next.costLabel !== undefined && next.costLabel) {
        setCostLabel(next.costLabel);
      }
      if (typeof next.extensionConnected === "boolean") {
        setExtensionConnected(next.extensionConnected);
      }
      if (next.pendingApproval !== undefined) {
        setPendingApproval(next.pendingApproval);
        if (next.pendingApproval) setStatus("approval");
      }
      if (next.pendingMessage !== undefined) {
        setPendingMessage(next.pendingMessage);
        if (next.pendingMessage) {
          setMsgCountdown(next.pendingMessage.totalSeconds || 3);
        }
      }
    });
  }, []);

  // Stream live updates from Continuous 20–50 Step Streaming Planner via SSE (0 ms lag!)
  useEffect(() => {
    if (!planRunning) return;
    let closed = false;

    const applyPlanSnapshot = (p: {
      status: string;
      currentStep: number;
      maxSteps: number;
      lastMessage: string;
      totalCostUsd: number;
      extensionConnected: boolean;
      pendingMessage: OverlayPendingMessage | null;
      pendingApproval: {
        id: string;
        title: string;
        reason: string;
        category: string;
      } | null;
    }) => {
      if (closed) return;
      setExtensionConnected(p.extensionConnected);
      if (p.totalCostUsd > 0) {
        setCostLabel(`$${p.totalCostUsd.toFixed(4)} est.`);
      }

      if (p.status === "running") {
        setStatus("acting");
        setStepSummary(`Step ${p.currentStep}/${p.maxSteps} · ${p.lastMessage}`);
      } else if (p.status === "paused_message" && p.pendingMessage) {
        setPlanRunning(false);
        setPendingMessage(p.pendingMessage);
        setMsgCountdown(p.pendingMessage.totalSeconds || 3);
        setStatus("idle");
        setStepSummary(null);
        void emitOverlayDraw({ type: "drive_status", active: false });
      } else if (p.status === "paused_safety" && p.pendingApproval) {
        setPlanRunning(false);
        setPendingApproval({
          id: p.pendingApproval.id,
          title: p.pendingApproval.title,
          detail: p.pendingApproval.reason,
          riskLevel:
            p.pendingApproval.category === "sensitive_credential"
              ? "credential"
              : p.pendingApproval.category === "destructive_action"
                ? "destructive"
                : "financial",
        });
        setStatus("approval");
        setStepSummary(null);
      } else {
        setPlanRunning(false);
        setStatus(p.status === "error" ? "error" : "idle");
        setStepSummary(null);
        setAnswerText(p.lastMessage);
        void emitOverlayDraw({ type: "drive_status", active: false });
      }
    };

    const es = new EventSource("/api/desktop/live/plan?stream=1");
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data) as {
          plan?: Parameters<typeof applyPlanSnapshot>[0];
        };
        if (data.plan) {
          applyPlanSnapshot(data.plan);
        }
      } catch {
        // ignore malformed chunk
      }
    };
    es.onerror = () => {
      es.close();
    };

    return () => {
      closed = true;
      es.close();
    };
  }, [planRunning]);

  // 3-second reversible message countdown tick
  useEffect(() => {
    if (!pendingMessage) return;
    if (msgCountdown <= 0) {
      const doneId = pendingMessage.id;
      const recipient = pendingMessage.recipient;
      const app = pendingMessage.app;
      setPendingMessage(null);
      void emitOverlayCommand({ action: "send_message_now", id: doneId });
      void fetch("/api/desktop/live/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "confirm_message", id: doneId }),
      }).catch(() => {});
      setAnswerText(`Sent to ${recipient} on ${app}.`);
      setStatus("idle");
      return;
    }
    const timer = window.setTimeout(() => {
      setMsgCountdown((c) => Math.max(0, Number((c - 0.1).toFixed(1))));
    }, 100);
    return () => window.clearTimeout(timer);
  }, [pendingMessage, msgCountdown]);

  // Load per-app custom instructions (app-notes.json) when panel opens
  useEffect(() => {
    if (!showAppNotes) return;
    let cancelled = false;
    void fetch("/api/desktop/app-notes", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { notes?: Record<string, { app: string; instructions: string }> } | null) => {
        if (cancelled || !data?.notes) return;
        setAppNotesMap(data.notes);
        const key = selectedNoteApp.toLowerCase().replace(/[^a-z0-9]+/g, "");
        setNoteDraft(data.notes[key]?.instructions ?? "");
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [showAppNotes, selectedNoteApp]);

  // Auto-collapse short confirmation toasts back to the sleek compact pill after 4.5s
  // (pauses while hovering, never auto-dismisses errors or long multi-sentence answers)
  useEffect(() => {
    if (!answerText || answerHovered || status === "error") return;
    if (answerText.length > 90) return;
    const timer = window.setTimeout(() => {
      setAnswerText(null);
      setHeardText(null);
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [answerText, answerHovered, status]);

  // Subscribe to Rico's Real-Time Parallel Multi-Task Hub via SSE (0 ms lag!)
  const prevTaskStatusRef = useRef<Record<string, string>>({});
  useEffect(() => {
    const es = new EventSource("/api/desktop/live/tasks?stream=1");
    es.onmessage = (ev) => {
      try {
        const snap = JSON.parse(ev.data) as {
          tasks?: ManagedTaskSnapshot[];
          runningCount?: number;
          queuedCount?: number;
        };
        const list = snap.tasks ?? [];
        setManagedTasks(list);

        // Surface freshly completed/errored task summaries automatically
        for (const t of list) {
          const prev = prevTaskStatusRef.current[t.id];
          if (
            (prev === "running" || prev === "queued") &&
            (t.status === "completed" || t.status === "error") &&
            t.resultSummary
          ) {
            setAnswerText(t.resultSummary);
            setStatus(t.status === "error" ? "error" : "idle");
          }
          prevTaskStatusRef.current[t.id] = t.status;
        }
      } catch {
        // ignore malformed chunk
      }
    };
    return () => {
      es.close();
    };
  }, []);

  const activeManagedTasks = managedTasks.filter(
    (t) => t.status === "running" || t.status === "queued"
  );
  burstSignalRef.current = {
    micLevel: liveVoice.micLevel,
    activeTasks: activeManagedTasks.length,
  };

  // Dynamically size & keep the native Tauri pill window compact and centered
  useEffect(() => {
    const hasTaskStack = activeManagedTasks.length > 0;
    const needsWide =
      typingMode ||
      showMoreMenu ||
      showAppNotes ||
      hasTaskStack ||
      Boolean(pendingApproval) ||
      Boolean(pendingMessage) ||
      Boolean(answerText);

    const targetWidth = needsWide ? PILL_WIDTH_EXPANDED : PILL_WIDTH_COMPACT;
    let targetHeight = PILL_COMPACT_HEIGHT;

    if (pendingApproval) {
      targetHeight = 224;
    } else if (pendingMessage) {
      targetHeight = 198;
    } else if (showAppNotes) {
      targetHeight = 244;
    } else if (showMoreMenu) {
      targetHeight = 226;
    } else if (answerText) {
      const lines = Math.min(5, Math.ceil(answerText.length / 60));
      targetHeight = 148 + lines * 18 + (hasTaskStack ? Math.min(3, activeManagedTasks.length) * 38 + 20 : 0);
    } else if (hasTaskStack) {
      targetHeight = 96 + Math.min(4, activeManagedTasks.length) * 38;
    } else if (liveVoice.error && !typingMode) {
      targetHeight = 122;
    } else if (stepSummary && status !== "idle") {
      targetHeight = 112;
    }

    void resizeOverlayPill(targetWidth, targetHeight);
  }, [
    activeManagedTasks.length,
    answerText,
    liveVoice.error,
    pendingApproval,
    pendingMessage,
    showAppNotes,
    showMoreMenu,
    status,
    stepSummary,
    typingMode,
  ]);

  const handleEmergencyStop = useCallback(() => {
    setPlanRunning(false);
    setStatus("idle");
    setStepSummary(null);
    setPendingApproval(null);
    setPendingMessage(null);
    setInkActive(false);
    liveVoice.disconnect();
    void osTriggerEmergencyStop("Pill Stop");
    void emitOverlayDraw({ type: "clear_all" });
    void emitOverlayCommand({ action: "emergency_stop" });
    void fetch("/api/desktop/live/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "stop" }),
    }).catch(() => {});
    void fetch("/api/desktop/live", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "stop" }),
    }).catch(() => {});
    void fetch("/api/desktop/live/visual-act", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "stop" }),
    }).catch(() => {});
    void fetch("/api/desktop/live/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "stop" }),
    }).catch(() => {});
    setAnswerText("Stopped.");
  }, [liveVoice]);

  const handleToggleVoice = useCallback(() => {
    if (liveVoice.status === "connected" || liveVoice.status === "speaking") {
      liveVoice.toggleMute();
    } else if (liveVoice.status === "connecting") {
      liveVoice.disconnect();
      setStatus("idle");
      setStepSummary(null);
    } else {
      setTypingMode(false);
      setStatus("listening");
      void liveVoice.connect();
    }
  }, [liveVoice]);

  const handleHide = useCallback(() => {
    setPillVisible(false);
    pauseListening();
    setShowMoreMenu(false);
    setShowAppNotes(false);
    void hideLiveOverlay();
  }, [pauseListening]);

  // Keyboard shortcuts:
  // - Ctrl+D toggles Voice/Mute
  // - Typing any printable letter automatically switches into clean Type Mode!
  // - Single Esc closes menu/type mode; double Esc triggers global Emergency Stop
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        handleToggleVoice();
        return;
      }

      if (e.key === "Escape") {
        const now = Date.now();
        if (now - lastEscRef.current < 450) {
          e.preventDefault();
          handleEmergencyStop();
          return;
        }
        lastEscRef.current = now;
        if (showMoreMenu) {
          setShowMoreMenu(false);
        } else if (showAppNotes) {
          setShowAppNotes(false);
        } else if (typingMode && !input.trim()) {
          setTypingMode(false);
        }
        return;
      }

      // If user starts typing while in compact Voice Mode, seamlessly switch to Type Mode
      const activeTag = document.activeElement?.tagName.toLowerCase();
      const inInput = activeTag === "input" || activeTag === "textarea";
      if (
        !inInput &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.length === 1 &&
        e.key !== " "
      ) {
        setTypingMode(true);
        setShowMoreMenu(false);
        setInput((prev) => prev + e.key);
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleEmergencyStop, handleToggleVoice, input, showAppNotes, showMoreMenu, typingMode]);

  const handleDock = (nextDock: OverlayDockPosition) => {
    setDock(nextDock);
    void dockOverlayPill(nextDock);
  };

  const handleClearInk = () => {
    setInkActive(false);
    void emitOverlayDraw({ type: "clear_ink" });
    void emitOverlayDraw({ type: "drive_status", active: false });
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = input.trim();
    if (!text) return;

    if (/^(stop talking|don'?t talk|be quiet|just do the work)$/i.test(text)) {
      if (liveVoice.speakReplies) {
        liveVoice.toggleSpeakReplies();
      }
      setInput("");
      setAnswerText("Silent text-only mode active.");
      return;
    }

    setInput("");
    setHeardText(text);
    setShowMoreMenu(false);
    setPendingApproval(null);
    const t0 = performance.now();

    if (mode === "guide") {
      setStatus("guiding");
      setStepSummary("Locating exact button on screen…");
      setInkActive(true);

      const screenW = typeof window !== "undefined" ? window.screen.availWidth || 1366 : 1366;
      const screenH = typeof window !== "undefined" ? window.screen.availHeight || 768 : 768;

      void emitOverlayDraw({
        type: "drive_status",
        active: true,
        mode: "guide",
        label: "Rico Guide Mode · Visual hints only",
      });

      // Run pixel-accurate 1280px button grounding in parallel with short text tip!
      const locatePromise = fetch("/api/desktop/live/visual-act", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "locate_only",
          target: text,
          windowTitle: activeWindow?.title,
        }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then(
          (loc: {
            found?: boolean;
            label?: string;
            box?: { cxNorm: number; cyNorm: number };
          } | null) => {
            const targetX =
              loc?.found && loc.box
                ? Math.round((loc.box.cxNorm / 1000) * screenW)
                : Math.round(screenW * 0.52);
            const targetY =
              loc?.found && loc.box
                ? Math.round((loc.box.cyNorm / 1000) * screenH)
                : Math.round(screenH * 0.34);

            void emitOverlayDraw({
              type: "guide_circle",
              x: targetX,
              y: targetY,
              radius: 36,
              color: "amber",
              label: loc?.found && loc.label ? loc.label : "Click here",
              durationMs: 12000,
            });
            void emitOverlayDraw({
              type: "guide_arrow",
              fromX: Math.max(24, targetX - 115),
              fromY: Math.max(84, targetY + (targetY < 160 ? 85 : -75)),
              toX: targetX - 38,
              toY: targetY + (targetY < 160 ? 22 : -18),
              color: "amber",
              durationMs: 12000,
            });
            return { targetX, targetY };
          }
        )
        .catch(() => ({
          targetX: Math.round(screenW * 0.52),
          targetY: Math.round(screenH * 0.34),
        }));

      try {
        const res = await fetch("/api/desktop/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: `[GUIDE MODE — Reply in 1–2 super short actionable sentences explaining where to click without doing it]: ${text}`,
            spaceName: "Live Guide",
            stream: true,
            fastPill: true,
            settings: { mainModel: "Gemini 3.5 Flash Lite" },
          }),
        });
        let reply = "";
        if (res.ok && res.headers.get("content-type")?.includes("text/event-stream") && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = "";
          let firstTokenMarked = false;
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split("\n");
            buf = lines.pop() ?? "";
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith("data:")) continue;
              try {
                const ev = JSON.parse(trimmed.slice(5).trim()) as { delta?: string; reply?: string };
                if (ev.delta) {
                  if (!firstTokenMarked) {
                    firstTokenMarked = true;
                    setLatencyMs(Math.round(performance.now() - t0));
                    setStepSummary(null);
                  }
                  reply += ev.delta;
                  setAnswerText(reply);
                } else if (ev.reply) {
                  reply = ev.reply;
                }
              } catch {
                // ignore
              }
            }
          }
        } else {
          const data = (await res.json()) as { reply?: string };
          reply = data.reply?.trim() || "";
        }
        const finalReply = reply.trim() || "Follow the amber ring on screen.";
        const { targetX, targetY } = await locatePromise;
        if (!reply) setLatencyMs(Math.round(performance.now() - t0));
        setAnswerText(finalReply);
        setStepSummary(null);
        setStatus("idle");
        void emitOverlayDraw({
          type: "guide_note",
          x: Math.min(screenW - 350, targetX + 54),
          y: Math.max(96, targetY - 24),
          title: "Rico Guide",
          text: finalReply,
          theme: answerTheme,
          durationMs: 12000,
        });
      } catch {
        setStatus("idle");
        setAnswerText("Guide highlight placed on screen.");
      }
      return;
    }

    // Act Mode: 0 ms Local OS & Active-Browser-Profile Router
    // Handles "in this profile open new tab", "close tab", "go back", "scroll down",
    // "open chrome", "open youtube.com" directly in < 25 ms — NEVER spawning Playwright Chrome!
    const directAction = parseDirectOsActionCommand(text, {
      activeWindow,
      openWindows,
      extensionConnected,
    });
    if (directAction) {
      setStatus("acting");
      setStepSummary(directAction.summary);
      const actRes = await executeDirectOsAction(directAction, {
        activeWindow,
        openWindows,
      });
      setLatencyMs(Math.round(performance.now() - t0));
      setCostLabel("Local OS");
      setAnswerText(actRes.message);
      setStatus(actRes.ok ? "idle" : "error");
      setStepSummary(null);
      return;
    }

    // Compound True Parallel Multi-Tasking: "<screen task> while <background task>" OR
    // "<screen task> and in the background <background task>" -> launch BOTH concurrently!
    const dualTaskMatch = text.match(
      /^(.+?)\s+(?:and\s+)?(?:in\s+the\s+background|in\s+parallel|while\s+(?:also\s+)?(?:you\s+)?|meanwhile[,\s]+)(.+)$/i
    );
    if (dualTaskMatch && dualTaskMatch[1].trim().length >= 4 && dualTaskMatch[2].trim().length >= 4) {
      const screenGoal = dualTaskMatch[1].trim();
      const bgGoal = dualTaskMatch[2].trim();
      setStatus("idle");
      setAnswerText(null);
      try {
        await Promise.all([
          fetch("/api/desktop/live/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "start",
              kind: "visual",
              goal: screenGoal,
              maxSteps: isLongOrContinuousPrompt(screenGoal) ? 1000 : 150,
              windowTitle: activeWindow?.title,
            }),
          }),
          fetch("/api/desktop/live/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "start",
              kind: "background",
              goal: bgGoal,
            }),
          }),
        ]);
        setLatencyMs(Math.round(performance.now() - t0));
        setCostLabel("2 Parallel Tasks");
      } catch {
        setStatus("error");
        setAnswerText("Could not start parallel tasks.");
      }
      return;
    }

    // Parallel Background Task ("in the background, check ...", "meanwhile research ...")
    if (/\b(in\s+the\s+background|in\s+parallel|meanwhile|silently)\b/i.test(text)) {
      const cleanedGoal = text
        .replace(/\b(in\s+the\s+background|in\s+parallel|meanwhile|silently)[,\s]*/gi, "")
        .trim();
      setStatus("idle");
      setAnswerText(null);
      try {
        const res = await fetch("/api/desktop/live/tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "start",
            kind: "background",
            goal: cleanedGoal || text,
          }),
        });
        setLatencyMs(Math.round(performance.now() - t0));
        setCostLabel("Parallel BG");
        if (!res.ok) {
          setStatus("error");
          setAnswerText("Could not start background task.");
        }
      } catch {
        setStatus("error");
        setAnswerText("Could not dispatch parallel background worker.");
      }
      return;
    }

    // Live Mid-Task Steering ONLY when the user's message is actually a steering correction
    // (NOT a brand-new parallel/queued task — fixing real multi-tasking in the Floating Pill!)
    const runningVisualTask = activeManagedTasks.find(
      (t) => t.lane === "screen" && t.status === "running"
    );
    const looksLikeSteering =
      /^(?:actually|instead|change|make\s+it|use\s+|no[,\s]|not\s+that|faster|slower|wait|skip|try\s+|keep\s+playing|keep\s+going|continue|stop\s+doing)/i.test(
        text
      );
    if (runningVisualTask && looksLikeSteering) {
      setStepSummary(`Steering: “${text}”…`);
      try {
        await fetch("/api/desktop/live/tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "steer",
            instruction: text,
            taskId: runningVisualTask.id,
          }),
        });
      } catch {
        // ignore steer error
      }
      return;
    }
    // If a visual task IS already running and user typed a research/draft/non-UI task,
    // immediately run it IN PARALLEL in the background lane while the screen task keeps going!
    if (runningVisualTask && !looksLikeBrowserOrActionGoal(text)) {
      setStatus("idle");
      try {
        await fetch("/api/desktop/live/tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "start",
            kind: "background",
            goal: text,
          }),
        });
        setCostLabel("Parallel BG");
      } catch {
        // ignore
      }
      return;
    }

    if (planRunning || pendingMessage) {
      setStepSummary(`Steering: “${text}”…`);
      try {
        const res = await fetch("/api/desktop/live/plan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "steer", instruction: text }),
        });
        const data = (await res.json()) as {
          plan?: {
            lastMessage?: string;
            pendingMessage?: OverlayPendingMessage | null;
          };
        };
        if (data.plan?.pendingMessage) {
          setPendingMessage(data.plan.pendingMessage);
          setMsgCountdown(data.plan.pendingMessage.totalSeconds || 3);
        }
        if (data.plan?.lastMessage) {
          setStepSummary(data.plan.lastMessage);
        }
      } catch {
        // ignore steer error
      }
      return;
    }

    // Multi-step Whole-PC + Real Chrome Streaming Planner
    if (looksLikeMultiStepPlanGoal(text)) {
      setStatus("acting");
      setAnswerText(null);
      setStepSummary(`Starting: “${text}”…`);
      void emitOverlayDraw({
        type: "drive_status",
        active: true,
        mode: extensionConnected ? "background" : "drive",
        label: "Rico is working · Esc Esc to stop",
      });
      try {
        const res = await fetch("/api/desktop/live/plan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "start",
            goal: text,
            maxSteps: 25,
          }),
        });
        if (res.ok) {
          setPlanRunning(true);
        } else {
          setStatus("error");
          setAnswerText("Could not start multi-step plan.");
        }
      } catch {
        setStatus("error");
        setAnswerText("Could not connect to local streaming planner.");
      }
      return;
    }

    // Visual Desktop & Active-Window Closed-Loop Agent (NON-BLOCKING Multi-Task Dispatch!)
    // Dispatches immediately (< 10 ms) so you can keep typing/talking/running parallel tasks!
    const shouldUseVisualLoop =
      looksLikeVisualScreenEditGoal(text) ||
      (!extensionConnected && looksLikeBrowserOrActionGoal(text));

    if (shouldUseVisualLoop) {
      setStatus("acting");
      setAnswerText(null);
      try {
        const res = await fetch("/api/desktop/live/tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "start",
            kind: "visual",
            goal: text,
            maxSteps: isLongOrContinuousPrompt(text) ? 1000 : 150,
            windowTitle: activeWindow?.title,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          task?: ManagedTaskSnapshot;
          activeCount?: number;
          error?: string;
        };
        setLatencyMs(Math.round(performance.now() - t0));
        setCostLabel("Multi-Task");
        if (!res.ok || !data.ok) {
          setStatus("error");
          setAnswerText(data.error || "Could not start visual task.");
        } else {
          setStatus("idle");
          setStepSummary(null);
        }
      } catch (err) {
        setStatus("error");
        setStepSummary(null);
        setAnswerText(
          err instanceof Error ? err.message : "Could not dispatch visual task."
        );
      }
      return;
    }

    // Browser action vs Crisp Q&A
    const shouldAct = looksLikeBrowserOrActionGoal(text);
    setStatus(shouldAct ? "acting" : "thinking");
    setStepSummary(shouldAct ? "Working in Chrome…" : "Thinking…");

    if (shouldAct) {
      void emitOverlayCommand({ action: "run_goal", goal: text, mode: "act" });
      void emitOverlayDraw({
        type: "drive_status",
        active: true,
        mode: extensionConnected ? "background" : "drive",
        label: extensionConnected
          ? "Rico Chrome Fast Lane · Your mouse stays free"
          : "Rico Live Control · Esc Esc to stop",
      });

      try {
        const res = await fetch("/api/desktop/live", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "run",
            goal: text,
            maxSteps: 6,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          error?: string;
          session?: LiveControlSessionSnapshot;
        };

        setLatencyMs(Math.round(performance.now() - t0));

        if (typeof data.session?.extensionConnected === "boolean") {
          setExtensionConnected(data.session.extensionConnected);
        }
        if (typeof data.session?.metrics?.totalCostUsd === "number") {
          const c = data.session.metrics.totalCostUsd;
          setCostLabel(c > 0 ? `$${c.toFixed(4)}` : "Free Tier");
        }

        const cursor = data.session?.cursor;
        if (cursor && typeof cursor.x === "number" && typeof cursor.y === "number") {
          void emitOverlayDraw({
            type: "cursor_move",
            x: cursor.x,
            y: cursor.y,
            label: cursor.label || "Rico",
            state: cursor.action === "type" ? "typing" : "clicking",
          });
          if (cursor.action === "click") {
            void emitOverlayDraw({
              type: "click_ripple",
              x: cursor.x,
              y: cursor.y,
              button: "left",
              color: "blue",
            });
          }
        }

        if (data.session?.pendingApproval) {
          const pa = data.session.pendingApproval;
          setPendingApproval({
            id: pa.id,
            title: pa.title || pa.targetLabel || pa.operation || "Sensitive action",
            detail:
              pa.reason ||
              "0 ms Safety Gate paused before executing this action.",
            riskLevel:
              pa.category === "sensitive_credential"
                ? "credential"
                : pa.category === "destructive_action"
                  ? "destructive"
                  : "financial",
          });
          setStatus("approval");
          setStepSummary(null);
          return;
        }

        const lastStep =
          data.session?.steps && data.session.steps.length > 0
            ? data.session.steps[data.session.steps.length - 1]
            : null;

        if (!res.ok || data.ok === false) {
          setStatus("error");
          setAnswerText(data.error || "Could not execute browser action.");
        } else {
          setStatus("idle");
          setAnswerText(
            data.session?.lastMessage ||
              lastStep?.summary ||
              (lastStep?.targetLabel
                ? `Done: ${lastStep.operation} on ${lastStep.targetLabel}.`
                : `Done: “${text}”.`)
          );
        }
        setStepSummary(null);
        void emitOverlayDraw({ type: "drive_status", active: false });
      } catch (err) {
        setStatus("error");
        setStepSummary(null);
        setAnswerText(
          err instanceof Error ? err.message : "Live Control request failed."
        );
        void emitOverlayDraw({ type: "drive_status", active: false });
      }
      return;
    }

    // Crisp Streaming Text-First Answer (SSE + MINIMAL thinking / Flash Lite -> ~250–400 ms TTFT)
    try {
      const res = await fetch("/api/desktop/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          spaceName: activeWindow ? `Floating Pill · ${activeWindow.title}` : "Floating Pill",
          stream: true,
          fastPill: true,
          settings: { mainModel: "Gemini 3.5 Flash Lite" },
        }),
      });
      if (res.ok && res.headers.get("content-type")?.includes("text/event-stream") && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let acc = "";
        let firstToken = false;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            try {
              const ev = JSON.parse(trimmed.slice(5).trim()) as {
                delta?: string;
                reply?: string;
                provider?: string;
              };
              if (ev.delta) {
                if (!firstToken) {
                  firstToken = true;
                  setLatencyMs(Math.round(performance.now() - t0));
                  setStepSummary(null);
                }
                acc += ev.delta;
                setAnswerText(acc);
              }
              if (ev.reply) {
                acc = ev.reply;
                setAnswerText(acc);
              }
              if (ev.provider) {
                setCostLabel(ev.provider);
              }
            } catch {
              // ignore partial chunk
            }
          }
        }
        if (!firstToken) {
          setLatencyMs(Math.round(performance.now() - t0));
        }
        setAnswerText(acc.trim() || "Ready.");
        setStatus("idle");
        setStepSummary(null);
      } else {
        const data = (await res.json()) as { reply?: string };
        setLatencyMs(Math.round(performance.now() - t0));
        setAnswerText(data.reply?.trim() || "Ready.");
        setStatus("idle");
        setStepSummary(null);
      }
    } catch {
      setStatus("error");
      setStepSummary(null);
      setAnswerText("Couldn't reach local Rico brain.");
    }
  };

  const handleApprovalDecision = async (approved: boolean) => {
    const current = pendingApproval;
    setPendingApproval(null);
    setStatus(approved ? "acting" : "idle");

    if (current) {
      void emitOverlayCommand({
        action: approved ? "approve_action" : "deny_action",
        id: current.id,
      });
    }

    try {
      await fetch("/api/desktop/live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: approved ? "approve" : "deny",
        }),
      });
      setAnswerText(
        approved
          ? `Approved: ${current?.title ?? "action"}.`
          : `Blocked: ${current?.title ?? "action"}.`
      );
    } catch {
      setAnswerText(approved ? "Approved." : "Blocked.");
    } finally {
      setStatus("idle");
      void emitOverlayDraw({ type: "drive_status", active: false });
    }
  };

  const isListeningLive =
    (liveVoice.status === "connected" || liveVoice.status === "speaking") &&
    !liveVoice.isMuted;
  const isActing =
    status === "thinking" ||
    status === "acting" ||
    status === "guiding" ||
    planRunning ||
    activeManagedTasks.length > 0;

  const statusRingClass =
    status === "approval"
      ? "ring-2 ring-[#FB7185] shadow-[0_0_16px_rgba(251,113,133,0.6)]"
      : isActing
        ? "ring-2 ring-[#38BDF8] shadow-[0_0_16px_rgba(56,189,248,0.65)]"
        : isListeningLive
          ? "ring-2 ring-[#34D399] shadow-[0_0_16px_rgba(52,211,153,0.55)]"
          : mode === "guide"
            ? "ring-2 ring-[#FBBF24] shadow-[0_0_14px_rgba(251,191,36,0.5)]"
            : "ring-1 ring-white/20";

  const themeStyle = ANSWER_THEME_STYLES[answerTheme];
  const activeTranscript = liveVoice.latestUserTranscript || heardText;

  // Clean center label in compact Voice Mode
  const voiceCenterLabel = (() => {
    if (activeManagedTasks.length > 1) {
      return `${activeManagedTasks.length} tasks running · speak anytime`;
    }
    if (activeManagedTasks.length === 1) {
      return activeManagedTasks[0].stepSummary || activeManagedTasks[0].title;
    }
    if (isActing && stepSummary) return stepSummary;
    if (liveVoice.status === "connecting") return "Connecting mic…";
    if (liveVoice.status === "error") return "Mic unavailable · click to retry or type";
    if (liveVoice.isMuted && liveVoice.isConnected) return "Muted · click mic or type";
    if (isListeningLive && activeTranscript) return `“${activeTranscript}”`;
    if (isListeningLive) return "Listening… say “open chrome”";
    return "Tap mic or start typing…";
  })();

  return (
    <div className="w-full h-full bg-transparent flex flex-col items-center pt-[10px] px-[16px] select-none">
      {/* Sleek Skydive-Style Floating Pill Capsule */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        style={{ backgroundColor: "rgba(17, 19, 25, 0.96)" }}
        className={`w-full ${
          typingMode ||
          showMoreMenu ||
          showAppNotes ||
          activeManagedTasks.length > 0 ||
          answerText ||
          pendingApproval ||
          pendingMessage
            ? "max-w-[524px]"
            : "max-w-[424px]"
        } h-[50px] rounded-full border border-white/15 px-[7px] flex items-center gap-[8px] transition-all duration-200 ${
          isActing
            ? "rico-pill-active-aura"
            : isListeningLive
              ? "shadow-[0_8px_22px_rgba(0,0,0,0.42),0_0_0_1px_rgba(52,211,153,0.35)]"
              : "shadow-[0_8px_22px_rgba(0,0,0,0.4)]"
        }`}
      >
        {/* Draggable Rico Orb */}
        <button
          type="button"
          data-tauri-drag-region
          onMouseDown={(e) => {
            if (e.button === 0) void startOverlayPillDrag();
          }}
          title="Drag Rico anywhere"
          className={`relative w-[34px] h-[34px] rounded-full bg-[#1C202B] flex items-center justify-center shrink-0 cursor-grab active:cursor-grabbing transition-all ${statusRingClass}`}
        >
          <Image
            src="/brand-rico-mark-transparent.png"
            alt="Rico"
            width={22}
            height={22}
            unoptimized
            className="pointer-events-none object-contain"
          />
          <span
            className={`absolute -bottom-[1px] -right-[1px] w-[8px] h-[8px] rounded-full border-[1.5px] border-[#111319] ${
              status === "approval"
                ? "bg-[#FB7185]"
                : isActing
                  ? "bg-[#38BDF8] rico-live-dot"
                  : isListeningLive
                    ? "bg-[#34D399] rico-live-dot"
                    : liveVoice.status === "error"
                      ? "bg-[#F59E0B]"
                      : "bg-[#64748B]"
            }`}
          />
        </button>

        {/* Center Area: Clean Live Voice Waveform + Heard Confirmation OR Inline Type Input */}
        {typingMode ? (
          <div className="flex-1 min-w-0 flex items-center gap-[6px]">
            {mode === "guide" && (
              <span className="h-[20px] px-[7px] rounded-full bg-[#FBBF24]/20 text-[#FCD34D] text-[10.5px] font-semibold flex items-center gap-[3px] shrink-0">
                <Sparkles className="w-[10px] h-[10px]" />
                Guide
              </span>
            )}
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                mode === "guide"
                  ? "Ask where to click…"
                  : planRunning || activeManagedTasks.some((t) => t.lane === "screen" && t.status === "running")
                    ? "Type to steer Rico live (instant stale-click drop)…"
                    : "Tell Rico what to do…"
              }
              className="w-full bg-transparent text-[13.5px] text-white placeholder:text-white/45 focus:outline-none"
            />
            {input.trim().length > 0 && (
              <button
                type="submit"
                aria-label="Send to Rico"
                className="w-[28px] h-[28px] rounded-full bg-[#38BDF8] hover:bg-[#0EA5E9] text-[#0B1220] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
              >
                <ArrowUp className="w-[14px] h-[14px]" strokeWidth={2.5} />
              </button>
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              if (liveVoice.status === "error" || liveVoice.status === "idle") {
                void liveVoice.connect();
              } else {
                setTypingMode(true);
              }
            }}
            title={
              liveVoice.status === "error"
                ? "Click to reconnect mic"
                : "Click to type instead (or just start typing)"
            }
            className="flex-1 min-w-0 h-[34px] px-[4px] flex items-center gap-[9px] text-left cursor-pointer group"
          >
            {/* Real-Time Reactive 5-Bar Mic Visualizer */}
            <div
              className="flex items-center gap-[2.5px] h-[18px] shrink-0"
              aria-label={isListeningLive ? "Microphone active" : "Microphone inactive"}
            >
              {WAVE_WEIGHTS.map((weight, idx) => {
                const level = isListeningLive
                  ? Math.max(0.18, Math.min(1, liveVoice.micLevel * weight * 1.45 + 0.16))
                  : liveVoice.status === "connecting"
                    ? 0.35
                    : 0.16;
                const barHeight = Math.round(level * 18);
                return (
                  <span
                    key={idx}
                    className={`w-[3px] rounded-full transition-all duration-75 ${
                      isActing
                        ? "bg-[#38BDF8]"
                        : isListeningLive
                          ? liveVoice.micLevel > 0.04
                            ? "bg-[#34D399]"
                            : "bg-[#34D399]/60"
                          : liveVoice.status === "connecting"
                            ? "bg-[#38BDF8]/70 animate-pulse"
                            : liveVoice.status === "error"
                              ? "bg-[#F59E0B]/70"
                              : "bg-white/25"
                    }`}
                    style={{ height: `${barHeight}px` }}
                  />
                );
              })}
            </div>

            {/* Live Status / Real-Time Heard Transcript */}
            <span
              className={`truncate text-[13px] font-medium transition-colors ${
                isListeningLive && activeTranscript
                  ? "text-white"
                  : liveVoice.status === "error"
                    ? "text-[#FCD34D]"
                    : isActing
                      ? "text-[#7DD3FC]"
                      : "text-white/75 group-hover:text-white"
              }`}
            >
              {voiceCenterLabel}
            </span>
          </button>
        )}

        {/* Right Minimal Controls */}
        <div className="flex items-center gap-[4px] shrink-0">
          {/* Mic Toggle (Ctrl+D) */}
          <button
            type="button"
            onClick={handleToggleVoice}
            title={
              isListeningLive
                ? "Mute microphone (Ctrl+D)"
                : liveVoice.isConnected
                  ? "Unmute microphone (Ctrl+D)"
                  : "Start listening (Ctrl+D)"
            }
            className={`w-[30px] h-[30px] rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              isListeningLive
                ? "bg-[#10B981]/25 text-[#34D399] ring-1 ring-[#34D399]/50"
                : liveVoice.status === "connecting"
                  ? "bg-[#38BDF8]/20 text-[#7DD3FC]"
                  : "bg-white/10 text-white/70 hover:bg-white/15 hover:text-white"
            }`}
          >
            {isListeningLive ? (
              <Mic className="w-[14px] h-[14px]" />
            ) : (
              <MicOff className="w-[14px] h-[14px]" />
            )}
          </button>

          {/* Toggle Type Mode */}
          <button
            type="button"
            onClick={() => {
              setTypingMode((v) => !v);
              setShowMoreMenu(false);
            }}
            title={typingMode ? "Back to voice view" : "Type a command"}
            className={`w-[30px] h-[30px] rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              typingMode
                ? "bg-white text-[#111319]"
                : "bg-white/10 text-white/70 hover:bg-white/15 hover:text-white"
            }`}
          >
            <Keyboard className="w-[14px] h-[14px]" />
          </button>

          {/* Stop Button (only shown while actively working or guiding) */}
          {(isActing || inkActive) && (
            <button
              type="button"
              onClick={handleEmergencyStop}
              title="Stop (Esc Esc)"
              className="h-[28px] px-[9px] rounded-full bg-[#EF4444] hover:bg-[#DC2626] text-white text-[11px] font-semibold flex items-center gap-[4px] transition-colors cursor-pointer"
            >
              <Square className="w-[9px] h-[9px] fill-current" />
              Stop
            </button>
          )}

          {/* Compact Overflow Menu (Act/Guide, Speak, Dock, Speed, App Notes, Workspace) */}
          <button
            type="button"
            onClick={() => {
              setShowMoreMenu((v) => !v);
              setShowAppNotes(false);
            }}
            title="More options"
            className={`w-[30px] h-[30px] rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              showMoreMenu
                ? "bg-white/20 text-white"
                : "bg-white/10 text-white/70 hover:bg-white/15 hover:text-white"
            }`}
          >
            <MoreHorizontal className="w-[14px] h-[14px]" />
          </button>

          {/* Close / Hide */}
          <button
            type="button"
            onClick={handleHide}
            title="Hide (Ctrl+Space to reopen)"
            className="w-[30px] h-[30px] rounded-full bg-white/10 hover:bg-white/20 text-white/65 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-[13.5px] h-[13.5px]" />
          </button>
        </div>
      </form>

      {/* Active Parallel Multi-Task Stack (Skydive-style non-blocking jobs) */}
      {activeManagedTasks.length > 0 && !showMoreMenu && !showAppNotes && !pendingApproval && !pendingMessage && (
        <div
          style={{ backgroundColor: "rgba(17, 19, 25, 0.95)" }}
          className="mt-[7px] w-full max-w-[524px] rounded-[14px] border border-white/15 px-[11px] py-[7px] text-white shadow-[0_10px_28px_rgba(0,0,0,0.42)] flex flex-col gap-[5px]"
        >
          {activeManagedTasks.slice(0, 4).map((task) => (
            <div
              key={task.id}
              className="flex items-center justify-between gap-[8px] text-[12px]"
            >
              <div className="flex items-center gap-[7px] min-w-0">
                <span
                  className={`w-[7px] h-[7px] rounded-full shrink-0 ${
                    task.status === "running"
                      ? task.lane === "background"
                        ? "bg-[#34D399] rico-live-dot"
                        : "bg-[#38BDF8] rico-live-dot"
                      : "bg-[#FBBF24]"
                  }`}
                />
                <span className="font-semibold text-white/95 truncate max-w-[180px]">
                  {task.title}
                </span>
                <span className="text-white/55 truncate">{task.stepSummary}</span>
              </div>
              <div className="flex items-center gap-[5px] shrink-0">
                <span className="rounded-full bg-white/10 px-[6px] py-[1px] text-[10px] text-white/70">
                  {task.status === "queued"
                    ? "Queued"
                    : task.lane === "background"
                      ? "Parallel"
                      : `${task.stepsDone}/${task.maxSteps}`}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void fetch("/api/desktop/live/tasks", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "stop", taskId: task.id }),
                    }).catch(() => {});
                  }}
                  title="Stop this task"
                  className="text-white/50 hover:text-white p-[2px] rounded-full hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-[12px] h-[12px]" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Voice Error Recovery Strip (clear feedback if mic or API fails) */}
      {liveVoice.error && !typingMode && !showMoreMenu && !pendingApproval && !pendingMessage && !answerText && (
        <div
          style={{ backgroundColor: "rgba(32, 22, 12, 0.95)" }}
          className="mt-[7px] w-full max-w-[436px] rounded-full border border-[#FBBF24]/35 px-[12px] py-[5px] flex items-center justify-between gap-[8px] text-[11.5px] text-[#FDE68A] shadow-lg"
        >
          <span className="truncate">{liveVoice.error}</span>
          <button
            type="button"
            onClick={() => void liveVoice.connect()}
            className="inline-flex items-center gap-[4px] rounded-full bg-[#FBBF24] text-[#111318] px-[9px] py-[2px] text-[11px] font-semibold shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-[10px] h-[10px]" />
            Retry
          </button>
        </div>
      )}

      {/* Clean Compact Overflow Menu */}
      {showMoreMenu && (
        <div
          style={{ backgroundColor: "rgba(17, 19, 25, 0.96)" }}
          className="mt-[8px] w-full max-w-[536px] rounded-[16px] border border-white/15 px-[12px] py-[10px] text-white shadow-[0_14px_34px_rgba(0,0,0,0.48)] flex flex-col gap-[8px]"
        >
          {/* Row 1: Mode + Voice Replies + Open Workspace */}
          <div className="flex items-center justify-between gap-[8px] flex-wrap">
            <div className="flex items-center gap-[4px]">
              <span className="text-[11px] text-white/50 mr-[2px]">Mode:</span>
              <button
                type="button"
                onClick={() => setMode("act")}
                className={`h-[24px] px-[9px] rounded-full text-[11px] font-medium cursor-pointer ${
                  mode === "act"
                    ? "bg-white text-[#111318]"
                    : "bg-white/10 text-white/75 hover:bg-white/15"
                }`}
              >
                Act
              </button>
              <button
                type="button"
                onClick={() => setMode("guide")}
                className={`h-[24px] px-[9px] rounded-full text-[11px] font-medium flex items-center gap-[4px] cursor-pointer ${
                  mode === "guide"
                    ? "bg-[#FBBF24] text-[#111318]"
                    : "bg-white/10 text-white/75 hover:bg-white/15"
                }`}
              >
                <Sparkles className="w-[10px] h-[10px]" />
                Guide
              </button>
            </div>

            <div className="flex items-center gap-[6px]">
              <button
                type="button"
                onClick={() => liveVoice.toggleSpeakReplies()}
                className={`h-[24px] px-[9px] rounded-full text-[11px] font-medium flex items-center gap-[4px] cursor-pointer ${
                  liveVoice.speakReplies
                    ? "bg-[#38BDF8]/25 text-[#7DD3FC]"
                    : "bg-white/10 text-white/75 hover:bg-white/15"
                }`}
              >
                {liveVoice.speakReplies ? (
                  <Volume2 className="w-[11px] h-[11px]" />
                ) : (
                  <VolumeX className="w-[11px] h-[11px]" />
                )}
                {liveVoice.speakReplies ? "Speak On" : "Text Only"}
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowMoreMenu(false);
                  void summonMainWorkspace();
                  void emitOverlayCommand({ action: "open_workspace" });
                }}
                className="h-[24px] px-[9px] rounded-full text-[11px] font-medium bg-white/10 hover:bg-white/15 text-white/85 flex items-center gap-[4px] cursor-pointer"
              >
                <ExternalLink className="w-[11px] h-[11px]" />
                Workspace
              </button>
            </div>
          </div>

          {/* Row 2: Dock + Cursor Speed + App Notes */}
          <div className="flex items-center justify-between gap-[6px] flex-wrap pt-[6px] border-t border-white/10">
            <div className="flex items-center gap-[4px]">
              <span className="text-[11px] text-white/50 mr-[2px]">Dock:</span>
              {(
                [
                  { id: "top-left", label: "Left" },
                  { id: "top-center", label: "Center" },
                  { id: "top-right", label: "Right" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleDock(opt.id)}
                  className={`h-[22px] px-[7px] rounded-full text-[10.5px] font-medium cursor-pointer ${
                    dock === opt.id
                      ? "bg-white text-[#111318]"
                      : "text-white/70 hover:bg-white/10"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-[4px]">
              <span className="text-[11px] text-white/50 mr-[2px]">Speed:</span>
              {(
                [
                  { id: "balanced", label: "Balanced" },
                  { id: "fast", label: "Fast" },
                  { id: "turbo", label: "Turbo" },
                ] as const
              ).map((sp) => (
                <button
                  key={sp.id}
                  type="button"
                  onClick={() => {
                    setCursorSpeed(sp.id);
                    void osSetCursorSpeed(sp.id);
                  }}
                  className={`h-[22px] px-[7px] rounded-full text-[10.5px] font-medium cursor-pointer ${
                    cursorSpeed === sp.id
                      ? "bg-[#38BDF8] text-[#09121F] font-semibold"
                      : "text-white/70 hover:bg-white/10"
                  }`}
                >
                  {sp.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setShowMoreMenu(false);
                  setShowAppNotes(true);
                }}
                className="h-[22px] px-[8px] rounded-full text-[10.5px] font-medium bg-white/10 text-white hover:bg-white/20 cursor-pointer ml-[2px]"
              >
                App Notes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Per-App Custom Instructions Quick Editor (app-notes.json) */}
      {showAppNotes && (
        <div
          style={{ backgroundColor: "rgba(17, 19, 25, 0.96)" }}
          className="mt-[8px] w-full max-w-[536px] rounded-[16px] border border-white/15 px-[14px] py-[11px] text-white shadow-[0_16px_38px_rgba(0,0,0,0.48)]"
        >
          <div className="flex items-center justify-between gap-[8px] mb-[8px]">
            <div className="flex items-center gap-[5px] flex-wrap">
              <span className="text-[11px] font-semibold text-white/60 mr-[3px]">
                Per-App Rules:
              </span>
              {["WhatsApp", "Canva", "Gmail", "Chrome", "OpenCode"].map((appLabel) => {
                const active = selectedNoteApp === appLabel;
                return (
                  <button
                    key={appLabel}
                    type="button"
                    onClick={() => {
                      setSelectedNoteApp(appLabel);
                      const key = appLabel.toLowerCase().replace(/[^a-z0-9]+/g, "");
                      setNoteDraft(appNotesMap[key]?.instructions ?? "");
                    }}
                    className={`h-[22px] px-[8px] rounded-full text-[11px] font-medium cursor-pointer transition-colors ${
                      active
                        ? "bg-[#38BDF8] text-[#09121F] font-semibold"
                        : "bg-white/10 text-white/75 hover:bg-white/15"
                    }`}
                  >
                    {appLabel}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => setShowAppNotes(false)}
              className="text-white/60 hover:text-white p-[2px] cursor-pointer"
              aria-label="Close app notes"
            >
              <X className="w-[13.5px] h-[13.5px]" />
            </button>
          </div>
          <div className="flex items-center gap-[8px]">
            <input
              type="text"
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              placeholder={`Rule loaded only when ${selectedNoteApp} is active…`}
              className="flex-1 h-[34px] rounded-[10px] bg-white/10 border border-white/15 px-[10px] text-[12.5px] text-white placeholder:text-white/40 focus:outline-none focus:border-[#38BDF8]"
            />
            <button
              type="button"
              onClick={() => {
                void fetch("/api/desktop/app-notes", {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    app: selectedNoteApp,
                    instructions: noteDraft,
                  }),
                })
                  .then((r) => (r.ok ? r.json() : null))
                  .then(
                    (data: { notes?: Record<string, { app: string; instructions: string }> } | null) => {
                      if (data?.notes) setAppNotesMap(data.notes);
                      setShowAppNotes(false);
                      setAnswerText(`Saved rule for ${selectedNoteApp}.`);
                    }
                  )
                  .catch(() => {});
              }}
              className="h-[34px] px-[12px] rounded-[10px] bg-[#38BDF8] hover:bg-[#0EA5E9] text-[#09121F] text-[12px] font-semibold cursor-pointer shrink-0"
            >
              Save
            </button>
          </div>
        </div>
      )}

      {/* 0 ms Hard Financial & Credential Safety Gate Banner */}
      {pendingApproval && (
        <div
          style={{ backgroundColor: "rgba(26, 18, 22, 0.96)" }}
          className="mt-[8px] w-full max-w-[536px] rounded-[16px] border border-[#FB7185]/45 px-[14px] py-[11px] text-white shadow-[0_16px_38px_rgba(0,0,0,0.48)]"
        >
          <div className="flex items-start justify-between gap-[12px]">
            <div className="flex items-start gap-[10px] min-w-0">
              <div className="w-[28px] h-[28px] rounded-full bg-[#FB7185]/20 text-[#FB7185] flex items-center justify-center shrink-0 mt-[1px]">
                <ShieldAlert className="w-[15px] h-[15px]" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-[8px]">
                  <span className="text-[12.5px] font-semibold text-white">
                    {pendingApproval.title}
                  </span>
                  <span className="rounded-full bg-[#FB7185]/20 px-[7px] py-[1px] text-[10px] font-semibold uppercase tracking-[0.04em] text-[#FDA4AF]">
                    Safety Gate
                  </span>
                  {pendingApproval.amount && (
                    <span className="text-[12px] font-semibold text-[#FDE68A]">
                      {pendingApproval.amount}
                    </span>
                  )}
                </div>
                <p className="mt-[2px] text-[12px] text-white/75 leading-[1.4]">
                  {pendingApproval.detail}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-[6px] shrink-0">
              <button
                type="button"
                onClick={() => void handleApprovalDecision(false)}
                className="h-[28px] px-[11px] rounded-full bg-white/10 hover:bg-white/20 text-white text-[12px] font-medium transition-colors cursor-pointer"
              >
                Deny
              </button>
              <button
                type="button"
                onClick={() => void handleApprovalDecision(true)}
                className="h-[28px] px-[12px] rounded-full bg-[#10B981] hover:bg-[#059669] text-white text-[12px] font-semibold flex items-center gap-[4px] transition-colors cursor-pointer"
              >
                <Check className="w-[13px] h-[13px]" strokeWidth={2.5} />
                Allow
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3-Second Reversible Message Countdown Pill */}
      {!pendingApproval && pendingMessage && (
        <div
          style={{ backgroundColor: "rgba(17, 19, 25, 0.96)" }}
          className="mt-[8px] w-full max-w-[536px] rounded-[16px] border border-[#38BDF8]/40 px-[14px] py-[10px] text-white shadow-[0_16px_38px_rgba(0,0,0,0.48)]"
        >
          <div className="flex items-center justify-between gap-[12px]">
            <div className="min-w-0">
              <div className="text-[12px] font-semibold text-[#7DD3FC]">
                Sending on {pendingMessage.app} to {pendingMessage.recipient} in{" "}
                {Math.ceil(msgCountdown)}s…
              </div>
              <div className="mt-[2px] text-[12.5px] text-white/90 truncate">
                “{pendingMessage.message}”
              </div>
            </div>
            <div className="flex items-center gap-[6px] shrink-0">
              <button
                type="button"
                onClick={() => {
                  const cancelId = pendingMessage.id;
                  setPendingMessage(null);
                  void emitOverlayCommand({ action: "cancel_message", id: cancelId });
                  void fetch("/api/desktop/live/plan", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "cancel_message", id: cancelId }),
                  }).catch(() => {});
                  setAnswerText("Message cancelled.");
                }}
                className="h-[28px] px-[11px] rounded-full bg-white/10 hover:bg-white/20 text-white text-[11.5px] font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const sendId = pendingMessage.id;
                  const recipient = pendingMessage.recipient;
                  const app = pendingMessage.app;
                  setPendingMessage(null);
                  void emitOverlayCommand({ action: "send_message_now", id: sendId });
                  void fetch("/api/desktop/live/plan", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "confirm_message", id: sendId }),
                  }).catch(() => {});
                  setAnswerText(`Sent to ${recipient} on ${app}.`);
                }}
                className="h-[28px] px-[12px] rounded-full bg-[#38BDF8] hover:bg-[#0EA5E9] text-[#09121F] text-[11.5px] font-semibold cursor-pointer"
              >
                Send Now
              </button>
            </div>
          </div>
          <div className="mt-[7px] h-[3px] w-full rounded-full bg-white/15 overflow-hidden">
            <div
              className="h-full bg-[#38BDF8] transition-all duration-100"
              style={{
                width: `${Math.max(
                  0,
                  Math.min(
                    100,
                    (msgCountdown / Math.max(1, pendingMessage.totalSeconds)) * 100
                  )
                )}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Crisp On-Screen Confirmation / Text Answer Card */}
      {!pendingApproval && !pendingMessage && !showMoreMenu && !showAppNotes && answerText && (
        <div
          onMouseEnter={() => setAnswerHovered(true)}
          onMouseLeave={() => setAnswerHovered(false)}
          className={`mt-[8px] w-full max-w-[524px] rounded-[16px] border px-[14px] py-[10px] shadow-[0_8px_22px_rgba(0,0,0,0.38)] transition-colors ${themeStyle.card}`}
        >
          <div className="flex items-start justify-between gap-[10px]">
            <div className="min-w-0 flex-1">
              {heardText && (
                <div className={`text-[11px] mb-[2px] truncate ${themeStyle.meta}`}>
                  Heard: “{heardText}”
                </div>
              )}
              <div className="flex items-start gap-[6px]">
                {status !== "error" && (
                  <span className="mt-[3px] w-[14px] h-[14px] rounded-full bg-[#10B981]/20 text-[#34D399] flex items-center justify-center shrink-0">
                    <Check className="w-[9.5px] h-[9.5px]" strokeWidth={3} />
                  </span>
                )}
                <p className="text-[13px] leading-[1.45] font-medium whitespace-pre-wrap break-words">
                  {answerText}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setAnswerText(null);
                setHeardText(null);
              }}
              aria-label="Dismiss"
              className="opacity-60 hover:opacity-100 p-[3px] rounded-full transition-opacity cursor-pointer shrink-0"
            >
              <X className="w-[13px] h-[13px]" />
            </button>
          </div>
          <div
            className={`mt-[7px] flex items-center justify-between gap-[10px] text-[10.5px] ${themeStyle.meta}`}
          >
            <div className="flex items-center gap-[6px]">
              <span>
                {latencyMs !== null ? `${latencyMs} ms` : "Instant"} · {costLabel}
              </span>
              {extensionConnected && (
                <span className="text-[#34D399] font-medium">· Chrome paired</span>
              )}
            </div>
            <div className="flex items-center gap-[8px]">
              {inkActive && (
                <button
                  type="button"
                  onClick={handleClearInk}
                  className="inline-flex items-center gap-[4px] rounded-full bg-white/10 px-[8px] py-[2px] font-medium hover:opacity-100 cursor-pointer"
                >
                  <Eraser className="w-[10.5px] h-[10.5px]" />
                  Clear ink
                </button>
              )}
              <div className="flex items-center gap-[5px]" title="Answer bubble color">
                {(
                  ["obsidian", "frost", "midnight", "amber"] as OverlayAnswerTheme[]
                ).map((themeKey) => (
                  <button
                    key={themeKey}
                    type="button"
                    aria-label={`${ANSWER_THEME_STYLES[themeKey].label} theme`}
                    onClick={() => setAnswerTheme(themeKey)}
                    className={`w-[10px] h-[10px] rounded-full cursor-pointer transition-transform ${
                      ANSWER_THEME_STYLES[themeKey].dot
                    } ${
                      answerTheme === themeKey
                        ? "ring-2 scale-110"
                        : "opacity-65 hover:opacity-100"
                    }`}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
