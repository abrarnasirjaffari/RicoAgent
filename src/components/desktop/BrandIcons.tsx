import React from "react";

interface IconProps {
  className?: string;
}

/** Crisp custom browser-cursor + live wave icon for "Live Control" */
export function LiveControlIcon({ className = "w-[15px] h-[15px]" }: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M4.25 3.75L14.75 9.25L10.1 10.65L8.25 15.25L4.25 3.75Z"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <path
        d="M13.5 13.5C14.7 13.5 15.75 14.55 15.75 15.75"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <path
        d="M13.5 10.75C16.25 10.75 18.25 12.75 18.25 15.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity="0.55"
      />
    </svg>
  );
}

/** Authentic WhatsApp glyph */
export function WhatsAppGlyph({ className = "w-[12px] h-[12px]" }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91S17.5 2 12.04 2zm5.79 14.01c-.24.68-1.41 1.3-1.95 1.38-.5.08-1.13.11-1.82-.11-.42-.13-.96-.31-1.65-.61-2.9-1.25-4.79-4.18-4.94-4.38-.14-.2-1.18-1.57-1.18-3 0-1.43.75-2.13 1.01-2.42.26-.29.58-.36.77-.36.19 0 .39 0 .56.01.18.01.42-.07.66.5.24.58.82 2 .89 2.15.07.14.12.31.02.5-.1.19-.14.31-.29.48-.14.17-.3.38-.43.51-.14.14-.29.3-.13.59.17.29.74 1.22 1.59 1.98 1.09.97 2.01 1.28 2.3 1.42.29.14.46.12.63-.07.17-.19.72-.84.91-1.13.19-.29.38-.24.65-.14.26.1 1.68.79 1.97.94.29.14.48.22.55.34.07.12.07.69-.17 1.37z" />
    </svg>
  );
}

/** Authentic Telegram paper-plane glyph */
export function TelegramGlyph({ className = "w-[14px] h-[14px]" }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M21.4 3.5a1.2 1.2 0 0 0-1.26-.15L2.76 10.6a1.1 1.1 0 0 0 .06 2.05l4.42 1.46 1.66 5.2a.95.95 0 0 0 1.57.4l2.46-2.37 4.46 3.3a1.2 1.2 0 0 0 1.88-.7l2.58-15.2a1.2 1.2 0 0 0-.49-1.24zM9.68 14.35l8.18-6.48-6.4 7.75-.32 2.4-1.18-3.67h-.28z" />
    </svg>
  );
}

