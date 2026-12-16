import type { FastHandsOperation } from "./types";

/**
 * 0 ms Instant Browser Command Grammar (inspired by Freefall's instant.py).
 * Matches unambiguous direct browser commands BEFORE calling any AI model ($0, ~1 ms).
 * Complex multi-step requests ("open Canva and search for pitch deck") return null
 * and automatically flow to Gemini Decision 2 Fast Hands.
 */

export interface InstantCommand {
  kind:
    | "scroll"
    | "navigate"
    | "go_back"
    | "go_forward"
    | "reload"
    | "press"
    | "type"
    | "target_action"
    | "batch_fill_memory";
  operation: FastHandsOperation;
  url?: string;
  deltaY?: number;
  key?: string;
  text?: string;
  targetDescription?: string;
  summary: string;
}

const QUICK_APP_URLS: Record<string, string> = {
  canva: "https://www.canva.com",
  stripe: "https://stripe.com",
  gmail: "https://mail.google.com",
  drive: "https://drive.google.com",
  calendar: "https://calendar.google.com",
  notion: "https://www.notion.so",
  figma: "https://www.figma.com",
  github: "https://github.com",
  vercel: "https://vercel.com",
  aws: "https://aws.amazon.com/startups/credits",
  linkedin: "https://www.linkedin.com",
  "hacker news": "https://news.ycombinator.com",
  hn: "https://news.ycombinator.com",
  sandbox: "rico://sandbox",
};

const POLITE_PREFIX = /^(?:please\s+|hey\s+rico[,\s]+|rico[,\s]+|can you\s+|could you\s+)+/i;
const PLEASE_SUFFIX = /\s+please[.!]*$/i;
const MULTI_STEP_MARKER = /\b(and|then|after|before|until|if|or|in\s+the|at\s+the|near|under|above|next\s+to)\b|[;,]/i;

const KEY_ALIASES: Record<string, string> = {
  enter: "Enter",
  return: "Enter",
  esc: "Escape",
  escape: "Escape",
  tab: "Tab",
  space: "Space",
  backspace: "Backspace",
  delete: "Delete",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  ctrl: "Control",
  control: "Control",
  cmd: "Meta",
  meta: "Meta",
  alt: "Alt",
  shift: "Shift",
};

function normalizeKeyCombo(raw: string): string | null {
  const parts = raw
    .trim()
    .replace(/\s*\+\s*/g, "+")
    .split(/[+\s]+/)
    .filter(Boolean);
  if (parts.length === 0 || parts.length > 4) return null;

  const mapped: string[] = [];
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (KEY_ALIASES[lower]) {
      mapped.push(KEY_ALIASES[lower]);
    } else if (/^[a-z0-9]$/i.test(part)) {
      mapped.push(part.length === 1 ? part.toLowerCase() : part);
    } else if (/^f([1-9]|1[0-2])$/i.test(part)) {
      mapped.push(part.toUpperCase());
    } else {
      return null;
    }
  }
  return mapped.join("+");
}

function unquote(s: string): string | null {
  const trimmed = s.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith("“") && trimmed.endsWith("”")))
  ) {
    return trimmed.slice(1, -1);
  }
  return null;
}

