import React from "react";

export type Idea3DIconKey =
  | "bar-chart"
  | "clipboard"
  | "ticket"
  | "coins"
  | "bell"
  | "envelope"
  | "card"
  | "cloud";

interface Idea3DIconProps {
  kind: Idea3DIconKey;
  className?: string;
}

/**
 * Handcrafted isometric 3D clay/matte miniature object icons inspired by Muse's Ideas page.
 * Renders at 0 ms offline with crisp vector shading, specular highlights, and ground shadows.
 */
export function Idea3DIcon({
  kind,
  className = "w-[40px] h-[40px]",
}: Idea3DIconProps) {
  switch (kind) {
    case "bar-chart":
      return (
        <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id="bc-base" x1="8" y1="34" x2="40" y2="38" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#F3E5CF" />
              <stop offset="100%" stopColor="#D4BEA0" />
            </linearGradient>
            <linearGradient id="bc-orange" x1="12" y1="22" x2="19" y2="35" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FF8A5B" />
              <stop offset="100%" stopColor="#E04E2A" />
            </linearGradient>
            <linearGradient id="bc-green" x1="21" y1="15" x2="28" y2="33" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#4ADE80" />
              <stop offset="100%" stopColor="#16A34A" />
            </linearGradient>
            <linearGradient id="bc-blue" x1="30" y1="9" x2="37" y2="31" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#60A5FA" />
              <stop offset="100%" stopColor="#2563EB" />
            </linearGradient>
            <filter id="bc-sh" x="4" y="6" width="40" height="40" filterUnits="userSpaceOnUse">
              <feDropShadow dx="0" dy="3" stdDeviation="2.2" floodColor="#0F172A" floodOpacity="0.16" />
            </filter>
          </defs>
          <g filter="url(#bc-sh)">
            {/* Angled 3D platform */}
            <path d="M8 35.5L38 28.5L40.5 31.5L10.5 39C9.1 39.3 7.7 38.4 7.5 37C7.3 36.2 7.5 35.6 8 35.5Z" fill="url(#bc-base)" />
            <path d="M8 35.5L38 28.5L39.5 30.2L9.5 37.2L8 35.5Z" fill="#FAF0E1" />
            {/* Bar 1 - Coral */}
            <rect x="12" y="23" width="6.5" height="12.5" rx="3" fill="url(#bc-orange)" />
            <ellipse cx="15.25" cy="24.4" rx="2.3" ry="1.1" fill="#FFB899" opacity="0.7" />
            {/* Bar 2 - Emerald */}
            <rect x="20.75" y="16" width="6.5" height="17.2" rx="3" fill="url(#bc-green)" />
            <ellipse cx="24" cy="17.4" rx="2.3" ry="1.1" fill="#BBF7D0" opacity="0.75" />
            {/* Bar 3 - Blue */}
            <rect x="29.5" y="10" width="6.5" height="21" rx="3" fill="url(#bc-blue)" />
            <ellipse cx="32.75" cy="11.4" rx="2.3" ry="1.1" fill="#BFDBFE" opacity="0.8" />
          </g>
        </svg>
      );

    case "clipboard":
      return (
        <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id="cb-board" x1="12" y1="10" x2="36" y2="40" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#E5D5C0" />
              <stop offset="100%" stopColor="#C4AD91" />
            </linearGradient>
            <linearGradient id="cb-paper" x1="15" y1="13" x2="34" y2="38" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFDF9" />
              <stop offset="100%" stopColor="#F1ECE4" />
            </linearGradient>
            <linearGradient id="cb-clip" x1="18" y1="7" x2="29" y2="14" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#CBD5E1" />
              <stop offset="100%" stopColor="#64748B" />
            </linearGradient>
            <filter id="cb-sh" x="6" y="5" width="36" height="40" filterUnits="userSpaceOnUse">
              <feDropShadow dx="0" dy="3" stdDeviation="2.2" floodColor="#0F172A" floodOpacity="0.16" />
            </filter>
          </defs>
          <g filter="url(#cb-sh)" transform="rotate(-8 24 24)">
            <rect x="11" y="10" width="26" height="31" rx="4.5" fill="url(#cb-board)" />
            <rect x="14" y="13.5" width="20" height="24.5" rx="2.5" fill="url(#cb-paper)" />
            <rect x="18.5" y="7.5" width="11" height="6" rx="2.5" fill="url(#cb-clip)" />
            <circle cx="24" cy="10.2" r="1.3" fill="#F8FAFC" />
            <rect x="17.5" y="19" width="13" height="2" rx="1" fill="#CBD5E1" />
            <rect x="17.5" y="24" width="10.5" height="2" rx="1" fill="#CBD5E1" />
            <rect x="17.5" y="29" width="12" height="2" rx="1" fill="#CBD5E1" />
          </g>
        </svg>
      );

    case "ticket":
      return (
        <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id="tk-body" x1="8" y1="14" x2="40" y2="34" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#F5DEC0" />
              <stop offset="100%" stopColor="#D6B58E" />
            </linearGradient>
            <filter id="tk-sh" x="4" y="10" width="40" height="30" filterUnits="userSpaceOnUse">
              <feDropShadow dx="0" dy="3" stdDeviation="2.2" floodColor="#0F172A" floodOpacity="0.16" />
            </filter>
          </defs>
          <g filter="url(#tk-sh)" transform="rotate(-12 24 24)">
            <path
              d="M8 17C8 15.34 9.34 14 11 14H37C38.66 14 40 15.34 40 17V21.2C38.55 21.55 37.5 22.85 37.5 24.4C37.5 25.95 38.55 27.25 40 27.6V31.5C40 33.16 38.66 34.5 37 34.5H11C9.34 34.5 8 33.16 8 31.5V27.6C9.45 27.25 10.5 25.95 10.5 24.4C10.5 22.85 9.45 21.55 8 21.2V17Z"
              fill="url(#tk-body)"
            />
            <path d="M12.5 24.4H35.5" stroke="#8C6D4F" strokeWidth="1.5" strokeDasharray="3 2.5" strokeLinecap="round" opacity="0.65" />
            <rect x="13" y="18.2" width="12" height="2.2" rx="1.1" fill="#A6825F" opacity="0.45" />
            <rect x="13" y="28.3" width="8.5" height="2.2" rx="1.1" fill="#A6825F" opacity="0.45" />
          </g>
        </svg>
      );

    case "coins":
      return (
        <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id="cn-top" x1="12" y1="12" x2="34" y2="26" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FDE68A" />
              <stop offset="100%" stopColor="#F59E0B" />
            </linearGradient>
            <linearGradient id="cn-side" x1="12" y1="20" x2="36" y2="38" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#D97706" />
              <stop offset="100%" stopColor="#B45309" />
            </linearGradient>
            <filter id="cn-sh" x="6" y="8" width="36" height="36" filterUnits="userSpaceOnUse">
              <feDropShadow dx="0" dy="3" stdDeviation="2.2" floodColor="#0F172A" floodOpacity="0.16" />
            </filter>
          </defs>
          <g filter="url(#cn-sh)">
            {/* Bottom coin */}
            <ellipse cx="25" cy="33" rx="12" ry="5" fill="url(#cn-side)" />
            <ellipse cx="25" cy="30.5" rx="12" ry="5" fill="url(#cn-top)" />
            {/* Middle coin */}
            <ellipse cx="23" cy="26.5" rx="12" ry="5" fill="url(#cn-side)" />
            <ellipse cx="23" cy="24" rx="12" ry="5" fill="url(#cn-top)" />
            {/* Top coin */}
            <ellipse cx="24.5" cy="19.5" rx="12" ry="5" fill="url(#cn-side)" />
            <ellipse cx="24.5" cy="17" rx="12" ry="5" fill="url(#cn-top)" />
            <ellipse cx="24.5" cy="17" rx="8.2" ry="3" stroke="#FEF3C7" strokeWidth="1.2" opacity="0.8" />
          </g>
        </svg>
      );

    case "bell":
      return (
        <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id="bl-body" x1="14" y1="10" x2="35" y2="36" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FDBA74" />
              <stop offset="55%" stopColor="#F97316" />
              <stop offset="100%" stopColor="#C2410C" />
            </linearGradient>
            <filter id="bl-sh" x="7" y="7" width="34" height="36" filterUnits="userSpaceOnUse">
              <feDropShadow dx="0" dy="3" stdDeviation="2.2" floodColor="#0F172A" floodOpacity="0.16" />
            </filter>
          </defs>
          <g filter="url(#bl-sh)" transform="rotate(10 24 24)">
            <circle cx="24" cy="34.5" r="4" fill="#9A3412" />
            <path
              d="M24 10C18.2 10 14 14.3 14 20.2V26.5L11 30.8C10.5 31.5 11 32.5 11.9 32.5H36.1C37 32.5 37.5 31.5 37 30.8L34 26.5V20.2C34 14.3 29.8 10 24 10Z"
              fill="url(#bl-body)"
            />
            <path
              d="M19 15.5C17.8 17 17.2 19 17.2 21.5"
              stroke="#FFEDD5"
              strokeWidth="2.2"
              strokeLinecap="round"
              opacity="0.7"
            />
          </g>
        </svg>
      );

    case "envelope":
      return (
        <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id="ev-body" x1="8" y1="14" x2="40" y2="36" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="100%" stopColor="#DCE3EE" />
            </linearGradient>
            <linearGradient id="ev-flap" x1="24" y1="14" x2="24" y2="27" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#F8FAFC" />
              <stop offset="100%" stopColor="#CBD5E1" />
            </linearGradient>
            <filter id="ev-sh" x="5" y="10" width="38" height="30" filterUnits="userSpaceOnUse">
              <feDropShadow dx="0" dy="3" stdDeviation="2.2" floodColor="#0F172A" floodOpacity="0.16" />
            </filter>
          </defs>
          <g filter="url(#ev-sh)" transform="rotate(-7 24 24)">
            <rect x="8" y="14" width="32" height="22" rx="4" fill="url(#ev-body)" />
            <path d="M9.5 15.5L24 26L38.5 15.5" fill="url(#ev-flap)" />
            <path d="M9.5 15.5L24 26L38.5 15.5" stroke="#CBD5E1" strokeWidth="1.2" strokeLinejoin="round" />
            <circle cx="24" cy="25.5" r="3.4" fill="#2563EB" />
            <circle cx="23.2" cy="24.6" r="1" fill="#93C5FD" opacity="0.85" />
          </g>
        </svg>
      );

    case "card":
      return (
        <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id="cd-body" x1="8" y1="12" x2="40" y2="36" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#475569" />
              <stop offset="100%" stopColor="#1E293B" />
            </linearGradient>
            <linearGradient id="cd-chip" x1="13" y1="21" x2="21" y2="27" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FDE68A" />
              <stop offset="100%" stopColor="#D97706" />
            </linearGradient>
            <filter id="cd-sh" x="5" y="10" width="38" height="30" filterUnits="userSpaceOnUse">
              <feDropShadow dx="0" dy="3" stdDeviation="2.2" floodColor="#0F172A" floodOpacity="0.18" />
            </filter>
          </defs>
          <g filter="url(#cd-sh)" transform="rotate(-9 24 24)">
            <rect x="8" y="14" width="32" height="21" rx="4" fill="url(#cd-body)" />
            <rect x="13" y="21" width="7.5" height="5.5" rx="1.4" fill="url(#cd-chip)" />
            <rect x="13" y="29.5" width="12" height="2" rx="1" fill="#94A3B8" opacity="0.65" />
            <circle cx="33.5" cy="29.8" r="2.8" fill="#38BDF8" opacity="0.85" />
            <circle cx="30.5" cy="29.8" r="2.8" fill="#818CF8" opacity="0.8" />
          </g>
        </svg>
      );

    case "cloud":
    default:
      return (
        <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id="cl-body" x1="12" y1="12" x2="36" y2="35" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="100%" stopColor="#CBD5E1" />
            </linearGradient>
            <filter id="cl-sh" x="5" y="10" width="38" height="30" filterUnits="userSpaceOnUse">
              <feDropShadow dx="0" dy="3" stdDeviation="2.2" floodColor="#0F172A" floodOpacity="0.16" />
            </filter>
          </defs>
          <g filter="url(#cl-sh)">
            <path
              d="M15.5 33H33.5C37.1 33 40 30.1 40 26.5C40 23.2 37.5 20.4 34.3 20C33.1 15.4 28.9 12 24 12C18.5 12 14 16.2 13.5 21.5C10.4 22.1 8 24.8 8 28C8 30.8 10.2 33 13 33H15.5Z"
              fill="url(#cl-body)"
            />
            <circle cx="33" cy="17" r="4.5" fill="#0082FB" />
            <path d="M33 14.8V19.2M30.8 17H35.2" stroke="#FFFFFF" strokeWidth="1.5" strokeLinecap="round" />
          </g>
        </svg>
      );
  }
}
