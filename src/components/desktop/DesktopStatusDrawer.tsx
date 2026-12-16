"use client";

import React, { useState } from "react";
import Image from "next/image";
import {
  Calendar,
  Check,
  Clock,
  Fingerprint,
  List,
  Mail,
  MousePointer2,
  Pencil,
  Play,
  Plus,
  Shield,
  ShieldCheck,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import type { AuthUser } from "@/lib/auth/types";
import { LiveControlIcon } from "./BrandIcons";
import type { DesktopSettingsState } from "./settings/types";
import type {
  DesktopActivityItem,
  DesktopApprovalRequest,
  DesktopScheduleItem,
  DrawerSegmentId,
} from "./types";

interface DesktopStatusDrawerProps {
  activeSegment: DrawerSegmentId;
  onSelectSegment: (segment: DrawerSegmentId) => void;
  approval: DesktopApprovalRequest;
  onAllowApproval: () => void;
  onDenyApproval: () => void;
  onResetApproval: () => void;
  activities: DesktopActivityItem[];
  schedules: DesktopScheduleItem[];
  onToggleSchedule: (id: string) => void;
  onRunScheduleNow: (job: DesktopScheduleItem) => void;
  onCreateSchedule: (title: string, cadence: string) => void;
  onDeleteSchedule: (id: string) => void;
  settings: DesktopSettingsState;
  onUpdateSetting: <K extends keyof DesktopSettingsState>(
    key: K,
    value: DesktopSettingsState[K]
  ) => void;
  authUser?: AuthUser | null;
  onClose: () => void;
  onOpenSettingsSection?: (
    section: "general" | "permissions" | "voice-avatar" | "secure-store" | "data-controls"
  ) => void;
}

const SEGMENTS: Array<{
  id: DrawerSegmentId;
  label: string;
  icon: LucideIcon;
}> = [
  { id: "activity", label: "Activity", icon: List },
  { id: "permissions", label: "Permissions", icon: ShieldCheck },
  { id: "schedule", label: "Schedule", icon: Clock },
  { id: "identity", label: "Identity", icon: Fingerprint },
];

function ActivityGlyph({ kind }: { kind?: DesktopActivityItem["kind"] }) {
  const cls = "w-[15.5px] h-[15.5px] text-[#374151]";
  switch (kind) {
    case "seats":
      return <MousePointer2 className={cls} strokeWidth={1.65} />;
    case "calendar":
      return <Calendar className={cls} strokeWidth={1.65} />;
    case "mail":
      return <Mail className={cls} strokeWidth={1.65} />;
    case "shield":
      return <Shield className={cls} strokeWidth={1.65} />;
    case "control":
      return <LiveControlIcon className={cls} />;
    case "check":
    default:
      return <Check className={cls} strokeWidth={1.85} />;
  }
}

export function DesktopStatusDrawer({
  activeSegment,
  onSelectSegment,
  approval,
  onAllowApproval,
  onDenyApproval,
  onResetApproval,
  activities,
  schedules,
  onToggleSchedule,
  onRunScheduleNow,
  onCreateSchedule,
  onDeleteSchedule,
  settings,
  onUpdateSetting,
  authUser,
  onClose,
  onOpenSettingsSection,
}: DesktopStatusDrawerProps) {
  const [isAddingSchedule, setIsAddingSchedule] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newCadence, setNewCadence] = useState("Daily · 9:00 am");

  const handleAddScheduleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newTitle.trim();
    if (!cleaned) return;
    onCreateSchedule(cleaned, newCadence.trim() || "Daily · 9:00 am");
    setNewTitle("");
    setNewCadence("Daily · 9:00 am");
    setIsAddingSchedule(false);
  };

  return (
    <aside
      aria-label="Rico status and activity"
      className="w-[356px] shrink-0 h-full bg-[#FFFFFF] border-l border-[#ECEEF2] flex flex-col gap-[18px] pt-[18px] px-[22px] pb-[20px] overflow-y-auto rico-scroller"
    >
      {/* Drawer Close Row */}
      <div className="w-full flex items-center justify-end shrink-0">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close status drawer"
          className="w-[26px] h-[26px] -mr-[4px] rounded-[7px] flex items-center justify-center text-[#5F6673] hover:bg-[#F3F4F6] hover:text-[#111318] transition-colors cursor-pointer"
        >
          <X className="w-[16px] h-[16px]" strokeWidth={1.65} />
        </button>
      </div>

      {/* Agent Identity Header */}
      <div className="w-full flex flex-col items-center gap-[8px] shrink-0">
        <div className="relative w-[92px] h-[92px]">
          <div className="w-[92px] h-[92px] rounded-full border-[1.5px] border-[#ECEEF2] overflow-hidden bg-gradient-to-b from-[#F8F9FB] to-[#EBEEF3] p-[10px] flex items-center justify-center">
            <Image
              src="/brand-rico-mark-transparent.png"
              alt="Rico identity avatar"
              width={72}
              height={72}
              unoptimized
              className="w-full h-full object-contain drop-shadow-[0_4px_8px_rgba(15,23,42,0.12)]"
            />
          </div>
          <button
            type="button"
            onClick={() => onOpenSettingsSection?.("voice-avatar")}
            aria-label="Edit agent identity"
            className="absolute left-[64px] top-[64px] w-[28px] h-[28px] rounded-full bg-white border border-[#E5E7EB] shadow-[0_2px_6px_rgba(0,0,0,0.08)] flex items-center justify-center text-[#374151] hover:bg-[#F7F8FA] transition-colors cursor-pointer"
          >
            <Pencil className="w-[12.5px] h-[12.5px]" strokeWidth={1.7} />
          </button>
        </div>

        <div className="flex flex-col items-center gap-[4px]">
          <h1 className="text-[22px] font-bold tracking-[-0.4px] text-[#111318] leading-[1.2]">
            Rico
          </h1>
          <div className="flex items-center gap-[7px]">
            <span className="w-[7px] h-[7px] rounded-full bg-[#16A34A] ring-[3px] ring-[#16A34A]/15 shrink-0" />
            <span className="text-[13px] font-medium text-[#6B7280] leading-none">
              Connected · {settings.activeSpaceRole}
            </span>
          </div>
        </div>
      </div>

      {/* 4-Icon Segmented Bar */}
      <div
        role="tablist"
        aria-label="Drawer views"
        className="w-full h-[38px] bg-[#F3F4F6] rounded-full p-[3px] flex items-center gap-[2px] shrink-0"
      >
        {SEGMENTS.map((seg) => {
          const Icon = seg.icon;
          const isActive = activeSegment === seg.id;
          return (
            <button
              key={seg.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-label={seg.label}
              onClick={() => onSelectSegment(seg.id)}
              className={`flex-1 h-full rounded-full flex items-center justify-center transition-all cursor-pointer ${
                isActive
                  ? "bg-white text-[#111318] shadow-[0_1px_4px_rgba(0,0,0,0.07)]"
                  : "bg-transparent text-[#6B7280] hover:text-[#111318]"
              }`}
            >
              <Icon className="w-[15.5px] h-[15.5px]" strokeWidth={1.65} />
            </button>
          );
        })}
      </div>

      {/* Inline Approval Request */}
      <div className="w-full bg-[#F7FAFF] border border-[#D4E4FC] rounded-[16px] p-[14px] flex flex-col gap-[10px] shrink-0">
        <div className="w-full flex items-center justify-between gap-[8px]">
          <span className="text-[13px] font-semibold text-[#111318] leading-tight">
            {approval.title}
          </span>
          <span className="text-[13.5px] font-bold text-[#0064E0] tabular-nums leading-tight">
            {approval.price}
          </span>
        </div>

        <p className="text-[12px] font-normal text-[#5F6673] leading-[1.35]">
          {approval.description}
        </p>

        {approval.status === "pending" ? (
          <div className="w-full flex items-center gap-[8px]">
            <button
              type="button"
              onClick={onDenyApproval}
              className="flex-1 h-[32px] rounded-full bg-[#E5E7EB] hover:bg-[#D8DCE3] text-[12.5px] font-semibold text-[#374151] transition-colors cursor-pointer"
            >
              Deny
            </button>
            <button
              type="button"
              onClick={onAllowApproval}
              className="flex-1 h-[32px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-[12.5px] font-semibold text-white transition-colors cursor-pointer"
            >
              Allow
            </button>
          </div>
        ) : (
          <div className="w-full flex items-center justify-between pt-[2px]">
            <span
              className={`text-[12px] font-semibold ${
                approval.status === "allowed"
                  ? "text-[#16A34A]"
                  : "text-[#DC2626]"
              }`}
            >
              {approval.status === "allowed"
                ? "Approved · Verified locally"
                : "Denied · No charge made"}
            </span>
            <button
              type="button"
              onClick={onResetApproval}
              className="text-[11.5px] font-medium text-[#0082FB] hover:underline cursor-pointer"
            >
              Reset
            </button>
          </div>
        )}
      </div>

      {/* Segment Body */}
      {activeSegment === "activity" && (
        <div className="w-full flex flex-col gap-[14px]">
          <h2 className="text-[14px] font-bold text-[#111318] leading-none">
            Today
          </h2>

          <div className="flex flex-col gap-[13px]">
            {activities.map((item) => (
              <div key={item.id} className="w-full flex items-start gap-[12px]">
                <div className="w-[36px] h-[36px] shrink-0 rounded-[10px] bg-[#F7F8FA] border border-[#ECEEF2] flex items-center justify-center">
                  <ActivityGlyph kind={item.kind} />
                </div>
                <div className="flex-1 min-w-0 flex flex-col gap-[2px]">
                  <span className="text-[13.5px] font-semibold text-[#111318] leading-[1.3]">
                    {item.title}
                  </span>
                  <span className="text-[12.5px] font-normal text-[#6B7280] leading-[1.35]">
                    {item.description}
                  </span>
                  <span className="text-[11.5px] font-normal text-[#8E95A2] leading-[1.3] mt-[1px]">
                    {item.time}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeSegment === "permissions" && (
        <div className="w-full flex flex-col gap-[12px]">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-bold text-[#111318] leading-none">
              Active Guardrails
            </h2>
            <button
              type="button"
              onClick={() => onOpenSettingsSection?.("permissions")}
              className="text-[12px] font-medium text-[#0082FB] hover:underline cursor-pointer"
            >
              Configure
            </button>
          </div>
          <div className="flex flex-col gap-[8px]">
            {[
              {
                label: "Approve every payment",
                value: settings.requireConfirmEveryPay ? "Always ask" : "Mandate cap",
                checked: settings.requireConfirmEveryPay,
                onClick: () =>
                  onUpdateSetting(
                    "requireConfirmEveryPay",
                    !settings.requireConfirmEveryPay
                  ),
              },
              {
                label: "Price-spike hold (>20%)",
                value: settings.priceSpikeGuard ? "Active" : "Off",
                checked: settings.priceSpikeGuard,
                onClick: () =>
                  onUpdateSetting("priceSpikeGuard", !settings.priceSpikeGuard),
              },
              {
                label: "Instant mouse takeover",
                value: settings.instantTakeover ? "Enabled" : "Off",
                checked: settings.instantTakeover,
                onClick: () =>
                  onUpdateSetting("instantTakeover", !settings.instantTakeover),
              },
            ].map((row) => (
              <button
                key={row.label}
                type="button"
                onClick={row.onClick}
                className="w-full px-[12px] py-[10px] rounded-[11px] bg-[#F7F8FA] hover:bg-[#F1F3F6] border border-[#ECEEF2] flex items-center justify-between transition-colors cursor-pointer"
              >
                <span className="text-[13px] font-medium text-[#2D333D]">
                  {row.label}
                </span>
                <span
                  className={`text-[11.5px] font-semibold px-[8px] py-[2px] rounded-full ${
                    row.checked
                      ? "bg-[#EFF6FF] text-[#0082FB]"
                      : "bg-[#E5E7EB] text-[#6B7280]"
                  }`}
                >
                  {row.value}
                </span>
              </button>
            ))}
            <div className="px-[12px] py-[10px] rounded-[11px] bg-[#F7F8FA] border border-[#ECEEF2] flex items-center justify-between">
              <span className="text-[13px] font-medium text-[#2D333D]">
                Monthly guardrail
              </span>
              <span className="text-[12px] font-semibold text-[#111318] tabular-nums">
                ${settings.monthlyCeiling} / mo
              </span>
            </div>
          </div>
        </div>
      )}

      {activeSegment === "schedule" && (
        <div className="w-full flex flex-col gap-[12px]">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-bold text-[#111318] leading-none">
              Scheduled Routines
            </h2>
            <button
              type="button"
              onClick={() => setIsAddingSchedule((v) => !v)}
              className="text-[12px] font-medium text-[#0082FB] hover:underline flex items-center gap-[3px] cursor-pointer"
            >
              <Plus className="w-[13px] h-[13px]" />
              New
            </button>
          </div>

          {isAddingSchedule && (
            <form
              onSubmit={handleAddScheduleSubmit}
              className="p-[10px] rounded-[12px] bg-[#F7F8FA] border border-[#ECEEF2] flex flex-col gap-[7px]"
            >
              <input
                type="text"
                autoFocus
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Routine (e.g. Check AWS bill)"
                className="h-[32px] rounded-[8px] bg-white border border-[#E2E5EC] px-[9px] text-[12.5px] text-[#111318] focus:outline-none focus:border-[#0082FB]"
              />
              <div className="flex items-center gap-[6px]">
                <input
                  type="text"
                  value={newCadence}
                  onChange={(e) => setNewCadence(e.target.value)}
                  placeholder="Daily · 9:00 am"
                  className="flex-1 h-[30px] rounded-[8px] bg-white border border-[#E2E5EC] px-[9px] text-[12px] text-[#111318] focus:outline-none"
                />
                <button
                  type="submit"
                  className="h-[30px] px-[12px] rounded-full bg-[#0082FB] text-white text-[12px] font-semibold cursor-pointer"
                >
                  Add
                </button>
              </div>
            </form>
          )}

          <div className="flex flex-col gap-[8px]">
            {schedules.map((job) => (
              <div
                key={job.id}
                className="px-[12px] py-[10px] rounded-[11px] bg-[#F7F8FA] border border-[#ECEEF2] flex flex-col gap-[6px]"
              >
                <div className="flex items-start justify-between gap-[8px]">
                  <div className="flex flex-col gap-[2px] min-w-0">
                    <span
                      className={`text-[13px] font-semibold truncate ${
                        job.enabled ? "text-[#111318]" : "text-[#8E95A2] line-through"
                      }`}
                    >
                      {job.title}
                    </span>
                    <span className="text-[11.5px] text-[#6B7280]">
                      {job.cadence}
                      {job.lastRun ? ` · Ran ${job.lastRun}` : ""}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label={`Toggle ${job.title}`}
                    onClick={() => onToggleSchedule(job.id)}
                    className={`w-[32px] h-[18px] rounded-full p-[2px] transition-colors shrink-0 flex items-center cursor-pointer ${
                      job.enabled ? "bg-[#0082FB]" : "bg-[#D1D5DB]"
                    }`}
                  >
                    <span
                      data-keep-white
                      className={`w-[14px] h-[14px] rounded-full bg-white transition-transform ${
                        job.enabled ? "translate-x-[14px]" : "translate-x-0"
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between pt-[2px]">
                  <button
                    type="button"
                    onClick={() => onRunScheduleNow(job)}
                    className="text-[11.5px] font-semibold text-[#0082FB] hover:underline flex items-center gap-[4px] cursor-pointer"
                  >
                    <Play className="w-[10.5px] h-[10.5px]" />
                    Run now
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${job.title}`}
                    onClick={() => onDeleteSchedule(job.id)}
                    className="text-[#9CA3AF] hover:text-[#DC2626] transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-[12.5px] h-[12.5px]" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeSegment === "identity" && (
        <div className="w-full flex flex-col gap-[12px]">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-bold text-[#111318] leading-none">
              Local Identity &amp; Vault
            </h2>
            <button
              type="button"
              onClick={() => onOpenSettingsSection?.("data-controls")}
              className="text-[12px] font-medium text-[#0082FB] hover:underline cursor-pointer"
            >
              Edit files
            </button>
          </div>
          <div className="flex flex-col gap-[8px]">
            {authUser && (
              <button
                type="button"
                onClick={() => onOpenSettingsSection?.("general")}
                className="px-[12px] py-[10px] rounded-[11px] bg-[#F7FAFF] hover:bg-[#EFF6FF] border border-[#D4E4FC] flex flex-col items-start gap-[2px] text-left transition-colors cursor-pointer"
              >
                <span className="text-[13px] font-semibold text-[#111318]">
                  Google Account · {authUser.fullName}
                </span>
                <span className="text-[12px] text-[#5F6673] truncate w-full">
                  {authUser.email} · Deals &amp; credits unlocked
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenSettingsSection?.("data-controls")}
              className="px-[12px] py-[10px] rounded-[11px] bg-[#F7F8FA] hover:bg-[#F1F3F6] border border-[#ECEEF2] flex flex-col items-start gap-[2px] text-left transition-colors cursor-pointer"
            >
              <span className="text-[13px] font-semibold text-[#111318]">
                MEMORY.md
              </span>
              <span className="text-[12px] text-[#6B7280]">
                {settings.activeSpaceRole} · {settings.currency} · $
                {settings.monthlyCeiling}/mo cap
              </span>
            </button>
            <button
              type="button"
              onClick={() => onOpenSettingsSection?.("data-controls")}
              className="px-[12px] py-[10px] rounded-[11px] bg-[#F7F8FA] hover:bg-[#F1F3F6] border border-[#ECEEF2] flex flex-col items-start gap-[2px] text-left transition-colors cursor-pointer"
            >
              <span className="text-[13px] font-semibold text-[#111318]">
                SOUL.md
              </span>
              <span className="text-[12px] text-[#6B7280]">
                {settings.mainModel} · Hard approval guardrails
              </span>
            </button>
            <button
              type="button"
              onClick={() => onOpenSettingsSection?.("secure-store")}
              className="px-[12px] py-[10px] rounded-[11px] bg-[#F7F8FA] hover:bg-[#F1F3F6] border border-[#ECEEF2] flex flex-col items-start gap-[2px] text-left transition-colors cursor-pointer"
            >
              <span className="text-[13px] font-semibold text-[#111318]">
                Agent-Blind Vault
              </span>
              <span className="text-[12px] text-[#6B7280]">
                {settings.vaultEntries.length} vaulted token
                {settings.vaultEntries.length === 1 ? "" : "s"} · OS Keystore
              </span>
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
