"use client";

import React, { useMemo, useState } from "react";
import Image from "next/image";
import {
  ArrowLeft,
  ArrowRight,
  Briefcase,
  CalendarDays,
  Check,
  Cpu,
  Eye,
  EyeOff,
  Globe,
  GraduationCap,
  HardDrive,
  KeyRound,
  Lock,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Sun,
  Wallet,
} from "lucide-react";
import {
  ConnectorBrandIcon,
  LiveControlIcon,
  TelegramGlyph,
  WhatsAppGlyph,
} from "./BrandIcons";
import { SPACE_TEMPLATES } from "./spaceTemplates";
import {
  isTauriDesktopRuntime,
  probeExtensionBridge,
  storeSecretInLocalVault,
} from "./vaultClient";
import type {
  DesktopSettingsState,
  SettingsThemeMode,
  VaultEntry,
} from "./settings/types";
import type { SpaceTemplateId } from "./types";

export interface OnboardingResult {
  userName: string;
  activeSpaceRole: DesktopSettingsState["activeSpaceRole"];
  selectedSpaceTemplates: SpaceTemplateId[];
  currency: string;
  countryRegion: string;
  monthlyCeiling: number;
  mainModel: string;
  decisionModel: string;
  themeMode: SettingsThemeMode;
  extensionPaired: boolean;
  connectedAppIds: string[];
  whatsappConnected: boolean;
  telegramEnabled: boolean;
  addedVaultEntry?: VaultEntry;
  storedInOsKeystore?: boolean;
}

interface DesktopOnboardingFlowProps {
  isOpen: boolean;
  initialSettings: DesktopSettingsState;
  defaultUserName?: string;
  onComplete: (result: OnboardingResult) => void;
  onSkip: () => void;
}

type StepIndex = 0 | 1 | 2 | 3;

const WELCOME_ROWS = [
  {
    icon: Sparkles,
    title: "Hand off real financial work",
    description:
      "Claim startup credits, watch recurring bills, compare prices, and fill browser portals in Chrome or RICO-Browser.",
  },
  {
    icon: HardDrive,
    title: "Runs privately on your PC",
    description:
      "Your SQLite ledger, MEMORY.md, and OS Keychain vault stay strictly on your device — zero cloud account or server fees.",
  },
  {
    icon: ShieldCheck,
    title: "You're always in control",
    description:
      "Every payment, message, and submission pauses for 1-tap approval. Move your mouse to take over anytime, or double-tap Esc to stop.",
  },
] as const;

function OnboardingSpaceIcon({
  icon,
  color,
}: {
  icon: "briefcase" | "wallet" | "graduation-cap" | "calendar-days" | "shopping-bag";
  color: string;
}) {
  const props = {
    className: "w-[17px] h-[17px]",
    style: { color },
    strokeWidth: 1.8,
  };
  switch (icon) {
    case "briefcase":
      return <Briefcase {...props} />;
    case "wallet":
      return <Wallet {...props} />;
    case "graduation-cap":
      return <GraduationCap {...props} />;
    case "calendar-days":
    default:
      return <CalendarDays {...props} />;
  }
}

const MODEL_OPTIONS = [
  {
    id: "Gemini 4 Hydrogen (Free Tier)",
    label: "Gemini 4 Hydrogen",
    badge: "Free Tier",
    subtitle: "Fast, smart Google AI Studio key",
    needsKey: true,
    vaultAlias: "gemini_key",
    domain: "generativelanguage.googleapis.com",
    placeholder: "AIzaSy...",
  },
  {
    id: "Ollama Local (Llama 3.3)",
    label: "Ollama / LM Studio",
    badge: "100% Offline",
    subtitle: "Free local model · zero API key",
    needsKey: false,
    vaultAlias: "",
    domain: "127.0.0.1:11434",
    placeholder: "",
  },
  {
    id: "DeepSeek V3",
    label: "DeepSeek V3",
    badge: "Low Cost",
    subtitle: "Strong reasoning & FinOps math",
    needsKey: true,
    vaultAlias: "deepseek_key",
    domain: "api.deepseek.com",
    placeholder: "sk-...",
  },
  {
    id: "Claude Sonnet",
    label: "Claude Sonnet",
    badge: "BYOK",
    subtitle: "Anthropic API key in OS vault",
    needsKey: true,
    vaultAlias: "anthropic_key",
    domain: "api.anthropic.com",
    placeholder: "sk-ant-...",
  },
  {
    id: "OpenAI GPT-4o",
    label: "OpenAI GPT-4o",
    badge: "BYOK",
    subtitle: "OpenAI API key in OS vault",
    needsKey: true,
    vaultAlias: "openai_key",
    domain: "api.openai.com",
    placeholder: "sk-proj-...",
  },
  {
    id: "OpenRouter (Multi-Model)",
    label: "OpenRouter",
    badge: "BYOK",
    subtitle: "One key for 100+ cloud models",
    needsKey: true,
    vaultAlias: "openrouter_key",
    domain: "openrouter.ai",
    placeholder: "sk-or-...",
  },
] as const;

