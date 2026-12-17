"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type { AuthUser } from "@/lib/auth/types";
import { DesktopCallModal } from "./DesktopCallModal";
import { DesktopCreateSpaceModal } from "./DesktopCreateSpaceModal";
import { DesktopGoalsPage } from "./DesktopGoalsPage";
import { DesktopGoogleSignup } from "./DesktopGoogleSignup";
import { DesktopIdeasPage } from "./DesktopIdeasPage";
import { DesktopLeftSidebar } from "./DesktopLeftSidebar";
import { DesktopLibraryPage } from "./DesktopLibraryPage";
import { DesktopLiveControlView } from "./DesktopLiveControlView";
import {
  DesktopMainChat,
  type ComposerAttachment,
} from "./DesktopMainChat";
import {
  DesktopOnboardingFlow,
  type OnboardingResult,
} from "./DesktopOnboardingFlow";
import { DesktopSpacePage } from "./DesktopSpacePage";
import { DesktopStatusDrawer } from "./DesktopStatusDrawer";
import { subscribeOverlayCommand } from "./overlay/overlayClient";
import { useGeminiLiveVoice } from "./useGeminiLiveVoice";
import { isTauriDesktopRuntime } from "./vaultClient";
import { DesktopSettingsModal } from "./settings/DesktopSettingsModal";
import type {
  DesktopSettingsState,
  SettingsSectionId,
} from "./settings/types";
import {
  buildGoalsForTemplates,
  buildIdeasForTemplates,
  createBlankCustomSpace,
  createSpaceFromTemplate,
} from "./spaceTemplates";
import type {
  DesktopActivityItem,
  DesktopApprovalRequest,
  DesktopChatMessage,
  DesktopGoal,
  DesktopIdea,
  DesktopScheduleItem,
  DesktopSpace,
  DesktopTabId,
  DrawerSegmentId,
  SpaceTemplateId,
} from "./types";

// Feature flag: Google Auth gate is disabled for now during local development.
// Set NEXT_PUBLIC_DESKTOP_REQUIRE_GOOGLE_AUTH="true" (or visit /desktop?signup=1) to re-enable.
const REQUIRE_GOOGLE_AUTH =
  process.env.NEXT_PUBLIC_DESKTOP_REQUIRE_GOOGLE_AUTH === "true";

