import { createHash } from "node:crypto";
import type { Page } from "playwright";
import type { SemanticElementNode } from "@/lib/browser/types";
import { getConfiguredGeminiApiKey } from "./gemini-decision-client";
import type { VisionFrame, VisualCoordinateTarget } from "./types";

const SOM_CONTAINER_ID = "__rico_som_eyes_overlay__";

export interface CaptureEyesOptions {
  /** Inject Set-of-Mark @eN badges on elements before taking the screenshot. */
  annotateSetOfMark?: boolean;
  elements?: SemanticElementNode[];
  quality?: number;
}

/**
 * Checks whether the current page relies heavily on a <canvas> workspace
 * (e.g. Canva design editor, Figma, Miro, WebGL charts) where Eyes +
 * coordinate grounding should automatically kick in alongside @eN DOM.
 */
export async function detectProminentCanvas(page: Page): Promise<boolean> {
  try {
    return await page.evaluate(() => {
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      const viewportArea = vw * vh;
      const canvases = Array.from(document.querySelectorAll("canvas"));
      for (const c of canvases) {
        const rect = c.getBoundingClientRect();
        const area = Math.max(0, rect.width) * Math.max(0, rect.height);
        if (area / viewportArea >= 0.22 && rect.width >= 300 && rect.height >= 200) {
          return true;
        }
      }
      return false;
    });
  } catch {
    return false;
  }
}

/**
 * Captures the agent's Eyes frame (JPEG viewport screenshot + SHA-256 diff hash),
 * optionally painting crisp Set-of-Mark @eN badges for multimodal Decision 2 / vision grounding.
 */
export async function captureEyesFrame(
  page: Page,
  opts: CaptureEyesOptions = {}
): Promise<VisionFrame> {
  const viewport = page.viewportSize() ?? { width: 1280, height: 760 };
  const annotate = Boolean(opts.annotateSetOfMark && opts.elements?.length);
  const quality = opts.quality ?? 66;

  if (annotate && opts.elements) {
    const visibleBoxes = opts.elements
      .filter(
        (el) =>
          !el.isSensitive &&
          el.rect.width >= 6 &&
          el.rect.height >= 6 &&
          el.rect.x >= -10 &&
          el.rect.y >= -10 &&
          el.rect.x < viewport.width &&
          el.rect.y < viewport.height
      )
      .slice(0, 65)
      .map((el) => ({
        ref: el.ref,
        x: el.rect.x,
        y: el.rect.y,
        w: el.rect.width,
        h: el.rect.height,
      }));

    await page
      .evaluate(
        ({
          id,
          boxes,
        }: {
          id: string;
          boxes: Array<{ ref: string; x: number; y: number; w: number; h: number }>;
        }) => {
          const existing = document.getElementById(id);
          if (existing) existing.remove();

          const root = document.createElement("div");
          root.id = id;
          root.style.position = "fixed";
          root.style.inset = "0";
          root.style.pointerEvents = "none";
          root.style.zIndex = "2147483647";

          for (const b of boxes) {
            const box = document.createElement("div");
            box.style.position = "fixed";
            box.style.left = `${Math.max(0, b.x)}px`;
            box.style.top = `${Math.max(0, b.y)}px`;
            box.style.width = `${Math.max(8, b.w)}px`;
            box.style.height = `${Math.max(8, b.h)}px`;
            box.style.border = "1.5px solid #0082FB";
            box.style.borderRadius = "4px";
            box.style.boxSizing = "border-box";

            const tag = document.createElement("span");
            tag.textContent = b.ref;
            tag.style.position = "absolute";
            tag.style.left = "-1px";
            tag.style.top = "-14px";
            tag.style.background = "#0082FB";
            tag.style.color = "#FFFFFF";
            tag.style.fontFamily = "ui-monospace, monospace";
            tag.style.fontSize = "10px";
            tag.style.fontWeight = "700";
            tag.style.lineHeight = "1";
            tag.style.padding = "2px 4px";
            tag.style.borderRadius = "3px";
            tag.style.whiteSpace = "nowrap";

            box.appendChild(tag);
            root.appendChild(box);
          }

          document.documentElement.appendChild(root);
        },
        { id: SOM_CONTAINER_ID, boxes: visibleBoxes }
      )
      .catch(() => {});
  }

  let buffer: Buffer;
  try {
    buffer = await page.screenshot({
      type: "jpeg",
      quality,
      animations: "disabled",
    });
  } finally {
    if (annotate) {
      await page
        .evaluate((id: string) => {
          document.getElementById(id)?.remove();
        }, SOM_CONTAINER_ID)
        .catch(() => {});
    }
  }

  const hasProminentCanvas = await detectProminentCanvas(page);
  const base64 = buffer.toString("base64");
  const hash = createHash("sha256").update(buffer).digest("hex").slice(0, 16);

  return {
    base64,
    mimeType: "image/jpeg",
    width: viewport.width,
    height: viewport.height,
    byteSize: buffer.byteLength,
    hash,
    annotated: annotate,
    hasProminentCanvas,
    capturedAt: Date.now(),
  };
}

