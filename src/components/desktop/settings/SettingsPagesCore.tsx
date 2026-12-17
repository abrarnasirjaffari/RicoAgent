"use client";

import React, { useState } from "react";
import Image from "next/image";
import {
  Check,
  ChevronDown,
  CreditCard,
  EyeOff,
  Gauge,
  Globe,
  Lock,
  Mail,
  Monitor,
  Moon,
  Plus,
  Shield,
  Sun,
  Trash2,
  Zap,
} from "lucide-react";
import type { AuthUser } from "@/lib/auth/types";
import { ConnectorBrandIcon } from "../BrandIcons";
import type {
  ConnectorPermissionMode,
  DesktopSettingsState,
  SettingsThemeMode,
  VaultEntry,
} from "./types";

interface SettingsPageProps {
  state: DesktopSettingsState;
  onChange: <K extends keyof DesktopSettingsState>(
    key: K,
    value: DesktopSettingsState[K]
  ) => void;
  isDark: boolean;
  authUser?: AuthUser | null;
  onSignOut?: () => void;
}

export function SettingsToggle({
  checked,
  onToggle,
  disabled = false,
  isDark,
  label,
}: {
  checked: boolean;
  onToggle: () => void;
  disabled?: boolean;
  isDark: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={`w-[38px] h-[22px] rounded-full p-[2px] transition-colors shrink-0 flex items-center ${
        checked
          ? "bg-[#0082FB]"
          : isDark
            ? "bg-[#4B4E54]"
            : "bg-[#D8DCE3]"
      } ${disabled ? "opacity-60 cursor-not-allowed" : "cursor-pointer"}`}
    >
      <span
        data-keep-white
        className={`w-[18px] h-[18px] rounded-full bg-white shadow-sm transition-transform ${
          checked ? "translate-x-[16px]" : "translate-x-0"
        }`}
      />
    </button>
  );
}

