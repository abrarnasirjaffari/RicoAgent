import { classifySteeringVsNewTask } from "./user-intent-guard";
import type { OsBridgeWindowInfo } from "./os-bridge-client";

export type TaskLaneId = "screen" | "chrome_tab" | "bg_window" | "background";
export type TaskKindId =
  | "visual"
  | "bg_window"
  | "chrome_tab"
  | "background"
  | "background_browser"
  | "plan";

export interface LaneRouteDecision {
  lane: TaskLaneId;
  kind: Exclude<TaskKindId, "plan">;
  reason: string;
  resolvedUrl?: string;
  boundWindow?: OsBridgeWindowInfo;
  keepsMouseFree: boolean;
}

/**
 * Standard DOM-friendly web apps that run blazing-fast in a parallel background
 * Chrome tab (`@eN` DOM + 64 fields/sec `batch_fill`, mouse stays 100% free!).
 */
const DOM_FRIENDLY_WEB_DESTINATIONS: Array<{ pattern: RegExp; url: string; name: string }> = [
  { pattern: /\bgithub\b/i, url: "https://github.com", name: "GitHub" },
  { pattern: /\bgmail\b|\bgoogle\s+mail\b/i, url: "https://mail.google.com", name: "Gmail" },
  { pattern: /\bstripe\b/i, url: "https://dashboard.stripe.com", name: "Stripe" },
  { pattern: /\baws\b(?:\s+credits|\s+startups|\s+console|\s+billing)?/i, url: "https://aws.amazon.com/startups/credits", name: "AWS" },
  { pattern: /\bvercel\b/i, url: "https://vercel.com", name: "Vercel" },
  { pattern: /\blinear\b/i, url: "https://linear.app", name: "Linear" },
  { pattern: /\bnotion\b/i, url: "https://www.notion.so", name: "Notion" },
  { pattern: /\blinkedin\b/i, url: "https://www.linkedin.com", name: "LinkedIn" },
  { pattern: /\breddit\b/i, url: "https://www.reddit.com", name: "Reddit" },
  { pattern: /\bhacker\s*news\b|\bnews\.ycombinator\b/i, url: "https://news.ycombinator.com", name: "Hacker News" },
  { pattern: /\bgoogle\s+drive\b/i, url: "https://drive.google.com", name: "Google Drive" },
  { pattern: /\bgoogle\s+calendar\b/i, url: "https://calendar.google.com", name: "Google Calendar" },
  { pattern: /\bchatgpt\b/i, url: "https://chatgpt.com", name: "ChatGPT" },
  { pattern: /\bclaude\.ai\b/i, url: "https://claude.ai", name: "Claude" },
  { pattern: /\bwhatsapp\s+web\b/i, url: "https://web.whatsapp.com", name: "WhatsApp Web" },
  { pattern: /\bjira\b/i, url: "https://www.atlassian.com/software/jira", name: "Jira" },
  { pattern: /\bquickbooks\b/i, url: "https://quickbooks.intuit.com", name: "QuickBooks" },
  { pattern: /\bproduct\s*hunt\b/i, url: "https://www.producthunt.com", name: "Product Hunt" },
  { pattern: /\bwikipedia\b/i, url: "https://en.wikipedia.org", name: "Wikipedia" },
  { pattern: /\bstack\s*overflow\b/i, url: "https://stackoverflow.com", name: "Stack Overflow" },
  { pattern: /\bamazon\b/i, url: "https://www.amazon.com", name: "Amazon" },
  { pattern: /\bmuse(?:\.ai|\s+ai)?\b/i, url: "https://muse.ai", name: "Muse" },
  { pattern: /\bdiscord\s+web\b/i, url: "https://discord.com/app", name: "Discord Web" },
  { pattern: /\bslack\s+web\b/i, url: "https://app.slack.com", name: "Slack Web" },
];

/**
 * Pure research/pricing/comparison questions without an explicit URL should route
 * to grounded background research instead of forcing open a logged-in SaaS dashboard
 * (e.g. "Compare Stripe vs Paddle pricing" -> background research, NOT dashboard.stripe.com!).
 */
const PURE_BRAND_RESEARCH_QUESTION_RE =
  /^(?:please\s+)?(?:compare|what\s+is|what\s+are|who\s+is|how\s+much|how\s+many|how\s+does|explain|research|find\s+out|tell\s+me|summarize\s+the\s+difference)\b|\b(?:vs\.?|versus)\b.*\b(?:pricing|plans?|cost|fees|comparison|compare)\b/i;

