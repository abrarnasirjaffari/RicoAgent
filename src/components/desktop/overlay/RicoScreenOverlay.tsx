"use client";

import React, { useEffect, useRef, useState } from "react";
import { subscribeOverlayDraw } from "./overlayClient";
import type {
  OverlayAnswerTheme,
  OverlayDrawCommand,
  OverlayInkColor,
} from "./overlayTypes";

interface CursorState {
  visible: boolean;
  x: number;
  y: number;
  label: string;
  state: "moving" | "clicking" | "typing" | "idle";
  speedMs: number;
}

interface RippleItem {
  id: string;
  x: number;
  y: number;
  button: "left" | "right" | "double";
  color: OverlayInkColor;
}

interface CircleItem {
  id: string;
  x: number;
  y: number;
  radius: number;
  color: OverlayInkColor;
  label?: string;
}

interface ArrowItem {
  id: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  color: OverlayInkColor;
  label?: string;
}

interface HighlightItem {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  refTag?: string;
  label?: string;
  color: OverlayInkColor;
}

interface NoteItem {
  id: string;
  x: number;
  y: number;
  title?: string;
  text: string;
  theme: OverlayAnswerTheme;
}

interface DriveStatusState {
  active: boolean;
  mode: "background" | "drive" | "guide";
  label: string;
}

const INK_STROKE: Record<
  OverlayInkColor,
  { stroke: string; fill: string; glow: string; badgeBg: string }
> = {
  blue: {
    stroke: "#38BDF8",
    fill: "rgba(56, 189, 248, 0.14)",
    glow: "rgba(56, 189, 248, 0.55)",
    badgeBg: "#0284C7",
  },
  emerald: {
    stroke: "#34D399",
    fill: "rgba(52, 211, 153, 0.14)",
    glow: "rgba(52, 211, 153, 0.55)",
    badgeBg: "#059669",
  },
  amber: {
    stroke: "#FBBF24",
    fill: "rgba(251, 191, 36, 0.15)",
    glow: "rgba(251, 191, 36, 0.55)",
    badgeBg: "#D97706",
  },
  rose: {
    stroke: "#FB7185",
    fill: "rgba(251, 113, 133, 0.15)",
    glow: "rgba(251, 113, 133, 0.55)",
    badgeBg: "#E11D48",
  },
};

