import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { SemanticDomSnapshot } from "@rico/protocol";
import type { SemanticElementNode as BrowserSemanticNode } from "@/lib/browser/types";
import { getChromeExtensionBridge } from "./extension-bridge";
import {
  buildBatchMemoryFills,
  parseMemoryMdProfile,
} from "./fast-hands-driver";
import { getConfiguredGeminiApiKey } from "./gemini-decision-client";
import { LIVE_GUARDRAILS_ENABLED } from "./user-intent-guard";

export interface ChromeTabBridgeLike {
  isConnected(): boolean;
  listTabs?(): Promise<
    Array<{
      tabId: number;
      windowId?: number;
      url: string;
      title: string;
      active: boolean;
      status?: string;
    }>
  >;
  openTab(
    url: string,
    newTab?: boolean,
    opts?: { background?: boolean }
  ): Promise<{ tabId: number; url: string; title: string; active?: boolean }>;
  focusTab?(tabId: number): Promise<boolean>;
  closeTab(tabId: number): Promise<boolean>;
  setControlState?(state: "idle" | "driving" | "user_takeover" | "teaching" | "killed"): void;
  snapshotDom(
    tabId?: number,
    opts?: { background?: boolean }
  ): Promise<SemanticDomSnapshot>;
  act(payload: {
    tabId?: number;
    background?: boolean;
    allowSensitive?: boolean;
    action:
      | "click"
      | "double_click"
      | "right_click"
      | "hover"
      | "type"
      | "batch_fill"
      | "select"
      | "scroll"
      | "press"
      | "navigate"
      | "go_back"
      | "go_forward"
      | "reload"
      | "click_coords";
    elementRef?: string;
    text?: string;
    url?: string;
    deltaY?: number;
    key?: string;
    batchFills?: Array<{ elementRef: string; text: string }>;
  }): Promise<{ ok: boolean; summary?: string; error?: string }>;
}

export type ChromeTabDomCommand =
  | { op: "click"; ref: string }
  | { op: "type"; ref: string; text: string }
  | { op: "batch_fill"; fills: Array<{ elementRef: string; text: string }> }
  | { op: "select"; ref: string; value: string }
  | { op: "press"; key: string }
  | { op: "scroll"; deltaY: number }
  | { op: "goto"; url: string }
  | { op: "go_back" }
  | { op: "escalate"; reason: string }
  | { op: "done"; answer: string };

export interface ChromeTabTurnDecision {
  actions: ChromeTabDomCommand[];
  modelUsed?: string;
}

export type ChromeTabTurnDecider = (opts: {
  goal: string;
  snapshot: SemanticDomSnapshot;
  history: string[];
  steeringNotes: string[];
  memoryProfile: Record<string, string>;
  apiKey?: string;
  abortSignal?: AbortSignal;
}) => Promise<ChromeTabTurnDecision | null>;

export interface ParallelChromeTabWorkerOptions {
  goal: string;
  url: string;
  maxSteps?: number;
  memoryMd?: string;
  closeTabOnReadOnlyDone?: boolean;
  shouldAbort: () => boolean;
  /** Per-task AbortSignal so stopping this specific tab cancels in-flight LLM/DOM waits in < 1 ms! */
  abortSignal?: AbortSignal;
  /** Tab IDs currently owned by OTHER running tasks — never steal or overlap them! */
  claimedTabIds?: Set<number>;
  getSteeringNotes?: () => string[];
  onTabOpened?: (tabId: number) => void;
  onProgress: (msg: string) => void;
  bridge?: ChromeTabBridgeLike;
  decideTurn?: ChromeTabTurnDecider;
  apiKey?: string;
}

export interface ParallelChromeTabWorkerResult {
  ok: boolean;
  status: "completed" | "stopped" | "needs_screen_escalation" | "error";
  summary: string;
  title: string;
  url: string;
  tabId?: number;
  actionsExecuted: number;
  batchFieldsFilled: number;
  batchFillMs?: number;
  fieldsPerSec?: number;
  modelUsed?: string;
}

function loadLocalMemoryMd(): string {
  try {
    const p = path.join(process.cwd(), ".rico-desktop", "MEMORY.md");
    if (existsSync(p)) {
      return readFileSync(p, "utf8");
    }
  } catch {
    // ignore missing local memory file
  }
  return "";
}

