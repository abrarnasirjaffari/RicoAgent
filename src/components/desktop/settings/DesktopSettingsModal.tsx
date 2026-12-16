"use client";

import React, { useEffect } from "react";
import {
  AudioLines,
  Globe,
  Hand,
  Info,
  LayoutGrid,
  Lock,
  MessageCircle,
  RotateCcw,
  Settings,
  Shield,
  ShieldCheck,
  Smartphone,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  BrowserSettingsPage,
  ConnectorsSettingsPage,
  GeneralSettingsPage,
  PermissionsSettingsPage,
  SecureStoreSettingsPage,
  WalletSettingsPage,
} from "./SettingsPagesCore";
import {
  DataControlsSettingsPage,
  DevicesSettingsPage,
  HelpSupportSettingsPage,
  LegalInfoSettingsPage,
  MessagingSettingsPage,
  VoiceAvatarSettingsPage,
} from "./SettingsPagesMore";
import type { AuthUser } from "@/lib/auth/types";
import type { DesktopSettingsState, SettingsSectionId } from "./types";

interface DesktopSettingsModalProps {
  isOpen: boolean;
  activeSection: SettingsSectionId;
  onSelectSection: (section: SettingsSectionId) => void;
  state: DesktopSettingsState;
  onChange: <K extends keyof DesktopSettingsState>(
    key: K,
    value: DesktopSettingsState[K]
  ) => void;
  authUser?: AuthUser | null;
  onSignOut?: () => void;
  onResetDefaults: () => void;
  onReplayOnboarding?: () => void;
  onClose: () => void;
}

const SETTINGS_NAV: Array<{
  id: SettingsSectionId;
  label: string;
  icon: LucideIcon;
}> = [
  { id: "general", label: "General", icon: Settings },
  { id: "browser", label: "Browser", icon: Globe },
  { id: "connectors", label: "Connectors", icon: LayoutGrid },
  { id: "wallet", label: "Wallet", icon: Wallet },
  { id: "secure-store", label: "Secure store", icon: ShieldCheck },
  { id: "permissions", label: "Permissions", icon: Hand },
  { id: "messaging", label: "Messaging channels", icon: MessageCircle },
  { id: "devices", label: "Devices", icon: Smartphone },
  { id: "data-controls", label: "Data controls", icon: Lock },
  { id: "voice-avatar", label: "Voice and avatar", icon: AudioLines },
  { id: "help-support", label: "Help & support", icon: Info },
  { id: "legal-info", label: "Legal info", icon: Shield },
];

