"use client";

import React, { useState } from "react";
import Image from "next/image";
import { HardDrive, Moon, ShieldCheck, Sparkles, Sun } from "lucide-react";
import type { AuthUser } from "@/lib/auth/types";

interface DesktopGoogleSignupProps {
  isDark?: boolean;
  onToggleTheme?: () => void;
  authError?: string | null;
  onSignedIn?: (user: AuthUser) => void;
}

/** Authentic 4-color Google G emblem */
function GoogleLogoGlyph({ className = "w-[18px] h-[18px]" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

const TRUST_NOTES = [
  {
    icon: Sparkles,
    title: "Unlocks partner discounts, deals & credits",
    desc: "Access 100 startup credit programs, exclusive partner discounts, and 200 active investors.",
  },
  {
    icon: HardDrive,
    title: "Your money data stays on your PC",
    desc: "Local SQLite ledger, MEMORY.md, and OS Keychain vault never leave your machine.",
  },
  {
    icon: ShieldCheck,
    title: "1-click Google sign-in — no passwords",
    desc: "Need 100% zero-account privacy? Self-host from GitHub anytime (partner discounts & deals require sign-in).",
  },
] as const;

export function DesktopGoogleSignup({
  isDark = false,
  onToggleTheme,
  authError,
  onSignedIn,
}: DesktopGoogleSignupProps) {
  const [isRedirecting, setIsRedirecting] = useState(false);
  const [devEmail, setDevEmail] = useState("");
  const [showDevHelper, setShowDevHelper] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const isDevEnv = process.env.NODE_ENV !== "production";

  const handleGoogleContinue = () => {
    setLocalError(null);
    setIsRedirecting(true);
    window.location.href = "/api/auth/google?next=/desktop";
  };

  const handleLocalDevGoogleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = devEmail.trim() || "founder@ricoagent.tech";
    setLocalError(null);
    setIsRedirecting(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleaned }),
      });
      const data = (await res.json()) as {
        success?: boolean;
        user?: AuthUser;
        error?: string;
      };
      if (!res.ok || !data.user) {
        setLocalError(data.error || "Could not sign in locally.");
        setIsRedirecting(false);
        return;
      }
      onSignedIn?.(data.user);
    } catch {
      setLocalError("Could not reach local auth service.");
      setIsRedirecting(false);
    }
  };

  const resolvedError =
    localError ||
    (authError === "google_not_configured"
      ? "Google OAuth keys are not set in .env.local yet (add NEXT_PUBLIC_SUPABASE_URL & enable Google provider in Supabase)."
      : authError
        ? `Google sign-in could not finish (${authError}). Please try again.`
        : null);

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

  return (
    <div
      className={`fixed inset-0 z-50 flex flex-col justify-between overflow-y-auto px-[20px] py-[20px] transition-colors font-['Inter',ui-sans-serif,system-ui,-apple-system,sans-serif] ${surface}`}
    >
      {/* Top Bar */}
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
        </div>

        {onToggleTheme && (
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
            className={`w-[32px] h-[32px] rounded-full border flex items-center justify-center transition-colors cursor-pointer ${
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
        )}
      </header>

      {/* Center Google-Only Sign-Up Card */}
      <main className="w-full flex-1 flex items-center justify-center py-[24px]">
        <div
          className={`w-full max-w-[460px] rounded-[26px] border px-[28px] sm:px-[34px] pt-[36px] pb-[28px] flex flex-col items-center transition-colors ${cardBg}`}
        >
          {/* Blended Rico Mark Medallion */}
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
            Sign in to Rico
          </h1>
          <p
            className={`mt-[7px] text-[13.5px] text-center max-w-[340px] leading-[1.5] ${mutedText}`}
          >
            Your local-first AI CFO &amp; browser co-pilot. Sign in with Google
            to get started in seconds.
          </p>

          {/* Error Notice (if OAuth failed or Supabase not configured yet) */}
          {resolvedError && (
            <div
              role="alert"
              className={`mt-[16px] w-full rounded-[12px] border px-[13px] py-[10px] text-[12.5px] leading-[1.45] ${
                isDark
                  ? "bg-[#3A2326] border-[#6B333A] text-[#FCA5A5]"
                  : "bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]"
              }`}
            >
              {resolvedError}
            </div>
          )}

          {/* Primary Google-Only Button */}
          <button
            type="button"
            disabled={isRedirecting}
            onClick={handleGoogleContinue}
            className={`mt-[24px] w-full h-[46px] rounded-full border text-[14.5px] font-semibold flex items-center justify-center gap-[10px] transition-all cursor-pointer disabled:opacity-60 ${
              isDark
                ? "bg-white text-[#111318] border-white hover:bg-[#F3F4F6]"
                : "bg-[#111318] text-white border-[#111318] hover:bg-[#232730] shadow-[0_4px_14px_rgba(17,19,24,0.14)]"
            }`}
          >
            <GoogleLogoGlyph className="w-[18px] h-[18px] shrink-0" />
            <span>
              {isRedirecting ? "Connecting to Google..." : "Continue with Google"}
            </span>
          </button>

          {/* Dev-only helper when testing locally before Google OAuth credentials are added */}
          {isDevEnv && (
            <div className="mt-[10px] w-full flex flex-col items-center">
              {!showDevHelper ? (
                <button
                  type="button"
                  onClick={() => setShowDevHelper(true)}
                  className={`text-[12px] font-medium hover:underline cursor-pointer ${mutedText}`}
                >
                  Local dev preview (without Google OAuth keys)
                </button>
              ) : (
                <form
                  onSubmit={handleLocalDevGoogleSignIn}
                  className={`mt-[6px] w-full rounded-[13px] border p-[11px] flex flex-col gap-[8px] ${subtleBox}`}
                >
                  <span className={`text-[11.5px] font-medium ${mutedText}`}>
                    Dev-only local session (hidden in production builds)
                  </span>
                  <div className="flex items-center gap-[7px]">
                    <input
                      type="email"
                      value={devEmail}
                      onChange={(e) => setDevEmail(e.target.value)}
                      placeholder="founder@ricoagent.tech"
                      className={`flex-1 h-[34px] rounded-[9px] border px-[10px] text-[12.5px] focus:outline-none ${
                        isDark
                          ? "bg-[#1D1E21] border-[#3E4147] text-white placeholder:text-[#6E737D]"
                          : "bg-white border-[#E2E5EC] text-[#111318] placeholder:text-[#9CA3AF]"
                      }`}
                    />
                    <button
                      type="submit"
                      disabled={isRedirecting}
                      className="h-[34px] px-[13px] rounded-full bg-[#0082FB] hover:bg-[#0071DB] text-white text-[12px] font-semibold shrink-0 cursor-pointer"
                    >
                      Enter
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* 3 Calm Trust Rows */}
          <div
            className={`mt-[24px] w-full rounded-[16px] border p-[16px] flex flex-col gap-[14px] ${subtleBox}`}
          >
            {TRUST_NOTES.map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="flex items-start gap-[12px]">
                  <Icon
                    className={`w-[16px] h-[16px] shrink-0 mt-[2px] ${
                      isDark ? "text-[#E5E7EB]" : "text-[#111318]"
                    }`}
                    strokeWidth={1.75}
                  />
                  <div className="flex flex-col gap-[2px]">
                    <span className="text-[13px] font-semibold leading-[1.3]">
                      {item.title}
                    </span>
                    <span className={`text-[12px] leading-[1.4] ${mutedText}`}>
                      {item.desc}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <p className={`mt-[18px] text-[11.5px] text-center leading-[1.45] ${mutedText}`}>
            By continuing, you agree to Rico&apos;s Local-First Privacy Charter.
            Open-source developers can also self-host from GitHub anytime.
          </p>
        </div>
      </main>

      <footer className="w-full max-w-[960px] mx-auto flex items-center justify-center pt-[4px] shrink-0">
        <span className={`text-[11.5px] ${mutedText}`}>
          Rico Desktop · Google Sign-In · On-Device Privacy
        </span>
      </footer>
    </div>
  );
}