function toBrowserSemanticNodes(snapshot: SemanticDomSnapshot): BrowserSemanticNode[] {
  return (snapshot.elements ?? []).map((el) => {
    const tag = (el.tag || "").toLowerCase();
    const roleRaw = (el.role || tag).toLowerCase();
    const role =
      roleRaw === "textbox" ||
      roleRaw === "searchbox" ||
      tag === "input" ||
      tag === "textarea"
        ? "textbox"
        : roleRaw;
    return {
      ref: el.ref,
      generation: 1,
      role,
      name: el.label || el.placeholder || "",
      tagName: tag,
      inputType: el.inputType,
      placeholder: el.placeholder,
      value: el.value,
      href: el.href,
      isSensitive: LIVE_GUARDRAILS_ENABLED ? Boolean(el.sensitive) : false,
      rect: el.bounds,
    };
  });
}

function snapshotSignature(snap: SemanticDomSnapshot): string {
  const firstRefs = (snap.elements ?? [])
    .slice(0, 10)
    .map((e) => `${e.ref}:${e.label.slice(0, 16)}:${e.value?.slice(0, 12) || ""}`)
    .join("|");
  return `${snap.url}::${snap.title}::${snap.elements?.length ?? 0}::${firstRefs}`;
}

async function waitForTabDomSettle(
  bridge: ChromeTabBridgeLike,
  tabId: number,
  prevSig: string,
  maxWaitMs = 360
): Promise<SemanticDomSnapshot | null> {
  const deadline = Date.now() + maxWaitMs;
  let latest: SemanticDomSnapshot | null = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 45));
    const snap = await bridge.snapshotDom(tabId, { background: true }).catch(() => null);
    if (!snap) continue;
    latest = snap;
    if (snapshotSignature(snap) !== prevSig) {
      return snap;
    }
  }
  return latest;
}

function looksLikeFormFillGoal(goal: string): boolean {
  return /\b(fill(?:\s+out)?|auto-?fill|complete\s+(?:the\s+)?(?:form|application|profile|signup)|apply\s+(?:for|to)|enter\s+my\s+(?:details|info|company|email)|from\s+(?:my\s+)?memory)\b/i.test(
    goal
  );
}

/**
 * Returns true if the user supplied explicit custom field values right inside their prompt
 * (e.g. `with Company: Acme Corp, Email: ceo@acme.com` or `"Acme Corp"`), in which case
 * we MUST NOT blindly overwrite them with the 0-LLM MEMORY.md fast path — let `gemini-helium`
 * merge the user's explicit values + MEMORY.md defaults cleanly!
 */
function hasExplicitCustomFieldValues(goal: string): boolean {
  if (/\b(?:from\s+(?:my\s+)?memory|using\s+my\s+(?:memory|profile|details|info))\b/i.test(goal)) {
    return false;
  }
  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(goal)) return true;
  if (/\b(?:company|email|name|founder|country|stage|phone|title)\s*[:=]\s*\S+/i.test(goal)) {
    return true;
  }
  if (/\bwith\s+(?:company|email|name|founder|country)\s+[A-Z0-9"']/i.test(goal)) {
    return true;
  }
  return false;
}

function looksLikeReadOnlyGoal(goal: string): boolean {
  return (
    /\b(check|read|summarize|extract|find\s+out|look\s+up|compare|what\s+is|how\s+much|list\s+(?:the\s+)?(?:prices|plans|issues|items))\b/i.test(
      goal
    ) &&
    !/\b(fill|submit|click|send|create|draft|edit|update|save|open\s+and\s+keep|apply|post|reply|delete)\b/i.test(
      goal
    )
  );
}

