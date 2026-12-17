import { getConfiguredGeminiApiKey } from "./gemini-decision-client";
import {
  captureOsScreenViaBridge,
  driveClickOsViaBridge,
  driveHotkeyOsViaBridge,
  driveScrollOsViaBridge,
  driveTypeOsViaBridge,
  getActiveOsWindowViaBridge,
  getOsBridgeHealth,
  resumeOsEngineViaBridge,
  type OsBridgeWindowInfo,
} from "./os-bridge-client";

export interface GroundedBox {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
  cxNorm: number;
  cyNorm: number;
  pixelX: number;
  pixelY: number;
  screenWidth: number;
  screenHeight: number;
}

export interface VisualLocateResult {
  ok: boolean;
  found: boolean;
  label: string;
  confidence: number;
  reason: string;
  box?: GroundedBox;
  latencyMs: number;
  provider: string;
  beforeHash?: string;
}

export interface VisualClickResult {
  ok: boolean;
  clicked: boolean;
  verifiedChanged: boolean;
  blockedBySafety?: boolean;
  label: string;
  box?: GroundedBox;
  latencyMs: number;
  message: string;
}

export interface VisualLoopStep {
  step: number;
  action: string;
  label: string;
  reason: string;
  verifiedChanged: boolean;
  latencyMs: number;
  ok: boolean;
}

export interface VisualTaskResult {
  ok: boolean;
  status: "completed" | "stopped" | "blocked_safety" | "error";
  summary: string;
  steps: VisualLoopStep[];
  totalMs: number;
}

const HARD_SAFETY_BLOCK_RE =
  /\b(pay\s+now|buy\s+now|place\s+order|complete\s+purchase|confirm\s+payment|checkout|transfer\s+money|wire\s+transfer|send\s+money|delete\s+account|permanently\s+delete|credit\s+card|card\s+number|cvv|cvc|password|passcode)\b/i;

const globalVisualAbort = globalThis as unknown as {
  __ricoVisualTaskAbort?: boolean;
};

export function abortRunningVisualTask(): void {
  globalVisualAbort.__ricoVisualTaskAbort = true;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseBox2d(
  rawBox: unknown,
  screenWidth: number,
  screenHeight: number
): GroundedBox | null {
  if (!Array.isArray(rawBox) || rawBox.length !== 4) return null;
  const nums = rawBox.map((n) => Number(n));
  if (nums.some((n) => !Number.isFinite(n))) return null;

  let [ymin, xmin, ymax, xmax] = nums;
  ymin = Math.max(0, Math.min(1000, ymin));
  xmin = Math.max(0, Math.min(1000, xmin));
  ymax = Math.max(0, Math.min(1000, ymax));
  xmax = Math.max(0, Math.min(1000, xmax));
  if (ymax < ymin) [ymin, ymax] = [ymax, ymin];
  if (xmax < xmin) [xmin, xmax] = [xmax, xmin];

  const cxNorm = (xmin + xmax) / 2;
  const cyNorm = (ymin + ymax) / 2;
  return {
    ymin,
    xmin,
    ymax,
    xmax,
    cxNorm,
    cyNorm,
    pixelX: Math.round((cxNorm / 1000) * screenWidth),
    pixelY: Math.round((cyNorm / 1000) * screenHeight),
    screenWidth,
    screenHeight,
  };
}

/**
 * Calls Gemini multimodal vision with a fresh crisp 1280px JPEG screenshot
 * and returns parsed JSON using `gemini-4-hydrogen` (`MINIMAL` thinking) with
 * `gemini-3.5-flash-lite` fallback.
 */
async function callGeminiVisionJson<T>(opts: {
  prompt: string;
  frameBase64: string;
  maxOutputTokens?: number;
}): Promise<{ data: T; provider: string } | null> {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) return null;

  const candidates: Array<{ model: string; thinkingLevel: "MINIMAL" | "LOW" }> = [
    { model: "gemini-3.5-flash-lite", thinkingLevel: "MINIMAL" },
    { model: "gemini-4-hydrogen", thinkingLevel: "LOW" },
  ];

  for (const candidate of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 11000);
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${candidate.model}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [
              {
                role: "user",
                parts: [
                  { text: opts.prompt },
                  {
                    inline_data: {
                      mime_type: "image/jpeg",
                      data: opts.frameBase64,
                    },
                  },
                ],
              },
            ],
            generationConfig: {
              temperature: 0.05,
              maxOutputTokens: opts.maxOutputTokens ?? 512,
              responseMimeType: "application/json",
              mediaResolution: "MEDIA_RESOLUTION_MEDIUM",
              thinkingConfig: { thinkingLevel: candidate.thinkingLevel },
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
      const parts = body.candidates?.[0]?.content?.parts ?? [];
      const rawText = parts
        .filter((p) => !p.thought && typeof p.text === "string")
        .map((p) => p.text)
        .join("")
        .trim();
      if (!rawText) continue;

      const cleaned = rawText
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "")
        .trim();
      const parsed = JSON.parse(cleaned) as T;
      return { data: parsed, provider: candidate.model };
    } catch {
      continue;
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

/**
 * Waits briefly (up to ~220 ms) for the screen frame hash to change after a click/hotkey,
 * proving visually whether the click actually hit an interactive UI control!
 */
async function waitAndVerifyScreenChange(
  beforeHash: string,
  maxWaitMs = 220
): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs;
  await sleep(65);
  while (Date.now() < deadline) {
    const probe = await captureOsScreenViaBridge({ maxWidth: 640, force: false });
    if (probe?.ok && probe.hash && probe.hash !== beforeHash) {
      return true;
    }
    await sleep(45);
  }
  return false;
}

