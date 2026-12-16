"use client";

import React, { useState } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  FileSpreadsheet,
  FileText,
  Mail,
  PanelLeft,
  PanelRight,
  Pencil,
  Settings,
  Shield,
  Trash2,
} from "lucide-react";
import type { DesktopSpace } from "./types";

interface DesktopSpacePageProps {
  space: DesktopSpace;
  canDelete?: boolean;
  onStartSpaceChat: (space: DesktopSpace, prompt?: string) => void;
  onOpenSpaceSettings: () => void;
  onRenameSpace?: (spaceId: string, newName: string) => void;
  onDeleteSpace?: (spaceId: string) => void;
  isSidebarOpen: boolean;
  onOpenSidebar: () => void;
  isDrawerOpen: boolean;
  onOpenDrawer: () => void;
}

type SpaceTab = "overview" | "files" | "rules";

function getHeroClasses(theme: DesktopSpace["theme"]) {
  switch (theme) {
    case "navy":
      return {
        bg: "bg-[#1C293B]",
        kicker: "text-[#F59E0B]",
        title: "text-white",
        sub: "text-[#CBD5E1]",
        pill: "bg-white/[0.1] border-white/[0.15] text-white hover:bg-white/[0.16]",
      };
    case "forest":
      return {
        bg: "bg-[#1B3A32]",
        kicker: "text-[#A7F3D0]",
        title: "text-white",
        sub: "text-[#CBD5E1]",
        pill: "bg-white/[0.1] border-white/[0.15] text-white hover:bg-white/[0.16]",
      };
    case "linen":
      return {
        bg: "bg-[#F6F3EC] border border-[#E7E2D8]",
        kicker: "text-[#7A8291]",
        title: "text-[#111318]",
        sub: "text-[#5F6673]",
        pill: "bg-white border-[#DFDBD2] text-[#111318] hover:bg-[#FAF9F6]",
      };
    case "slate":
    default:
      return {
        bg: "bg-[#252A36]",
        kicker: "text-[#93C5FD]",
        title: "text-white",
        sub: "text-[#CBD5E1]",
        pill: "bg-white/[0.1] border-white/[0.15] text-white hover:bg-white/[0.16]",
      };
  }
}

function getSpaceQuickActions(space: DesktopSpace) {
  if (space.role === "Company CFO") {
    return [
      {
        title: "Run live SaaS burn & zombie-seat audit",
        desc: "Checks Stripe, AWS, and Gmail invoices for unused seats or >20% hikes.",
      },
      {
        title: "Apply to matched startup credit programs",
        desc: "Pre-fills AWS Activate, Google Cloud, and PostHog using this Space's MEMORY.md.",
      },
      {
        title: "Draft monthly CFO close & investor update",
        desc: "Compiles local SQLite burn into a clean sheet and ready-to-send memo.",
      },
    ];
  }
  if (space.role === "Personal Finance") {
    return [
      {
        title: "Check upcoming bills & expiring free trials",
        desc: "Surfaces every recurring charge over the next 14 days so nothing surprises you.",
      },
      {
        title: "Detect hidden USD ↔ PKR card FX fees",
        desc: "Compares recent international charges against mid-market FX rates.",
      },
      {
        title: "Calculate Safe to Spend today",
        desc: "Subtracts fixed bills and savings goals from this month's budget.",
      },
    ];
  }
  if (space.role === "Student") {
    return [
      {
        title: "Claim .edu student perks & free developer packs",
        desc: "Checks GitHub Student Pack, Figma, Notion, JetBrains, and Spotify student rates.",
      },
      {
        title: "Find open grants, scholarships & hackathons",
        desc: "Matches your profile and prepares auto-fill drafts for quick submission.",
      },
      {
        title: "Check weekly pocket-money cap & shared splits",
        desc: "Reviews remaining safe-to-spend allowance and roommate balances.",
      },
    ];
  }
  if (space.role === "Freelancer") {
    return [
      {
        title: "Generate a clean client invoice & track due dates",
        desc: "Creates a branded PDF invoice in RICO-DOC and logs receivables locally.",
      },
      {
        title: "Chase overdue client invoices politely",
        desc: "Drafts calm follow-up reminders waiting for your 1-tap approval before sending.",
      },
      {
        title: "Compare Wise vs Payoneer FX fees on client payouts",
        desc: "Checks mid-market FX spread so you keep more of every international wire.",
      },
    ];
  }
  return [
    {
      title: `Review latest notes & budget for ${space.name}`,
      desc: "Summarizes active tasks, saved files, and open items in this isolated Space.",
    },
    {
      title: `Track a new recurring check in ${space.name}`,
      desc: "Sets a local schedule or price-drop monitor scoped strictly to this Space.",
    },
  ];
}

