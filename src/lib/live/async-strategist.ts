import { getConfiguredGeminiApiKey } from "./gemini-decision-client";

/**
 * Task 10B — Layer 4: Async Frontier Strategist (`gemini-4-neon`)
 *
 * GOLDEN RULE: NEVER blocks mouse clicks!
 * Starts at `t = 0` in parallel for hard tasks (CFO spreadsheets/math/runway formulas,
 * coding/debugging, multi-slide pitch decks, complex puzzles/financial modeling, or `deepMode`),
 * and injects exact numbers, formulas, step plans, and ready-to-paste copy into `gemini-helium`'s
 * live working memory the millisecond it finishes (~2.5–4s in background).
 */

export const ASYNC_STRATEGIST_MODEL = "gemini-4-neon";

const STRATEGIST_GOAL_RE =
  /\b(spreadsheet|excel|google\s+sheets?|formula|pivot\s+table|financial\s+model|reconcile|p&l|balance\s+sheet|cash\s+flow|runway|burn\s+rate|calculate|compute|divide|multiply|percent|roi|arr|mrr|ebitda|pitch\s+deck|multi[- ]?slide|\d+\s+slides?|presentation|investor\s+update|debug|refactor|architect|algorithm|puzzle|chess|sudoku|wordle|password\s+game|deep\s+mode)\b/i;

export function shouldLaunchAsyncStrategist(goal: string, deepMode?: boolean): boolean {
  if (deepMode) return true;
  return STRATEGIST_GOAL_RE.test(goal);
}

export interface StrategistBrief {
  brief: string;
  model: string;
  latencyMs: number;
  readyAt: number;
}

export type AsyncStrategistRunner = (opts: {
  goal: string;
  frameBase64: string;
  frameMimeType: string;
  activeWindow?: string;
  appNotes?: string;
  signal: AbortSignal;
}) => Promise<string | null>;

export class AsyncStrategistSession {
  private controller: AbortController | null = null;
  private running = false;
  private brief: StrategistBrief | null = null;
  private injected = false;
  private promise: Promise<void> | null = null;

  public start(opts: {
    goal: string;
    frameBase64: string;
    frameMimeType?: "image/jpeg" | "image/png";
    activeWindow?: string;
    appNotes?: string;
    apiKey?: string;
    model?: string;
    customRunner?: AsyncStrategistRunner;
    onReady?: (brief: StrategistBrief) => void;
  }): boolean {
    if (this.running || this.brief) return false;
    const apiKey = opts.apiKey || getConfiguredGeminiApiKey();
    if (!apiKey && !opts.customRunner) return false;

    const controller = new AbortController();
    this.controller = controller;
    this.running = true;
    const startedAt = Date.now();
    const model = opts.model ?? ASYNC_STRATEGIST_MODEL;

    // Launch strictly in background — returns immediately in < 1 ms (ZERO click blocking!)
    this.promise = (async () => {
      const timeoutTimer = setTimeout(() => controller.abort(), 14000);
      if (typeof timeoutTimer === "object" && "unref" in timeoutTimer) {
        (timeoutTimer as { unref?: () => void }).unref?.();
      }
      try {
        const text = opts.customRunner
          ? await opts.customRunner({
              goal: opts.goal,
              frameBase64: opts.frameBase64,
              frameMimeType: opts.frameMimeType ?? "image/jpeg",
              activeWindow: opts.activeWindow,
              appNotes: opts.appNotes,
              signal: controller.signal,
            })
          : await callGeminiStrategist({
              apiKey: apiKey!,
              model,
              goal: opts.goal,
              frameBase64: opts.frameBase64,
              frameMimeType: opts.frameMimeType ?? "image/jpeg",
              activeWindow: opts.activeWindow,
              appNotes: opts.appNotes,
              signal: controller.signal,
            });

        if (controller.signal.aborted || !text?.trim()) return;
        const result: StrategistBrief = {
          brief: text.trim().slice(0, 1400),
          model,
          latencyMs: Date.now() - startedAt,
          readyAt: Date.now(),
        };
        this.brief = result;
        opts.onReady?.(result);
      } catch {
        // Non-fatal: background strategist failures NEVER disrupt the fast driver
      } finally {
        clearTimeout(timeoutTimer);
        this.running = false;
      }
    })();

    return true;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public hasBrief(): boolean {
    return Boolean(this.brief);
  }

  public getBrief(): StrategistBrief | null {
    return this.brief;
  }

  /** Returns the brief once for first-time injection, or `null` if not ready / already consumed. */
  public consumeBriefIfNew(): StrategistBrief | null {
    if (!this.brief || this.injected) return null;
    this.injected = true;
    return this.brief;
  }

  public async waitForCompletionForTest(): Promise<StrategistBrief | null> {
    if (this.promise) {
      await this.promise;
    }
    return this.brief;
  }

  public abort(): void {
    if (this.controller) {
      try {
        this.controller.abort();
      } catch {
        // ignore
      }
    }
    this.running = false;
  }
}

async function callGeminiStrategist(opts: {
  apiKey: string;
  model: string;
  goal: string;
  frameBase64: string;
  frameMimeType: string;
  activeWindow?: string;
  appNotes?: string;
  signal: AbortSignal;
}): Promise<string | null> {
  const prompt = [
    `GOAL: ${opts.goal}`,
    opts.activeWindow ? `ACTIVE WINDOW: ${opts.activeWindow}` : "",
    opts.appNotes ? `APP NOTES:\n${opts.appNotes}` : "",
    "",
    "You are Rico's silent background Frontier Strategist running in parallel with the fast desktop execution model.",
    "Inspect the screenshot and produce a concise, high-precision execution brief (max 10 lines):",
    "1. EXACT CALCULATIONS / NUMBERS / FORMULAS (double-check every arithmetic result so the executor pastes the exact answer with zero errors).",
    "2. EXACT TEXT / COPY TO PASTE (if creating slides, emails, docs, or code).",
    "3. ORDERED MILESTONES (3–6 concise steps to finish 100% end-to-end without missing any detail).",
    "4. WATCH-OUTS (e.g., blocking modal, cell selection needing triple-click/Ctrl+A, required Save/Submit button).",
    "No filler, no markdown fences, crisp bullet lines only.",
  ]
    .filter(Boolean)
    .join("\n");

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${opts.model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": opts.apiKey,
      },
      signal: opts.signal,
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              { text: prompt },
              {
                inline_data: {
                  mime_type: opts.frameMimeType,
                  data: opts.frameBase64,
                },
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 600,
          mediaResolution: "MEDIA_RESOLUTION_LOW",
          thinkingConfig: { thinkingLevel: "MEDIUM" },
        },
      }),
    }
  );

  if (!res.ok) return null;
  const body = (await res.json().catch(() => null)) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    }>;
  } | null;
  const parts = body?.candidates?.[0]?.content?.parts ?? [];
  const text = parts
    .filter((p) => !p.thought && typeof p.text === "string")
    .map((p) => p.text)
    .join("")
    .trim();
  return text || null;
}
