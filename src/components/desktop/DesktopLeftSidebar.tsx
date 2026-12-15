"use client";

import React, { useState } from "react";
import Image from "next/image";
import {
  Briefcase,
  CalendarDays,
  GraduationCap,
  LayoutGrid,
  Lightbulb,
  MessageCircle,
  PanelLeft,
  Plus,
  Settings,
  ShoppingBag,
  SquareCheck,
  SquarePen,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { WhatsAppGlyph } from "./BrandIcons";
import type { DesktopSpace, DesktopTabId } from "./types";

interface DesktopLeftSidebarProps {
  activeTab: DesktopTabId;
  onSelectTab: (tab: DesktopTabId) => void;
  spaces: DesktopSpace[];
  activeSpaceId: string | null;
  onSelectSpace: (spaceId: string) => void;
  onCreateSpace: (name: string) => void;
  onCollapse: () => void;
  onOpenSearch: () => void;
  onNewChat: () => void;
  isSettingsOpen: boolean;
  onOpenSettings: () => void;
  onOpenMessagingSettings: () => void;
}

const NAV_TABS: Array<{
  id: DesktopTabId;
  label: string;
  icon: LucideIcon;
}> = [
  { id: "main-chat", label: "Main chat", icon: MessageCircle },
  { id: "ideas", label: "Ideas", icon: Lightbulb },
  { id: "goals", label: "Goals", icon: SquareCheck },
  { id: "library", label: "Library", icon: LayoutGrid },
];

function SpaceGlyph({ icon, color }: { icon: DesktopSpace["icon"]; color: string }) {
  const props = {
    className: "w-[13px] h-[13px]",
    style: { color },
    strokeWidth: 1.75,
  };
  switch (icon) {
    case "briefcase":
      return <Briefcase {...props} />;
    case "wallet":
      return <Wallet {...props} />;
    case "graduation-cap":
      return <GraduationCap {...props} />;
    case "calendar-days":
      return <CalendarDays {...props} />;
    case "shopping-bag":
      return <ShoppingBag {...props} />;
  }
}

export function DesktopLeftSidebar({
  activeTab,
  onSelectTab,
  spaces,
  activeSpaceId,
  onSelectSpace,
  onCreateSpace,
  onCollapse,
  onOpenSearch,
  onNewChat,
  isSettingsOpen,
  onOpenSettings,
  onOpenMessagingSettings,
}: DesktopLeftSidebarProps) {
  const [isAddingSpace, setIsAddingSpace] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState("");

  const handleAddSpaceSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newSpaceName.trim();
    if (!trimmed) {
      setIsAddingSpace(false);
      return;
    }
    onCreateSpace(trimmed);
    setNewSpaceName("");
    setIsAddingSpace(false);
  };

  return (
    <aside
      aria-label="Primary sidebar"
      className="w-[268px] shrink-0 h-full bg-[#FAFAFB] border-r border-[#ECEEF2] flex flex-col justify-between pt-[18px] px-[14px] pb-[14px] select-none"
    >
      {/* Top Navigation Stack */}
      <div className="flex flex-col gap-[18px] min-h-0 overflow-y-auto no-scrollbar">
        {/* Brand Header */}
        <div className="flex items-center justify-between px-[8px]">
          <div className="flex items-center gap-[8px]">
            <Image
              src="/brand-rico-mark-transparent.png"
              alt="Rico logo"
              width={24}
              height={24}
              unoptimized
              className="w-[24px] h-[24px] object-contain shrink-0"
            />
            <span className="text-[20px] leading-none font-bold tracking-[-0.5px] text-[#111318]">
              Rico
            </span>
          </div>
          <button
            type="button"
            onClick={onCollapse}
            aria-label="Collapse sidebar"
            className="w-[26px] h-[26px] -mr-[4px] rounded-[7px] flex items-center justify-center text-[#7A8291] hover:bg-[#ECEEF2] hover:text-[#111318] transition-colors"
          >
            <PanelLeft className="w-[16px] h-[16px]" strokeWidth={1.65} />
          </button>
        </div>

        {/* TABS Section */}
        <div className="flex flex-col gap-[3px]">
          <div className="text-[10px] font-semibold tracking-[0.8px] text-[#8E95A2] uppercase leading-[1.4] mb-[1px]">
            TABS
          </div>
          {NAV_TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id && activeSpaceId === null;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                className={`w-full h-[36px] rounded-[10px] px-[10px] flex items-center gap-[11px] text-left transition-colors ${
                  isActive
                    ? "bg-[#ECEEF2] text-[#111318] font-semibold"
                    : "bg-transparent text-[#2D333D] font-medium hover:bg-[#ECEEF2]/60"
                }`}
              >
                <Icon
                  className={`w-[16px] h-[16px] shrink-0 ${
                    isActive ? "text-[#111318]" : "text-[#5F6673]"
                  }`}
                  strokeWidth={isActive ? 1.85 : 1.65}
                />
                <span className="text-[14px] leading-none truncate">
                  {tab.label}
                </span>
              </button>
            );
          })}
        </div>

        {/* Divider 1 */}
        <div className="w-full h-[1px] bg-[#ECEEF2] shrink-0" />

        {/* SPACES Section */}
        <div className="flex flex-col gap-[3px]">
          <div className="text-[10px] font-semibold tracking-[0.8px] text-[#8E95A2] uppercase leading-[1.4] mb-[1px]">
            SPACES
          </div>
          {spaces.map((space) => {
            const isSelected = activeSpaceId === space.id;
            return (
              <button
                key={space.id}
                type="button"
                onClick={() => onSelectSpace(space.id)}
                className={`w-full h-[34px] rounded-[9px] px-[10px] flex items-center gap-[10px] text-left transition-colors ${
                  isSelected
                    ? "bg-[#ECEEF2] text-[#111318] font-semibold"
                    : "bg-transparent text-[#2D333D] font-medium hover:bg-[#ECEEF2]/60"
                }`}
              >
                <span className="w-[22px] h-[22px] rounded-[6px] bg-white border border-[#E5E7EB] flex items-center justify-center shrink-0">
                  <SpaceGlyph icon={space.icon} color={space.iconColor} />
                </span>
                <span className="text-[13.5px] leading-none truncate">
                  {space.name}
                </span>
              </button>
            );
          })}

          {isAddingSpace ? (
            <form
              onSubmit={handleAddSpaceSubmit}
              className="w-full h-[34px] rounded-[9px] px-[8px] flex items-center gap-[8px] bg-white border border-[#D4E4FC]"
            >
              <input
                type="text"
                autoFocus
                value={newSpaceName}
                onChange={(e) => setNewSpaceName(e.target.value)}
                onBlur={handleAddSpaceSubmit}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setNewSpaceName("");
                    setIsAddingSpace(false);
                  }
                }}
                placeholder="Space name..."
                className="w-full bg-transparent text-[13px] text-[#111318] placeholder:text-[#8E95A2] focus:outline-none"
              />
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setIsAddingSpace(true)}
              className="w-full h-[34px] rounded-[9px] px-[10px] flex items-center gap-[10px] text-left text-[#7A8291] hover:bg-[#ECEEF2]/60 hover:text-[#2D333D] transition-colors"
            >
              <span className="w-[22px] h-[22px] rounded-[6px] border border-dashed border-[#CBD2DC] flex items-center justify-center shrink-0">
                <Plus className="w-[12px] h-[12px] text-[#8E95A2]" strokeWidth={2} />
              </span>
              <span className="text-[13.5px] font-medium leading-none">
                Create a space
              </span>
            </button>
          )}
        </div>

        {/* Divider 2 */}
        <div className="w-full h-[1px] bg-[#ECEEF2] shrink-0" />

        {/* CHANNELS Section */}
        <div className="flex flex-col gap-[4px]">
          <div className="text-[10px] font-semibold tracking-[0.8px] text-[#8E95A2] uppercase leading-[1.4]">
            CHANNELS
          </div>
          <button
            type="button"
            onClick={onOpenMessagingSettings}
            className="w-full h-[34px] rounded-[9px] px-[10px] flex items-center justify-between hover:bg-[#ECEEF2]/60 transition-colors"
          >
            <span className="flex items-center gap-[10px] min-w-0">
              <span className="w-[20px] h-[20px] rounded-full bg-[#25D366] flex items-center justify-center shrink-0 text-white">
                <WhatsAppGlyph className="w-[12px] h-[12px]" />
              </span>
              <span className="text-[13.5px] font-medium text-[#2D333D] leading-none truncate">
                WhatsApp
              </span>
            </span>
            <span
              className="w-[6px] h-[6px] rounded-full bg-[#22C55E] shrink-0"
              aria-label="WhatsApp connected"
            />
          </button>
        </div>
      </div>

      {/* Bottom Controls */}
      <div className="flex items-center gap-[8px] pt-[12px] shrink-0">
        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Settings"
          aria-pressed={isSettingsOpen}
          className={`w-[36px] h-[36px] shrink-0 rounded-full border flex items-center justify-center transition-colors ${
            isSettingsOpen
              ? "bg-[#111318] border-[#111318] text-white shadow-sm"
              : "bg-white border-[#E5E7EB] text-[#374151] hover:bg-[#F3F4F6]"
          }`}
        >
          <Settings className="w-[16px] h-[16px]" strokeWidth={1.65} />
        </button>

        <button
          type="button"
          onClick={onOpenSearch}
          className="flex-1 h-[36px] rounded-full bg-[#F1F2F5] hover:bg-[#E8EAEE] px-[12px] flex items-center justify-between transition-colors"
        >
          <span className="text-[13px] font-normal text-[#8E95A2]">Search</span>
          <span className="text-[11px] font-normal text-[#9CA3AF]">⌘K</span>
        </button>

        <button
          type="button"
          onClick={onNewChat}
          aria-label="New side chat"
          className="w-[36px] h-[36px] shrink-0 rounded-full bg-white border border-[#E5E7EB] flex items-center justify-center text-[#374151] hover:bg-[#F3F4F6] transition-colors"
        >
          <SquarePen className="w-[15px] h-[15px]" strokeWidth={1.65} />
        </button>
      </div>
    </aside>
  );
}
