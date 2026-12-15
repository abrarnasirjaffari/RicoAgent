"use client";

import React, { useEffect, useState } from "react";
import { DesktopLeftSidebar } from "./DesktopLeftSidebar";
import { DesktopMainChat } from "./DesktopMainChat";
import { DesktopStatusDrawer } from "./DesktopStatusDrawer";
import { DesktopSettingsModal } from "./settings/DesktopSettingsModal";
import type {
  DesktopSettingsState,
  SettingsSectionId,
} from "./settings/types";
import type {
  DesktopActivityItem,
  DesktopApprovalRequest,
  DesktopChatMessage,
  DesktopSpace,
  DesktopTabId,
  DrawerSegmentId,
} from "./types";

const INITIAL_SPACES: DesktopSpace[] = [
  {
    id: "weekly-planner",
    name: "Weekly Planner",
    icon: "calendar-days",
    iconColor: "#2563EB",
  },
  {
    id: "shopping-hub",
    name: "Shopping Hub",
    icon: "shopping-bag",
    iconColor: "#D97706",
  },
  {
    id: "scotland-trip",
    name: "Scotland Trip Planner",
    icon: "map",
    iconColor: "#059669",
  },
  {
    id: "monthly-budget",
    name: "Monthly Budget",
    icon: "wallet",
    iconColor: "#7C3AED",
  },
  {
    id: "fantasy-football",
    name: "Fantasy Football",
    icon: "trophy",
    iconColor: "#DC2626",
  },
];

const INITIAL_MESSAGES: DesktopChatMessage[] = [
  {
    id: "msg-1",
    sender: "assistant",
    kind: "text",
    maxWidth: 410,
    content:
      "Tickets just opened for the movie you're tracking: 4:30 PM or 7:30 PM. Want me to grab two seats?",
  },
  {
    id: "msg-2",
    sender: "user",
    kind: "text",
    content: "Yeah, book for 2 at 7:30 PM — center aisle.",
  },
  {
    id: "msg-3",
    sender: "assistant",
    kind: "browser-card",
    browserCard: {
      title: "Browser",
      subtitle: "Selecting seats...",
      siteName: "Theater ABC",
      statusLabel: "Rico · Working...",
      confirmLabel: "Confirm seats selection",
      openTabLabel: "Open tab",
    },
  },
  {
    id: "msg-4",
    sender: "assistant",
    kind: "text",
    maxWidth: 450,
    content:
      "Selected seats C5 and C6 ($36.00 total). Ready at checkout—approve payment in the side panel when you're set.",
  },
];

const INITIAL_ACTIVITIES: DesktopActivityItem[] = [
  {
    id: "act-1",
    title: "Select seats at Theater ABC",
    description: "Picked C5 & C6 center aisle for 7:30 pm",
    time: "4:07 pm",
    kind: "seats",
  },
  {
    id: "act-2",
    title: "Check calendar availability",
    description: "Confirmed evening clear on Google Calendar",
    time: "4:02 pm",
    kind: "calendar",
  },
  {
    id: "act-3",
    title: "Match ticket alert email",
    description: "Parsed confirmation from Gmail inbox",
    time: "3:59 pm",
    kind: "mail",
  },
  {
    id: "act-4",
    title: "Verify checkout permissions",
    description: "Domain & spend limit cleared by Sentinel",
    time: "3:58 pm",
    kind: "shield",
  },
];

const INITIAL_APPROVAL: DesktopApprovalRequest = {
  id: "approval-theater-abc",
  title: "Checkout · Theater ABC",
  price: "$36.00",
  description: "2 tickets (C5, C6) · Link Wallet ••4242",
  status: "pending",
};

