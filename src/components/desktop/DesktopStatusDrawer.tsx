"use client";

import React from "react";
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
  Shield,
  ShieldCheck,
  X,
  type LucideIcon,
} from "lucide-react";
import { LiveControlIcon } from "./BrandIcons";
import type {
  DesktopActivityItem,
  DesktopApprovalRequest,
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
  onClose: () => void;
  onOpenSettingsSection?: (section: "permissions" | "voice-avatar" | "secure-store" | "data-controls") => void;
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
  onClose,
  onOpenSettingsSection,
}: DesktopStatusDrawerProps) {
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
          className="w-[26px] h-[26px] -mr-[4px] rounded-[7px] flex items-center justify-center text-[#5F6673] hover:bg-[#F3F4F6] hover:text-[#111318] transition-colors"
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
            className="absolute left-[64px] top-[64px] w-[28px] h-[28px] rounded-full bg-white border border-[#E5E7EB] shadow-[0_2px_6px_rgba(0,0,0,0.08)] flex items-center justify-center text-[#374151] hover:bg-[#F7F8FA] transition-colors"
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
              Connected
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
              className={`flex-1 h-full rounded-full flex items-center justify-center transition-all ${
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
              className="flex-1 h-[32px] rounded-full bg-[#E5E7EB] hover:bg-[#D8DCE3] text-[12.5px] font-semibold text-[#374151] transition-colors"
            >
              Deny
            </button>
            <button
              type="button"
              onClick={onAllowApproval}
              className="flex-1 h-[32px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-[12.5px] font-semibold text-white transition-colors"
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
              className="text-[11.5px] font-medium text-[#0082FB] hover:underline"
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
              className="text-[12px] font-medium text-[#0082FB] hover:underline"
            >
              Configure
            </button>
          </div>
          <div className="flex flex-col gap-[8px]">
            {[
              { label: "Financial actions", value: "Always ask" },
              { label: "Price-spike hold", value: ">20% freeze" },
              { label: "Instant mouse takeover", value: "Enabled" },
              { label: "Emergency stop", value: "Esc Esc" },
            ].map((row) => (
              <div
                key={row.label}
                className="px-[12px] py-[10px] rounded-[11px] bg-[#F7F8FA] border border-[#ECEEF2] flex items-center justify-between"
              >
                <span className="text-[13px] font-medium text-[#2D333D]">
                  {row.label}
                </span>
                <span className="text-[12px] font-medium text-[#6B7280]">
                  {row.value}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeSegment === "schedule" && (
        <div className="w-full flex flex-col gap-[12px]">
          <h2 className="text-[14px] font-bold text-[#111318] leading-none">
            Scheduled Routines
          </h2>
          <div className="flex flex-col gap-[8px]">
            {[
              { title: "SaaS price sentinel", cadence: "Daily · 9:00 am" },
              { title: "Weekly burn summary", cadence: "Mon · 9:00 am · WhatsApp" },
              { title: "Free-trial expiry alert", cadence: "3 days before charge" },
            ].map((job) => (
              <div
                key={job.title}
                className="px-[12px] py-[10px] rounded-[11px] bg-[#F7F8FA] border border-[#ECEEF2] flex flex-col gap-[2px]"
              >
                <span className="text-[13px] font-semibold text-[#111318]">
                  {job.title}
                </span>
                <span className="text-[12px] text-[#6B7280]">{job.cadence}</span>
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
              className="text-[12px] font-medium text-[#0082FB] hover:underline"
            >
              Edit files
            </button>
          </div>
          <div className="flex flex-col gap-[8px]">
            <button
              type="button"
              onClick={() => onOpenSettingsSection?.("data-controls")}
              className="px-[12px] py-[10px] rounded-[11px] bg-[#F7F8FA] hover:bg-[#F1F3F6] border border-[#ECEEF2] flex flex-col items-start gap-[2px] text-left transition-colors"
            >
              <span className="text-[13px] font-semibold text-[#111318]">
                MEMORY.md
              </span>
              <span className="text-[12px] text-[#6B7280]">
                Company CFO · Pre-Seed · USD / PKR
              </span>
            </button>
            <button
              type="button"
              onClick={() => onOpenSettingsSection?.("data-controls")}
              className="px-[12px] py-[10px] rounded-[11px] bg-[#F7F8FA] hover:bg-[#F1F3F6] border border-[#ECEEF2] flex flex-col items-start gap-[2px] text-left transition-colors"
            >
              <span className="text-[13px] font-semibold text-[#111318]">
                SOUL.md
              </span>
              <span className="text-[12px] text-[#6B7280]">
                Calm executive CFO · Hard approval guardrails
              </span>
            </button>
            <button
              type="button"
              onClick={() => onOpenSettingsSection?.("secure-store")}
              className="px-[12px] py-[10px] rounded-[11px] bg-[#F7F8FA] hover:bg-[#F1F3F6] border border-[#ECEEF2] flex flex-col items-start gap-[2px] text-left transition-colors"
            >
              <span className="text-[13px] font-semibold text-[#111318]">
                Agent-Blind Local Vault
              </span>
              <span className="text-[12px] text-[#6B7280]">
                4 tokens locked in OS Keystore
              </span>
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
