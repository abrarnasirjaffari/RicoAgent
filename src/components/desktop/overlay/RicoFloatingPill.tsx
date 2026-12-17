"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowUp,
  Check,
  Eraser,
  ExternalLink,
  Mic,
  MicOff,
  ShieldAlert,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { LiveControlSessionSnapshot } from "@/lib/live/types";
import { useGeminiLiveVoice } from "@/components/desktop/useGeminiLiveVoice";
import { isTauriDesktopRuntime } from "@/components/desktop/vaultClient";
import {
  osGetStatus,
  osLaunchApp,
  osSetCursorSpeed,
  osTriggerEmergencyStop,
  parseDirectOsAppCommand,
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

const PILL_WIDTH = 680;
const PILL_COMPACT_HEIGHT = 76;

const ANSWER_THEME_STYLES: Record<
  OverlayAnswerTheme,
  { card: string; meta: string; dot: string; label: string }
> = {
  obsidian: {
    card: "bg-[#111318]/94 text-white border-white/12",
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

function looksLikeBrowserOrActionGoal(text: string): boolean {
  return /\b(open|go to|visit|navigate|click|scroll|search|fill|apply|type|press|message|whatsapp|canva|stripe|aws|gmail|tab|reload|back|submit|buy|checkout)\b/i.test(
    text
  );
}

function looksLikeMultiStepPlanGoal(text: string): boolean {
  const clean = text.trim();
  if (/\bwhats\s?app\b/i.test(clean) && /\b(message|write|send|text|say)\b/i.test(clean)) {
    return true;
  }
  if (/\bcanva\b/i.test(clean)) return true;
  if (/\b(open|launch|go to)\b.+\b(and|then|,)\b/i.test(clean)) return true;
  return false;
}

export function RicoFloatingPill() {
  const [input, setInput] = useState("");
  const [mode, setMode] = useState<OverlayMode>("act");
  const [status, setStatus] = useState<OverlayStatus>("idle");
  const [answerText, setAnswerText] = useState<string | null>(null);
  const [answerTheme, setAnswerTheme] = useState<OverlayAnswerTheme>("obsidian");
  const [stepSummary, setStepSummary] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [costLabel, setCostLabel] = useState<string>("$0.00 Free Tier");
  const [extensionConnected, setExtensionConnected] = useState(false);
  const [dock, setDock] = useState<OverlayDockPosition>("top-center");
  const [cursorSpeed, setCursorSpeed] = useState<OsCursorSpeed>("fast");
  const [showDockMenu, setShowDockMenu] = useState(false);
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

  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastEscRef = useRef<number>(0);

  useEffect(() => {
    document.documentElement.classList.add("rico-overlay-transparent");
    window.setTimeout(() => inputRef.current?.focus(), 60);
    return () => {
      document.documentElement.classList.remove("rico-overlay-transparent");
    };
  }, []);

  // Hydrate OS cursor speed & poll extension connection status softly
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
    const timer = window.setInterval(() => void probe(), 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  // Live voice hook (gemini-live-1, silent text-first by default)
  const liveVoice = useGeminiLiveVoice({
    memoryMd: "",
    soulMd: "",
    onNotify: (msg) => {
      setStepSummary(msg);
    },
    onToolExecuted: (summary) => {
      setAnswerText(summary);
      setStatus("idle");
    },
  });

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

  // Poll active Continuous 20–50 Step Streaming Planner while running
  useEffect(() => {
    if (!planRunning) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch("/api/desktop/live/plan", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          ok?: boolean;
          plan?: {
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
          };
        };
        const p = data.plan;
        if (!p || cancelled) return;

        setExtensionConnected(p.extensionConnected);
        if (p.totalCostUsd > 0) {
          setCostLabel(`$${p.totalCostUsd.toFixed(4)} est.`);
        }

        if (p.status === "running") {
          setStatus("acting");
          setStepSummary(
            `Step ${p.currentStep}/${p.maxSteps} · ${p.lastMessage} (type here to steer live)`
          );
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
      } catch {
        // ignore poll blip
      }
    };
    const timer = window.setInterval(() => void poll(), 350);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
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

  // Dynamically resize the native Tauri pill window so transparent areas never block apps below
  useEffect(() => {
    let targetHeight = PILL_COMPACT_HEIGHT;
    if (pendingApproval) {
      targetHeight = 228;
    } else if (pendingMessage) {
      targetHeight = 204;
    } else if (showAppNotes) {
      targetHeight = 250;
    } else if (answerText) {
      const lines = Math.min(5, Math.ceil(answerText.length / 72));
      targetHeight = 148 + lines * 18;
    } else if (showDockMenu) {
      targetHeight = 128;
    } else if (stepSummary && status !== "idle") {
      targetHeight = 114;
    }
    void resizeOverlayPill(PILL_WIDTH, targetHeight);
  }, [
    answerText,
    pendingApproval,
    pendingMessage,
    showAppNotes,
    showDockMenu,
    stepSummary,
    status,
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
    setAnswerText("Stopped — all active Rico actions halted.");
  }, [liveVoice]);

  // Listen for OS-wide Esc Esc Emergency Stop & Instant Mouse/Keyboard User Takeover from Rust
  useEffect(() => {
    if (!isTauriDesktopRuntime()) return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    void (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (disposed) return;
        const u1 = await listen("rico://emergency-stop", () => {
          setStatus("idle");
          setStepSummary(null);
          setPendingApproval(null);
          setPendingMessage(null);
          setInkActive(false);
          liveVoice.disconnect();
        });
        const u2 = await listen<{ detail?: string }>("rico://user-takeover", (ev) => {
          setStatus("idle");
          setStepSummary(null);
          setAnswerText(
            `Paused — you took control (${ev.payload?.detail || "input detected"}).`
          );
        });
        unlisteners.push(u1, u2);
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
  }, [liveVoice]);

  const handleToggleVoice = useCallback(() => {
    if (liveVoice.status === "connected" || liveVoice.status === "connecting") {
      liveVoice.disconnect();
      setStatus("idle");
      setStepSummary(null);
    } else {
      setStatus("listening");
      setStepSummary("Connecting Gemini Live 1 (Text-First)…");
      void liveVoice.connect();
    }
  }, [liveVoice]);

  // Keyboard shortcuts: Ctrl+D toggles Voice/Type, Esc Esc triggers global Emergency Stop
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
        } else {
          lastEscRef.current = now;
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleEmergencyStop, handleToggleVoice]);

  const handleDock = (nextDock: OverlayDockPosition) => {
    setDock(nextDock);
    setShowDockMenu(false);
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

    // Instant voice-silence command
    if (/^(stop talking|don'?t talk|be quiet|just do the work)$/i.test(text)) {
      if (liveVoice.speakReplies) {
        liveVoice.toggleSpeakReplies();
      }
      setInput("");
      setAnswerText("Silent Text-Only mode active.");
      return;
    }

    setInput("");
    setShowDockMenu(false);
    setPendingApproval(null);
    const t0 = performance.now();

    if (mode === "guide") {
      setStatus("guiding");
      setStepSummary("Finding the best visual cue…");
      setInkActive(true);

      const screenW = typeof window !== "undefined" ? window.screen.availWidth || 1440 : 1440;
      const screenH = typeof window !== "undefined" ? window.screen.availHeight || 900 : 900;
      const targetX = Math.round(screenW * 0.56);
      const targetY = Math.round(screenH * 0.34);

      void emitOverlayDraw({
        type: "drive_status",
        active: true,
        mode: "guide",
        label: "Rico Guide Mode · Showing you where to click (no auto-clicks)",
      });
      void emitOverlayDraw({
        type: "guide_circle",
        x: targetX,
        y: targetY,
        radius: 44,
        color: "amber",
        label: "Step 1",
        durationMs: 12000,
      });
      void emitOverlayDraw({
        type: "guide_arrow",
        fromX: targetX - 135,
        fromY: targetY - 82,
        toX: targetX - 46,
        toY: targetY - 22,
        color: "amber",
        durationMs: 12000,
      });

      try {
        const res = await fetch("/api/desktop/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: `[GUIDE MODE — Reply in 1–2 super short actionable sentences explaining where to click without doing it]: ${text}`,
            spaceName: "Live Guide",
            settings: { mainModel: "Gemini 4 Hydrogen (Free Tier)" },
          }),
        });
        const data = (await res.json()) as { reply?: string; provider?: string };
        const reply =
          data.reply?.trim() ||
          "Follow the highlighted amber ring on screen to complete this step.";
        const ms = Math.round(performance.now() - t0);
        setLatencyMs(ms);
        setAnswerText(reply);
        setStepSummary(null);
        setStatus("idle");
        void emitOverlayDraw({
          type: "guide_note",
          x: Math.min(screenW - 350, targetX + 62),
          y: Math.max(96, targetY - 28),
          title: "Rico Guide",
          text: reply,
          theme: answerTheme,
          durationMs: 12000,
        });
      } catch {
        setStatus("idle");
        setAnswerText("Guide highlight placed on screen.");
      }
      return;
    }

    // Act Mode: check 0 ms native Whole-PC App Launcher first ("open chrome", "open whatsapp", "open excel", etc.)
    const directOsApp = parseDirectOsAppCommand(text);
    if (directOsApp) {
      setStatus("acting");
      setStepSummary(`Opening ${directOsApp.app}…`);
      const launchRes = await osLaunchApp(directOsApp.app, directOsApp.arg);
      if (launchRes) {
        setLatencyMs(Math.round(performance.now() - t0));
        setCostLabel("$0.00 Local OS");
        setAnswerText(launchRes.message);
        setStatus(launchRes.ok ? "idle" : "error");
        setStepSummary(null);
        return;
      }
    }

    // Live Mid-Task Steering ("Keep Focus in Rico"): redirect an active plan without restarting!
    if (planRunning || pendingMessage) {
      setStepSummary(`Steering live: "${text}"…`);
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

    // Multi-step Whole-PC + Real Chrome Streaming Planner (WhatsApp, Canva, compound tasks)
    if (looksLikeMultiStepPlanGoal(text)) {
      setStatus("acting");
      setAnswerText(null);
      setStepSummary(`Starting continuous plan: "${text}"…`);
      void emitOverlayDraw({
        type: "drive_status",
        active: true,
        mode: extensionConnected ? "background" : "drive",
        label: "Rico Multi-Step Planner · Type in pill to steer live · Esc Esc to stop",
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

    // Route browser/action instructions straight to Live Control Fast Hands,
    // or crisp on-screen Q&A straight to Gemini 4 Hydrogen
    const shouldAct = looksLikeBrowserOrActionGoal(text);
    setStatus(shouldAct ? "acting" : "thinking");
    setStepSummary(
      shouldAct
        ? extensionConnected
          ? "Running Fast Hands in your Chrome…"
          : "Running Fast Hands + Eyes…"
        : "Thinking with Gemini 4 Hydrogen…"
    );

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

        const ms = Math.round(performance.now() - t0);
        setLatencyMs(ms);

        if (typeof data.session?.extensionConnected === "boolean") {
          setExtensionConnected(data.session.extensionConnected);
        }
        if (typeof data.session?.metrics?.totalCostUsd === "number") {
          const c = data.session.metrics.totalCostUsd;
          setCostLabel(c > 0 ? `$${c.toFixed(4)} est.` : "$0.00 Free Tier");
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
                : `Completed: "${text}".`)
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

    // Crisp Text-First Answer (Gemini 4 Hydrogen)
    try {
      const res = await fetch("/api/desktop/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          spaceName: "Floating Pill",
          settings: { mainModel: "Gemini 4 Hydrogen (Free Tier)" },
        }),
      });
      const data = (await res.json()) as { reply?: string; provider?: string };
      setLatencyMs(Math.round(performance.now() - t0));
      setAnswerText(data.reply?.trim() || "Ready.");
      setStatus("idle");
      setStepSummary(null);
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
          : `Denied and blocked: ${current?.title ?? "action"}.`
      );
    } catch {
      setAnswerText(approved ? "Approval sent." : "Action blocked.");
    } finally {
      setStatus("idle");
      void emitOverlayDraw({ type: "drive_status", active: false });
    }
  };

  const isBusy =
    status === "thinking" ||
    status === "acting" ||
    status === "guiding" ||
    liveVoice.status === "connected" ||
    liveVoice.status === "connecting";

  const statusRingClass =
    status === "approval"
      ? "ring-2 ring-[#FB7185] shadow-[0_0_16px_rgba(251,113,133,0.65)]"
      : status === "listening" || liveVoice.status === "connected"
        ? "ring-2 ring-[#34D399] shadow-[0_0_16px_rgba(52,211,153,0.65)]"
        : status === "guiding" || mode === "guide"
          ? "ring-2 ring-[#FBBF24] shadow-[0_0_14px_rgba(251,191,36,0.55)]"
          : status === "acting" || status === "thinking"
            ? "ring-2 ring-[#38BDF8] shadow-[0_0_16px_rgba(56,189,248,0.7)]"
            : "ring-1 ring-white/20";

  const themeStyle = ANSWER_THEME_STYLES[answerTheme];

  return (
    <div className="w-full h-full bg-transparent flex flex-col items-center pt-[8px] px-[10px] select-none">
      {/* Main Animated Floating Pill Capsule */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className={`w-full max-w-[656px] h-[52px] rounded-full bg-[#111318]/94 backdrop-blur-2xl border border-white/14 px-[8px] flex items-center gap-[8px] transition-all duration-200 ${
          isBusy
            ? "rico-pill-active-aura"
            : "shadow-[0_12px_34px_rgba(9,13,24,0.38)]"
        }`}
      >
        {/* Draggable Rico Avatar Handle */}
        <button
          type="button"
          data-tauri-drag-region
          onMouseDown={(e) => {
            if (e.button === 0) void startOverlayPillDrag();
          }}
          title="Drag Rico Pill anywhere on screen"
          className={`relative w-[36px] h-[36px] rounded-full bg-[#1B1F29] flex items-center justify-center shrink-0 cursor-grab active:cursor-grabbing transition-all ${statusRingClass}`}
        >
          <Image
            src="/brand-rico-mark-transparent.png"
            alt="Rico"
            width={24}
            height={24}
            unoptimized
            className="pointer-events-none object-contain"
          />
          <span
            className={`absolute -bottom-[1px] -right-[1px] w-[9px] h-[9px] rounded-full border-[1.5px] border-[#111318] ${
              status === "approval"
                ? "bg-[#FB7185]"
                : liveVoice.status === "connected"
                  ? "bg-[#34D399] rico-live-dot"
                  : mode === "guide"
                    ? "bg-[#FBBF24]"
                    : extensionConnected
                      ? "bg-[#38BDF8]"
                      : "bg-[#94A3B8]"
            }`}
          />
        </button>

        {/* Compact Act / Guide Mode Switcher */}
        <div className="flex items-center rounded-full bg-white/[0.07] p-[2px] shrink-0">
          <button
            type="button"
            onClick={() => setMode("act")}
            className={`h-[26px] px-[9px] rounded-full text-[11.5px] font-medium transition-colors cursor-pointer ${
              mode === "act"
                ? "bg-white text-[#111318] shadow-sm"
                : "text-white/68 hover:text-white"
            }`}
          >
            Act
          </button>
          <button
            type="button"
            onClick={() => setMode("guide")}
            title="Guide Mode: circle & point on screen without clicking"
            className={`h-[26px] px-[9px] rounded-full text-[11.5px] font-medium flex items-center gap-[4px] transition-colors cursor-pointer ${
              mode === "guide"
                ? "bg-[#FBBF24] text-[#111318] shadow-sm"
                : "text-white/68 hover:text-white"
            }`}
          >
            <Sparkles className="w-[11px] h-[11px]" />
            Guide
          </button>
        </div>

        {/* Text-First Command Input */}
        <div className="flex-1 min-w-0 flex items-center gap-[6px]">
          {liveVoice.status === "connected" && (
            <div className="flex items-center gap-[2px] h-[16px] shrink-0">
              {[0, 1, 2].map((i) => (
                <span
                  key={i}
                  className="w-[2.5px] h-full rounded-full bg-[#34D399]"
                  style={{
                    animation: `rico-voice-bar 720ms ease-in-out ${i * 140}ms infinite`,
                  }}
                />
              ))}
            </div>
          )}
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              mode === "guide"
                ? "Ask how to do something on screen… (shows ink)"
                : liveVoice.status === "connected"
                  ? "Listening (Ctrl+D) or type to steer Rico…"
                  : "Tell Rico what to do… (Ctrl+D voice)"
            }
            className="w-full bg-transparent text-[13.5px] text-white placeholder:text-white/46 focus:outline-none"
          />
        </div>

        {/* Send / Submit */}
        {input.trim().length > 0 && (
          <button
            type="submit"
            aria-label="Send to Rico"
            className="w-[30px] h-[30px] rounded-full bg-[#38BDF8] hover:bg-[#0EA5E9] text-[#0B1220] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
          >
            <ArrowUp className="w-[15px] h-[15px]" strokeWidth={2.4} />
          </button>
        )}

        {/* Voice Toggle (Ctrl+D) */}
        <button
          type="button"
          onClick={handleToggleVoice}
          title="Toggle Voice Input (Ctrl+D)"
          className={`w-[32px] h-[32px] rounded-full flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
            liveVoice.status === "connected"
              ? "bg-[#10B981]/24 text-[#34D399] ring-1 ring-[#34D399]/50"
              : "bg-white/[0.08] text-white/75 hover:bg-white/[0.15] hover:text-white"
          }`}
        >
          {liveVoice.status === "connected" ? (
            <Mic className="w-[14.5px] h-[14.5px]" />
          ) : (
            <MicOff className="w-[14.5px] h-[14.5px]" />
          )}
        </button>

        {/* Speak Replies Opt-In Toggle (OFF by default — Text-First!) */}
        {liveVoice.status === "connected" && (
          <button
            type="button"
            onClick={() => liveVoice.toggleSpeakReplies()}
            title={
              liveVoice.speakReplies
                ? "Spoken replies ON (click for faster Text-Only)"
                : "Text-Only mode (faster; click to turn Speak On)"
            }
            className={`w-[30px] h-[30px] rounded-full flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
              liveVoice.speakReplies
                ? "bg-[#38BDF8]/25 text-[#7DD3FC]"
                : "bg-white/[0.07] text-white/55 hover:text-white"
            }`}
          >
            {liveVoice.speakReplies ? (
              <Volume2 className="w-[14px] h-[14px]" />
            ) : (
              <VolumeX className="w-[14px] h-[14px]" />
            )}
          </button>
        )}

        {/* Stop Button (visible while active or guiding) */}
        {(isBusy || inkActive) && (
          <button
            type="button"
            onClick={handleEmergencyStop}
            title="Emergency Stop (Esc Esc)"
            className="h-[30px] px-[10px] rounded-full bg-[#EF4444] hover:bg-[#DC2626] text-white text-[11.5px] font-semibold flex items-center gap-[4px] shrink-0 transition-colors cursor-pointer"
          >
            <Square className="w-[10px] h-[10px] fill-current" />
            Stop
          </button>
        )}

        {/* Dock Position & Workspace Controls */}
        <button
          type="button"
          onClick={() => setShowDockMenu((v) => !v)}
          title="Snap pill position (Left / Center / Right)"
          className="w-[30px] h-[30px] rounded-full bg-white/[0.07] hover:bg-white/[0.15] text-white/70 hover:text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer"
        >
          {dock === "top-left" ? (
            <AlignLeft className="w-[13.5px] h-[13.5px]" />
          ) : dock === "top-right" ? (
            <AlignRight className="w-[13.5px] h-[13.5px]" />
          ) : (
            <AlignCenter className="w-[13.5px] h-[13.5px]" />
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            void summonMainWorkspace();
            void emitOverlayCommand({ action: "open_workspace" });
          }}
          title="Open Main Rico Workspace"
          className="w-[30px] h-[30px] rounded-full bg-white/[0.07] hover:bg-white/[0.15] text-white/70 hover:text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer"
        >
          <ExternalLink className="w-[13.5px] h-[13.5px]" />
        </button>

        {/* Minimize / Hide Pill */}
        <button
          type="button"
          onClick={() => void hideLiveOverlay()}
          title="Hide Floating Pill (Ctrl+Space to reopen)"
          className="w-[30px] h-[30px] rounded-full bg-white/[0.07] hover:bg-white/[0.16] text-white/65 hover:text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer"
        >
          <X className="w-[14px] h-[14px]" />
        </button>
      </form>

      {/* Quick Dock & Cursor Speed Strip */}
      {showDockMenu && (
        <div className="mt-[8px] rounded-full bg-[#111318]/94 backdrop-blur-xl border border-white/14 px-[10px] py-[5px] flex flex-wrap items-center justify-center gap-[6px] shadow-[0_10px_28px_rgba(0,0,0,0.36)]">
          <span className="text-[11px] text-white/50 px-[3px]">Dock:</span>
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
              className={`h-[24px] px-[8px] rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                dock === opt.id
                  ? "bg-white text-[#111318]"
                  : "text-white/75 hover:bg-white/10"
              }`}
            >
              {opt.label}
            </button>
          ))}
          <span className="w-[1px] h-[14px] bg-white/15 mx-[2px]" />
          <span className="text-[11px] text-white/50 px-[3px]">Cursor:</span>
          {(
            [
              { id: "deliberate", label: "Deliberate" },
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
              className={`h-[24px] px-[8px] rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                cursorSpeed === sp.id
                  ? "bg-[#38BDF8] text-[#09121F] font-semibold"
                  : "text-white/75 hover:bg-white/10"
              }`}
            >
              {sp.label}
            </button>
          ))}
          <span className="w-[1px] h-[14px] bg-white/15 mx-[2px]" />
          <button
            type="button"
            onClick={() => {
              setShowAppNotes((v) => !v);
              setShowDockMenu(false);
            }}
            className="h-[24px] px-[9px] rounded-full text-[11px] font-medium bg-white/10 text-white hover:bg-white/20 transition-colors cursor-pointer"
          >
            App Notes
          </button>
        </div>
      )}

      {/* Per-App Custom Instructions Quick Editor (app-notes.json) */}
      {showAppNotes && (
        <div className="mt-[8px] w-full max-w-[656px] rounded-[18px] bg-[#111318]/96 backdrop-blur-2xl border border-white/14 px-[14px] py-[11px] text-white shadow-[0_16px_38px_rgba(0,0,0,0.44)]">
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
                        : "bg-white/10 text-white/75 hover:bg-white/18"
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
              placeholder={`Custom instruction loaded only when ${selectedNoteApp} is active…`}
              className="flex-1 h-[34px] rounded-[10px] bg-white/[0.07] border border-white/12 px-[10px] text-[12.5px] text-white placeholder:text-white/40 focus:outline-none focus:border-[#38BDF8]"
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
                      setAnswerText(`Saved custom rule for ${selectedNoteApp} (app-notes.json).`);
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

      {/* Subtle Live Working Step Strip */}
      {!pendingApproval && !pendingMessage && !answerText && stepSummary && status !== "idle" && (
        <div className="mt-[8px] rounded-full bg-[#111318]/88 backdrop-blur-xl border border-white/12 px-[13px] py-[5px] flex items-center gap-[8px] text-[12px] text-white/85 shadow-lg">
          <span className="w-[6px] h-[6px] rounded-full bg-[#38BDF8] rico-live-dot" />
          <span className="truncate max-w-[520px]">{stepSummary}</span>
        </div>
      )}

      {/* 0 ms Hard Financial & Credential Safety Gate Banner */}
      {pendingApproval && (
        <div className="mt-[8px] w-full max-w-[656px] rounded-[18px] bg-[#1A1216]/96 backdrop-blur-2xl border border-[#FB7185]/45 px-[15px] py-[12px] text-white shadow-[0_16px_38px_rgba(0,0,0,0.48)]">
          <div className="flex items-start justify-between gap-[12px]">
            <div className="flex items-start gap-[10px] min-w-0">
              <div className="w-[30px] h-[30px] rounded-full bg-[#FB7185]/18 text-[#FB7185] flex items-center justify-center shrink-0 mt-[1px]">
                <ShieldAlert className="w-[16px] h-[16px]" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-[8px]">
                  <span className="text-[12.5px] font-semibold text-white">
                    {pendingApproval.title}
                  </span>
                  <span className="rounded-full bg-[#FB7185]/20 px-[7px] py-[1px] text-[10.5px] font-semibold uppercase tracking-[0.04em] text-[#FDA4AF]">
                    0 ms Safety Gate
                  </span>
                  {pendingApproval.amount && (
                    <span className="text-[12px] font-semibold text-[#FDE68A]">
                      {pendingApproval.amount}
                    </span>
                  )}
                </div>
                <p className="mt-[3px] text-[12px] text-white/74 leading-[1.4]">
                  {pendingApproval.detail}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-[6px] shrink-0">
              <button
                type="button"
                onClick={() => void handleApprovalDecision(false)}
                className="h-[30px] px-[12px] rounded-full bg-white/10 hover:bg-white/18 text-white text-[12px] font-medium transition-colors cursor-pointer"
              >
                Deny
              </button>
              <button
                type="button"
                onClick={() => void handleApprovalDecision(true)}
                className="h-[30px] px-[13px] rounded-full bg-[#10B981] hover:bg-[#059669] text-white text-[12px] font-semibold flex items-center gap-[5px] transition-colors cursor-pointer"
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
        <div className="mt-[8px] w-full max-w-[656px] rounded-[18px] bg-[#111318]/95 backdrop-blur-2xl border border-[#38BDF8]/38 px-[15px] py-[11px] text-white shadow-[0_16px_38px_rgba(0,0,0,0.46)]">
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
                  setAnswerText("Message cancelled (draft left unsent).");
                }}
                className="h-[28px] px-[11px] rounded-full bg-white/10 hover:bg-white/18 text-white text-[11.5px] font-medium cursor-pointer"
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
          <div className="mt-[8px] h-[3px] w-full rounded-full bg-white/12 overflow-hidden">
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

      {/* Default Crisp On-Screen Text Answer Bubble (Customizable Color Theme) */}
      {!pendingApproval && !pendingMessage && answerText && (
        <div
          className={`mt-[8px] w-full max-w-[656px] rounded-[18px] border backdrop-blur-2xl px-[15px] py-[11px] shadow-[0_14px_34px_rgba(9,13,24,0.34)] transition-colors ${themeStyle.card}`}
        >
          <div className="flex items-start justify-between gap-[10px]">
            <p className="text-[13px] leading-[1.45] font-medium whitespace-pre-wrap break-words">
              {answerText}
            </p>
            <button
              type="button"
              onClick={() => setAnswerText(null)}
              aria-label="Dismiss answer"
              className="opacity-60 hover:opacity-100 p-[3px] rounded-full transition-opacity cursor-pointer shrink-0"
            >
              <X className="w-[13.5px] h-[13.5px]" />
            </button>
          </div>
          <div
            className={`mt-[8px] flex items-center justify-between gap-[10px] text-[11px] ${themeStyle.meta}`}
          >
            <div className="flex items-center gap-[8px]">
              <span>
                {latencyMs !== null ? `${latencyMs} ms` : "Instant"} · {costLabel}
              </span>
              {extensionConnected && (
                <span className="text-[#34D399] font-medium">
                  · Your Chrome paired
                </span>
              )}
            </div>
            <div className="flex items-center gap-[8px]">
              {inkActive && (
                <button
                  type="button"
                  onClick={handleClearInk}
                  className="inline-flex items-center gap-[4px] rounded-full bg-current/10 px-[8px] py-[2px] font-medium hover:opacity-100 cursor-pointer"
                >
                  <Eraser className="w-[11px] h-[11px]" />
                  Clear ink
                </button>
              )}
              <div
                className="flex items-center gap-[5px]"
                title="Customize answer bubble color"
              >
                {(
                  ["obsidian", "frost", "midnight", "amber"] as OverlayAnswerTheme[]
                ).map((themeKey) => (
                  <button
                    key={themeKey}
                    type="button"
                    aria-label={`${ANSWER_THEME_STYLES[themeKey].label} answer theme`}
                    onClick={() => setAnswerTheme(themeKey)}
                    className={`w-[11px] h-[11px] rounded-full cursor-pointer transition-transform ${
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
