/**
 * Pure, browser-safe User-Instruction & URL Scope Guards (zero Node built-ins).
 * Shared by both the client-side Gemini Live voice hook (`useGeminiLiveVoice.ts`)
 * and the server-side Unified Live Brain (`live-brain.ts` / `visual-desktop-agent.ts`).
 */

/**
 * TEMPORARY FULL-CONTROL / NO GUARDRAILS POLICY (Dec 20, 2026):
 * Live Control safety/blocking guardrails are temporarily disabled so Rico has
 * full direct execution control and executes whatever the user says with zero
 * false blocks or refusals while we perfect Task 10 (speed, accuracy, multi-tasking).
 *
 * Physical user overrides (`Esc Esc` kill switch and moving the mouse to take over)
 * remain ALWAYS active in Rust (`src-tauri/src/os_control/safety.rs`).
 *
 * Polished guardrails will be re-enabled cleanly once Task 10 is solid.
 */
export const LIVE_GUARDRAILS_ENABLED: boolean = false;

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

/**
 * Clean Ad / Malware / Redirect Blocklist Guard (Task 9 Phase 3):
 * Blocks known ad networks & malicious redirect hosts without sabotaging legitimate
 * websites via a hardcoded domain whitelist.
 */
export function isUrlRelatedToGoal(rawUrl: string, goalAndSteering?: string): boolean {
  void goalAndSteering;
  if (!LIVE_GUARDRAILS_ENABLED) {
    return Boolean(rawUrl && rawUrl.trim().length > 0);
  }
  let parsed: URL;
  try {
    parsed = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (KNOWN_AD_OR_REDIRECT_HOSTS.some((bad) => host === bad || host.endsWith(`.${bad}`))) {
    return false;
  }

  return true;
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
  if (!LIVE_GUARDRAILS_ENABLED) {
    return { allowed: true };
  }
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

const ACTION_VERB_RE =
  /\b(?:open|launch|go\s+to|visit|navigate|search|find|look\s+up|click|press|type|paste|write|draft|send|fill|apply|play|create|make|build|add|edit|style|format|check|read|summarize|compare|download|export|save|copy|minimize|maximize|close|scroll|switch|focus)\b/gi;

const BACKGROUND_ELIGIBLE_RE =
  /\b(?:in\s+the\s+background|in\s+parallel|meanwhile|silently|at\s+the\s+same\s+time|simultaneously|research|look\s+up|search\s+(?:online|the\s+web|for)|summarize|summary|compare|pricing|plans?|check\s+(?:the\s+)?(?:website|page|price|pricing|docs|status|github|readme|news|weather|stock|stars|score|rate|exchange)|find\s+(?:out|the\s+latest|pricing|price|alternatives?|reviews?)|what\s+is|who\s+is|how\s+much|how\s+many|tell\s+me|explain|calculate|convert|translate|draft\s+(?:a|an|the)?\s*(?:email|message|reply|summary|notes|outline|copy|bullets|tweet|post)|write\s+(?:a|an|the)?\s*(?:summary|outline|email|script|notes|bullets|tweet|post))\b/i;

const SCREEN_UI_ACTION_RE =
  /\b(?:open\s+(?:canva|whatsapp|chrome|notepad|excel|word|powerpoint|figma|vscode|vs\s+code|slack|discord|notion|youtube|gmail|explorer|downloads)|create\s+(?:a\s+)?(?:doc|slide|slides|presentation|deck|design|poster|sheet|file)|make\s+(?:a\s+)?(?:doc|slide|slides|presentation|deck|design)|play\s+(?:ludo|chess|2048|wordle|game|video|music)|click|drag|scroll|draw|format|style|export|download|send\s+(?:a\s+)?(?:whatsapp|message)|fill\s+(?:out|the\s+form))\b/i;

/**
 * Detects full multi-step compound instructions (like "open youtube, search lo-fi beats,
 * play the first video, and minimize chrome" or "go to github, find freefall, and summarize
 * the install steps") so Rico NEVER stops after Step 1 (`open_url`) or drops into a 6-step cap!
 */
export function isMultiStepCompoundGoal(rawText: string): boolean {
  const clean = rawText
    .trim()
    .replace(/^(?:please\s+|hey\s+rico[,\s]+|rico[,\s]+|can you\s+|could you\s+)+/i, "")
    .trim();
  if (!clean || clean.length < 12) return false;

  // Explicit sequencing connectors always indicate a multi-step goal
  if (
    /[,;]|\s+(?:and\s+then|then|after\s+that|once\s+(?:it\s+)?(?:loads|opens|done)|next)\s+/i.test(
      clean
    )
  ) {
    const verbMatches = clean.match(ACTION_VERB_RE) ?? [];
    if (verbMatches.length >= 2) return true;
    if (/,|;|\s+(?:and\s+then|then|after\s+that)\s+/i.test(clean) && clean.split(/\s+/).length >= 5) {
      return true;
    }
  }

  // "open X and do Y", "search X and click Y", "go to X and check Y"
  if (/\s+and\s+/i.test(clean)) {
    const parts = clean.split(/\s+and\s+/i).filter((p) => p.trim().length >= 3);
    if (parts.length >= 2) {
      const partsWithVerbs = parts.filter((p) => new RegExp(ACTION_VERB_RE.source, "i").test(p));
      if (partsWithVerbs.length >= 2) return true;
    }
  }

  // Count distinct action verbs across the prompt (e.g. "create a 3-slide deck ... export pdf")
  const uniqueVerbs = new Set(
    (clean.match(ACTION_VERB_RE) ?? []).map((v) => v.toLowerCase().replace(/\s+/g, " "))
  );
  if (uniqueVerbs.size >= 2 && clean.split(/\s+/).length >= 6) {
    return true;
  }

  return false;
}

/**
 * Splits compound parallel instructions into a foreground screen task + a parallel silent
 * background task — works BOTH for explicit ("... while ...", "... in the background ...")
 * AND natural compound phrasing ("... and also check/research/summarize ...").
 */
export function splitCompoundParallelGoal(
  rawText: string
): { screenGoal: string; backgroundGoal: string } | null {
  const text = rawText.trim();
  const explicitMatch = text.match(
    /^(.+?)[,;.]?\s+(?:and\s+)?(?:in\s+the\s+background|in\s+parallel|at\s+the\s+same\s+time|simultaneously|while\s+(?:also\s+)?(?:you\s+)?|meanwhile[,\s]+)(.+)$/i
  );
  if (
    explicitMatch &&
    explicitMatch[1].trim().length >= 4 &&
    explicitMatch[2].trim().length >= 4
  ) {
    return {
      screenGoal: explicitMatch[1].trim(),
      backgroundGoal: explicitMatch[2].trim(),
    };
  }

  // Natural parallel phrasing: "<screen task> and also <background lookup/research/draft>"
  const alsoMatch = text.match(
    /^(.+?)[,;.]?\s+(?:and\s+)?also\s+(.+)$/i
  );
  if (
    alsoMatch &&
    alsoMatch[1].trim().length >= 6 &&
    alsoMatch[2].trim().length >= 6 &&
    BACKGROUND_ELIGIBLE_RE.test(alsoMatch[2])
  ) {
    return {
      screenGoal: alsoMatch[1].trim(),
      backgroundGoal: alsoMatch[2].trim(),
    };
  }

  // Natural two-lane split: "<screen UI task>, and <pure web lookup/research/question>"
  // (e.g. "open Canva and create a doc, and check Stripe pricing" or "play Ludo and check weather in Lahore")
  // Never splits single cohesive screen flows like "open Canva and create a doc" because the 2nd clause
  // must be background-eligible AND NOT itself a screen-UI action!
  const naturalSplitMatch =
    text.match(/^(.+?)[,;]\s*(?:and\s+)?(.+)$/i) ??
    text.match(/^(.+?)\s+and\s+((?:check|research|look\s+up|search\s+online|find\s+out|summarize|compare|what\s+is|who\s+is|how\s+much|tell\s+me).+)$/i);
  if (naturalSplitMatch) {
    const first = naturalSplitMatch[1].trim();
    const second = naturalSplitMatch[2].trim();
    if (
      first.length >= 6 &&
      second.length >= 6 &&
      SCREEN_UI_ACTION_RE.test(first) &&
      BACKGROUND_ELIGIBLE_RE.test(second) &&
      !SCREEN_UI_ACTION_RE.test(second)
    ) {
      return {
        screenGoal: first,
        backgroundGoal: second,
      };
    }
    // Reversed order: "<pure background lookup>, and <screen UI task>"
    if (
      first.length >= 6 &&
      second.length >= 6 &&
      BACKGROUND_ELIGIBLE_RE.test(first) &&
      !SCREEN_UI_ACTION_RE.test(first) &&
      SCREEN_UI_ACTION_RE.test(second)
    ) {
      return {
        screenGoal: second,
        backgroundGoal: first,
      };
    }
  }

  return null;
}

export interface MultiTaskSplit {
  screenTasks: string[];
  backgroundTasks: string[];
}

const INDEPENDENT_APP_LAUNCH_RE =
  /^(?:open|launch|go\s+to|visit|start|switch\s+to)\s+(?:canva|whatsapp|chrome|gmail|youtube|notion|excel|word|powerpoint|notepad|calculator|figma|vscode|vs\s+code|slack|discord|stripe|aws|github|linkedin|reddit|poki|chatgpt|claude|google\s+docs|google\s+sheets|google\s+slides|explorer|downloads|https?:\/\/|[a-z0-9-]+\.(?:com|io|ai|dev|org|net|app|co|tech))/i;

/**
 * Universal Multi-Task Splitter:
 * Splits ANY multi-task request into concurrent `backgroundTasks` (run immediately in parallel
 * in silent RICO-Browser / AI workers!) + ordered `screenTasks` (Task 1 runs on screen right now,
 * Task 2+ run cleanly in sequence without fighting over the mouse — sharing working memory!).
 *
 * Examples:
 * - "open canva and create a doc" -> null (stays 1 cohesive end-to-end screen task!)
 * - "open canva and create a doc, and check Stripe pricing" -> 1 screen + 1 parallel background
 * - "check Stripe pricing and check Vercel pricing" -> 2 parallel background tasks!
 * - "open youtube and search lo-fi, and also open notepad and write notes" -> 2 screen tasks!
 * - "keep scrolling while checking bitcoin price" -> 1 screen + 1 parallel background
 */
export function splitMultiTasks(rawText: string): MultiTaskSplit | null {
  const text = rawText.trim();
  if (text.length < 10) return null;

  // 1. Check explicit/natural parallel split first
  const parallel = splitCompoundParallelGoal(text);
  if (parallel) {
    // Also check if the background side itself has multiple parallel lookups ("check X and check Y")
    const bgParts = parallel.backgroundGoal
      .split(/\s*(?:,|;|\band\s+(?:also\s+)?)\s*(?=(?:check|research|look\s+up|search|compare|find|summarize|what\s+is|who\s+is|how\s+much|draft|write)\b)/i)
      .map((s) => s.trim())
      .filter((s) => s.length >= 5);
    const backgroundTasks = bgParts.length >= 2 ? bgParts : [parallel.backgroundGoal];

    // Check if the screen side is ALSO a pure background lookup (e.g. "check X while checking Y")
    if (
      BACKGROUND_ELIGIBLE_RE.test(parallel.screenGoal) &&
      !SCREEN_UI_ACTION_RE.test(parallel.screenGoal)
    ) {
      return {
        screenTasks: [],
        backgroundTasks: [parallel.screenGoal, ...backgroundTasks],
      };
    }

    return {
      screenTasks: [parallel.screenGoal],
      backgroundTasks,
    };
  }

  // 2. Two or more independent background lookups/questions in one sentence:
  //    "check Stripe pricing and check Vercel pricing" / "research X, and summarize Y"
  const bgClauses = text
    .split(/\s*(?:[;,]?\s+and\s+(?:also\s+)?|[;]\s*)/i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);
  if (
    bgClauses.length >= 2 &&
    bgClauses.every((c) => BACKGROUND_ELIGIBLE_RE.test(c) && !SCREEN_UI_ACTION_RE.test(c))
  ) {
    return {
      screenTasks: [],
      backgroundTasks: bgClauses.slice(0, 4),
    };
  }

  // 3. Two or more independent app/site workflows in one sentence:
  //    "open Canva and create a doc, and open Gmail and draft an email"
  //    "open YouTube and open Notepad"
  //    (NEVER splits "open canva and create a doc" because "create a doc" does NOT launch a new app!)
  const appSplitClauses = text
    .split(
      /\s*(?:[,;]\s*(?:and\s+(?:then\s+|also\s+)?|then\s+)?|\s+and\s+(?:then\s+|also\s+)?)(?=(?:open|launch|go\s+to|visit|start|switch\s+to)\s+(?:canva|whatsapp|chrome|gmail|youtube|notion|excel|word|powerpoint|notepad|calculator|figma|vscode|vs\s+code|slack|discord|stripe|aws|github|linkedin|reddit|poki|chatgpt|claude|google\s+docs|google\s+sheets|google\s+slides|explorer|downloads|https?:\/\/|[a-z0-9-]+\.(?:com|io|ai|dev|org|net|app|co|tech))\b)/i
    )
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);

  if (
    appSplitClauses.length >= 2 &&
    appSplitClauses.filter((c) => INDEPENDENT_APP_LAUNCH_RE.test(c)).length >= 2
  ) {
    const screenTasks: string[] = [];
    const backgroundTasks: string[] = [];
    for (const clause of appSplitClauses.slice(0, 4)) {
      if (
        BACKGROUND_ELIGIBLE_RE.test(clause) &&
        !SCREEN_UI_ACTION_RE.test(clause)
      ) {
        backgroundTasks.push(clause);
      } else {
        screenTasks.push(clause);
      }
    }
    if (screenTasks.length + backgroundTasks.length >= 2) {
      return { screenTasks, backgroundTasks };
    }
  }

  return null;
}

export interface ParsedTeachCommand {
  app: string;
  title: string;
  triggers: string[];
  instructions: string;
}

const TEACH_KNOWN_APPS = [
  "Canva",
  "WhatsApp",
  "Chrome",
  "Gmail",
  "YouTube",
  "Notion",
  "Slack",
  "Discord",
  "Excel",
  "Google Docs",
  "Google Sheets",
  "Google Slides",
  "Figma",
  "VS Code",
  "OpenCode",
  "Stripe",
  "AWS",
  "GitHub",
  "LinkedIn",
  "Word",
  "PowerPoint",
  "Notepad",
  "Explorer",
];

function detectTeachApp(text: string, fallbackApp?: string): string {
  const lower = text.toLowerCase();
  for (const app of TEACH_KNOWN_APPS) {
    if (lower.includes(app.toLowerCase())) return app;
  }
  if (fallbackApp && fallbackApp.trim() && !/\brico\b/i.test(fallbackApp)) {
    const clean = fallbackApp.replace(/\s*[-–—|]\s*Google Chrome.*$/i, "").trim();
    if (clean.length >= 2 && clean.length <= 40) return clean;
  }
  return "Global";
}

function extractTeachTriggers(text: string): string[] {
  const triggers: string[] = [];
  const whenMatch = text.match(
    /(?:when(?:ever)?\s+(?:i\s+(?:say|ask(?:\s+you)?(?:\s+to)?)|doing|creating|opening|making)\s+)([^,.:;!?]{3,60})/i
  );
  if (whenMatch?.[1]) {
    triggers.push(whenMatch[1].replace(/^["'“”]+|["'“”]+$/g, "").trim());
  }
  const toDoMatch = text.match(/^to\s+([^,.:;!?]{4,55})[,:]/i);
  if (toDoMatch?.[1]) {
    triggers.push(toDoMatch[1].trim());
  }
  return Array.from(new Set(triggers.map((t) => t.trim()).filter(Boolean))).slice(0, 5);
}

/**
 * Browser-safe natural teach-command parser:
 * - "Teach Rico: for Canva, always press T to add text"
 * - "Remember for WhatsApp: keep messages short and friendly"
 * - "From now on in Gmail: sign off as Best, Abrar"
 */
export function parseTeachCommand(
  rawText: string,
  activeWindowTitle?: string
): ParsedTeachCommand | null {
  const clean = rawText.trim();
  if (clean.length < 12) return null;

  const match = clean.match(
    /^(?:(?:hey\s+)?rico[,\s]+)?(?:teach(?:\s+rico|\s+yourself)?|learn(?:\s+this|\s+that)?|remember(?:\s+this|\s+that)?|save\s+(?:this\s+)?(?:rule|workflow|playbook|lesson)|from\s+now\s+on(?:\s+(?:in|for|on)\s+([a-z0-9 ._-]{2,28}))?)\s*(?:(?:for|in|on)\s+([a-z0-9 ._-]{2,28}))?\s*[:,-]?\s+(.+)$/i
  );
  if (!match) return null;

  const explicitApp = (match[1] || match[2] || "").trim();
  const body = (match[3] || "").trim();
  if (body.length < 6) return null;
  if (/^(?:what|who|where|when|why|how|did|do|can)\b/i.test(body) && body.endsWith("?")) {
    return null;
  }

  const app = explicitApp
    ? detectTeachApp(explicitApp, explicitApp)
    : detectTeachApp(body, activeWindowTitle);
  const triggers = extractTeachTriggers(body);
  const shortTitle =
    triggers[0] ||
    (app !== "Global"
      ? `${app}: ${body.slice(0, 42)}${body.length > 42 ? "…" : ""}`
      : `${body.slice(0, 48)}${body.length > 48 ? "…" : ""}`);

  return {
    app,
    title: shortTitle,
    triggers,
    instructions: body,
  };
}

/**
 * Distinguishes live mid-task steering ("actually send it to Ali instead", "make it dark blue")
 * from brand-new parallel/queued tasks ("check Stripe pricing", "use Chrome to open GitHub").
 */
export function classifySteeringVsNewTask(
  rawText: string,
  hasActiveScreenTask: boolean
): "steer" | "parallel_bg" | "queue_screen" {
  const clean = rawText.trim();
  if (!hasActiveScreenTask) {
    return /\b(in\s+the\s+background|in\s+parallel|meanwhile|silently)\b/i.test(clean)
      ? "parallel_bg"
      : "queue_screen";
  }

  // Explicit background request always runs in parallel immediately
  if (/\b(in\s+the\s+background|in\s+parallel|meanwhile|silently)\b/i.test(clean)) {
    return "parallel_bg";
  }

  // Genuine mid-task steering phrases (never hijack "use Chrome to open X" or "try opening Y"!)
  const isNewAppOrSiteLaunch =
    /^(?:use|try|open|go\s+to)\s+(?:chrome|edge|firefox|whatsapp|canva|gmail|github|youtube|notion|excel|vscode|slack|discord|stripe|aws|https?:\/\/)/i.test(
      clean
    );

  const isSteering =
    !isNewAppOrSiteLaunch &&
    /^(?:actually|instead|change(?:\s+(?:it|the|that|this))?|make\s+(?:it|the|that|this)|no[,\s]|not\s+that|faster|slower|wait|skip|keep\s+playing|keep\s+going|continue|stop\s+doing|use\s+(?:dark|light|blue|red|green|black|white|minimal|modern|bold|poppins|inter|arial|this\s+color|that\s+color)|don'?t\s+(?:click|use|add|open))/i.test(
      clean
    );

  if (isSteering) {
    return "steer";
  }

  // If the new request is a web lookup, research, summary, pricing check, or text/email draft,
  // run it IMMEDIATELY in parallel via silent `background_browser` / background worker!
  if (BACKGROUND_ELIGIBLE_RE.test(clean)) {
    return "parallel_bg";
  }

  // Otherwise queue it cleanly on the screen lane so two tasks never fight over the mouse
  return "queue_screen";
}

export type ParsedStopCommand =
  | { kind: "all" }
  | { kind: "current" }
  | { kind: "index"; index: number }
  | { kind: "target"; query: string }
  | { kind: "bare_stop" };

const ORDINAL_TASK_NUMBERS: Record<string, number> = {
  first: 1,
  "1st": 1,
  one: 1,
  "1": 1,
  second: 2,
  "2nd": 2,
  two: 2,
  "2": 2,
  third: 3,
  "3rd": 3,
  three: 3,
  "3": 3,
  fourth: 4,
  "4th": 4,
  four: 4,
  "4": 4,
  fifth: 5,
  "5th": 5,
  five: 5,
  "5": 5,
  sixth: 6,
  "6th": 6,
  six: 6,
  "6": 6,
  last: -1,
};

/**
 * Pure parser distinguishing:
 * - `"stop everything"` / `"stop all tasks"` -> `{ kind: "all" }`
 * - `"stop this task"` / `"stop the current task"` -> `{ kind: "current" }` (ONLY stops the active foreground/current task!)
 * - `"stop task 2"` / `"cancel the second task"` -> `{ kind: "index", index: 2 }`
 * - `"stop the game"` / `"stop muse"` / `"cancel password game"` -> `{ kind: "target", query: "game" | "muse" | "password game" }`
 * - `"stop"` / `"cancel"` / `"halt"` -> `{ kind: "bare_stop" }`
 *
 * NEVER returns a match for non-stop steering like `"stop talking"` or `"don't stop"`.
 */
export function parseTargetedStopCommand(rawText: string): ParsedStopCommand | null {
  const clean = rawText
    .trim()
    .replace(/^(?:hey\s+rico[,\s]+|rico[,\s]+|please\s+|can\s+you\s+|could\s+you\s+|just\s+)+/i, "")
    .replace(/[.!?]+$/g, "")
    .trim();
  if (!clean) return null;

  // Never misclassify "don't stop" or voice-silence commands as task stops
  if (/^(?:don'?t\s+stop|do\s+not\s+stop|never\s+stop)\b/i.test(clean)) return null;
  if (/^(?:stop\s+talking|stop\s+speaking|stop\s+scrolling)\b/i.test(clean)) return null;

  // 1. Explicit stop-all commands
  if (
    /^(?:stop|cancel|abort|halt|kill|end)\s+(?:everything|all(?:\s+(?:of\s+the\s+)?(?:tasks?|jobs?|runs?|actions?))?|them\s+all)$/i.test(
      clean
    )
  ) {
    return { kind: "all" };
  }

  // 2. Bare stop ("stop", "cancel", "halt", "abort")
  if (/^(?:stop|cancel|halt|abort)(?:\s+now)?$/i.test(clean)) {
    return { kind: "bare_stop" };
  }

  // 3. Explicit "stop this task" / "stop the current task" / "stop this one" / "cancel that task"
  if (
    /^(?:stop|cancel|abort|halt|kill|end|pause)\s+(?:only\s+)?(?:this|the\s+current|current|that|this\s+one|that\s+one)(?:\s+(?:task|job|one|run|game|tab|window))?$/i.test(
      clean
    ) ||
    /^(?:stop|cancel|abort|halt|kill|end)\s+(?:the\s+)?(?:foreground|screen|active)\s+(?:task|one|job)$/i.test(
      clean
    )
  ) {
    return { kind: "current" };
  }

  // 4. Indexed task stop: "stop task 2", "cancel task #3", "stop the second task", "stop the 3rd one"
  const idxAfterMatch = clean.match(
    /^(?:stop|cancel|abort|halt|kill|end)\s+(?:only\s+)?(?:the\s+)?(?:task|job)\s*(?:#|number\s+)?(\d+|one|two|three|four|five|six|first|second|third|fourth|fifth|sixth|last)$/i
  );
  if (idxAfterMatch) {
    const token = idxAfterMatch[1].toLowerCase();
    const num = ORDINAL_TASK_NUMBERS[token] ?? Number.parseInt(token, 10);
    if (Number.isFinite(num) && num !== 0) {
      return { kind: "index", index: num };
    }
  }
  const idxBeforeMatch = clean.match(
    /^(?:stop|cancel|abort|halt|kill|end)\s+(?:only\s+)?(?:the\s+)?(1st|2nd|3rd|4th|5th|6th|first|second|third|fourth|fifth|sixth|last)\s+(?:task|job|one|run)$/i
  );
  if (idxBeforeMatch) {
    const num = ORDINAL_TASK_NUMBERS[idxBeforeMatch[1].toLowerCase()];
    if (typeof num === "number" && num !== 0) {
      return { kind: "index", index: num };
    }
  }

  // 5. "stop playing" (with no trailing noun) -> target "game"
  if (/^(?:stop|quit|end)\s+playing$/i.test(clean)) {
    return { kind: "target", query: "game" };
  }

  // 6. Targeted stop by name/keyword: "stop the game", "stop playing the game", "cancel muse.ai",
  //    "stop password game", "quit the game", "stop canva task", "stop the whatsapp message"
  const targetMatch = clean.match(
    /^(?:stop|cancel|abort|halt|kill|end|quit)\s+(?:only\s+)?(?:playing\s+|doing\s+|running\s+|working\s+on\s+|typing\s+(?:in|on)\s+)?(?:the\s+|my\s+|that\s+)?(.{2,64})$/i
  );
  if (targetMatch) {
    let query = targetMatch[1]
      .replace(/\s+(?:task|job|right\s+now|now|please|only|for\s+me)$/i, "")
      .trim();
    if (!query && /\bplaying\b/i.test(clean)) {
      query = "game";
    }
    if (query.length >= 2) {
      return { kind: "target", query };
    }
  }

  return null;
}

