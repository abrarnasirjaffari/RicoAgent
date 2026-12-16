"use client";

import React, { useEffect, useRef, useState } from "react";
import Image from "next/image";
import {
  ArrowUp,
  AudioLines,
  ExternalLink,
  Globe,
  Mic,
  MicOff,
  PanelLeft,
  PanelRight,
  Paperclip,
  Phone,
  PhoneOff,
  Plus,
  Reply,
  RotateCw,
  Smile,
  X,
} from "lucide-react";
import { LiveControlIcon } from "./BrandIcons";
import type { DesktopChatMessage } from "./types";

export interface ComposerAttachment {
  name: string;
  sizeLabel: string;
  snippet?: string;
}

interface DesktopMainChatProps {
  messages: DesktopChatMessage[];
  isThinking?: boolean;
  composerValue: string;
  onComposerChange: (val: string) => void;
  onSendMessage: (options?: {
    attachment?: ComposerAttachment;
    replyToSnippet?: string;
  }) => void;
  onReactMessage?: (messageId: string, emoji: string) => void;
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
  onNotify?: (msg: string) => void;
}

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface SpeechWindow extends Window {
  SpeechRecognition?: new () => BrowserSpeechRecognition;
  webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
}

const SEAT_ROWS = 4;
const SEAT_COLS = 10;
const TAKEN_SEATS = new Set(["1-2", "1-3", "1-7"]);
const REACTIONS = ["👍", "✅", "🔥"];

