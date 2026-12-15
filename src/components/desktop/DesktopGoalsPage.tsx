"use client";

import React, { useState } from "react";
import {
  ArrowUpRight,
  Check,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Plus,
  Trash2,
} from "lucide-react";
import type { DesktopGoal } from "./types";

interface DesktopGoalsPageProps {
  goals: DesktopGoal[];
  onToggleComplete: (id: string) => void;
  onTogglePause: (id: string) => void;
  onBumpProgress: (id: string) => void;
  onDeleteGoal: (id: string) => void;
  onCreateGoal: (goal: {
    title: string;
    targetLabel: string;
    category: DesktopGoal["category"];
  }) => void;
  onDiscussGoal: (goal: DesktopGoal) => void;
  isSidebarOpen: boolean;
  onOpenSidebar: () => void;
  isDrawerOpen: boolean;
  onOpenDrawer: () => void;
}

export function DesktopGoalsPage({
  goals,
  onToggleComplete,
  onTogglePause,
  onBumpProgress,
  onDeleteGoal,
  onCreateGoal,
  onDiscussGoal,
  isSidebarOpen,
  onOpenSidebar,
  isDrawerOpen,
  onOpenDrawer,
}: DesktopGoalsPageProps) {
  const [isCreating, setIsCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [targetLabel, setTargetLabel] = useState("");
  const [category, setCategory] = useState<DesktopGoal["category"]>("Savings");

  const trackingGoals = goals.filter((g) => g.status === "tracking");
  const pausedGoals = goals.filter((g) => g.status === "paused");
  const completedGoals = goals.filter((g) => g.status === "completed");

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    onCreateGoal({
      title: title.trim(),
      targetLabel: targetLabel.trim() || "Target active",
      category,
    });
    setTitle("");
    setTargetLabel("");
    setCategory("Savings");
    setIsCreating(false);
  };

  const renderGoalRow = (goal: DesktopGoal) => {
    const isDone = goal.status === "completed";
    const isPaused = goal.status === "paused";
    return (
      <div
        key={goal.id}
        className="group px-[18px] py-[15px] flex items-start gap-[13px] transition-colors hover:bg-[#FAFAFB]"
      >
        {/* Crisp Muse-style checkbox */}
        <button
          type="button"
          onClick={() => onToggleComplete(goal.id)}
          aria-label={isDone ? `Reopen ${goal.title}` : `Complete ${goal.title}`}
          className={`mt-[2px] w-[18px] h-[18px] shrink-0 rounded-[5px] border flex items-center justify-center transition-colors ${
            isDone
              ? "bg-[#111318] border-[#111318] text-white"
              : "bg-white border-[#9CA3AF] hover:border-[#111318]"
          }`}
        >
          {isDone && <Check className="w-[12px] h-[12px]" strokeWidth={2.5} />}
        </button>

        {/* Body */}
        <div className="flex-1 min-w-0 flex flex-col gap-[6px]">
          <div className="flex items-start justify-between gap-[12px]">
            <div className="flex flex-col gap-[2px] min-w-0">
              <span
                className={`text-[14px] font-semibold leading-[1.3] ${
                  isDone ? "line-through text-[#8E95A2]" : "text-[#111318]"
                }`}
              >
                {goal.title}
              </span>
              <span className="text-[12.5px] text-[#6B7280] leading-[1.4]">
                {goal.subtitle}
              </span>
            </div>

            <div className="flex items-center gap-[8px] shrink-0">
              <span className="text-[11.5px] font-medium text-[#5F6673] bg-[#F4F5F7] px-[8px] py-[2px] rounded-full">
                {goal.category}
              </span>
              {!isDone && (
                <span className="text-[12px] font-semibold text-[#111318] tabular-nums w-[34px] text-right">
                  {goal.progress}%
                </span>
              )}
            </div>
          </div>

          {/* Slim, restrained progress track */}
          {!isDone && (
            <div className="w-full h-[4px] rounded-full bg-[#ECEEF2] overflow-hidden">
              <div
                style={{ width: `${Math.min(100, Math.max(0, goal.progress))}%` }}
                className={`h-full rounded-full transition-all duration-300 ${
                  isPaused ? "bg-[#9CA3AF]" : "bg-[#0082FB]"
                }`}
              />
            </div>
          )}

          {/* Quiet Action Row */}
          <div className="pt-[2px] flex items-center justify-between gap-[12px]">
            <div className="flex items-center gap-[12px]">
              <button
                type="button"
                onClick={() => onDiscussGoal(goal)}
                className="inline-flex items-center gap-[3px] text-[12px] font-semibold text-[#0082FB] hover:text-[#0064E0] transition-colors"
              >
                Ask Rico
                <ArrowUpRight className="w-[12.5px] h-[12.5px]" strokeWidth={2} />
              </button>

              {!isDone && (
                <>
                  <button
                    type="button"
                    onClick={() => onBumpProgress(goal.id)}
                    className="text-[12px] font-medium text-[#5F6673] hover:text-[#111318] transition-colors"
                  >
                    +10% progress
                  </button>
                  <button
                    type="button"
                    onClick={() => onTogglePause(goal.id)}
                    className="inline-flex items-center gap-[4px] text-[12px] font-medium text-[#5F6673] hover:text-[#111318] transition-colors"
                  >
                    {isPaused ? (
                      <>
                        <Play className="w-[11px] h-[11px]" strokeWidth={2} />
                        Resume
                      </>
                    ) : (
                      <>
                        <Pause className="w-[11px] h-[11px]" strokeWidth={2} />
                        Pause
                      </>
                    )}
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-[8px]">
              <span className="text-[11.5px] text-[#8E95A2]">{goal.updatedAt}</span>
              <button
                type="button"
                onClick={() => onDeleteGoal(goal.id)}
                aria-label={`Remove ${goal.title}`}
                className="w-[24px] h-[24px] rounded-[6px] flex items-center justify-center text-[#9CA3AF] opacity-0 group-hover:opacity-100 hover:bg-[#F3F4F6] hover:text-[#DC2626] transition-all"
              >
                <Trash2 className="w-[12.5px] h-[12.5px]" strokeWidth={1.7} />
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#FFFFFF] flex flex-col overflow-hidden">
      {/* Top Bar when collapsed */}
      {(!isSidebarOpen || !isDrawerOpen) && (
        <div className="w-full px-[28px] pt-[16px] flex items-center justify-between shrink-0">
          <div>
            {!isSidebarOpen && (
              <button
                type="button"
                onClick={onOpenSidebar}
                aria-label="Open sidebar"
                className="w-[34px] h-[34px] rounded-full bg-[#F7F8FA] border border-[#ECEEF2] flex items-center justify-center text-[#5F6673] hover:text-[#111318] transition-colors"
              >
                <PanelLeft className="w-[15.5px] h-[15.5px]" strokeWidth={1.65} />
              </button>
            )}
          </div>
          <div>
            {!isDrawerOpen && (
              <button
                type="button"
                onClick={onOpenDrawer}
                aria-label="Open activity drawer"
                className="w-[34px] h-[34px] rounded-full bg-white border border-[#E6E8ED] flex items-center justify-center text-[#5F6673] hover:text-[#111318] transition-colors"
              >
                <PanelRight className="w-[15.5px] h-[15.5px]" strokeWidth={1.65} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Centered Content */}
      <div className="flex-1 min-h-0 overflow-y-auto rico-scroller px-[36px] py-[28px]">
        <div className="w-full max-w-[700px] mx-auto flex flex-col gap-[22px]">
          {/* Header Row */}
          <header className="flex items-start justify-between gap-[16px]">
            <div className="flex flex-col gap-[5px]">
              <h1 className="text-[26px] font-bold tracking-[-0.5px] text-[#111318] leading-tight">
                Goals
              </h1>
              <p className="text-[13.5px] text-[#6B7280] leading-[1.45]">
                Financial targets and milestones Rico actively monitors for you.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsCreating((prev) => !prev)}
              className="h-[36px] px-[15px] rounded-full bg-[#111318] hover:bg-[#232730] text-white text-[13px] font-semibold flex items-center gap-[6px] transition-colors shrink-0"
            >
              <Plus className="w-[14px] h-[14px]" strokeWidth={2.2} />
              New goal
            </button>
          </header>

          {/* Quiet Summary Strip */}
          <div className="w-full rounded-[14px] bg-[#FAFAFB] border border-[#ECEEF2] px-[20px] py-[13px] grid grid-cols-3 divide-x divide-[#E6E8ED]">
            <div className="pr-[16px] flex flex-col gap-[2px]">
              <span className="text-[11.5px] font-medium text-[#6B7280]">
                Tracking
              </span>
              <span className="text-[19px] font-bold text-[#111318] tabular-nums leading-tight">
                {trackingGoals.length}
              </span>
            </div>
            <div className="px-[16px] flex flex-col gap-[2px]">
              <span className="text-[11.5px] font-medium text-[#6B7280]">
                Avg. progress
              </span>
              <span className="text-[19px] font-bold text-[#111318] tabular-nums leading-tight">
                {trackingGoals.length
                  ? `${Math.round(
                      trackingGoals.reduce((sum, g) => sum + g.progress, 0) /
                        trackingGoals.length
                    )}%`
                  : "0%"}
              </span>
            </div>
            <div className="pl-[16px] flex flex-col gap-[2px]">
              <span className="text-[11.5px] font-medium text-[#6B7280]">
                Completed
              </span>
              <span className="text-[19px] font-bold text-[#111318] tabular-nums leading-tight">
                {completedGoals.length}
              </span>
            </div>
          </div>

          {/* Inline New Goal Composer */}
          {isCreating && (
            <form
              onSubmit={handleSubmit}
              className="w-full bg-white border border-[#D4E4FC] rounded-[16px] p-[16px] shadow-[0_4px_16px_rgba(0,130,251,0.06)] flex flex-col gap-[12px]"
            >
              <div className="flex flex-col gap-[8px]">
                <input
                  type="text"
                  autoFocus
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Goal title (e.g. Save $1,000 for Q1 cloud reserve)"
                  className="w-full h-[36px] rounded-[9px] bg-[#F8F9FA] border border-[#E2E5EC] px-[12px] text-[13.5px] text-[#111318] placeholder:text-[#8E95A2] focus:outline-none focus:bg-white focus:border-[#0082FB]"
                />
                <div className="grid grid-cols-2 gap-[8px]">
                  <input
                    type="text"
                    value={targetLabel}
                    onChange={(e) => setTargetLabel(e.target.value)}
                    placeholder="Target note (e.g. $1,000 by Mar 31)"
                    className="h-[34px] rounded-[9px] bg-[#F8F9FA] border border-[#E2E5EC] px-[12px] text-[13px] text-[#111318] placeholder:text-[#8E95A2] focus:outline-none focus:bg-white focus:border-[#0082FB]"
                  />
                  <div className="flex items-center gap-[5px]">
                    {(["Savings", "Credits", "Runway", "Personal"] as const).map(
                      (cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setCategory(cat)}
                          className={`flex-1 h-[34px] rounded-[9px] text-[12px] font-medium border transition-colors ${
                            category === cat
                              ? "bg-[#111318] border-[#111318] text-white"
                              : "bg-white border-[#E2E5EC] text-[#4B5563] hover:bg-[#F7F8FA]"
                          }`}
                        >
                          {cat}
                        </button>
                      )
                    )}
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-end gap-[8px]">
                <button
                  type="button"
                  onClick={() => setIsCreating(false)}
                  className="h-[32px] px-[14px] rounded-full bg-[#F3F4F6] hover:bg-[#E5E7EB] text-[12.5px] font-medium text-[#374151] transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!title.trim()}
                  className="h-[32px] px-[16px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] disabled:opacity-45 text-[12.5px] font-semibold text-white transition-colors"
                >
                  Create goal
                </button>
              </div>
            </form>
          )}

          {/* Tracking Card (Exact Muse lGZ3i Pattern) */}
          <section className="w-full bg-white border border-[#ECEEF2] rounded-[18px] shadow-[0_2px_12px_rgba(15,23,42,0.03)] overflow-hidden">
            <div className="px-[18px] pt-[16px] pb-[12px] border-b border-[#F1F3F5] flex items-center justify-between">
              <div className="flex items-center gap-[8px]">
                <span className="w-[18px] h-[18px] rounded-full bg-[#DCFCE7] flex items-center justify-center">
                  <span className="w-[7px] h-[7px] rounded-full bg-[#16A34A]" />
                </span>
                <span className="text-[13.5px] font-semibold text-[#15803D]">
                  Tracking
                </span>
              </div>
              <span className="text-[12px] text-[#8E95A2] tabular-nums">
                {trackingGoals.length} active
              </span>
            </div>

            {trackingGoals.length === 0 ? (
              <div className="px-[18px] py-[28px] text-center text-[13px] text-[#6B7280]">
                No active goals right now. Click <strong>New goal</strong> or promote one from <strong>Ideas</strong>.
              </div>
            ) : (
              <div className="divide-y divide-[#F1F3F5]">
                {trackingGoals.map(renderGoalRow)}
              </div>
            )}
          </section>

          {/* Paused Section (only shown if any paused) */}
          {pausedGoals.length > 0 && (
            <section className="w-full bg-white border border-[#ECEEF2] rounded-[18px] overflow-hidden">
              <div className="px-[18px] pt-[14px] pb-[11px] border-b border-[#F1F3F5] flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#5F6673]">
                  Paused
                </span>
                <span className="text-[12px] text-[#8E95A2] tabular-nums">
                  {pausedGoals.length}
                </span>
              </div>
              <div className="divide-y divide-[#F1F3F5]">
                {pausedGoals.map(renderGoalRow)}
              </div>
            </section>
          )}

          {/* Completed Section */}
          {completedGoals.length > 0 && (
            <section className="w-full bg-white border border-[#ECEEF2] rounded-[18px] overflow-hidden">
              <div className="px-[18px] pt-[14px] pb-[11px] border-b border-[#F1F3F5] flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#5F6673]">
                  Completed
                </span>
                <span className="text-[12px] text-[#8E95A2] tabular-nums">
                  {completedGoals.length}
                </span>
              </div>
              <div className="divide-y divide-[#F1F3F5]">
                {completedGoals.map(renderGoalRow)}
              </div>
            </section>
          )}
        </div>
      </div>
    </main>
  );
}
