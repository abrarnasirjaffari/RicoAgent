/**
 * Pure, browser-safe User-Instruction & URL Scope Guards (zero Node built-ins).
 * Shared by both the client-side Gemini Live voice hook (`useGeminiLiveVoice.ts`)
 * and the server-side Unified Live Brain (`live-brain.ts` / `visual-desktop-agent.ts`).
 */

/**
 * Strict User-Command Gate: prevents unprompted autonomous actions when the pill opens,
 * when background room noise occurs, or when a game/app happens to be visible on screen.
 */
export function hasValidUserInstruction(
  transcript: string,
  transcriptTs: number,
  nowMs = Date.now(),
  maxAgeMs = 18_000
): boolean {
  const clean = transcript.replace(/\[[^\]]*\]/g, " ").trim();
  const hasRealWords = /[A-Za-z\u00C0-\u024F\u0600-\u06FF\u4E00-\u9FFF]{2,}/.test(clean);
  if (!hasRealWords) return false;
  return nowMs - transcriptTs >= 0 && nowMs - transcriptTs <= maxAgeMs;
}

const KNOWN_AD_OR_REDIRECT_HOSTS = [
  "doubleclick.net",
  "googlesyndication.com",
  "googleadservices.com",
  "adservice.google.com",
  "taboola.com",
  "outbrain.com",
  "propellerads.com",
  "popads.net",
];

const SEARCH_ENGINE_HOSTS = ["google.com", "duckduckgo.com", "bing.com"];

const GOAL_STOP_WORDS = new Set([
  "open",
  "play",
  "start",
  "launch",
  "go",
  "to",
  "the",
  "a",
  "an",
  "in",
  "on",
  "and",
  "for",
  "of",
  "with",
  "online",
  "game",
  "site",
  "website",
  "page",
  "tab",
  "new",
  "chrome",
  "browser",
  "please",
  "rico",
  "keep",
  "playing",
  "it",
  "me",
  "my",
]);

/**
 * Strict URL Scope Guard: ensures Rico NEVER opens an unrequested website (like an ad
 * banner or unrelated site such as higgsfield.ai) when executing a user's task!
 */
export function isUrlRelatedToGoal(rawUrl: string, goalAndSteering: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
  } catch {
    return false;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (KNOWN_AD_OR_REDIRECT_HOSTS.some((bad) => host === bad || host.endsWith(`.${bad}`))) {
    return false;
  }

  if (SEARCH_ENGINE_HOSTS.some((se) => host === se || host.endsWith(`.${se}`))) {
    return true;
  }

  const goalLower = goalAndSteering.toLowerCase();
  const goalKeywords = (goalLower.match(/[a-z0-9]{3,}/g) ?? []).filter(
    (w) => !GOAL_STOP_WORDS.has(w)
  );
  if (goalKeywords.length === 0) {
    return true;
  }

  const urlHaystack = `${host}${parsed.pathname}${parsed.search}`.toLowerCase();
  if (goalKeywords.some((kw) => urlHaystack.includes(kw))) {
    return true;
  }

  const asksForGame = /\b(ludo|chess|checkers|uno|solitaire|tetris|game)\b/i.test(goalLower);
  if (
    asksForGame &&
    /\b(poki|crazygames|ludoking|miniclip|coolmathgames|msn|arkadium|boardgamearena|lichess|chess\.com|247games|cardgames|playhop|y8)\b/i.test(
      host
    )
  ) {
    return true;
  }

  return false;
}

/**
 * Hard Destructive Window/Tab Close Guard:
 * - NEVER allows `Alt+F4` or `Ctrl+Shift+W` (which close ALL browser tabs / entire window!)
 *   unless the user explicitly asked to close all tabs / close the window / quit the app.
 * - NEVER allows `Ctrl+W` (closes the whole browser tab!) when the user asked to close a
 *   web popup, modal, ad, dialog, cookie banner, or notification!
 */
export function classifyCloseHotkeySafety(
  combo: string,
  userUtterance: string
): { allowed: boolean; rerouteToPopupDismiss?: boolean; reason?: string } {
  const norm = combo.toLowerCase().replace(/\s+/g, "");
  const cleanUser = userUtterance.toLowerCase();

  const isCloseAllTabsOrWindow =
    norm === "alt+f4" || norm === "ctrl+shift+w" || norm === "control+shift+w";
  if (isCloseAllTabsOrWindow) {
    const explicitQuit =
      /\b(close\s+all\s+tabs|close\s+(?:the\s+)?(?:whole\s+|entire\s+)?window|close\s+chrome|quit\s+|exit\s+)\b/i.test(
        cleanUser
      );
    if (!explicitQuit) {
      return {
        allowed: false,
        rerouteToPopupDismiss: /\b(popup|pop-up|pop\s+up|modal|dialog|ad|banner|overlay|cookie|notification)\b/i.test(
          cleanUser
        ),
        reason: `Blocked ${combo} — prevents closing all browser tabs/window unexpectedly.`,
      };
    }
  }

  const isCloseTab = norm === "ctrl+w" || norm === "control+w" || norm === "ctrl+f4";
  if (isCloseTab) {
    const askedForPopup =
      /\b(popup|pop-up|pop\s+up|modal|dialog|ad|banner|overlay|cookie|notification|prompt|box|alert)\b/i.test(
        cleanUser
      );
    const explicitlyAskedForTab = /\b(close\s+(?:this\s+|the\s+|current\s+)?tab)\b/i.test(
      cleanUser
    );
    if (askedForPopup && !explicitlyAskedForTab) {
      return {
        allowed: false,
        rerouteToPopupDismiss: true,
        reason: `Blocked ${combo} because user asked to close a popup/modal, NOT the browser tab!`,
      };
    }
  }

  return { allowed: true };
}

const CANONICAL_APP_TO_HOST: Record<string, string> = {
  canva: "canva.com",
  youtube: "youtube.com",
  yt: "youtube.com",
  "you tube": "youtube.com",
  gmail: "mail.google.com",
  github: "github.com",
  google: "google.com",
  chatgpt: "chatgpt.com",
  claude: "claude.ai",
  stripe: "dashboard.stripe.com",
  vercel: "vercel.com",
  linkedin: "linkedin.com",
  reddit: "reddit.com",
  netflix: "netflix.com",
  twitch: "twitch.tv",
  instagram: "instagram.com",
  facebook: "facebook.com",
  amazon: "amazon.com",
  poki: "poki.com",
  notion: "notion.so",
  drive: "drive.google.com",
  "google drive": "drive.google.com",
  calendar: "calendar.google.com",
};

/**
 * Canonical deduplication key for opening apps/URLs so `open_url("https://canva.com")`,
 * `open_url("https://www.canva.com/")`, and `open_app("canva")` ALL map to `"open:canva.com"`
 * and NEVER open the same website twice!
 */
export function canonicalOpenDedupeKey(rawUrlOrApp: string): string {
  const clean = rawUrlOrApp
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/+$/, "");

  if (CANONICAL_APP_TO_HOST[clean]) {
    return `open:${CANONICAL_APP_TO_HOST[clean]}`;
  }
  return `open:${clean}`;
}

