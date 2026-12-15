"use client";

import React, { useEffect, useState } from "react";
import { DesktopCallModal } from "./DesktopCallModal";
import { DesktopGoalsPage } from "./DesktopGoalsPage";
import { DesktopIdeasPage } from "./DesktopIdeasPage";
import { DesktopLeftSidebar } from "./DesktopLeftSidebar";
import { DesktopLibraryPage } from "./DesktopLibraryPage";
import { DesktopMainChat } from "./DesktopMainChat";
import { DesktopSpacePage } from "./DesktopSpacePage";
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
  DesktopGoal,
  DesktopIdea,
  DesktopSpace,
  DesktopTabId,
  DrawerSegmentId,
} from "./types";

const INITIAL_SPACES: DesktopSpace[] = [
  {
    id: "company-cfo",
    name: "Company CFO",
    role: "Company CFO",
    subtitle:
      "Startup burn rate, Stripe & AWS bills, 100 startup credit programs, and investor outreach.",
    cfoEmail: "rico@yourcompany.com",
    theme: "navy",
    kicker: "COMPANY CFO SPACE · ISOLATED LEDGER",
    icon: "briefcase",
    iconColor: "#2563EB",
    metrics: [
      { label: "Monthly SaaS burn", value: "$1,840" },
      { label: "Matched credits", value: "$222,000" },
      { label: "Active mandates", value: "6" },
    ],
    updatedAt: "Just now",
  },
  {
    id: "personal-finance",
    name: "Personal Finance",
    role: "Personal Finance",
    subtitle:
      "Bills calendar, free-trial auto-killer, USD ↔ PKR FX leak detector, and safe-to-spend budget.",
    cfoEmail: "finance@personal.local",
    theme: "forest",
    kicker: "PERSONAL FINANCE · PRIVATE ON-DEVICE",
    icon: "wallet",
    iconColor: "#059669",
    metrics: [
      { label: "Safe to spend", value: "$420" },
      { label: "Upcoming bills", value: "4" },
      { label: "Active trials", value: "2" },
    ],
    updatedAt: "Today",
  },
  {
    id: "student-hub",
    name: "Student Hub",
    role: "Student",
    subtitle:
      ".edu freebies & student packs, grants and hackathons radar, weekly allowance cap, and bill splits.",
    cfoEmail: "student@rico.local",
    theme: "linen",
    kicker: "STUDENT PACK · .EDU PERKS & GRANTS",
    icon: "graduation-cap",
    iconColor: "#D97706",
    metrics: [
      { label: "Perks claimed", value: "5" },
      { label: "Weekly allowance", value: "$45 left" },
      { label: "Open grants", value: "8" },
    ],
    updatedAt: "Yesterday",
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

const INITIAL_IDEAS: DesktopIdea[] = [
  {
    id: "idea-burn-board",
    title: "Before tomorrow morning, I can prep your live SaaS burn board",
    description:
      "I can pull every recurring subscription from Stripe, AWS, and your Gmail receipts into a single monthly ledger, flag idle seats, and surface the three highest-impact cancellations right at the top.",
    group: "favorites",
    impactLabel: "Save ~$340/mo",
    icon: "bar-chart",
  },
  {
    id: "idea-cloud-credits",
    title: "I can draft your Top 12 startup credit applications",
    description:
      "Using your MEMORY.md pre-seed profile, I can prepare copy-ready answers for AWS Activate, Google Cloud, Cloudflare, and Vercel, fill each portal in your browser, and pause so you review and submit yourself.",
    group: "favorites",
    impactLabel: "+$25k credits",
    icon: "clipboard",
  },
  {
    id: "idea-student-perks",
    title: "Before free trials renew, I can time cancellations and discount requests",
    description:
      "I can log every trial expiry from your inbox, remind you on WhatsApp or Telegram 24 hours ahead, and draft polite retention-discount messages from rico@yourcompany.com before any card gets billed.",
    group: "favorites",
    impactLabel: "Zero surprises",
    icon: "ticket",
  },
  {
    id: "idea-price-drop",
    title: "I can get you money back when a tracked price drops",
    description:
      "Forward a receipt or order confirmation and I watch retailer and card price-protection windows automatically, alerting you the moment a refund claim opens.",
    group: "favorites",
    impactLabel: "Auto-watch",
    icon: "coins",
  },
  {
    id: "idea-invoice-chaser",
    title: "I can chase overdue client invoices every Friday automatically",
    description:
      "I track unpaid receivables in your local SQLite ledger and prepare calm, polite follow-up drafts from your CFO mailbox—each waiting for your 1-tap approval before sending.",
    group: "productivity",
    impactLabel: "Faster cash flow",
    icon: "envelope",
  },
  {
    id: "idea-fx-leaks",
    title: "I can spot hidden USD ↔ PKR card conversion leaks",
    description:
      "I compare the rate charged on Wise, Payoneer, and local bank cards against mid-market FX so you always know which rail costs the least on international SaaS bills.",
    group: "productivity",
    impactLabel: "Cut FX fees",
    icon: "card",
  },
];

const INITIAL_GOALS: DesktopGoal[] = [
  {
    id: "goal-saas-cap",
    title: "Monthly SaaS Spend Cap",
    subtitle: "On track · $342 spent of $500 monthly ceiling",
    category: "Savings",
    progress: 68,
    targetLabel: "$500 / mo",
    status: "tracking",
    updatedAt: "Today",
  },
  {
    id: "goal-cloud-credits",
    title: "Claim $50,000 in Startup Cloud Credits",
    subtitle: "2 of 5 applications submitted · AWS Activate ready for review",
    category: "Credits",
    progress: 40,
    targetLabel: "$50,000 credits",
    status: "tracking",
    updatedAt: "Today",
  },
  {
    id: "goal-monthly-savings",
    title: "Monthly Savings Goal",
    subtitle: "On track · $420 saved toward $500 target",
    category: "Personal",
    progress: 84,
    targetLabel: "$500 / mo",
    status: "tracking",
    updatedAt: "Yesterday",
  },
  {
    id: "goal-runway",
    title: "Build 6-Month Operating Runway",
    subtitle: "Tracking · $4,200 reserved of $6,000 milestone",
    category: "Runway",
    progress: 70,
    targetLabel: "$6,000 reserve",
    status: "tracking",
    updatedAt: "2d ago",
  },
  {
    id: "goal-sentinel-done",
    title: "Enable Price-Spike Guardrails & Local Vault",
    subtitle: "20% spike hold and Windows OS Keystore verified active",
    category: "Runway",
    progress: 100,
    targetLabel: "Completed",
    status: "completed",
    updatedAt: "Completed today",
  },
];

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
  const [isCallModalOpen, setIsCallModalOpen] = useState(false);
  const [isLiveControlActive, setIsLiveControlActive] = useState(false);
  const [approval, setApproval] =
    useState<DesktopApprovalRequest>(INITIAL_APPROVAL);
  const [activities, setActivities] =
    useState<DesktopActivityItem[]>(INITIAL_ACTIVITIES);
  const [ideas, setIdeas] = useState<DesktopIdea[]>(INITIAL_IDEAS);
  const [goals, setGoals] = useState<DesktopGoal[]>(INITIAL_GOALS);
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
        if (isCallModalOpen) {
          setIsCallModalOpen(false);
          return;
        }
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
  }, [isSearchOpen, isSettingsOpen, isCallModalOpen]);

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
      theme: DesktopSpace["theme"];
    }> = [
      { icon: "briefcase", iconColor: "#2563EB", theme: "navy" },
      { icon: "wallet", iconColor: "#059669", theme: "forest" },
      { icon: "graduation-cap", iconColor: "#D97706", theme: "linen" },
      { icon: "calendar-days", iconColor: "#7C3AED", theme: "slate" },
      { icon: "shopping-bag", iconColor: "#DC2626", theme: "navy" },
    ];
    const pick = palette[spaces.length % palette.length];
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const created: DesktopSpace = {
      id: `space-${Date.now()}`,
      name,
      role: "Custom",
      subtitle:
        "Isolated local space with its own chat, receipts, budget rules, and MEMORY.md.",
      cfoEmail: `${slug || "space"}@rico.local`,
      theme: pick.theme,
      kicker: "CUSTOM SPACE · ISOLATED LEDGER",
      icon: pick.icon,
      iconColor: pick.iconColor,
      metrics: [
        { label: "Month spend", value: "$0" },
        { label: "Saved docs", value: "0" },
        { label: "Active rules", value: "1" },
      ],
      updatedAt: "Just now",
    };
    setSpaces((prev) => [...prev, created]);
    setActiveSpaceId(created.id);
  };

  const handleRunPromptInChat = (prompt: string) => {
    setActiveTab("main-chat");
    setActiveSpaceId(null);
    setMessages((prev) => [
      ...prev,
      {
        id: `msg-lib-${Date.now()}`,
        sender: "user",
        kind: "text",
        content: prompt,
      },
      {
        id: `msg-lib-reply-${Date.now() + 1}`,
        sender: "assistant",
        kind: "text",
        maxWidth: 460,
        content:
          "Got it — loading your local MEMORY.md and workspace context now. I'll pause before any external submit or charge.",
      },
    ]);
  };

  const handleStartSpaceChat = (space: DesktopSpace, prompt?: string) => {
    setActiveTab("main-chat");
    setActiveSpaceId(null);
    if (!prompt) return;
    handleRunPromptInChat(`[${space.name}] ${prompt}`);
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

  const handleCallButtonClick = () => {
    if (isCallActive) {
      setIsCallActive(false);
      setActivities((cur) => [
        {
          id: `act-${Date.now()}`,
          title: "Ended voice session",
          description: "Microphone muted and Live Voice closed",
          time: nowTimeLabel(),
          kind: "check",
        },
        ...cur,
      ]);
      return;
    }
    setIsCallModalOpen(true);
  };

  const handleConfirmStartCall = () => {
    setIsCallModalOpen(false);
    setIsCallActive(true);
    setActivities((cur) => [
      {
        id: `act-${Date.now()}`,
        title: "Started Live Voice call",
        description: "Rico is listening · Mute or end anytime",
        time: nowTimeLabel(),
        kind: "control",
      },
      ...cur,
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

  const handleRunIdeaInChat = (idea: DesktopIdea) => {
    setActiveTab("main-chat");
    setActiveSpaceId(null);
    setMessages((prev) => [
      ...prev,
      {
        id: `msg-idea-${Date.now()}`,
        sender: "user",
        kind: "text",
        content: `Let's do this: ${idea.title}`,
      },
      {
        id: `msg-idea-reply-${Date.now() + 1}`,
        sender: "assistant",
        kind: "text",
        maxWidth: 460,
        content: `On it. I'll start with "${idea.title}" using your MEMORY.md profile and pause before any external submit or payment.`,
      },
    ]);
  };

  const handleAddIdeaToGoals = (idea: DesktopIdea) => {
    if (idea.addedToGoals) return;
    setIdeas((prev) =>
      prev.map((item) =>
        item.id === idea.id ? { ...item, addedToGoals: true } : item
      )
    );
    const goalCategory: DesktopGoal["category"] =
      idea.icon === "clipboard" || idea.icon === "cloud"
        ? "Credits"
        : idea.icon === "coins" || idea.icon === "bar-chart"
          ? "Savings"
          : "Runway";
    setGoals((prev) => [
      {
        id: `goal-${Date.now()}`,
        title: idea.title.replace(/^I can\s+/i, "").replace(/^./, (c) => c.toUpperCase()),
        subtitle: `Tracking · ${idea.impactLabel}`,
        category: goalCategory,
        progress: 10,
        targetLabel: idea.impactLabel,
        status: "tracking",
        updatedAt: "Just added",
      },
      ...prev,
    ]);
    setActivities((cur) => [
      {
        id: `act-${Date.now()}`,
        title: "Added goal from Ideas",
        description: idea.title,
        time: nowTimeLabel(),
        kind: "check",
      },
      ...cur,
    ]);
  };

  const handleCreateGoal = (input: {
    title: string;
    targetLabel: string;
    category: DesktopGoal["category"];
  }) => {
    setGoals((prev) => [
      {
        id: `goal-${Date.now()}`,
        title: input.title,
        subtitle: `Tracking · ${input.targetLabel}`,
        category: input.category,
        progress: 0,
        targetLabel: input.targetLabel,
        status: "tracking",
        updatedAt: "Just now",
      },
      ...prev,
    ]);
  };

  const handleDiscussGoal = (goal: DesktopGoal) => {
    setActiveTab("main-chat");
    setActiveSpaceId(null);
    setMessages((prev) => [
      ...prev,
      {
        id: `msg-goal-${Date.now()}`,
        sender: "user",
        kind: "text",
        content: `Give me a quick status update and next step on my goal: ${goal.title}`,
      },
      {
        id: `msg-goal-reply-${Date.now() + 1}`,
        sender: "assistant",
        kind: "text",
        maxWidth: 460,
        content: `${goal.title} is currently at ${goal.progress}% (${goal.subtitle}). Want me to run the next browser check or update the target?`,
      },
    ]);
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

      {(() => {
        const activeSpace = activeSpaceId
          ? spaces.find((s) => s.id === activeSpaceId) ?? null
          : null;

        if (activeSpace) {
          return (
            <DesktopSpacePage
              space={activeSpace}
              onStartSpaceChat={handleStartSpaceChat}
              onOpenSpaceSettings={() => openSettingsAt("data-controls")}
              isSidebarOpen={isSidebarOpen}
              onOpenSidebar={() => setIsSidebarOpen(true)}
              isDrawerOpen={isDrawerOpen}
              onOpenDrawer={() => setIsDrawerOpen(true)}
            />
          );
        }

        if (activeTab === "library") {
          return (
            <DesktopLibraryPage
              spaces={spaces}
              onOpenSpace={(id) => setActiveSpaceId(id)}
              onCreateSpace={handleCreateSpace}
              onRunPromptInChat={handleRunPromptInChat}
              onOpenSystemFileEditor={() => openSettingsAt("data-controls")}
              isSidebarOpen={isSidebarOpen}
              onOpenSidebar={() => setIsSidebarOpen(true)}
            />
          );
        }

        if (activeTab === "ideas") {
          return (
            <DesktopIdeasPage
              ideas={ideas}
              onDismissIdea={(id) =>
                setIdeas((prev) => prev.filter((item) => item.id !== id))
              }
              onRunInChat={handleRunIdeaInChat}
              onAddToGoals={handleAddIdeaToGoals}
              isSidebarOpen={isSidebarOpen}
              onOpenSidebar={() => setIsSidebarOpen(true)}
              isDrawerOpen={isDrawerOpen}
              onOpenDrawer={() => setIsDrawerOpen(true)}
            />
          );
        }

        if (activeTab === "goals") {
          return (
            <DesktopGoalsPage
              goals={goals}
              onToggleComplete={(id) =>
                setGoals((prev) =>
                  prev.map((g) =>
                    g.id === id
                      ? {
                          ...g,
                          status:
                            g.status === "completed" ? "tracking" : "completed",
                          progress: g.status === "completed" ? 50 : 100,
                          updatedAt:
                            g.status === "completed"
                              ? "Reopened"
                              : "Completed now",
                        }
                      : g
                  )
                )
              }
              onTogglePause={(id) =>
                setGoals((prev) =>
                  prev.map((g) =>
                    g.id === id
                      ? {
                          ...g,
                          status: g.status === "paused" ? "tracking" : "paused",
                          updatedAt:
                            g.status === "paused" ? "Resumed" : "Paused",
                        }
                      : g
                  )
                )
              }
              onBumpProgress={(id) =>
                setGoals((prev) =>
                  prev.map((g) => {
                    if (g.id !== id) return g;
                    const nextProgress = Math.min(100, g.progress + 10);
                    return {
                      ...g,
                      progress: nextProgress,
                      status: nextProgress === 100 ? "completed" : g.status,
                      updatedAt:
                        nextProgress === 100
                          ? "Completed now"
                          : "Updated just now",
                    };
                  })
                )
              }
              onDeleteGoal={(id) =>
                setGoals((prev) => prev.filter((g) => g.id !== id))
              }
              onCreateGoal={handleCreateGoal}
              onDiscussGoal={handleDiscussGoal}
              isSidebarOpen={isSidebarOpen}
              onOpenSidebar={() => setIsSidebarOpen(true)}
              isDrawerOpen={isDrawerOpen}
              onOpenDrawer={() => setIsDrawerOpen(true)}
            />
          );
        }

        return (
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
            onToggleCall={handleCallButtonClick}
            isLiveControlActive={isLiveControlActive}
            onToggleLiveControl={handleToggleLiveControl}
            statusSubtext={statusSubtext}
          />
        );
      })()}

      {isDrawerOpen && !(activeTab === "library" && activeSpaceId === null) && (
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

      {/* Voice Call Intro Modal */}
      <DesktopCallModal
        isOpen={isCallModalOpen}
        isDark={settings.themeMode === "dark"}
        onStartCall={handleConfirmStartCall}
        onClose={() => setIsCallModalOpen(false)}
      />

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
