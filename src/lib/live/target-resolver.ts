import type { SemanticElementNode } from "@/lib/browser/types";

/**
 * Tier-1 0 ms Fuzzy DOM Target Resolver with Reading-Order Ordinals
 * (ported and adapted from Freefall's src/freefall/live/resolve.py).
 *
 * Resolves natural descriptions like:
 *   - "the Save Draft button"
 *   - "the second link"
 *   - "the first search box"
 *   - "the last result"
 * in < 1 ms at $0 cost before falling back to Gemini Decision 2 (Tier 2)
 * or Eyes visual coordinate grounding (Tier 3).
 */

const TEXT_ROLES = new Set(["textbox", "searchbox", "combobox"]);
const BUTTON_ROLES = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "tab",
  "menuitem",
  "option",
]);

const ROLE_WORDS: Record<string, Set<string>> = {
  field: TEXT_ROLES,
  box: TEXT_ROLES,
  input: TEXT_ROLES,
  textbox: TEXT_ROLES,
  searchbox: new Set(["searchbox", "textbox"]),
  bar: TEXT_ROLES,
  button: new Set(["button"]),
  btn: new Set(["button"]),
  link: new Set(["link"]),
  checkbox: new Set(["checkbox", "switch"]),
  radio: new Set(["radio"]),
  tab: new Set(["tab"]),
  menu: new Set(["menuitem", "button"]),
  dropdown: new Set(["combobox", "button"]),
  select: new Set(["combobox"]),
};

const ORDINALS: Record<string, number> = {
  first: 1,
  "1st": 1,
  second: 2,
  "2nd": 2,
  third: 3,
  "3rd": 3,
  fourth: 4,
  "4th": 4,
  fifth: 5,
  "5th": 5,
  sixth: 6,
  "6th": 6,
  seventh: 7,
  "7th": 7,
  eighth: 8,
  "8th": 8,
  ninth: 9,
  "9th": 9,
  tenth: 10,
  "10th": 10,
  last: -1,
};

const STOP_WORDS = new Set([
  "the",
  "a",
  "an",
  "on",
  "in",
  "of",
  "to",
  "at",
  "for",
  "please",
  "that",
  "this",
  "it",
  "one",
  "item",
  "element",
  "named",
  "called",
  "labeled",
  "with",
  "list",
  "page",
  "screen",
  "window",
  "click",
  "open",
  "press",
  "tap",
  "hover",
  "over",
]);

function tokenize(text: string): string[] {
  const matches = text.toLowerCase().match(/[a-z0-9$]+/g) ?? [];
  return matches.map((w) =>
    w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w
  );
}

function scoreElement(
  contentWords: string[],
  desiredRoles: Set<string> | null,
  el: SemanticElementNode
): number {
  if (el.disabled || el.rect.width <= 0 || el.rect.height <= 0) return 0;

  const nameWords = new Set(tokenize(el.name || ""));
  const secondaryWords = new Set(
    tokenize([el.placeholder, el.value].filter(Boolean).join(" "))
  );
  let score = 0;

  if (contentWords.length === 0) {
    score = desiredRoles ? 0.85 : 0;
  } else {
    let weightedHits = 0;
    for (const w of contentWords) {
      if (nameWords.has(w)) {
        weightedHits += 1.0;
      } else if (
        Array.from(nameWords).some(
          (ew) => ew.length > 3 && (ew.startsWith(w) || w.startsWith(ew))
        )
      ) {
        weightedHits += 0.85;
      } else if (secondaryWords.has(w)) {
        weightedHits += 0.7;
      }
    }
    score = weightedHits / contentWords.length;
  }

  if (desiredRoles) {
    score = desiredRoles.has(el.role) ? score + 0.15 : score * 0.5;
  } else if (BUTTON_ROLES.has(el.role) || TEXT_ROLES.has(el.role)) {
    score += 0.04;
  } else if (el.role === "heading") {
    score *= 0.4;
  }

  return Math.min(1, score);
}

export interface ResolvedDomMatch {
  element: SemanticElementNode;
  score: number;
  via: "dom-fuzzy" | "dom-ordinal";
  latencyMs: number;
}

/**
 * Matches a natural-language target description against live @eN elements
 * in reading order, supporting ordinals ("first", "second", "last").
 */
export function resolveDomTarget(
  targetDescription: string,
  elements: SemanticElementNode[],
  threshold = 0.82
): ResolvedDomMatch | null {
  const start = performance.now();
  const toks = tokenize(targetDescription);
  if (toks.length === 0 || elements.length === 0) return null;

  // Direct @eN reference shortcut
  const directRef = targetDescription.trim().match(/^@e(\d+)$/i);
  if (directRef) {
    const found = elements.find(
      (el) => el.ref.toLowerCase() === directRef[0].toLowerCase()
    );
    if (found) {
      return {
        element: found,
        score: 1,
        via: "dom-fuzzy",
        latencyMs: Number((performance.now() - start).toFixed(3)),
      };
    }
  }

  let ordinal: number | null = null;
  let desiredRoles: Set<string> | null = null;
  const contentWords: string[] = [];

  for (const tok of toks) {
    if (ordinal === null && ORDINALS[tok] !== undefined) {
      ordinal = ORDINALS[tok];
      continue;
    }
    if (ROLE_WORDS[tok]) {
      desiredRoles = new Set([
        ...(desiredRoles ? Array.from(desiredRoles) : []),
        ...Array.from(ROLE_WORDS[tok]),
      ]);
      continue;
    }
    if (!STOP_WORDS.has(tok)) {
      contentWords.push(tok);
    }
  }

  const scored = elements
    .map((el) => ({
      el,
      score: scoreElement(contentWords, desiredRoles, el),
    }))
    .filter((entry) => entry.score > 0);

  if (scored.length === 0) return null;
  const bestScore = Math.max(...scored.map((s) => s.score));
  if (bestScore < threshold) return null;

  // Reading order helper: top-to-bottom (8px bands), then left-to-right
  const byReadingOrder = (a: SemanticElementNode, b: SemanticElementNode) => {
    const ay = Math.round(a.rect.y / 8);
    const by = Math.round(b.rect.y / 8);
    return ay !== by ? ay - by : a.rect.x - b.rect.x;
  };

  if (ordinal === null) {
    scored.sort((a, b) => {
      if (Math.abs(b.score - a.score) > 0.02) return b.score - a.score;
      return byReadingOrder(a.el, b.el);
    });
    return {
      element: scored[0].el,
      score: Number(scored[0].score.toFixed(3)),
      via: "dom-fuzzy",
      latencyMs: Number((performance.now() - start).toFixed(3)),
    };
  }

  // Ordinal selection: keep candidates near bestScore, pick dominant interactive role, sort in reading order
  const closeMatches = scored.filter((s) => s.score >= bestScore - 0.15);
  const roleCounts = new Map<string, number>();
  for (const m of closeMatches) {
    roleCounts.set(m.el.role, (roleCounts.get(m.el.role) ?? 0) + 1);
  }
  const dominantRole = Array.from(roleCounts.entries()).sort(
    (a, b) => b[1] - a[1]
  )[0]?.[0];

  const ordered = closeMatches
    .map((m) => m.el)
    .filter((el) => !dominantRole || el.role === dominantRole)
    .sort(byReadingOrder);

  const idx = ordinal === -1 ? ordered.length - 1 : ordinal - 1;
  if (idx < 0 || idx >= ordered.length) return null;

  return {
    element: ordered[idx],
    score: Number(bestScore.toFixed(3)),
    via: "dom-ordinal",
    latencyMs: Number((performance.now() - start).toFixed(3)),
  };
}