export function StyledSelect({
  value,
  onChange,
  options,
  ariaLabel,
  isDark,
  className = "",
}: {
  value: string | number;
  onChange: (value: string) => void;
  options: Array<{ value: string | number; label: string }>;
  ariaLabel: string;
  isDark: boolean;
  className?: string;
}) {
  return (
    <div className={`relative inline-flex items-center shrink-0 ${className}`}>
      <select
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`appearance-none h-[32px] rounded-[9px] pl-[11px] pr-[28px] text-[12.5px] font-medium transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#0082FB]/25 ${
          isDark
            ? "bg-[#26282B] border border-[#3E4147] text-[#F3F4F6] hover:border-[#52565E]"
            : "bg-white border border-[#E2E5EC] text-[#111318] hover:border-[#CBD2DC]"
        }`}
      >
        {options.map((opt) => (
          <option key={String(opt.value)} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
      <ChevronDown
        className={`pointer-events-none absolute right-[9px] w-[13px] h-[13px] ${
          isDark ? "text-[#9A9EA6]" : "text-[#6B7280]"
        }`}
        strokeWidth={1.8}
      />
    </div>
  );
}

export function getSettingsThemeClasses(isDark: boolean) {
  return {
    card: isDark
      ? "bg-[#2C2E32] border border-[#3A3D42] rounded-[14px]"
      : "bg-[#F8F9FA] border border-[#EAECEF] rounded-[14px]",
    iconBox: isDark
      ? "bg-[#232426] border border-[#3A3D42] text-[#D1D5DB]"
      : "bg-white border border-[#E6E8ED] text-[#374151]",
    innerInput: isDark
      ? "bg-[#232426] border border-[#3E4147] text-white placeholder:text-[#7E828A]"
      : "bg-white border border-[#E2E5EC] text-[#111318] placeholder:text-[#8E95A2]",
    heading: isDark ? "text-[#9A9EA6]" : "text-[#6B7280]",
    title: isDark ? "text-[#F9FAFB]" : "text-[#111318]",
    sub: isDark ? "text-[#9A9EA6]" : "text-[#6B7280]",
    divider: isDark ? "bg-[#3A3D42]" : "bg-[#E6E8ED]",
    divideClass: isDark ? "divide-[#3A3D42]" : "divide-[#E6E8ED]",
    pillTrack: isDark ? "bg-[#3C3F45]" : "bg-[#EAECEF]",
    pillActive: isDark
      ? "bg-[#565A62] text-white"
      : "bg-white text-[#111318] shadow-sm",
    pillIdle: isDark
      ? "text-[#A1A6AF] hover:text-white"
      : "text-[#5F6673] hover:text-[#111318]",
    badge: isDark
      ? "bg-[#232426] border border-[#3A3D42] text-[#D1D5DB]"
      : "bg-white border border-[#E2E5EC] text-[#374151]",
  };
}

/* ============================================================================
 * 1. GENERAL PAGE
 * ============================================================================ */
export function GeneralSettingsPage({
  state,
  onChange,
  isDark,
  authUser,
  onSignOut,
}: SettingsPageProps) {
  const c = getSettingsThemeClasses(isDark);
  const themes: Array<{
    id: SettingsThemeMode;
    icon: typeof Sun;
    label: string;
  }> = [
    { id: "light", icon: Sun, label: "Light mode" },
    { id: "dark", icon: Moon, label: "Dark mode" },
    { id: "system", icon: Monitor, label: "System theme" },
  ];

  return (
    <div className="flex flex-col gap-[18px]">
      {/* Signed-in Google Account Card (Unlocks Partner Deals & Credits) */}
      {authUser && (
        <div
          className={`${c.card} px-[18px] py-[14px] flex items-center justify-between gap-[14px]`}
        >
          <div className="flex items-center gap-[12px] min-w-0">
            <div className="w-[36px] h-[36px] rounded-full bg-[#0082FB] text-white text-[13.5px] font-bold flex items-center justify-center shrink-0 uppercase">
              {(authUser.fullName || authUser.email || "R").slice(0, 1)}
            </div>
            <div className="flex flex-col gap-[1px] min-w-0">
              <span className={`text-[14px] font-semibold truncate ${c.title}`}>
                {authUser.fullName || "Rico Founder"}
              </span>
              <span className={`text-[12px] truncate ${c.sub}`}>
                {authUser.email} · Google Account · Deals &amp; credits active
              </span>
            </div>
          </div>
          {onSignOut && (
            <button
              type="button"
              onClick={onSignOut}
              className={`h-[30px] px-[13px] rounded-full border text-[12px] font-semibold transition-colors shrink-0 cursor-pointer ${
                isDark
                  ? "border-[#454950] text-[#E5E7EB] hover:bg-[#3A3D42]"
                  : "border-[#DCE0E8] bg-white text-[#374151] hover:bg-[#F3F4F6]"
              }`}
            >
              Sign out
            </button>
          )}
        </div>
      )}

      {/* Local Workspace & AI CFO Identity Card */}
      <div
        className={`${c.card} px-[18px] py-[15px] flex items-center justify-between gap-[14px]`}
      >
        <div className="flex items-center gap-[13px] min-w-0">
          <div className="w-[38px] h-[38px] rounded-[11px] bg-gradient-to-b from-[#F8F9FB] to-[#EBEEF3] border border-[#E5E7EB] p-[5px] flex items-center justify-center shrink-0">
            <Image
              src="/brand-rico-mark-transparent.png"
              alt="Rico mark"
              width={28}
              height={28}
              unoptimized
              className="w-full h-full object-contain"
            />
          </div>
          <div className="flex flex-col gap-[2px] min-w-0">
            <span className={`text-[14px] font-semibold ${c.title}`}>
              Local Workspace · {state.activeSpaceRole}
            </span>
            <span className={`text-[12.5px] ${c.sub} truncate`}>
              On-device SQLite · CFO seat {state.cfoEmail}
            </span>
          </div>
        </div>
        <StyledSelect
          ariaLabel="Active workspace role"
          value={state.activeSpaceRole}
          onChange={(v) =>
            onChange(
              "activeSpaceRole",
              v as DesktopSettingsState["activeSpaceRole"]
            )
          }
          isDark={isDark}
          options={[
            { value: "Company CFO", label: "Company CFO" },
            { value: "Personal Finance", label: "Personal Finance" },
            { value: "Student", label: "Student" },
          ]}
        />
      </div>

      {/* AI Models (Clean, local-first — no artificial limits or token quotas) */}
      <div className="flex flex-col gap-[10px]">
        <span className={`text-[12.5px] font-medium ${c.heading}`}>
          AI Models
        </span>
        <div
          className={`${c.card} px-[18px] py-[4px] flex flex-col divide-y ${c.divideClass}`}
        >
          <div className="py-[14px] flex items-center justify-between gap-[14px]">
            <div className="flex flex-col gap-[2px] min-w-0">
              <span className={`text-[14px] font-medium ${c.title}`}>
                Main Brain
              </span>
              <span className={`text-[12.5px] ${c.sub}`}>
                Reasoning, chat &amp; planning · BYOK or local Ollama
              </span>
            </div>
            <StyledSelect
              ariaLabel="Main LLM provider"
              value={state.mainModel}
              onChange={(v) => onChange("mainModel", v)}
              isDark={isDark}
              options={[
                {
                  value: "Gemini 4 Hydrogen (Free Tier)",
                  label: "Gemini 4 Hydrogen (Free Tier)",
                },
                {
                  value: "Gemini 3.5 Flash-Lite (Fastest)",
                  label: "Gemini 3.5 Flash-Lite (Fastest)",
                },
                { value: "DeepSeek V3", label: "DeepSeek V3" },
                { value: "Claude Sonnet", label: "Claude Sonnet" },
                { value: "OpenAI GPT-4o", label: "OpenAI GPT-4o" },
                {
                  value: "Ollama Local (Llama 3.3)",
                  label: "Ollama Local (Offline)",
                },
              ]}
            />
          </div>

          <div className="py-[14px] flex items-center justify-between gap-[14px]">
            <div className="flex flex-col gap-[2px] min-w-0">
              <span className={`text-[14px] font-medium ${c.title}`}>
                Fast Hands (Decision Model)
              </span>
              <span className={`text-[12.5px] ${c.sub}`}>
                Low-latency DOM &amp; Vision browser actions
              </span>
            </div>
            <StyledSelect
              ariaLabel="Fast decision model"
              value={state.decisionModel}
              onChange={(v) => onChange("decisionModel", v)}
              isDark={isDark}
              options={[
                {
                  value: "gemini-decision-2",
                  label: "gemini-decision-2 (Fastest)",
                },
                { value: "gemini-decision-1", label: "gemini-decision-1" },
                {
                  value: "Local GGUF (1.5B Ollama)",
                  label: "Local GGUF (1.5B)",
                },
                { value: "jev-1.14", label: "jev-1.14" },
                {
                  value: "Offline Heuristics (0 ms)",
                  label: "Offline Heuristics",
                },
              ]}
            />
          </div>
        </div>
      </div>

      {/* Regional Preferences */}
      <div className="flex flex-col gap-[10px]">
        <span className={`text-[12.5px] font-medium ${c.heading}`}>
          Language &amp; Currency
        </span>
        <div
          className={`${c.card} px-[18px] py-[4px] flex flex-col divide-y ${c.divideClass}`}
        >
          <div className="py-[13px] flex items-center justify-between gap-[14px]">
            <span className={`text-[14px] font-medium ${c.title}`}>
              Language
            </span>
            <StyledSelect
              ariaLabel="Language"
              value={state.language}
              onChange={(v) => onChange("language", v)}
              isDark={isDark}
              options={[
                { value: "English (US)", label: "English (US)" },
                { value: "English (UK)", label: "English (UK)" },
                { value: "Urdu / English", label: "Urdu / English" },
              ]}
            />
          </div>

          <div className="py-[13px] flex items-center justify-between gap-[14px]">
            <span className={`text-[14px] font-medium ${c.title}`}>
              Default Currency
            </span>
            <StyledSelect
              ariaLabel="Default currency"
              value={state.currency}
              onChange={(v) => onChange("currency", v)}
              isDark={isDark}
              options={[
                { value: "USD ($)", label: "USD ($)" },
                { value: "PKR (Rs)", label: "PKR (Rs)" },
                { value: "EUR (€)", label: "EUR (€)" },
                { value: "GBP (£)", label: "GBP (£)" },
                { value: "AED", label: "AED" },
              ]}
            />
          </div>
        </div>
      </div>

      {/* Appearance Section */}
      <div className="flex flex-col gap-[10px]">
        <span className={`text-[12.5px] font-medium ${c.heading}`}>
          Appearance
        </span>
        <div
          className={`${c.card} px-[18px] py-[12px] flex items-center justify-between`}
        >
          <span className={`text-[14px] font-medium ${c.title}`}>Mode</span>
          <div
            className={`rounded-full p-[3px] flex items-center gap-[2px] ${c.pillTrack}`}
          >
            {themes.map((t) => {
              const Icon = t.icon;
              const active = state.themeMode === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-label={t.label}
                  onClick={() => onChange("themeMode", t.id)}
                  className={`w-[34px] h-[28px] rounded-full flex items-center justify-center transition-colors ${
                    active ? c.pillActive : c.pillIdle
                  }`}
                >
                  <Icon className="w-[14.5px] h-[14.5px]" strokeWidth={1.65} />
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 2. BROWSER PAGE
 * ============================================================================ */
export function BrowserSettingsPage({
  state,
  onChange,
  isDark,
}: SettingsPageProps) {
  const c = getSettingsThemeClasses(isDark);

  return (
    <div className="flex flex-col gap-[18px]">
      <div className={`${c.card} p-[18px] flex flex-col gap-[14px]`}>
        <div className="flex items-center justify-between gap-[12px]">
          <div className="flex items-center gap-[12px]">
            <div
              className={`w-[36px] h-[36px] rounded-[10px] flex items-center justify-center shrink-0 ${c.iconBox}`}
            >
              <Globe className="w-[17px] h-[17px]" strokeWidth={1.65} />
            </div>
            <div className="flex flex-col gap-[2px]">
              <span className={`text-[14px] font-medium ${c.title}`}>
                Rico Browser Extension (Your Chrome)
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Local bridge on 127.0.0.1:3010 · Zero debug flags
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onChange("extensionPaired", !state.extensionPaired)}
            className={`h-[32px] px-[14px] rounded-full text-[12.5px] font-semibold transition-colors flex items-center gap-[6px] shrink-0 ${
              state.extensionPaired
                ? isDark
                  ? "bg-[#3C3F45] text-[#F3F4F6]"
                  : "bg-white border border-[#E2E5EC] text-[#111318]"
                : "bg-[#0082FB] text-white hover:bg-[#0071DB]"
            }`}
          >
            {state.extensionPaired && (
              <span className="w-[6px] h-[6px] rounded-full bg-[#16A34A]" />
            )}
            {state.extensionPaired ? "Paired" : "Pair Extension"}
          </button>
        </div>

        <div className={`w-full h-[1px] ${c.divider}`} />

        <div className="flex items-center justify-between gap-[12px]">
          <div className="flex flex-col gap-[2px]">
            <span className={`text-[13.5px] font-medium ${c.title}`}>
              Built-in RICO-Browser (Back-Stage)
            </span>
            <span className={`text-[12px] ${c.sub}`}>
              Silent background tabs for Sentinel &amp; Teach Mode practice
            </span>
          </div>
          <StyledSelect
            ariaLabel="Max background tabs"
            value={state.backgroundTabsLimit}
            onChange={(v) => onChange("backgroundTabsLimit", Number(v))}
            isDark={isDark}
            options={[
              { value: 3, label: "Up to 3 tabs" },
              { value: 5, label: "Up to 5 tabs" },
              { value: 10, label: "Up to 10 tabs" },
            ]}
          />
        </div>
      </div>

      {/* Action Speed */}
      <div className="flex flex-col gap-[10px]">
        <span className={`text-[12.5px] font-medium ${c.heading}`}>
          Action Speed
        </span>
        <div className={`${c.card} p-[12px] grid grid-cols-2 gap-[10px]`}>
          <button
            type="button"
            onClick={() => onChange("browserSpeed", "turbo")}
            className={`p-[13px] rounded-[11px] border text-left transition-colors flex flex-col gap-[4px] ${
              state.browserSpeed === "turbo"
                ? isDark
                  ? "border-[#0082FB] bg-[#0082FB]/12"
                  : "border-[#0082FB] bg-white shadow-[0_1px_4px_rgba(0,130,251,0.08)]"
                : isDark
                  ? "border-[#3A3D42] bg-[#232426] hover:border-[#4E525A]"
                  : "border-[#E6E8ED] bg-white/70 hover:bg-white"
            }`}
          >
            <div className="flex items-center justify-between">
              <span
                className={`text-[13.5px] font-semibold ${c.title} flex items-center gap-[6px]`}
              >
                <Zap className="w-[14px] h-[14px] text-[#374151] dark:text-[#D1D5DB]" strokeWidth={1.7} />
                Turbo Mode
              </span>
              {state.browserSpeed === "turbo" && (
                <Check className="w-[14px] h-[14px] text-[#0082FB]" strokeWidth={2.2} />
              )}
            </div>
            <span className={`text-[12px] ${c.sub}`}>
              Fast batched form fills for SaaS portals
            </span>
          </button>

          <button
            type="button"
            onClick={() => onChange("browserSpeed", "human")}
            className={`p-[13px] rounded-[11px] border text-left transition-colors flex flex-col gap-[4px] ${
              state.browserSpeed === "human"
                ? isDark
                  ? "border-[#0082FB] bg-[#0082FB]/12"
                  : "border-[#0082FB] bg-white shadow-[0_1px_4px_rgba(0,130,251,0.08)]"
                : isDark
                  ? "border-[#3A3D42] bg-[#232426] hover:border-[#4E525A]"
                  : "border-[#E6E8ED] bg-white/70 hover:bg-white"
            }`}
          >
            <div className="flex items-center justify-between">
              <span
                className={`text-[13.5px] font-semibold ${c.title} flex items-center gap-[6px]`}
              >
                <Gauge className="w-[14px] h-[14px] text-[#374151] dark:text-[#D1D5DB]" strokeWidth={1.7} />
                Human-Paced
              </span>
              {state.browserSpeed === "human" && (
                <Check className="w-[14px] h-[14px] text-[#0082FB]" strokeWidth={2.2} />
              )}
            </div>
            <span className={`text-[12px] ${c.sub}`}>
              Natural cadence for strict sites &amp; comfortable watching
            </span>
          </button>
        </div>
      </div>

      {/* Takeover & Safety */}
      <div className="flex flex-col gap-[10px]">
        <span className={`text-[12.5px] font-medium ${c.heading}`}>
          Takeover &amp; Safety
        </span>
        <div
          className={`${c.card} px-[18px] py-[4px] flex flex-col divide-y ${c.divideClass}`}
        >
          <div className="py-[13px] flex items-center justify-between gap-[14px]">
            <div className="flex flex-col gap-[2px]">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                Instant Mouse &amp; Keyboard Takeover
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Moving your mouse or pressing a key pauses Rico immediately
              </span>
            </div>
            <SettingsToggle
              checked={state.instantTakeover}
              onToggle={() =>
                onChange("instantTakeover", !state.instantTakeover)
              }
              isDark={isDark}
              label="Instant mouse and keyboard takeover"
            />
          </div>

          <div className="py-[13px] flex items-center justify-between gap-[14px]">
            <div className="flex flex-col gap-[2px]">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                Live In-Tab Highlights
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Show crisp element focus outlines while Rico works in Chrome
              </span>
            </div>
            <SettingsToggle
              checked={state.inTabHighlights}
              onToggle={() =>
                onChange("inTabHighlights", !state.inTabHighlights)
              }
              isDark={isDark}
              label="Live in-tab highlights"
            />
          </div>

          <div className="py-[13px] flex items-center justify-between gap-[14px]">
            <div className="flex flex-col gap-[2px]">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                Teach Mode Read-Only Sandbox
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Block Submit, Pay, or Delete during background practice
              </span>
            </div>
            <SettingsToggle
              checked={state.teachSandboxReadOnly}
              onToggle={() =>
                onChange("teachSandboxReadOnly", !state.teachSandboxReadOnly)
              }
              isDark={isDark}
              label="Teach mode read-only sandbox"
            />
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 3. CONNECTORS PAGE (Real Brand Icons + 1-Click Browser-Native)
 * ============================================================================ */
export function ConnectorsSettingsPage({
  state,
  onChange,
  isDark,
}: SettingsPageProps) {
  const c = getSettingsThemeClasses(isDark);

  const toggleConnector = (id: string) => {
    onChange(
      "connectors",
      state.connectors.map((item) =>
        item.id === id ? { ...item, connected: !item.connected } : item
      )
    );
  };

  const updateMode = (id: string, mode: ConnectorPermissionMode) => {
    onChange(
      "connectors",
      state.connectors.map((item) =>
        item.id === id ? { ...item, mode } : item
      )
    );
  };

  return (
    <div className="flex flex-col gap-[16px]">
      <p className={`text-[12.5px] leading-[1.45] ${c.sub}`}>
        Connect directly through your logged-in browser session — zero developer API keys required.
      </p>

      <div
        className={`${c.card} px-[16px] py-[4px] flex flex-col divide-y ${c.divideClass}`}
      >
        {state.connectors.map((conn) => (
          <div
            key={conn.id}
            className="py-[12px] flex items-center justify-between gap-[12px]"
          >
            <div className="flex items-center gap-[12px] min-w-0">
              <div
                className={`w-[34px] h-[34px] rounded-[9px] flex items-center justify-center shrink-0 ${c.iconBox}`}
              >
                <ConnectorBrandIcon id={conn.id} className="w-[18px] h-[18px]" />
              </div>
              <div className="flex flex-col gap-[1px] min-w-0">
                <span className={`text-[13.5px] font-medium ${c.title}`}>
                  {conn.name}
                </span>
                <span className={`text-[12px] ${c.sub} truncate`}>
                  {conn.connected ? conn.accountHint : `${conn.category} · 1-click browser connect`}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-[8px] shrink-0">
              {conn.connected && (
                <StyledSelect
                  ariaLabel={`${conn.name} permission mode`}
                  value={conn.mode}
                  onChange={(v) =>
                    updateMode(conn.id, v as ConnectorPermissionMode)
                  }
                  isDark={isDark}
                  options={[
                    { value: "read-only", label: "Read-Only" },
                    { value: "draft-ask", label: "Draft & Ask" },
                    { value: "auto", label: "Auto" },
                  ]}
                />
              )}
              <button
                type="button"
                onClick={() => toggleConnector(conn.id)}
                className={`h-[32px] px-[13px] rounded-full text-[12px] font-semibold transition-colors ${
                  conn.connected
                    ? isDark
                      ? "bg-[#3C3F45] text-[#E5E7EB] hover:bg-[#4B4F57]"
                      : "bg-white border border-[#E2E5EC] text-[#374151] hover:bg-[#F3F4F6]"
                    : "bg-[#0082FB] text-white hover:bg-[#0071DB]"
                }`}
              >
                {conn.connected ? "Connected" : "Connect"}
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Optional Local IMAP */}
      <div className={`${c.card} p-[16px] flex flex-col gap-[10px]`}>
        <div className="flex items-center justify-between gap-[12px]">
          <div className="flex items-center gap-[12px]">
            <div
              className={`w-[34px] h-[34px] rounded-[9px] flex items-center justify-center shrink-0 ${c.iconBox}`}
            >
              <Mail className="w-[16px] h-[16px]" strokeWidth={1.65} />
            </div>
            <div className="flex flex-col">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                Background IMAP Receipt Sync
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Optional 24/7 local watcher · App password stays in OS Keystore
              </span>
            </div>
          </div>
          <SettingsToggle
            checked={state.imapEnabled}
            onToggle={() => onChange("imapEnabled", !state.imapEnabled)}
            isDark={isDark}
            label="Enable local IMAP watcher"
          />
        </div>
        {state.imapEnabled && (
          <input
            type="text"
            value={state.imapHost}
            onChange={(e) => onChange("imapHost", e.target.value)}
            placeholder="imap.gmail.com:993"
            className={`w-full h-[34px] rounded-[9px] px-[12px] text-[13px] focus:outline-none ${c.innerInput}`}
          />
        )}
      </div>
    </div>
  );
}

/* ============================================================================
 * 4. WALLET PAGE
 * ============================================================================ */
export function WalletSettingsPage({
  state,
  onChange,
  isDark,
}: SettingsPageProps) {
  const c = getSettingsThemeClasses(isDark);
  const cardTokens = state.vaultEntries.filter(
    (v) => v.category === "Card Token"
  );

  return (
    <div className="flex flex-col gap-[18px]">
      <div
        className={`${c.card} p-[16px] flex items-center justify-between gap-[14px]`}
      >
        <div className="flex items-center gap-[12px]">
          <div
            className={`w-[36px] h-[36px] rounded-[10px] flex items-center justify-center shrink-0 ${c.iconBox}`}
          >
            <CreditCard className="w-[17px] h-[17px]" strokeWidth={1.65} />
          </div>
          <div className="flex flex-col gap-[2px]">
            <span className={`text-[14px] font-medium ${c.title}`}>
              Assisted Checkout (Global)
            </span>
            <span className={`text-[12px] ${c.sub}`}>
              Works on any checkout with SadaPay, Wise, Payoneer, Google Pay &amp; PayPal
            </span>
          </div>
        </div>
        <SettingsToggle
          checked={state.assistedCheckoutEnabled}
          onToggle={() =>
            onChange("assistedCheckoutEnabled", !state.assistedCheckoutEnabled)
          }
          isDark={isDark}
          label="Enable assisted checkout"
        />
      </div>

      {/* Tokenized Cards */}
      <div className="flex flex-col gap-[10px]">
        <span className={`text-[12.5px] font-medium ${c.heading}`}>
          Saved Card Tokens
        </span>
        <div className={`${c.card} p-[14px] flex flex-col gap-[10px]`}>
          {cardTokens.length === 0 ? (
            <span className={`text-[12.5px] ${c.sub}`}>
              No cards stored yet. Add a card token inside Secure store.
            </span>
          ) : (
            cardTokens.map((card) => (
              <div
                key={card.id}
                className={`px-[13px] py-[10px] rounded-[10px] flex items-center justify-between ${
                  isDark
                    ? "bg-[#232426] border border-[#3A3D42]"
                    : "bg-white border border-[#E6E8ED]"
                }`}
              >
                <div className="flex items-center gap-[10px]">
                  <Lock className={`w-[14px] h-[14px] ${c.sub}`} strokeWidth={1.7} />
                  <div className="flex flex-col">
                    <span className={`text-[13px] font-semibold font-mono ${c.title}`}>
                      {`{{vault:${card.alias}}}`}
                    </span>
                    <span className={`text-[11.5px] ${c.sub}`}>
                      {card.domain} · Hidden from AI
                    </span>
                  </div>
                </div>
                <span className={`text-[11.5px] font-medium flex items-center gap-[5px] ${c.sub}`}>
                  <span className="w-[6px] h-[6px] rounded-full bg-[#16A34A]" />
                  OS Keystore
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Spending Guardrails */}
      <div className="flex flex-col gap-[10px]">
        <span className={`text-[12.5px] font-medium ${c.heading}`}>
          Spending Guardrails
        </span>
        <div className={`${c.card} p-[18px] flex flex-col gap-[14px]`}>
          <div className="grid grid-cols-2 gap-[12px]">
            <label className="flex flex-col gap-[5px]">
              <span className={`text-[12.5px] font-medium ${c.title}`}>
                Monthly Ceiling ($)
              </span>
              <input
                type="number"
                min={0}
                value={state.monthlyCeiling}
                onChange={(e) =>
                  onChange("monthlyCeiling", Math.max(0, Number(e.target.value)))
                }
                className={`h-[34px] rounded-[9px] px-[12px] text-[13.5px] tabular-nums focus:outline-none ${c.innerInput}`}
              />
            </label>

            <label className="flex flex-col gap-[5px]">
              <span className={`text-[12.5px] font-medium ${c.title}`}>
                Max Single Payment ($)
              </span>
              <input
                type="number"
                min={0}
                value={state.singleTxnLimit}
                onChange={(e) =>
                  onChange("singleTxnLimit", Math.max(0, Number(e.target.value)))
                }
                className={`h-[34px] rounded-[9px] px-[12px] text-[13.5px] tabular-nums focus:outline-none ${c.innerInput}`}
              />
            </label>
          </div>

          <div className={`w-full h-[1px] ${c.divider}`} />

          <div className="flex items-center justify-between gap-[12px]">
            <div className="flex flex-col gap-[2px]">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                &gt;20% Price-Spike Hold
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Freezes checkout automatically if live price jumps over 20%
              </span>
            </div>
            <SettingsToggle
              checked={state.priceSpikeGuard}
              onToggle={() => onChange("priceSpikeGuard", !state.priceSpikeGuard)}
              isDark={isDark}
              label="Price spike hard hold"
            />
          </div>

          <div className="flex items-center justify-between gap-[12px]">
            <div className="flex flex-col gap-[2px]">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                Require 1-Tap Approval on Every Charge
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Enforced locally with HMAC confirmation before payment runs
              </span>
            </div>
            <SettingsToggle
              checked={state.requireConfirmEveryPay}
              onToggle={() =>
                onChange("requireConfirmEveryPay", !state.requireConfirmEveryPay)
              }
              isDark={isDark}
              label="Require confirmation on every charge"
            />
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 5. SECURE STORE PAGE (Agent-Blind Local Vault)
 * ============================================================================ */
export function SecureStoreSettingsPage({
  state,
  onChange,
  isDark,
}: SettingsPageProps) {
  const c = getSettingsThemeClasses(isDark);
  const [alias, setAlias] = useState("");
  const [secretValue, setSecretValue] = useState("");
  const [domain, setDomain] = useState("*");
  const [category, setCategory] = useState<VaultEntry["category"]>("API Key");

  const handleAddSecret = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanAlias = alias
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, "_");
    if (!cleanAlias || !secretValue.trim()) return;
    const entry: VaultEntry = {
      id: `vault-${Date.now()}`,
      alias: cleanAlias,
      category,
      domain: domain.trim() || "*",
      addedAt: "Just now",
    };
    onChange("vaultEntries", [entry, ...state.vaultEntries]);
    setAlias("");
    setSecretValue("");
    setDomain("*");
  };

  const handleDelete = (id: string) => {
    onChange(
      "vaultEntries",
      state.vaultEntries.filter((v) => v.id !== id)
    );
  };

  return (
    <div className="flex flex-col gap-[18px]">
      {/* Hardware Keystore Status — restrained & clean */}
      <div
        className={`${c.card} px-[18px] py-[15px] flex items-center justify-between gap-[12px]`}
      >
        <div className="flex items-center gap-[12px]">
          <div
            className={`w-[36px] h-[36px] rounded-[10px] flex items-center justify-center shrink-0 ${c.iconBox}`}
          >
            <Lock className="w-[16px] h-[16px]" strokeWidth={1.65} />
          </div>
          <div className="flex flex-col gap-[2px]">
            <span className={`text-[14px] font-medium ${c.title}`}>
              Agent-Blind Local Vault
            </span>
            <span className={`text-[12px] ${c.sub}`}>
              Windows Credential Manager · AI only sees {`{{vault:alias}}`} tokens
            </span>
          </div>
        </div>
        <span className={`text-[12px] font-medium flex items-center gap-[6px] shrink-0 ${c.sub}`}>
          <span className="w-[6px] h-[6px] rounded-full bg-[#16A34A]" />
          Hardware locked
        </span>
      </div>

      {/* Add Secret Form */}
      <form
        onSubmit={handleAddSecret}
        className={`${c.card} p-[16px] flex flex-col gap-[10px]`}
      >
        <span className={`text-[13px] font-semibold ${c.title}`}>
          Add Secret to Local Vault
        </span>
        <div className="grid grid-cols-2 gap-[8px]">
          <input
            type="text"
            value={alias}
            onChange={(e) => setAlias(e.target.value)}
            placeholder="Alias (e.g. gemini_key)"
            className={`h-[34px] rounded-[9px] px-[10px] text-[12.5px] focus:outline-none ${c.innerInput}`}
          />
          <StyledSelect
            ariaLabel="Secret category"
            value={category}
            onChange={(v) => setCategory(v as VaultEntry["category"])}
            isDark={isDark}
            className="w-full [&>select]:w-full [&>select]:h-[34px]"
            options={[
              { value: "API Key", label: "API Key" },
              { value: "Portal Login", label: "Portal Login" },
              { value: "Card Token", label: "Card Token" },
              { value: "Channel Bot", label: "Channel Bot" },
            ]}
          />
        </div>
        <div className="grid grid-cols-2 gap-[8px]">
          <input
            type="password"
            value={secretValue}
            onChange={(e) => setSecretValue(e.target.value)}
            placeholder="Secret value (never logged)"
            className={`h-[34px] rounded-[9px] px-[10px] text-[12.5px] focus:outline-none ${c.innerInput}`}
          />
          <input
            type="text"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder="Allowed domain (e.g. stripe.com)"
            className={`h-[34px] rounded-[9px] px-[10px] text-[12.5px] focus:outline-none ${c.innerInput}`}
          />
        </div>
        <div className="flex justify-end pt-[2px]">
          <button
            type="submit"
            className="h-[32px] px-[14px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-white text-[12.5px] font-semibold flex items-center gap-[5px] transition-colors"
          >
            <Plus className="w-[14px] h-[14px]" strokeWidth={2} />
            Save Token
          </button>
        </div>
      </form>

      {/* Stored Tokens List */}
      <div className="flex flex-col gap-[8px]">
        <span className={`text-[12.5px] font-medium ${c.heading}`}>
          Stored Tokens ({state.vaultEntries.length})
        </span>
        <div
          className={`${c.card} px-[16px] py-[4px] flex flex-col divide-y ${c.divideClass}`}
        >
          {state.vaultEntries.map((item) => (
            <div
              key={item.id}
              className="py-[11px] flex items-center justify-between gap-[10px]"
            >
              <div className="flex items-center gap-[11px] min-w-0">
                <div
                  className={`w-[30px] h-[30px] rounded-[8px] flex items-center justify-center shrink-0 ${c.iconBox}`}
                >
                  <Lock className="w-[13.5px] h-[13.5px]" strokeWidth={1.65} />
                </div>
                <div className="flex flex-col min-w-0">
                  <span
                    className={`text-[13px] font-semibold font-mono truncate ${c.title}`}
                  >
                    {`{{vault:${item.alias}}}`}
                  </span>
                  <span className={`text-[11.5px] ${c.sub} truncate`}>
                    {item.category} · {item.domain}
                  </span>
                </div>
              </div>
              <button
                type="button"
                aria-label={`Delete ${item.alias}`}
                onClick={() => handleDelete(item.id)}
                className={`w-[28px] h-[28px] rounded-[8px] flex items-center justify-center ${c.sub} hover:text-[#DC2626] transition-colors`}
              >
                <Trash2 className="w-[14px] h-[14px]" strokeWidth={1.65} />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Redaction Firewall */}
      <div
        className={`${c.card} px-[18px] py-[4px] flex flex-col divide-y ${c.divideClass}`}
      >
        <div className="py-[13px] flex items-center justify-between gap-[12px]">
          <div className="flex items-center gap-[11px]">
            <EyeOff className={`w-[15.5px] h-[15.5px] shrink-0 ${c.sub}`} strokeWidth={1.65} />
            <div className="flex flex-col">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                Vision &amp; DOM Redaction Firewall
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Mask password, card, CVV &amp; OTP fields from frames and snapshots
              </span>
            </div>
          </div>
          <SettingsToggle
            checked={state.maskSensitiveFields}
            onToggle={() =>
              onChange("maskSensitiveFields", !state.maskSensitiveFields)
            }
            isDark={isDark}
            label="Mask sensitive fields"
          />
        </div>

        <div className="py-[13px] flex items-center justify-between gap-[12px]">
          <div className="flex items-center gap-[11px]">
            <Shield className={`w-[15.5px] h-[15.5px] shrink-0 ${c.sub}`} strokeWidth={1.65} />
            <div className="flex flex-col">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                Outbound Secret Scrubber
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Blocks plaintext keys or card numbers from leaving your PC
              </span>
            </div>
          </div>
          <SettingsToggle
            checked={state.outboundSecretScrubber}
            onToggle={() =>
              onChange("outboundSecretScrubber", !state.outboundSecretScrubber)
            }
            isDark={isDark}
            label="Outbound secret scrubber"
          />
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 6. PERMISSIONS PAGE
 * ============================================================================ */
export function PermissionsSettingsPage({
  state,
  onChange,
  isDark,
}: SettingsPageProps) {
  const c = getSettingsThemeClasses(isDark);
  const [newDomain, setNewDomain] = useState("");

  const addDomain = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newDomain
      .trim()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "");
    if (!cleaned || state.domainAllowlist.includes(cleaned)) return;
    onChange("domainAllowlist", [...state.domainAllowlist, cleaned]);
    setNewDomain("");
  };

  return (
    <div className="flex flex-col gap-[18px]">
      <div
        className={`${c.card} px-[18px] py-[4px] flex flex-col divide-y ${c.divideClass}`}
      >
        <div className="py-[13px] flex items-center justify-between gap-[12px]">
          <div className="flex flex-col">
            <span className={`text-[13.5px] font-medium ${c.title}`}>
              Read pages &amp; extract live prices
            </span>
            <span className={`text-[12px] ${c.sub}`}>
              Non-destructive browsing and Sentinel monitoring
            </span>
          </div>
          <StyledSelect
            ariaLabel="Read pages policy"
            value={state.policyReadPages}
            onChange={(v) =>
              onChange("policyReadPages", v as "auto" | "ask")
            }
            isDark={isDark}
            options={[
              { value: "auto", label: "Auto" },
              { value: "ask", label: "Ask first" },
            ]}
          />
        </div>

        <div className="py-[13px] flex items-center justify-between gap-[12px]">
          <div className="flex flex-col">
            <span className={`text-[13.5px] font-medium ${c.title}`}>
              Fill profile fields from MEMORY.md
            </span>
            <span className={`text-[12px] ${c.sub}`}>
              Company details on startup program &amp; investor forms
            </span>
          </div>
          <StyledSelect
            ariaLabel="Fill memory policy"
            value={state.policyFillMemory}
            onChange={(v) =>
              onChange("policyFillMemory", v as "auto" | "ask")
            }
            isDark={isDark}
            options={[
              { value: "auto", label: "Auto" },
              { value: "ask", label: "Ask first" },
            ]}
          />
        </div>

        <div className="py-[13px] flex items-center justify-between gap-[12px]">
          <div className="flex flex-col">
            <span className={`text-[13.5px] font-medium ${c.title}`}>
              Send emails &amp; Slack messages
            </span>
            <span className={`text-[12px] ${c.sub}`}>
              Vendor negotiations, invoice follow-ups &amp; investor drafts
            </span>
          </div>
          <StyledSelect
            ariaLabel="Send messages policy"
            value={state.policySendMessages}
            onChange={(v) =>
              onChange("policySendMessages", v as "draft-ask" | "auto")
            }
            isDark={isDark}
            options={[
              { value: "draft-ask", label: "Draft & Ask" },
              { value: "auto", label: "Auto" },
            ]}
          />
        </div>

        <div className="py-[13px] flex items-center justify-between gap-[12px]">
          <div className="flex flex-col">
            <span className={`text-[13.5px] font-medium ${c.title}`}>
              Submit startup program &amp; grant forms
            </span>
            <span className={`text-[12px] ${c.sub}`}>
              Pause on the final submit step for your review
            </span>
          </div>
          <StyledSelect
            ariaLabel="Submit applications policy"
            value={state.policySubmitApps}
            onChange={(v) =>
              onChange("policySubmitApps", v as "ask" | "auto")
            }
            isDark={isDark}
            options={[
              { value: "ask", label: "Ask before submit" },
              { value: "auto", label: "Auto" },
            ]}
          />
        </div>

        <div className="py-[13px] flex items-center justify-between gap-[12px]">
          <div className="flex flex-col">
            <span className={`text-[13.5px] font-medium ${c.title}`}>
              Pay, Buy, Transfer, Delete &amp; Card actions
            </span>
            <span className={`text-[12px] ${c.sub}`}>
              Deterministic 0 ms safety gate — cannot be bypassed
            </span>
          </div>
          <span
            className={`text-[12px] font-medium px-[10px] py-[4px] rounded-full shrink-0 ${c.badge}`}
          >
            Always ask
          </span>
        </div>
      </div>

      {/* Trusted Domains */}
      <div className="flex flex-col gap-[10px]">
        <span className={`text-[12.5px] font-medium ${c.heading}`}>
          Trusted Finance &amp; Portal Domains
        </span>
        <div className={`${c.card} p-[14px] flex flex-col gap-[10px]`}>
          <div className="flex flex-wrap gap-[6px]">
            {state.domainAllowlist.map((d) => (
              <span
                key={d}
                className={`px-[10px] py-[4px] rounded-full text-[12px] font-medium flex items-center gap-[6px] ${c.badge}`}
              >
                {d}
                <button
                  type="button"
                  aria-label={`Remove ${d}`}
                  onClick={() =>
                    onChange(
                      "domainAllowlist",
                      state.domainAllowlist.filter((x) => x !== d)
                    )
                  }
                  className="hover:text-[#DC2626]"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <form onSubmit={addDomain} className="flex items-center gap-[8px]">
            <input
              type="text"
              value={newDomain}
              onChange={(e) => setNewDomain(e.target.value)}
              placeholder="Add trusted domain (e.g. billing.vercel.com)"
              className={`flex-1 h-[32px] rounded-[9px] px-[10px] text-[12.5px] focus:outline-none ${c.innerInput}`}
            />
            <button
              type="submit"
              className="h-[32px] px-[13px] rounded-full bg-[#0082FB] text-white text-[12px] font-semibold hover:bg-[#0071DB] transition-colors"
            >
              Add
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