function formatChromeDomForPrompt(snapshot: SemanticDomSnapshot): string {
  const els = (snapshot.elements ?? [])
    .filter((el) => (!LIVE_GUARDRAILS_ENABLED || !el.sensitive) && (el.label || el.placeholder || el.href))
    .slice(0, 60)
    .map((el) => {
      const role = el.role || el.tag;
      const lbl = (el.label || el.placeholder || "").replace(/\s+/g, " ").trim().slice(0, 64);
      const val = el.value ? ` val="${el.value.slice(0, 32)}"` : "";
      const href = el.href ? ` -> ${el.href.slice(0, 90)}` : "";
      return `${el.ref} [${role}] "${lbl}"${val}${href}`;
    })
    .join("\n");

  const sections = [
    `PAGE: "${snapshot.title}" (${snapshot.url})`,
    snapshot.hasProminentCanvas ? "CANVAS: PROMINENT <canvas> DETECTED" : "",
    snapshot.headings?.length ? `HEADINGS: ${snapshot.headings.join(" | ")}` : "",
    snapshot.pageText ? `VISIBLE TEXT:\n${snapshot.pageText.slice(0, 7500)}` : "",
    els ? `INTERACTIVE @eN ELEMENTS:\n${els}` : "INTERACTIVE @eN ELEMENTS: (none)",
  ];
  return sections.filter(Boolean).join("\n\n");
}

function parseJsonTurnDecision(rawText: string): ChromeTabTurnDecision | null {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  if (!cleaned) return null;

  try {
    const parsed = JSON.parse(cleaned) as {
      actions?: Array<Record<string, unknown>>;
      action?: string;
      ref?: string;
      text?: string;
      value?: string;
      url?: string;
      key?: string;
      deltaY?: number;
      answer?: string;
      reason?: string;
      fills?: Array<{ elementRef?: string; ref?: string; text?: string; value?: string }>;
    };

    const rawList: Array<Record<string, unknown>> = Array.isArray(parsed.actions)
      ? parsed.actions
      : parsed.action
        ? [parsed as Record<string, unknown>]
        : [];

    const actions: ChromeTabDomCommand[] = [];
    for (const item of rawList.slice(0, 8)) {
      const op = String(item.op || item.action || "").toLowerCase().trim();
      const refRaw = typeof item.ref === "string" ? item.ref : typeof item.elementRef === "string" ? item.elementRef : "";
      const ref = refRaw ? (refRaw.startsWith("@") ? refRaw : `@${refRaw}`) : "";

      if (op === "done") {
        actions.push({
          op: "done",
          answer: String(item.answer || item.summary || item.text || "Completed task in Chrome tab.").trim(),
        });
        break;
      }
      if (op === "escalate") {
        actions.push({
          op: "escalate",
          reason: String(item.reason || "Needs visual screen interaction."),
        });
        break;
      }
      if (op === "click" && ref) {
        actions.push({ op: "click", ref });
      } else if ((op === "type" || op === "fill") && ref) {
        actions.push({ op: "type", ref, text: String(item.text ?? item.value ?? "") });
      } else if (op === "batch_fill" && Array.isArray(item.fills)) {
        const fills = (item.fills as Array<Record<string, unknown>>)
          .map((f) => {
            const r = String(f.elementRef || f.ref || "").trim();
            return {
              elementRef: r.startsWith("@") ? r : `@${r}`,
              text: String(f.text ?? f.value ?? ""),
            };
          })
          .filter((f) => f.elementRef.length > 1);
        if (fills.length > 0) actions.push({ op: "batch_fill", fills });
      } else if (op === "select" && ref) {
        actions.push({ op: "select", ref, value: String(item.value ?? item.text ?? "") });
      } else if (op === "press") {
        actions.push({ op: "press", key: String(item.key || item.text || "Enter") });
      } else if (op === "scroll") {
        const dy = typeof item.deltaY === "number" ? item.deltaY : 540;
        actions.push({ op: "scroll", deltaY: dy });
      } else if ((op === "goto" || op === "navigate") && typeof item.url === "string" && /^https?:\/\//i.test(item.url)) {
        actions.push({ op: "goto", url: item.url });
      } else if (op === "go_back" || op === "back") {
        actions.push({ op: "go_back" });
      }
    }

    return actions.length > 0 ? { actions } : null;
  } catch {
    return null;
  }
}

/**
 * Fast multi-action `@eN` DOM planner using `gemini-helium` (with `gemini-3.5-flash-lite`
 * fallback). Emits up to 6 sequential DOM actions in ONE turn (e.g. `batch_fill` + `click`
 * submit!) so background Chrome tabs finish in 1–2 turns!
 */