const NOTE_THEMES: Record<OverlayAnswerTheme, string> = {
  obsidian:
    "bg-[#111318]/95 text-white border-white/15 shadow-[0_14px_34px_rgba(0,0,0,0.42)]",
  frost:
    "bg-white/95 text-[#111318] border-[#D5DCE6] shadow-[0_14px_34px_rgba(15,23,42,0.18)]",
  midnight:
    "bg-[#0B1E3B]/95 text-[#E0F2FE] border-[#38BDF8]/35 shadow-[0_14px_34px_rgba(2,132,199,0.28)]",
  amber:
    "bg-[#2A1C08]/95 text-[#FEF3C7] border-[#FBBF24]/40 shadow-[0_14px_34px_rgba(217,119,6,0.28)]",
};

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function RicoScreenOverlay() {
  const [cursor, setCursor] = useState<CursorState>({
    visible: false,
    x: 420,
    y: 260,
    label: "Rico",
    state: "idle",
    speedMs: 220,
  });
  const [trail, setTrail] = useState<Array<{ id: string; x: number; y: number }>>([]);
  const [ripples, setRipples] = useState<RippleItem[]>([]);
  const [circles, setCircles] = useState<CircleItem[]>([]);
  const [arrows, setArrows] = useState<ArrowItem[]>([]);
  const [highlights, setHighlights] = useState<HighlightItem[]>([]);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [driveStatus, setDriveStatus] = useState<DriveStatusState>({
    active: false,
    mode: "drive",
    label: "",
  });

  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    document.documentElement.classList.add("rico-overlay-transparent");
    return () => {
      document.documentElement.classList.remove("rico-overlay-transparent");
      for (const id of timersRef.current) {
        window.clearTimeout(id);
      }
      timersRef.current = [];
    };
  }, []);

  useEffect(() => {
    const schedule = (fn: () => void, ms: number) => {
      const id = window.setTimeout(() => {
        timersRef.current = timersRef.current.filter((t) => t !== id);
        fn();
      }, ms);
      timersRef.current.push(id);
    };

    const handleCommand = (cmd: OverlayDrawCommand) => {
      switch (cmd.type) {
        case "cursor_move": {
          const speedMs = Math.max(60, Math.min(800, cmd.speedMs ?? 200));
          setCursor({
            visible: true,
            x: cmd.x,
            y: cmd.y,
            label: cmd.label?.trim() || "Rico",
            state: cmd.state ?? "moving",
            speedMs,
          });
          const trailId = makeId("trail");
          setTrail((prev) => [...prev.slice(-5), { id: trailId, x: cmd.x, y: cmd.y }]);
          schedule(() => {
            setTrail((prev) => prev.filter((p) => p.id !== trailId));
          }, 420);
          break;
        }
        case "cursor_hide": {
          setCursor((prev) => ({ ...prev, visible: false }));
          setTrail([]);
          break;
        }
        case "click_ripple": {
          const id = makeId("ripple");
          setRipples((prev) => [
            ...prev.slice(-6),
            {
              id,
              x: cmd.x,
              y: cmd.y,
              button: cmd.button ?? "left",
              color: cmd.color ?? "blue",
            },
          ]);
          setCursor((prev) => ({
            ...prev,
            visible: true,
            x: cmd.x,
            y: cmd.y,
            state: "clicking",
          }));
          schedule(() => {
            setRipples((prev) => prev.filter((r) => r.id !== id));
          }, 680);
          schedule(() => {
            setCursor((prev) =>
              prev.state === "clicking" ? { ...prev, state: "idle" } : prev
            );
          }, 260);
          break;
        }
        case "guide_circle": {
          const id = cmd.id || makeId("circle");
          const item: CircleItem = {
            id,
            x: cmd.x,
            y: cmd.y,
            radius: cmd.radius ?? 42,
            color: cmd.color ?? "amber",
            label: cmd.label,
          };
          setCircles((prev) => [...prev.filter((c) => c.id !== id).slice(-5), item]);
          const duration = cmd.durationMs ?? 7000;
          if (duration > 0) {
            schedule(() => {
              setCircles((prev) => prev.filter((c) => c.id !== id));
            }, duration);
          }
          break;
        }
        case "guide_arrow": {
          const id = cmd.id || makeId("arrow");
          const item: ArrowItem = {
            id,
            fromX: cmd.fromX,
            fromY: cmd.fromY,
            toX: cmd.toX,
            toY: cmd.toY,
            color: cmd.color ?? "amber",
            label: cmd.label,
          };
          setArrows((prev) => [...prev.filter((a) => a.id !== id).slice(-5), item]);
          const duration = cmd.durationMs ?? 7000;
          if (duration > 0) {
            schedule(() => {
              setArrows((prev) => prev.filter((a) => a.id !== id));
            }, duration);
          }
          break;
        }
        case "guide_highlight": {
          const id = cmd.id || makeId("hl");
          const item: HighlightItem = {
            id,
            x: cmd.x,
            y: cmd.y,
            width: cmd.width,
            height: cmd.height,
            refTag: cmd.refTag,
            label: cmd.label,
            color: cmd.color ?? "blue",
          };
          setHighlights((prev) => [
            ...prev.filter((h) => h.id !== id).slice(-6),
            item,
          ]);
          const duration = cmd.durationMs ?? 6000;
          if (duration > 0) {
            schedule(() => {
              setHighlights((prev) => prev.filter((h) => h.id !== id));
            }, duration);
          }
          break;
        }
        case "guide_note": {
          const id = cmd.id || makeId("note");
          const item: NoteItem = {
            id,
            x: cmd.x,
            y: cmd.y,
            title: cmd.title,
            text: cmd.text,
            theme: cmd.theme ?? "obsidian",
          };
          setNotes((prev) => [...prev.filter((n) => n.id !== id).slice(-3), item]);
          const duration = cmd.durationMs ?? 8000;
          if (duration > 0) {
            schedule(() => {
              setNotes((prev) => prev.filter((n) => n.id !== id));
            }, duration);
          }
          break;
        }
        case "drive_status": {
          setDriveStatus({
            active: cmd.active,
            mode: cmd.mode ?? "drive",
            label: cmd.label ?? "",
          });
          break;
        }
        case "clear_ink": {
          setCircles([]);
          setArrows([]);
          setHighlights([]);
          setNotes([]);
          break;
        }
        case "clear_all": {
          setCursor((prev) => ({ ...prev, visible: false }));
          setTrail([]);
          setRipples([]);
          setCircles([]);
          setArrows([]);
          setHighlights([]);
          setNotes([]);
          setDriveStatus({ active: false, mode: "drive", label: "" });
          break;
        }
      }
    };

    return subscribeOverlayDraw(handleCommand);
  }, []);

  return (
    <div
      className="fixed inset-0 pointer-events-none select-none overflow-hidden bg-transparent"
      aria-hidden="true"
    >
      {/* Subtle Screen Edge Aura while Rico is Actively Driving or Guiding */}
      {driveStatus.active && (
        <>
          <div
            className="fixed inset-0 rounded-[8px] transition-opacity duration-300"
            style={{
              boxShadow:
                driveStatus.mode === "guide"
                  ? "inset 0 0 0 2px rgba(251, 191, 36, 0.55), inset 0 0 28px rgba(251, 191, 36, 0.14)"
                  : driveStatus.mode === "background"
                    ? "inset 0 0 0 2px rgba(52, 211, 153, 0.48), inset 0 0 24px rgba(52, 211, 153, 0.12)"
                    : "inset 0 0 0 2px rgba(56, 189, 248, 0.55), inset 0 0 28px rgba(56, 189, 248, 0.16)",
            }}
          />
          <div className="fixed bottom-[18px] left-1/2 -translate-x-1/2 flex items-center gap-[8px] rounded-full bg-[#111318]/90 backdrop-blur-md border border-white/15 px-[14px] py-[6px] text-[12px] font-medium text-white/95 shadow-[0_8px_24px_rgba(0,0,0,0.34)]">
            <span
              className={`w-[7px] h-[7px] rounded-full rico-live-dot ${
                driveStatus.mode === "guide"
                  ? "bg-[#FBBF24]"
                  : driveStatus.mode === "background"
                    ? "bg-[#34D399]"
                    : "bg-[#38BDF8]"
              }`}
            />
            <span>
              {driveStatus.label ||
                (driveStatus.mode === "guide"
                  ? "Rico Guide Mode · Visual hints only"
                  : driveStatus.mode === "background"
                    ? "Rico Background Mode · Your mouse is free"
                    : "Rico is working · Move mouse to take over · Esc Esc to stop")}
            </span>
          </div>
        </>
      )}

      {/* Element Highlight Boxes */}
      {highlights.map((hl) => {
        const palette = INK_STROKE[hl.color];
        return (
          <div
            key={hl.id}
            className="fixed rounded-[10px] transition-all duration-200"
            style={{
              left: hl.x,
              top: hl.y,
              width: Math.max(16, hl.width),
              height: Math.max(16, hl.height),
              border: `2px solid ${palette.stroke}`,
              backgroundColor: palette.fill,
              boxShadow: `0 0 18px ${palette.glow}`,
            }}
          >
            {(hl.refTag || hl.label) && (
              <div
                className="absolute -top-[24px] left-0 flex items-center gap-[5px] rounded-[6px] px-[7px] py-[2px] text-[11px] font-semibold text-white whitespace-nowrap shadow-md"
                style={{ backgroundColor: palette.badgeBg }}
              >
                {hl.refTag && (
                  <span className="font-mono opacity-90">{hl.refTag}</span>
                )}
                {hl.label && <span>{hl.label}</span>}
              </div>
            )}
          </div>
        );
      })}

      {/* SVG Layer for Guide Mode Circles & Curved Arrows */}
      {(circles.length > 0 || arrows.length > 0) && (
        <svg
          className="fixed inset-0 w-full h-full overflow-visible"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            {(["blue", "emerald", "amber", "rose"] as OverlayInkColor[]).map(
              (colorKey) => (
                <marker
                  key={colorKey}
                  id={`rico-arrowhead-${colorKey}`}
                  markerWidth="10"
                  markerHeight="10"
                  refX="8"
                  refY="5"
                  orient="auto"
                >
                  <path
                    d="M 0 1.2 L 8.5 5 L 0 8.8 L 2 5 Z"
                    fill={INK_STROKE[colorKey].stroke}
                  />
                </marker>
              )
            )}
          </defs>

          {circles.map((c) => {
            const palette = INK_STROKE[c.color];
            return (
              <g key={c.id}>
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={c.radius}
                  fill={palette.fill}
                  stroke={palette.stroke}
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  className="rico-ink-stroke"
                  style={{
                    filter: `drop-shadow(0 0 10px ${palette.glow})`,
                  }}
                />
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={c.radius + 7}
                  fill="none"
                  stroke={palette.stroke}
                  strokeWidth="1.25"
                  strokeOpacity="0.45"
                  strokeDasharray="6 6"
                />
              </g>
            );
          })}

          {arrows.map((a) => {
            const palette = INK_STROKE[a.color];
            const midX = (a.fromX + a.toX) / 2;
            const midY = (a.fromY + a.toY) / 2 - 36;
            const d = `M ${a.fromX} ${a.fromY} Q ${midX} ${midY} ${a.toX} ${a.toY}`;
            return (
              <g key={a.id}>
                <path
                  d={d}
                  fill="none"
                  stroke={palette.stroke}
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  markerEnd={`url(#rico-arrowhead-${a.color})`}
                  className="rico-ink-stroke"
                  style={{
                    filter: `drop-shadow(0 0 8px ${palette.glow})`,
                  }}
                />
              </g>
            );
          })}
        </svg>
      )}

      {/* Circle Floating Labels */}
      {circles
        .filter((c) => c.label)
        .map((c) => {
          const palette = INK_STROKE[c.color];
          return (
            <div
              key={`${c.id}-lbl`}
              className="fixed -translate-x-1/2 rounded-full px-[10px] py-[3px] text-[11.5px] font-semibold text-white shadow-lg whitespace-nowrap"
              style={{
                left: c.x,
                top: Math.max(12, c.y - c.radius - 30),
                backgroundColor: palette.badgeBg,
              }}
            >
              {c.label}
            </div>
          );
        })}

      {/* Guide Mode On-Screen Text Notes */}
      {notes.map((n) => (
        <div
          key={n.id}
          className={`fixed max-w-[320px] rounded-[14px] border px-[13px] py-[10px] backdrop-blur-xl transition-all duration-200 ${NOTE_THEMES[n.theme]}`}
          style={{
            left: Math.max(16, n.x),
            top: Math.max(16, n.y),
          }}
        >
          {n.title && (
            <div className="text-[11px] font-semibold uppercase tracking-[0.04em] opacity-75 mb-[3px]">
              {n.title}
            </div>
          )}
          <div className="text-[13px] leading-[1.42] font-medium">{n.text}</div>
        </div>
      ))}

      {/* Click Ripples */}
      {ripples.map((r) => {
        const palette = INK_STROKE[r.color];
        return (
          <React.Fragment key={r.id}>
            <div
              className="fixed rounded-full rico-ripple-ring"
              style={{
                left: r.x,
                top: r.y,
                width: 34,
                height: 34,
                border: `2.5px solid ${palette.stroke}`,
                backgroundColor: palette.fill,
                boxShadow: `0 0 16px ${palette.glow}`,
              }}
            />
            {r.button === "double" && (
              <div
                className="fixed rounded-full rico-ripple-ring"
                style={{
                  left: r.x,
                  top: r.y,
                  width: 24,
                  height: 24,
                  border: `2px solid ${palette.stroke}`,
                  animationDelay: "110ms",
                }}
              />
            )}
          </React.Fragment>
        );
      })}

      {/* Cursor Motion Trail */}
      {cursor.visible &&
        trail.map((pt, idx) => (
          <div
            key={pt.id}
            className="fixed rounded-full bg-[#38BDF8]"
            style={{
              left: pt.x - 4,
              top: pt.y - 4,
              width: 8,
              height: 8,
              opacity: ((idx + 1) / (trail.length + 2)) * 0.42,
              filter: "blur(1px)",
            }}
          />
        ))}

      {/* Rico's Own Branded Animated Virtual Cursor */}
      {cursor.visible && (
        <div
          className="fixed top-0 left-0 will-change-transform"
          style={{
            transform: `translate3d(${cursor.x}px, ${cursor.y}px, 0) scale(${
              cursor.state === "clicking" ? 0.88 : 1
            })`,
            transition: `transform ${cursor.speedMs}ms cubic-bezier(0.22, 1, 0.36, 1)`,
          }}
        >
          <svg
            width="28"
            height="32"
            viewBox="0 0 28 32"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            style={{
              filter: "drop-shadow(0 4px 10px rgba(2, 132, 199, 0.45))",
            }}
          >
            <defs>
              <linearGradient
                id="rico-cursor-grad"
                x1="2"
                y1="2"
                x2="24"
                y2="28"
                gradientUnits="userSpaceOnUse"
              >
                <stop offset="0%" stopColor="#38BDF8" />
                <stop offset="100%" stopColor="#0066FF" />
              </linearGradient>
            </defs>
            <path
              d="M3.2 2.4L24.2 13.8L14.5 16.4L11.2 26.2L3.2 2.4Z"
              fill="url(#rico-cursor-grad)"
              stroke="#FFFFFF"
              strokeWidth="2.1"
              strokeLinejoin="round"
            />
          </svg>
          <div className="ml-[16px] -mt-[6px] inline-flex items-center gap-[5px] rounded-full bg-[#111318]/95 border border-white/20 px-[8px] py-[2.5px] text-[11px] font-semibold text-white shadow-[0_6px_16px_rgba(0,0,0,0.35)] whitespace-nowrap">
            <span className="w-[6px] h-[6px] rounded-full bg-[#38BDF8]" />
            <span>
              {cursor.state === "typing"
                ? `${cursor.label} · Typing`
                : cursor.state === "clicking"
                  ? `${cursor.label} · Click`
                  : cursor.label}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