function seatKeyToLabel(key: string): string {
  const [r, c] = key.split("-").map(Number);
  const rowLetter = String.fromCharCode(65 + r);
  return `${rowLetter}${c + 1}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DesktopMainChat({
  messages,
  isThinking = false,
  composerValue,
  onComposerChange,
  onSendMessage,
  onReactMessage,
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
  onNotify,
}: DesktopMainChatProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const speechRef = useRef<BrowserSpeechRecognition | null>(null);

  const [attachment, setAttachment] = useState<ComposerAttachment | null>(null);
  const [replyToSnippet, setReplyToSnippet] = useState<string | null>(null);
  const [isDictating, setIsDictating] = useState(false);
  const [isCallMuted, setIsCallMuted] = useState(false);
  const [isBrowserModalOpen, setIsBrowserModalOpen] = useState(false);
  const [browserUrl, setBrowserUrl] = useState("https://theater-abc.local/checkout");
  const [openReactionMsgId, setOpenReactionMsgId] = useState<string | null>(null);

  const selectedSet = new Set(selectedSeats);

  // Auto-scroll smoothly when messages or thinking state update
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, isThinking]);

  // Cleanup speech recognition on unmount
  useEffect(() => {
    return () => {
      try {
        speechRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!composerValue.trim() && !attachment) return;
    const currentAttachment = attachment ?? undefined;
    const currentReply = replyToSnippet ?? undefined;
    setAttachment(null);
    setReplyToSnippet(null);
    onSendMessage({
      attachment: currentAttachment,
      replyToSnippet: currentReply,
    });
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    let snippet: string | undefined;
    if (
      file.type.startsWith("text/") ||
      /\.(csv|md|txt|json)$/i.test(file.name)
    ) {
      try {
        snippet = (await file.text()).slice(0, 800);
      } catch {
        snippet = undefined;
      }
    }
    setAttachment({
      name: file.name,
      sizeLabel: formatBytes(file.size),
      snippet,
    });
    onNotify?.(`Attached ${file.name} locally`);
    e.target.value = "";
    inputRef.current?.focus();
  };

  const handleToggleDictation = () => {
    if (isDictating) {
      try {
        speechRef.current?.stop();
      } catch {
        // ignore
      }
      setIsDictating(false);
      return;
    }

    const win = window as SpeechWindow;
    const SpeechCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechCtor) {
      onNotify?.("Voice dictation isn't supported in this browser — opening Live Call instead");
      onToggleCall();
      return;
    }

    try {
      const rec = new SpeechCtor();
      rec.lang = "en-US";
      rec.interimResults = false;
      rec.continuous = false;
      rec.onresult = (event) => {
        const transcript = event.results?.[0]?.[0]?.transcript?.trim();
        if (transcript) {
          onComposerChange(
            composerValue ? `${composerValue.trim()} ${transcript}` : transcript
          );
          inputRef.current?.focus();
        }
      };
      rec.onerror = () => {
        setIsDictating(false);
        onNotify?.("Microphone permission denied or unavailable");
      };
      rec.onend = () => {
        setIsDictating(false);
      };
      speechRef.current = rec;
      setIsDictating(true);
      rec.start();
    } catch {
      setIsDictating(false);
      onNotify?.("Could not start microphone dictation");
    }
  };

  const canSend = Boolean(composerValue.trim() || attachment);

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
              className="w-[36px] h-[36px] shrink-0 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] flex items-center justify-center text-[#5F6673] hover:text-[#111318] transition-colors cursor-pointer"
            >
              <PanelLeft className="w-[16px] h-[16px]" strokeWidth={1.85} />
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsBrowserModalOpen(true)}
            className={`h-[36px] border rounded-full px-[12px] flex items-center gap-[7px] transition-colors shrink-0 cursor-pointer ${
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
                    : isLiveControlActive || isCallActive
                      ? "bg-[#16A34A] rico-live-dot"
                      : "bg-[#0082FB]"
                }`}
              />
              <span className="text-[11.5px] font-normal text-[#6B7280] leading-[1.2] whitespace-nowrap">
                {isThinking ? "Thinking locally..." : statusSubtext}
              </span>
            </div>
          </div>
        </div>

        {/* Header Right Actions */}
        <div className="flex-1 flex items-center justify-end gap-[8px] min-w-0">
          <button
            type="button"
            onClick={onToggleCall}
            className={`h-[36px] rounded-full px-[14px] flex items-center gap-[7px] border shadow-[0_1px_4px_rgba(15,23,42,0.04)] transition-colors shrink-0 cursor-pointer ${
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
            className={`h-[36px] rounded-full px-[14px] flex items-center gap-[7px] border transition-colors shrink-0 cursor-pointer ${
              isLiveControlActive
                ? "bg-[#0082FB] border-[#0082FB] text-white shadow-[0_4px_14px_rgba(0,130,251,0.24)] hover:bg-[#0071DB]"
                : "bg-white border-[#E6E8ED] text-[#111318] shadow-[0_1px_4px_rgba(15,23,42,0.04)] hover:bg-[#F7F8FA]"
            }`}
          >
            {isLiveControlActive ? (
              <span
                data-keep-white
                className="w-[7px] h-[7px] rounded-full bg-white rico-live-dot shrink-0"
              />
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
              className="w-[36px] h-[36px] shrink-0 bg-white border border-[#E6E8ED] rounded-full shadow-[0_2px_8px_rgba(0,0,0,0.05)] flex items-center justify-center text-[#5F6673] hover:text-[#111318] transition-colors cursor-pointer"
            >
              <PanelRight className="w-[16px] h-[16px]" strokeWidth={1.85} />
            </button>
          )}
        </div>
      </header>

      {/* Active Live Voice Call Floating Strip */}
      {isCallActive && (
        <div className="mt-[10px] w-full max-w-[640px] rounded-full bg-[#111318] text-white px-[16px] py-[8px] flex items-center justify-between gap-[12px] shadow-[0_8px_24px_rgba(15,23,42,0.18)] shrink-0">
          <div className="flex items-center gap-[10px] min-w-0">
            <span className="w-[8px] h-[8px] rounded-full bg-[#22C55E] rico-live-dot shrink-0" />
            <span className="text-[12.5px] font-medium truncate">
              {isCallMuted
                ? "Live Voice · Microphone muted"
                : "Live Voice · Rico is listening (gemini-4-live)"}
            </span>
          </div>
          <div className="flex items-center gap-[6px] shrink-0">
            <button
              type="button"
              onClick={() => setIsCallMuted((m) => !m)}
              className="h-[28px] px-[11px] rounded-full bg-white/15 hover:bg-white/25 text-white text-[12px] font-medium flex items-center gap-[5px] transition-colors cursor-pointer"
            >
              {isCallMuted ? (
                <MicOff className="w-[13px] h-[13px]" />
              ) : (
                <Mic className="w-[13px] h-[13px]" />
              )}
              {isCallMuted ? "Unmute" : "Mute"}
            </button>
            <button
              type="button"
              onClick={() => {
                setIsCallMuted(false);
                onToggleCall();
              }}
              className="h-[28px] px-[11px] rounded-full bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[12px] font-semibold flex items-center gap-[5px] transition-colors cursor-pointer"
            >
              <PhoneOff className="w-[12.5px] h-[12.5px]" />
              End
            </button>
          </div>
        </div>
      )}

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
                                        : "bg-[#E5E7EB] hover:bg-[#93C5FD] cursor-pointer"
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
                        className="bg-[#0082FB] hover:bg-[#0071DB] rounded-full px-[14px] py-[4px] text-[10px] font-semibold text-white leading-[1.2] transition-colors cursor-pointer"
                      >
                        {card.confirmLabel}
                      </button>
                    </div>

                    {/* Open Tab Button */}
                    <button
                      type="button"
                      onClick={() => setIsBrowserModalOpen(true)}
                      className="w-full h-[38px] bg-white hover:bg-[#FAFAFB] border border-[#E5E7EB] rounded-full flex items-center justify-center text-[13.5px] font-semibold text-[#111318] transition-colors cursor-pointer"
                    >
                      {card.openTabLabel}
                    </button>

                    {msg.reaction && (
                      <div className="flex items-center gap-[4px]">
                        <span className="px-[8px] py-[2px] rounded-full bg-white border border-[#E5E7EB] text-[12px]">
                          {msg.reaction}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Message Reactions */}
                  <div className="relative flex items-center gap-[8px] shrink-0">
                    <button
                      type="button"
                      aria-label="React to message"
                      onClick={() =>
                        setOpenReactionMsgId((cur) =>
                          cur === msg.id ? null : msg.id
                        )
                      }
                      className="text-[#9CA3AF] hover:text-[#5F6673] transition-colors cursor-pointer"
                    >
                      <Smile className="w-[16px] h-[16px]" strokeWidth={1.75} />
                    </button>
                    {openReactionMsgId === msg.id && (
                      <div className="absolute left-0 -top-[38px] z-20 rounded-full bg-white border border-[#E5E7EB] shadow-md px-[6px] py-[3px] flex items-center gap-[4px]">
                        {REACTIONS.map((emoji) => (
                          <button
                            key={emoji}
                            type="button"
                            onClick={() => {
                              onReactMessage?.(msg.id, emoji);
                              setOpenReactionMsgId(null);
                            }}
                            className="w-[24px] h-[24px] rounded-full hover:bg-[#F3F4F6] text-[13px] flex items-center justify-center cursor-pointer"
                          >
                            {emoji}
                          </button>
                        ))}
                      </div>
                    )}
                    <button
                      type="button"
                      aria-label="Reply to message"
                      onClick={() => {
                        setReplyToSnippet(`Browser · ${card.siteName}`);
                        inputRef.current?.focus();
                      }}
                      className="text-[#9CA3AF] hover:text-[#5F6673] transition-colors cursor-pointer"
                    >
                      <Reply className="w-[16px] h-[16px]" strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              );
            }

            if (msg.sender === "user") {
              return (
                <div key={msg.id} className="w-full flex flex-col items-end gap-[4px]">
                  {msg.replyToSnippet && (
                    <span className="text-[11px] text-[#6B7280] px-[6px]">
                      Replying to: {msg.replyToSnippet}
                    </span>
                  )}
                  <div className="bg-[#D9EAFF] rounded-[18px] rounded-br-[6px] px-[16px] py-[11px] max-w-[460px] flex flex-col gap-[6px]">
                    {msg.attachment && (
                      <div className="inline-flex items-center gap-[6px] px-[9px] py-[4px] rounded-[9px] bg-white/70 text-[12px] font-medium text-[#111318]">
                        <Paperclip className="w-[12px] h-[12px]" />
                        <span className="truncate max-w-[220px]">
                          {msg.attachment.name}
                        </span>
                        <span className="text-[11px] text-[#5F6673]">
                          ({msg.attachment.sizeLabel})
                        </span>
                      </div>
                    )}
                    {msg.content && (
                      <p className="text-[14px] font-normal text-[#0F172A] leading-[1.4]">
                        {msg.content}
                      </p>
                    )}
                  </div>
                </div>
              );
            }

            return (
              <div key={msg.id} className="group w-full flex items-center gap-[8px]">
                <div
                  style={{ maxWidth: msg.maxWidth ?? 460 }}
                  className="bg-[#F2F3F5] rounded-[18px] rounded-bl-[6px] px-[16px] py-[12px] flex flex-col gap-[6px]"
                >
                  <p className="text-[14px] font-normal text-[#111318] leading-[1.45] whitespace-pre-wrap">
                    {msg.content}
                  </p>
                  {msg.reaction && (
                    <span className="self-start px-[7px] py-[1px] rounded-full bg-white border border-[#E5E7EB] text-[12px]">
                      {msg.reaction}
                    </span>
                  )}
                </div>

                {/* Hover quick actions on assistant messages */}
                <div className="relative opacity-0 group-hover:opacity-100 focus-within:opacity-100 flex items-center gap-[6px] transition-opacity shrink-0">
                  <button
                    type="button"
                    aria-label="React to message"
                    onClick={() =>
                      setOpenReactionMsgId((cur) =>
                        cur === msg.id ? null : msg.id
                      )
                    }
                    className="text-[#9CA3AF] hover:text-[#5F6673] cursor-pointer"
                  >
                    <Smile className="w-[15px] h-[15px]" strokeWidth={1.75} />
                  </button>
                  {openReactionMsgId === msg.id && (
                    <div className="absolute left-0 -top-[36px] z-20 rounded-full bg-white border border-[#E5E7EB] shadow-md px-[6px] py-[3px] flex items-center gap-[4px]">
                      {REACTIONS.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => {
                            onReactMessage?.(msg.id, emoji);
                            setOpenReactionMsgId(null);
                          }}
                          className="w-[24px] h-[24px] rounded-full hover:bg-[#F3F4F6] text-[13px] flex items-center justify-center cursor-pointer"
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    aria-label="Reply to message"
                    onClick={() => {
                      setReplyToSnippet((msg.content || "").slice(0, 64));
                      inputRef.current?.focus();
                    }}
                    className="text-[#9CA3AF] hover:text-[#5F6673] cursor-pointer"
                  >
                    <Reply className="w-[15px] h-[15px]" strokeWidth={1.75} />
                  </button>
                </div>
              </div>
            );
          })}

          {isThinking && (
            <div className="w-full flex justify-start">
              <div className="bg-[#F2F3F5] rounded-[18px] rounded-bl-[6px] px-[16px] py-[11px] flex items-center gap-[8px]">
                <span className="w-[6px] h-[6px] rounded-full bg-[#0082FB] rico-live-dot" />
                <span className="text-[13px] text-[#5F6673]">
                  Rico is thinking...
                </span>
              </div>
            </div>
          )}
          <div ref={endRef} />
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
            className="text-[12.5px] font-semibold text-[#0082FB] hover:text-[#0064E0] shrink-0 ml-[12px] transition-colors cursor-pointer"
          >
            {isTakenOver ? "Hand back" : "Take over"}
          </button>
        </div>

        {/* Optional Attachment / Reply Context Bar */}
        {(attachment || replyToSnippet) && (
          <div className="w-full flex flex-wrap items-center gap-[8px] px-[6px]">
            {attachment && (
              <div className="inline-flex items-center gap-[6px] h-[28px] px-[10px] rounded-full bg-[#F4F5F7] border border-[#E5E7EB] text-[12px] text-[#111318]">
                <Paperclip className="w-[12px] h-[12px] text-[#0082FB]" />
                <span className="max-w-[200px] truncate font-medium">
                  {attachment.name}
                </span>
                <span className="text-[11px] text-[#6B7280]">
                  {attachment.sizeLabel}
                </span>
                <button
                  type="button"
                  aria-label="Remove attachment"
                  onClick={() => setAttachment(null)}
                  className="text-[#6B7280] hover:text-[#111318] cursor-pointer"
                >
                  <X className="w-[12px] h-[12px]" />
                </button>
              </div>
            )}
            {replyToSnippet && (
              <div className="inline-flex items-center gap-[6px] h-[28px] px-[10px] rounded-full bg-[#EFF6FF] border border-[#CFE3FF] text-[12px] text-[#111318]">
                <Reply className="w-[12px] h-[12px] text-[#0082FB]" />
                <span className="max-w-[240px] truncate">
                  {replyToSnippet}
                </span>
                <button
                  type="button"
                  aria-label="Cancel reply"
                  onClick={() => setReplyToSnippet(null)}
                  className="text-[#6B7280] hover:text-[#111318] cursor-pointer"
                >
                  <X className="w-[12px] h-[12px]" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* Hidden local file input for + Attach */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.png,.jpg,.jpeg,.webp,.csv,.xlsx,.txt,.md,.json"
          onChange={handleFileChange}
          className="hidden"
        />

        {/* Message Composer Pill */}
        <form
          onSubmit={handleSubmit}
          className="w-full h-[52px] bg-white border border-[#E2E5EC] rounded-full shadow-[0_4px_16px_rgba(0,0,0,0.05)] px-[14px] flex items-center justify-between gap-[12px]"
        >
          <div className="flex-1 flex items-center gap-[12px] min-w-0">
            <button
              type="button"
              aria-label="Attach file"
              title="Attach invoice, receipt, PDF, or CSV"
              onClick={() => fileInputRef.current?.click()}
              className="w-[30px] h-[30px] shrink-0 rounded-full bg-[#F2F3F5] hover:bg-[#E5E7EB] flex items-center justify-center text-[#374151] transition-colors cursor-pointer"
            >
              <Plus className="w-[16px] h-[16px]" strokeWidth={2} />
            </button>
            <input
              ref={inputRef}
              type="text"
              value={composerValue}
              onChange={(e) => onComposerChange(e.target.value)}
              placeholder={
                isDictating
                  ? "Listening to your voice..."
                  : "Ask Rico anything — try 'match startup credits' or 'pay $45 for Figma'"
              }
              className="w-full bg-transparent text-[14.5px] font-normal text-[#111318] placeholder:text-[#8E95A2] focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-[8px] shrink-0">
            <button
              type="button"
              aria-label={isDictating ? "Stop dictation" : "Dictate message"}
              title={isDictating ? "Stop dictation" : "Dictate with microphone"}
              onClick={handleToggleDictation}
              className={`w-[30px] h-[30px] rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                isDictating
                  ? "bg-[#FEE2E2] text-[#DC2626]"
                  : "text-[#5F6673] hover:text-[#111318]"
              }`}
            >
              <Mic className="w-[18px] h-[18px]" strokeWidth={1.85} />
            </button>

            <button
              type={canSend ? "submit" : "button"}
              onClick={!canSend ? onToggleCall : undefined}
              disabled={isThinking}
              aria-label={canSend ? "Send message" : "Live voice mode"}
              className="w-[32px] h-[32px] rounded-full bg-[#111318] hover:bg-[#232730] disabled:opacity-50 flex items-center justify-center text-white transition-colors cursor-pointer"
            >
              {canSend ? (
                <ArrowUp className="w-[15px] h-[15px]" strokeWidth={2.2} />
              ) : (
                <AudioLines className="w-[15px] h-[15px]" strokeWidth={2} />
              )}
            </button>
          </div>
        </form>
      </footer>

      {/* Interactive Live Browser Tab Modal (triggered by Open tab / header pill) */}
      {isBrowserModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="RICO-Browser live tab"
          onClick={() => setIsBrowserModalOpen(false)}
          className="fixed inset-0 z-50 bg-black/35 backdrop-blur-[3px] flex items-center justify-center p-[20px]"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[780px] rounded-[20px] bg-white border border-[#E2E5EC] shadow-[0_24px_64px_rgba(15,23,42,0.18)] overflow-hidden flex flex-col"
          >
            {/* Browser Chrome Bar */}
            <div className="px-[16px] py-[11px] bg-[#FAFAFB] border-b border-[#ECEEF2] flex items-center gap-[10px]">
              <div className="flex items-center gap-[6px] shrink-0">
                <span className="w-[9px] h-[9px] rounded-full bg-[#EF4444]" />
                <span className="w-[9px] h-[9px] rounded-full bg-[#F59E0B]" />
                <span className="w-[9px] h-[9px] rounded-full bg-[#22C55E]" />
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  onNotify?.(`RICO-Browser navigated to ${browserUrl}`);
                }}
                className="flex-1 flex items-center gap-[8px] h-[32px] rounded-full bg-white border border-[#E2E5EC] px-[12px]"
              >
                <Globe className="w-[13.5px] h-[13.5px] text-[#6B7280] shrink-0" />
                <input
                  type="text"
                  value={browserUrl}
                  onChange={(e) => setBrowserUrl(e.target.value)}
                  aria-label="Browser URL"
                  className="flex-1 bg-transparent text-[12.5px] text-[#111318] focus:outline-none"
                />
                <button
                  type="submit"
                  aria-label="Reload page"
                  className="text-[#6B7280] hover:text-[#111318] cursor-pointer"
                >
                  <RotateCw className="w-[12.5px] h-[12.5px]" />
                </button>
              </form>
              <button
                type="button"
                onClick={onToggleTakeOver}
                className={`h-[30px] px-[12px] rounded-full text-[12px] font-semibold transition-colors cursor-pointer shrink-0 ${
                  isTakenOver
                    ? "bg-[#F59E0B] text-white"
                    : "bg-[#0082FB] hover:bg-[#0071DB] text-white"
                }`}
              >
                {isTakenOver ? "Hand back to Rico" : "Take over"}
              </button>
              <button
                type="button"
                aria-label="Close live browser tab"
                onClick={() => setIsBrowserModalOpen(false)}
                className="w-[28px] h-[28px] rounded-full hover:bg-[#ECEEF2] flex items-center justify-center text-[#5F6673] cursor-pointer shrink-0"
              >
                <X className="w-[15px] h-[15px]" />
              </button>
            </div>

            {/* Interactive Canvas Inside Modal */}
            <div className="p-[24px] bg-[#F8F9FA] flex flex-col items-center gap-[18px]">
              <div className="w-full max-w-[520px] rounded-[16px] bg-white border border-[#E2E5EC] p-[20px] flex flex-col items-center gap-[16px]">
                <div className="w-full flex items-center justify-between">
                  <div className="flex flex-col">
                    <span className="text-[14px] font-bold text-[#111318]">
                      Theater ABC — Assisted Checkout Preview
                    </span>
                    <span className="text-[12px] text-[#6B7280]">
                      Click any open seat below · Rico pauses before payment
                    </span>
                  </div>
                  <span className="text-[11px] font-semibold px-[10px] py-[3px] rounded-full bg-[#EFF6FF] text-[#0082FB]">
                    {isTakenOver ? "Manual Mode" : "Rico Active"}
                  </span>
                </div>

                <div className="w-[260px] h-[5px] bg-[#CBD5E1] rounded-full" />

                <div className="flex flex-col items-center gap-[8px]">
                  {Array.from({ length: SEAT_ROWS }).map((_, r) => (
                    <div key={r} className="flex items-center gap-[8px]">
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
                            title={`Seat ${seatKeyToLabel(key)}`}
                            className={`w-[22px] h-[22px] rounded-[5px] text-[9px] font-semibold transition-colors ${
                              isSelected
                                ? "bg-[#0082FB] text-white"
                                : isTaken
                                  ? "bg-[#CBD5E1] text-white cursor-not-allowed"
                                  : "bg-[#E5E7EB] text-[#374151] hover:bg-[#93C5FD] cursor-pointer"
                            }`}
                          >
                            {seatKeyToLabel(key)}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>

                <div className="w-full pt-[6px] flex items-center justify-between gap-[10px] border-t border-[#ECEEF2]">
                  <span className="text-[12.5px] text-[#5F6673]">
                    Selected:{" "}
                    <strong className="text-[#111318]">
                      {selectedSeats.map(seatKeyToLabel).join(", ") || "None"}
                    </strong>{" "}
                    (${(selectedSeats.length * 18).toFixed(2)})
                  </span>
                  <div className="flex items-center gap-[8px]">
                    <button
                      type="button"
                      onClick={() => {
                        onConfirmSeats();
                        setIsBrowserModalOpen(false);
                      }}
                      className="h-[34px] px-[16px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-white text-[12.5px] font-semibold cursor-pointer"
                    >
                      Confirm &amp; return to chat
                    </button>
                    {browserUrl.startsWith("http") &&
                      !browserUrl.includes(".local") && (
                        <a
                          href={browserUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="h-[34px] px-[12px] rounded-full border border-[#E2E5EC] text-[12px] font-medium text-[#374151] flex items-center gap-[5px] hover:bg-[#F3F4F6]"
                        >
                          <ExternalLink className="w-[12px] h-[12px]" />
                          External
                        </a>
                      )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