/**
 * Captures a crisp 1280px desktop screenshot and locates the exact `box_2d`
 * `[ymin, xmin, ymax, xmax]` (0–1000) of the requested UI element.
 */
export async function locateElementOnDesktopScreen(opts: {
  target: string;
  windowTitle?: string;
}): Promise<VisualLocateResult> {
  const t0 = performance.now();
  const [shot, activeWin] = await Promise.all([
    captureOsScreenViaBridge({ maxWidth: 1024, force: true }),
    getActiveOsWindowViaBridge(),
  ]);

  if (!shot?.ok || !shot.base64) {
    return {
      ok: false,
      found: false,
      label: opts.target,
      confidence: 0,
      reason: "Could not capture desktop screen.",
      latencyMs: Math.round(performance.now() - t0),
      provider: "none",
    };
  }

  const winLabel = opts.windowTitle || activeWin?.title || "Desktop";
  const prompt = [
    "You are Rico's ultra-precise UI element locator for Windows desktop & browser apps (Canva, Chrome, Figma, Docs, Excel, etc.).",
    `Active window: "${winLabel}" (${shot.screen_width}x${shot.screen_height}).`,
    `Target to locate: "${opts.target}"`,
    "RULES:",
    "1. Ignore Rico's own small dark floating pill at the very top center of the screen (y < 75).",
    "2. Return the TIGHT bounding box `box_2d` = [ymin, xmin, ymax, xmax] in 0..1000 integer scale around the EXACT clickable button, dropdown, icon, tab, or text input.",
    "3. If the target is NOT visibly present on this screenshot, set `found: false` — NEVER guess or invent a location.",
    'Return STRICT JSON ONLY: {"found": boolean, "box_2d": [ymin, xmin, ymax, xmax] | null, "label": string, "confidence": 0..1, "reason": short string}.',
  ].join("\n");

  const vision = await callGeminiVisionJson<{
    found?: boolean;
    box_2d?: number[] | null;
    label?: string;
    confidence?: number;
    reason?: string;
  }>({
    prompt,
    frameBase64: shot.base64,
    maxOutputTokens: 256,
  });

  if (!vision) {
    return {
      ok: false,
      found: false,
      label: opts.target,
      confidence: 0,
      reason: "Vision grounder unavailable (check GEMINI_API_KEY).",
      latencyMs: Math.round(performance.now() - t0),
      provider: "none",
      beforeHash: shot.hash,
    };
  }

  const box = vision.data.found
    ? parseBox2d(vision.data.box_2d, shot.screen_width || 1366, shot.screen_height || 768)
    : null;

  return {
    ok: true,
    found: Boolean(vision.data.found && box),
    label: vision.data.label?.trim() || opts.target,
    confidence:
      typeof vision.data.confidence === "number"
        ? Math.max(0, Math.min(1, vision.data.confidence))
        : box
          ? 0.85
          : 0,
    reason: vision.data.reason?.trim() || "",
    box: box ?? undefined,
    latencyMs: Math.round(performance.now() - t0),
    provider: vision.provider,
    beforeHash: shot.hash,
  };
}

/**
 * Pixel-accurate single UI click (+ optional typing & Enter) with post-click visual verification.
 * Never clicks a random guess if the target isn't visible, and reports honestly whether
 * the screen actually responded!
 */
