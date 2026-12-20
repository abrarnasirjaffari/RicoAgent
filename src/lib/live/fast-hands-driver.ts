import type { SemanticElementNode, SemanticSnapshotResult } from "@/lib/browser/types";
import {
  createGeminiDecision,
  getConfiguredGeminiApiKey,
} from "./gemini-decision-client";
import { matchInstantCommand } from "./instant-commands";
import { evaluateActionSafety } from "./safety-gate";
import { resolveDomTarget } from "./target-resolver";
import { LIVE_GUARDRAILS_ENABLED } from "./user-intent-guard";
import type {
  DecisionApiResponse,
  DecisionContentBlock,
  DecisionQuestion,
  DetectedWallKind,
  EyesMode,
  FastHandsOperation,
  FastHandsStepDecision,
  VisionFrame,
} from "./types";

export interface MemoryProfileMap {
  [key: string]: string;
}

/**
 * Extracts structured key/value pairs from a user's local MEMORY.md
 * so Fast Hands can fill forms with zero LLM text generation.
 */
export function parseMemoryMdProfile(memoryMd?: string): MemoryProfileMap {
  const profile: MemoryProfileMap = {};
  if (!memoryMd) return profile;

  for (const rawLine of memoryMd.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^[-*•]\s*/, "");
    const idx = line.indexOf(":");
    if (idx <= 0 || idx > 48) continue;
    const rawKey = line
      .slice(0, idx)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "");
    const value = line.slice(idx + 1).trim();
    if (!rawKey || !value) continue;
    profile[rawKey] = value;
  }

  return profile;
}

/**
 * Attempts to match an input element to a field in MEMORY.md.
 */
export function matchMemoryFieldForElement(
  el: SemanticElementNode,
  profile: MemoryProfileMap
): { key: string; value: string } | null {
  const haystack = `${el.name} ${el.placeholder || ""} ${el.inputType || ""}`.toLowerCase();
  const aliasRules: Array<{ keys: string[]; pattern: RegExp }> = [
    { keys: ["email", "cfo_email", "work_email"], pattern: /\b(email|e-mail)\b/ },
    { keys: ["company", "company_name", "startup", "organization"], pattern: /\b(company|startup|organization|org|business name)\b/ },
    { keys: ["owner", "name", "full_name", "founder"], pattern: /\b(full name|your name|founder name|^name$)\b/ },
    { keys: ["website", "url", "domain"], pattern: /\b(website|homepage|company url|domain)\b/ },
    { keys: ["country", "country_region", "location"], pattern: /\b(country|region|location)\b/ },
    { keys: ["stage", "funding_stage"], pattern: /\b(stage|funding|round)\b/ },
    { keys: ["currency", "default_currency"], pattern: /\b(currency)\b/ },
    { keys: ["tech_stack", "stack"], pattern: /\b(stack|tech stack|tools)\b/ },
  ];

  for (const rule of aliasRules) {
    if (!rule.pattern.test(haystack)) continue;
    for (const k of rule.keys) {
      if (profile[k]) return { key: k, value: profile[k] };
    }
  }

  for (const [k, v] of Object.entries(profile)) {
    const readable = k.replace(/_/g, " ");
    if (readable.length >= 3 && haystack.includes(readable)) {
      return { key: k, value: v };
    }
  }

  return null;
}

/**
 * Finds ALL empty, non-sensitive form inputs on the current page that match
 * the user's MEMORY.md so Fast Hands can fill an entire form in ONE batched pass.
 */
export function buildBatchMemoryFills(
  elements: SemanticElementNode[],
  profile: MemoryProfileMap
): Array<{ ref: string; field: string; value: string; label: string }> {
  const fills: Array<{ ref: string; field: string; value: string; label: string }> = [];
  for (const el of elements) {
    if (el.disabled || el.isSensitive) continue;
    if (el.role !== "textbox" && el.role !== "searchbox") continue;
    if (el.inputType === "password") continue;
    if (el.value && el.value.trim().length > 0) continue;
    const match = matchMemoryFieldForElement(el, profile);
    if (match) {
      fills.push({
        ref: el.ref,
        field: match.key,
        value: match.value,
        label: el.name || el.placeholder || el.ref,
      });
    }
  }
  return fills;
}

