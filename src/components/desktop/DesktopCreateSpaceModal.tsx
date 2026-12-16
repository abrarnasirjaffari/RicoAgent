"use client";

import React, { useEffect, useState } from "react";
import {
  Briefcase,
  CalendarDays,
  Check,
  GraduationCap,
  Plus,
  ShoppingBag,
  Wallet,
  X,
} from "lucide-react";
import { SPACE_TEMPLATES } from "./spaceTemplates";
import type { DesktopSpace, SpaceTemplateId } from "./types";

interface DesktopCreateSpaceModalProps {
  isOpen: boolean;
  isDark?: boolean;
  existingSpaces: DesktopSpace[];
  onAddTemplateSpace: (templateId: SpaceTemplateId) => void;
  onCreateCustomSpace: (
    name: string,
    theme: DesktopSpace["theme"]
  ) => void;
  onClose: () => void;
}

const THEME_SWATCHES: Array<{
  id: DesktopSpace["theme"];
  label: string;
  color: string;
}> = [
  { id: "forest", label: "Forest", color: "#1B3A32" },
  { id: "navy", label: "Navy", color: "#1C293B" },
  { id: "slate", label: "Slate", color: "#252A36" },
  { id: "linen", label: "Warm Linen", color: "#D97706" },
];

function TemplateIcon({
  icon,
  color,
}: {
  icon: DesktopSpace["icon"];
  color: string;
}) {
  const props = {
    className: "w-[17px] h-[17px]",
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

export function DesktopCreateSpaceModal({
  isOpen,
  isDark = false,
  existingSpaces,
  onAddTemplateSpace,
  onCreateCustomSpace,
  onClose,
}: DesktopCreateSpaceModalProps) {
  const [customName, setCustomName] = useState("");
  const [selectedTheme, setSelectedTheme] =
    useState<DesktopSpace["theme"]>("forest");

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

  const existingTemplateIds = new Set(
    existingSpaces.map((s) => s.templateId || s.id)
  );

  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = customName.trim();
    if (!cleaned) return;
    onCreateCustomSpace(cleaned, selectedTheme);
    setCustomName("");
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Create a space"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-[3px] flex items-center justify-center p-[20px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-[540px] rounded-[22px] border p-[24px] flex flex-col gap-[20px] transition-colors ${
          isDark
            ? "bg-[#232426] border-[#34363A] text-white shadow-[0_24px_64px_rgba(0,0,0,0.55)]"
            : "bg-white border-[#E5E7EB] text-[#111318] shadow-[0_24px_64px_rgba(15,23,42,0.16)]"
        }`}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-[12px]">
          <div className="flex flex-col gap-[4px]">
            <h2 className="text-[19px] font-bold tracking-[-0.35px] leading-tight">
              Add a Space
            </h2>
            <p
              className={`text-[13px] leading-[1.45] ${
                isDark ? "text-[#9A9EA6]" : "text-[#6B7280]"
              }`}
            >
              Every Space stays isolated with its own MEMORY.md, receipts, and
              budget guardrail — nothing gets mixed.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close add space dialog"
            className={`w-[30px] h-[30px] rounded-full flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
              isDark
                ? "bg-[#34363A] text-[#E5E7EB] hover:bg-[#43464C]"
                : "bg-[#F3F4F6] text-[#4B5563] hover:bg-[#E5E7EB]"
            }`}
          >
            <X className="w-[15px] h-[15px]" />
          </button>
        </div>

        {/* Ready-Made Templates */}
        <div className="flex flex-col gap-[9px]">
          <span
            className={`text-[11.5px] font-semibold uppercase tracking-[0.06em] ${
              isDark ? "text-[#9A9EA6]" : "text-[#6B7280]"
            }`}
          >
            Starter Templates
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-[9px]">
            {SPACE_TEMPLATES.map((tpl) => {
              const alreadyAdded = existingTemplateIds.has(tpl.id);
              return (
                <button
                  key={tpl.id}
                  type="button"
                  disabled={alreadyAdded}
                  onClick={() => {
                    onAddTemplateSpace(tpl.id);
                    onClose();
                  }}
                  className={`rounded-[14px] border p-[13px] text-left flex flex-col gap-[8px] transition-all ${
                    alreadyAdded
                      ? isDark
                        ? "bg-[#1F2024] border-[#313337] opacity-60 cursor-not-allowed"
                        : "bg-[#F8F9FA] border-[#EAECEF] opacity-65 cursor-not-allowed"
                      : isDark
                        ? "bg-[#2C2E32] border-[#3A3D42] hover:border-[#0082FB] cursor-pointer"
                        : "bg-[#FAFAFB] border-[#EAECEF] hover:border-[#0082FB] hover:bg-[#F4F9FF] cursor-pointer"
                  }`}
                >
                  <div className="flex items-center justify-between gap-[8px]">
                    <div
                      className={`w-[32px] h-[32px] rounded-[9px] border flex items-center justify-center shrink-0 ${
                        isDark
                          ? "bg-[#232426] border-[#3A3D42]"
                          : "bg-white border-[#E5E7EB]"
                      }`}
                    >
                      <TemplateIcon icon={tpl.icon} color={tpl.iconColor} />
                    </div>
                    {alreadyAdded ? (
                      <span className="inline-flex items-center gap-[4px] text-[11px] font-semibold text-[#16A34A]">
                        <Check className="w-[12px] h-[12px]" strokeWidth={2.5} />
                        Added
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-[3px] text-[11.5px] font-semibold text-[#0082FB]">
                        <Plus className="w-[12px] h-[12px]" strokeWidth={2.2} />
                        Add
                      </span>
                    )}
                  </div>
                  <div className="flex flex-col gap-[2px]">
                    <span className="text-[13.5px] font-semibold leading-snug">
                      {tpl.name}
                    </span>
                    <span
                      className={`text-[12px] leading-[1.35] ${
                        isDark ? "text-[#9A9EA6]" : "text-[#6B7280]"
                      }`}
                    >
                      {tpl.shortDesc}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Or Blank Custom Space */}
        <form
          onSubmit={handleCustomSubmit}
          className={`rounded-[15px] border p-[14px] flex flex-col gap-[11px] ${
            isDark
              ? "bg-[#2C2E32] border-[#3A3D42]"
              : "bg-[#F8F9FA] border-[#EAECEF]"
          }`}
        >
          <span
            className={`text-[12px] font-semibold ${
              isDark ? "text-[#E5E7EB]" : "text-[#2D333D]"
            }`}
          >
            Or create a blank custom Space
          </span>
          <div className="flex items-center gap-[8px]">
            <input
              type="text"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="e.g. Side Project, Family Budget, Travel 2026..."
              className={`flex-1 h-[38px] rounded-[10px] border px-[12px] text-[13px] focus:outline-none focus:border-[#0082FB] ${
                isDark
                  ? "bg-[#1D1E21] border-[#3E4147] text-white placeholder:text-[#6E737D]"
                  : "bg-white border-[#E2E5EC] text-[#111318] placeholder:text-[#9CA3AF]"
              }`}
            />
            <button
              type="submit"
              disabled={!customName.trim()}
              className="h-[38px] px-[16px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] disabled:opacity-45 text-white text-[13px] font-semibold transition-colors shrink-0 cursor-pointer"
            >
              Create
            </button>
          </div>
          <div className="flex items-center gap-[8px]">
            <span
              className={`text-[11.5px] ${
                isDark ? "text-[#9A9EA6]" : "text-[#6B7280]"
              }`}
            >
              Color theme:
            </span>
            {THEME_SWATCHES.map((sw) => {
              const active = selectedTheme === sw.id;
              return (
                <button
                  key={sw.id}
                  type="button"
                  title={sw.label}
                  aria-label={`Select ${sw.label} theme`}
                  onClick={() => setSelectedTheme(sw.id)}
                  className={`w-[20px] h-[20px] rounded-full transition-transform cursor-pointer ${
                    active ? "ring-2 ring-offset-2 ring-[#0082FB] scale-110" : ""
                  }`}
                  style={{ backgroundColor: sw.color }}
                />
              );
            })}
          </div>
        </form>
      </div>
    </div>
  );
}