export function matchInstantCommand(
  rawInput: string,
  opts?: {
    lastScrollDeltaY?: number | null;
    lastScrollAt?: number | null;
    viewportHeight?: number;
  }
): InstantCommand | null {
  if (!rawInput || rawInput.includes("\n") || rawInput.length > 220) {
    return null;
  }

  let text = rawInput.trim().replace(POLITE_PREFIX, "").replace(PLEASE_SUFFIX, "").trim();
  text = text.replace(/[.!]+$/, "").trim();
  if (!text) return null;

  const lower = text.toLowerCase();
  const vh = opts?.viewportHeight ?? 760;

  // 1. Batch memory autofill ("fill form from memory" / "autofill this form")
  if (
    /^(?:auto)?fill\s+(?:the\s+|this\s+)?(?:startup\s+|application\s+|contact\s+)?form(?:\s+(?:from|with)\s+(?:my\s+)?memory(?:\.md)?)?$/i.test(
      lower
    )
  ) {
    return {
      kind: "batch_fill_memory",
      operation: "batch_fill_memory",
      summary: "Batch-fill all matching form fields from MEMORY.md in 1 pass",
    };
  }

  // 2. Navigation shortcuts
  if (/^(?:go\s+)?back(?:\s+a\s+page)?$/i.test(lower)) {
    return { kind: "go_back", operation: "go_back", summary: "Go back" };
  }
  if (/^(?:go\s+)?forward$/i.test(lower)) {
    return { kind: "go_forward", operation: "go_forward", summary: "Go forward" };
  }
  if (/^(?:reload|refresh)(?:\s+(?:the|this)\s+page)?$/i.test(lower)) {
    return { kind: "reload", operation: "reload", summary: "Reload page" };
  }

  // 3. Scroll commands & "again" / "a little more"
  const scrollMatch = lower.match(
    /^scroll\s+(up|down)(?:\s+(?:by\s+)?(\d{1,2})|\s+(a\s+(?:little\s+)?bit|a\s+little|a\s+lot|more))?$/i
  );
  if (scrollMatch) {
    const dir = scrollMatch[1] === "down" ? 1 : -1;
    let px = 420;
    if (scrollMatch[2]) {
      px = Math.max(120, Math.min(2400, parseInt(scrollMatch[2], 10) * 140));
    } else if (scrollMatch[3]) {
      px = scrollMatch[3].includes("lot") ? 960 : scrollMatch[3] === "more" ? 420 : 180;
    }
    return {
      kind: "scroll",
      operation: dir > 0 ? "scroll_down" : "scroll_up",
      deltaY: dir * px,
      summary: `Scroll ${dir > 0 ? "down" : "up"} ${px}px`,
    };
  }

  const pageScrollMatch = lower.match(
    /^(?:(?:scroll|go)\s+(up|down)\s+(?:(half)\s+(?:a\s+)?|(a|one|two|three|\d)\s+)?(?:full\s+)?(?:page|screen)s?|page\s+(up|down))$/i
  );
  if (pageScrollMatch) {
    const dirWord = pageScrollMatch[1] || pageScrollMatch[4];
    const dir = dirWord === "down" ? 1 : -1;
    let pages = 1;
    if (pageScrollMatch[2]) pages = 0.5;
    else if (pageScrollMatch[3]) {
      const map: Record<string, number> = { a: 1, one: 1, two: 2, three: 3 };
      pages = map[pageScrollMatch[3]] ?? Math.min(5, parseInt(pageScrollMatch[3], 10) || 1);
    }
    const deltaY = Math.round(dir * pages * vh * 0.85);
    return {
      kind: "scroll",
      operation: dir > 0 ? "scroll_down" : "scroll_up",
      deltaY,
      summary: `Scroll ${dir > 0 ? "down" : "up"} ${pages} page`,
    };
  }

  if (
    /^(?:again|once\s+more|keep\s+scrolling|scroll\s+more|a\s+little\s+more)$/i.test(lower) &&
    opts?.lastScrollDeltaY &&
    opts?.lastScrollAt &&
    Date.now() - opts.lastScrollAt <= 15_000
  ) {
    const scale = lower.includes("little") ? 0.5 : 1;
    const deltaY = Math.round(opts.lastScrollDeltaY * scale);
    return {
      kind: "scroll",
      operation: deltaY >= 0 ? "scroll_down" : "scroll_up",
      deltaY,
      summary: `Repeat scroll (${deltaY}px)`,
    };
  }

  // 4. Common browser keyboard shortcuts
  if (/^undo(?:\s+(?:that|it))?$/i.test(lower)) {
    return { kind: "press", operation: "press", key: "Control+z", summary: "Press Control+z (Undo)" };
  }
  if (/^redo(?:\s+(?:that|it))?$/i.test(lower)) {
    return { kind: "press", operation: "press", key: "Control+y", summary: "Press Control+y (Redo)" };
  }
  if (/^select\s+all$/i.test(lower)) {
    return { kind: "press", operation: "press", key: "Control+a", summary: "Press Control+a (Select all)" };
  }
  if (/^zoom\s+(in|out)$/i.test(lower)) {
    const isIn = lower.endsWith("in");
    return {
      kind: "press",
      operation: "press",
      key: isIn ? "Control+=" : "Control+-",
      summary: isIn ? "Zoom in" : "Zoom out",
    };
  }

  const pressMatch = text.match(/^press\s+(?:the\s+)?(.+?)(?:\s+key)?$/i);
  if (pressMatch && !MULTI_STEP_MARKER.test(pressMatch[1])) {
    const combo = normalizeKeyCombo(pressMatch[1]);
    if (combo) {
      return {
        kind: "press",
        operation: "press",
        key: combo,
        summary: `Press ${combo}`,
      };
    }
  }

  // 5. Direct "open <site>" (single destination only — multi-step goes to Decision 2!)
  const openMatch = text.match(/^(?:open|go\s+to|visit|navigate\s+to)\s+(.+)$/i);
  if (openMatch && !MULTI_STEP_MARKER.test(openMatch[1])) {
    const rawDest = openMatch[1].trim().replace(/^the\s+/i, "");
    const known = QUICK_APP_URLS[rawDest.toLowerCase()];
    if (known) {
      return {
        kind: "navigate",
        operation: "navigate",
        url: known,
        summary: `Open ${rawDest}`,
      };
    }
    if (/^(?:https?:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?$/i.test(rawDest)) {
      const url = /^https?:\/\//i.test(rawDest) ? rawDest : `https://${rawDest}`;
      return {
        kind: "navigate",
        operation: "navigate",
        url,
        summary: `Open ${url}`,
      };
    }
  }

  // 6. Direct quoted type: `type "hello world"`
  const typeMatch = text.match(/^type\s+(.+)$/i);
  if (typeMatch) {
    const quoted = unquote(typeMatch[1]);
    if (quoted) {
      return {
        kind: "type",
        operation: "type",
        text: quoted,
        summary: `Type "${quoted.slice(0, 40)}"`,
      };
    }
  }

  // 7. Direct single-target actions: "click <target>", "double click <target>", "right click <target>", "hover <target>"
  const targetActMatch = text.match(
    /^(double[\s-]+click|right[\s-]+click|hover(?:\s+over)?|click)\s+(?:on\s+)?(.+)$/i
  );
  if (targetActMatch && !MULTI_STEP_MARKER.test(targetActMatch[2])) {
    const verbRaw = targetActMatch[1].toLowerCase();
    const targetDescription = targetActMatch[2].trim();
    if (targetDescription.length >= 2 && targetDescription.length <= 70) {
      const operation: FastHandsOperation = verbRaw.startsWith("double")
        ? "double_click"
        : verbRaw.startsWith("right")
          ? "right_click"
          : verbRaw.startsWith("hover")
            ? "hover"
            : "click";
      return {
        kind: "target_action",
        operation,
        targetDescription,
        summary: `${operation} "${targetDescription}"`,
      };
    }
  }

  return null;
}
