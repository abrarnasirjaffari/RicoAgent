"use client";

import React, { useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Briefcase,
  CalendarDays,
  FileSpreadsheet,
  FileText,
  Folder,
  Globe,
  GraduationCap,
  Layers,
  PanelLeft,
  Plus,
  Search,
  ShoppingBag,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import type { DesktopSpace } from "./types";

type LibrarySectionId =
  | "spaces"
  | "documents"
  | "programs"
  | "investors"
  | "playbooks"
  | "system-files";

interface DesktopLibraryPageProps {
  spaces: DesktopSpace[];
  onOpenSpace: (spaceId: string) => void;
  onCreateSpace: (name: string) => void;
  onRunPromptInChat: (prompt: string) => void;
  onOpenSystemFileEditor: () => void;
  isSidebarOpen: boolean;
  onOpenSidebar: () => void;
}

const STARTUP_PROGRAMS = [
  {
    id: "prog-aws",
    name: "AWS Activate Founders",
    category: "Cloud",
    value: "$1,000 – $25,000",
    eligibility: "Pre-Seed / Seed · Auto-fill ready",
    matched: true,
  },
  {
    id: "prog-gcp",
    name: "Google Cloud for Startups",
    category: "Cloud & AI",
    value: "Up to $200,000",
    eligibility: "AI startups · Matched via MEMORY.md",
    matched: true,
  },
  {
    id: "prog-posthog",
    name: "PostHog for Startups",
    category: "Analytics",
    value: "$50,000 credits",
    eligibility: "<2 yrs old, <$5M raised · Matched",
    matched: true,
  },
  {
    id: "prog-cloudflare",
    name: "Cloudflare for Startups",
    category: "Infra",
    value: "Up to $250,000",
    eligibility: "Partner / Accelerator · Check eligibility",
    matched: true,
  },
  {
    id: "prog-vercel",
    name: "Vercel Startup Program",
    category: "Hosting",
    value: "$3,000 credits",
    eligibility: "Early-stage web teams · Auto-fill ready",
    matched: true,
  },
  {
    id: "prog-github-student",
    name: "GitHub Student Developer Pack",
    category: "Student",
    value: "$200k+ tools",
    eligibility: ".edu email verification",
    matched: false,
  },
];

const ACTIVE_INVESTORS = [
  {
    id: "inv-yc",
    name: "Y Combinator",
    stage: "Pre-Seed / Seed",
    checkSize: "$500k",
    thesis: "Global technical founders · AI, FinTech, DevTools",
    geo: "Global (US)",
  },
  {
    id: "inv-antler",
    name: "Antler",
    stage: "Day Zero / Pre-Seed",
    checkSize: "$100k – $250k",
    thesis: "Early-stage AI & B2B SaaS globally",
    geo: "Global / MENAP",
  },
  {
    id: "inv-i2i",
    name: "i2i Ventures",
    stage: "Pre-Seed / Seed",
    checkSize: "$150k – $500k",
    thesis: "Pakistan & diaspora fintech, SaaS, commerce",
    geo: "Pakistan / Global",
  },
  {
    id: "inv-hustle",
    name: "Hustle Fund",
    stage: "Pre-Seed",
    checkSize: "$50k – $100k",
    thesis: "Hilariously early software & B2B tools",
    geo: "US / Global",
  },
  {
    id: "inv-sarmayacar",
    name: "Sarmayacar",
    stage: "Seed",
    checkSize: "$250k – $1M",
    thesis: "High-growth tech & fintech from MENAP",
    geo: "MENAP / Europe",
  },
];

const DOCUMENTS = [
  {
    id: "doc-1",
    name: "December SaaS Burn & Runway.xlsx",
    kind: "RICO-Excel",
    space: "Company CFO",
    modified: "18m ago",
    size: "42 KB",
  },
  {
    id: "doc-2",
    name: "Q4 Investor Update Draft.md",
    kind: "RICO-DOC",
    space: "Company CFO",
    modified: "2h ago",
    size: "8.4 KB",
  },
  {
    id: "doc-3",
    name: "Vendor Retention Email — Figma.md",
    kind: "RICO-DOC",
    space: "Company CFO",
    modified: "Yesterday",
    size: "3.1 KB",
  },
  {
    id: "doc-4",
    name: "Monthly Personal Budget.xlsx",
    kind: "RICO-Excel",
    space: "Personal Finance",
    modified: "2d ago",
    size: "29 KB",
  },
  {
    id: "doc-5",
    name: "AWS Invoice — Nov 2026.pdf",
    kind: "Receipt PDF",
    space: "Company CFO",
    modified: "Nov 30",
    size: "184 KB",
  },
];

const PLAYBOOKS = [
  {
    id: "pb-1",
    name: "Cloud Credit Domino",
    path: "skills/founder-playbooks/cloud-credit-domino/SKILL.md",
    desc: "Sequences AWS, GCP, and Cloudflare startup credit applications in optimal order.",
  },
  {
    id: "pb-2",
    name: "SaaS Renewal Negotiator",
    path: "skills/core/saas-renewal-negotiator/SKILL.md",
    desc: "Detects >20% price jumps 14 days early and drafts retention-discount emails.",
  },
  {
    id: "pb-3",
    name: "Annual vs Monthly Audit",
    path: "skills/core/annual-vs-monthly-audit/SKILL.md",
    desc: "Identifies subscriptions where switching billing cadence saves 15–25%.",
  },
  {
    id: "pb-4",
    name: "Tax Deduction OCR",
    path: "skills/core/tax-deduction-ocr/SKILL.md",
    desc: "Auto-categorizes local PDF receipts into clean spreadsheet exports.",
  },
];

const SYSTEM_FILES = [
  { name: "catalogs", type: "Folder", modified: "Today", size: "—", isFolder: true },
  { name: "docs", type: "Folder", modified: "Today", size: "—", isFolder: true },
  { name: "skills", type: "Folder", modified: "Today", size: "—", isFolder: true },
  { name: "MEMORY.md", type: "Markdown", modified: "12m ago", size: "4.2 KB", isFolder: false },
  { name: "SOUL.md", type: "Markdown", modified: "1h ago", size: "1.1 KB", isFolder: false },
  { name: "rico.local.db", type: "SQLite", modified: "Just now", size: "612 KB", isFolder: false },
];

function SpaceCardGlyph({ icon }: { icon: DesktopSpace["icon"] }) {
  const cls = "w-[17px] h-[17px] text-[#111318]";
  switch (icon) {
    case "briefcase":
      return <Briefcase className={cls} strokeWidth={1.65} />;
    case "wallet":
      return <Wallet className={cls} strokeWidth={1.65} />;
    case "graduation-cap":
      return <GraduationCap className={cls} strokeWidth={1.65} />;
    case "calendar-days":
      return <CalendarDays className={cls} strokeWidth={1.65} />;
    case "shopping-bag":
      return <ShoppingBag className={cls} strokeWidth={1.65} />;
  }
}

function getSpaceCoverStyle(theme: DesktopSpace["theme"]) {
  switch (theme) {
    case "navy":
      return {
        bg: "bg-[#1C293B]",
        kicker: "text-[#F59E0B]",
        title: "text-white",
        sub: "text-[#CBD5E1]",
        bar: "bg-white/[0.08] border-white/[0.14] text-[#E2E8F0]",
      };
    case "forest":
      return {
        bg: "bg-[#1B3A32]",
        kicker: "text-[#A7F3D0]",
        title: "text-white",
        sub: "text-[#CBD5E1]",
        bar: "bg-white/[0.08] border-white/[0.14] text-[#E2E8F0]",
      };
    case "linen":
      return {
        bg: "bg-[#F6F3EC]",
        kicker: "text-[#7A8291]",
        title: "text-[#111318]",
        sub: "text-[#5F6673]",
        bar: "bg-white border-[#E5E2DA] text-[#5F6673]",
      };
    case "slate":
    default:
      return {
        bg: "bg-[#252A36]",
        kicker: "text-[#93C5FD]",
        title: "text-white",
        sub: "text-[#CBD5E1]",
        bar: "bg-white/[0.08] border-white/[0.14] text-[#E2E8F0]",
      };
  }
}

export function DesktopLibraryPage({
  spaces,
  onOpenSpace,
  onCreateSpace,
  onRunPromptInChat,
  onOpenSystemFileEditor,
  isSidebarOpen,
  onOpenSidebar,
}: DesktopLibraryPageProps) {
  const [activeSection, setActiveSection] = useState<LibrarySectionId>("spaces");
  const [query, setQuery] = useState("");
  const [isCreatingSpace, setIsCreatingSpace] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState("");

  const q = query.trim().toLowerCase();

  const handleCreateSpaceSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newSpaceName.trim();
    if (!cleaned) {
      setIsCreatingSpace(false);
      return;
    }
    onCreateSpace(cleaned);
    setNewSpaceName("");
    setIsCreatingSpace(false);
  };

  const navBtn = (
    id: LibrarySectionId,
    label: string,
    Icon: LucideIcon
  ) => {
    const active = activeSection === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => setActiveSection(id)}
        className={`w-full h-[35px] rounded-[10px] px-[10px] flex items-center gap-[10px] text-left transition-colors ${
          active
            ? "bg-[#ECEEF2] text-[#111318] font-semibold"
            : "bg-transparent text-[#374151] font-medium hover:bg-[#ECEEF2]/60"
        }`}
      >
        <Icon
          className={`w-[15.5px] h-[15.5px] shrink-0 ${
            active ? "text-[#111318]" : "text-[#5F6673]"
          }`}
          strokeWidth={active ? 1.85 : 1.65}
        />
        <span className="text-[13.5px] leading-none truncate">{label}</span>
      </button>
    );
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#FFFFFF] flex overflow-hidden">
      {/* Library Sub-Sidebar (exact BtM70 2-column Library layout) */}
      <nav
        aria-label="Library navigation"
        className="w-[216px] shrink-0 h-full bg-[#FAFAFB] border-r border-[#ECEEF2] flex flex-col justify-between p-[14px] select-none"
      >
        <div className="flex flex-col gap-[20px] min-h-0 overflow-y-auto no-scrollbar">
          {/* Search + optional main sidebar expand */}
          <div className="flex items-center gap-[6px]">
            {!isSidebarOpen && (
              <button
                type="button"
                onClick={onOpenSidebar}
                aria-label="Open sidebar"
                className="w-[34px] h-[34px] shrink-0 rounded-full bg-white border border-[#E5E7EB] flex items-center justify-center text-[#5F6673] hover:text-[#111318]"
              >
                <PanelLeft className="w-[15px] h-[15px]" strokeWidth={1.65} />
              </button>
            )}
            <div className="flex-1 h-[36px] rounded-full bg-white border border-[#E5E7EB] px-[11px] flex items-center gap-[7px]">
              <Search className="w-[13.5px] h-[13.5px] text-[#8E95A2] shrink-0" strokeWidth={1.75} />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search"
                className="w-full bg-transparent text-[13px] text-[#111318] placeholder:text-[#8E95A2] focus:outline-none"
              />
            </div>
          </div>

          {/* Files Group */}
          <div className="flex flex-col gap-[3px]">
            <span className="px-[10px] text-[11.5px] font-medium text-[#8E95A2] mb-[2px]">
              Workspace
            </span>
            {navBtn("spaces", "Spaces", Globe)}
            {navBtn("documents", "Documents", FileText)}
          </div>

          {/* Catalogs & Skills Group */}
          <div className="flex flex-col gap-[3px]">
            <span className="px-[10px] text-[11.5px] font-medium text-[#8E95A2] mb-[2px]">
              Catalogs &amp; Skills
            </span>
            {navBtn("programs", "Startup Programs", Layers)}
            {navBtn("investors", "Active Investors", Users)}
            {navBtn("playbooks", "Playbooks", BookOpen)}
          </div>
        </div>

        {/* Bottom Pinned System Files (exact BtM70) */}
        <button
          type="button"
          onClick={() => setActiveSection("system-files")}
          className={`w-full h-[38px] rounded-[10px] px-[10px] flex items-center gap-[10px] transition-colors shrink-0 ${
            activeSection === "system-files"
              ? "bg-[#ECEEF2] text-[#111318] font-semibold"
              : "bg-[#F1F3F6] text-[#111318] font-medium hover:bg-[#E7E9EE]"
          }`}
        >
          <Folder className="w-[15.5px] h-[15.5px] text-[#374151]" strokeWidth={1.65} />
          <span className="text-[13.5px] leading-none">System files</span>
        </button>
      </nav>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 h-full overflow-y-auto rico-scroller px-[34px] py-[28px]">
        <div className="w-full max-w-[920px] mx-auto flex flex-col gap-[24px]">
          {/* ================= SPACES OVERVIEW (BtM70 Editorial Cards + System Files) ================= */}
          {activeSection === "spaces" && (
            <>
              <header className="flex items-center justify-between gap-[14px]">
                <h1 className="text-[26px] font-bold tracking-[-0.5px] text-[#111318] leading-none">
                  Spaces
                </h1>
                <button
                  type="button"
                  onClick={() => setIsCreatingSpace((prev) => !prev)}
                  className="h-[36px] px-[16px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-white text-[13px] font-semibold flex items-center gap-[6px] transition-colors"
                >
                  <Plus className="w-[14.5px] h-[14.5px]" strokeWidth={2.2} />
                  Create a space
                </button>
              </header>

              {isCreatingSpace && (
                <form
                  onSubmit={handleCreateSpaceSubmit}
                  className="w-full rounded-[14px] border border-[#D4E4FC] bg-[#F7FAFF] p-[12px] flex items-center gap-[10px]"
                >
                  <input
                    type="text"
                    autoFocus
                    value={newSpaceName}
                    onChange={(e) => setNewSpaceName(e.target.value)}
                    placeholder="New space name (e.g. Q1 Fundraising, Tax 2026)..."
                    className="flex-1 h-[34px] rounded-[9px] bg-white border border-[#E2E5EC] px-[12px] text-[13.5px] text-[#111318] placeholder:text-[#8E95A2] focus:outline-none focus:border-[#0082FB]"
                  />
                  <button
                    type="submit"
                    className="h-[34px] px-[15px] rounded-full bg-[#0082FB] text-white text-[12.5px] font-semibold hover:bg-[#0071DB]"
                  >
                    Create
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsCreatingSpace(false)}
                    className="h-[34px] px-[12px] rounded-full bg-white border border-[#E5E7EB] text-[12.5px] font-medium text-[#374151]"
                  >
                    Cancel
                  </button>
                </form>
              )}

              {/* Editorial Space Cards Grid */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-[18px]">
                {spaces
                  .filter((s) => !q || s.name.toLowerCase().includes(q) || s.subtitle.toLowerCase().includes(q))
                  .map((space) => {
                    const st = getSpaceCoverStyle(space.theme);
                    return (
                      <button
                        key={space.id}
                        type="button"
                        onClick={() => onOpenSpace(space.id)}
                        className="group text-left rounded-[18px] border border-[#E5E7EB] bg-white shadow-[0_6px_18px_rgba(15,23,42,0.04)] hover:shadow-[0_10px_28px_rgba(15,23,42,0.08)] overflow-hidden flex flex-col transition-all"
                      >
                        {/* Cover Preview */}
                        <div
                          className={`w-full h-[216px] p-[20px] flex flex-col justify-between ${st.bg}`}
                        >
                          <span
                            className={`text-[10px] font-semibold tracking-[0.85px] uppercase ${st.kicker}`}
                          >
                            {space.kicker}
                          </span>
                          <div className="flex flex-col gap-[6px]">
                            <span
                              className={`text-[23px] font-semibold tracking-[-0.4px] leading-[1.15] ${st.title}`}
                            >
                              {space.name}
                            </span>
                            <span
                              className={`text-[12px] leading-[1.45] line-clamp-2 ${st.sub}`}
                            >
                              {space.subtitle}
                            </span>
                          </div>
                          <div
                            className={`w-full rounded-[8px] border px-[11px] py-[7px] flex items-center justify-between ${st.bar}`}
                          >
                            <span className="text-[11px] truncate">
                              {space.cfoEmail}
                            </span>
                            <span className="w-[6.5px] h-[6.5px] rounded-full bg-[#22C55E] shrink-0" />
                          </div>
                        </div>

                        {/* Card Footer */}
                        <div className="w-full px-[15px] py-[14px] border-t border-[#F1F3F5] flex items-center gap-[11px]">
                          <div className="w-[36px] h-[36px] rounded-[10px] bg-[#F3F4F6] flex items-center justify-center shrink-0">
                            <SpaceCardGlyph icon={space.icon} />
                          </div>
                          <div className="flex flex-col min-w-0">
                            <span className="text-[13.5px] font-semibold text-[#111318] truncate group-hover:text-[#0064E0] transition-colors">
                              {space.name}
                            </span>
                            <span className="text-[11.5px] text-[#8E95A2]">
                              Space · {space.updatedAt}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
              </div>

              {/* System Files Table Preview right below (exact BtM70 layout) */}
              <div className="flex flex-col gap-[10px] pt-[4px]">
                <div className="flex items-center justify-between">
                  <h2 className="text-[16px] font-bold text-[#111318]">
                    System files
                  </h2>
                  <span className="text-[12px] font-mono text-[#8E95A2]">
                    ~/.rico · Local SQLite &amp; Markdown
                  </span>
                </div>

                <div className="w-full rounded-[14px] border border-[#ECEEF2] bg-white overflow-hidden">
                  <div className="h-[36px] px-[16px] bg-[#FAFAFB] border-b border-[#ECEEF2] grid grid-cols-[1fr_110px_110px_80px] items-center text-[11.5px] font-semibold text-[#5F6673]">
                    <span>Name</span>
                    <span>Type</span>
                    <span>Modified</span>
                    <span className="text-right">Size</span>
                  </div>
                  <div className="divide-y divide-[#F1F3F5]">
                    {SYSTEM_FILES.map((file) => (
                      <button
                        key={file.name}
                        type="button"
                        onClick={() => {
                          if (file.name === "MEMORY.md" || file.name === "SOUL.md") {
                            onOpenSystemFileEditor();
                          } else {
                            setActiveSection("system-files");
                          }
                        }}
                        className="w-full h-[42px] px-[16px] grid grid-cols-[1fr_110px_110px_80px] items-center text-left hover:bg-[#FAFAFB] transition-colors"
                      >
                        <span className="flex items-center gap-[10px] min-w-0">
                          <span
                            className={`w-[26px] h-[26px] rounded-[7px] flex items-center justify-center shrink-0 ${
                              file.isFolder
                                ? "bg-[#EFF6FF] text-[#2563EB]"
                                : "bg-[#F3F4F6] text-[#5F6673]"
                            }`}
                          >
                            {file.isFolder ? (
                              <Folder className="w-[13.5px] h-[13.5px]" strokeWidth={1.7} />
                            ) : (
                              <FileText className="w-[13.5px] h-[13.5px]" strokeWidth={1.7} />
                            )}
                          </span>
                          <span className="text-[13.5px] font-medium text-[#111318] truncate">
                            {file.name}
                          </span>
                        </span>
                        <span className="text-[12.5px] text-[#6B7280]">{file.type}</span>
                        <span className="text-[12.5px] text-[#6B7280]">{file.modified}</span>
                        <span className="text-[12px] font-mono text-[#6B7280] text-right tabular-nums">
                          {file.size}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}

          {/* ================= DOCUMENTS ================= */}
          {activeSection === "documents" && (
            <>
              <header className="flex items-center justify-between">
                <div className="flex flex-col gap-[4px]">
                  <h1 className="text-[26px] font-bold tracking-[-0.5px] text-[#111318]">
                    Documents
                  </h1>
                  <p className="text-[13px] text-[#6B7280]">
                    Local RICO-DOC memos, RICO-Excel sheets, and scanned receipts across your Spaces.
                  </p>
                </div>
              </header>

              <div className="w-full rounded-[14px] border border-[#ECEEF2] bg-white overflow-hidden">
                <div className="h-[36px] px-[16px] bg-[#FAFAFB] border-b border-[#ECEEF2] grid grid-cols-[1fr_110px_130px_90px_70px] items-center text-[11.5px] font-semibold text-[#5F6673]">
                  <span>Name</span>
                  <span>Format</span>
                  <span>Space</span>
                  <span>Modified</span>
                  <span className="text-right">Size</span>
                </div>
                <div className="divide-y divide-[#F1F3F5]">
                  {DOCUMENTS.filter(
                    (d) => !q || d.name.toLowerCase().includes(q) || d.space.toLowerCase().includes(q)
                  ).map((doc) => (
                    <button
                      key={doc.id}
                      type="button"
                      onClick={() =>
                        onRunPromptInChat(`Open and review "${doc.name}" from ${doc.space}`)
                      }
                      className="w-full h-[46px] px-[16px] grid grid-cols-[1fr_110px_130px_90px_70px] items-center text-left hover:bg-[#FAFAFB] transition-colors"
                    >
                      <span className="flex items-center gap-[10px] min-w-0 pr-[8px]">
                        <span className="w-[28px] h-[28px] rounded-[7px] bg-[#F3F4F6] text-[#374151] flex items-center justify-center shrink-0">
                          {doc.kind === "RICO-Excel" ? (
                            <FileSpreadsheet className="w-[14px] h-[14px]" strokeWidth={1.65} />
                          ) : (
                            <FileText className="w-[14px] h-[14px]" strokeWidth={1.65} />
                          )}
                        </span>
                        <span className="text-[13.5px] font-medium text-[#111318] truncate">
                          {doc.name}
                        </span>
                      </span>
                      <span className="text-[12.5px] text-[#6B7280]">{doc.kind}</span>
                      <span className="text-[12.5px] text-[#6B7280]">{doc.space}</span>
                      <span className="text-[12.5px] text-[#6B7280]">{doc.modified}</span>
                      <span className="text-[12px] font-mono text-[#6B7280] text-right tabular-nums">
                        {doc.size}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {/* ================= 100 STARTUP PROGRAMS CATALOG ================= */}
          {activeSection === "programs" && (
            <>
              <header className="flex items-center justify-between gap-[14px]">
                <div className="flex flex-col gap-[4px]">
                  <h1 className="text-[26px] font-bold tracking-[-0.5px] text-[#111318]">
                    Startup Programs
                  </h1>
                  <p className="text-[13px] text-[#6B7280]">
                    Local catalog of cloud, AI, and SaaS credits matched against your MEMORY.md.
                  </p>
                </div>
                <span className="text-[12px] font-medium text-[#374151] bg-[#F4F5F7] px-[11px] py-[5px] rounded-full tabular-nums shrink-0">
                  100 programs catalog
                </span>
              </header>

              <div className="w-full rounded-[14px] border border-[#ECEEF2] bg-white divide-y divide-[#F1F3F5] overflow-hidden">
                {STARTUP_PROGRAMS.filter(
                  (p) => !q || p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q)
                ).map((prog) => (
                  <div
                    key={prog.id}
                    className="px-[18px] py-[14px] flex items-center justify-between gap-[16px] hover:bg-[#FAFAFB] transition-colors"
                  >
                    <div className="flex flex-col gap-[3px] min-w-0">
                      <div className="flex items-center gap-[8px]">
                        <span className="text-[14px] font-semibold text-[#111318]">
                          {prog.name}
                        </span>
                        <span className="text-[11px] font-medium text-[#5F6673] bg-[#F3F4F6] px-[8px] py-[1px] rounded-full">
                          {prog.category}
                        </span>
                      </div>
                      <span className="text-[12.5px] text-[#6B7280]">
                        {prog.eligibility}
                      </span>
                    </div>

                    <div className="flex items-center gap-[14px] shrink-0">
                      <span className="text-[13px] font-semibold text-[#111318] tabular-nums">
                        {prog.value}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onRunPromptInChat(
                            `Check eligibility and auto-fill the application for ${prog.name} using my MEMORY.md, and pause before submit.`
                          )
                        }
                        className="h-[30px] px-[12px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-white text-[12px] font-semibold inline-flex items-center gap-[4px] transition-colors"
                      >
                        Auto-fill
                        <ArrowUpRight className="w-[12.5px] h-[12.5px]" strokeWidth={2} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* ================= 200 ACTIVE INVESTORS DIRECTORY ================= */}
          {activeSection === "investors" && (
            <>
              <header className="flex items-center justify-between gap-[14px]">
                <div className="flex flex-col gap-[4px]">
                  <h1 className="text-[26px] font-bold tracking-[-0.5px] text-[#111318]">
                    Active Investors
                  </h1>
                  <p className="text-[13px] text-[#6B7280]">
                    Curated local directory of active VCs, micro-funds, angels, and accelerators.
                  </p>
                </div>
                <span className="text-[12px] font-medium text-[#374151] bg-[#F4F5F7] px-[11px] py-[5px] rounded-full tabular-nums shrink-0">
                  200 active investors
                </span>
              </header>

              <div className="w-full rounded-[14px] border border-[#ECEEF2] bg-white divide-y divide-[#F1F3F5] overflow-hidden">
                {ACTIVE_INVESTORS.filter(
                  (inv) =>
                    !q ||
                    inv.name.toLowerCase().includes(q) ||
                    inv.thesis.toLowerCase().includes(q) ||
                    inv.geo.toLowerCase().includes(q)
                ).map((inv) => (
                  <div
                    key={inv.id}
                    className="px-[18px] py-[14px] flex items-center justify-between gap-[16px] hover:bg-[#FAFAFB] transition-colors"
                  >
                    <div className="flex flex-col gap-[3px] min-w-0">
                      <div className="flex items-center gap-[8px]">
                        <span className="text-[14px] font-semibold text-[#111318]">
                          {inv.name}
                        </span>
                        <span className="text-[11px] font-medium text-[#5F6673] bg-[#F3F4F6] px-[8px] py-[1px] rounded-full">
                          {inv.stage}
                        </span>
                        <span className="text-[11.5px] text-[#8E95A2]">{inv.geo}</span>
                      </div>
                      <span className="text-[12.5px] text-[#6B7280]">{inv.thesis}</span>
                    </div>

                    <div className="flex items-center gap-[14px] shrink-0">
                      <span className="text-[13px] font-semibold text-[#111318] tabular-nums">
                        {inv.checkSize}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onRunPromptInChat(
                            `Research ${inv.name} and draft a concise warm intro & pitch note matched to my MEMORY.md.`
                          )
                        }
                        className="h-[30px] px-[12px] rounded-full bg-[#F3F4F6] hover:bg-[#E5E7EB] text-[#111318] text-[12px] font-semibold inline-flex items-center gap-[4px] transition-colors"
                      >
                        Draft intro
                        <ArrowUpRight className="w-[12.5px] h-[12.5px]" strokeWidth={2} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* ================= PLAYBOOKS (SKILL.md) ================= */}
          {activeSection === "playbooks" && (
            <>
              <header className="flex items-center justify-between gap-[14px]">
                <div className="flex flex-col gap-[4px]">
                  <h1 className="text-[26px] font-bold tracking-[-0.5px] text-[#111318]">
                    Playbooks
                  </h1>
                  <p className="text-[13px] text-[#6B7280]">
                    Local SKILL.md workflows and browser routines you&apos;ve taught Rico.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onRunPromptInChat(
                      "Start Teach Mode in my browser so I can demonstrate a new workflow."
                    )
                  }
                  className="h-[34px] px-[14px] rounded-full bg-[#111318] hover:bg-[#232730] text-white text-[12.5px] font-semibold flex items-center gap-[6px]"
                >
                  <Plus className="w-[14px] h-[14px]" strokeWidth={2.1} />
                  Train in browser
                </button>
              </header>

              <div className="w-full rounded-[14px] border border-[#ECEEF2] bg-white divide-y divide-[#F1F3F5] overflow-hidden">
                {PLAYBOOKS.filter(
                  (pb) => !q || pb.name.toLowerCase().includes(q) || pb.desc.toLowerCase().includes(q)
                ).map((pb) => (
                  <div
                    key={pb.id}
                    className="px-[18px] py-[14px] flex items-center justify-between gap-[16px] hover:bg-[#FAFAFB] transition-colors"
                  >
                    <div className="flex flex-col gap-[3px] min-w-0">
                      <span className="text-[14px] font-semibold text-[#111318]">
                        {pb.name}
                      </span>
                      <span className="text-[12.5px] text-[#6B7280]">{pb.desc}</span>
                      <span className="text-[11px] font-mono text-[#8E95A2]">{pb.path}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onRunPromptInChat(`Run the "${pb.name}" playbook right now.`)
                      }
                      className="h-[30px] px-[12px] rounded-full bg-[#F3F4F6] hover:bg-[#E5E7EB] text-[#111318] text-[12px] font-semibold shrink-0"
                    >
                      Run
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* ================= SYSTEM FILES ================= */}
          {activeSection === "system-files" && (
            <>
              <header className="flex items-center justify-between">
                <div className="flex flex-col gap-[4px]">
                  <h1 className="text-[26px] font-bold tracking-[-0.5px] text-[#111318]">
                    System files
                  </h1>
                  <p className="text-[13px] text-[#6B7280]">
                    100% local files stored on your machine. Click MEMORY.md or SOUL.md to edit directly.
                  </p>
                </div>
                <span className="text-[12px] font-mono text-[#8E95A2]">~/.rico</span>
              </header>

              <div className="w-full rounded-[14px] border border-[#ECEEF2] bg-white overflow-hidden">
                <div className="h-[36px] px-[16px] bg-[#FAFAFB] border-b border-[#ECEEF2] grid grid-cols-[1fr_110px_110px_80px] items-center text-[11.5px] font-semibold text-[#5F6673]">
                  <span>Name</span>
                  <span>Type</span>
                  <span>Modified</span>
                  <span className="text-right">Size</span>
                </div>
                <div className="divide-y divide-[#F1F3F5]">
                  {SYSTEM_FILES.map((file) => (
                    <button
                      key={file.name}
                      type="button"
                      onClick={() => {
                        if (file.name === "MEMORY.md" || file.name === "SOUL.md") {
                          onOpenSystemFileEditor();
                        }
                      }}
                      className="w-full h-[44px] px-[16px] grid grid-cols-[1fr_110px_110px_80px] items-center text-left hover:bg-[#FAFAFB] transition-colors"
                    >
                      <span className="flex items-center gap-[10px]">
                        <span
                          className={`w-[26px] h-[26px] rounded-[7px] flex items-center justify-center shrink-0 ${
                            file.isFolder
                              ? "bg-[#EFF6FF] text-[#2563EB]"
                              : "bg-[#F3F4F6] text-[#5F6673]"
                          }`}
                        >
                          {file.isFolder ? (
                            <Folder className="w-[13.5px] h-[13.5px]" strokeWidth={1.7} />
                          ) : (
                            <FileText className="w-[13.5px] h-[13.5px]" strokeWidth={1.7} />
                          )}
                        </span>
                        <span className="text-[13.5px] font-medium text-[#111318]">
                          {file.name}
                        </span>
                      </span>
                      <span className="text-[12.5px] text-[#6B7280]">{file.type}</span>
                      <span className="text-[12.5px] text-[#6B7280]">{file.modified}</span>
                      <span className="text-[12px] font-mono text-[#6B7280] text-right tabular-nums">
                        {file.size}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