const INITIAL_SETTINGS: DesktopSettingsState = {
  themeMode: "light",
  language: "English (US)",
  currency: "USD ($)",
  activeSpaceRole: "Company CFO",
  cfoEmail: "rico@yourcompany.com",
  mainModel: "Gemini 2.5 (Free Tier)",
  decisionModel: "Local GGUF (1.5B Ollama)",

  browserSpeed: "turbo",
  extensionPaired: true,
  instantTakeover: true,
  inTabHighlights: true,
  teachSandboxReadOnly: true,
  backgroundTabsLimit: 5,

  connectors: [
    {
      id: "gmail",
      name: "Gmail",
      category: "Email",
      connected: true,
      mode: "draft-ask",
      accountHint: "rico@yourcompany.com · Browser-native",
    },
    {
      id: "gdrive",
      name: "Google Drive",
      category: "Files",
      connected: true,
      mode: "read-only",
      accountHint: "Finance & Receipts folder synced",
    },
    {
      id: "gcal",
      name: "Google Calendar",
      category: "Schedule",
      connected: true,
      mode: "read-only",
      accountHint: "Primary calendar connected",
    },
    {
      id: "notion",
      name: "Notion",
      category: "Docs",
      connected: false,
      mode: "draft-ask",
      accountHint: "",
    },
    {
      id: "slack",
      name: "Slack",
      category: "Team",
      connected: false,
      mode: "draft-ask",
      accountHint: "",
    },
    {
      id: "stripe",
      name: "Stripe",
      category: "Billing",
      connected: true,
      mode: "read-only",
      accountHint: "Finance Read-Only seat",
    },
    {
      id: "aws",
      name: "AWS Billing",
      category: "Cloud",
      connected: false,
      mode: "read-only",
      accountHint: "",
    },
    {
      id: "quickbooks",
      name: "QuickBooks",
      category: "Accounting",
      connected: false,
      mode: "read-only",
      accountHint: "",
    },
  ],
  imapEnabled: false,
  imapHost: "imap.gmail.com:993",

  monthlyCeiling: 500,
  singleTxnLimit: 100,
  priceSpikeGuard: true,
  requireConfirmEveryPay: true,
  assistedCheckoutEnabled: true,

  vaultEntries: [
    {
      id: "v-1",
      alias: "gemini_key",
      category: "API Key",
      domain: "generativelanguage.googleapis.com",
      addedAt: "Today",
    },
    {
      id: "v-2",
      alias: "visa_4242",
      category: "Card Token",
      domain: "Approved checkout merchants",
      addedAt: "Today",
    },
    {
      id: "v-3",
      alias: "aws_billing_login",
      category: "Portal Login",
      domain: "console.aws.amazon.com",
      addedAt: "2 days ago",
    },
    {
      id: "v-4",
      alias: "telegram_bot",
      category: "Channel Bot",
      domain: "api.telegram.org",
      addedAt: "3 days ago",
    },
  ],
  maskSensitiveFields: true,
  outboundSecretScrubber: true,

  domainAllowlist: [
    "stripe.com",
    "console.aws.amazon.com",
    "vercel.com",
    "quickbooks.intuit.com",
  ],
  policyReadPages: "auto",
  policyFillMemory: "auto",
  policySendMessages: "draft-ask",
  policySubmitApps: "ask",

  telegramEnabled: true,
  telegramUserId: "849201944",
  whatsappConnected: true,
  slackBridgeEnabled: false,
  discordBridgeEnabled: false,

  watchedFolders: ["~/Downloads/Invoices", "~/Documents/Receipts"],
  memoryMd: `# MEMORY.md — Founder & Finance Context
- Space: Company CFO
- Stage: Pre-Seed / MVP
- Country: Pakistan / Global USD SaaS
- Default Currency: USD (track PKR FX fees)
- Monthly SaaS Budget Ceiling: $500
- Tech Stack: Next.js, Tauri, Rust, SQLite, Playwright
- Preferred Cloud Credits: AWS Activate, Google Cloud, Cloudflare, Vercel`,
  soulMd: `# SOUL.md — Rico Operating Charter
- Identity: Calm, concise, local-first AI CFO & browser co-pilot.
- Guardrails: Never submit payments, transfers, or deletions without 1-tap user approval.
- Communication: Lead with clear numbers and 1-line verdicts; avoid clutter.
- Privacy: Never expose plaintext secrets; use {{vault:alias}} references only.`,

  voiceMode: "push-to-talk",
  tokenSaverFrameDiff: true,
  bargeInInterrupt: true,
  voicePreset: "Kore (Calm Executive)",
};

function formatSeatLabel(key: string): string {
  const [r, c] = key.split("-").map(Number);
  return `${String.fromCharCode(65 + r)}${c + 1}`;
}

function nowTimeLabel(): string {
  return new Date()
    .toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    .toLowerCase();
}