const QUICK_CONNECTORS = [
  { id: "gmail", name: "Gmail", hint: "Draft & Ask" },
  { id: "gcal", name: "Calendar", hint: "Read-Only" },
  { id: "stripe", name: "Stripe", hint: "Read-Only" },
  { id: "aws", name: "AWS Billing", hint: "Read-Only" },
  { id: "whatsapp", name: "WhatsApp", hint: "Phone control" },
  { id: "telegram", name: "Telegram", hint: "Phone control" },
] as const;

const CURRENCIES = [
  "USD ($)",
  "PKR (Rs)",
  "EUR (€)",
  "GBP (£)",
  "AED (د.إ)",
  "CAD ($)",
];

const CEILING_PRESETS = [100, 300, 500, 1500];

export function DesktopOnboardingFlow({
  isOpen,
  initialSettings,
  defaultUserName = "",
  onComplete,
  onSkip,
}: DesktopOnboardingFlowProps) {
  const [step, setStep] = useState<StepIndex>(0);
  const [themeMode, setThemeMode] = useState<SettingsThemeMode>(
    initialSettings.themeMode
  );

  // Step 2: Multi-Select Spaces & MEMORY.md starter (nothing mixed — only what you pick)
  const [selectedSpaceTemplates, setSelectedSpaceTemplates] = useState<
    SpaceTemplateId[]
  >(["personal-finance"]);
  const [userName, setUserName] = useState(defaultUserName);
  const [currency, setCurrency] = useState(initialSettings.currency);
  const [countryRegion, setCountryRegion] = useState(
    "Pakistan / Global USD SaaS"
  );
  const [monthlyCeiling, setMonthlyCeiling] = useState(300);

  const primaryRole: DesktopSettingsState["activeSpaceRole"] =
    selectedSpaceTemplates.includes("company-cfo")
      ? "Company CFO"
      : selectedSpaceTemplates.includes("student-hub")
        ? "Student"
        : "Personal Finance";

  // Step 3: AI Brain & Agent-Blind Vault
  const [mainModel, setMainModel] = useState(initialSettings.mainModel);
  const [decisionModel, setDecisionModel] = useState(
    initialSettings.decisionModel
  );
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [vaultStatus, setVaultStatus] = useState<{
    alias: string;
    tokenRef: string;
    storedInOsKeystore: boolean;
  } | null>(null);
  const [isSavingVault, setIsSavingVault] = useState(false);

  // Step 4: Browser Extension & 1-Click Apps
  const [extensionStatus, setExtensionStatus] = useState<
    "idle" | "checking" | "paired" | "builtin"
  >("idle");
  const [selectedApps, setSelectedApps] = useState<string[]>([
    "gmail",
    "gcal",
    "whatsapp",
  ]);

  const isDark = themeMode === "dark";
  const selectedModelMeta = useMemo(
    () =>
      MODEL_OPTIONS.find((m) => m.id === mainModel) ?? MODEL_OPTIONS[0],
    [mainModel]
  );

  if (!isOpen) return null;

  const handleToggleSpaceTemplate = (
    templateId: SpaceTemplateId,
    defaultCeiling: number
  ) => {
    setSelectedSpaceTemplates((prev) => {
      if (prev.includes(templateId)) {
        // Keep at least 1 selected space so sidebar is never empty
        if (prev.length === 1) return prev;
        return prev.filter((id) => id !== templateId);
      }
      setMonthlyCeiling(defaultCeiling);
      return [...prev, templateId];
    });
  };

  const handleStoreKeyAndAdvance = async () => {
    if (selectedModelMeta.needsKey && apiKeyInput.trim().length > 0) {
      setIsSavingVault(true);
      const result = await storeSecretInLocalVault(
        selectedModelMeta.vaultAlias,
        apiKeyInput.trim()
      );
      setVaultStatus(result);
      // Immediately clear plaintext from React memory once vaulted
      setApiKeyInput("");
      setShowKey(false);
      setIsSavingVault(false);
    }
    setStep(3);
  };

  const handleCheckExtension = async () => {
    setExtensionStatus("checking");
    const reachable = await probeExtensionBridge();
    setExtensionStatus(reachable ? "paired" : "builtin");
  };

  const toggleApp = (id: string) => {
    setSelectedApps((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleFinish = () => {
    const addedVaultEntry: VaultEntry | undefined = vaultStatus
      ? {
          id: `vault-onboard-${Date.now()}`,
          alias: vaultStatus.alias,
          category: "API Key",
          domain: selectedModelMeta.domain,
          addedAt: "Just now",
        }
      : undefined;

    onComplete({
      userName: userName.trim(),
      activeSpaceRole: primaryRole,
      selectedSpaceTemplates,
      currency,
      countryRegion: countryRegion.trim() || "Global USD SaaS",
      monthlyCeiling: Number.isFinite(monthlyCeiling) && monthlyCeiling > 0 ? monthlyCeiling : 500,
      mainModel,
      decisionModel,
      themeMode,
      extensionPaired: extensionStatus === "paired",
      connectedAppIds: selectedApps.filter(
        (id) => id !== "whatsapp" && id !== "telegram"
      ),
      whatsappConnected: selectedApps.includes("whatsapp"),
      telegramEnabled: selectedApps.includes("telegram"),
      addedVaultEntry,
      storedInOsKeystore: vaultStatus?.storedInOsKeystore,
    });
  };

  const surface = isDark
    ? "bg-[#191A1D] text-white"
    : "bg-[#F8F9FB] text-[#111318]";
  const cardBg = isDark
    ? "bg-[#232426] border-[#34363A] shadow-[0_24px_68px_rgba(0,0,0,0.52)]"
    : "bg-[#FFFFFF] border-[#E6E8EE] shadow-[0_24px_68px_rgba(15,23,42,0.08)]";
  const subtleBox = isDark
    ? "bg-[#2C2E32] border-[#3A3D42]"
    : "bg-[#F8F9FA] border-[#EAECEF]";
  const mutedText = isDark ? "text-[#9A9EA6]" : "text-[#6B7280]";
  const inputCls = isDark
    ? "bg-[#1D1E21] border-[#3E4147] text-white placeholder:text-[#6E737D] focus:border-[#0082FB]"
    : "bg-white border-[#E2E5EC] text-[#111318] placeholder:text-[#9CA3AF] focus:border-[#0082FB]";

  const stepLabels = ["Welcome", "Profile", "AI Brain", "Browser"];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Rico 60-second local setup"
      className={`fixed inset-0 z-50 flex flex-col justify-between overflow-y-auto px-[20px] py-[20px] transition-colors font-['Inter',ui-sans-serif,system-ui,-apple-system,sans-serif] ${surface}`}
    >
      {/* Top Bar: Minimal brand wordmark + step dots + theme & skip */}
      <header className="w-full max-w-[960px] mx-auto flex items-center justify-between gap-[12px] shrink-0">
        <div className="flex items-center gap-[8px]">
          <Image
            src="/brand-rico-mark-transparent.png"
            alt="Rico logo"
            width={22}
            height={22}
            unoptimized
            className="w-[22px] h-[22px] object-contain"
          />
          <span className="text-[16px] font-bold tracking-[-0.4px]">Rico</span>
          <span
            className={`ml-[4px] hidden sm:inline-flex items-center gap-[5px] px-[9px] py-[3px] rounded-full text-[11px] font-medium border ${
              isDark
                ? "bg-[#232426] border-[#34363A] text-[#9A9EA6]"
                : "bg-white border-[#E5E7EB] text-[#6B7280]"
            }`}
          >
            <span className="w-[5.5px] h-[5.5px] rounded-full bg-[#16A34A]" />
            Local-Only · $0 Cloud
          </span>
        </div>

        {/* Calm Step Indicator */}
        <nav
          aria-label="Onboarding progress"
          className="flex items-center gap-[6px]"
        >
          {stepLabels.map((label, idx) => {
            const s = idx as StepIndex;
            const isCurrent = step === s;
            const isDone = step > s;
            return (
              <button
                key={label}
                type="button"
                onClick={() => {
                  if (s <= step) setStep(s);
                }}
                disabled={s > step}
                aria-label={`Step ${idx + 1}: ${label}`}
                className={`h-[6px] rounded-full transition-all ${
                  isCurrent
                    ? "w-[26px] bg-[#0082FB]"
                    : isDone
                      ? "w-[10px] bg-[#0082FB]/45 hover:bg-[#0082FB]/70 cursor-pointer"
                      : isDark
                        ? "w-[8px] bg-[#3A3D42]"
                        : "w-[8px] bg-[#D8DCE3]"
                }`}
              />
            );
          })}
        </nav>

        {/* Right Controls: Theme switch + Skip */}
        <div className="flex items-center gap-[8px]">
          <button
            type="button"
            onClick={() => setThemeMode(isDark ? "light" : "dark")}
            aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
            className={`w-[32px] h-[32px] rounded-full border flex items-center justify-center transition-colors ${
              isDark
                ? "bg-[#232426] border-[#34363A] text-[#D1D5DB] hover:bg-[#2E3035]"
                : "bg-white border-[#E5E7EB] text-[#4B5563] hover:bg-[#F3F4F6]"
            }`}
          >
            {isDark ? (
              <Sun className="w-[14px] h-[14px]" strokeWidth={1.8} />
            ) : (
              <Moon className="w-[14px] h-[14px]" strokeWidth={1.8} />
            )}
          </button>
          <button
            type="button"
            onClick={onSkip}
            className={`h-[32px] px-[12px] rounded-full text-[12.5px] font-medium transition-colors ${
              isDark
                ? "text-[#9A9EA6] hover:text-white hover:bg-[#232426]"
                : "text-[#6B7280] hover:text-[#111318] hover:bg-[#ECEEF2]"
            }`}
          >
            Skip setup
          </button>
        </div>
      </header>

      {/* Center Card — Muse-Style Calm Centered Canvas */}
      <main className="w-full flex-1 flex items-center justify-center py-[24px]">
        <div
          className={`w-full max-w-[520px] rounded-[26px] border px-[28px] sm:px-[34px] pt-[34px] pb-[28px] transition-colors ${cardBg}`}
        >
          {/* ==============================================================
              STEP 0: MUSE-STYLE WELCOME & TRUST INTRO (ZERO LOGIN WALL)
             ============================================================== */}
          {step === 0 && (
            <div className="flex flex-col items-center">
              <div
                className={`w-[72px] h-[72px] rounded-full p-[9px] flex items-center justify-center border ${
                  isDark
                    ? "bg-gradient-to-b from-[#2E3035] to-[#1F2024] border-[#3B3E44]"
                    : "bg-gradient-to-b from-[#F8F9FB] to-[#EBEEF3] border-[#ECEEF2]"
                }`}
              >
                <Image
                  src="/brand-rico-mark-transparent.png"
                  alt="Rico mark"
                  width={54}
                  height={54}
                  unoptimized
                  className="w-full h-full object-contain drop-shadow-[0_3px_6px_rgba(15,23,42,0.14)]"
                />
              </div>

              <h1 className="mt-[18px] text-[24px] font-bold tracking-[-0.5px] text-center leading-[1.2]">
                Get started with Rico
              </h1>
              <p
                className={`mt-[7px] text-[14px] text-center max-w-[380px] leading-[1.5] ${mutedText}`}
              >
                Your local-first AI CFO &amp; browser co-pilot. Ready in 60
                seconds — no account or cloud login needed.
              </p>

              {/* 3 Calm Muse-Style Feature Rows */}
              <div className="mt-[28px] w-full flex flex-col gap-[19px] px-[2px]">
                {WELCOME_ROWS.map((row) => {
                  const Icon = row.icon;
                  return (
                    <div
                      key={row.title}
                      className="flex items-start gap-[15px]"
                    >
                      <div
                        className={`w-[34px] h-[34px] rounded-[10px] border flex items-center justify-center shrink-0 mt-[1px] ${subtleBox}`}
                      >
                        <Icon
                          className={`w-[17px] h-[17px] ${
                            isDark ? "text-[#E5E7EB]" : "text-[#111318]"
                          }`}
                          strokeWidth={1.7}
                        />
                      </div>
                      <div className="flex flex-col gap-[3px]">
                        <span className="text-[14.5px] font-semibold leading-[1.3]">
                          {row.title}
                        </span>
                        <span
                          className={`text-[13px] leading-[1.48] ${mutedText}`}
                        >
                          {row.description}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="mt-[30px] w-full flex flex-col items-center gap-[10px]">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="w-full h-[46px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-white text-[14.5px] font-semibold flex items-center justify-center gap-[7px] transition-colors cursor-pointer"
                >
                  Continue
                  <ArrowRight className="w-[16px] h-[16px]" strokeWidth={2} />
                </button>
                <span className={`text-[12px] text-center ${mutedText}`}>
                  Boots straight into local SQLite · Editable MEMORY.md &amp;
                  SOUL.md
                </span>
              </div>
            </div>
          )}

          {/* ==============================================================
              STEP 1: MAKE RICO YOURS (SPACE ROLE + MEMORY.MD STARTER)
             ============================================================== */}
          {step === 1 && (
            <div className="flex flex-col">
              <div className="flex flex-col items-center text-center">
                <span className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#0082FB]">
                  Step 2 of 4 · Choose Your Spaces
                </span>
                <h2 className="mt-[6px] text-[22px] font-bold tracking-[-0.45px] leading-[1.2]">
                  What will you use Rico for?
                </h2>
                <p className={`mt-[6px] text-[13.5px] leading-[1.45] ${mutedText}`}>
                  Pick 1 or more Spaces. Only what you choose appears in your
                  sidebar — nothing gets mixed.
                </p>
              </div>

              {/* Multi-Select Space Pack Cards */}
              <div className="mt-[20px] grid grid-cols-1 sm:grid-cols-2 gap-[8px]">
                {SPACE_TEMPLATES.map((tpl) => {
                  const active = selectedSpaceTemplates.includes(tpl.id);
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() =>
                        handleToggleSpaceTemplate(tpl.id, tpl.defaultCeiling)
                      }
                      className={`w-full text-left rounded-[14px] border px-[12px] py-[11px] flex flex-col gap-[7px] transition-all cursor-pointer ${
                        active
                          ? isDark
                            ? "bg-[#263244] border-[#0082FB] ring-1 ring-[#0082FB]/40"
                            : "bg-[#F4F9FF] border-[#0082FB] ring-1 ring-[#0082FB]/20"
                          : isDark
                            ? "bg-[#2C2E32] border-[#3A3D42] hover:border-[#4F535B]"
                            : "bg-[#F8F9FA] border-[#EAECEF] hover:border-[#D2D6DF]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-[8px]">
                        <div
                          className={`w-[32px] h-[32px] rounded-[9px] flex items-center justify-center shrink-0 border ${
                            isDark
                              ? "bg-[#232426] border-[#3A3D42]"
                              : "bg-white border-[#E5E7EB]"
                          }`}
                        >
                          <OnboardingSpaceIcon
                            icon={tpl.icon}
                            color={tpl.iconColor}
                          />
                        </div>
                        <div
                          className={`w-[18px] h-[18px] rounded-[5px] border flex items-center justify-center shrink-0 ${
                            active
                              ? "bg-[#0082FB] border-[#0082FB] text-white"
                              : isDark
                                ? "border-[#52565E]"
                                : "border-[#CBD2DC]"
                          }`}
                        >
                          {active && (
                            <Check className="w-[11px] h-[11px]" strokeWidth={3} />
                          )}
                        </div>
                      </div>
                      <div className="flex flex-col gap-[2px]">
                        <span className="text-[13.5px] font-semibold leading-snug">
                          {tpl.name}
                        </span>
                        <p
                          className={`text-[11.5px] leading-[1.35] ${mutedText}`}
                        >
                          {tpl.shortDesc}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>

              <span className={`mt-[8px] text-[11.5px] text-center ${mutedText}`}>
                {selectedSpaceTemplates.length} Space
                {selectedSpaceTemplates.length === 1 ? "" : "s"} selected · Add
                or remove Spaces anytime from your sidebar
              </span>

              {/* Compact Starter Profile Fields */}
              <div
                className={`mt-[14px] rounded-[14px] border p-[14px] flex flex-col gap-[12px] ${subtleBox}`}
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-[10px]">
                  <label className="flex flex-col gap-[5px]">
                    <span className={`text-[12px] font-medium ${mutedText}`}>
                      Your name or company
                    </span>
                    <input
                      type="text"
                      value={userName}
                      onChange={(e) => setUserName(e.target.value)}
                      placeholder={
                        primaryRole === "Company CFO"
                          ? "e.g. Abrar · PayKord"
                          : "e.g. Abrar"
                      }
                      className={`h-[36px] rounded-[10px] border px-[11px] text-[13px] focus:outline-none transition-colors ${inputCls}`}
                    />
                  </label>
                  <label className="flex flex-col gap-[5px]">
                    <span className={`text-[12px] font-medium ${mutedText}`}>
                      Primary currency
                    </span>
                    <select
                      aria-label="Primary currency"
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value)}
                      className={`h-[36px] rounded-[10px] border px-[10px] text-[13px] focus:outline-none transition-colors ${inputCls}`}
                    >
                      {CURRENCIES.map((cur) => (
                        <option key={cur} value={cur}>
                          {cur}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-[10px]">
                  <label className="flex flex-col gap-[5px]">
                    <span className={`text-[12px] font-medium ${mutedText}`}>
                      Country / tax region
                    </span>
                    <input
                      type="text"
                      value={countryRegion}
                      onChange={(e) => setCountryRegion(e.target.value)}
                      placeholder="e.g. Pakistan / Global USD"
                      className={`h-[36px] rounded-[10px] border px-[11px] text-[13px] focus:outline-none transition-colors ${inputCls}`}
                    />
                  </label>

                  <div className="flex flex-col gap-[5px]">
                    <span className={`text-[12px] font-medium ${mutedText}`}>
                      Monthly spend guardrail
                    </span>
                    <div className="flex items-center gap-[5px]">
                      {CEILING_PRESETS.map((amt) => {
                        const selected = monthlyCeiling === amt;
                        return (
                          <button
                            key={amt}
                            type="button"
                            onClick={() => setMonthlyCeiling(amt)}
                            className={`flex-1 h-[36px] rounded-[9px] text-[12px] font-semibold border transition-colors cursor-pointer ${
                              selected
                                ? "bg-[#0082FB] border-[#0082FB] text-white"
                                : isDark
                                  ? "bg-[#1D1E21] border-[#3E4147] text-[#D1D5DB] hover:border-[#565A62]"
                                  : "bg-white border-[#E2E5EC] text-[#374151] hover:border-[#CBD2DC]"
                            }`}
                          >
                            ${amt}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              {/* Footer Actions */}
              <div className="mt-[22px] flex items-center gap-[10px]">
                <button
                  type="button"
                  onClick={() => setStep(0)}
                  className={`h-[44px] px-[16px] rounded-full border text-[13.5px] font-semibold flex items-center gap-[6px] transition-colors cursor-pointer ${
                    isDark
                      ? "border-[#3A3D42] text-[#D1D5DB] hover:bg-[#2C2E32]"
                      : "border-[#E5E7EB] text-[#374151] hover:bg-[#F3F4F6]"
                  }`}
                >
                  <ArrowLeft className="w-[15px] h-[15px]" strokeWidth={2} />
                  Back
                </button>
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="flex-1 h-[44px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-white text-[14px] font-semibold flex items-center justify-center gap-[7px] transition-colors cursor-pointer"
                >
                  Continue
                  <ArrowRight className="w-[15px] h-[15px]" strokeWidth={2} />
                </button>
              </div>
            </div>
          )}

          {/* ==============================================================
              STEP 2: PICK YOUR AI BRAIN (BYOK OS VAULT OR LOCAL OLLAMA)
             ============================================================== */}
          {step === 2 && (
            <div className="flex flex-col">
              <div className="flex flex-col items-center text-center">
                <span className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#0082FB]">
                  Step 3 of 4 · Bring Your Own Brain
                </span>
                <h2 className="mt-[6px] text-[22px] font-bold tracking-[-0.45px] leading-[1.2]">
                  Pick your AI provider
                </h2>
                <p className={`mt-[6px] text-[13.5px] leading-[1.45] ${mutedText}`}>
                  Use a free Gemini key, any BYOK provider, or run 100% offline
                  with Ollama.
                </p>
              </div>

              {/* 2-Column Model Cards */}
              <div className="mt-[20px] grid grid-cols-1 sm:grid-cols-2 gap-[8px]">
                {MODEL_OPTIONS.map((model) => {
                  const active = mainModel === model.id;
                  return (
                    <button
                      key={model.id}
                      type="button"
                      onClick={() => {
                        setMainModel(model.id);
                        setApiKeyInput("");
                      }}
                      className={`text-left rounded-[13px] border px-[12px] py-[10px] flex flex-col gap-[3px] transition-all cursor-pointer ${
                        active
                          ? isDark
                            ? "bg-[#263244] border-[#0082FB] ring-1 ring-[#0082FB]/40"
                            : "bg-[#F4F9FF] border-[#0082FB] ring-1 ring-[#0082FB]/20"
                          : isDark
                            ? "bg-[#2C2E32] border-[#3A3D42] hover:border-[#4F535B]"
                            : "bg-[#F8F9FA] border-[#EAECEF] hover:border-[#D2D6DF]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-[6px]">
                        <span className="text-[13.5px] font-semibold truncate">
                          {model.label}
                        </span>
                        <span
                          className={`text-[10.5px] font-semibold px-[7px] py-[1px] rounded-full shrink-0 ${
                            active
                              ? "bg-[#0082FB] text-white"
                              : isDark
                                ? "bg-[#1F2024] text-[#A1A6AF]"
                                : "bg-white text-[#4B5563] border border-[#E5E7EB]"
                          }`}
                        >
                          {model.badge}
                        </span>
                      </div>
                      <span className={`text-[12px] leading-[1.35] ${mutedText}`}>
                        {model.subtitle}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Conditional Agent-Blind Vault Input OR Offline Ollama Box */}
              <div
                className={`mt-[14px] rounded-[14px] border p-[14px] flex flex-col gap-[10px] ${subtleBox}`}
              >
                {selectedModelMeta.needsKey ? (
                  <>
                    <div className="flex items-center justify-between gap-[8px]">
                      <div className="flex items-center gap-[7px]">
                        <KeyRound
                          className="w-[14px] h-[14px] text-[#0082FB]"
                          strokeWidth={1.9}
                        />
                        <span className="text-[13px] font-semibold">
                          Agent-Blind Local Vault
                        </span>
                      </div>
                      <span
                        className={`text-[11px] font-mono px-[7px] py-[2px] rounded-[6px] border ${
                          isDark
                            ? "bg-[#1D1E21] border-[#3A3D42] text-[#93C5FD]"
                            : "bg-white border-[#E2E5EC] text-[#2563EB]"
                        }`}
                      >
                        {`{{vault:${selectedModelMeta.vaultAlias}}}`}
                      </span>
                    </div>

                    <div className="relative flex items-center">
                      <input
                        type={showKey ? "text" : "password"}
                        value={apiKeyInput}
                        onChange={(e) => setApiKeyInput(e.target.value)}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={`Paste ${selectedModelMeta.label} API key (${selectedModelMeta.placeholder})`}
                        className={`w-full h-[38px] rounded-[10px] border pl-[11px] pr-[38px] text-[13px] font-mono focus:outline-none transition-colors ${inputCls}`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowKey((prev) => !prev)}
                        aria-label={showKey ? "Hide API key" : "Show API key"}
                        className={`absolute right-[10px] p-[4px] rounded-md ${mutedText} hover:opacity-80`}
                      >
                        {showKey ? (
                          <EyeOff className="w-[15px] h-[15px]" strokeWidth={1.8} />
                        ) : (
                          <Eye className="w-[15px] h-[15px]" strokeWidth={1.8} />
                        )}
                      </button>
                    </div>

                    <div className="flex items-start gap-[6px]">
                      <Lock
                        className={`w-[12.5px] h-[12.5px] shrink-0 mt-[2px] ${mutedText}`}
                        strokeWidth={1.8}
                      />
                      <p className={`text-[11.5px] leading-[1.4] ${mutedText}`}>
                        {isTauriDesktopRuntime()
                          ? "Saved directly to your OS Keychain (Windows Credential Manager / Linux Secret Service). The AI agent only sees the opaque alias."
                          : "In desktop mode, stored strictly in your OS Keychain. Never written to SQLite, MEMORY.md, or browser storage."}
                      </p>
                    </div>
                  </>
                ) : (
                  <div className="flex items-start gap-[11px]">
                    <div
                      className={`w-[34px] h-[34px] rounded-[9px] border flex items-center justify-center shrink-0 ${
                        isDark
                          ? "bg-[#232426] border-[#3A3D42]"
                          : "bg-white border-[#E5E7EB]"
                      }`}
                    >
                      <Cpu
                        className="w-[16px] h-[16px] text-[#16A34A]"
                        strokeWidth={1.8}
                      />
                    </div>
                    <div className="flex flex-col gap-[3px]">
                      <span className="text-[13px] font-semibold">
                        100% Offline Mode · Zero API Key Needed
                      </span>
                      <span className={`text-[12px] leading-[1.4] ${mutedText}`}>
                        Rico connects directly to your local Ollama / LM Studio
                        server at{" "}
                        <code className="font-mono">127.0.0.1:11434</code>.
                      </span>
                    </div>
                  </div>
                )}

                {/* Fast Hands Decision Layer Picker */}
                <div
                  className={`pt-[10px] border-t flex items-center justify-between gap-[10px] ${
                    isDark ? "border-[#3A3D42]" : "border-[#E6E8ED]"
                  }`}
                >
                  <div className="flex flex-col">
                    <span className="text-[12.5px] font-medium">
                      Fast Hands (Browser Speed Layer)
                    </span>
                    <span className={`text-[11.5px] ${mutedText}`}>
                      Instant DOM &amp; wall detection (~150 ms)
                    </span>
                  </div>
                  <select
                    aria-label="Fast decision model"
                    value={decisionModel}
                    onChange={(e) => setDecisionModel(e.target.value)}
                    className={`h-[32px] rounded-[9px] border px-[9px] text-[12px] font-medium focus:outline-none ${inputCls}`}
                  >
                    <option value="Local GGUF (1.5B Ollama)">
                      Local GGUF (1.5B)
                    </option>
                    <option value="Offline Heuristics (0 ms)">
                      Offline Heuristics (0 ms)
                    </option>
                    <option value="gemini-decision-1">gemini-decision-1</option>
                  </select>
                </div>
              </div>

              {/* Footer Actions */}
              <div className="mt-[20px] flex flex-col gap-[8px]">
                <div className="flex items-center gap-[10px]">
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className={`h-[44px] px-[16px] rounded-full border text-[13.5px] font-semibold flex items-center gap-[6px] transition-colors cursor-pointer ${
                      isDark
                        ? "border-[#3A3D42] text-[#D1D5DB] hover:bg-[#2C2E32]"
                        : "border-[#E5E7EB] text-[#374151] hover:bg-[#F3F4F6]"
                    }`}
                  >
                    <ArrowLeft className="w-[15px] h-[15px]" strokeWidth={2} />
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={isSavingVault}
                    onClick={handleStoreKeyAndAdvance}
                    className="flex-1 h-[44px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] disabled:opacity-60 text-white text-[14px] font-semibold flex items-center justify-center gap-[7px] transition-colors cursor-pointer"
                  >
                    {isSavingVault
                      ? "Securing in Vault..."
                      : selectedModelMeta.needsKey && apiKeyInput.trim()
                        ? "Save in Vault & Continue"
                        : "Continue"}
                    <ArrowRight className="w-[15px] h-[15px]" strokeWidth={2} />
                  </button>
                </div>

                {selectedModelMeta.needsKey && !apiKeyInput.trim() && (
                  <button
                    type="button"
                    onClick={() => setStep(3)}
                    className={`self-center text-[12px] font-medium py-[2px] transition-colors cursor-pointer ${mutedText} hover:underline`}
                  >
                    I&apos;ll add my API key later in Settings → Secure store
                  </button>
                )}
              </div>
            </div>
          )}

          {/* ==============================================================
              STEP 3: PAIR BROWSER EXTENSION & 1-CLICK APPS
             ============================================================== */}
          {step === 3 && (
            <div className="flex flex-col">
              <div className="flex flex-col items-center text-center">
                <span className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#0082FB]">
                  Step 4 of 4 · Browser &amp; Apps
                </span>
                <h2 className="mt-[6px] text-[22px] font-bold tracking-[-0.45px] leading-[1.2]">
                  Pair your browser &amp; apps
                </h2>
                <p className={`mt-[6px] text-[13.5px] leading-[1.45] ${mutedText}`}>
                  Rico operates sites directly in your logged-in browser — no
                  developer APIs or MCP config required.
                </p>
              </div>

              {/* Browser Extension Pairing Card */}
              <div
                className={`mt-[20px] rounded-[14px] border p-[14px] flex flex-col gap-[11px] ${subtleBox}`}
              >
                <div className="flex items-center justify-between gap-[10px]">
                  <div className="flex items-center gap-[11px] min-w-0">
                    <div
                      className={`w-[36px] h-[36px] rounded-[10px] border flex items-center justify-center shrink-0 ${
                        isDark
                          ? "bg-[#232426] border-[#3A3D42]"
                          : "bg-white border-[#E5E7EB]"
                      }`}
                    >
                      <LiveControlIcon className="w-[19px] h-[19px] text-[#0082FB]" />
                    </div>
                    <div className="flex flex-col min-w-0">
                      <span className="text-[13.5px] font-semibold truncate">
                        Rico Browser Extension (Chrome / Edge / Brave)
                      </span>
                      <span className={`text-[12px] ${mutedText}`}>
                        {extensionStatus === "paired"
                          ? "Connected on ws://127.0.0.1:17492 · Live Control ready"
                          : extensionStatus === "builtin"
                            ? "Using built-in RICO-Browser · Pair Chrome anytime in Settings"
                            : "Live Control, instant mouse takeover & Teach Mode"}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-[8px]">
                  <button
                    type="button"
                    onClick={handleCheckExtension}
                    disabled={extensionStatus === "checking"}
                    className={`h-[33px] px-[13px] rounded-full text-[12.5px] font-semibold flex items-center gap-[6px] transition-colors cursor-pointer ${
                      extensionStatus === "paired"
                        ? "bg-[#16A34A] text-white"
                        : "bg-[#0082FB] hover:bg-[#0071DB] text-white"
                    }`}
                  >
                    {extensionStatus === "checking" ? (
                      <RefreshCw
                        className="w-[13px] h-[13px] animate-spin"
                        strokeWidth={2}
                      />
                    ) : extensionStatus === "paired" ? (
                      <Check className="w-[13px] h-[13px]" strokeWidth={2.5} />
                    ) : (
                      <Globe className="w-[13px] h-[13px]" strokeWidth={2} />
                    )}
                    {extensionStatus === "checking"
                      ? "Checking loopback..."
                      : extensionStatus === "paired"
                        ? "Extension Paired"
                        : "Check Extension Pairing"}
                  </button>

                  <button
                    type="button"
                    onClick={() => setExtensionStatus("builtin")}
                    className={`h-[33px] px-[13px] rounded-full border text-[12px] font-medium transition-colors cursor-pointer ${
                      extensionStatus === "builtin"
                        ? isDark
                          ? "bg-[#263244] border-[#0082FB] text-white"
                          : "bg-[#EFF6FF] border-[#0082FB] text-[#0082FB]"
                        : isDark
                          ? "border-[#3E4147] text-[#D1D5DB] hover:bg-[#232426]"
                          : "border-[#DCE0E8] bg-white text-[#4B5563] hover:bg-[#F3F4F6]"
                    }`}
                  >
                    Use built-in RICO-Browser for now
                  </button>
                </div>
              </div>

              {/* 1-Click Browser-Native App Chips (Muse-style Connect Apps) */}
              <div className="mt-[16px] flex flex-col gap-[9px]">
                <div className="flex items-center justify-between">
                  <span className={`text-[12.5px] font-medium ${mutedText}`}>
                    Enable starter apps (change anytime)
                  </span>
                  <span className={`text-[11.5px] ${mutedText}`}>
                    Draft &amp; Ask by default
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-[8px]">
                  {QUICK_CONNECTORS.map((app) => {
                    const active = selectedApps.includes(app.id);
                    return (
                      <button
                        key={app.id}
                        type="button"
                        onClick={() => toggleApp(app.id)}
                        className={`rounded-[12px] border px-[11px] py-[9px] flex items-center gap-[9px] text-left transition-all cursor-pointer ${
                          active
                            ? isDark
                              ? "bg-[#263244] border-[#0082FB]"
                              : "bg-[#F4F9FF] border-[#0082FB]"
                            : isDark
                              ? "bg-[#2C2E32] border-[#3A3D42] hover:border-[#4F535B]"
                              : "bg-[#F8F9FA] border-[#EAECEF] hover:border-[#D2D6DF]"
                        }`}
                      >
                        <div
                          className={`w-[28px] h-[28px] rounded-[8px] border flex items-center justify-center shrink-0 ${
                            isDark
                              ? "bg-[#232426] border-[#3A3D42]"
                              : "bg-white border-[#E5E7EB]"
                          }`}
                        >
                          {app.id === "whatsapp" ? (
                            <WhatsAppGlyph className="w-[14px] h-[14px] text-[#25D366]" />
                          ) : app.id === "telegram" ? (
                            <TelegramGlyph className="w-[14px] h-[14px] text-[#229ED9]" />
                          ) : (
                            <ConnectorBrandIcon
                              id={app.id}
                              className="w-[15px] h-[15px]"
                            />
                          )}
                        </div>
                        <div className="flex flex-col min-w-0">
                          <span className="text-[12.5px] font-semibold truncate">
                            {app.name}
                          </span>
                          <span className={`text-[10.5px] truncate ${mutedText}`}>
                            {app.hint}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Footer Actions */}
              <div className="mt-[22px] flex items-center gap-[10px]">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className={`h-[44px] px-[16px] rounded-full border text-[13.5px] font-semibold flex items-center gap-[6px] transition-colors cursor-pointer ${
                    isDark
                      ? "border-[#3A3D42] text-[#D1D5DB] hover:bg-[#2C2E32]"
                      : "border-[#E5E7EB] text-[#374151] hover:bg-[#F3F4F6]"
                  }`}
                >
                  <ArrowLeft className="w-[15px] h-[15px]" strokeWidth={2} />
                  Back
                </button>
                <button
                  type="button"
                  onClick={handleFinish}
                  className="flex-1 h-[46px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-white text-[14.5px] font-semibold flex items-center justify-center gap-[7px] transition-colors cursor-pointer"
                >
                  Start with Rico
                  <ArrowRight className="w-[16px] h-[16px]" strokeWidth={2} />
                </button>
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Calm Footer */}
      <footer className="w-full max-w-[960px] mx-auto flex items-center justify-center pt-[4px] shrink-0">
        <span className={`text-[11.5px] ${mutedText}`}>
          Step {step + 1} of 4 · Everything stays on your device — change any
          setting later
        </span>
      </footer>
    </div>
  );
}