/**
 * Vision coordinate grounding fallback for `<canvas>` workspaces (Canva, Figma, Miro)
 * or unlabelled icon buttons when DOM `@eN` resolution isn't sufficient.
 * Uses Gemini multimodal vision to return normalized [0..1000] coordinates.
 */
export async function locateVisualTargetWithGemini(opts: {
  frameBase64: string;
  goal: string;
  pageTitle: string;
  pageUrl: string;
  viewport: { width: number; height: number };
  apiKey?: string;
}): Promise<VisualCoordinateTarget | null> {
  const apiKey = getConfiguredGeminiApiKey(opts.apiKey);
  if (!apiKey) return null;

  const start = performance.now();
  const prompt = [
    "You are Rico's visual grounding Eyes for browser automation (including Canva, Figma, and custom web UIs).",
    `Goal: ${opts.goal}`,
    `Page: "${opts.pageTitle}" (${opts.pageUrl})`,
    "Locate the single best UI target on this screenshot to advance the goal.",
    'Return strict JSON only: {"x": 0..1000, "y": 0..1000, "action": "click"|"double_click"|"type", "text": optional string, "label": short description, "confidence": 0..1}.',
    "x and y MUST be normalized integers from 0 to 1000 relative to the screenshot width and height.",
  ].join("\n");

  const candidates: Array<{ model: string; thinkingLevel: "LOW" | "MINIMAL" }> = [
    { model: "gemini-4-hydrogen", thinkingLevel: "LOW" },
    { model: "gemini-3.5-flash-lite", thinkingLevel: "MINIMAL" },
  ];

  for (const candidate of candidates) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${candidate.model}:generateContent`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);

    try {
      const res = await fetch(endpoint, {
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
                { text: prompt },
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
            temperature: 0.1,
            maxOutputTokens: 1024,
            responseMimeType: "application/json",
            thinkingConfig: { thinkingLevel: candidate.thinkingLevel },
          },
        }),
      });

      if (!res.ok) continue;
      const data = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        }>;
      };
      const parts = data.candidates?.[0]?.content?.parts ?? [];
      const rawText = parts
        .filter((p) => !p.thought && typeof p.text === "string")
        .map((p) => p.text)
        .join("")
        .trim();
      if (!rawText) continue;

      const parsed = JSON.parse(rawText) as {
        x?: number;
        y?: number;
        action?: "click" | "double_click" | "type";
        text?: string;
        label?: string;
        confidence?: number;
      };

      if (typeof parsed.x !== "number" || typeof parsed.y !== "number") {
        continue;
      }

      const clampedX = Math.max(0, Math.min(1000, parsed.x));
      const clampedY = Math.max(0, Math.min(1000, parsed.y));

      return {
        x: Math.round((clampedX / 1000) * opts.viewport.width),
        y: Math.round((clampedY / 1000) * opts.viewport.height),
        action:
          parsed.action === "double_click" || parsed.action === "type"
            ? parsed.action
            : "click",
        text: typeof parsed.text === "string" ? parsed.text : undefined,
        label: parsed.label?.trim() || "Visual target",
        confidence:
          typeof parsed.confidence === "number"
            ? Math.max(0, Math.min(1, parsed.confidence))
            : 0.75,
        latencyMs: Math.round(performance.now() - start),
        provider: candidate.model,
      };
    } catch {
      continue;
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}
