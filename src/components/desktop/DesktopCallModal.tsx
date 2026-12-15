"use client";

import React, { useEffect } from "react";
import Image from "next/image";
import { Hand, Mic, Phone, X } from "lucide-react";

interface DesktopCallModalProps {
  isOpen: boolean;
  isDark?: boolean;
  onStartCall: () => void;
  onClose: () => void;
}

const CALL_FEATURES = [
  {
    icon: Phone,
    title: "Talk it out",
    description:
      "Ask your Rico questions and talk through ideas. Forget the keyboard.",
  },
  {
    icon: Mic,
    title: "Keep the conversation going",
    description: "Your Rico keeps up with you, in and out of the app.",
  },
  {
    icon: Hand,
    title: "Stay in control",
    description:
      "Your mic stays active during your conversation. Mute or end it anytime.",
  },
] as const;

export function DesktopCallModal({
  isOpen,
  isDark = false,
  onStartCall,
  onClose,
}: DesktopCallModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Talk to Rico"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-[3px] flex items-center justify-center p-[20px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`relative w-full max-w-[460px] rounded-[24px] px-[32px] pt-[36px] pb-[26px] border flex flex-col items-center transition-colors ${
          isDark
            ? "bg-[#232426] border-[#34363A] shadow-[0_24px_64px_rgba(0,0,0,0.55)]"
            : "bg-[#FFFFFF] border-[#E5E7EB] shadow-[0_24px_64px_rgba(15,23,42,0.16)]"
        }`}
      >
        {/* Top-Right Close Button */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close voice prompt"
          className={`absolute top-[16px] right-[16px] w-[32px] h-[32px] rounded-full flex items-center justify-center transition-colors ${
            isDark
              ? "bg-[#34363A] text-[#E5E7EB] hover:bg-[#43464C]"
              : "bg-[#F3F4F6] text-[#374151] hover:bg-[#E5E7EB]"
          }`}
        >
          <X className="w-[15px] h-[15px]" strokeWidth={2} />
        </button>

        {/* Official Rico Mark (blended cleanly — replaces Muse M) */}
        <div
          className={`w-[68px] h-[68px] rounded-full p-[8px] flex items-center justify-center border ${
            isDark
              ? "bg-gradient-to-b from-[#2E3035] to-[#1F2024] border-[#3B3E44]"
              : "bg-gradient-to-b from-[#F8F9FB] to-[#EBEEF3] border-[#ECEEF2]"
          }`}
        >
          <Image
            src="/brand-rico-mark-transparent.png"
            alt="Rico logo"
            width={52}
            height={52}
            unoptimized
            className="w-full h-full object-contain drop-shadow-[0_3px_6px_rgba(15,23,42,0.14)]"
          />
        </div>

        {/* Heading */}
        <h2
          className={`mt-[18px] text-[20px] font-bold tracking-[-0.35px] text-center leading-[1.25] ${
            isDark ? "text-white" : "text-[#111318]"
          }`}
        >
          Give your Rico a voice, then say hello
        </h2>

        {/* 3 Feature Rows */}
        <div className="mt-[26px] w-full flex flex-col gap-[18px] px-[4px]">
          {CALL_FEATURES.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.title} className="flex items-start gap-[15px]">
                <Icon
                  className={`w-[19px] h-[19px] shrink-0 mt-[2px] ${
                    isDark ? "text-[#E5E7EB]" : "text-[#111318]"
                  }`}
                  strokeWidth={1.65}
                />
                <div className="flex flex-col gap-[3px]">
                  <span
                    className={`text-[14.5px] font-semibold leading-[1.3] ${
                      isDark ? "text-white" : "text-[#111318]"
                    }`}
                  >
                    {item.title}
                  </span>
                  <span
                    className={`text-[13.5px] font-normal leading-[1.45] ${
                      isDark ? "text-[#9A9EA6]" : "text-[#6B7280]"
                    }`}
                  >
                    {item.description}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Actions */}
        <div className="mt-[28px] w-full flex flex-col items-center gap-[10px]">
          <button
            type="button"
            onClick={onStartCall}
            className="w-full h-[44px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-white text-[14.5px] font-semibold transition-colors"
          >
            Talk to Rico
          </button>

          <button
            type="button"
            onClick={onClose}
            className={`h-[34px] px-[18px] rounded-full text-[13.5px] font-semibold transition-colors ${
              isDark
                ? "text-[#E5E7EB] hover:bg-[#313337]"
                : "text-[#374151] hover:bg-[#F3F4F6]"
            }`}
          >
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}
