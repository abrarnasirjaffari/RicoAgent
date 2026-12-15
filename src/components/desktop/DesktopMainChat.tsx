"use client";

import React, { useRef } from "react";
import Image from "next/image";
import {
  ArrowUp,
  AudioLines,
  Globe,
  Mic,
  PanelLeft,
  PanelRight,
  Phone,
  Plus,
  Reply,
  Smile,
} from "lucide-react";
import { LiveControlIcon } from "./BrandIcons";
import type { DesktopChatMessage } from "./types";

interface DesktopMainChatProps {
  messages: DesktopChatMessage[];
  composerValue: string;
  onComposerChange: (val: string) => void;
  onSendMessage: () => void;
  selectedSeats: string[];
  onToggleSeat: (seatKey: string) => void;
  onConfirmSeats: () => void;
  isTakenOver: boolean;
  onToggleTakeOver: () => void;
  isSidebarOpen: boolean;
  onOpenSidebar: () => void;
  isDrawerOpen: boolean;
  onOpenDrawer: () => void;
  isCallActive: boolean;
  onToggleCall: () => void;
  isLiveControlActive: boolean;
  onToggleLiveControl: () => void;
  statusSubtext: string;
}

const SEAT_ROWS = 4;
const SEAT_COLS = 10;
const TAKEN_SEATS = new Set(["1-2", "1-3", "1-7"]);

function seatKeyToLabel(key: string): string {
  const [r, c] = key.split("-").map(Number);
  const rowLetter = String.fromCharCode(65 + r);
  return `${rowLetter}${c + 1}`;
}