// Neutral clean default: start with Personal Finance only so Company/Student never get mixed.
// Onboarding replaces this strictly with the Space template(s) the user selects.
const INITIAL_SPACES: DesktopSpace[] = [
  createSpaceFromTemplate("personal-finance"),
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
  mainModel: "Gemini 4 Hydrogen (Free Tier)",
  decisionModel: "gemini-decision-2",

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

const INITIAL_SCHEDULES: DesktopScheduleItem[] = [
  {
    id: "sched-sentinel",
    title: "SaaS price sentinel",
    cadence: "Daily · 9:00 am",
    enabled: true,
    lastRun: "today",
  },
  {
    id: "sched-burn",
    title: "Weekly burn summary",
    cadence: "Mon · 9:00 am · WhatsApp",
    enabled: true,
  },
  {
    id: "sched-trials",
    title: "Free-trial expiry alert",
    cadence: "3 days before charge",
    enabled: true,
  },
];

const ONBOARDING_STORAGE_KEY = "rico.desktop.onboarding.v1";

interface SavedOnboardingPrefs {
  completed: boolean;
  userName?: string;
  activeSpaceRole?: DesktopSettingsState["activeSpaceRole"];
  currency?: string;
  monthlyCeiling?: number;
  mainModel?: string;
  decisionModel?: string;
  themeMode?: DesktopSettingsState["themeMode"];
  extensionPaired?: boolean;
  memoryMd?: string;
}

function buildStarterMemoryMd(result: OnboardingResult): string {
  const who = result.userName || "Founder";
  const focusNotes =
    result.activeSpaceRole === "Company CFO"
      ? "Startup burn rate, 100 cloud/SaaS credit programs, and 200 active investors"
      : result.activeSpaceRole === "Student"
        ? ".edu student perks, grants & hackathons, weekly allowance cap, and trial auto-killer"
        : "Bills calendar, free-trial auto-killer, FX fee leak detection, and safe-to-spend budget";

  return `# MEMORY.md — Local Profile & Finance Context
- Owner: ${who}
- Primary Space: ${result.activeSpaceRole}
- Country / Region: ${result.countryRegion}
- Default Currency: ${result.currency}
- Monthly Spend Guardrail: $${result.monthlyCeiling}
- Focus: ${focusNotes}
- Main Brain: ${result.mainModel}
- Fast Hands: ${result.decisionModel}`;
}

function buildWelcomeGreeting(result: OnboardingResult): DesktopChatMessage {
  const greetingName = result.userName ? ` ${result.userName}` : "";
  const firstSuggestion =
    result.activeSpaceRole === "Company CFO"
      ? "Want me to match your startup against the 100 cloud & AI credit programs first, or audit your recurring SaaS burn?"
      : result.activeSpaceRole === "Student"
        ? "Want me to find the .edu perks and open grants you qualify for first, or set up your free-trial auto-killer?"
        : "Want me to scan your upcoming recurring bills and free trials first, or check for hidden FX conversion fees?";

  return {
    id: `msg-welcome-${Date.now()}`,
    sender: "assistant",
    kind: "text",
    maxWidth: 470,
    content: `Hey${greetingName} — I'm Rico, running locally on your PC in ${result.activeSpaceRole} mode (${result.mainModel}) with your $${result.monthlyCeiling}/mo guardrail active. ${firstSuggestion}`,
  };
}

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
  const [schedules, setSchedules] =
    useState<DesktopScheduleItem[]>(INITIAL_SCHEDULES);
  const [isThinking, setIsThinking] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [isCreateSpaceModalOpen, setIsCreateSpaceModalOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [activeSettingsSection, setActiveSettingsSection] =
    useState<SettingsSectionId>("general");
  const [settings, setSettings] =
    useState<DesktopSettingsState>(INITIAL_SETTINGS);
  const [isOnboardingOpen, setIsOnboardingOpen] = useState(false);

  // Google Auth session state
  const [authChecked, setAuthChecked] = useState(false);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [forceSignupView, setForceSignupView] = useState(false);

  // System theme detection for "system" mode + calm toast feedback
  const [systemPrefersDark, setSystemPrefersDark] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [liveEyesFrame, setLiveEyesFrame] = useState<{
    base64: string | null;
    updatedAt: number | null;
  }>({ base64: null, updatedAt: null });
  const toastTimerRef = useRef<number | null>(null);
  const hasHydratedDiskRef = useRef(false);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, 3200);
  }, []);

  const handleLiveFrameUpdated = useCallback(
    (base64: string | null, updatedAt: number | null) => {
      setLiveEyesFrame((prev) =>
        prev.updatedAt === updatedAt ? prev : { base64, updatedAt }
      );
    },
    []
  );

  // Real-time Gemini Live 1 (`gemini-live-1`) Voice + Change-Gated Tab Vision
  const liveVoice = useGeminiLiveVoice({
    memoryMd: settings.memoryMd,
    soulMd: settings.soulMd,
    liveFrameBase64: liveEyesFrame.base64,
    liveFrameUpdatedAt: liveEyesFrame.updatedAt,
    onToolExecuted: (summary) => {
      setActivities((cur) => [
        {
          id: `act-voice-tool-${Date.now()}`,
          title: "Voice → Fast Hands",
          description: summary,
          time: nowTimeLabel(),
          kind: "control",
        },
        ...cur,
      ]);
    },
    onNotify: showToast,
  });
  const disconnectVoice = liveVoice.disconnect;

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    setSystemPrefersDark(mq.matches);
    const handler = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  const isDarkTheme =
    settings.themeMode === "dark" ||
    (settings.themeMode === "system" && systemPrefersDark);

  // 1. Check Google Auth session + local onboarding + disk state on mount
  useEffect(() => {
    let cancelled = false;

    const bootstrap = async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const forceOnboarding = params.get("onboarding") === "1";
        const forceSignup = params.get("signup") === "1";
        const errParam = params.get("authError");
        if (errParam) setAuthError(errParam);
        if (forceSignup) setForceSignupView(true);

        // Fetch Google / Supabase auth session only when Google Auth is enabled or explicitly forced
        if (REQUIRE_GOOGLE_AUTH || forceSignup) {
          try {
            const sessionRes = await fetch("/api/auth/session", {
              cache: "no-store",
            });
            if (sessionRes.ok) {
              const sessionData = (await sessionRes.json()) as {
                authenticated?: boolean;
                user?: AuthUser | null;
              };
              if (!cancelled && sessionData.authenticated && sessionData.user) {
                setAuthUser(sessionData.user);
              }
            }
          } catch {
            // ignore network hiccup
          }
        }

        // Load persisted local desktop state from disk (.rico-desktop/)
        try {
          const diskRes = await fetch("/api/desktop/state", {
            cache: "no-store",
          });
          if (diskRes.ok) {
            const diskData = (await diskRes.json()) as {
              ok?: boolean;
              state?: {
                spaces?: DesktopSpace[];
                messages?: DesktopChatMessage[];
                ideas?: DesktopIdea[];
                goals?: DesktopGoal[];
                schedules?: DesktopScheduleItem[];
                activities?: DesktopActivityItem[];
                settings?: Partial<DesktopSettingsState>;
              } | null;
              memoryMd?: string | null;
              soulMd?: string | null;
            };
            if (!cancelled && diskData.ok && diskData.state) {
              const s = diskData.state;
              if (Array.isArray(s.spaces) && s.spaces.length > 0) setSpaces(s.spaces);
              if (Array.isArray(s.messages) && s.messages.length > 0) setMessages(s.messages);
              if (Array.isArray(s.ideas)) setIdeas(s.ideas);
              if (Array.isArray(s.goals)) setGoals(s.goals);
              if (Array.isArray(s.schedules) && s.schedules.length > 0) setSchedules(s.schedules);
              if (Array.isArray(s.activities) && s.activities.length > 0) setActivities(s.activities);
              if (s.settings) {
                setSettings((prev) => ({
                  ...prev,
                  ...s.settings,
                  memoryMd: diskData.memoryMd ?? s.settings?.memoryMd ?? prev.memoryMd,
                  soulMd: diskData.soulMd ?? s.settings?.soulMd ?? prev.soulMd,
                }));
              }
            }
          }
        } catch {
          // fallback to localStorage / defaults
        }

        // Check onboarding completion flag
        const raw = window.localStorage.getItem(ONBOARDING_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as SavedOnboardingPrefs;
          if (!cancelled && parsed && typeof parsed === "object") {
            setSettings((prev) => ({
              ...prev,
              activeSpaceRole: parsed.activeSpaceRole ?? prev.activeSpaceRole,
              currency: parsed.currency ?? prev.currency,
              monthlyCeiling: parsed.monthlyCeiling ?? prev.monthlyCeiling,
              mainModel: parsed.mainModel ?? prev.mainModel,
              decisionModel: parsed.decisionModel ?? prev.decisionModel,
              themeMode: parsed.themeMode ?? prev.themeMode,
              extensionPaired: parsed.extensionPaired ?? prev.extensionPaired,
              memoryMd: parsed.memoryMd ?? prev.memoryMd,
            }));
          }
          if (!cancelled && (forceOnboarding || !parsed?.completed)) {
            setIsOnboardingOpen(true);
          }
        } else if (!cancelled) {
          setIsOnboardingOpen(true);
        }
      } catch {
        // ignore storage errors
      } finally {
        if (!cancelled) {
          hasHydratedDiskRef.current = true;
          setAuthChecked(true);
        }
      }
    };

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  // 2. Debounced auto-save to real local disk (.rico-desktop/state.json + MEMORY.md + SOUL.md)
  useEffect(() => {
    if (!hasHydratedDiskRef.current) return;
    const timer = window.setTimeout(() => {
      void fetch("/api/desktop/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          state: {
            spaces,
            messages: messages.slice(-60),
            ideas,
            goals,
            schedules,
            activities: activities.slice(0, 40),
            settings,
          },
          memoryMd: settings.memoryMd,
          soulMd: settings.soulMd,
        }),
      }).catch(() => {
        // non-fatal if dev server restarting
      });
    }, 650);
    return () => window.clearTimeout(timer);
  }, [spaces, messages, ideas, goals, schedules, activities, settings]);

  const handleSignOut = async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore network error
    }
    setIsSettingsOpen(false);
    setAuthUser(null);
    if (REQUIRE_GOOGLE_AUTH) {
      setForceSignupView(true);
    }
    showToast("Signed out of Google account");
  };

  const handleCompleteOnboarding = (result: OnboardingResult) => {
    const nextMemoryMd = buildStarterMemoryMd(result);
    setSettings((prev) => {
      const nextVaultEntries = result.addedVaultEntry
        ? [
            result.addedVaultEntry,
            ...prev.vaultEntries.filter(
              (entry) => entry.alias !== result.addedVaultEntry?.alias
            ),
          ]
        : prev.vaultEntries;

      const nextConnectors = prev.connectors.map((conn) =>
        result.connectedAppIds.includes(conn.id)
          ? {
              ...conn,
              connected: true,
              accountHint: conn.accountHint || "Browser-native · Connected",
            }
          : conn
      );

      return {
        ...prev,
        activeSpaceRole: result.activeSpaceRole,
        currency: result.currency,
        monthlyCeiling: result.monthlyCeiling,
        mainModel: result.mainModel,
        decisionModel: result.decisionModel,
        themeMode: result.themeMode,
        extensionPaired: result.extensionPaired,
        connectors: nextConnectors,
        whatsappConnected: result.whatsappConnected,
        telegramEnabled: result.telegramEnabled,
        memoryMd: nextMemoryMd,
        vaultEntries: nextVaultEntries,
      };
    });

    try {
      const prefs: SavedOnboardingPrefs = {
        completed: true,
        userName: result.userName,
        activeSpaceRole: result.activeSpaceRole,
        currency: result.currency,
        monthlyCeiling: result.monthlyCeiling,
        mainModel: result.mainModel,
        decisionModel: result.decisionModel,
        themeMode: result.themeMode,
        extensionPaired: result.extensionPaired,
        memoryMd: nextMemoryMd,
      };
      window.localStorage.setItem(
        ONBOARDING_STORAGE_KEY,
        JSON.stringify(prefs)
      );
    } catch {
      // Ignore storage write errors
    }

    // Option 1: Build ONLY the Space(s) the user selected in Onboarding — nothing mixed!
    const chosenTemplates: SpaceTemplateId[] =
      result.selectedSpaceTemplates.length > 0
        ? result.selectedSpaceTemplates
        : ["personal-finance"];
    const tailoredSpaces = chosenTemplates.map((tplId) =>
      createSpaceFromTemplate(tplId)
    );
    setSpaces(tailoredSpaces);
    setIdeas(buildIdeasForTemplates(chosenTemplates));
    setGoals(buildGoalsForTemplates(chosenTemplates, result.monthlyCeiling));

    setActiveTab("main-chat");
    setActiveSpaceId(null);
    setMessages((prev) => [buildWelcomeGreeting(result), ...prev]);
    setActivities((prev) => [
      {
        id: `act-onboard-${Date.now()}`,
        title: "Completed 60-second local setup",
        description: `${tailoredSpaces.map((s) => s.name).join(" + ")} · ${result.mainModel} · $${result.monthlyCeiling}/mo cap`,
        time: nowTimeLabel(),
        kind: "check",
      },
      ...prev,
    ]);
    setIsOnboardingOpen(false);
    showToast(
      `Ready with ${tailoredSpaces.map((s) => s.name).join(", ")}`
    );
  };

  const handleSkipOnboarding = () => {
    try {
      const existingRaw = window.localStorage.getItem(ONBOARDING_STORAGE_KEY);
      const existing = existingRaw
        ? (JSON.parse(existingRaw) as SavedOnboardingPrefs)
        : {};
      window.localStorage.setItem(
        ONBOARDING_STORAGE_KEY,
        JSON.stringify({ ...existing, completed: true })
      );
    } catch {
      // Ignore storage write errors
    }
    setIsOnboardingOpen(false);
  };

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
  const isSignupGateOpen =
    authChecked && ((REQUIRE_GOOGLE_AUTH && !authUser) || forceSignupView);

  useEffect(() => {
    if (isOnboardingOpen || isSignupGateOpen) return;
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
          disconnectVoice();
          setIsLiveControlActive(false);
          void fetch("/api/desktop/live", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "stop" }),
          }).catch(() => {});
          showToast("Emergency stop (Esc Esc) — Rico paused all active tasks");
        }
        lastEsc = now;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    isSearchOpen,
    isSettingsOpen,
    isCallModalOpen,
    isOnboardingOpen,
    isSignupGateOpen,
    disconnectVoice,
    showToast,
  ]);

  // Native Tauri v2 desktop events (system tray menu + global Ctrl+Space summon)
  useEffect(() => {
    if (!isTauriDesktopRuntime()) return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    void (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (disposed) return;

        const unSummon = await listen("rico://summon", () => {
          window.requestAnimationFrame(() => {
            const input = document.querySelector<HTMLTextAreaElement | HTMLInputElement>(
              "textarea:not([disabled]), input[type='text']:not([disabled])"
            );
            input?.focus();
          });
        });
        unlisteners.push(unSummon);

        const unLive = await listen("rico://tray-live-mode", () => {
          setActiveSpaceId(null);
          setActiveTab("main-chat");
          setIsLiveControlActive(true);
        });
        unlisteners.push(unLive);

        const unStop = await listen("rico://emergency-stop", () => {
          setIsTakenOver(true);
          setIsCallActive(false);
          disconnectVoice();
          setIsLiveControlActive(false);
          void fetch("/api/desktop/live", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "stop" }),
          }).catch(() => {});
          showToast("Emergency stop — Rico paused all active tasks");
        });
        unlisteners.push(unStop);
      } catch {
        // Ignore if running outside full Tauri event bridge
      }
    })();

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) {
        try {
          unlisten();
        } catch {
          // ignore cleanup errors
        }
      }
    };
  }, [disconnectVoice, showToast]);

  // Listen for commands sent from the Floating Top Rico Pill
  useEffect(() => {
    return subscribeOverlayCommand((cmd) => {
      if (cmd.action === "emergency_stop") {
        setIsTakenOver(true);
        setIsCallActive(false);
        disconnectVoice();
        setIsLiveControlActive(false);
        showToast("Stopped from Floating Rico Pill");
      } else if (cmd.action === "open_workspace") {
        setActiveTab("main-chat");
      }
    });
  }, [disconnectVoice, showToast]);

  const handleSelectTab = (tab: DesktopTabId) => {
    setActiveTab(tab);
    setActiveSpaceId(null);
    if (tab === "main-chat" && isLiveControlActive) {
      setIsLiveControlActive(false);
    }
  };

  const handleSelectSpace = (spaceId: string) => {
    setActiveSpaceId(spaceId);
  };

  const handleAddTemplateSpace = (templateId: SpaceTemplateId) => {
    const existing = spaces.find(
      (s) => s.templateId === templateId || s.id === templateId
    );
    if (existing) {
      setActiveSpaceId(existing.id);
      return;
    }
    const created = createSpaceFromTemplate(templateId);
    setSpaces((prev) => [...prev, created]);
    setActiveSpaceId(created.id);
    showToast(`Added ${created.name} space`);
  };

  const handleCreateCustomSpace = (
    name: string,
    theme: DesktopSpace["theme"]
  ) => {
    const created = createBlankCustomSpace(name, theme);
    setSpaces((prev) => [...prev, created]);
    setActiveSpaceId(created.id);
    showToast(`Created "${created.name}" space`);
  };

  const handleRenameSpace = (spaceId: string, newName: string) => {
    setSpaces((prev) =>
      prev.map((s) =>
        s.id === spaceId ? { ...s, name: newName, updatedAt: "Just now" } : s
      )
    );
    showToast(`Renamed space to "${newName}"`);
  };

  const handleDeleteSpace = (spaceId: string) => {
    const target = spaces.find((s) => s.id === spaceId);
    setSpaces((prev) => prev.filter((s) => s.id !== spaceId));
    if (activeSpaceId === spaceId) {
      setActiveSpaceId(null);
      setActiveTab("main-chat");
    }
    if (target) {
      showToast(`Removed "${target.name}" space`);
    }
  };

  const sendPromptToRico = async (
    promptText: string,
    opts?: {
      spaceName?: string;
      attachment?: ComposerAttachment;
      replyToSnippet?: string;
    }
  ) => {
    const cleanPrompt =
      promptText.trim() ||
      (opts?.attachment ? `Review attached file: ${opts.attachment.name}` : "");
    if (!cleanPrompt) return;

    const userMsg: DesktopChatMessage = {
      id: `msg-user-${Date.now()}`,
      sender: "user",
      kind: "text",
      content: cleanPrompt,
      attachment: opts?.attachment
        ? { name: opts.attachment.name, sizeLabel: opts.attachment.sizeLabel }
        : undefined,
      replyToSnippet: opts?.replyToSnippet,
    };

    const history = messages
      .filter((m) => m.kind === "text" && m.content)
      .slice(-8)
      .map((m) => ({
        role: m.sender,
        content: m.content || "",
      }));

    setMessages((prev) => [...prev, userMsg]);
    setIsThinking(true);

    try {
      const res = await fetch("/api/desktop/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: cleanPrompt,
          spaceName: opts?.spaceName,
          attachment: opts?.attachment,
          replyTo: opts?.replyToSnippet,
          history,
          settings: {
            activeSpaceRole: settings.activeSpaceRole,
            currency: settings.currency,
            monthlyCeiling: settings.monthlyCeiling,
            singleTxnLimit: settings.singleTxnLimit,
            mainModel: settings.mainModel,
            memoryMd: settings.memoryMd,
            soulMd: settings.soulMd,
          },
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        reply?: string;
        approval?: DesktopApprovalRequest | null;
        activity?: { title: string; description: string };
      };

      const replyText =
        data.reply ||
        "Got it — I'm checking your local MEMORY.md and workspace rules now. I'll pause before any payment or external submission.";

      setMessages((prev) => [
        ...prev,
        {
          id: `msg-rico-${Date.now() + 1}`,
          sender: "assistant",
          kind: "text",
          maxWidth: 465,
          content: replyText,
        },
      ]);

      if (data.approval) {
        setApproval(data.approval);
        setIsDrawerOpen(true);
        setActiveSegment("activity");
        showToast(`Approval required · ${data.approval.price}`);
      }

      if (data.activity) {
        setActivities((prev) => [
          {
            id: `act-${Date.now() + 2}`,
            title: data.activity?.title || "Rico responded",
            description: data.activity?.description || settings.activeSpaceRole,
            time: nowTimeLabel(),
            kind: data.approval ? "shield" : "check",
          },
          ...prev,
        ]);
      }
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `msg-rico-err-${Date.now() + 1}`,
          sender: "assistant",
          kind: "text",
          maxWidth: 460,
          content:
            "I couldn't reach the local chat engine just now — please try sending that again.",
        },
      ]);
    } finally {
      setIsThinking(false);
    }
  };

  const handleRunPromptInChat = (prompt: string) => {
    setActiveTab("main-chat");
    setActiveSpaceId(null);
    void sendPromptToRico(prompt);
  };

  const handleStartSpaceChat = (space: DesktopSpace, prompt?: string) => {
    setActiveTab("main-chat");
    setActiveSpaceId(null);
    if (!prompt) return;
    void sendPromptToRico(prompt, { spaceName: space.name });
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
        kind: "seats",
      },
      ...prev,
    ]);
    showToast(`Confirmed seats ${labels}`);
  };

  const handleSendMessage = (options?: {
    attachment?: ComposerAttachment;
    replyToSnippet?: string;
  }) => {
    const trimmed = composerValue.trim();
    if (!trimmed && !options?.attachment) return;
    setComposerValue("");
    void sendPromptToRico(trimmed, options);
  };

  const handleReactMessage = (messageId: string, emoji: string) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId
          ? { ...m, reaction: m.reaction === emoji ? undefined : emoji }
          : m
      )
    );
  };

  const handleCreateIdea = (input: { title: string; description: string }) => {
    setIdeas((prev) => [
      {
        id: `idea-${Date.now()}`,
        title: input.title,
        description: input.description,
        group: "favorites",
        impactLabel: "Saved idea",
        icon: "clipboard",
      },
      ...prev,
    ]);
    showToast("Saved idea for later");
  };

  const handleToggleSchedule = (id: string) => {
    setSchedules((prev) =>
      prev.map((job) =>
        job.id === id ? { ...job, enabled: !job.enabled } : job
      )
    );
  };

  const handleRunScheduleNow = (job: DesktopScheduleItem) => {
    const time = nowTimeLabel();
    setSchedules((prev) =>
      prev.map((item) =>
        item.id === job.id ? { ...item, lastRun: time } : item
      )
    );
    setActivities((prev) => [
      {
        id: `act-sched-${Date.now()}`,
        title: `Ran routine · ${job.title}`,
        description: `Executed locally (${job.cadence}) · No unexpected spikes`,
        time,
        kind: "check",
      },
      ...prev,
    ]);
    showToast(`Ran "${job.title}"`);
  };

  const handleCreateSchedule = (title: string, cadence: string) => {
    setSchedules((prev) => [
      {
        id: `sched-${Date.now()}`,
        title,
        cadence,
        enabled: true,
      },
      ...prev,
    ]);
    showToast(`Scheduled "${title}"`);
  };

  const handleDeleteSchedule = (id: string) => {
    setSchedules((prev) => prev.filter((item) => item.id !== id));
    showToast("Removed routine");
  };

  const handleAllowApproval = () => {
    setApproval((prev) => ({ ...prev, status: "allowed" }));
    setActivities((prev) => [
      {
        id: `act-${Date.now()}`,
        title: "Payment approved",
        description: `${approval.title} (${approval.price}) cleared via local guardrail`,
        time: nowTimeLabel(),
        kind: "shield",
      },
      ...prev,
    ]);
    showToast(`Approved ${approval.title} (${approval.price})`);
  };

  const handleDenyApproval = () => {
    setApproval((prev) => ({ ...prev, status: "denied" }));
    setActivities((prev) => [
      {
        id: `act-${Date.now()}`,
        title: "Payment denied",
        description: `${approval.title} cancelled before checkout submission`,
        time: nowTimeLabel(),
        kind: "shield",
      },
      ...prev,
    ]);
    showToast(`Denied ${approval.title} — no charge made`);
  };

  const handleCallButtonClick = () => {
    if (isCallActive) {
      liveVoice.disconnect();
      setIsCallActive(false);
      setActivities((cur) => [
        {
          id: `act-${Date.now()}`,
          title: "Ended voice session",
          description: "Microphone muted and Gemini Live 1 closed",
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
    void liveVoice.connect();
    setActivities((cur) => [
      {
        id: `act-${Date.now()}`,
        title: "Started Gemini Live 1 call",
        description: "Streaming mic + change-gated tab vision to gemini-live-1",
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
      setActiveTab("main-chat");
      setActiveSpaceId(null);
      setIsTakenOver(false);
      setActivities((cur) => [
        {
          id: `act-${Date.now()}`,
          title: "Started Live Control",
          description: "Fast Hands + Eyes active in real-time browser mode",
          time: nowTimeLabel(),
          kind: "control",
        },
        ...cur,
      ]);
    } else {
      void fetch("/api/desktop/live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop" }),
      }).catch(() => {});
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
    void sendPromptToRico(`Let's do this: ${idea.title}`);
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
    void sendPromptToRico(
      `Give me a quick status update and next step on my goal: ${goal.title} (${goal.progress}% — ${goal.subtitle})`
    );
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
    <div
      className={`relative w-screen h-screen bg-[#FFFFFF] text-[#111318] flex overflow-hidden font-['Inter',ui-sans-serif,system-ui,-apple-system,sans-serif] ${
        isDarkTheme ? "rico-desktop-dark" : ""
      }`}
    >
      {isSidebarOpen && (
        <DesktopLeftSidebar
          activeTab={activeTab}
          onSelectTab={handleSelectTab}
          spaces={spaces}
          activeSpaceId={activeSpaceId}
          onSelectSpace={handleSelectSpace}
          onOpenCreateSpaceModal={() => setIsCreateSpaceModalOpen(true)}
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
              canDelete={spaces.length > 1}
              onStartSpaceChat={handleStartSpaceChat}
              onOpenSpaceSettings={() => openSettingsAt("data-controls")}
              onRenameSpace={handleRenameSpace}
              onDeleteSpace={handleDeleteSpace}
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
              onOpenCreateSpaceModal={() => setIsCreateSpaceModalOpen(true)}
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
              onDismissIdea={(id) => {
                setIdeas((prev) => prev.filter((item) => item.id !== id));
                showToast("Idea dismissed");
              }}
              onRunInChat={handleRunIdeaInChat}
              onAddToGoals={(idea) => {
                handleAddIdeaToGoals(idea);
                showToast("Promoted idea to Goals");
              }}
              onCreateIdea={handleCreateIdea}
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

        if (isLiveControlActive) {
          return (
            <DesktopLiveControlView
              memoryMd={settings.memoryMd}
              isSidebarOpen={isSidebarOpen}
              onOpenSidebar={() => setIsSidebarOpen(true)}
              isDrawerOpen={isDrawerOpen}
              onOpenDrawer={() => setIsDrawerOpen(true)}
              isCallActive={isCallActive}
              voiceStatus={liveVoice.status}
              voiceMuted={liveVoice.isMuted}
              voiceSpeakReplies={liveVoice.speakReplies}
              voiceMicLevel={liveVoice.micLevel}
              voiceTranscripts={liveVoice.transcripts}
              onToggleCall={handleCallButtonClick}
              onToggleVoiceMute={liveVoice.toggleMute}
              onToggleVoiceSpeak={liveVoice.toggleSpeakReplies}
              onFrameUpdated={handleLiveFrameUpdated}
              onExitLiveControl={handleToggleLiveControl}
              onActivityLogged={(title, description, isSafety) => {
                setActivities((cur) => [
                  {
                    id: `act-live-${Date.now()}`,
                    title,
                    description,
                    time: nowTimeLabel(),
                    kind: isSafety ? "shield" : "control",
                  },
                  ...cur,
                ]);
              }}
              onNotify={showToast}
            />
          );
        }

        return (
          <DesktopMainChat
            messages={messages}
            isThinking={isThinking}
            composerValue={composerValue}
            onComposerChange={setComposerValue}
            onSendMessage={handleSendMessage}
            onReactMessage={handleReactMessage}
            selectedSeats={selectedSeats}
            onToggleSeat={handleToggleSeat}
            onConfirmSeats={handleConfirmSeats}
            isTakenOver={isTakenOver}
            onToggleTakeOver={() => {
              setIsTakenOver((prev) => {
                const next = !prev;
                showToast(
                  next
                    ? "You have control of the browser tab"
                    : "Handed browser tab back to Rico"
                );
                return next;
              });
            }}
            isSidebarOpen={isSidebarOpen}
            onOpenSidebar={() => setIsSidebarOpen(true)}
            isDrawerOpen={isDrawerOpen}
            onOpenDrawer={() => setIsDrawerOpen(true)}
            isCallActive={isCallActive}
            onToggleCall={handleCallButtonClick}
            isLiveControlActive={isLiveControlActive}
            onToggleLiveControl={handleToggleLiveControl}
            statusSubtext={statusSubtext}
            onNotify={showToast}
          />
        );
      })()}

      {isDrawerOpen && !(activeTab === "library" && activeSpaceId === null) && (
        <div className="fixed inset-y-0 right-0 z-40 flex h-full shrink-0 shadow-[0_0_40px_rgba(15,23,42,0.18)] min-[1180px]:static min-[1180px]:z-auto min-[1180px]:shadow-none">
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
            schedules={schedules}
            onToggleSchedule={handleToggleSchedule}
            onRunScheduleNow={handleRunScheduleNow}
            onCreateSchedule={handleCreateSchedule}
            onDeleteSchedule={handleDeleteSchedule}
            settings={settings}
            onUpdateSetting={handleUpdateSetting}
            authUser={authUser}
            onClose={() => setIsDrawerOpen(false)}
            onOpenSettingsSection={(sec) => openSettingsAt(sec)}
          />
        </div>
      )}

      {/* Voice Call Intro Modal */}
      <DesktopCallModal
        isOpen={isCallModalOpen}
        isDark={isDarkTheme}
        onStartCall={handleConfirmStartCall}
        onClose={() => setIsCallModalOpen(false)}
      />

      {/* Add / Create Space Template Modal (Option 1 — nothing mixed) */}
      <DesktopCreateSpaceModal
        isOpen={isCreateSpaceModalOpen}
        isDark={isDarkTheme}
        existingSpaces={spaces}
        onAddTemplateSpace={handleAddTemplateSpace}
        onCreateCustomSpace={handleCreateCustomSpace}
        onClose={() => setIsCreateSpaceModalOpen(false)}
      />

      {/* Deep Settings Modal (12 Pages) */}
      <DesktopSettingsModal
        isOpen={isSettingsOpen}
        activeSection={activeSettingsSection}
        onSelectSection={setActiveSettingsSection}
        state={settings}
        onChange={handleUpdateSetting}
        authUser={authUser}
        onSignOut={handleSignOut}
        onResetDefaults={() => {
          setSettings(INITIAL_SETTINGS);
          showToast("Restored default settings");
        }}
        onReplayOnboarding={() => {
          setIsSettingsOpen(false);
          setIsOnboardingOpen(true);
        }}
        onClose={() => setIsSettingsOpen(false)}
      />

      {/* Google-Only Sign-In Gate (Unlocks Partner Deals, Credits & User Record) */}
      {isSignupGateOpen && (
        <DesktopGoogleSignup
          isDark={isDarkTheme}
          onToggleTheme={() =>
            handleUpdateSetting("themeMode", isDarkTheme ? "light" : "dark")
          }
          authError={authError}
          onSignedIn={(user) => {
            setAuthUser(user);
            setAuthError(null);
            setForceSignupView(false);
            showToast(`Signed in as ${user.fullName || user.email}`);
          }}
        />
      )}

      {/* 60-Second First-Run Local Onboarding (After Google Sign-In) */}
      {!isSignupGateOpen && isOnboardingOpen && (
        <DesktopOnboardingFlow
          isOpen={isOnboardingOpen}
          initialSettings={settings}
          defaultUserName={authUser?.fullName || ""}
          onComplete={handleCompleteOnboarding}
          onSkip={handleSkipOnboarding}
        />
      )}

      {/* Quick Search Modal (⌘K) — Searches Spaces, Tabs, Goals, Ideas & Actions */}
      {isSearchOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[2px] flex items-start justify-center pt-[110px] px-4"
          onClick={() => setIsSearchOpen(false)}
        >
          <div
            className="w-full max-w-[500px] bg-white border border-[#E5E7EB] rounded-[16px] shadow-[0_20px_60px_rgba(0,0,0,0.16)] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-[16px] py-[12px] border-b border-[#ECEEF2] flex items-center justify-between gap-[10px]">
              <input
                type="text"
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search spaces, goals, ideas, or quick actions..."
                className="w-full bg-transparent text-[14px] text-[#111318] placeholder:text-[#8E95A2] focus:outline-none"
              />
              <span className="text-[11px] text-[#9CA3AF] shrink-0">ESC</span>
            </div>
            <div className="p-[8px] flex flex-col gap-[2px] max-h-[320px] overflow-y-auto rico-scroller">
              {(() => {
                const q = searchQuery.trim().toLowerCase();
                const items: Array<{
                  id: string;
                  group: string;
                  label: string;
                  onSelect: () => void;
                }> = [
                  ...spaces.map((s) => ({
                    id: `sp-${s.id}`,
                    group: "Space",
                    label: s.name,
                    onSelect: () => handleSelectSpace(s.id),
                  })),
                  {
                    id: "tab-chat",
                    group: "Tab",
                    label: "Main chat",
                    onSelect: () => handleSelectTab("main-chat"),
                  },
                  {
                    id: "tab-ideas",
                    group: "Tab",
                    label: "Ideas",
                    onSelect: () => handleSelectTab("ideas"),
                  },
                  {
                    id: "tab-goals",
                    group: "Tab",
                    label: "Goals",
                    onSelect: () => handleSelectTab("goals"),
                  },
                  {
                    id: "tab-library",
                    group: "Tab",
                    label: "Library (Credits, Investors & Playbooks)",
                    onSelect: () => handleSelectTab("library"),
                  },
                  ...goals.map((g) => ({
                    id: `gl-${g.id}`,
                    group: "Goal",
                    label: `${g.title} (${g.progress}%)`,
                    onSelect: () => handleSelectTab("goals"),
                  })),
                  ...ideas.slice(0, 6).map((i) => ({
                    id: `id-${i.id}`,
                    group: "Idea",
                    label: i.title,
                    onSelect: () => handleRunIdeaInChat(i),
                  })),
                  {
                    id: "act-live",
                    group: "Action",
                    label: isLiveControlActive
                      ? "Stop Live Control"
                      : "Start Live Control",
                    onSelect: handleToggleLiveControl,
                  },
                  {
                    id: "act-call",
                    group: "Action",
                    label: isCallActive ? "End Voice Call" : "Start Voice Call",
                    onSelect: handleCallButtonClick,
                  },
                  {
                    id: "act-settings",
                    group: "Action",
                    label: "Open Settings",
                    onSelect: () => openSettingsAt("general"),
                  },
                  {
                    id: "act-setup",
                    group: "Action",
                    label: "Run 60-Second Setup Wizard",
                    onSelect: () => setIsOnboardingOpen(true),
                  },
                ];

                const filtered = items.filter(
                  (it) =>
                    !q ||
                    it.label.toLowerCase().includes(q) ||
                    it.group.toLowerCase().includes(q)
                );

                if (filtered.length === 0) {
                  return (
                    <div className="px-[10px] py-[18px] text-center text-[13px] text-[#6B7280]">
                      No matches for &ldquo;{searchQuery}&rdquo;
                    </div>
                  );
                }

                return filtered.slice(0, 12).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      item.onSelect();
                      setIsSearchOpen(false);
                      setSearchQuery("");
                    }}
                    className="w-full px-[10px] py-[8px] rounded-[9px] text-left flex items-center justify-between gap-[10px] hover:bg-[#F3F4F6] transition-colors cursor-pointer"
                  >
                    <span className="text-[13.5px] font-medium text-[#2D333D] truncate">
                      {item.label}
                    </span>
                    <span className="text-[11px] font-medium text-[#8E95A2] shrink-0">
                      {item.group}
                    </span>
                  </button>
                ));
              })()}
            </div>
          </div>
        </div>
      )}

      {/* Subtle Bottom Toast Notification */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-[22px] left-1/2 -translate-x-1/2 z-[60] px-[16px] py-[9px] rounded-full bg-[#111318] text-white text-[12.5px] font-medium shadow-[0_12px_32px_rgba(15,23,42,0.22)] pointer-events-none"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