export async function decideChromeTabActionsWithHelium(opts: {
  goal: string;
  snapshot: SemanticDomSnapshot;
  history: string[];
  steeringNotes: string[];
  memoryProfile: Record<string, string>;
  apiKey?: string;
  abortSignal?: AbortSignal;
}): Promise<ChromeTabTurnDecision | null> {
  if (opts.abortSignal?.aborted) return null;
  const apiKey = opts.apiKey || getConfiguredGeminiApiKey();
  if (!apiKey) return null;

  const memKeys = Object.keys(opts.memoryProfile);
  const memLine =
    memKeys.length > 0
      ? `USER MEMORY PROFILE: ${memKeys
          .slice(0, 12)
          .map((k) => `${k}="${opts.memoryProfile[k].slice(0, 60)}"`)
          .join(" | ")}`
      : "";

  const prompt = [
    `GOAL: ${opts.goal}`,
    opts.steeringNotes.length
      ? `USER STEERING (OBEY IMMEDIATELY): ${opts.steeringNotes.join(" | ")}`
      : "",
    memLine,
    opts.history.length ? `STEPS TAKEN: ${opts.history.slice(-8).join(" -> ")}` : "",
    formatChromeDomForPrompt(opts.snapshot),
    [
      "You are Rico's ultra-fast silent background Chrome Tab worker (user's real logged-in Chrome; mouse stays free).",
      "Return STRICT JSON ONLY: {\"actions\": [...]} with 1 to 6 sequential actions to execute immediately.",
      "Allowed actions:",
      '- {"op":"batch_fill","fills":[{"elementRef":"@e1","text":"..."},...]} (fill multiple inputs in 1 shot!)',
      '- {"op":"type","ref":"@eN","text":"..."}',
      '- {"op":"select","ref":"@eN","value":"..."}',
      '- {"op":"click","ref":"@eN"}',
      '- {"op":"press","key":"Enter"}',
      '- {"op":"scroll","deltaY":540}',
      '- {"op":"goto","url":"https://..."}',
      '- {"op":"go_back"}',
      '- {"op":"escalate","reason":"..."} (ONLY if the page is a visual <canvas> editor or needs real mouse dragging)',
      '- {"op":"done","answer":"2-4 crisp bullets or sentences grounded in the page / confirming what was completed"}',
      "BATCH sequential form fills + button click in ONE response whenever all @eN refs are already visible!",
      "RULE-BASED GAMES & FORMS (e.g. The Password Game): Read EVERY visible rule & broken/red error in VISIBLE TEXT, inspect the current input value, and update the input so ALL rules (old AND new) pass simultaneously. NEVER emit `done` just because the game loaded — keep solving rules step-by-step!",
    ].join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");

  const models: Array<{
    model: string;
    thinkingConfig: Record<string, unknown>;
    maxOutputTokens: number;
  }> = [
    {
      model: "gemini-helium",
      thinkingConfig: { thinkingLevel: "MINIMAL" },
      maxOutputTokens: 2048,
    },
    {
      model: "gemini-2.5-flash",
      thinkingConfig: { thinkingBudget: 0 },
      maxOutputTokens: 640,
    },
    {
      model: "gemini-3.5-flash-lite",
      thinkingConfig: { thinkingLevel: "MINIMAL" },
      maxOutputTokens: 640,
    },
  ];

  for (const cand of models) {
    if (opts.abortSignal?.aborted) return null;
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    opts.abortSignal?.addEventListener("abort", onExternalAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), 12_000);
    if (typeof timer === "object" && "unref" in timer) {
      (timer as { unref?: () => void }).unref?.();
    }
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${cand.model}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.05,
              maxOutputTokens: cand.maxOutputTokens,
              responseMimeType: "application/json",
              thinkingConfig: cand.thinkingConfig,
            },
          }),
        }
      );
      if (!res.ok) continue;
      const body = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        }>;
      };
      const rawText = (body.candidates?.[0]?.content?.parts ?? [])
        .filter((p) => !p.thought && typeof p.text === "string")
        .map((p) => p.text)
        .join("")
        .trim();
      const parsed = parseJsonTurnDecision(rawText);
      if (parsed) {
        return { ...parsed, modelUsed: cand.model };
      }
    } catch {
      if (opts.abortSignal?.aborted) return null;
      // Try next candidate
    } finally {
      clearTimeout(timer);
      opts.abortSignal?.removeEventListener("abort", onExternalAbort);
    }
  }

  return null;
}