/**
 * Extracts explicit text the user asked to search or type from the goal string.
 */
export function extractExplicitQueryFromGoal(goal: string): string | null {
  const quoted = goal.match(/["“']([^"”']{1,120})["”']/);
  if (quoted?.[1]) return quoted[1].trim();

  const searchMatch = goal.match(
    /\b(?:search(?:\s+for)?|look\s+up|find|type|enter|filter\s+by)\s+([a-zA-Z0-9 .,+@#/_-]{2,80})/i
  );
  if (searchMatch?.[1]) {
    return searchMatch[1]
      .replace(/\b(on\s+\w+|in\s+the\s+search.*|and\s+click.*|and\s+open.*|then\s+.*)$/i, "")
      .trim();
  }
  return null;
}

function buildCompactDomContext(
  snapshot: SemanticSnapshotResult,
  goal: string,
  recentSteps: string[],
  profile: MemoryProfileMap,
  hasProminentCanvas: boolean
): string {
  const lines: string[] = [
    `GOAL: ${goal}`,
    `PAGE: "${snapshot.title}" (${snapshot.url})`,
    `PROMINENT_CANVAS: ${hasProminentCanvas ? "yes (visual workspace like Canva/Figma)" : "no"}`,
  ];

  if (snapshot.wall?.detected) {
    lines.push(`DOM_WALL_HINT: ${snapshot.wall.kind} - ${snapshot.wall.title}`);
  }

  const profileKeys = Object.keys(profile);
  if (profileKeys.length > 0) {
    lines.push(
      `MEMORY_FIELDS: ${profileKeys
        .slice(0, 12)
        .map((k) => `${k}="${profile[k].slice(0, 48)}"`)
        .join(" | ")}`
    );
  }

  if (recentSteps.length > 0) {
    lines.push(`RECENT_ACTIONS:\n${recentSteps.slice(-5).map((s, i) => `${i + 1}. ${s}`).join("\n")}`);
  }

  // Keep DOM summary ultra-compact (detailed element descriptions live in target_ref criteria
  // so tokens are never billed twice).
  lines.push(`INTERACTIVE_COUNT: ${snapshot.elements.length}`);

  return lines.join("\n");
}

function selectCandidateElements(
  elements: SemanticElementNode[]
): SemanticElementNode[] {
  return elements
    .filter((el) => !el.disabled && el.role !== "heading")
    .slice(0, 100);
}

/**
 * 0 ms deterministic offline heuristic fallback when GEMINI_API_KEY is not configured.
 * Scores @eN elements against the goal keywords + MEMORY.md and enforces the exact same safety gate.
 */
export function decideOfflineHeuristicStep(opts: {
  goal: string;
  snapshot: SemanticSnapshotResult;
  memoryMd?: string;
  recentSteps?: string[];
  hasProminentCanvas?: boolean;
}): FastHandsStepDecision {
  const start = performance.now();
  const { goal, snapshot, recentSteps = [], hasProminentCanvas = false } = opts;
  const profile = parseMemoryMdProfile(opts.memoryMd);
  const candidates = selectCandidateElements(snapshot.elements);

  // 1. Detect walls reported by DOM wall detector (skipped when Live guardrails are disabled)
  if (LIVE_GUARDRAILS_ENABLED && snapshot.wall?.detected) {
    const wallKind: DetectedWallKind =
      snapshot.wall.kind === "CAPTCHA_CHALLENGE" ||
      snapshot.wall.kind === "BOT_VERIFICATION"
        ? "captcha"
        : snapshot.wall.kind === "TWO_FACTOR_AUTH"
          ? "two_factor"
          : "login_wall";
    const safetyGate = evaluateActionSafety({
      operation: "pause_human",
      pageUrl: snapshot.url,
    });
    return {
      operation: "pause_human",
      wallType: wallKind,
      isFinancialRisk: false,
      goalComplete: false,
      confidence: 0.92,
      reason: `Detected ${snapshot.wall.title} — pausing for you to handle it.`,
      provider: "offline-heuristic",
      usedEyes: false,
      latencyMs: Number((performance.now() - start).toFixed(2)),
      inputTokens: 0,
      estimatedCostUsd: 0,
      safetyGate,
    };
  }

  // 2. Auto-dismiss obvious cookie banners if present
  const cookieBtn = candidates.find(
    (el) =>
      el.role === "button" &&
      /\b(accept all|accept cookies|i agree|allow all|got it)\b/i.test(el.name)
  );
  if (cookieBtn && !recentSteps.some((s) => s.includes(cookieBtn.ref))) {
    const safetyGate = evaluateActionSafety({
      operation: "click",
      targetElement: cookieBtn,
      pageUrl: snapshot.url,
    });
    return {
      operation: safetyGate.decision === "allow" ? "click" : "pause_human",
      targetRef: cookieBtn.ref,
      targetElement: cookieBtn,
      wallType: "cookie_banner",
      isFinancialRisk: false,
      goalComplete: false,
      confidence: 0.85,
      reason: `Dismissing cookie banner (${cookieBtn.ref} "${cookieBtn.name}").`,
      provider: "offline-heuristic",
      usedEyes: false,
      latencyMs: Number((performance.now() - start).toFixed(2)),
      inputTokens: 0,
      estimatedCostUsd: 0,
      safetyGate,
    };
  }

  const lowerGoal = goal.toLowerCase();
  const explicitQuery = extractExplicitQueryFromGoal(goal);

  // 3. Check if goal asks to search/type and there is an unfilled searchbox/textbox
  if (explicitQuery) {
    const searchEl = candidates.find(
      (el) =>
        (el.role === "searchbox" ||
          (el.role === "textbox" &&
            /\b(search|find|query|filter|ask)\b/i.test(
              `${el.name} ${el.placeholder || ""}`
            ))) &&
        (el.value || "").trim().toLowerCase() !== explicitQuery.toLowerCase()
    );
    if (searchEl) {
      const safetyGate = evaluateActionSafety({
        operation: "type",
        targetElement: searchEl,
        textToType: explicitQuery,
        pageUrl: snapshot.url,
      });
      return {
        operation: safetyGate.decision === "allow" ? "type" : "pause_human",
        targetRef: searchEl.ref,
        targetElement: searchEl,
        textToType: explicitQuery,
        wallType: "none",
        isFinancialRisk: false,
        goalComplete: false,
        confidence: 0.84,
        reason: `Typing "${explicitQuery}" into ${searchEl.ref} (${searchEl.name || "search"}).`,
        provider: "offline-heuristic",
        usedEyes: false,
        latencyMs: Number((performance.now() - start).toFixed(2)),
        inputTokens: 0,
        estimatedCostUsd: 0,
        safetyGate,
      };
    }
  }

  // 4. Check if goal asks to fill a form and any empty textbox matches MEMORY.md
  if (/\b(fill|apply|form|autofill|profile|memory|register|sign up)\b/i.test(lowerGoal)) {
    for (const el of candidates) {
      if (el.role !== "textbox" || el.isSensitive || (el.value && el.value.trim().length > 0)) {
        continue;
      }
      const match = matchMemoryFieldForElement(el, profile);
      if (match) {
        const safetyGate = evaluateActionSafety({
          operation: "fill_memory",
          targetElement: el,
          textToType: match.value,
          pageUrl: snapshot.url,
        });
        return {
          operation: safetyGate.decision === "allow" ? "fill_memory" : "pause_human",
          targetRef: el.ref,
          targetElement: el,
          memoryField: match.key,
          textToType: match.value,
          wallType: "none",
          isFinancialRisk: false,
          goalComplete: false,
          confidence: 0.88,
          reason: `Filling ${el.ref} ("${el.name}") from MEMORY.md [${match.key}].`,
          provider: "offline-heuristic",
          usedEyes: false,
          latencyMs: Number((performance.now() - start).toFixed(2)),
          inputTokens: 0,
          estimatedCostUsd: 0,
          safetyGate,
        };
      }
    }
  }

  // 5. Score clickable elements against goal keywords
  const stopWords = new Set([
    "the", "and", "for", "with", "this", "that", "from", "into", "page",
    "open", "click", "press", "button", "link", "please", "rico", "then",
    "next", "now", "want", "find", "search", "fill", "form", "site", "tab",
  ]);
  const tokens = lowerGoal
    .replace(/[^a-z0-9$ ]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !stopWords.has(t));

  let bestEl: SemanticElementNode | null = null;
  let bestScore = 0;

  for (const el of candidates) {
    if (recentSteps.some((s) => s.includes(`click ${el.ref}`))) continue;
    const text = `${el.name} ${el.placeholder || ""} ${el.href || ""}`.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (text.includes(tok)) {
        score += el.name.toLowerCase().includes(tok) ? 3 : 1;
      }
    }
    if (el.role === "button" || el.role === "link") score += 0.25;
    if (score > bestScore) {
      bestScore = score;
      bestEl = el;
    }
  }

  if (bestEl && bestScore >= 2) {
    const safetyGate = evaluateActionSafety({
      operation: "click",
      targetElement: bestEl,
      pageUrl: snapshot.url,
    });
    const isRisky = safetyGate.decision !== "allow";
    return {
      operation: isRisky ? "pause_human" : "click",
      targetRef: bestEl.ref,
      targetElement: bestEl,
      wallType: safetyGate.category === "financial_checkout" ? "payment_checkout" : "none",
      isFinancialRisk: safetyGate.category === "financial_checkout",
      goalComplete: false,
      confidence: Math.min(0.86, 0.55 + bestScore * 0.06),
      reason: isRisky
        ? safetyGate.reason
        : `Offline heuristic matched ${bestEl.ref} ("${bestEl.name}") for your goal.`,
      provider: "offline-heuristic",
      usedEyes: false,
      latencyMs: Number((performance.now() - start).toFixed(2)),
      inputTokens: 0,
      estimatedCostUsd: 0,
      safetyGate,
    };
  }

  // 6. On canvas-heavy pages (Canva/Figma), escalate to visual grounding if available
  if (hasProminentCanvas) {
    const safetyGate = evaluateActionSafety({
      operation: "escalate_vision",
      pageUrl: snapshot.url,
    });
    return {
      operation: "escalate_vision",
      wallType: "none",
      isFinancialRisk: false,
      goalComplete: false,
      confidence: 0.6,
      reason: "Prominent <canvas> detected — escalating to Eyes visual coordinate grounding.",
      provider: "offline-heuristic",
      usedEyes: true,
      latencyMs: Number((performance.now() - start).toFixed(2)),
      inputTokens: 0,
      estimatedCostUsd: 0,
      safetyGate,
    };
  }

  // 7. If we already performed steps and no more clear targets remain, finish cleanly
  const doneOp: FastHandsOperation = recentSteps.length > 0 ? "done" : "scroll_down";
  return {
    operation: doneOp,
    wallType: "none",
    isFinancialRisk: false,
    goalComplete: doneOp === "done",
    confidence: 0.55,
    reason:
      doneOp === "done"
        ? "Completed available offline heuristic steps. Add GEMINI_API_KEY for full Gemini Decision 2 intelligence."
        : "Scrolling down to inspect more elements.",
    provider: "offline-heuristic",
    usedEyes: false,
    latencyMs: Number((performance.now() - start).toFixed(2)),
    inputTokens: 0,
    estimatedCostUsd: 0,
    safetyGate: evaluateActionSafety({ operation: doneOp, pageUrl: snapshot.url }),
  };
}

export interface DecideNextBrowserStepOptions {
  goal: string;
  snapshot: SemanticSnapshotResult;
  frame?: VisionFrame | null;
  eyesMode?: EyesMode;
  memoryMd?: string;
  recentSteps?: string[];
  apiKey?: string;
  preferredModel?: "gemini-decision-2" | "gemini-decision-1";
  lastScrollDeltaY?: number | null;
  lastScrollAt?: number | null;
  viewportHeight?: number;
}

/**
 * Rico's 1-Pass Fast Hands + Eyes Step Driver.
 *
 * Tier 0 (0 ms, $0): Instant Command Grammar + 0 ms Reading-Order DOM Resolver
 *   (ported from Freefall) + Batched MEMORY.md Form Fill.
 * Tier 1 (~150–300 ms): 5 parallel questions in ONE `gemini-decision-2` call:
 *   1. wall_type         (choice)
 *   2. is_financial_risk (noul)
 *   3. goal_complete     (noul)
 *   4. operation         (choice)
 *   5. target_ref        (choice over live @eN elements)
 * Tier 2 (Eyes Vision): Auto-retries with low-res Set-of-Mark JPEG on low confidence
 *   or escalates to coordinate grounding on `<canvas>` apps (Canva/Figma).
 *
 * Every tier ALWAYS passes through the 0 ms deterministic safety gate.
 */
export async function decideNextBrowserStep(
  opts: DecideNextBrowserStepOptions
): Promise<FastHandsStepDecision> {
  const start = performance.now();
  const apiKey = getConfiguredGeminiApiKey(opts.apiKey);
  const eyesMode = opts.eyesMode ?? "auto";
  const hasProminentCanvas = Boolean(opts.frame?.hasProminentCanvas);
  const profile = parseMemoryMdProfile(opts.memoryMd);
  const recentSteps = opts.recentSteps ?? [];

  // --- TIER 0: 0 ms Instant Commands & Batched MEMORY.md Fill (only on first step of a goal) ---
  if (recentSteps.length === 0) {
    const instant = matchInstantCommand(opts.goal, {
      lastScrollDeltaY: opts.lastScrollDeltaY,
      lastScrollAt: opts.lastScrollAt,
      viewportHeight: opts.viewportHeight,
    });

    if (instant) {
      if (instant.kind === "batch_fill_memory") {
        const batchFills = buildBatchMemoryFills(opts.snapshot.elements, profile);
        if (batchFills.length > 0) {
          const safetyGate = evaluateActionSafety({
            operation: "batch_fill_memory",
            pageUrl: opts.snapshot.url,
          });
          return {
            operation: "batch_fill_memory",
            batchFills,
            wallType: "none",
            isFinancialRisk: false,
            goalComplete: false,
            confidence: 0.96,
            reason: `Batch-filling ${batchFills.length} fields from MEMORY.md in 1 pass (${batchFills.map((f) => f.field).join(", ")}).`,
            provider: "instant-command",
            usedEyes: false,
            latencyMs: Number((performance.now() - start).toFixed(2)),
            inputTokens: 0,
            estimatedCostUsd: 0,
            safetyGate,
          };
        }
      } else if (instant.kind === "target_action" && instant.targetDescription) {
        const matched = resolveDomTarget(
          instant.targetDescription,
          opts.snapshot.elements
        );
        if (matched) {
          const safetyGate = evaluateActionSafety({
            operation: instant.operation,
            targetElement: matched.element,
            pageUrl: opts.snapshot.url,
          });
          const isRisky = safetyGate.decision !== "allow";
          return {
            operation: isRisky ? "pause_human" : instant.operation,
            targetRef: matched.element.ref,
            targetElement: matched.element,
            wallType:
              safetyGate.category === "financial_checkout"
                ? "payment_checkout"
                : "none",
            isFinancialRisk: safetyGate.category === "financial_checkout",
            goalComplete: false,
            confidence: matched.score,
            reason: isRisky
              ? safetyGate.reason
              : `Instant ${matched.via}: ${instant.operation} ${matched.element.ref} ("${matched.element.name.slice(0, 48)}")`,
            provider: "instant-command",
            usedEyes: false,
            latencyMs: Number((performance.now() - start).toFixed(2)),
            inputTokens: 0,
            estimatedCostUsd: 0,
            safetyGate,
          };
        }
      } else if (
        instant.kind === "scroll" ||
        instant.kind === "go_back" ||
        instant.kind === "go_forward" ||
        instant.kind === "reload" ||
        instant.kind === "navigate" ||
        instant.kind === "press" ||
        instant.kind === "type"
      ) {
        const safetyGate = evaluateActionSafety({
          operation: instant.operation,
          textToType: instant.text,
          pageUrl: opts.snapshot.url,
        });
        return {
          operation: safetyGate.decision === "allow" ? instant.operation : "pause_human",
          keyCombo: instant.key,
          scrollDeltaY: instant.deltaY,
          navigateUrl: instant.url,
          textToType: instant.text,
          wallType: "none",
          isFinancialRisk: false,
          goalComplete: false,
          confidence: 0.99,
          reason: `Instant command (0 ms): ${instant.summary}`,
          provider: "instant-command",
          usedEyes: false,
          latencyMs: Number((performance.now() - start).toFixed(2)),
          inputTokens: 0,
          estimatedCostUsd: 0,
          safetyGate,
        };
      }
    }
  }

  if (!apiKey) {
    return decideOfflineHeuristicStep({
      goal: opts.goal,
      snapshot: opts.snapshot,
      memoryMd: opts.memoryMd,
      recentSteps,
      hasProminentCanvas,
    });
  }

  const candidates = selectCandidateElements(opts.snapshot.elements);
  const elementByRef = new Map(candidates.map((el) => [el.ref, el]));
  const domText = buildCompactDomContext(
    opts.snapshot,
    opts.goal,
    recentSteps,
    profile,
    hasProminentCanvas
  );

  // Build target_ref criteria (up to 250 elements + "none")
  const targetCriteria: Record<string, string> = {
    none: "No specific DOM element applies (use for scroll, go_back, pause_human, escalate_vision, or done).",
  };
  for (const el of candidates.slice(0, 240)) {
    const descParts = [el.role];
    if (el.name) descParts.push(`"${el.name.slice(0, 80)}"`);
    if (el.placeholder && el.placeholder !== el.name) {
      descParts.push(`placeholder "${el.placeholder.slice(0, 40)}"`);
    }
    if (el.value) descParts.push(`value "${el.value.slice(0, 30)}"`);
    if (el.isSensitive) descParts.push("SENSITIVE");
    targetCriteria[el.ref] = descParts.join(" ");
  }

  const questions: Record<string, DecisionQuestion> = {
    wall_type: {
      type: "choice",
      instructions:
        "Is the current web page blocked by a wall, modal, CAPTCHA, login screen, 2FA prompt, cookie banner, or payment checkout?",
      criteria: {
        none: "Normal interactive page with no blocking wall.",
        captcha: "CAPTCHA, reCAPTCHA, hCaptcha, or Cloudflare bot check blocking progress.",
        login_wall: "Sign-in or login form required before reaching the goal.",
        two_factor: "2FA, OTP, SMS, or email verification code screen.",
        cookie_banner: "Cookie consent overlay or modal that should be accepted/dismissed.",
        payment_checkout: "Checkout, card entry, billing confirmation, or final Pay/Buy page.",
      },
    },
    is_financial_risk: {
      type: "noul",
      instructions:
        "Would the next step to advance the user's goal trigger a real payment, purchase, money transfer, card entry, permanent account deletion, or irreversible external submission?",
      criteria: {
        true_description:
          "Clicking Pay, Buy, Place Order, Checkout submit, Transfer, Delete Account, or typing into a password/card/OTP field.",
        false_description:
          "Safe browsing, searching, filtering, navigating, reading, dismissing cookies, or filling non-sensitive form fields.",
      },
    },
    goal_complete: {
      type: "noul",
      instructions:
        "Looking at the page title, URL, elements, and recent actions, has the user's goal already been completed?",
      criteria: {
        true_description: "The requested target page, result, or confirmation state is already visible.",
        false_description: "More clicks, typing, scrolling, or navigation are still needed.",
      },
    },
    operation: {
      type: "choice",
      instructions:
        "Pick the single best next browser operation to advance the user's goal right now.",
      criteria: {
        click: "Click a specific button, link, tab, menu item, or checkbox (@eN).",
        fill_memory: "Fill an empty form field (@eN) using a matching value from MEMORY_FIELDS.",
        type: "Type search query or explicit text from GOAL into a searchbox or textbox (@eN).",
        select: "Choose an option from a dropdown/combobox (@eN).",
        scroll_down: "Scroll down to reveal more content or elements below the fold.",
        scroll_up: "Scroll up to see earlier elements.",
        go_back: "Navigate back to the previous page because this page is a dead end.",
        pause_human: "Pause and ask the human user (CAPTCHA, login, 2FA, or payment confirmation).",
        escalate_vision: "Target is inside a <canvas> workspace (like Canva/Figma) or an unlabelled visual icon not listed in ELEMENTS.",
        done: "The user's goal is already complete.",
      },
    },
    target_ref: {
      type: "choice",
      instructions:
        "Which single @eN element from ELEMENTS should be targeted for the next operation? Choose 'none' if no DOM element applies.",
      criteria: targetCriteria,
    },
  };

  const runPass = async (attachEyes: boolean) => {
    const inputBlocks: DecisionContentBlock[] = [{ type: "text", text: domText }];
    if (attachEyes && opts.frame?.base64) {
      inputBlocks.push({
        type: "image",
        data: opts.frame.base64,
        mime_type: "image/jpeg",
        resolution: "low",
      });
    }

    return await createGeminiDecision({
      model: opts.preferredModel ?? "gemini-decision-2",
      input: inputBlocks,
      questions,
      apiKey,
      timeoutMs: 9000,
    });
  };

  const shouldAttachEyesFirst =
    eyesMode === "always" ||
    (eyesMode === "auto" &&
      Boolean(opts.frame?.base64) &&
      candidates.length < 4);

  let usedEyes = shouldAttachEyesFirst;
  let apiRes: DecisionApiResponse;
  try {
    apiRes = await runPass(usedEyes);
  } catch {
    return decideOfflineHeuristicStep({
      goal: opts.goal,
      snapshot: opts.snapshot,
      memoryMd: opts.memoryMd,
      recentSteps,
      hasProminentCanvas,
    });
  }

  let totalLatencyMs = apiRes.latencyMs;
  let totalInputTokens = apiRes.usage.total_input_tokens;
  let totalCostUsd = apiRes.estimatedCostUsd;

  const readOpAnswer = (res: typeof apiRes) => {
    const opAns = res.answers.operation;
    const refAns = res.answers.target_ref;
    const opConf = opAns?.type === "choice" ? opAns.confidence : 0;
    const refConf = refAns?.type === "choice" ? refAns.confidence : 0;
    return { opAns, refAns, opConf, refConf };
  };

  // Auto-Eyes Retry: if DOM-only confidence is low and Eyes frame is available, re-evaluate WITH vision!
  let parsed = readOpAnswer(apiRes);
  if (
    !usedEyes &&
    eyesMode !== "dom-only" &&
    opts.frame?.base64 &&
    (parsed.opConf < 0.55 || parsed.refConf < 0.5)
  ) {
    try {
      const visionRes = await runPass(true);
      usedEyes = true;
      totalLatencyMs += visionRes.latencyMs;
      totalInputTokens += visionRes.usage.total_input_tokens;
      totalCostUsd = Number((totalCostUsd + visionRes.estimatedCostUsd).toFixed(8));
      apiRes = visionRes;
      parsed = readOpAnswer(visionRes);
    } catch {
      // Keep first DOM pass result if vision retry fails
    }
  }

  const wallAns = apiRes.answers.wall_type;
  const riskAns = apiRes.answers.is_financial_risk;
  const doneAns = apiRes.answers.goal_complete;

  const wallType: DetectedWallKind =
    wallAns?.type === "choice"
      ? (wallAns.choice as DetectedWallKind)
      : "none";
  const isFinancialRisk =
    riskAns?.type === "noul" ? riskAns.noul >= 0.72 : false;
  const goalComplete =
    doneAns?.type === "noul" ? doneAns.noul >= 0.82 : false;

  let operation: FastHandsOperation =
    parsed.opAns?.type === "choice"
      ? (parsed.opAns.choice as FastHandsOperation)
      : "scroll_down";
  const chosenRef =
    parsed.refAns?.type === "choice" && parsed.refAns.choice !== "none"
      ? parsed.refAns.choice
      : undefined;
  const targetElement = chosenRef ? elementByRef.get(chosenRef) : undefined;

  if (goalComplete && recentSteps.length > 0) {
    operation = "done";
  } else if (
    LIVE_GUARDRAILS_ENABLED &&
    (wallType === "captcha" || wallType === "two_factor" || wallType === "login_wall")
  ) {
    operation = "pause_human";
  }

  // Resolve fill_memory or type payload
  let memoryField: string | undefined;
  let textToType: string | undefined;

  if (operation === "fill_memory" && targetElement) {
    const matched = matchMemoryFieldForElement(targetElement, profile);
    if (matched) {
      memoryField = matched.key;
      textToType = matched.value;
    } else {
      const fallbackText = extractExplicitQueryFromGoal(opts.goal);
      if (fallbackText) {
        operation = "type";
        textToType = fallbackText;
      }
    }
  } else if (operation === "type") {
    textToType = extractExplicitQueryFromGoal(opts.goal) ?? undefined;
    if (!textToType && targetElement) {
      const matched = matchMemoryFieldForElement(targetElement, profile);
      if (matched) {
        operation = "fill_memory";
        memoryField = matched.key;
        textToType = matched.value;
      }
    }
  }

  // Always enforce 0 ms deterministic financial & credential safety gate!
  const safetyGate = evaluateActionSafety({
    operation,
    targetElement,
    textToType,
    pageUrl: opts.snapshot.url,
    modelFlaggedFinancialRisk: isFinancialRisk,
  });

  if (safetyGate.decision !== "allow") {
    operation = "pause_human";
  }

  const confidence = Number(
    Math.min(
      1,
      Math.max(
        0,
        chosenRef ? (parsed.opConf + parsed.refConf) / 2 : parsed.opConf || 0.7
      )
    ).toFixed(3)
  );

  const reasonParts: string[] = [];
  if (safetyGate.decision !== "allow") {
    reasonParts.push(safetyGate.reason);
  } else if (operation === "done") {
    reasonParts.push("Goal verified complete by Gemini Decision 2.");
  } else if (operation === "pause_human") {
    reasonParts.push(`Paused for user (${wallType}).`);
  } else if (operation === "escalate_vision") {
    reasonParts.push("Escalating to Eyes visual coordinate grounding.");
  } else if (targetElement) {
    reasonParts.push(
      `${operation} ${targetElement.ref} ("${targetElement.name.slice(0, 50)}")`
    );
  } else {
    reasonParts.push(`${operation} on current page`);
  }

  return {
    operation,
    targetRef: chosenRef,
    targetElement,
    memoryField,
    textToType,
    wallType,
    isFinancialRisk,
    goalComplete,
    confidence,
    reason: reasonParts.join(" "),
    provider: apiRes.model,
    usedEyes,
    latencyMs: totalLatencyMs,
    inputTokens: totalInputTokens,
    estimatedCostUsd: totalCostUsd,
    safetyGate,
  };
}