/** Crisp brand icon badges for Connectors */
export function ConnectorBrandIcon({
  id,
  className = "w-[18px] h-[18px]",
}: {
  id: string;
  className?: string;
}) {
  switch (id) {
    case "gmail":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M3.5 7.25v9.5c0 .97.78 1.75 1.75 1.75H6.5V11l5.5 4.1L17.5 11v7.5h1.25c.97 0 1.75-.78 1.75-1.75v-9.5c0-1.45-1.65-2.28-2.81-1.41L12 10.1 6.31 5.84C5.15 4.97 3.5 5.8 3.5 7.25z" fill="#EA4335" />
          <path d="M3.5 7.25V18.5h3V11l-3-3.75z" fill="#4285F4" opacity="0.9" />
          <path d="M20.5 7.25V18.5h-3V11l3-3.75z" fill="#34A853" opacity="0.9" />
        </svg>
      );
    case "gdrive":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M8.5 4.5h7l6 10.25h-7L8.5 4.5z" fill="#FBBC04" />
          <path d="M2.5 14.75L8.5 4.5l3.5 6-6 10.25-3.5-6z" fill="#34A853" />
          <path d="M6 20.75l3.5-6h12l-3.5 6H6z" fill="#4285F4" />
        </svg>
      );
    case "gcal":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="4" y="5" width="16" height="15" rx="3" stroke="#4285F4" strokeWidth="1.8" />
          <path d="M4 9.5h16" stroke="#4285F4" strokeWidth="1.6" />
          <path d="M8.5 3.5v3M15.5 3.5v3" stroke="#4285F4" strokeWidth="1.8" strokeLinecap="round" />
          <text x="12" y="16.5" textAnchor="middle" fill="#1F2937" fontSize="6.5" fontWeight="700" fontFamily="Inter, sans-serif">
            15
          </text>
        </svg>
      );
    case "notion":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="4" y="4" width="16" height="16" rx="3" stroke="currentColor" strokeWidth="1.7" />
          <path d="M8.5 16V8.5l7 7.5V8.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "slack":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M6 14.5a1.5 1.5 0 1 1 1.5 1.5H6v-1.5zm.75 0a1.5 1.5 0 1 1 3 0v3.75a1.5 1.5 0 1 1-3 0V14.5z" fill="#E01E5A" />
          <path d="M9.5 6a1.5 1.5 0 1 1-1.5 1.5V6h1.5zm0 .75a1.5 1.5 0 1 1 0 3H5.75a1.5 1.5 0 1 1 0-3H9.5z" fill="#36C5F0" />
          <path d="M18 9.5a1.5 1.5 0 1 1-1.5-1.5H18v1.5zm-.75 0a1.5 1.5 0 1 1-3 0V5.75a1.5 1.5 0 1 1 3 0V9.5z" fill="#2EB67D" />
          <path d="M14.5 18a1.5 1.5 0 1 1 1.5-1.5V18h-1.5zm0-.75a1.5 1.5 0 1 1 0-3h3.75a1.5 1.5 0 1 1 0 3H14.5z" fill="#ECB22E" />
        </svg>
      );
    case "stripe":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="3.5" y="3.5" width="17" height="17" rx="4.5" fill="#635BFF" />
          <path d="M11.6 10.2c0-.62.52-.86 1.37-.86.95 0 2.13.3 3.06.82V7.2c-1.02-.4-2.03-.57-3.06-.57-2.5 0-4.16 1.3-4.16 3.48 0 3.39 4.66 2.85 4.66 4.31 0 .73-.64.97-1.53.97-1.32 0-2.66-.54-3.68-1.26v3.02c1.13.49 2.38.75 3.68.75 2.57 0 4.33-1.27 4.33-3.48-.01-3.66-4.67-3.02-4.67-4.22z" fill="#FFFFFF" />
        </svg>
      );
    case "aws":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M5.5 15.8c3.6 2.5 9.1 2.5 13 0" stroke="#FF9900" strokeWidth="1.9" strokeLinecap="round" />
          <path d="M16.8 14.5l2.2.8-.6 2.2" stroke="#FF9900" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          <text x="12" y="12.5" textAnchor="middle" fill="currentColor" fontSize="7.2" fontWeight="700" fontFamily="Inter, sans-serif">
            aws
          </text>
        </svg>
      );
    case "quickbooks":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" fill="#2CA01C" />
          <path d="M10.2 9.2h-.9a2.8 2.8 0 0 0 0 5.6h.5v-1.4h-.5a1.4 1.4 0 0 1 0-2.8h.9v6.2h1.4V9.2h-1.4zm3.6 5.6h.9a2.8 2.8 0 0 0 0-5.6h-.5v1.4h.5a1.4 1.4 0 0 1 0 2.8h-.9V7.2h-1.4v7.6h1.4z" fill="#FFFFFF" />
        </svg>
      );
    case "discord":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
          <path d="M19.5 5.4A15.4 15.4 0 0 0 15.7 4l-.2.4a11 11 0 0 1 3.3 1.7 12.6 12.6 0 0 0-13.6 0A11 11 0 0 1 8.5 4.4L8.3 4A15.4 15.4 0 0 0 4.5 5.4C2.1 9 1.5 12.5 1.8 16a15.6 15.6 0 0 0 4.7 2.4l1-1.6a10 10 0 0 1-1.6-.8l.4-.3a11 11 0 0 0 11.4 0l.4.3c-.5.3-1 .6-1.6.8l1 1.6a15.6 15.6 0 0 0 4.7-2.4c.4-4-.6-7.5-2.7-10.6zM8.7 14c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8 1.6.8 1.6 1.8-.7 1.8-1.6 1.8zm6.6 0c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8 1.6.8 1.6 1.8-.7 1.8-1.6 1.8z" />
        </svg>
      );
    default:
      return null;
  }
}
