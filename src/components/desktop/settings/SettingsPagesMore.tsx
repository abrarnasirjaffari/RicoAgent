"use client";

import React, { useState } from "react";
import Image from "next/image";
import {
  AudioLines,
  Database,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Globe,
  Laptop,
  Mic,
  Plus,
  Shield,
  Smartphone,
} from "lucide-react";
import {
  ConnectorBrandIcon,
  TelegramGlyph,
  WhatsAppGlyph,
} from "../BrandIcons";
import {
  getSettingsThemeClasses,
  SettingsToggle,
  StyledSelect,
} from "./SettingsPagesCore";
import type { DesktopSettingsState } from "./types";

interface SettingsPageProps {
  state: DesktopSettingsState;
  onChange: <K extends keyof DesktopSettingsState>(
    key: K,
    value: DesktopSettingsState[K]
  ) => void;
  isDark: boolean;
}

/* ============================================================================
 * 7. MESSAGING CHANNELS PAGE
 * ============================================================================ */
export function MessagingSettingsPage({
  state,
  onChange,
  isDark,
}: SettingsPageProps) {
  const c = getSettingsThemeClasses(isDark);

  return (
    <div className="flex flex-col gap-[16px]">
      <p className={`text-[12.5px] leading-[1.45] ${c.sub}`}>
        Control your desktop Rico from your phone or another PC with zero cloud hosting. Approve payments, snap receipt photos, or send `/stop` remotely.
      </p>

      {/* Telegram Primary Day-1 */}
      <div className={`${c.card} p-[16px] flex flex-col gap-[12px]`}>
        <div className="flex items-center justify-between gap-[12px]">
          <div className="flex items-center gap-[12px]">
            <div className="w-[34px] h-[34px] rounded-full bg-[#229ED9] flex items-center justify-center shrink-0 text-white">
              <TelegramGlyph className="w-[16px] h-[16px]" />
            </div>
            <div className="flex flex-col">
              <span className={`text-[14px] font-medium ${c.title}`}>
                Telegram
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Local outbound long-polling · Token in {`{{vault:telegram_bot}}`}
              </span>
            </div>
          </div>
          <SettingsToggle
            checked={state.telegramEnabled}
            onToggle={() => onChange("telegramEnabled", !state.telegramEnabled)}
            isDark={isDark}
            label="Enable Telegram channel"
          />
        </div>
        {state.telegramEnabled && (
          <div className="grid grid-cols-2 gap-[8px]">
            <label className="flex flex-col gap-[4px]">
              <span className={`text-[11.5px] ${c.sub}`}>
                Allowed Telegram User ID
              </span>
              <input
                type="text"
                value={state.telegramUserId}
                onChange={(e) => onChange("telegramUserId", e.target.value)}
                className={`h-[32px] rounded-[8px] px-[10px] text-[12.5px] font-mono focus:outline-none ${c.innerInput}`}
              />
            </label>
            <div className="flex flex-col justify-end">
              <div
                className={`h-[32px] rounded-[8px] px-[10px] flex items-center gap-[6px] text-[12px] ${c.badge}`}
              >
                <span className="w-[6px] h-[6px] rounded-full bg-[#16A34A]" />
                Polling locally · Owner locked
              </div>
            </div>
          </div>
        )}
      </div>

      {/* WhatsApp Linked-Device Bridge */}
      <div
        className={`${c.card} p-[16px] flex items-center justify-between gap-[12px]`}
      >
        <div className="flex items-center gap-[12px]">
          <div className="w-[34px] h-[34px] rounded-full bg-[#25D366] flex items-center justify-center shrink-0 text-white">
            <WhatsAppGlyph className="w-[17px] h-[17px]" />
          </div>
          <div className="flex flex-col">
            <span className={`text-[14px] font-medium ${c.title}`}>
              WhatsApp
            </span>
            <span className={`text-[12px] ${c.sub}`}>
              {state.whatsappConnected
                ? "Linked locally · Ready for receipts, voice notes & approvals"
                : "Scan QR code inside Rico · Zero Meta Business API needed"}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={() =>
            onChange("whatsappConnected", !state.whatsappConnected)
          }
          className={`h-[32px] px-[14px] rounded-full text-[12.5px] font-semibold transition-colors flex items-center gap-[6px] shrink-0 ${
            state.whatsappConnected
              ? isDark
                ? "bg-[#3C3F45] text-[#F3F4F6]"
                : "bg-white border border-[#E2E5EC] text-[#111318]"
              : "bg-[#0082FB] text-white hover:bg-[#0071DB]"
          }`}
        >
          {state.whatsappConnected && (
            <span className="w-[6px] h-[6px] rounded-full bg-[#16A34A]" />
          )}
          {state.whatsappConnected ? "Connected" : "Link QR"}
        </button>
      </div>

      {/* Extensible ChannelBridge */}
      <div
        className={`${c.card} px-[16px] py-[4px] flex flex-col divide-y ${c.divideClass}`}
      >
        <div className="py-[12px] flex items-center justify-between gap-[12px]">
          <div className="flex items-center gap-[11px]">
            <div
              className={`w-[32px] h-[32px] rounded-[9px] flex items-center justify-center shrink-0 ${c.iconBox}`}
            >
              <ConnectorBrandIcon id="slack" className="w-[17px] h-[17px]" />
            </div>
            <div className="flex flex-col">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                Slack Bridge
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Approve startup spend directly from your finance channel
              </span>
            </div>
          </div>
          <SettingsToggle
            checked={state.slackBridgeEnabled}
            onToggle={() =>
              onChange("slackBridgeEnabled", !state.slackBridgeEnabled)
            }
            isDark={isDark}
            label="Enable Slack bridge"
          />
        </div>

        <div className="py-[12px] flex items-center justify-between gap-[12px]">
          <div className="flex items-center gap-[11px]">
            <div
              className={`w-[32px] h-[32px] rounded-[9px] flex items-center justify-center shrink-0 text-[#5865F2] ${c.iconBox}`}
            >
              <ConnectorBrandIcon id="discord" className="w-[17px] h-[17px]" />
            </div>
            <div className="flex flex-col">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                Discord Bridge
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Private DM commands &amp; price-drop alerts
              </span>
            </div>
          </div>
          <SettingsToggle
            checked={state.discordBridgeEnabled}
            onToggle={() =>
              onChange("discordBridgeEnabled", !state.discordBridgeEnabled)
            }
            isDark={isDark}
            label="Enable Discord bridge"
          />
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 8. DEVICES PAGE
 * ============================================================================ */
export function DevicesSettingsPage({ state, isDark }: SettingsPageProps) {
  const c = getSettingsThemeClasses(isDark);
  const [updateCheckStatus, setUpdateCheckStatus] = useState(
    "Up to date · v0.1.0"
  );

  return (
    <div className="flex flex-col gap-[18px]">
      <div
        className={`${c.card} px-[16px] py-[4px] flex flex-col divide-y ${c.divideClass}`}
      >
        <div className="py-[13px] flex items-center justify-between gap-[12px]">
          <div className="flex items-center gap-[12px]">
            <div
              className={`w-[34px] h-[34px] rounded-[9px] flex items-center justify-center shrink-0 ${c.iconBox}`}
            >
              <Laptop className="w-[16px] h-[16px]" strokeWidth={1.65} />
            </div>
            <div className="flex flex-col">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                This Windows PC
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Local Desktop Runtime · 127.0.0.1:3000 · Local scheduler active
              </span>
            </div>
          </div>
          <span className={`text-[12px] font-medium flex items-center gap-[5px] ${c.sub}`}>
            <span className="w-[6px] h-[6px] rounded-full bg-[#16A34A]" />
            Active
          </span>
        </div>

        <div className="py-[13px] flex items-center justify-between gap-[12px]">
          <div className="flex items-center gap-[12px]">
            <div
              className={`w-[34px] h-[34px] rounded-[9px] flex items-center justify-center shrink-0 ${c.iconBox}`}
            >
              <Globe className="w-[16px] h-[16px]" strokeWidth={1.65} />
            </div>
            <div className="flex flex-col">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                Chromium Extension (MV3)
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                {state.extensionPaired
                  ? "Paired over local loopback · Live Control ready"
                  : "Not paired — enable under Browser settings"}
              </span>
            </div>
          </div>
          <span className={`text-[12px] font-medium flex items-center gap-[5px] ${c.sub}`}>
            <span
              className={`w-[6px] h-[6px] rounded-full ${
                state.extensionPaired ? "bg-[#16A34A]" : "bg-[#9CA3AF]"
              }`}
            />
            {state.extensionPaired ? "Paired" : "Offline"}
          </span>
        </div>

        <div className="py-[13px] flex items-center justify-between gap-[12px]">
          <div className="flex items-center gap-[12px]">
            <div
              className={`w-[34px] h-[34px] rounded-[9px] flex items-center justify-center shrink-0 ${c.iconBox}`}
            >
              <Smartphone className="w-[16px] h-[16px]" strokeWidth={1.65} />
            </div>
            <div className="flex flex-col">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                Mobile Companion (WhatsApp / Telegram)
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Remote chat, receipts &amp; 1-tap approvals
              </span>
            </div>
          </div>
          <span className={`text-[12px] font-medium flex items-center gap-[5px] ${c.sub}`}>
            <span className="w-[6px] h-[6px] rounded-full bg-[#16A34A]" />
            Linked
          </span>
        </div>
      </div>

      {/* Auto-Updater */}
      <div
        className={`${c.card} p-[16px] flex items-center justify-between gap-[12px]`}
      >
        <div className="flex flex-col gap-[2px]">
          <span className={`text-[13.5px] font-medium ${c.title}`}>
            Desktop Updates &amp; Local Catalogs
          </span>
          <span className={`text-[12px] ${c.sub}`}>
            {updateCheckStatus} · Startup Programs &amp; Investors synced locally
          </span>
        </div>
        <button
          type="button"
          onClick={() =>
            setUpdateCheckStatus("Checked just now · Everything up to date")
          }
          className="h-[32px] px-[14px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-white text-[12px] font-semibold flex items-center gap-[6px] transition-colors shrink-0"
        >
          <Download className="w-[13px] h-[13px]" strokeWidth={1.85} />
          Check updates
        </button>
      </div>
    </div>
  );
}

/* ============================================================================
 * 9. DATA CONTROLS PAGE (MEMORY.md, SOUL.md, Watched Folders)
 * ============================================================================ */
export function DataControlsSettingsPage({
  state,
  onChange,
  isDark,
}: SettingsPageProps) {
  const c = getSettingsThemeClasses(isDark);
  const [activeDoc, setActiveDoc] = useState<"memory" | "soul">("memory");
  const [folderInput, setFolderInput] = useState("");

  const addFolder = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = folderInput.trim();
    if (!cleaned || state.watchedFolders.includes(cleaned)) return;
    onChange("watchedFolders", [...state.watchedFolders, cleaned]);
    setFolderInput("");
  };

  return (
    <div className="flex flex-col gap-[18px]">
      <div
        className={`${c.card} p-[16px] flex items-center justify-between gap-[12px]`}
      >
        <div className="flex items-center gap-[12px]">
          <div
            className={`w-[34px] h-[34px] rounded-[9px] flex items-center justify-center shrink-0 ${c.iconBox}`}
          >
            <Database className="w-[16px] h-[16px]" strokeWidth={1.65} />
          </div>
          <div className="flex flex-col">
            <span className={`text-[13.5px] font-medium ${c.title}`}>
              Local SQLite Ledger &amp; Audit Trail
            </span>
            <span className={`text-[12px] ${c.sub}`}>
              Stored strictly on your disk · Zero cloud database required
            </span>
          </div>
        </div>
        <span
          className={`text-[12px] px-[10px] py-[4px] rounded-full font-mono ${c.badge}`}
        >
          rico.local.db
        </span>
      </div>

      {/* MEMORY.md & SOUL.md Live Editor */}
      <div className="flex flex-col gap-[10px]">
        <div className="flex items-center justify-between">
          <span className={`text-[12.5px] font-medium ${c.heading}`}>
            Local Memory &amp; Identity Files
          </span>
          <div className={`rounded-full p-[2px] flex gap-[2px] ${c.pillTrack}`}>
            <button
              type="button"
              onClick={() => setActiveDoc("memory")}
              className={`px-[12px] py-[4px] rounded-full text-[12px] font-semibold transition-colors ${
                activeDoc === "memory" ? c.pillActive : c.pillIdle
              }`}
            >
              MEMORY.md
            </button>
            <button
              type="button"
              onClick={() => setActiveDoc("soul")}
              className={`px-[12px] py-[4px] rounded-full text-[12px] font-semibold transition-colors ${
                activeDoc === "soul" ? c.pillActive : c.pillIdle
              }`}
            >
              SOUL.md
            </button>
          </div>
        </div>

        <div className={`${c.card} p-[12px] flex flex-col gap-[8px]`}>
          <div className="flex items-center gap-[6px]">
            <FileText className={`w-[13.5px] h-[13.5px] ${c.sub}`} strokeWidth={1.65} />
            <span className={`text-[12px] ${c.sub}`}>
              {activeDoc === "memory"
                ? "Powers startup program eligibility, investor matching & form auto-fill"
                : "Defines Rico's tone, CFO guardrails & operating rules"}
            </span>
          </div>
          <textarea
            rows={6}
            value={activeDoc === "memory" ? state.memoryMd : state.soulMd}
            onChange={(e) =>
              onChange(
                activeDoc === "memory" ? "memoryMd" : "soulMd",
                e.target.value
              )
            }
            className={`w-full rounded-[10px] p-[11px] text-[12.5px] font-mono leading-[1.48] resize-none focus:outline-none ${c.innerInput}`}
          />
        </div>
      </div>

      {/* Watched Folders */}
      <div className="flex flex-col gap-[8px]">
        <span className={`text-[12.5px] font-medium ${c.heading}`}>
          Watched Invoice &amp; Receipt Folders
        </span>
        <div className={`${c.card} p-[14px] flex flex-col gap-[10px]`}>
          <div className="flex flex-col gap-[8px]">
            {state.watchedFolders.map((folder) => (
              <div
                key={folder}
                className="flex items-center justify-between text-[12.5px]"
              >
                <span className={`flex items-center gap-[8px] font-mono ${c.title}`}>
                  <FolderOpen className={`w-[14px] h-[14px] ${c.sub}`} strokeWidth={1.65} />
                  {folder}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onChange(
                      "watchedFolders",
                      state.watchedFolders.filter((f) => f !== folder)
                    )
                  }
                  className={`text-[12px] ${c.sub} hover:text-[#DC2626]`}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
          <form onSubmit={addFolder} className="flex items-center gap-[8px]">
            <input
              type="text"
              value={folderInput}
              onChange={(e) => setFolderInput(e.target.value)}
              placeholder="Add folder path (e.g. ~/Documents/Receipts)"
              className={`flex-1 h-[32px] rounded-[8px] px-[10px] text-[12.5px] focus:outline-none ${c.innerInput}`}
            />
            <button
              type="submit"
              className="h-[32px] px-[13px] rounded-full bg-[#0082FB] text-white text-[12px] font-semibold flex items-center gap-[4px]"
            >
              <Plus className="w-[13px] h-[13px]" strokeWidth={2} />
              Watch
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 10. VOICE AND AVATAR PAGE
 * ============================================================================ */
export function VoiceAvatarSettingsPage({
  state,
  onChange,
  isDark,
}: SettingsPageProps) {
  const c = getSettingsThemeClasses(isDark);

  return (
    <div className="flex flex-col gap-[18px]">
      <div className={`${c.card} p-[16px] flex items-center gap-[15px]`}>
        <div className="w-[60px] h-[60px] rounded-full border border-[#ECEEF2] bg-gradient-to-b from-[#F8F9FB] to-[#EBEEF3] p-[7px] flex items-center justify-center shrink-0">
          <Image
            src="/brand-rico-mark-transparent.png"
            alt="Rico avatar"
            width={46}
            height={46}
            unoptimized
            className="w-full h-full object-contain"
          />
        </div>
        <div className="flex flex-col gap-[3px]">
          <span className={`text-[15px] font-semibold ${c.title}`}>
            Rico Live Voice
          </span>
          <span className={`text-[12.5px] ${c.sub}`}>
            Real-time voice + active browser vision via gemini-4-live
          </span>
        </div>
      </div>

      <div
        className={`${c.card} px-[18px] py-[4px] flex flex-col divide-y ${c.divideClass}`}
      >
        <div className="py-[13px] flex items-center justify-between gap-[12px]">
          <div className="flex items-center gap-[10px]">
            <AudioLines className={`w-[15.5px] h-[15.5px] ${c.sub}`} strokeWidth={1.65} />
            <div className="flex flex-col">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                Voice Preset
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Tone used during Live Voice &amp; Call sessions
              </span>
            </div>
          </div>
          <StyledSelect
            ariaLabel="Voice preset"
            value={state.voicePreset}
            onChange={(v) => onChange("voicePreset", v)}
            isDark={isDark}
            options={[
              { value: "Kore (Calm Executive)", label: "Kore (Calm Executive)" },
              { value: "Puck (Fast & Crisp)", label: "Puck (Fast & Crisp)" },
              { value: "Aoede (Warm Co-Pilot)", label: "Aoede (Warm Co-Pilot)" },
            ]}
          />
        </div>

        <div className="py-[13px] flex items-center justify-between gap-[12px]">
          <div className="flex items-center gap-[10px]">
            <Mic className={`w-[15.5px] h-[15.5px] ${c.sub}`} strokeWidth={1.65} />
            <div className="flex flex-col">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                Listening Mode
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Push-to-talk keeps audio quiet when idle
              </span>
            </div>
          </div>
          <StyledSelect
            ariaLabel="Listening mode"
            value={state.voiceMode}
            onChange={(v) =>
              onChange("voiceMode", v as "push-to-talk" | "always-on")
            }
            isDark={isDark}
            options={[
              { value: "push-to-talk", label: "Push-to-talk" },
              { value: "always-on", label: "Always listening" },
            ]}
          />
        </div>

        <div className="py-[13px] flex items-center justify-between gap-[12px]">
          <div className="flex flex-col">
            <span className={`text-[13.5px] font-medium ${c.title}`}>
              Change-Gated Frame Streaming
            </span>
            <span className={`text-[12px] ${c.sub}`}>
              Sends browser frames only while speaking or when the page updates
            </span>
          </div>
          <SettingsToggle
            checked={state.tokenSaverFrameDiff}
            onToggle={() =>
              onChange("tokenSaverFrameDiff", !state.tokenSaverFrameDiff)
            }
            isDark={isDark}
            label="Change-gated frame streaming"
          />
        </div>

        <div className="py-[13px] flex items-center justify-between gap-[12px]">
          <div className="flex flex-col">
            <span className={`text-[13.5px] font-medium ${c.title}`}>
              Instant Barge-In Interrupt
            </span>
            <span className={`text-[12px] ${c.sub}`}>
              Start speaking anytime to interrupt Rico mid-sentence
            </span>
          </div>
          <SettingsToggle
            checked={state.bargeInInterrupt}
            onToggle={() =>
              onChange("bargeInInterrupt", !state.bargeInInterrupt)
            }
            isDark={isDark}
            label="Instant barge-in interrupt"
          />
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 11. HELP & SUPPORT PAGE
 * ============================================================================ */
export function HelpSupportSettingsPage({
  isDark,
  onReplayOnboarding,
}: Pick<SettingsPageProps, "isDark"> & {
  onReplayOnboarding?: () => void;
}) {
  const c = getSettingsThemeClasses(isDark);
  const shortcuts = [
    { keys: "⌘K / Ctrl+K", desc: "Quick search across spaces, chats & actions" },
    { keys: "Esc  Esc", desc: "Global emergency kill switch — halts all browser tasks" },
    { keys: "Move mouse", desc: "Instant takeover while Rico is controlling your browser" },
  ];

  return (
    <div className="flex flex-col gap-[18px]">
      <div className="flex flex-col gap-[10px]">
        <span className={`text-[12.5px] font-medium ${c.heading}`}>
          Keyboard &amp; Safety Shortcuts
        </span>
        <div
          className={`${c.card} px-[16px] py-[4px] flex flex-col divide-y ${c.divideClass}`}
        >
          {shortcuts.map((s) => (
            <div
              key={s.keys}
              className="py-[12px] flex items-center justify-between gap-[12px]"
            >
              <span className={`text-[13px] ${c.title}`}>{s.desc}</span>
              <kbd
                className={`px-[9px] py-[3px] rounded-[7px] text-[11.5px] font-mono shrink-0 ${c.badge}`}
              >
                {s.keys}
              </kbd>
            </div>
          ))}
        </div>
      </div>

      <div
        className={`${c.card} px-[16px] py-[4px] flex flex-col divide-y ${c.divideClass}`}
      >
        {onReplayOnboarding && (
          <div className="py-[13px] flex items-center justify-between gap-[12px]">
            <div className="flex flex-col">
              <span className={`text-[13.5px] font-medium ${c.title}`}>
                60-Second Local Setup Wizard
              </span>
              <span className={`text-[12px] ${c.sub}`}>
                Re-run onboarding for space role, AI brain, and browser pairing
              </span>
            </div>
            <button
              type="button"
              onClick={onReplayOnboarding}
              className="h-[32px] px-[14px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-white text-[12px] font-semibold transition-colors shrink-0 cursor-pointer"
            >
              Run setup
            </button>
          </div>
        )}
        {[
          {
            label: "Rico Documentation & Playbooks",
            href: "https://ricoagent.tech/docs",
          },
          {
            label: "Report an Issue on GitHub",
            href: "https://github.com/abrarnasirjaffari/RicoAgent/issues",
          },
        ].map((link) => (
          <a
            key={link.label}
            href={link.href}
            target="_blank"
            rel="noreferrer"
            className="py-[13px] flex items-center justify-between hover:opacity-80 transition-opacity"
          >
            <span className={`text-[13.5px] font-medium ${c.title}`}>
              {link.label}
            </span>
            <ExternalLink className={`w-[14.5px] h-[14.5px] ${c.sub}`} strokeWidth={1.65} />
          </a>
        ))}
      </div>
    </div>
  );
}

/* ============================================================================
 * 12. LEGAL INFO PAGE
 * ============================================================================ */
export function LegalInfoSettingsPage({
  isDark,
}: Pick<SettingsPageProps, "isDark">) {
  const c = getSettingsThemeClasses(isDark);

  return (
    <div className="flex flex-col gap-[16px]">
      <div className={`${c.card} p-[18px] flex flex-col gap-[10px]`}>
        <div className="flex items-center gap-[8px]">
          <Shield className={`w-[16px] h-[16px] ${c.title}`} strokeWidth={1.65} />
          <span className={`text-[14px] font-semibold ${c.title}`}>
            Local-First Privacy Charter
          </span>
        </div>
        <p className={`text-[12.5px] leading-[1.55] ${c.sub}`}>
          Rico runs locally on your computer. Your SQLite ledger, receipts, MEMORY.md, SOUL.md, and OS Keystore credentials stay on your hardware unless you explicitly send a prompt to your chosen AI provider.
        </p>
        <p className={`text-[12.5px] leading-[1.55] ${c.sub}`}>
          Credentials stored in the Agent-Blind Local Vault are bound to your OS keystore (Windows DPAPI / Linux libsecret) and are never readable by the AI model or written to logs.
        </p>
      </div>

      <div
        className={`${c.card} px-[18px] py-[14px] flex items-center justify-between`}
      >
        <span className={`text-[13.5px] font-medium ${c.title}`}>
          Version &amp; License
        </span>
        <span className={`text-[12.5px] font-mono ${c.sub}`}>
          Rico Desktop v0.1.0 · Open Source
        </span>
      </div>
    </div>
  );
}