export function DesktopMainChat({
  messages,
  composerValue,
  onComposerChange,
  onSendMessage,
  selectedSeats,
  onToggleSeat,
  onConfirmSeats,
  isTakenOver,
  onToggleTakeOver,
  isSidebarOpen,
  onOpenSidebar,
  isDrawerOpen,
  onOpenDrawer,
  isCallActive,
  onToggleCall,
  isLiveControlActive,
  onToggleLiveControl,
  statusSubtext,
}: DesktopMainChatProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const selectedSet = new Set(selectedSeats);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!composerValue.trim()) return;
    onSendMessage();
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#FFFFFF] flex flex-col justify-between items-center pt-[16px] px-[28px] pb-[20px]">
      {/* Chat Floating Header */}
      <header className="w-full flex items-start justify-between gap-[12px] shrink-0">
        {/* Left Working Pill */}
        <div className="flex-1 flex items-center justify-start gap-[8px] min-w-0">
          {!isSidebarOpen && (
            <button
              type="button"
              onClick={onOpenSidebar}
              aria-label="Open sidebar"
              className="w-[36px] h-[36px] shrink-0 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] flex items-center justify-center text-[#5F6673] hover:text-[#111318] transition-colors"
            >
              <PanelLeft className="w-[16px] h-[16px]" strokeWidth={1.85} />
            </button>
          )}
          <button
            type="button"
            onClick={onToggleTakeOver}
            className={`h-[36px] border rounded-full px-[12px] flex items-center gap-[7px] transition-colors shrink-0 ${
              isLiveControlActive && !isTakenOver
                ? "bg-[#EFF6FF] border-[#BFDBFE] hover:bg-[#DBEAFE]"
                : "bg-[#F7F8FA] border-[#ECEEF2] hover:bg-[#F1F3F6]"
            }`}
          >
            <span
              className={`w-[7px] h-[7px] rounded-full shrink-0 ${
                isTakenOver
                  ? "bg-[#F59E0B]"
                  : isLiveControlActive
                    ? "bg-[#16A34A] rico-live-dot"
                    : "bg-[#0082FB]"
              }`}
            />
            <span className="text-[12px] font-medium text-[#374151] whitespace-nowrap">
              {isTakenOver
                ? "You have control of 1 tab"
                : isLiveControlActive
                  ? "Live Control · Your Chrome"
                  : "Rico is working in 1 tab"}
            </span>
          </button>
        </div>

        {/* Center Avatar & Status Pill */}
        <div className="flex flex-col items-center gap-[6px] shrink-0">
          <div className="w-[50px] h-[50px] rounded-full border-2 border-white shadow-[0_4px_12px_rgba(0,0,0,0.094)] overflow-hidden bg-gradient-to-b from-[#F8F9FB] to-[#EBEEF3] p-[5px] flex items-center justify-center shrink-0">
            <Image
              src="/brand-rico-mark-transparent.png"
              alt="Rico avatar"
              width={40}
              height={40}
              unoptimized
              className="w-full h-full object-contain drop-shadow-[0_2px_4px_rgba(15,23,42,0.10)]"
            />
          </div>
          <div className="bg-white border border-[#ECEEF2] rounded-[16px] shadow-[0_4px_14px_rgba(0,0,0,0.055)] px-[16px] py-[6px] flex flex-col items-center gap-[3px]">
            <span className="text-[14px] font-semibold text-[#111318] leading-[1.2]">
              Rico
            </span>
            <div className="flex items-center gap-[6px]">
              <span
                className={`w-[6px] h-[6px] rounded-full shrink-0 ${
                  isTakenOver
                    ? "bg-[#F59E0B]"
                    : isLiveControlActive
                      ? "bg-[#16A34A] rico-live-dot"
                      : "bg-[#0082FB]"
                }`}
              />
              <span className="text-[11.5px] font-normal text-[#6B7280] leading-[1.2] whitespace-nowrap">
                {statusSubtext}
              </span>
            </div>
          </div>
        </div>

        {/* Header Right Actions */}
        <div className="flex-1 flex items-center justify-end gap-[8px] min-w-0">
          <button
            type="button"
            onClick={onToggleCall}
            className={`h-[36px] rounded-full px-[14px] flex items-center gap-[7px] border shadow-[0_1px_4px_rgba(15,23,42,0.04)] transition-colors shrink-0 ${
              isCallActive
                ? "bg-[#111318] border-[#111318] text-white"
                : "bg-white border-[#E6E8ED] text-[#111318] hover:bg-[#F7F8FA]"
            }`}
          >
            <Phone className="w-[14.5px] h-[14.5px]" strokeWidth={1.65} />
            <span className="text-[13.5px] font-medium leading-none">
              {isCallActive ? "Live" : "Call"}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleLiveControl}
            title="Let Rico use your own browser in real-time mode"
            className={`h-[36px] rounded-full px-[14px] flex items-center gap-[7px] border transition-colors shrink-0 ${
              isLiveControlActive
                ? "bg-[#0082FB] border-[#0082FB] text-white shadow-[0_4px_14px_rgba(0,130,251,0.24)] hover:bg-[#0071DB]"
                : "bg-white border-[#E6E8ED] text-[#111318] shadow-[0_1px_4px_rgba(15,23,42,0.04)] hover:bg-[#F7F8FA]"
            }`}
          >
            {isLiveControlActive ? (
              <span className="w-[7px] h-[7px] rounded-full bg-white rico-live-dot shrink-0" />
            ) : (
              <LiveControlIcon className="w-[15px] h-[15px] shrink-0" />
            )}
            <span className="text-[13.5px] font-medium leading-none whitespace-nowrap">
              Live Control
            </span>
          </button>

          {!isDrawerOpen && (
            <button
              type="button"
              onClick={onOpenDrawer}
              aria-label="Open activity drawer"
              className="w-[36px] h-[36px] shrink-0 bg-white border border-[#E6E8ED] rounded-full shadow-[0_2px_8px_rgba(0,0,0,0.05)] flex items-center justify-center text-[#5F6673] hover:text-[#111318] transition-colors"
            >
              <PanelRight className="w-[16px] h-[16px]" strokeWidth={1.85} />
            </button>
          )}
        </div>
      </header>

      {/* Chat Messages Stream */}
      <section
        aria-label="Conversation"
        className="w-full max-w-[640px] flex-1 min-h-0 overflow-y-auto rico-scroller flex flex-col py-[12px]"
      >
        <div className="w-full my-auto flex flex-col gap-[14px]">
        {messages.map((msg) => {
          if (msg.kind === "browser-card" && msg.browserCard) {
            const card = msg.browserCard;
            return (
              <div
                key={msg.id}
                className="w-full flex items-center gap-[10px]"
              >
                {/* Embedded Live Browser Card */}
                <div className="w-[390px] max-w-full bg-[#F4F5F7] border border-[#EAECEF] rounded-[22px] p-[14px] flex flex-col gap-[12px]">
                  {/* Browser Card Header */}
                  <div className="flex items-center gap-[10px]">
                    <div className="w-[34px] h-[34px] rounded-full bg-[#E6F1FE] flex items-center justify-center shrink-0">
                      <Globe
                        className="w-[16px] h-[16px] text-[#0082FB]"
                        strokeWidth={1.65}
                      />
                    </div>
                    <div className="flex flex-col gap-[1px]">
                      <span className="text-[14px] font-semibold text-[#111318] leading-[1.25]">
                        {card.title}
                      </span>
                      <span className="text-[12.5px] font-normal text-[#6B7280] leading-[1.25]">
                        {card.subtitle}
                      </span>
                    </div>
                  </div>

                  {/* Live Browser Thumbnail */}
                  <div className="w-full h-[172px] bg-white border border-[#E2E5EC] rounded-[14px] p-[12px] flex flex-col items-center justify-between overflow-hidden">
                    {/* Mini Page Header */}
                    <div className="w-full flex items-center justify-between">
                      <span className="text-[11px] font-bold text-[#111318]">
                        {card.siteName}
                      </span>
                      <div className="bg-[#111318] rounded-full px-[9px] py-[3px] flex items-center gap-[5px]">
                        <span
                          className={`w-[6px] h-[6px] rounded-full ${
                            isTakenOver ? "bg-[#F59E0B]" : "bg-[#34D399]"
                          }`}
                        />
                        <span className="text-[10px] font-medium text-white leading-none">
                          {isTakenOver ? "Paused · Manual" : card.statusLabel}
                        </span>
                      </div>
                    </div>

                    {/* Screen Arc */}
                    <div className="w-[200px] h-[4px] bg-[#CBD5E1] rounded-full" />

                    {/* 4x10 Seat Matrix */}
                    <div className="flex flex-col items-center gap-[6px]">
                      {Array.from({ length: SEAT_ROWS }).map((_, r) => (
                        <div key={r} className="flex items-center gap-[6px]">
                          {Array.from({ length: SEAT_COLS }).map((__, c) => {
                            const key = `${r}-${c}`;
                            const isTaken = TAKEN_SEATS.has(key);
                            const isSelected = selectedSet.has(key);
                            return (
                              <button
                                key={key}
                                type="button"
                                disabled={isTaken}
                                onClick={() => onToggleSeat(key)}
                                title={`Seat ${seatKeyToLabel(key)}${
                                  isTaken ? " (taken)" : ""
                                }`}
                                className={`w-[14px] h-[14px] rounded-[3px] transition-colors ${
                                  isSelected
                                    ? "bg-[#0082FB]"
                                    : isTaken
                                      ? "bg-[#CBD5E1] cursor-not-allowed"
                                      : "bg-[#E5E7EB] hover:bg-[#93C5FD]"
                                }`}
                              />
                            );
                          })}
                        </div>
                      ))}
                    </div>

                    {/* Confirm Seats Mini Button */}
                    <button
                      type="button"
                      onClick={onConfirmSeats}
                      className="bg-[#0082FB] hover:bg-[#0071DB] rounded-full px-[14px] py-[4px] text-[10px] font-semibold text-white leading-[1.2] transition-colors"
                    >
                      {card.confirmLabel}
                    </button>
                  </div>

                  {/* Open Tab Button */}
                  <button
                    type="button"
                    onClick={onToggleTakeOver}
                    className="w-full h-[38px] bg-white hover:bg-[#FAFAFB] border border-[#E5E7EB] rounded-full flex items-center justify-center text-[13.5px] font-semibold text-[#111318] transition-colors"
                  >
                    {card.openTabLabel}
                  </button>
                </div>

                {/* Message Reactions */}
                <div className="flex items-center gap-[8px] shrink-0">
                  <button
                    type="button"
                    aria-label="React to message"
                    className="text-[#9CA3AF] hover:text-[#5F6673] transition-colors"
                  >
                    <Smile className="w-[16px] h-[16px]" strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    aria-label="Reply to message"
                    onClick={() => inputRef.current?.focus()}
                    className="text-[#9CA3AF] hover:text-[#5F6673] transition-colors"
                  >
                    <Reply className="w-[16px] h-[16px]" strokeWidth={1.75} />
                  </button>
                </div>
              </div>
            );
          }

          if (msg.sender === "user") {
            return (
              <div key={msg.id} className="w-full flex justify-end">
                <div className="bg-[#D9EAFF] rounded-[18px] rounded-br-[6px] px-[16px] py-[11px] max-w-[460px]">
                  <p className="text-[14px] font-normal text-[#0F172A] leading-[1.4]">
                    {msg.content}
                  </p>
                </div>
              </div>
            );
          }

          return (
            <div key={msg.id} className="w-full flex justify-start">
              <div
                style={{ maxWidth: msg.maxWidth ?? 450 }}
                className="bg-[#F2F3F5] rounded-[18px] rounded-bl-[6px] px-[16px] py-[12px]"
              >
                <p className="text-[14px] font-normal text-[#111318] leading-[1.45]">
                  {msg.content}
                </p>
              </div>
            </div>
          );
        })}
        </div>
      </section>

      {/* Bottom Composer Dock */}
      <footer className="w-full max-w-[640px] flex flex-col gap-[8px] shrink-0">
        {/* Active Browser Dock Strip */}
        <div
          className={`w-full h-[38px] border rounded-[12px] px-[14px] flex items-center justify-between transition-colors ${
            isLiveControlActive && !isTakenOver
              ? "bg-[#F0F7FF] border-[#CFE3FF]"
              : "bg-[#F7F8FA] border-[#ECEEF2]"
          }`}
        >
          <div className="flex items-center gap-[8px] min-w-0">
            <span
              className={`w-[8px] h-[8px] rounded-full shrink-0 ${
                isTakenOver
                  ? "bg-[#F59E0B]"
                  : isLiveControlActive
                    ? "bg-[#16A34A] rico-live-dot"
                    : "bg-[#0082FB]"
              }`}
            />
            <span className="text-[12.5px] font-medium text-[#374151] truncate">
              {isTakenOver
                ? "Browser  ·  Manual control on Theater ABC"
                : isLiveControlActive
                  ? "Your Chrome  ·  Real-time control active (Esc Esc to stop)"
                  : "Browser  ·  Working on Theater ABC"}
            </span>
          </div>
          <button
            type="button"
            onClick={onToggleTakeOver}
            className="text-[12.5px] font-semibold text-[#0082FB] hover:text-[#0064E0] shrink-0 ml-[12px] transition-colors"
          >
            {isTakenOver ? "Hand back" : "Take over"}
          </button>
        </div>

        {/* Message Composer Pill */}
        <form
          onSubmit={handleSubmit}
          className="w-full h-[52px] bg-white border border-[#E2E5EC] rounded-full shadow-[0_4px_16px_rgba(0,0,0,0.05)] px-[14px] flex items-center justify-between gap-[12px]"
        >
          <div className="flex-1 flex items-center gap-[12px] min-w-0">
            <button
              type="button"
              aria-label="Attach file"
              className="w-[30px] h-[30px] shrink-0 rounded-full bg-[#F2F3F5] hover:bg-[#E5E7EB] flex items-center justify-center text-[#374151] transition-colors"
            >
              <Plus className="w-[16px] h-[16px]" strokeWidth={2} />
            </button>
            <input
              ref={inputRef}
              type="text"
              value={composerValue}
              onChange={(e) => onComposerChange(e.target.value)}
              placeholder="Message"
              className="w-full bg-transparent text-[14.5px] font-normal text-[#111318] placeholder:text-[#8E95A2] focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-[8px] shrink-0">
            <button
              type="button"
              aria-label="Dictate message"
              onClick={onToggleCall}
              className="w-[30px] h-[30px] rounded-full flex items-center justify-center text-[#5F6673] hover:text-[#111318] transition-colors"
            >
              <Mic className="w-[18px] h-[18px]" strokeWidth={1.85} />
            </button>

            <button
              type={composerValue.trim() ? "submit" : "button"}
              onClick={!composerValue.trim() ? onToggleCall : undefined}
              aria-label={composerValue.trim() ? "Send message" : "Live voice mode"}
              className="w-[32px] h-[32px] rounded-full bg-[#111318] hover:bg-[#232730] flex items-center justify-center text-white transition-colors"
            >
              {composerValue.trim() ? (
                <ArrowUp className="w-[15px] h-[15px]" strokeWidth={2.2} />
              ) : (
                <AudioLines className="w-[15px] h-[15px]" strokeWidth={2} />
              )}
            </button>
          </div>
        </form>
      </footer>
    </main>
  );
}