export function DesktopSettingsModal({
  isOpen,
  activeSection,
  onSelectSection,
  state,
  onChange,
  authUser,
  onSignOut,
  onResetDefaults,
  onReplayOnboarding,
  onClose,
}: DesktopSettingsModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const isDark = state.themeMode === "dark";
  const currentNav =
    SETTINGS_NAV.find((n) => n.id === activeSection) ?? SETTINGS_NAV[0];

  const renderSection = () => {
    switch (activeSection) {
      case "general":
        return (
          <GeneralSettingsPage
            state={state}
            onChange={onChange}
            isDark={isDark}
            authUser={authUser}
            onSignOut={onSignOut}
          />
        );
      case "browser":
        return (
          <BrowserSettingsPage state={state} onChange={onChange} isDark={isDark} />
        );
      case "connectors":
        return (
          <ConnectorsSettingsPage
            state={state}
            onChange={onChange}
            isDark={isDark}
          />
        );
      case "wallet":
        return (
          <WalletSettingsPage state={state} onChange={onChange} isDark={isDark} />
        );
      case "secure-store":
        return (
          <SecureStoreSettingsPage
            state={state}
            onChange={onChange}
            isDark={isDark}
          />
        );
      case "permissions":
        return (
          <PermissionsSettingsPage
            state={state}
            onChange={onChange}
            isDark={isDark}
          />
        );
      case "messaging":
        return (
          <MessagingSettingsPage
            state={state}
            onChange={onChange}
            isDark={isDark}
          />
        );
      case "devices":
        return (
          <DevicesSettingsPage state={state} onChange={onChange} isDark={isDark} />
        );
      case "data-controls":
        return (
          <DataControlsSettingsPage
            state={state}
            onChange={onChange}
            isDark={isDark}
          />
        );
      case "voice-avatar":
        return (
          <VoiceAvatarSettingsPage
            state={state}
            onChange={onChange}
            isDark={isDark}
          />
        );
      case "help-support":
        return (
          <HelpSupportSettingsPage
            isDark={isDark}
            onReplayOnboarding={onReplayOnboarding}
          />
        );
      case "legal-info":
        return <LegalInfoSettingsPage isDark={isDark} />;
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Rico Settings"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-[3px] flex items-center justify-center p-[20px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-[840px] h-[min(680px,88vh)] rounded-[20px] flex overflow-hidden border transition-colors ${
          isDark
            ? "bg-[#232426] border-[#34363A] shadow-[0_24px_64px_rgba(0,0,0,0.5)]"
            : "bg-[#FFFFFF] border-[#E2E5EC] shadow-[0_24px_64px_rgba(15,23,42,0.16)]"
        }`}
      >
        {/* Settings Left Sidebar (230px — exact lflOe width) */}
        <nav
          aria-label="Settings sections"
          className={`w-[230px] shrink-0 h-full flex flex-col justify-between pt-[22px] px-[14px] pb-[18px] border-r select-none ${
            isDark
              ? "bg-[#232426] border-[#313337]"
              : "bg-[#FAFAFB] border-[#ECEEF2]"
          }`}
        >
          <div className="flex flex-col gap-[16px] min-h-0 overflow-y-auto no-scrollbar">
            <div className="px-[10px]">
              <h2
                className={`text-[18px] font-bold tracking-[-0.3px] leading-none ${
                  isDark ? "text-white" : "text-[#111318]"
                }`}
              >
                Settings
              </h2>
            </div>

            <div className="flex flex-col gap-[2px]">
              {SETTINGS_NAV.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectSection(item.id)}
                    className={`w-full h-[36px] rounded-[10px] px-[12px] flex items-center gap-[11px] text-left transition-colors ${
                      active
                        ? isDark
                          ? "bg-[#3A3C40] text-white font-medium"
                          : "bg-[#ECEEF2] text-[#111318] font-semibold"
                        : isDark
                          ? "bg-transparent text-[#E5E7EB] font-normal hover:bg-[#313337]"
                          : "bg-transparent text-[#2D333D] font-medium hover:bg-[#ECEEF2]/60"
                    }`}
                  >
                    <Icon
                      className={`w-[15.5px] h-[15.5px] shrink-0 ${
                        active
                          ? isDark
                            ? "text-white"
                            : "text-[#111318]"
                          : isDark
                            ? "text-[#A1A6AF]"
                            : "text-[#5F6673]"
                      }`}
                      strokeWidth={active ? 1.85 : 1.6}
                    />
                    <span className="text-[13.5px] leading-none truncate">
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={onResetDefaults}
            className={`w-full h-[36px] rounded-[10px] px-[12px] flex items-center gap-[11px] text-left transition-colors shrink-0 ${
              isDark
                ? "text-[#E5E7EB] hover:bg-[#313337]"
                : "text-[#5F6673] hover:bg-[#ECEEF2]/60 hover:text-[#111318]"
            }`}
          >
            <RotateCcw className="w-[15px] h-[15px] shrink-0" strokeWidth={1.8} />
            <span className="text-[13.5px] font-normal leading-none">
              Reset defaults
            </span>
          </button>
        </nav>

        {/* Settings Right Content Pane */}
        <div
          className={`flex-1 min-w-0 h-full flex flex-col ${
            isDark ? "bg-[#232426]" : "bg-[#FFFFFF]"
          }`}
        >
          {/* Header Row */}
          <div className="px-[26px] pt-[22px] pb-[14px] flex items-center justify-between shrink-0">
            <h3
              className={`text-[18px] font-bold tracking-[-0.3px] leading-none ${
                isDark ? "text-white" : "text-[#111318]"
              }`}
            >
              {currentNav.label}
            </h3>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close settings"
              className={`w-[30px] h-[30px] rounded-full flex items-center justify-center transition-colors ${
                isDark
                  ? "bg-[#36383C] text-[#E5E7EB] hover:bg-[#45484E]"
                  : "bg-[#F3F4F6] text-[#374151] hover:bg-[#E5E7EB]"
              }`}
            >
              <X className="w-[15px] h-[15px]" strokeWidth={2} />
            </button>
          </div>

          {/* Scrollable Page Body */}
          <div className="flex-1 min-h-0 overflow-y-auto rico-scroller px-[26px] pb-[24px]">
            {renderSection()}
          </div>
        </div>
      </div>
    </div>
  );
}
