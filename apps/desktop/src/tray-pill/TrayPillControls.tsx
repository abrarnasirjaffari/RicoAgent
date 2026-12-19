import React, { useEffect, useState } from 'react';
import { DisplayMode, SpendMetrics } from './types';
import { formatTrayStatus } from './formatTrayStatus';
import {
  loadTrayDisplayMode,
  saveTrayDisplayMode,
  updateSystemTray,
} from './trayBridge';

export interface TrayPillControlsProps {
  metrics: SpendMetrics;
  initialMode?: DisplayMode;
  onModeChange?: (mode: DisplayMode) => void;
  className?: string;
}

export const TrayPillControls: React.FC<TrayPillControlsProps> = ({
  metrics,
  initialMode,
  onModeChange,
  className = '',
}) => {
  const [mode, setMode] = useState<DisplayMode>(() => initialMode ?? loadTrayDisplayMode());
  const [hoverRevealed, setHoverRevealed] = useState(false);
  const [pinnedReveal, setPinnedReveal] = useState(false);

  const isRevealed = mode === 'privacy' && (hoverRevealed || pinnedReveal);

  useEffect(() => {
    void updateSystemTray(metrics, { mode });
  }, [
    metrics.currentBurn,
    metrics.budgetCeiling,
    metrics.currency,
    metrics.activeMandatesCount,
    metrics.anomalyHoldsCount,
    mode,
  ]);

  const handleSelect = (newMode: DisplayMode) => {
    setMode(newMode);
    setPinnedReveal(false);
    saveTrayDisplayMode(newMode);
    onModeChange?.(newMode);
  };

  const status = formatTrayStatus(metrics, { mode, revealed: isRevealed });

  const getStatusBadgeClasses = () => {
    switch (status.status) {
      case 'hold_required':
        return 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]';
      case 'near_limit':
        return 'border-[#FED7AA] bg-[#FFF7ED] text-[#C2410C]';
      case 'calm':
      default:
        return 'border-[#BBF7D0] bg-[#DCFCE7]/70 text-[#15803D]';
    }
  };

  return (
    <section
      className={`rounded-2xl border border-[#DCE7F3] bg-white p-3.5 text-sm shadow-sm ${className}`}
    >
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-[#52637A]">
          Tray Pill Display
        </span>
        <button
          type="button"
          title={status.tooltip}
          aria-label={
            mode === 'privacy'
              ? isRevealed
                ? `Spend revealed: ${status.title}. Click to mask again.`
                : 'Spend masked in Privacy Mode. Hover or click to reveal.'
              : `Tray status: ${status.title}`
          }
          onMouseEnter={() => setHoverRevealed(true)}
          onMouseLeave={() => setHoverRevealed(false)}
          onClick={() => {
            if (mode === 'privacy') {
              setPinnedReveal((prev) => !prev);
            }
          }}
          className={`flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums transition ${getStatusBadgeClasses()} ${
            mode === 'privacy' ? 'cursor-pointer' : 'cursor-default'
          }`}
        >
          {status.title}
        </button>
      </div>

      <div
        role="radiogroup"
        aria-label="Menu-bar and system-tray display mode"
        className="grid grid-cols-3 gap-1 rounded-xl border border-[#E2ECF6] bg-[#F1F5F9] p-1"
      >
        {(['full', 'compact', 'privacy'] as const).map((option) => {
          const active = mode === option;
          const label =
            option === 'full' ? 'Full' : option === 'compact' ? 'Compact' : 'Privacy';
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => handleSelect(option)}
              className={`rounded-lg px-2 py-1 text-xs font-medium transition ${
                active
                  ? 'bg-white text-[#0F172A] shadow-sm'
                  : 'text-[#52637A] hover:bg-white/60 hover:text-[#0F172A]'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      <div className="mt-2 flex items-center justify-between text-[10px] text-[#64748B]">
        <span>
          {mode === 'privacy'
            ? 'Amounts hidden — hover or click pill to peek'
            : 'Hover system tray icon for burn breakdown'}
        </span>
        <span className="font-mono tabular-nums">
          {mode === 'privacy' && !isRevealed ? '••% cap' : `${status.burnPercentage}% of cap`}
        </span>
      </div>
    </section>
  );
};