/**
 * Canvas, creative editors, games, and video-watching surfaces that MUST stay on
 * the Main Screen lane (never forced into a headless/DOM-only background tab).
 */
const CANVAS_OR_GAME_HOSTS_RE =
  /\b(canva(?:\.com)?|figma(?:\.com)?|excalidraw(?:\.com)?|miro(?:\.com)?|photopea(?:\.com)?|poki(?:\.com)?|neal\.fun|ludoking(?:\.com)?|chess\.com|lichess\.org|nytimes\.com\/games\/wordle|2048|playhop|crazygames|docs\.google\.com|sheets\.google\.com|slides\.google\.com|docs\.new|sheets\.new|slides\.new|google\s+(?:docs|sheets|slides))\b/i;

const CANVAS_OR_VISUAL_SCREEN_INTENT_RE =
  /\b(play\s+(?:ludo|chess|2048|wordle|sudoku|tetris|snake|game|the\s+password\s+game)|password\s+game|i'?m\s+not\s+a\s+robot|draw\s+(?:a|an|the|on)|sketch\s+|drag\s+(?:and\s+drop|this|that|the)|create\s+(?:a\s+)?(?:slide|slides|presentation|pitch\s+deck|deck|poster|logo|banner|thumbnail|design)|make\s+(?:a\s+)?(?:slide|slides|presentation|pitch\s+deck|deck|poster|logo|banner|thumbnail|design)|guide\s+me|show\s+me\s+where|circle\s+the|highlight\s+the|on\s+(?:my\s+|the\s+)?screen|click\s+this|type\s+here|minimize\s+(?:the\s+|this\s+)?window|maximize\s+(?:the\s+|this\s+)?window|close\s+the\s+app\s+on\s+the)\b/i;

const VIDEO_PLAYBACK_RE =
  /\b(youtube|youtu\.be|netflix|twitch)\b.*\b(play|watch|video|music|short|shorts|pause|mute|fullscreen|next)\b|\b(play|watch)\b.*\b(youtube|video|music|netflix|twitch)\b/i;

const BACKGROUND_CAPABLE_DESKTOP_APPS = new Set([
  "notepad",
  "calculator",
  "whatsapp",
  "excel",
  "word",
  "powerpoint",
  "outlook",
  "slack",
  "discord",
  "notion",
  "code",
  "explorer",
  "terminal",
  "powershell",
  "cmd",
  "telegram",
  "postman",
  "obsidian",
  "teams",
]);

/**
 * Extracts an explicit native desktop app name mentioned in a task goal (e.g.
 * "in Notepad write ...", "in WhatsApp reply to ...", "in Excel update ...") so
 * TaskHub can bind it to an already-open Windows `hwnd` and run it IN PARALLEL
 * via Background Mode (`PrintWindow` + UIA `#N` + `PostMessageW`) without stealing
 * the user's mouse or blocking Task 1!
 */
export function extractTargetDesktopAppFromGoal(goal: string): string | null {
  const clean = goal.trim();
  // Never confuse "WhatsApp Web" with the native WhatsApp Desktop app
  if (/\bwhatsapp\s+web\b/i.test(clean)) return null;

  // Match explicit native desktop app references while avoiding English false positives
  // like "with promo code", "how to excel at sales", or "in word count".
  const explicitMatch = clean.match(
    /\b(?:in|on|inside|using|open|launch|switch\s+to|focus)\s+(notepad|calculator|calc|whatsapp|microsoft\s+excel|excel|microsoft\s+word|word(?!\s+(?:count|limit|wrap|bank|list|search|game))|powerpoint|outlook|slack|discord|notion|vs\s*code|vscode|visual\s+studio\s+code|file\s+explorer|explorer|terminal|powershell|cmd|paint|mspaint|telegram|spotify|postman|obsidian|microsoft\s+teams|teams)\b/i
  );
  if (explicitMatch) {
    const raw = explicitMatch[1].toLowerCase().replace(/\s+/g, " ");
    if (raw === "calc") return "calculator";
    if (raw === "vs code" || raw === "vscode" || raw === "visual studio code") return "code";
    if (raw === "mspaint") return "paint";
    if (raw === "file explorer") return "explorer";
    if (raw === "microsoft excel") return "excel";
    if (raw === "microsoft word") return "word";
    if (raw === "microsoft teams") return "teams";
    return raw;
  }
  return null;
}

export function isBackgroundCapableDesktopApp(appName: string): boolean {
  return BACKGROUND_CAPABLE_DESKTOP_APPS.has(appName.trim().toLowerCase());
}

export function findMatchingOpenWindow(
  windows: OsBridgeWindowInfo[],
  appHint: string
): OsBridgeWindowInfo | null {
  const q = appHint.trim().toLowerCase();
  if (!q) return null;
  return (
    windows.find((w) => {
      const proc = w.process_name.toLowerCase();
      const title = w.title.toLowerCase();
      if (q === "code") return proc.includes("code.exe") || title.includes("visual studio code");
      if (q === "explorer") return proc === "explorer.exe" && !title.includes("program manager");
      if (q === "calculator") return proc.includes("calc") || title.includes("calculator");
      return proc.includes(q) || title.includes(q);
    }) ?? null
  );
}

/**
 * Extracts an explicit URL (`https://...`, `data:text/html,...`, bare domain like
 * `stripe.com/pricing`) or resolves a well-known DOM-friendly web destination
 * (GitHub, Gmail, Stripe, AWS, Vercel, Linear, Notion, Hacker News, etc.).
 */
export function resolveWebUrlFromGoal(
  goal: string,
  explicitUrl?: string,
  allowKnownAppNames = true
): string | null {
  if (explicitUrl?.trim()) {
    const raw = explicitUrl.trim();
    return /^https?:\/\//i.test(raw) || /^data:text\/html/i.test(raw) ? raw : `https://${raw}`;
  }
  const urlMatch = goal.match(/https?:\/\/[^\s"'<>]+/i);
  if (urlMatch) return urlMatch[0].replace(/[.,;!?)]+$/, "");

  const domainMatch = goal.match(
    /\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|io|ai|dev|org|net|app|co|tech|gov|edu|fun)(?:\/[^\s"'<>]*)?)\b/i
  );
  if (domainMatch) {
    const rawDomain = domainMatch[1].replace(/[.,;!?)]+$/, "");
    // Fix common voice transcription slip ("needle.fun" -> "neal.fun")
    const fixedDomain = /^needle\.fun\b/i.test(rawDomain)
      ? rawDomain.replace(/^needle\.fun/i, "neal.fun")
      : rawDomain;
    if (/^neal\.fun\/?$/i.test(fixedDomain)) {
      if (/\bpassword\s+game\b/i.test(goal)) return "https://neal.fun/password-game/";
      if (/\b(?:captcha|recaptcha|not\s+a\s+robot)\b/i.test(goal)) {
        return "https://neal.fun/not-a-robot/";
      }
    }
    return `https://${fixedDomain}`;
  }

  if (/\bpassword\s+game\b/i.test(goal)) {
    return "https://neal.fun/password-game/";
  }
  if (/\b(?:not\s+a\s+robot|captcha\s+game|recaptcha\s+game)\b/i.test(goal)) {
    return "https://neal.fun/not-a-robot/";
  }

  if (allowKnownAppNames && !PURE_BRAND_RESEARCH_QUESTION_RE.test(goal.trim())) {
    for (const dest of DOM_FRIENDLY_WEB_DESTINATIONS) {
      if (dest.pattern.test(goal)) {
        return dest.url;
      }
    }
  }

  return null;
}

export function isCanvasOrVisualScreenGoal(goal: string, explicitUrl?: string): boolean {
  const combined = `${goal} ${explicitUrl || ""}`;
  if (CANVAS_OR_GAME_HOSTS_RE.test(combined)) return true;
  if (CANVAS_OR_VISUAL_SCREEN_INTENT_RE.test(goal)) return true;
  if (VIDEO_PLAYBACK_RE.test(combined)) return true;
  // Paint / drawing native app needs visual canvas driving
  const appHint = extractTargetDesktopAppFromGoal(goal);
  if (appHint === "paint" || appHint === "spotify") return true;
  return false;
}

export function looksLikeWebLookupGoal(goal: string, explicitUrl?: string): boolean {
  if (explicitUrl?.trim()) return true;
  if (resolveWebUrlFromGoal(goal, explicitUrl, false)) return true;
  return /\b(check\s+website|scrape|fetch\s+page|browse|look\s+up|search\s+(?:online|the\s+web|for|google|github)|check\s+(?:the\s+)?(?:pricing|price|docs|status|readme|news|weather|github)|find\s+(?:out|online|pricing|the\s+latest)|compare\s+(?:prices|pricing|plans))\b/i.test(
    goal
  );
}

/**
 * Pure Task 10C Automatic 4-Lane Multi-Tasking Router:
 *
 * - **Lane 1 (`chrome_tab`)**: Standard web tasks (URLs, SaaS dashboards, forms, GitHub,
 *   Gmail, Stripe, AWS, Vercel, etc.) → parallel background tabs in user's REAL Chrome
 *   via `@eN` DOM + 64 fields/sec `batch_fill`. User's real mouse & focus stay 100% free!
 * - **Lane 2 (`bg_window`)**: Native desktop apps (Notepad, WhatsApp, Excel, Calculator,
 *   Slack, Discord, VS Code, etc.) → parallel background windows via `PrintWindow` +
 *   Windows UIA `#N` + `PostMessageW`. User's real mouse & focus stay 100% free!
 * - **Lane 3 (`background`)**: Pure web research / AI drafting / price comparisons →
 *   silent parallel workers (`background_browser` / grounded search).
 * - **Lane 4 (`screen`)**: Reserved strictly for `<canvas>` apps (Canva, Figma, Excalidraw),
 *   browser games (Poki, Wordle, 2048, Ludo, Password Game), video watching, Guide Mode,
 *   or tasks that explicitly need foreground mouse/keyboard driving!
 */
export function decideTaskLane(opts: {
  goal: string;
  explicitUrl?: string;
  requestedKind: TaskKindId;
  extensionConnected: boolean;
  screenBusy: boolean;
  openWindows: OsBridgeWindowInfo[];
  claimedHwnds: Set<number>;
  preferBackgroundWindow?: boolean;
  guideMode?: boolean;
}): LaneRouteDecision {
  const goal = opts.goal.trim();
  const normalizedKind = opts.requestedKind === "plan" ? "visual" : opts.requestedKind;

  // 1. Guide Mode always draws annotations directly on the live Main Screen
  if (opts.guideMode) {
    return {
      lane: "screen",
      kind: "visual",
      reason: "Guide Mode draws live annotations on screen.",
      resolvedUrl: resolveWebUrlFromGoal(goal, opts.explicitUrl, false) ?? undefined,
      keepsMouseFree: false,
    };
  }

  // 2. Explicit silent background research / headless browser request
  if (normalizedKind === "background" || normalizedKind === "background_browser") {
    const isWeb = normalizedKind === "background_browser" || looksLikeWebLookupGoal(goal, opts.explicitUrl);
    return {
      lane: "background",
      kind: isWeb ? "background_browser" : "background",
      reason: "Explicit parallel background worker request.",
      resolvedUrl: resolveWebUrlFromGoal(goal, opts.explicitUrl, false) ?? undefined,
      keepsMouseFree: true,
    };
  }

  // 3. Explicit `chrome_tab` request
  if (normalizedKind === "chrome_tab") {
    const resolvedUrl = resolveWebUrlFromGoal(goal, opts.explicitUrl, true);
    if (opts.extensionConnected && resolvedUrl) {
      return {
        lane: "chrome_tab",
        kind: "chrome_tab",
        reason: "Explicit parallel Chrome tab lane.",
        resolvedUrl,
        keepsMouseFree: true,
      };
    }
    if (resolvedUrl && !isCanvasOrVisualScreenGoal(goal, resolvedUrl)) {
      return {
        lane: "background",
        kind: "background_browser",
        reason: "Chrome Extension offline — falling back to silent background browser.",
        resolvedUrl,
        keepsMouseFree: true,
      };
    }
    return {
      lane: "screen",
      kind: "visual",
      reason: "Chrome tab lane unavailable — falling back to Main Screen.",
      resolvedUrl: resolvedUrl ?? undefined,
      keepsMouseFree: false,
    };
  }

  // 4. Explicit `bg_window` request
  const appHint = extractTargetDesktopAppFromGoal(goal);
  const matchedWindow =
    appHint && isBackgroundCapableDesktopApp(appHint)
      ? findMatchingOpenWindow(opts.openWindows, appHint)
      : null;
  const windowIsFree = Boolean(matchedWindow && !opts.claimedHwnds.has(matchedWindow.hwnd));

  if (normalizedKind === "bg_window") {
    if (matchedWindow && windowIsFree) {
      return {
        lane: "bg_window",
        kind: "bg_window",
        reason: `Explicit background window bound to "${matchedWindow.title}".`,
        boundWindow: matchedWindow,
        keepsMouseFree: true,
      };
    }
    return {
      lane: "screen",
      kind: "visual",
      reason: "No free open background window matched — falling back to Main Screen.",
      keepsMouseFree: false,
    };
  }

  // 5. Reserve Main Screen strictly for `<canvas>`, visual games, video playback, & visual drags.
  //    Smart multi-tasking exception: `The Password Game` (neal.fun/password-game/) is 100% pure
  //    HTML DOM (`contenteditable` + text rules) — when the Main Screen is already busy AND Chrome
  //    Extension is connected, run it IN PARALLEL on a background Chrome tab (`chrome_tab` lane)!
  const isDomPlayablePasswordGame =
    /\bpassword\s+game\b|neal\.fun\/password-game/i.test(`${goal} ${opts.explicitUrl || ""}`);
  if (isDomPlayablePasswordGame && opts.screenBusy && opts.extensionConnected) {
    return {
      lane: "chrome_tab",
      kind: "chrome_tab",
      reason:
        "Auto-routed pure-DOM Password Game to parallel background Chrome tab (keeps Main Screen & mouse 100% free)!",
      resolvedUrl: "https://neal.fun/password-game/",
      keepsMouseFree: true,
    };
  }

  if (isCanvasOrVisualScreenGoal(goal, opts.explicitUrl)) {
    return {
      lane: "screen",
      kind: "visual",
      reason: "Canvas, game, or visual screen interaction reserved for Main Screen lane.",
      resolvedUrl: resolveWebUrlFromGoal(goal, opts.explicitUrl, false) ?? undefined,
      keepsMouseFree: false,
    };
  }

  // 6. Auto-route native desktop apps (Notepad, WhatsApp, Excel, Calculator, etc.)
  //    to parallel `bg_window` (`PrintWindow` + UIA `#N` + `PostMessageW`) so mouse stays free!
  if (
    matchedWindow &&
    windowIsFree &&
    (!matchedWindow.is_foreground || opts.screenBusy || Boolean(opts.preferBackgroundWindow))
  ) {
    return {
      lane: "bg_window",
      kind: "bg_window",
      reason: `Auto-routed native app "${matchedWindow.title}" to parallel background window (mouse stays free).`,
      boundWindow: matchedWindow,
      keepsMouseFree: true,
    };
  }

  // 7. Auto-route standard web tasks (URLs, forms, GitHub, Gmail, Stripe, AWS, Vercel, etc.)
  //    to parallel background Chrome tabs (`@eN` DOM + 64 fields/sec `batch_fill`, mouse stays free!)
  const webUrl = resolveWebUrlFromGoal(goal, opts.explicitUrl, true);
  const explicitForegroundOnly = /\b(in\s+foreground|bring\s+to\s+front|show\s+me\s+chrome|switch\s+to\s+chrome)\b/i.test(
    goal
  );
  if (
    opts.extensionConnected &&
    webUrl &&
    !explicitForegroundOnly &&
    !matchedWindow // Don't steal native Notion/Slack/Discord desktop app if already open in background!
  ) {
    return {
      lane: "chrome_tab",
      kind: "chrome_tab",
      reason: `Auto-routed web task (${webUrl}) to silent background Chrome tab (@eN DOM, mouse stays free).`,
      resolvedUrl: webUrl,
      keepsMouseFree: true,
    };
  }

  // 8. If Screen is busy and this is a parallelizable web task/lookup/research/draft
  //    (and NOT an explicit native desktop app like Calculator/Notepad/Excel!),
  //    run immediately in parallel on the silent `background` lane with its own isolated
  //    virtual Playwright mouse & keyboard (never colliding with the Screen task!).
  if (
    opts.screenBusy &&
    !appHint &&
    (classifySteeringVsNewTask(goal, true) === "parallel_bg" ||
      (Boolean(webUrl) && !explicitForegroundOnly && !opts.extensionConnected))
  ) {
    const isWeb = Boolean(webUrl) || looksLikeWebLookupGoal(goal, opts.explicitUrl);
    return {
      lane: "background",
      kind: isWeb ? "background_browser" : "background",
      reason: "Screen lane busy — auto-routed web task to isolated parallel browser worker (dedicated virtual mouse/keyboard).",
      resolvedUrl: webUrl ?? resolveWebUrlFromGoal(goal, opts.explicitUrl, false) ?? undefined,
      keepsMouseFree: true,
    };
  }

  // 9. Default: Main Screen Drive lane
  return {
    lane: "screen",
    kind: "visual",
    reason: "Routed to Main Screen Drive lane.",
    resolvedUrl: webUrl ?? undefined,
    keepsMouseFree: false,
  };
}