export function DesktopSpacePage({
  space,
  canDelete = true,
  onStartSpaceChat,
  onOpenSpaceSettings,
  onRenameSpace,
  onDeleteSpace,
  isSidebarOpen,
  onOpenSidebar,
  isDrawerOpen,
  onOpenDrawer,
}: DesktopSpacePageProps) {
  const [activeTab, setActiveTab] = useState<SpaceTab>("overview");
  const [quickPrompt, setQuickPrompt] = useState("");
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(space.name);

  const hero = getHeroClasses(space.theme);
  const quickActions = getSpaceQuickActions(space);

  const handleRenameSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = renameDraft.trim();
    if (cleaned && cleaned !== space.name) {
      onRenameSpace?.(space.id, cleaned);
    }
    setIsRenaming(false);
  };

  const handlePromptSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = quickPrompt.trim();
    if (!cleaned) return;
    setQuickPrompt("");
    onStartSpaceChat(space, cleaned);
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
                className="w-[34px] h-[34px] rounded-full bg-[#F7F8FA] border border-[#ECEEF2] flex items-center justify-center text-[#5F6673] hover:text-[#111318]"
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
                className="w-[34px] h-[34px] rounded-full bg-white border border-[#E6E8ED] flex items-center justify-center text-[#5F6673] hover:text-[#111318]"
              >
                <PanelRight className="w-[15.5px] h-[15.5px]" strokeWidth={1.65} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Scrollable Space Workspace */}
      <div className="flex-1 min-h-0 overflow-y-auto rico-scroller px-[36px] py-[26px]">
        <div className="w-full max-w-[700px] mx-auto flex flex-col gap-[20px]">
          {/* Editorial Space Banner */}
          <section
            className={`w-full rounded-[20px] p-[24px] flex flex-col gap-[16px] ${hero.bg}`}
          >
            <div className="flex items-start justify-between gap-[12px]">
              <span
                className={`text-[10.5px] font-semibold tracking-[0.85px] uppercase ${hero.kicker}`}
              >
                {space.kicker}
              </span>
              <div className="flex items-center gap-[6px]">
                {onRenameSpace && (
                  <button
                    type="button"
                    aria-label="Rename space"
                    onClick={() => {
                      setRenameDraft(space.name);
                      setIsRenaming((v) => !v);
                    }}
                    className={`h-[30px] px-[10px] rounded-full border text-[12px] font-medium flex items-center gap-[5px] transition-colors cursor-pointer ${hero.pill}`}
                  >
                    <Pencil className="w-[12px] h-[12px]" strokeWidth={1.7} />
                    Rename
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenSpaceSettings}
                  className={`h-[30px] px-[11px] rounded-full border text-[12px] font-medium flex items-center gap-[5px] transition-colors cursor-pointer ${hero.pill}`}
                >
                  <Settings className="w-[13px] h-[13px]" strokeWidth={1.7} />
                  Space settings
                </button>
                {canDelete && onDeleteSpace && (
                  <button
                    type="button"
                    aria-label={`Remove ${space.name}`}
                    title="Remove space from sidebar"
                    onClick={() => onDeleteSpace(space.id)}
                    className={`w-[30px] h-[30px] rounded-full border flex items-center justify-center transition-colors cursor-pointer ${hero.pill}`}
                  >
                    <Trash2 className="w-[13px] h-[13px]" strokeWidth={1.7} />
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-[6px]">
              {isRenaming ? (
                <form
                  onSubmit={handleRenameSubmit}
                  className="flex items-center gap-[8px] max-w-[380px]"
                >
                  <input
                    type="text"
                    autoFocus
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    className="flex-1 h-[36px] rounded-[10px] bg-white/95 text-[#111318] px-[11px] text-[15px] font-semibold focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="h-[34px] px-[13px] rounded-full bg-[#0082FB] text-white text-[12px] font-semibold cursor-pointer"
                  >
                    Save
                  </button>
                </form>
              ) : (
                <h1
                  className={`text-[26px] font-bold tracking-[-0.5px] leading-tight ${hero.title}`}
                >
                  {space.name}
                </h1>
              )}
              <p className={`text-[13.5px] leading-[1.45] max-w-[520px] ${hero.sub}`}>
                {space.subtitle}
              </p>
            </div>

            <div className="flex items-center justify-between gap-[12px] flex-wrap pt-[2px]">
              <span
                className={`inline-flex items-center gap-[7px] text-[12px] ${hero.sub}`}
              >
                <Mail className="w-[13.5px] h-[13.5px]" strokeWidth={1.65} />
                Dedicated seat: <strong className={hero.title}>{space.cfoEmail}</strong>
              </span>
              <button
                type="button"
                onClick={() => onStartSpaceChat(space)}
                className="h-[34px] px-[15px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-white text-[12.5px] font-semibold inline-flex items-center gap-[5px] transition-colors"
              >
                Open Space chat
                <ArrowUpRight className="w-[13.5px] h-[13.5px]" strokeWidth={2} />
              </button>
            </div>
          </section>

          {/* Quiet 3-Metric Strip */}
          <div className="w-full rounded-[14px] bg-[#FAFAFB] border border-[#ECEEF2] px-[20px] py-[13px] grid grid-cols-3 divide-x divide-[#E6E8ED]">
            {space.metrics.map((metric, idx) => (
              <div
                key={metric.label}
                className={`flex flex-col gap-[2px] ${
                  idx === 0 ? "pr-[16px]" : idx === 1 ? "px-[16px]" : "pl-[16px]"
                }`}
              >
                <span className="text-[11.5px] font-medium text-[#6B7280]">
                  {metric.label}
                </span>
                <span className="text-[18px] font-bold text-[#111318] tabular-nums leading-tight">
                  {metric.value}
                </span>
              </div>
            ))}
          </div>

          {/* Space Segmented Tabs */}
          <div className="flex items-center gap-[6px]">
            {(
              [
                { id: "overview", label: "Overview" },
                { id: "files", label: "Files & Receipts" },
                { id: "rules", label: "Memory & Rules" },
              ] as const
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`h-[31px] px-[13px] rounded-full text-[12.5px] font-medium transition-colors ${
                    active
                      ? "bg-[#111318] text-white"
                      : "bg-[#F4F5F7] text-[#4B5563] hover:bg-[#EAECEF] hover:text-[#111318]"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Tab Body */}
          {activeTab === "overview" && (
            <div className="w-full rounded-[16px] border border-[#ECEEF2] bg-white divide-y divide-[#F1F3F5] overflow-hidden">
              {quickActions.map((act) => (
                <button
                  key={act.title}
                  type="button"
                  onClick={() => onStartSpaceChat(space, act.title)}
                  className="w-full px-[18px] py-[15px] flex items-center justify-between gap-[14px] text-left hover:bg-[#FAFAFB] transition-colors group"
                >
                  <div className="flex flex-col gap-[3px] min-w-0">
                    <span className="text-[14px] font-semibold text-[#111318] group-hover:text-[#0064E0] transition-colors">
                      {act.title}
                    </span>
                    <span className="text-[12.5px] text-[#6B7280] leading-[1.45]">
                      {act.desc}
                    </span>
                  </div>
                  <ArrowUpRight
                    className="w-[16px] h-[16px] text-[#9CA3AF] group-hover:text-[#0082FB] shrink-0 transition-colors"
                    strokeWidth={1.8}
                  />
                </button>
              ))}
            </div>
          )}

          {activeTab === "files" && (
            <div className="w-full rounded-[16px] border border-[#ECEEF2] bg-white divide-y divide-[#F1F3F5] overflow-hidden">
              {[
                {
                  name: `${space.name} — Ledger.xlsx`,
                  kind: "RICO-Excel",
                  time: "Today",
                },
                {
                  name: `${space.name} — Monthly Summary.md`,
                  kind: "RICO-DOC",
                  time: "Yesterday",
                },
                {
                  name: "Latest Vendor Receipt.pdf",
                  kind: "Receipt PDF",
                  time: "2d ago",
                },
              ].map((file) => (
                <button
                  key={file.name}
                  type="button"
                  onClick={() =>
                    onStartSpaceChat(space, `Open and inspect ${file.name}`)
                  }
                  className="w-full px-[18px] py-[13px] flex items-center justify-between hover:bg-[#FAFAFB] transition-colors"
                >
                  <span className="flex items-center gap-[10px]">
                    <span className="w-[30px] h-[30px] rounded-[8px] bg-[#F3F4F6] text-[#374151] flex items-center justify-center">
                      {file.kind === "RICO-Excel" ? (
                        <FileSpreadsheet className="w-[14px] h-[14px]" strokeWidth={1.65} />
                      ) : (
                        <FileText className="w-[14px] h-[14px]" strokeWidth={1.65} />
                      )}
                    </span>
                    <span className="text-[13.5px] font-medium text-[#111318]">
                      {file.name}
                    </span>
                  </span>
                  <span className="text-[12px] text-[#8E95A2]">{file.time}</span>
                </button>
              ))}
            </div>
          )}

          {activeTab === "rules" && (
            <div className="w-full rounded-[16px] border border-[#ECEEF2] bg-[#FAFAFB] p-[18px] flex flex-col gap-[12px]">
              <div className="flex items-center justify-between">
                <span className="text-[13.5px] font-semibold text-[#111318] flex items-center gap-[7px]">
                  <Shield className="w-[15px] h-[15px] text-[#374151]" strokeWidth={1.65} />
                  Isolated Space Guardrails
                </span>
                <button
                  type="button"
                  onClick={onOpenSpaceSettings}
                  className="text-[12.5px] font-semibold text-[#0082FB] hover:underline"
                >
                  Edit MEMORY.md
                </button>
              </div>
              <p className="text-[13px] text-[#6B7280] leading-[1.5]">
                This Space keeps its own SQLite ledger, browser profile, `MEMORY.md`, and spending mandates separate from your other Spaces so work and personal finances never mix.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Space Prompt Bar */}
      <div className="w-full px-[36px] pb-[20px] pt-[8px] shrink-0">
        <form
          onSubmit={handlePromptSubmit}
          className="w-full max-w-[700px] mx-auto h-[48px] bg-white border border-[#E2E5EC] rounded-full shadow-[0_4px_16px_rgba(0,0,0,0.045)] px-[16px] flex items-center justify-between gap-[10px]"
        >
          <input
            type="text"
            value={quickPrompt}
            onChange={(e) => setQuickPrompt(e.target.value)}
            placeholder={`Ask Rico inside ${space.name}...`}
            className="flex-1 bg-transparent text-[14px] text-[#111318] placeholder:text-[#8E95A2] focus:outline-none"
          />
          <button
            type="submit"
            disabled={!quickPrompt.trim()}
            aria-label={`Send to ${space.name}`}
            className="w-[30px] h-[30px] rounded-full bg-[#111318] hover:bg-[#232730] disabled:opacity-35 flex items-center justify-center text-white transition-colors shrink-0"
          >
            <ArrowUp className="w-[14px] h-[14px]" strokeWidth={2.2} />
          </button>
        </form>
      </div>
    </main>
  );
}