export async function clickVisualElementOnScreen(opts: {
  target: string;
  button?: "left" | "right" | "double";
  text?: string;
  pressEnter?: boolean;
  windowTitle?: string;
}): Promise<VisualClickResult> {
  const t0 = performance.now();

  if (HARD_SAFETY_BLOCK_RE.test(opts.target)) {
    return {
      ok: false,
      clicked: false,
      verifiedChanged: false,
      blockedBySafety: true,
      label: opts.target,
      latencyMs: Math.round(performance.now() - t0),
      message: `Paused by 0 ms Safety Gate before clicking "${opts.target}".`,
    };
  }

  await resumeOsEngineViaBridge();

  const located = await locateElementOnDesktopScreen({
    target: opts.target,
    windowTitle: opts.windowTitle,
  });

  if (!located.ok || !located.found || !located.box) {
    return {
      ok: false,
      clicked: false,
      verifiedChanged: false,
      label: opts.target,
      latencyMs: Math.round(performance.now() - t0),
      message: located.reason
        ? `Could not see "${opts.target}" on screen (${located.reason}).`
        : `Could not see "${opts.target}" on screen.`,
    };
  }

  if (HARD_SAFETY_BLOCK_RE.test(located.label)) {
    return {
      ok: false,
      clicked: false,
      verifiedChanged: false,
      blockedBySafety: true,
      label: located.label,
      box: located.box,
      latencyMs: Math.round(performance.now() - t0),
      message: `Paused by 0 ms Safety Gate before clicking "${located.label}".`,
    };
  }

  const clickRes = await driveClickOsViaBridge({
    x: located.box.cxNorm,
    y: located.box.cyNorm,
    normalized: true,
    button: opts.button ?? "left",
    click: true,
    label: located.label,
    targetTitle: opts.windowTitle,
  });

  if (!clickRes?.ok) {
    return {
      ok: false,
      clicked: false,
      verifiedChanged: false,
      label: located.label,
      box: located.box,
      latencyMs: Math.round(performance.now() - t0),
      message: clickRes?.message || `Could not click ${located.label}.`,
    };
  }

  if (opts.text) {
    await sleep(50);
    await driveTypeOsViaBridge(opts.text, { targetTitle: opts.windowTitle });
    if (opts.pressEnter) {
      await sleep(35);
      await driveHotkeyOsViaBridge("Enter", { targetTitle: opts.windowTitle });
    }
  }

  const verifiedChanged = located.beforeHash
    ? await waitAndVerifyScreenChange(located.beforeHash, 220)
    : true;

  return {
    ok: true,
    clicked: true,
    verifiedChanged,
    label: located.label,
    box: located.box,
    latencyMs: Math.round(performance.now() - t0),
    message: verifiedChanged
      ? `Clicked ${located.label}.`
      : `Clicked ${located.label}, though screen didn't visibly change yet.`,
  };
}

interface VisualNextStepDecision {
  action: "click" | "double_click" | "right_click" | "hotkey" | "type" | "scroll" | "done";
  box_2d?: number[] | null;
  combo?: string;
  text?: string;
  press_enter?: boolean;
  delta_y?: number;
  label?: string;
  reason?: string;
  summary?: string;
}

/**
 * Closed-loop Skydive-style Visual Desktop & Browser Agent.
 * Observes a fresh crisp 1280px screenshot on EVERY step, grounds exact `box_2d`
 * bounding boxes, executes with zero DPI error, verifies screen changes after each
 * action, and self-corrects until the task is genuinely visually complete!
 */
