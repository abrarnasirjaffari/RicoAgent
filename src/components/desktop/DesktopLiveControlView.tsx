"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import {
  ArrowRight,
  Check,
  Eye,
  Gauge,
  Globe,
  Hand,
  Mic,
  MicOff,
  Monitor,
  MousePointerClick,
  PanelLeft,
  PanelRight,
  Phone,
  PhoneOff,
  PictureInPicture2,
  Play,
  RotateCw,
  ShieldAlert,
  Sparkles,
  Square,
  StepForward,
  Volume2,
  VolumeX,
  X,
  Zap,
} from "lucide-react";
import type {
  BrowserSpeedMode,
  EyesMode,
  LiveControlSessionSnapshot,
} from "@/lib/live/types";
import { LiveControlIcon } from "./BrandIcons";
import {
  emitOverlayState,
  toggleLiveOverlay,
} from "./overlay/overlayClient";
import { isTauriDesktopRuntime } from "./vaultClient";
import type {
  LiveVoiceStatus,
  LiveVoiceTranscriptItem,
} from "./useGeminiLiveVoice";

interface DesktopLiveControlViewProps {
  memoryMd: string;
  isSidebarOpen: boolean;
  onOpenSidebar: () => void;
  isDrawerOpen: boolean;
  onOpenDrawer: () => void;
  isCallActive: boolean;
  voiceStatus?: LiveVoiceStatus;
  voiceMuted?: boolean;
  voiceSpeakReplies?: boolean;
  voiceMicLevel?: number;
  voiceTranscripts?: LiveVoiceTranscriptItem[];
  onToggleCall: () => void;
  onToggleVoiceMute?: () => void;
  onToggleVoiceSpeak?: () => void;
  onFrameUpdated?: (base64: string | null, updatedAt: number | null) => void;
  onExitLiveControl: () => void;
  onActivityLogged?: (title: string, description: string, isSafety?: boolean) => void;
  onNotify?: (msg: string) => void;
}

const QUICK_SITES = [
  { label: "Sandbox Test", url: "rico://sandbox" },
  { label: "Canva", url: "https://www.canva.com" },
  { label: "Stripe", url: "https://stripe.com" },
  { label: "AWS Activate", url: "https://aws.amazon.com/startups/credits" },
  { label: "Hacker News", url: "https://news.ycombinator.com" },
];

const QUICK_PROMPTS = [
  "Fill the startup form from my memory",
  "Click Pay $99.00 Now to test 0ms guardrail",
  "Save the startup profile draft",
];

