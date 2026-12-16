"use client";

import React, { useEffect, useState } from "react";
import {
  ArrowUpRight,
  Check,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Plus,
  X,
} from "lucide-react";
import { Idea3DIcon } from "./Idea3DIcons";
import type { DesktopIdea } from "./types";

interface DesktopIdeasPageProps {
  ideas: DesktopIdea[];
  onDismissIdea: (id: string) => void;
  onRunInChat: (idea: DesktopIdea) => void;
  onAddToGoals: (idea: DesktopIdea) => void;
  onCreateIdea?: (input: { title: string; description: string }) => void;
  isSidebarOpen: boolean;
  onOpenSidebar: () => void;
  isDrawerOpen: boolean;
  onOpenDrawer: () => void;
}

export function DesktopIdeasPage({
  ideas,
  onDismissIdea,
  onRunInChat,
  onAddToGoals,
  onCreateIdea,
  isSidebarOpen,
  onOpenSidebar,
  isDrawerOpen,
  onOpenDrawer,
}: DesktopIdeasPageProps) {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [isAddingIdea, setIsAddingIdea] = useState(false);
  const [newIdeaTitle, setNewIdeaTitle] = useState("");
  const [newIdeaDesc, setNewIdeaDesc] = useState("");

  const handleSaveIdea = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedTitle = newIdeaTitle.trim();
    if (!cleanedTitle) return;
    onCreateIdea?.({
      title: cleanedTitle,
      description:
        newIdeaDesc.trim() ||
        "Saved for later — click anytime to run in chat or promote to a Goal.",
    });
    setNewIdeaTitle("");
    setNewIdeaDesc("");
    setIsAddingIdea(false);
  };

  useEffect(() => {
    if (!openMenuId) return;
    const close = () => setOpenMenuId(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [openMenuId]);

  const favoriteIdeas = ideas.filter((i) => i.group === "favorites");
  const productivityIdeas = ideas.filter((i) => i.group === "productivity");

  const renderIdeaRow = (idea: DesktopIdea) => {
    const isMenuOpen = openMenuId === idea.id;
    return (
      <article
        key={idea.id}
        className="group relative flex items-start gap-[18px] rounded-[14px] -mx-[12px] px-[12px] py-[10px] hover:bg-[#FAFAFB] transition-colors"
      >
        {/* Floating 3D miniature object icon (no square box — exact Muse look) */}
        <button
          type="button"
          onClick={() => onRunInChat(idea)}
          aria-label={idea.title}
          className="w-[42px] h-[42px] shrink-0 flex items-center justify-center mt-[1px] transition-transform duration-200 group-hover:scale-[1.06]"
        >
          <Idea3DIcon kind={idea.icon} className="w-[40px] h-[40px]" />
        </button>

        {/* Clean Title + Prose (clicking runs idea directly in chat) */}
        <button
          type="button"
          onClick={() => onRunInChat(idea)}
          className="flex-1 min-w-0 text-left flex flex-col gap-[4px] pr-[8px]"
        >
          <h2 className="text-[15px] font-semibold text-[#111318] leading-[1.35] group-hover:text-[#0064E0] transition-colors">
            {idea.title}
          </h2>
          <p className="text-[13.5px] font-normal text-[#6B7280] leading-[1.55]">
            {idea.description}
          </p>
        </button>

        {/* Subtle ··· Context Menu (exact Muse right-aligned dots) */}
        <div
          className="relative shrink-0 mt-[2px]"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            aria-label={`More actions for ${idea.title}`}
            onClick={() => setOpenMenuId(isMenuOpen ? null : idea.id)}
            className={`w-[28px] h-[28px] rounded-full flex items-center justify-center transition-colors ${
              isMenuOpen
                ? "bg-[#ECEEF2] text-[#111318]"
                : "text-[#9CA3AF] hover:bg-[#ECEEF2] hover:text-[#111318]"
            }`}
          >
            <MoreHorizontal className="w-[16px] h-[16px]" strokeWidth={1.8} />
          </button>

          {isMenuOpen && (
            <div className="absolute right-0 top-[32px] z-30 w-[172px] rounded-[12px] bg-white border border-[#E5E7EB] shadow-[0_12px_32px_rgba(15,23,42,0.12)] p-[5px] flex flex-col gap-[2px]">
              <button
                type="button"
                onClick={() => {
                  setOpenMenuId(null);
                  onRunInChat(idea);
                }}
                className="w-full h-[32px] px-[10px] rounded-[8px] flex items-center gap-[8px] text-[12.5px] font-medium text-[#111318] hover:bg-[#F3F4F6] transition-colors"
              >
                <ArrowUpRight className="w-[14px] h-[14px] text-[#0082FB]" strokeWidth={1.85} />
                Try in chat
              </button>

              <button
                type="button"
                disabled={idea.addedToGoals}
                onClick={() => {
                  setOpenMenuId(null);
                  onAddToGoals(idea);
                }}
                className="w-full h-[32px] px-[10px] rounded-[8px] flex items-center gap-[8px] text-[12.5px] font-medium text-[#111318] hover:bg-[#F3F4F6] disabled:text-[#16A34A] disabled:hover:bg-transparent transition-colors"
              >
                {idea.addedToGoals ? (
                  <>
                    <Check className="w-[14px] h-[14px] text-[#16A34A]" strokeWidth={2} />
                    Added to Goals
                  </>
                ) : (
                  <>
                    <Plus className="w-[14px] h-[14px] text-[#5F6673]" strokeWidth={1.85} />
                    Track as goal
                  </>
                )}
              </button>

              <div className="my-[2px] h-[1px] bg-[#F1F3F5]" />

              <button
                type="button"
                onClick={() => {
                  setOpenMenuId(null);
                  onDismissIdea(idea.id);
                }}
                className="w-full h-[32px] px-[10px] rounded-[8px] flex items-center gap-[8px] text-[12.5px] font-medium text-[#6B7280] hover:bg-[#FEF2F2] hover:text-[#DC2626] transition-colors"
              >
                <X className="w-[14px] h-[14px]" strokeWidth={1.85} />
                Dismiss
              </button>
            </div>
          )}
        </div>
      </article>
    );
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#FFFFFF] flex flex-col overflow-hidden">
      {/* Panel toggles only when sidebar/drawer collapsed */}
      {(!isSidebarOpen || !isDrawerOpen) && (
        <div className="w-full px-[28px] pt-[16px] flex items-center justify-between shrink-0">
          <div>
            {!isSidebarOpen && (
              <button
                type="button"
                onClick={onOpenSidebar}
                aria-label="Open sidebar"
                className="w-[34px] h-[34px] rounded-full bg-[#F7F8FA] border border-[#ECEEF2] flex items-center justify-center text-[#5F6673] hover:text-[#111318] transition-colors"
              >
                <PanelLeft className="w-[15.5px] h-[15.5px]" strokeWidth={1.65} />
              </button>
            )}
          </div>
          <div>
            {!isDrawerOpen && (
              <button
                type="button"
                onClick={onOpenDrawer}
                aria-label="Open activity drawer"
                className="w-[34px] h-[34px] rounded-full bg-white border border-[#E6E8ED] flex items-center justify-center text-[#5F6673] hover:text-[#111318] transition-colors"
              >
                <PanelRight className="w-[15.5px] h-[15.5px]" strokeWidth={1.65} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Exact Muse Ideas Centered Editorial Column */}
      <div className="flex-1 min-h-0 overflow-y-auto rico-scroller px-[44px] pt-[36px] pb-[56px]">
        <div className="w-full max-w-[660px] mx-auto flex flex-col">
          {/* Header */}
          <header className="flex items-start justify-between gap-[16px]">
            <div className="flex flex-col gap-[8px]">
              <h1 className="text-[28px] font-bold tracking-[-0.55px] text-[#111318] leading-tight">
                Ideas
              </h1>
              <p className="text-[14.5px] font-normal text-[#4B5563] leading-[1.45]">
                Anything you&apos;re thinking about for later lives here — promote it to a Goal or run it in chat with one click.
              </p>
            </div>
            {onCreateIdea && (
              <button
                type="button"
                onClick={() => setIsAddingIdea((v) => !v)}
                className="h-[34px] px-[14px] rounded-full bg-[#111318] hover:bg-[#232730] text-white text-[12.5px] font-semibold flex items-center gap-[5px] shrink-0 transition-colors cursor-pointer"
              >
                <Plus className="w-[14px] h-[14px]" strokeWidth={2.2} />
                Save idea
              </button>
            )}
          </header>

          {isAddingIdea && (
            <form
              onSubmit={handleSaveIdea}
              className="mt-[18px] rounded-[16px] bg-[#FAFAFB] border border-[#ECEEF2] p-[16px] flex flex-col gap-[10px]"
            >
              <input
                type="text"
                autoFocus
                value={newIdeaTitle}
                onChange={(e) => setNewIdeaTitle(e.target.value)}
                placeholder="What idea do you want to save for later?"
                className="h-[38px] rounded-[10px] bg-white border border-[#E2E5EC] px-[12px] text-[13.5px] text-[#111318] placeholder:text-[#8E95A2] focus:outline-none focus:border-[#0082FB]"
              />
              <input
                type="text"
                value={newIdeaDesc}
                onChange={(e) => setNewIdeaDesc(e.target.value)}
                placeholder="Optional note or detail..."
                className="h-[36px] rounded-[10px] bg-white border border-[#E2E5EC] px-[12px] text-[13px] text-[#111318] placeholder:text-[#8E95A2] focus:outline-none focus:border-[#0082FB]"
              />
              <div className="flex items-center justify-end gap-[8px]">
                <button
                  type="button"
                  onClick={() => setIsAddingIdea(false)}
                  className="h-[32px] px-[13px] rounded-full text-[12.5px] font-medium text-[#5F6673] hover:bg-[#ECEEF2] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-[32px] px-[15px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-white text-[12.5px] font-semibold cursor-pointer"
                >
                  Save idea
                </button>
              </div>
            </form>
          )}

          {/* Top Favorite Ideas */}
          {favoriteIdeas.length > 0 && (
            <section
              aria-label="Favorite ideas"
              className="mt-[28px] flex flex-col gap-[16px]"
            >
              {favoriteIdeas.map(renderIdeaRow)}
            </section>
          )}

          {/* Productivity Section (Exact Muse Pattern) */}
          {productivityIdeas.length > 0 && (
            <section
              aria-label="Productivity ideas"
              className="mt-[34px] flex flex-col gap-[16px]"
            >
              <h2 className="text-[17px] font-bold tracking-[-0.25px] text-[#111318]">
                Productivity
              </h2>
              <div className="flex flex-col gap-[16px]">
                {productivityIdeas.map(renderIdeaRow)}
              </div>
            </section>
          )}

          {ideas.length === 0 && (
            <div className="mt-[36px] py-[40px] text-center text-[14px] text-[#6B7280]">
              You&apos;re all caught up. Rico will surface fresh ideas here as your workspace evolves.
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