/**
 * Task 10C Lane 1 — Silent Parallel Real Chrome Tab Worker.
 *
 * Operates inside a dedicated **background tab (`active: false`)** of the user's real
 * logged-in Chrome via `ws://127.0.0.1:3010/ws/extension`:
 * - Mouse & active window stay 100% free!
 * - Zero-LLM `MEMORY.md` `batch_fill` fills forms at 64+ fields/sec in 1 round-trip.
 * - Multi-action `@eN` DOM batching finishes web workflows in 1–3 turns.
 * - Automatically detects prominent `<canvas>` apps and escalates cleanly to Main Screen.
 */
export async function runParallelChromeTabWorker(
  opts: ParallelChromeTabWorkerOptions
): Promise<ParallelChromeTabWorkerResult> {
  const bridge = opts.bridge ?? getChromeExtensionBridge();
  const decideFn = opts.decideTurn ?? decideChromeTabActionsWithHelium;
  const isDeepInteractive =
    /\b(play|solve|password\s+game|fill|apply|multi-?step|checkout|dashboard|workflow)\b/i.test(
      opts.goal
    );
  const maxSteps = Math.max(1, Math.min(40, opts.maxSteps ?? (isDeepInteractive ? 24 : 12)));

  if (!bridge.isConnected()) {
    return {
      ok: false,
      status: "error",
      summary: "Chrome Extension is not connected.",
      title: opts.goal,
      url: opts.url,
      actionsExecuted: 0,
      batchFieldsFilled: 0,
    };
  }

  const memoryMd = opts.memoryMd ?? loadLocalMemoryMd();
  const memoryProfile = parseMemoryMdProfile(memoryMd);
  const allowSensitive = !LIVE_GUARDRAILS_ENABLED;
  const history: string[] = [];

  let tabId: number | undefined;
  let pageTitle = opts.url;
  let pageUrl = opts.url;
  let actionsExecuted = 0;
  let batchFieldsFilled = 0;
  let batchFillMs: number | undefined;
  let fieldsPerSec: number | undefined;
  let modelUsed: string | undefined;
  let autoMemoryBatchAttempted = false;

  try {
    // Clear any stale `killed` state from an earlier Esc Esc before starting a brand-new user task
    bridge.setControlState?.("idle");

    // Smart Existing-Tab Reuse (Zero duplicate tabs, ZERO focus stealing, works even if tab is in background!):
    // If the user already has an unclaimed tab open on the exact target host (e.g., muse.ai, Gmail,
    // WhatsApp Web, Password Game), attach directly to that tabId silently in the background!
    let reusedTab: { tabId: number; url: string; title: string } | null = null;
    if (bridge.listTabs && /^https?:\/\//i.test(opts.url)) {
      try {
        const targetParsed = new URL(opts.url);
        const targetHost = targetParsed.hostname.toLowerCase().replace(/^www\./, "");
        const targetPath = targetParsed.pathname.replace(/\/+$/, "");
        const existingTabs = await bridge.listTabs().catch(() => []);
        const match = existingTabs.find((t) => {
          if (opts.claimedTabIds?.has(t.tabId)) return false;
          if (!t.url || !/^https?:\/\//i.test(t.url)) return false;
          try {
            const u = new URL(t.url);
            const h = u.hostname.toLowerCase().replace(/^www\./, "");
            const sameHost = h === targetHost || h.endsWith(`.${targetHost}`) || targetHost.endsWith(`.${h}`);
            if (!sameHost) return false;
            // If goal targeted a specific path (like /password-game), prefer matching path
            if (targetPath && targetPath.length > 1) {
              return u.pathname.toLowerCase().includes(targetPath.toLowerCase());
            }
            return true;
          } catch {
            return false;
          }
        });
        if (match) {
          reusedTab = { tabId: match.tabId, url: match.url, title: match.title };
        }
      } catch {
        // Fall through to opening a new background tab
      }
    }

    if (reusedTab) {
      opts.onProgress(`Attached to background Chrome tab: ${reusedTab.title.slice(0, 32)}…`);
      tabId = reusedTab.tabId;
      opts.onTabOpened?.(tabId);
      pageTitle = reusedTab.title || opts.url;
      pageUrl = reusedTab.url || opts.url;
    } else {
      opts.onProgress(`Opening silent Chrome tab: ${opts.url.slice(0, 38)}…`);
      const opened = await bridge.openTab(opts.url, true, { background: true });
      tabId = opened.tabId;
      opts.onTabOpened?.(tabId);
      pageTitle = opened.title || opts.url;
      pageUrl = opened.url || opts.url;
    }

    if (opts.shouldAbort() || opts.abortSignal?.aborted) {
      return {
        ok: false,
        status: "stopped",
        summary: "Stopped.",
        title: pageTitle,
        url: pageUrl,
        tabId,
        actionsExecuted,
        batchFieldsFilled,
      };
    }

    let domSnap = await bridge.snapshotDom(tabId, { background: true }).catch(() => null);
    if (!domSnap && !opts.shouldAbort() && !opts.abortSignal?.aborted) {
      domSnap = await waitForTabDomSettle(bridge, tabId, "", 450);
    }

    let consecutiveErrors = 0;

    for (let step = 1; step <= maxSteps; step++) {
      if (opts.shouldAbort() || opts.abortSignal?.aborted) {
        return {
          ok: false,
          status: "stopped",
          summary: "Stopped.",
          title: pageTitle,
          url: pageUrl,
          tabId,
          actionsExecuted,
          batchFieldsFilled,
          batchFillMs,
          fieldsPerSec,
          modelUsed,
        };
      }

      if (!domSnap) {
        domSnap = await bridge.snapshotDom(tabId, { background: true }).catch(() => null);
      }
      if (!domSnap) {
        if (opts.shouldAbort() || opts.abortSignal?.aborted) {
          return {
            ok: false,
            status: "stopped",
            summary: "Stopped.",
            title: pageTitle,
            url: pageUrl,
            tabId,
            actionsExecuted,
            batchFieldsFilled,
          };
        }
        return {
          ok: false,
          status: "needs_screen_escalation",
          summary: `Could not read DOM in Chrome tab for ${pageUrl} — escalating to screen.`,
          title: pageTitle,
          url: pageUrl,
          tabId,
          actionsExecuted,
          batchFieldsFilled,
        };
      }

      pageTitle = domSnap.title || pageTitle;
      pageUrl = domSnap.url || pageUrl;

      // Reserve Main Screen for prominent `<canvas>` apps (Canva, Figma, Excalidraw, games)
      if (domSnap.hasProminentCanvas && !looksLikeReadOnlyGoal(opts.goal)) {
        return {
          ok: false,
          status: "needs_screen_escalation",
          summary: `Prominent <canvas> detected on ${pageTitle} — handing off to Main Screen lane.`,
          title: pageTitle,
          url: pageUrl,
          tabId,
          actionsExecuted,
          batchFieldsFilled,
        };
      }

      // 0 ms Fast Path: Batched `MEMORY.md` form fill (64+ fields/sec in 1 single round-trip!)
      // Skipped when the user specified explicit custom field values in their prompt.
      if (
        !autoMemoryBatchAttempted &&
        looksLikeFormFillGoal(opts.goal) &&
        !hasExplicitCustomFieldValues(opts.goal) &&
        Object.keys(memoryProfile).length > 0
      ) {
        autoMemoryBatchAttempted = true;
        const nodes = toBrowserSemanticNodes(domSnap);
        const fills = buildBatchMemoryFills(nodes, memoryProfile);
        if (fills.length > 0) {
          opts.onProgress(`Batch-filling ${fills.length} fields from MEMORY.md…`);
          const t0 = Date.now();
          const fillRes = await bridge.act({
            tabId,
            background: true,
            allowSensitive,
            action: "batch_fill",
            batchFills: fills.map((f) => ({ elementRef: f.ref, text: f.value })),
          });
          const dur = Math.max(1, Date.now() - t0);
          if (fillRes.ok) {
            actionsExecuted += fills.length;
            batchFieldsFilled += fills.length;
            batchFillMs = dur;
            fieldsPerSec = Math.round((fills.length / dur) * 1000);
            history.push(
              `batch_fill(${fills.map((f) => `${f.field}=${f.ref}`).join(", ")}) in ${dur}ms`
            );
            const prevSig = snapshotSignature(domSnap);
            const refreshedSnap =
              (await waitForTabDomSettle(bridge, tabId, prevSig, 180)) ??
              (await bridge.snapshotDom(tabId, { background: true }).catch(() => null));
            if (refreshedSnap) {
              domSnap = refreshedSnap;
            }

            // If user ONLY asked to fill the form (no submit/click/save requested), finish right away!
            const wantsSubmit = /\b(submit|save|send|continue|next|click|apply|confirm)\b/i.test(
              opts.goal
            );
            if (!wantsSubmit) {
              return {
                ok: true,
                status: "completed",
                summary: `Batch-filled ${fills.length} fields in background Chrome tab (${fieldsPerSec} fields/sec, mouse stayed free).`,
                title: pageTitle,
                url: pageUrl,
                tabId,
                actionsExecuted,
                batchFieldsFilled,
                batchFillMs,
                fieldsPerSec,
                modelUsed: "memory-batch-fastpath",
              };
            }
          }
        }
      }

      opts.onProgress(`Chrome Tab Step ${step}/${maxSteps} · ${pageTitle.slice(0, 26)}…`);
      const decision = await decideFn({
        goal: opts.goal,
        snapshot: domSnap,
        history,
        steeringNotes: opts.getSteeringNotes?.() ?? [],
        memoryProfile,
        apiKey: opts.apiKey,
        abortSignal: opts.abortSignal,
      });

      if (opts.shouldAbort() || opts.abortSignal?.aborted) {
        return {
          ok: false,
          status: "stopped",
          summary: "Stopped.",
          title: pageTitle,
          url: pageUrl,
          tabId,
          actionsExecuted,
          batchFieldsFilled,
          batchFillMs,
          fieldsPerSec,
          modelUsed,
        };
      }

      if (!decision || decision.actions.length === 0) {
        consecutiveErrors += 1;
        if (consecutiveErrors >= 2) break;
        continue;
      }
      consecutiveErrors = 0;
      if (decision.modelUsed) {
        modelUsed = decision.modelUsed;
      }

      const prevSig = snapshotSignature(domSnap);
      let navigatedOrMutated = false;

      for (const cmd of decision.actions) {
        if (opts.shouldAbort()) {
          return {
            ok: false,
            status: "stopped",
            summary: "Stopped.",
            title: pageTitle,
            url: pageUrl,
            tabId,
            actionsExecuted,
            batchFieldsFilled,
            batchFillMs,
            fieldsPerSec,
            modelUsed,
          };
        }

        if (cmd.op === "done") {
          const isPlayGoal = /\b(play|solve|password\s+game|beat|win|fill\s+out|apply)\b/i.test(
            opts.goal
          );
          const isPassiveReady =
            /\b(ready\s+to\s+play|loaded\s+and\s+ready|input\s+box\s+focused|now\s+open|opened\s+.+\s+and\s+started)\b/i.test(
              cmd.answer
            );
          if (isPlayGoal && step < maxSteps && (actionsExecuted === 0 || isPassiveReady)) {
            history.push("REJECTED premature done — keep actively solving/playing!");
            continue;
          }
          if (opts.closeTabOnReadOnlyDone && looksLikeReadOnlyGoal(opts.goal) && typeof tabId === "number") {
            await bridge.closeTab(tabId).catch(() => false);
          }
          return {
            ok: true,
            status: "completed",
            summary: cmd.answer,
            title: pageTitle,
            url: pageUrl,
            tabId,
            actionsExecuted,
            batchFieldsFilled,
            batchFillMs,
            fieldsPerSec,
            modelUsed,
          };
        }

        if (cmd.op === "escalate") {
          return {
            ok: false,
            status: "needs_screen_escalation",
            summary: cmd.reason,
            title: pageTitle,
            url: pageUrl,
            tabId,
            actionsExecuted,
            batchFieldsFilled,
            batchFillMs,
            fieldsPerSec,
            modelUsed,
          };
        }

        if (cmd.op === "batch_fill") {
          const t0 = Date.now();
          const r = await bridge.act({
            tabId,
            background: true,
            allowSensitive,
            action: "batch_fill",
            batchFills: cmd.fills,
          });
          const dur = Math.max(1, Date.now() - t0);
          if (r.ok) {
            actionsExecuted += cmd.fills.length;
            batchFieldsFilled += cmd.fills.length;
            batchFillMs = dur;
            fieldsPerSec = Math.round((cmd.fills.length / dur) * 1000);
            history.push(`batch_fill(${cmd.fills.length} fields)`);
            navigatedOrMutated = true;
          }
          continue;
        }

        if (cmd.op === "type") {
          const r = await bridge.act({
            tabId,
            background: true,
            allowSensitive,
            action: "type",
            elementRef: cmd.ref,
            text: cmd.text,
          });
          if (r.ok) {
            actionsExecuted += 1;
            history.push(`type ${cmd.ref}`);
            navigatedOrMutated = true;
          }
          continue;
        }

        if (cmd.op === "select") {
          const r = await bridge.act({
            tabId,
            background: true,
            action: "select",
            elementRef: cmd.ref,
            text: cmd.value,
          });
          if (r.ok) {
            actionsExecuted += 1;
            history.push(`select ${cmd.ref}=${cmd.value}`);
            navigatedOrMutated = true;
          }
          continue;
        }

        if (cmd.op === "click") {
          const r = await bridge.act({
            tabId,
            background: true,
            action: "click",
            elementRef: cmd.ref,
          });
          if (r.ok) {
            actionsExecuted += 1;
            history.push(`click ${cmd.ref}`);
            navigatedOrMutated = true;
          }
          continue;
        }

        if (cmd.op === "press") {
          const r = await bridge.act({
            tabId,
            background: true,
            action: "press",
            key: cmd.key,
          });
          if (r.ok) {
            actionsExecuted += 1;
            history.push(`press ${cmd.key}`);
            navigatedOrMutated = true;
          }
          continue;
        }

        if (cmd.op === "scroll") {
          const r = await bridge.act({
            tabId,
            background: true,
            action: "scroll",
            deltaY: cmd.deltaY,
          });
          if (r.ok) {
            actionsExecuted += 1;
            history.push(`scroll ${cmd.deltaY}`);
            navigatedOrMutated = true;
          }
          continue;
        }

        if (cmd.op === "goto") {
          const r = await bridge.act({
            tabId,
            background: true,
            action: "navigate",
            url: cmd.url,
          });
          if (r.ok) {
            actionsExecuted += 1;
            history.push(`goto ${cmd.url.slice(0, 32)}`);
            navigatedOrMutated = true;
            break;
          }
          continue;
        }

        if (cmd.op === "go_back") {
          const r = await bridge.act({
            tabId,
            background: true,
            action: "go_back",
          });
          if (r.ok) {
            actionsExecuted += 1;
            history.push("go_back");
            navigatedOrMutated = true;
            break;
          }
        }
      }

      if (navigatedOrMutated) {
        domSnap =
          (await waitForTabDomSettle(bridge, tabId, prevSig, 380)) ??
          (await bridge.snapshotDom(tabId, { background: true }).catch(() => null));
      } else {
        domSnap = await bridge.snapshotDom(tabId, { background: true }).catch(() => null);
      }
    }

    return {
      ok: false,
      status: "needs_screen_escalation",
      summary: `Opened ${pageTitle} in background Chrome tab, but remaining steps need visual screen control.`,
      title: pageTitle,
      url: pageUrl,
      tabId,
      actionsExecuted,
      batchFieldsFilled,
      batchFillMs,
      fieldsPerSec,
      modelUsed,
    };
  } catch (err) {
    return {
      ok: false,
      status: "error",
      summary: err instanceof Error ? err.message : "Parallel Chrome tab worker failed.",
      title: pageTitle,
      url: pageUrl,
      tabId,
      actionsExecuted,
      batchFieldsFilled,
      batchFillMs,
      fieldsPerSec,
      modelUsed,
    };
  }
}