export function RicoDesktopApp() {
  const [activeTab, setActiveTab] = useState<DesktopTabId>("main-chat");
  const [spaces, setSpaces] = useState<DesktopSpace[]>(INITIAL_SPACES);
  const [activeSpaceId, setActiveSpaceId] = useState<string | null>(null);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [isDrawerOpen, setIsDrawerOpen] = useState(true);
  const [activeSegment, setActiveSegment] =
    useState<DrawerSegmentId>("activity");
  const [messages, setMessages] =
    useState<DesktopChatMessage[]>(INITIAL_MESSAGES);
  const [composerValue, setComposerValue] = useState("");
  const [selectedSeats, setSelectedSeats] = useState<string[]>(["2-4", "2-5"]);
  const [isTakenOver, setIsTakenOver] = useState(false);
  const [isCallActive, setIsCallActive] = useState(false);
  const [isLiveControlActive, setIsLiveControlActive] = useState(false);
  const [approval, setApproval] =
    useState<DesktopApprovalRequest>(INITIAL_APPROVAL);
  const [activities, setActivities] =
    useState<DesktopActivityItem[]>(INITIAL_ACTIVITIES);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [activeSettingsSection, setActiveSettingsSection] =
    useState<SettingsSectionId>("general");
  const [settings, setSettings] =
    useState<DesktopSettingsState>(INITIAL_SETTINGS);

  const handleUpdateSetting = <K extends keyof DesktopSettingsState>(
    key: K,
    value: DesktopSettingsState[K]
  ) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const openSettingsAt = (section: SettingsSectionId) => {
    setActiveSettingsSection(section);
    setIsSettingsOpen(true);
  };

  // Cmd/Ctrl + K quick search modal + Esc Esc emergency stop
  useEffect(() => {
    let lastEsc = 0;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIsSearchOpen((prev) => !prev);
        return;
      }
      if (e.key === "Escape") {
        if (isSettingsOpen) {
          setIsSettingsOpen(false);
          return;
        }
        if (isSearchOpen) {
          setIsSearchOpen(false);
          return;
        }
        const now = Date.now();
        if (now - lastEsc < 450) {
          setIsTakenOver(true);
          setIsCallActive(false);
          setIsLiveControlActive(false);
        }
        lastEsc = now;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isSearchOpen, isSettingsOpen]);

  const handleSelectTab = (tab: DesktopTabId) => {
    setActiveTab(tab);
    setActiveSpaceId(null);
  };

  const handleSelectSpace = (spaceId: string) => {
    setActiveSpaceId(spaceId);
  };

  const handleCreateSpace = (name: string) => {
    const palette: Array<{
      icon: DesktopSpace["icon"];
      iconColor: string;
    }> = [
      { icon: "wallet", iconColor: "#7C3AED" },
      { icon: "calendar-days", iconColor: "#2563EB" },
      { icon: "shopping-bag", iconColor: "#D97706" },
      { icon: "map", iconColor: "#059669" },
      { icon: "trophy", iconColor: "#DC2626" },
    ];
    const pick = palette[spaces.length % palette.length];
    const created: DesktopSpace = {
      id: `space-${Date.now()}`,
      name,
      icon: pick.icon,
      iconColor: pick.iconColor,
    };
    setSpaces((prev) => [...prev, created]);
    setActiveSpaceId(created.id);
  };

  const handleToggleSeat = (seatKey: string) => {
    const next = selectedSeats.includes(seatKey)
      ? selectedSeats.filter((s) => s !== seatKey)
      : [...selectedSeats, seatKey];
    const labels = next.map(formatSeatLabel).join(", ") || "None";
    const total = (next.length * 18).toFixed(2);
    setSelectedSeats(next);
    setApproval((cur) => ({
      ...cur,
      price: `$${total}`,
      description: `${next.length} ticket${next.length === 1 ? "" : "s"} (${labels}) · Link Wallet ••4242`,
    }));
  };

  const handleConfirmSeats = () => {
    const labels = selectedSeats.map(formatSeatLabel).join(" & ") || "none";
    setActivities((prev) => [
      {
        id: `act-${Date.now()}`,
        title: "Updated seat selection",
        description: `Confirmed seats ${labels} at Theater ABC`,
        time: nowTimeLabel(),
      },
      ...prev,
    ]);
  };

  const handleSendMessage = () => {
    const trimmed = composerValue.trim();
    if (!trimmed) return;
    setComposerValue("");
    setMessages((prev) => [
      ...prev,
      {
        id: `msg-user-${Date.now()}`,
        sender: "user",
        kind: "text",
        content: trimmed,
      },
    ]);
  };

  const handleAllowApproval = () => {
    setApproval((prev) => ({ ...prev, status: "allowed" }));
    setActivities((prev) => [
      {
        id: `act-${Date.now()}`,
        title: "Payment approved",
        description: `${approval.title} (${approval.price}) cleared via local guardrail`,
        time: nowTimeLabel(),
      },
      ...prev,
    ]);
  };

  const handleDenyApproval = () => {
    setApproval((prev) => ({ ...prev, status: "denied" }));
    setActivities((prev) => [
      {
        id: `act-${Date.now()}`,
        title: "Payment denied",
        description: `${approval.title} cancelled before checkout submission`,
        time: nowTimeLabel(),
      },
      ...prev,
    ]);
  };

  const handleToggleLiveControl = () => {
    const next = !isLiveControlActive;
    setIsLiveControlActive(next);
    if (next) {
      setIsTakenOver(false);
      setActivities((cur) => [
        {
          id: `act-${Date.now()}`,
          title: "Started Live Control",
          description: "Connected to your Chrome browser in real-time mode",
          time: nowTimeLabel(),
          kind: "control",
        },
        ...cur,
      ]);
    } else {
      setActivities((cur) => [
        {
          id: `act-${Date.now()}`,
          title: "Stopped Live Control",
          description: "Released real-time browser control back to you",
          time: nowTimeLabel(),
          kind: "control",
        },
        ...cur,
      ]);
    }
  };

  const statusSubtext = isCallActive
    ? "Live voice active..."
    : isTakenOver
      ? "Waiting for hand back..."
      : isLiveControlActive
        ? "Real-time browser mode..."
        : approval.status === "allowed"
          ? "Reservation confirmed"
          : "Booking reservation...";

  return (
    <div className="relative w-screen h-screen bg-[#FFFFFF] text-[#111318] flex overflow-hidden font-['Inter',ui-sans-serif,system-ui,-apple-system,sans-serif]">
      {isSidebarOpen && (
        <DesktopLeftSidebar
          activeTab={activeTab}
          onSelectTab={handleSelectTab}
          spaces={spaces}
          activeSpaceId={activeSpaceId}
          onSelectSpace={handleSelectSpace}
          onCreateSpace={handleCreateSpace}
          onCollapse={() => setIsSidebarOpen(false)}
          onOpenSearch={() => setIsSearchOpen(true)}
          onNewChat={() => {
            setActiveTab("main-chat");
            setActiveSpaceId(null);
            setMessages(INITIAL_MESSAGES);
          }}
          isSettingsOpen={isSettingsOpen}
          onOpenSettings={() => {
            const next = !isSettingsOpen;
            setIsSettingsOpen(next);
            if (next) setActiveSettingsSection("general");
          }}
          onOpenMessagingSettings={() => openSettingsAt("messaging")}
        />
      )}

      <DesktopMainChat
        messages={messages}
        composerValue={composerValue}
        onComposerChange={setComposerValue}
        onSendMessage={handleSendMessage}
        selectedSeats={selectedSeats}
        onToggleSeat={handleToggleSeat}
        onConfirmSeats={handleConfirmSeats}
        isTakenOver={isTakenOver}
        onToggleTakeOver={() => setIsTakenOver((prev) => !prev)}
        isSidebarOpen={isSidebarOpen}
        onOpenSidebar={() => setIsSidebarOpen(true)}
        isDrawerOpen={isDrawerOpen}
        onOpenDrawer={() => setIsDrawerOpen(true)}
        isCallActive={isCallActive}
        onToggleCall={() => setIsCallActive((prev) => !prev)}
        isLiveControlActive={isLiveControlActive}
        onToggleLiveControl={handleToggleLiveControl}
        statusSubtext={statusSubtext}
      />

      {isDrawerOpen && (
        <div className="hidden min-[1180px]:flex h-full shrink-0">
          <DesktopStatusDrawer
            activeSegment={activeSegment}
            onSelectSegment={setActiveSegment}
            approval={approval}
            onAllowApproval={handleAllowApproval}
            onDenyApproval={handleDenyApproval}
            onResetApproval={() =>
              setApproval((prev) => ({ ...prev, status: "pending" }))
            }
            activities={activities}
            onClose={() => setIsDrawerOpen(false)}
            onOpenSettingsSection={(sec) => openSettingsAt(sec)}
          />
        </div>
      )}

      {/* Deep Settings Modal (12 Pages) */}
      <DesktopSettingsModal
        isOpen={isSettingsOpen}
        activeSection={activeSettingsSection}
        onSelectSection={setActiveSettingsSection}
        state={settings}
        onChange={handleUpdateSetting}
        onResetDefaults={() => setSettings(INITIAL_SETTINGS)}
        onClose={() => setIsSettingsOpen(false)}
      />

      {/* Quick Search Modal (⌘K) */}
      {isSearchOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/20 backdrop-blur-[2px] flex items-start justify-center pt-[120px] px-4"
          onClick={() => setIsSearchOpen(false)}
        >
          <div
            className="w-full max-w-[460px] bg-white border border-[#E5E7EB] rounded-[16px] shadow-[0_20px_60px_rgba(0,0,0,0.12)] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-[16px] py-[12px] border-b border-[#ECEEF2] flex items-center justify-between gap-[10px]">
              <input
                type="text"
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search chats, spaces, or actions..."
                className="w-full bg-transparent text-[14px] text-[#111318] placeholder:text-[#8E95A2] focus:outline-none"
              />
              <span className="text-[11px] text-[#9CA3AF] shrink-0">ESC</span>
            </div>
            <div className="p-[8px] flex flex-col gap-[2px] max-h-[260px] overflow-y-auto">
              {spaces
                .filter((s) =>
                  s.name.toLowerCase().includes(searchQuery.trim().toLowerCase())
                )
                .map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      handleSelectSpace(s.id);
                      setIsSearchOpen(false);
                      setSearchQuery("");
                    }}
                    className="w-full px-[10px] py-[8px] rounded-[9px] text-left text-[13.5px] font-medium text-[#2D333D] hover:bg-[#F3F4F6] transition-colors"
                  >
                    {s.name}
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