export function DesktopLiveControlView({
  memoryMd,
  isSidebarOpen,
  onOpenSidebar,
  isDrawerOpen,
  onOpenDrawer,
  isCallActive,
  voiceStatus = "idle",
  voiceMuted = false,
  voiceSpeakReplies = false,
  voiceMicLevel = 0,
  voiceTranscripts = [],
  onToggleCall,
  onToggleVoiceMute,
  onToggleVoiceSpeak,
  onFrameUpdated,
  onExitLiveControl,
  onActivityLogged,
  onNotify,
}: DesktopLiveControlViewProps) {
  const [session, setSession] = useState<LiveControlSessionSnapshot | null>(null);
  const [urlInput, setUrlInput] = useState("rico://sandbox");
  const [goalInput, setGoalInput] = useState("");
  const [manualText, setManualText] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [speedMode, setSpeedMode] = useState<BrowserSpeedMode>("turbo");
  const [eyesMode, setEyesMode] = useState<EyesMode>("auto");
  const [headed, setHeaded] = useState(true);
  const [showChromeSetup, setShowChromeSetup] = useState(false);
  const viewportImgRef = useRef<HTMLImageElement>(null);
  const hasAutoStartedRef = useRef(false);

  const postLiveAction = useCallback(
    async (payload: Record<string, unknown>, quiet = false) => {
      if (!quiet) setIsBusy(true);
      try {
        const res = await fetch("/api/desktop/live", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          session?: LiveControlSessionSnapshot;
          error?: string;
        };
        if (data.session) {
          setSession(data.session);
          if (
            data.session.url &&
            !data.session.url.startsWith("data:text/html")
          ) {
            setUrlInput(data.session.url);
          } else if (data.session.url?.startsWith("data:text/html")) {
            setUrlInput("rico://sandbox");
          }
        }
        if (!data.ok && data.error) {
          onNotify?.(data.error);
        }
        return data.session ?? null;
      } catch {
        onNotify?.("Could not reach local Live Control engine");
        return null;
      } finally {
        if (!quiet) setIsBusy(false);
      }
    },
    [onNotify]
  );

  // Boot live session immediately when Live Control opens
  useEffect(() => {
    if (hasAutoStartedRef.current) return;
    hasAutoStartedRef.current = true;
    let cancelled = false;

    const boot = async () => {
      try {
        const res = await fetch("/api/desktop/live", { cache: "no-store" });
        const data = (await res.json()) as {
          ok?: boolean;
          session?: LiveControlSessionSnapshot;
        };
        if (cancelled) return;
        if (data.session?.sessionId && data.session.frameBase64) {
          setSession(data.session);
          setSpeedMode(data.session.speedMode);
          setEyesMode(data.session.eyesMode);
          setHeaded(data.session.headed);
          setUrlInput(
            data.session.url.startsWith("data:text/html")
              ? "rico://sandbox"
              : data.session.url
          );
          return;
        }
      } catch {
        // start fresh below
      }
      if (!cancelled) {
        await postLiveAction({
          action: "start",
          url: "rico://sandbox",
          speedMode: "turbo",
          eyesMode: "auto",
          headed: true,
          memoryMd,
        });
      }
    };

    void boot();
    return () => {
      cancelled = true;
    };
  }, [memoryMd, postLiveAction]);

  // Forward latest Eyes frame to Gemini Live 1 voice session (change-gated <= 1 FPS)
  useEffect(() => {
    onFrameUpdated?.(session?.frameBase64 ?? null, session?.frameUpdatedAt ?? null);
  }, [session?.frameBase64, session?.frameUpdatedAt, onFrameUpdated]);

  // Sync Live Control snapshot to Floating Rico Pill when active
  useEffect(() => {
    if (!session) return;
    void emitOverlayState({
      status:
        session.status === "paused_safety"
          ? "approval"
          : session.status === "running"
            ? "acting"
            : session.status === "error"
              ? "error"
              : "idle",
      extensionConnected: session.extensionConnected,
      stepSummary: session.status === "running" ? session.lastMessage : null,
      costLabel:
        session.metrics.totalCostUsd > 0
          ? `$${session.metrics.totalCostUsd.toFixed(4)} est.`
          : "$0.00 Free Tier",
      pendingApproval: session.pendingApproval
        ? {
            id: session.pendingApproval.id,
            title:
              session.pendingApproval.targetLabel ||
              session.pendingApproval.operation ||
              "Sensitive action",
            detail: session.pendingApproval.reason,
            riskLevel:
              session.pendingApproval.category === "sensitive_credential"
                ? "credential"
                : session.pendingApproval.category === "destructive_action"
                  ? "destructive"
                  : "financial",
          }
        : null,
    });
  }, [session]);

  // Poll live Eyes frame & steps while Fast Hands is running or Voice Call is live
  useEffect(() => {
    if (session?.status !== "running" && !isBusy && !isCallActive) return;
    const intervalMs = session?.status === "running" || isBusy ? 350 : 1200;
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch("/api/desktop/live", { cache: "no-store" });
        const data = (await res.json()) as {
          ok?: boolean;
          session?: LiveControlSessionSnapshot;
        };
        if (data.ok && data.session) {
          setSession(data.session);
        }
      } catch {
        // ignore poll hiccup
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [session?.status, isBusy, isCallActive]);

  const handleNavigate = async (targetUrl?: string) => {
    const next = (targetUrl ?? urlInput).trim();
    if (!next) return;
    setUrlInput(next);
    const updated = await postLiveAction({ action: "navigate", url: next });
    if (updated) {
      onActivityLogged?.(
        `Opened ${updated.title || next}`,
        `Live Control · ${updated.elementCount} @eN targets ready`
      );
    }
  };

  const handleRunGoal = async (overrideGoal?: string) => {
    const cleanGoal = (overrideGoal ?? goalInput).trim();
    if (!cleanGoal) return;
    if (!overrideGoal) setGoalInput("");
    const updated = await postLiveAction({
      action: "run",
      goal: cleanGoal,
      maxSteps: 6,
      speedMode,
      eyesMode,
      headed,
      memoryMd,
    });
    if (updated) {
      onActivityLogged?.(
        updated.status === "paused_safety"
          ? "0 ms Safety Gate paused action"
          : `Fast Hands · ${cleanGoal.slice(0, 40)}`,
        updated.lastMessage,
        updated.status === "paused_safety"
      );
    }
  };

  const handleSingleStep = async () => {
    const cleanGoal = goalInput.trim() || session?.goal || "Inspect page and advance task";
    await postLiveAction({
      action: "step",
      goal: cleanGoal,
      memoryMd,
    });
  };

  const handleViewportClick = async (e: React.MouseEvent<HTMLImageElement>) => {
    if (!viewportImgRef.current || !session) return;
    const rect = viewportImgRef.current.getBoundingClientRect();
    const scaleX = session.viewport.width / Math.max(1, rect.width);
    const scaleY = session.viewport.height / Math.max(1, rect.height);
    const x = Math.round((e.clientX - rect.left) * scaleX);
    const y = Math.round((e.clientY - rect.top) * scaleY);
    await postLiveAction({ action: "manual_click", x, y }, true);
  };

  const handleToggleSpeed = async () => {
    const next: BrowserSpeedMode = speedMode === "turbo" ? "human-paced" : "turbo";
    setSpeedMode(next);
    await postLiveAction({ action: "set_options", speedMode: next }, true);
    onNotify?.(
      next === "turbo"
        ? "Turbo Mode active (~4–5 clicks/sec)"
        : "Human-Paced Mode active (comfortable watching)"
    );
  };

  const handleCycleEyes = async () => {
    const order: EyesMode[] = ["auto", "always", "dom-only"];
    const next = order[(order.indexOf(eyesMode) + 1) % order.length];
    setEyesMode(next);
    await postLiveAction({ action: "set_options", eyesMode: next }, true);
    onNotify?.(
      next === "always"
        ? "Eyes: Always Vision (Set-of-Mark JPEG on every step)"
        : next === "auto"
          ? "Eyes: Auto (DOM first + Vision on Canva/ambiguous UIs)"
          : "Eyes: DOM-Only (fastest @eN tree)"
    );
  };

  const handleToggleHeaded = async () => {
    const next = !headed;
    setHeaded(next);
    await postLiveAction({
      action: "start",
      url: urlInput,
      speedMode,
      eyesMode,
      headed: next,
      memoryMd,
    });
    onNotify?.(
      next
        ? "Opened visible Chromium desktop window"
        : "Switched to built-in background RICO-Browser stream"
    );
  };

  const isTakenOver = session?.status === "paused_takeover";
  const isRunning = session?.status === "running" || isBusy;
  const cursorLeftPct =
    session?.cursor && session.viewport.width > 0
      ? (session.cursor.x / session.viewport.width) * 100
      : null;
  const cursorTopPct =
    session?.cursor && session.viewport.height > 0
      ? (session.cursor.y / session.viewport.height) * 100
      : null;

  return (
    <main className="flex-1 min-w-0 h-full bg-[#FFFFFF] flex flex-col justify-between pt-[14px] px-[22px] pb-[16px] gap-[12px] overflow-hidden">
      {/* Top Floating Header — matches Muse DesktopMainChat */}
      <header className="w-full flex items-center justify-between gap-[12px] shrink-0">
        <div className="flex items-center gap-[8px] min-w-0">
          {!isSidebarOpen && (
            <button
              type="button"
              onClick={onOpenSidebar}
              aria-label="Open sidebar"
              className="w-[36px] h-[36px] shrink-0 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] flex items-center justify-center text-[#5F6673] hover:text-[#111318] transition-colors cursor-pointer"
            >
              <PanelLeft className="w-[16px] h-[16px]" strokeWidth={1.85} />
            </button>
          )}
          <div className="h-[36px] rounded-full bg-[#EFF6FF] border border-[#BFDBFE] px-[12px] flex items-center gap-[7px]">
            <span
              className={`w-[7px] h-[7px] rounded-full shrink-0 ${
                session?.status === "paused_safety"
                  ? "bg-[#DC2626]"
                  : isTakenOver
                    ? "bg-[#F59E0B]"
                    : "bg-[#16A34A] rico-live-dot"
              }`}
            />
            <span className="text-[12px] font-semibold text-[#1D4ED8] whitespace-nowrap">
              {session?.extensionConnected
                ? "Your Chrome · Connected"
                : session?.headed !== false
                  ? "Visible Chrome Window · Ready"
                  : "Embedded Browser · Ready"}
            </span>
          </div>
          {!session?.extensionConnected && (
            <button
              type="button"
              onClick={() => setShowChromeSetup((v) => !v)}
              className="h-[30px] rounded-full bg-[#F7F8FA] hover:bg-[#EFF6FF] border border-[#E2E5EC] hover:border-[#BFDBFE] px-[10px] text-[11.5px] font-medium text-[#374151] hover:text-[#0082FB] whitespace-nowrap cursor-pointer"
            >
              Use Your Own Chrome
            </button>
          )}
          {session?.hasProminentCanvas && (
            <div className="h-[30px] rounded-full bg-[#FAF5FF] border border-[#E9D5FF] px-[10px] flex items-center gap-[5px] text-[11.5px] font-medium text-[#7E22CE]">
              <Eye className="w-[12.5px] h-[12.5px]" />
              Canvas Eyes Active
            </div>
          )}
        </div>

        {/* Center Compact Rico Badge */}
        <div className="hidden md:flex items-center gap-[9px] bg-white border border-[#ECEEF2] rounded-full shadow-[0_2px_10px_rgba(0,0,0,0.04)] px-[12px] py-[5px]">
          <div className="w-[24px] h-[24px] rounded-full overflow-hidden bg-[#F5F7FA] p-[2px] flex items-center justify-center shrink-0">
            <Image
              src="/brand-rico-mark-transparent.png"
              alt="Rico"
              width={20}
              height={20}
              unoptimized
              className="w-full h-full object-contain"
            />
          </div>
          <span className="text-[13px] font-semibold text-[#111318]">
            Live Control
          </span>
          <span className="text-[11.5px] text-[#6B7280]">
            · {session?.elementCount ?? 0} @eN targets
          </span>
        </div>

        {/* Right Header Controls */}
        <div className="flex items-center gap-[8px] shrink-0">
          <button
            type="button"
            onClick={() => {
              if (isTauriDesktopRuntime()) {
                void toggleLiveOverlay();
              } else {
                window.open("/overlay/pill", "_blank", "noopener,noreferrer");
              }
            }}
            title="Toggle always-on-top Floating Rico Pill + Click-Through Overlay (Ctrl+Space)"
            className="h-[36px] rounded-full px-[13px] flex items-center gap-[6px] border bg-white border-[#E6E8ED] text-[#111318] hover:bg-[#F7F8FA] shadow-[0_1px_4px_rgba(15,23,42,0.04)] transition-colors shrink-0 cursor-pointer"
          >
            <PictureInPicture2 className="w-[14.5px] h-[14.5px]" strokeWidth={1.7} />
            <span className="text-[13px] font-medium leading-none whitespace-nowrap">
              Float Pill
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleCall}
            className={`h-[36px] rounded-full px-[14px] flex items-center gap-[7px] border shadow-[0_1px_4px_rgba(15,23,42,0.04)] transition-colors shrink-0 cursor-pointer ${
              isCallActive
                ? "bg-[#111318] border-[#111318] text-white"
                : "bg-white border-[#E6E8ED] text-[#111318] hover:bg-[#F7F8FA]"
            }`}
          >
            <Phone className="w-[14.5px] h-[14.5px]" strokeWidth={1.65} />
            <span className="text-[13.5px] font-medium leading-none">
              {isCallActive ? "Live" : "Call"}
            </span>
          </button>

          <button
            type="button"
            onClick={onExitLiveControl}
            title="Live Control is active — click to return to Main chat"
            className="h-[36px] rounded-full px-[14px] flex items-center gap-[7px] border bg-[#0082FB] border-[#0082FB] text-white shadow-[0_4px_14px_rgba(0,130,251,0.24)] hover:bg-[#0071DB] transition-colors shrink-0 cursor-pointer"
          >
            <span
              data-keep-white
              className="w-[7px] h-[7px] rounded-full bg-white rico-live-dot shrink-0"
            />
            <span className="text-[13.5px] font-medium leading-none whitespace-nowrap">
              Live Control
            </span>
          </button>

          {!isDrawerOpen && (
            <button
              type="button"
              onClick={onOpenDrawer}
              aria-label="Open activity drawer"
              className="w-[36px] h-[36px] shrink-0 bg-white border border-[#E6E8ED] rounded-full shadow-[0_2px_8px_rgba(0,0,0,0.05)] flex items-center justify-center text-[#5F6673] hover:text-[#111318] transition-colors cursor-pointer"
            >
              <PanelRight className="w-[16px] h-[16px]" strokeWidth={1.85} />
            </button>
          )}
        </div>
      </header>

      {/* 1-Click Guide to Connect User's Real Already-Logged-In Chrome */}
      {showChromeSetup && !session?.extensionConnected && (
        <div className="w-full rounded-[14px] bg-[#F8FAFC] border border-[#CBD5E1] px-[14px] py-[10px] flex flex-wrap items-center justify-between gap-[10px] text-[12px] text-[#1E293B] shrink-0">
          <div className="flex flex-col gap-[2px] min-w-0">
            <span className="font-semibold text-[#0F172A]">
              Connect Your Own Chrome (10 seconds · already logged into Canva, Gmail, Stripe)
            </span>
            <span className="text-[#475569]">
              1. Open <code>chrome://extensions</code> → turn on <b>Developer mode</b> → click <b>Load unpacked</b> → select{" "}
              <code>extension/dist</code>. Rico auto-connects on{" "}
              <code>{session?.extensionWsUrl || "ws://127.0.0.1:3010/ws/extension"}</code>.
            </span>
          </div>
          <div className="flex items-center gap-[6px] shrink-0">
            <button
              type="button"
              onClick={() => {
                void fetch("/api/desktop/live/plan", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ action: "pair_chrome" }),
                }).catch(() => {});
              }}
              className="h-[28px] px-[11px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-white text-[11.5px] font-semibold cursor-pointer transition-colors"
            >
              Auto-Pair Chrome
            </button>
            <button
              type="button"
              onClick={() => setShowChromeSetup(false)}
              className="h-[28px] px-[10px] rounded-full bg-white border border-[#CBD5E1] text-[11.5px] font-medium text-[#334155] cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>
      )}

      {/* Active Gemini Live 1 Strip (Silent / Text-Only by default for maximum speed!) */}
      {isCallActive && (
        <div className="w-full rounded-[14px] bg-[#111318] text-white px-[14px] py-[8px] flex flex-wrap items-center justify-between gap-[10px] shadow-[0_8px_24px_rgba(15,23,42,0.16)] shrink-0">
          <div className="flex items-center gap-[10px] min-w-0 flex-1">
            <span
              className={`w-[8px] h-[8px] rounded-full shrink-0 ${
                voiceStatus === "error"
                  ? "bg-[#EF4444]"
                  : voiceStatus === "connecting"
                    ? "bg-[#F59E0B] rico-live-dot"
                    : "bg-[#22C55E] rico-live-dot"
              }`}
            />
            <span className="text-[12.5px] font-semibold whitespace-nowrap">
              {voiceStatus === "connecting"
                ? "Connecting..."
                : voiceSpeakReplies
                  ? "Voice + Speak"
                  : "Fast Silent Mode · Text Only"}
            </span>
            {/* Live mic level meter */}
            {!voiceMuted && voiceStatus !== "connecting" && (
              <div className="hidden sm:flex items-center gap-[2px] h-[14px]">
                {[0.2, 0.45, 0.7, 0.9].map((threshold, idx) => (
                  <span
                    key={idx}
                    className={`w-[3px] rounded-full transition-all ${
                      voiceMicLevel >= threshold ? "bg-[#22C55E] h-[12px]" : "bg-white/25 h-[5px]"
                    }`}
                  />
                ))}
              </div>
            )}
            {voiceTranscripts.length > 0 && (
              <span className="text-[12px] text-white/80 truncate">
                · {voiceTranscripts[voiceTranscripts.length - 1]?.text}
              </span>
            )}
          </div>
          <div className="flex items-center gap-[6px] shrink-0">
            <button
              type="button"
              onClick={onToggleVoiceSpeak}
              title="Toggle silent text-only replies vs spoken audio"
              className={`h-[28px] px-[11px] rounded-full text-[12px] font-medium flex items-center gap-[5px] cursor-pointer ${
                voiceSpeakReplies
                  ? "bg-[#0082FB] text-white"
                  : "bg-white/15 hover:bg-white/25 text-white"
              }`}
            >
              {voiceSpeakReplies ? (
                <Volume2 className="w-[13px] h-[13px]" />
              ) : (
                <VolumeX className="w-[13px] h-[13px]" />
              )}
              {voiceSpeakReplies ? "Speak On" : "Text Only"}
            </button>
            <button
              type="button"
              onClick={onToggleVoiceMute}
              className="h-[28px] px-[11px] rounded-full bg-white/15 hover:bg-white/25 text-white text-[12px] font-medium flex items-center gap-[5px] cursor-pointer"
            >
              {voiceMuted ? (
                <MicOff className="w-[13px] h-[13px]" />
              ) : (
                <Mic className="w-[13px] h-[13px]" />
              )}
              {voiceMuted ? "Unmute" : "Mute"}
            </button>
            <button
              type="button"
              onClick={onToggleCall}
              className="h-[28px] px-[11px] rounded-full bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[12px] font-semibold flex items-center gap-[5px] cursor-pointer"
            >
              <PhoneOff className="w-[12.5px] h-[12.5px]" />
              End
            </button>
          </div>
        </div>
      )}

      {/* Browser Address Bar & Mode Toggles */}
      <div className="w-full flex flex-wrap items-center gap-[8px] shrink-0">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleNavigate();
          }}
          className="flex-1 min-w-[240px] h-[38px] rounded-full bg-[#F7F8FA] border border-[#E2E5EC] px-[12px] flex items-center gap-[8px]"
        >
          <Globe className="w-[14px] h-[14px] text-[#6B7280] shrink-0" />
          <input
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Enter URL (canva.com, stripe.com, rico://sandbox...)"
            aria-label="Live Control URL"
            className="flex-1 bg-transparent text-[13px] text-[#111318] placeholder:text-[#8E95A2] focus:outline-none"
          />
          <button
            type="submit"
            disabled={isBusy}
            className="h-[26px] px-[10px] rounded-full bg-white border border-[#E2E5EC] hover:bg-[#F1F3F6] text-[12px] font-medium text-[#111318] flex items-center gap-[4px] cursor-pointer"
          >
            <RotateCw className={`w-[12px] h-[12px] ${isBusy ? "animate-spin" : ""}`} />
            Go
          </button>
        </form>

        <button
          type="button"
          onClick={handleToggleSpeed}
          className="h-[36px] px-[12px] rounded-full bg-white border border-[#E2E5EC] hover:bg-[#F7F8FA] text-[12px] font-medium text-[#111318] flex items-center gap-[5px] cursor-pointer"
        >
          {speedMode === "turbo" ? (
            <Zap className="w-[13.5px] h-[13.5px] text-[#0082FB]" />
          ) : (
            <Gauge className="w-[13.5px] h-[13.5px] text-[#5F6673]" />
          )}
          {speedMode === "turbo" ? "Turbo" : "Human-Paced"}
        </button>

        <button
          type="button"
          onClick={handleCycleEyes}
          className="h-[36px] px-[12px] rounded-full bg-white border border-[#E2E5EC] hover:bg-[#F7F8FA] text-[12px] font-medium text-[#111318] flex items-center gap-[5px] cursor-pointer"
        >
          <Eye className="w-[13.5px] h-[13.5px] text-[#0082FB]" />
          Eyes:{" "}
          {eyesMode === "auto"
            ? "Auto"
            : eyesMode === "always"
              ? "Always"
              : "DOM"}
        </button>

        <button
          type="button"
          onClick={handleToggleHeaded}
          title="Toggle visible native Chromium window vs. embedded stream"
          className={`h-[36px] px-[12px] rounded-full border text-[12px] font-medium flex items-center gap-[5px] cursor-pointer ${
            headed
              ? "bg-[#111318] border-[#111318] text-white"
              : "bg-white border-[#E2E5EC] text-[#111318] hover:bg-[#F7F8FA]"
          }`}
        >
          <Monitor className="w-[13.5px] h-[13.5px]" />
          {headed ? "Windowed" : "Embedded"}
        </button>

        <button
          type="button"
          onClick={() =>
            void postLiveAction({
              action: isTakenOver ? "hand_back" : "takeover",
            })
          }
          className={`h-[36px] px-[13px] rounded-full text-[12px] font-semibold flex items-center gap-[5px] cursor-pointer ${
            isTakenOver
              ? "bg-[#F59E0B] text-white"
              : "bg-[#F4F5F7] hover:bg-[#E5E7EB] text-[#111318]"
          }`}
        >
          <Hand className="w-[13.5px] h-[13.5px]" />
          {isTakenOver ? "Hand back" : "Take over"}
        </button>

        <button
          type="button"
          onClick={() => void postLiveAction({ action: "stop" }, true)}
          title="Emergency Stop (Esc Esc)"
          className="h-[36px] px-[12px] rounded-full bg-[#FEF2F2] hover:bg-[#FEE2E2] border border-[#FECACA] text-[#DC2626] text-[12px] font-semibold flex items-center gap-[5px] cursor-pointer"
        >
          <Square className="w-[11px] h-[11px] fill-current" />
          Stop
        </button>
      </div>

      {/* Quick Launch Sites */}
      <div className="w-full flex items-center gap-[6px] overflow-x-auto pb-[2px] shrink-0">
        <span className="text-[11.5px] font-medium text-[#6B7280] shrink-0 mr-[2px]">
          Jump to:
        </span>
        {QUICK_SITES.map((site) => (
          <button
            key={site.url}
            type="button"
            onClick={() => void handleNavigate(site.url)}
            className="h-[26px] px-[10px] rounded-full bg-[#F7F8FA] hover:bg-[#EFF6FF] border border-[#ECEEF2] hover:border-[#BFDBFE] text-[11.5px] font-medium text-[#374151] hover:text-[#0082FB] whitespace-nowrap transition-colors cursor-pointer"
          >
            {site.label}
          </button>
        ))}
        <div className="ml-auto hidden lg:flex items-center gap-[10px] text-[11.5px] text-[#6B7280] shrink-0">
          <span>
            Decision:{" "}
            <strong className="text-[#111318]">
              {session?.metrics.avgDecisionMs ?? 0} ms
            </strong>
          </span>
          <span>
            Speed:{" "}
            <strong className="text-[#111318]">
              {session?.metrics.clicksPerSec ?? 0}/s
            </strong>
          </span>
          <span>
            Cost:{" "}
            <strong className="text-[#111318]">
              ${(session?.metrics.totalCostUsd ?? 0).toFixed(5)}
            </strong>
          </span>
        </div>
      </div>

      {/* Main Split: Live Eyes Viewport + Fast Hands Telemetry */}
      <div className="flex-1 min-h-0 w-full flex flex-col lg:flex-row gap-[12px] overflow-hidden">
        {/* Live Eyes Viewport */}
        <div className="flex-1 min-w-0 min-h-0 rounded-[18px] bg-[#0F172A] border border-[#E2E5EC] relative overflow-hidden flex items-center justify-center">
          {session?.frameBase64 ? (
            <div className="relative w-full h-full flex items-center justify-center bg-[#0F172A]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                ref={viewportImgRef}
                src={`data:image/jpeg;base64,${session.frameBase64}`}
                alt={session.title || "Rico Live Control viewport"}
                onClick={handleViewportClick}
                className="max-w-full max-h-full object-contain cursor-crosshair select-none"
              />

              {/* Live Cursor Pin Overlay */}
              {cursorLeftPct !== null && cursorTopPct !== null && (
                <div
                  style={{
                    left: `${cursorLeftPct}%`,
                    top: `${cursorTopPct}%`,
                  }}
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 z-10 flex items-center gap-[5px]"
                >
                  <span className="w-[16px] h-[16px] rounded-full bg-[#0082FB]/30 border-2 border-[#0082FB] flex items-center justify-center">
                    <span className="w-[5px] h-[5px] rounded-full bg-[#0082FB]" />
                  </span>
                  {session.cursor?.label && (
                    <span className="px-[7px] py-[2px] rounded-full bg-[#111318]/90 text-white text-[10.5px] font-medium whitespace-nowrap shadow">
                      {session.cursor.label}
                    </span>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-[10px] text-white/80 p-[24px] text-center">
              <LiveControlIcon className="w-[28px] h-[28px] text-[#60A5FA]" />
              <span className="text-[14px] font-medium">
                {isBusy
                  ? "Starting RICO-Browser Eyes & Fast Hands..."
                  : "Live Control browser is ready"}
              </span>
              <span className="text-[12px] text-white/60 max-w-[340px]">
                Click any site above or enter a task below to watch Rico see and operate the page in real time.
              </span>
            </div>
          )}

          {/* Top-Left Live Status Overlay Chip */}
          <div className="absolute top-[10px] left-[10px] px-[10px] py-[4px] rounded-full bg-[#111318]/80 backdrop-blur text-white text-[11px] font-medium flex items-center gap-[6px]">
            <MousePointerClick className="w-[12px] h-[12px] text-[#60A5FA]" />
            <span>
              {isRunning
                ? "Fast Hands driving..."
                : isTakenOver
                  ? "Manual mode — click directly on page"
                  : "Click viewport anytime for instant manual takeover"}
            </span>
          </div>

          {/* 0 ms Safety Gate Hard-Pause Banner */}
          {session?.pendingApproval && (
            <div className="absolute inset-x-[16px] bottom-[16px] z-20 rounded-[16px] bg-white border-2 border-[#DC2626] shadow-[0_16px_40px_rgba(15,23,42,0.32)] p-[14px] flex flex-col sm:flex-row sm:items-center justify-between gap-[12px]">
              <div className="flex items-start gap-[10px] min-w-0">
                <div className="w-[34px] h-[34px] rounded-full bg-[#FEE2E2] text-[#DC2626] flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-[18px] h-[18px]" />
                </div>
                <div className="min-w-0">
                  <div className="text-[13.5px] font-semibold text-[#111318]">
                    0 ms Safety Gate · {session.pendingApproval.title}
                  </div>
                  <div className="text-[12px] text-[#5F6673]">
                    {session.pendingApproval.reason}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-[8px] shrink-0">
                <button
                  type="button"
                  onClick={() => void postLiveAction({ action: "deny" })}
                  className="h-[34px] px-[14px] rounded-full bg-[#F4F5F7] hover:bg-[#E5E7EB] text-[12.5px] font-semibold text-[#111318] flex items-center gap-[4px] cursor-pointer"
                >
                  <X className="w-[13.5px] h-[13.5px]" />
                  Deny
                </button>
                <button
                  type="button"
                  onClick={() => void postLiveAction({ action: "approve" })}
                  className="h-[34px] px-[14px] rounded-full bg-[#16A34A] hover:bg-[#15803D] text-[12.5px] font-semibold text-white flex items-center gap-[4px] cursor-pointer"
                >
                  <Check className="w-[13.5px] h-[13.5px]" />
                  Allow once
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right Compact Step Trace & Manual Type Bar */}
        <aside className="w-full lg:w-[270px] shrink-0 rounded-[18px] bg-[#F7F8FA] border border-[#ECEEF2] p-[12px] flex flex-col gap-[10px] min-h-[150px] max-h-[240px] lg:max-h-none overflow-hidden">
          <div className="flex items-center justify-between">
            <span className="text-[12.5px] font-semibold text-[#111318] flex items-center gap-[6px]">
              <Sparkles className="w-[13.5px] h-[13.5px] text-[#0082FB]" />
              Fast Hands Trace
            </span>
            <span className="text-[11px] font-medium text-[#6B7280]">
              {session?.metrics.totalSteps ?? 0} steps
            </span>
          </div>

          {!session?.hasGeminiApiKey && (
            <div className="rounded-[10px] bg-[#FFFBEB] border border-[#FDE68A] px-[10px] py-[7px] text-[11px] text-[#92400E] leading-[1.35]">
              Running <strong>0 ms Offline Heuristic</strong>. Add{" "}
              <code>GEMINI_API_KEY</code> to <code>.env.local</code> for live{" "}
              <strong>gemini-decision-2</strong> + visual Canva Eyes.
            </div>
          )}

          {/* Manual Type Input when user took over */}
          {isTakenOver && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!manualText.trim()) return;
                const txt = manualText;
                setManualText("");
                void postLiveAction({ action: "manual_type", text: txt }, true);
              }}
              className="flex items-center gap-[6px]"
            >
              <input
                type="text"
                value={manualText}
                onChange={(e) => setManualText(e.target.value)}
                placeholder="Type into focused field..."
                className="flex-1 h-[30px] rounded-[9px] bg-white border border-[#E2E5EC] px-[9px] text-[12px] text-[#111318] focus:outline-none"
              />
              <button
                type="submit"
                className="h-[30px] px-[9px] rounded-[9px] bg-[#111318] text-white text-[11.5px] font-medium cursor-pointer"
              >
                Type
              </button>
            </form>
          )}

          <div className="flex-1 min-h-0 overflow-y-auto rico-scroller flex flex-col gap-[7px]">
            {session?.steps && session.steps.length > 0 ? (
              [...session.steps].reverse().map((st) => (
                <div
                  key={`${st.stepNumber}-${st.timestamp}`}
                  className="rounded-[11px] bg-white border border-[#EAECEF] px-[10px] py-[8px] flex flex-col gap-[3px]"
                >
                  <div className="flex items-center justify-between gap-[6px]">
                    <span className="text-[11px] font-semibold text-[#111318]">
                      #{st.stepNumber} · {st.operation}
                      {st.targetRef ? ` ${st.targetRef}` : ""}
                    </span>
                    <span className="text-[10.5px] text-[#6B7280] tabular-nums">
                      {st.latencyMs}ms
                    </span>
                  </div>
                  <p className="text-[11.5px] text-[#4B5563] leading-[1.35]">
                    {st.summary}
                  </p>
                  <div className="flex items-center gap-[6px] text-[10px] text-[#8E95A2]">
                    <span>{st.provider}</span>
                    {st.usedEyes && (
                      <span className="text-[#0082FB] font-medium">· Eyes</span>
                    )}
                    <span>· {Math.round(st.confidence * 100)}%</span>
                  </div>
                </div>
              ))
            ) : (
              <div className="text-[12px] text-[#6B7280] leading-[1.45] p-[4px]">
                {session?.lastMessage ||
                  "Give Rico a command below to see live @eN DOM + Eyes decisions, ms latency, and 0 ms safety checks."}
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Bottom Fast Hands Command Dock */}
      <footer className="w-full flex flex-col gap-[7px] shrink-0">
        <div className="flex items-center gap-[6px] overflow-x-auto">
          <span className="text-[11px] font-medium text-[#6B7280] shrink-0">
            Try:
          </span>
          {QUICK_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={isBusy}
              onClick={() => void handleRunGoal(prompt)}
              className="h-[25px] px-[10px] rounded-full bg-[#F7F8FA] hover:bg-[#EFF6FF] border border-[#ECEEF2] text-[11.5px] text-[#374151] hover:text-[#0082FB] whitespace-nowrap transition-colors cursor-pointer"
            >
              {prompt}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleRunGoal();
          }}
          className="w-full h-[50px] bg-white border border-[#E2E5EC] rounded-full shadow-[0_4px_16px_rgba(0,0,0,0.05)] pl-[16px] pr-[8px] flex items-center gap-[8px]"
        >
          <input
            type="text"
            value={goalInput}
            onChange={(e) => setGoalInput(e.target.value)}
            placeholder="Tell Rico what to do on this page — e.g. 'Fill the startup form from my memory' or 'Search Canva for pitch deck'..."
            className="flex-1 bg-transparent text-[14px] text-[#111318] placeholder:text-[#8E95A2] focus:outline-none"
          />

          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleSingleStep()}
            title="Run 1 single Fast Hands + Eyes step"
            className="h-[34px] px-[12px] rounded-full bg-[#F4F5F7] hover:bg-[#E5E7EB] disabled:opacity-50 text-[12px] font-medium text-[#111318] flex items-center gap-[4px] shrink-0 cursor-pointer"
          >
            <StepForward className="w-[13.5px] h-[13.5px]" />
            1 Step
          </button>

          <button
            type="submit"
            disabled={isBusy || !goalInput.trim()}
            className="h-[34px] px-[15px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] disabled:opacity-50 text-white text-[12.5px] font-semibold flex items-center gap-[5px] shrink-0 cursor-pointer"
          >
            {isBusy ? (
              <RotateCw className="w-[13.5px] h-[13.5px] animate-spin" />
            ) : (
              <Play className="w-[13px] h-[13px] fill-current" />
            )}
            Run
            <ArrowRight className="w-[13px] h-[13px]" />
          </button>
        </form>
      </footer>
    </main>
  );
}