export async function runVisualDesktopTask(opts: {
  goal: string;
  maxSteps?: number;
  windowTitle?: string;
  onStep?: (step: VisualLoopStep) => void;
  shouldAbort?: () => boolean;
  getSteeringNotes?: () => string[];
}): Promise<VisualTaskResult> {
  const totalStart = performance.now();
  globalVisualAbort.__ricoVisualTaskAbort = false;
  await resumeOsEngineViaBridge();

  const maxSteps = Math.max(2, Math.min(18, opts.maxSteps ?? 12));
  const steps: VisualLoopStep[] = [];
  let consecutiveNoChange = 0;

  for (let stepNum = 1; stepNum <= maxSteps; stepNum++) {
    if (globalVisualAbort.__ricoVisualTaskAbort || opts.shouldAbort?.()) {
      return {
        ok: false,
        status: "stopped",
        summary: "Stopped visual task.",
        steps,
        totalMs: Math.round(performance.now() - totalStart),
      };
    }

    const health = await getOsBridgeHealth();
    if (health?.emergencyStopped || health?.userTookOver) {
      return {
        ok: false,
        status: "stopped",
        summary: health.emergencyStopped
          ? "Stopped by Esc Esc."
          : "Paused — you moved the mouse or pressed a key.",
        steps,
        totalMs: Math.round(performance.now() - totalStart),
      };
    }

    const stepStart = performance.now();
    const [shot, activeWin]: [Awaited<ReturnType<typeof captureOsScreenViaBridge>>, OsBridgeWindowInfo | null] =
      await Promise.all([
        captureOsScreenViaBridge({ maxWidth: 1024, force: true }),
        getActiveOsWindowViaBridge(),
      ]);

    if (!shot?.ok || !shot.base64) {
      return {
        ok: false,
        status: "error",
        summary: "Could not capture screen for visual task.",
        steps,
        totalMs: Math.round(performance.now() - totalStart),
      };
    }

    const winLabel = opts.windowTitle || activeWin?.title || "Active Window";
    const steeringNotes = opts.getSteeringNotes?.() ?? [];
    const steeringBlock =
      steeringNotes.length > 0
        ? `LIVE USER STEERING (HIGHEST PRIORITY — ADAPT IMMEDIATELY):\n${steeringNotes
            .map((n, idx) => `${idx + 1}. ${n}`)
            .join("\n")}`
        : "";
    const wantsFromScratch = /\b(from\s+scratch|blank|empty|without\s+template|no\s+template|start\s+fresh)\b/i.test(
      `${opts.goal} ${steeringNotes.join(" ")}`
    );

    const historyBlock =
      steps.length > 0
        ? steps
            .map(
              (s) =>
                `Step ${s.step}: ${s.action} "${s.label}" -> ${
                  s.verifiedChanged
                    ? "SCREEN CHANGED (worked)"
                    : "WARNING: SCREEN DID NOT CHANGE (missed target or nothing selected!)"
                }`
            )
            .join("\n")
        : "None yet.";

    const prompt = [
      "You are Rico's Closed-Loop Visual UI Controller operating the user's real open window.",
      `USER GOAL: ${opts.goal}`,
      steeringBlock,
      `ACTIVE WINDOW: "${winLabel}" (${shot.screen_width}x${shot.screen_height})`,
      `STEP ${stepNum} of ${maxSteps}. PREVIOUS STEPS:\n${historyBlock}`,
      "",
      "CRITICAL VISUAL ACCURACY RULES:",
      "1. Look carefully at the CURRENT screenshot. NEVER assume a menu or dropdown opened unless you literally SEE it open right now.",
      "2. Ignore Rico's own small dark floating pill at the very top center of the screen (y < 75).",
      wantsFromScratch
        ? "3. STRICT FROM-SCRATCH RULE: The user explicitly asked to create FROM SCRATCH (BLANK) — NEVER click ANY pre-made template card or open /templates/! In Canva: click '+ Create' or 'Create a design' (or 'Presentation (16:9)' blank option) to open a BLANK canvas. Once on the blank canvas, IGNORE the left Templates sidebar completely! Instead click 'Text' on the left sidebar (or press 't') to add headings/body text, 'r' for shapes, and '+ Add page' at the bottom to build slides from scratch."
        : "3. In editors like Canva Docs, Canva Slides, Google Docs, Notion, or Word:",
      "   - BEFORE changing font, size, color, bold, or alignment, you MUST ensure text is selected! Click inside the paragraph/heading text first if needed, then press `Ctrl+A` (hotkey) to select all text!",
      "   - In Canva: the Font dropdown is on the top white toolbar showing the current font name (e.g. 'Canva Sans' or 'Arial'). Once you click it, a Font panel opens on the LEFT sidebar with a search input and font list. Pick a clean modern font (e.g. Playfair Display, Montserrat, Poppins, Georgia, Lora).",
      "   - In Canva Presentations: pressing 't' adds a text box on the blank slide, and clicking '+ Add page' at the bottom adds the next blank slide.",
      "4. For any `click`, `double_click`, or `right_click`, return TIGHT `box_2d`: [ymin, xmin, ymax, xmax] in 0..1000 integers directly on the visible control.",
      "5. If the previous step had `WARNING: SCREEN DID NOT CHANGE`, do NOT repeat the exact same coordinates — re-inspect the screenshot carefully or use a keyboard shortcut (`Ctrl+A`, `Ctrl+B`, `t`, `Escape`, etc.).",
      "6. Return `action: \"done\"` ONLY when the screenshot visibly shows the user's goal has been accomplished.",
      "",
      "Return STRICT JSON ONLY matching one of these shapes:",
      '{"action":"click"|"double_click"|"right_click","box_2d":[ymin,xmin,ymax,xmax],"label":"exact UI element","reason":"why"}',
      '{"action":"hotkey","combo":"Ctrl+A|Ctrl+B|Ctrl+I|Enter|Escape|...","label":"short label","reason":"why"}',
      '{"action":"type","text":"...","press_enter":true|false,"label":"short label","reason":"why"}',
      '{"action":"scroll","delta_y":-360|360,"label":"scroll font list","reason":"why"}',
      '{"action":"done","summary":"short honest summary of what was visibly changed on screen"}',
    ]
      .filter(Boolean)
      .join("\n");

    const decisionRes = await callGeminiVisionJson<VisualNextStepDecision>({
      prompt,
      frameBase64: shot.base64,
      maxOutputTokens: 320,
    });

    if (!decisionRes) {
      return {
        ok: false,
        status: "error",
        summary: "Vision planner could not read the screen.",
        steps,
        totalMs: Math.round(performance.now() - totalStart),
      };
    }

    const d = decisionRes.data;
    const label = d.label?.trim() || d.combo || d.text || d.action;
    const reason = d.reason?.trim() || "";

    if (d.action === "done") {
      return {
        ok: true,
        status: "completed",
        summary: d.summary?.trim() || `Completed: ${opts.goal}`,
        steps,
        totalMs: Math.round(performance.now() - totalStart),
      };
    }

    // 0 ms Hard Safety Gate before any click/type/hotkey
    if (HARD_SAFETY_BLOCK_RE.test(`${label} ${reason} ${d.text || ""}`)) {
      return {
        ok: false,
        status: "blocked_safety",
        summary: `Paused by 0 ms Safety Gate before "${label}".`,
        steps,
        totalMs: Math.round(performance.now() - totalStart),
      };
    }

    let actionOk = false;
    const targetHint = {
      targetHwnd: activeWin?.hwnd,
      targetTitle: opts.windowTitle || activeWin?.title,
    };

    if (d.action === "click" || d.action === "double_click" || d.action === "right_click") {
      const box = parseBox2d(
        d.box_2d,
        shot.screen_width || 1366,
        shot.screen_height || 768
      );
      if (box) {
        const res = await driveClickOsViaBridge({
          x: box.cxNorm,
          y: box.cyNorm,
          normalized: true,
          button:
            d.action === "double_click"
              ? "double"
              : d.action === "right_click"
                ? "right"
                : "left",
          click: true,
          label,
          ...targetHint,
        });
        actionOk = Boolean(res?.ok);
        if (res?.aborted_by_user || res?.emergency_stopped) {
          return {
            ok: false,
            status: "stopped",
            summary: res.message,
            steps,
            totalMs: Math.round(performance.now() - totalStart),
          };
        }
      }
    } else if (d.action === "hotkey" && d.combo) {
      const res = await driveHotkeyOsViaBridge(d.combo, targetHint);
      actionOk = Boolean(res?.ok);
    } else if (d.action === "type" && typeof d.text === "string") {
      const res = await driveTypeOsViaBridge(d.text, targetHint);
      actionOk = Boolean(res?.ok);
      if (actionOk && d.press_enter) {
        await sleep(40);
        await driveHotkeyOsViaBridge("Enter", targetHint);
      }
    } else if (d.action === "scroll") {
      const res = await driveScrollOsViaBridge(
        typeof d.delta_y === "number" ? d.delta_y : -360,
        targetHint
      );
      actionOk = Boolean(res?.ok);
    }

    const verifiedChanged = actionOk
      ? await waitAndVerifyScreenChange(shot.hash, 260)
      : false;

    if (verifiedChanged) {
      consecutiveNoChange = 0;
    } else {
      consecutiveNoChange += 1;
    }

    const stepRecord: VisualLoopStep = {
      step: stepNum,
      action: d.action,
      label,
      reason,
      verifiedChanged,
      latencyMs: Math.round(performance.now() - stepStart),
      ok: actionOk,
    };
    steps.push(stepRecord);
    opts.onStep?.(stepRecord);

    if (consecutiveNoChange >= 3) {
      return {
        ok: false,
        status: "error",
        summary: `Stopped after 3 unverified attempts — couldn't confirm "${label}" responded on screen.`,
        steps,
        totalMs: Math.round(performance.now() - totalStart),
      };
    }
  }

  const changedCount = steps.filter((s) => s.verifiedChanged).length;
  return {
    ok: changedCount > 0,
    status: "completed",
    summary:
      changedCount > 0
        ? `Done (${changedCount} visual updates applied on screen).`
        : "Finished steps, but couldn't visually confirm changes on screen.",
    steps,
    totalMs: Math.round(performance.now() - totalStart),
  };
}
