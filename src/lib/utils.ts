import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export type DateInput = Date | string | number | null | undefined;

function toValidDate(input: DateInput): Date | null {
  if (input === null || input === undefined || input === "") return null;
  const parsed = input instanceof Date ? new Date(input.getTime()) : new Date(input);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function fallbackDisplay(input: DateInput): string {
  if (typeof input === "string" && input.trim().length > 0) {
    return input.trim();
  }
  return "—";
}

/**
 * Formats a date into a short human-readable local date (e.g., "Dec 13, 2026").
 * Returns the original non-empty string or "—" when the input is not a valid date.
 */
export function formatShortDate(date: DateInput): string {
  const parsed = toValidDate(date);
  if (!parsed) return fallbackDisplay(date);

  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(parsed);
}

/**
 * Formats a date into a full local date & time string suitable for hover tooltips.
 */
export function formatExactTimestamp(date: DateInput): string {
  const parsed = toValidDate(date);
  if (!parsed) return fallbackDisplay(date);

  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(parsed);
}

/**
 * Formats a date as a friendly relative time (e.g., "Just now", "5 min ago",
 * "2 hours ago", "Yesterday", "3 days ago") and falls back to `formatShortDate`
 * for timestamps 7 days or older.
 */
export function formatRelativeTime(date: DateInput, now: Date = new Date()): string {
  const parsed = toValidDate(date);
  if (!parsed) return fallbackDisplay(date);

  const diffMs = now.getTime() - parsed.getTime();
  const absSeconds = Math.floor(Math.abs(diffMs) / 1000);

  if (absSeconds < 45) {
    return "Just now";
  }

  // Future timestamps more than 45s ahead show the short date cleanly
  if (diffMs < 0) {
    return formatShortDate(parsed);
  }

  const minutes = Math.floor(absSeconds / 60);
  if (minutes < 60) {
    return minutes === 1 ? "1 min ago" : `${minutes} min ago`;
  }

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  }

  const days = Math.floor(hours / 24);
  if (days === 1) {
    return "Yesterday";
  }
  if (days < 7) {
    return `${days} days ago`;
  }

  return formatShortDate(parsed);
}
