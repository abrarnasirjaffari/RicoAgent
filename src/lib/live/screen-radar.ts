import { getChromeExtensionBridge } from "./extension-bridge";
import { getConfiguredGeminiApiKey } from "./gemini-decision-client";
import {
  isBlockedByHardSafetyGate,
  parseNormalizedBox2d,
  type GroundedBox2d,
} from "./live-brain";
import { readOsUiaTreeViaBridge } from "./os-bridge-client";

/**
 * Proactive Live Screen Radar (< 1 ms Pre-Indexed Button & Control Lookup)
 *
 * Whenever Rico's Floating Pill is active, Rico continuously watches the screen
 * and pre-indexes visible buttons, game Play/Start controls, inputs, links, and
 * popup dismiss buttons IN ADVANCE on every screen change:
 * - Layer 1 (< 30 ms, $0): Chrome Extension `@eN` DOM + Windows UIA `#N` controls
 * - Layer 2 (~450 ms background): Fast `gemini-3.5-flash-lite` 1-tile vision scan
 *   for `<canvas>` / WebGL / Poki / Canva / custom buttons that aren't in UIA/DOM!
 *
 * When the user says "click play" or "click start", Rico hits the pre-indexed cache
 * in < 1 ms and clicks dead-center in ~25 ms — NEVER clicking Chrome extensions/tabs
 * on top unless the user explicitly asked for a tab or extension!
 */

export interface RadarElement {
  id: string;
  label: string;
  aliases: string[];
  source: "extension_dom" | "windows_uia" | "vision_prescan";
  extRef?: string;
  uiaRef?: string;
  hwnd?: number;
  box?: GroundedBox2d;
  cxNorm: number;
  cyNorm: number;
  isTopChrome: boolean;
  controlType?: string;
}

export interface ScreenRadarSnapshot {
  hash: string;
  updatedAt: number;
  windowTitle: string;
  isBrowser: boolean;
  screenWidth: number;
  screenHeight: number;
  elements: RadarElement[];
  visionIndexed: boolean;
}

export interface RadarLookupHit {
  element: RadarElement;
  score: number;
  ageMs: number;
  hashMatched: boolean;
}

const CHROME_BROWSER_RE = /\b(chrome|msedge|edge|brave|arc|opera|vivaldi|chromium|firefox)\b/i;

/**
 * True ONLY when the user explicitly asked to interact with Chrome's top toolbar,
 * tab strip, extensions bar, bookmarks bar, address bar, or window chrome.
 */
export function isExplicitBrowserChromeQuery(target: string): boolean {
  return /\b(tab|new\s+tab|close\s+tab|extension|extensions|bookmark|bookmarks|address\s+bar|url\s+bar|omnibox|back\s+button|forward\s+button|reload|refresh|minimize|maximize|close\s+window|profile\s+icon|three\s+dots|chrome\s+menu)\b/i.test(
    target
  );
}

function isTopBrowserChromeElement(opts: {
  isBrowser: boolean;
  cyNorm: number;
  controlType?: string;
  label?: string;
}): boolean {
  if (!opts.isBrowser) return false;
  if (opts.controlType === "TabItem") return true;
  // Chrome tabs + toolbar + extensions + bookmarks sit in the top ~11.5% of the screen (y < 115 in 0..1000)
  if (opts.cyNorm < 115) return true;
  if (/\b(extensions?|bookmarks?|google\s+chrome\s+menu|customize\s+and\s+control)\b/i.test(opts.label || "")) {
    return true;
  }
  return false;
}

function normalizeQuery(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s+-]/g, " ")
    .replace(/\b(the|button|btn|icon|link|tab|click|press|tap|on|a|an)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function scoreLabelMatch(rawQuery: string, el: RadarElement): number {
  const qNorm = normalizeQuery(rawQuery);
  const qRaw = rawQuery.trim().toLowerCase();
  if (!qNorm && !qRaw) return 0;

  const candidates = [el.label, ...el.aliases]
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  let best = 0;
  for (const cand of candidates) {
    const cNorm = normalizeQuery(cand);
    if (cand === qRaw || (qNorm && cNorm === qNorm)) {
      best = Math.max(best, 100);
      continue;
    }
    // Exact word match (e.g. "play" matches "play now" or "play game", NOT "display" or "replay")
    if (qNorm.length >= 2) {
      const words = cNorm.split(" ").filter(Boolean);
      const qWords = qNorm.split(" ").filter(Boolean);
      if (qWords.length === 1 && words.includes(qWords[0])) {
        // Strongly prefer concise button labels like "Play" / "Play Now" over long page titles!
        const brevityBonus = words.length <= 2 ? 12 : words.length <= 3 ? 6 : 0;
        best = Math.max(best, 78 + brevityBonus);
        continue;
      }
      if (qWords.length >= 2 && qWords.every((w) => words.includes(w))) {
        best = Math.max(best, 85);
        continue;
      }
      if (qNorm.length >= 4 && cNorm.includes(qNorm) && cNorm.length <= qNorm.length + 18) {
        best = Math.max(best, 62);
      }
    }
  }

  // Prefer in-page DOM & vision buttons over generic UIA container labels when scores tie
  if (best > 0) {
    if (el.source === "extension_dom") best += 5;
    else if (el.source === "vision_prescan") best += 4;
  }
  return best;
}

class LiveScreenRadar {
  private latest: ScreenRadarSnapshot | null = null;
  private scanningHash: string | null = null;
  private lastVisionScanAt = 0;

  public getSnapshot(): ScreenRadarSnapshot | null {
    return this.latest;
  }

  /**
   * Synchronous `< 1 ms` lookup against the pre-indexed Live Screen Radar cache!
   * Enforces the Anti-Extension-Bar Guard so saying "click play" NEVER clicks Chrome's
   * top extension icons or tab bar!
   */
  public lookup(opts: {
    target: string;
    currentHash?: string;
    isBrowser?: boolean;
  }): RadarLookupHit | null {
    const snap = this.latest;
    if (!snap || snap.elements.length === 0) return null;

    const ageMs = Date.now() - snap.updatedAt;
    if (ageMs > 12_000) return null;

    const hashMatched = !opts.currentHash || snap.hash === opts.currentHash;
    // If the screen visibly changed and our cache is older than 1.6s, don't click stale coords!
    if (!hashMatched && ageMs > 1600) return null;

    const isBrowser = opts.isBrowser ?? snap.isBrowser;
    const allowTopChrome = isExplicitBrowserChromeQuery(opts.target);

    let bestHit: RadarLookupHit | null = null;
    for (const el of snap.elements) {
      if (isBlockedByHardSafetyGate(el.label)) continue;
      if (!allowTopChrome && isBrowser && (el.isTopChrome || el.cyNorm < 115)) {
        continue;
      }
      const score = scoreLabelMatch(opts.target, el);
      if (score >= 62 && (!bestHit || score > bestHit.score)) {
        bestHit = {
          element: el,
          score,
          ageMs,
          hashMatched,
        };
      }
    }

    return bestHit;
  }

  /**
   * Triggers a non-blocking proactive pre-scan of the current screen in the background:
   * - Updates Layer 1 (Chrome `@eN` DOM + Windows UIA `#N`) in ~30 ms ($0)
   * - Updates Layer 2 (fast vision `box_2d` button index for canvas/games/web) in ~450 ms
   * Deduplicated by `hash` so stationary screens cost $0!
   */
  public async preScan(opts: {
    hash: string;
    base64: string;
    screenWidth: number;
    screenHeight: number;
    windowTitle?: string;
    processName?: string;
  }): Promise<{ ok: boolean; cached: boolean; elementCount: number; visionIndexed: boolean }> {
    const cleanHash = opts.hash.trim();
    if (!cleanHash || !opts.base64) {
      return { ok: false, cached: false, elementCount: 0, visionIndexed: false };
    }

    if (this.latest?.hash === cleanHash && this.latest.visionIndexed) {
      return {
        ok: true,
        cached: true,
        elementCount: this.latest.elements.length,
        visionIndexed: true,
      };
    }
    if (this.scanningHash === cleanHash) {
      return {
        ok: true,
        cached: true,
        elementCount: this.latest?.elements.length ?? 0,
        visionIndexed: Boolean(this.latest?.visionIndexed),
      };
    }

    this.scanningHash = cleanHash;
    const windowTitle = opts.windowTitle || "";
    const isBrowser = CHROME_BROWSER_RE.test(`${opts.processName || ""} ${windowTitle}`);
    const sw = Math.max(1, opts.screenWidth || 1366);
    const sh = Math.max(1, opts.screenHeight || 768);

    try {
      // Layer 1 (~30 ms, $0): Chrome Extension DOM + Windows UIA in parallel!
      const extBridge = getChromeExtensionBridge();
      const [extSnap, uiaSnap] = await Promise.all([
        isBrowser && extBridge.isConnected()
          ? extBridge.snapshotDom().catch(() => null)
          : Promise.resolve(null),
        readOsUiaTreeViaBridge({ maxElements: 55 }).catch(() => null),
      ]);

      const elements: RadarElement[] = [];

      if (extSnap?.elements?.length) {
        for (const el of extSnap.elements.slice(0, 45)) {
          if (el.sensitive) continue;
          const label = (el.label || el.placeholder || "").replace(/\s+/g, " ").trim();
          if (!label) continue;
          const cxNorm = el.bounds
            ? Math.max(0, Math.min(1000, Math.round(((el.bounds.x + el.bounds.width / 2) / sw) * 1000)))
            : 500;
          const cyNorm = el.bounds
            ? Math.max(0, Math.min(1000, Math.round(((el.bounds.y + el.bounds.height / 2) / sh) * 1000)))
            : 500;
          elements.push({
            id: `ext:${el.ref}`,
            label,
            aliases: [],
            source: "extension_dom",
            extRef: el.ref,
            cxNorm,
            cyNorm,
            isTopChrome: false, // Extension DOM is strictly inside the webpage viewport!
            controlType: el.role || el.tag,
          });
        }
      }

      if (uiaSnap?.ok && uiaSnap.elements.length > 0) {
        for (const el of uiaSnap.elements.slice(0, 50)) {
          if (el.is_sensitive || el.is_offscreen || !el.is_enabled) continue;
          const label = (el.name || "").replace(/\s+/g, " ").trim();
          if (!label) continue;
          const cxNorm = Math.max(
            0,
            Math.min(1000, Math.round(((el.rect.x + el.rect.width / 2) / sw) * 1000))
          );
          const cyNorm = Math.max(
            0,
            Math.min(1000, Math.round(((el.rect.y + el.rect.height / 2) / sh) * 1000))
          );
          const topChrome = isTopBrowserChromeElement({
            isBrowser,
            cyNorm,
            controlType: el.control_type,
            label,
          });
          const box = parseNormalizedBox2d(
            [
              Math.max(0, Math.round((el.rect.y / sh) * 1000)),
              Math.max(0, Math.round((el.rect.x / sw) * 1000)),
              Math.min(1000, Math.round(((el.rect.y + el.rect.height) / sh) * 1000)),
              Math.min(1000, Math.round(((el.rect.x + el.rect.width) / sw) * 1000)),
            ],
            sw,
            sh
          );
          elements.push({
            id: `uia:${el.ref_id}`,
            label,
            aliases: [],
            source: "windows_uia",
            uiaRef: el.ref_id,
            hwnd: uiaSnap.window_hwnd,
            box: box ?? undefined,
            cxNorm,
            cyNorm,
            isTopChrome: topChrome,
            controlType: el.control_type,
          });
        }
      }

      // Immediately publish Layer 1 cache so lookups work in < 1 ms even while Layer 2 vision runs!
      this.latest = {
        hash: cleanHash,
        updatedAt: Date.now(),
        windowTitle,
        isBrowser,
        screenWidth: sw,
        screenHeight: sh,
        elements,
        visionIndexed: false,
      };

      // Layer 2 (~450 ms background): Fast 1-tile vision button pre-scan (throttled to <= 1/900 ms)
      const now = Date.now();
      const apiKey = getConfiguredGeminiApiKey();
      if (apiKey && now - this.lastVisionScanAt >= 900) {
        this.lastVisionScanAt = now;
        const visionButtons = await this.scanVisibleButtonsWithVision({
          apiKey,
          base64: opts.base64,
          screenWidth: sw,
          screenHeight: sh,
          isBrowser,
        });
        if (visionButtons.length > 0 && this.latest?.hash === cleanHash) {
          this.latest = {
            ...this.latest,
            updatedAt: Date.now(),
            elements: [...elements, ...visionButtons],
            visionIndexed: true,
          };
        } else if (this.latest?.hash === cleanHash) {
          this.latest = { ...this.latest, visionIndexed: true };
        }
      }

      return {
        ok: true,
        cached: false,
        elementCount: this.latest?.elements.length ?? 0,
        visionIndexed: Boolean(this.latest?.visionIndexed),
      };
    } finally {
      if (this.scanningHash === cleanHash) {
        this.scanningHash = null;
      }
    }
  }

  private async scanVisibleButtonsWithVision(opts: {
    apiKey: string;
    base64: string;
    screenWidth: number;
    screenHeight: number;
    isBrowser: boolean;
  }): Promise<RadarElement[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const prompt = [
        "List the top 14 most prominent clickable buttons, game controls (Play, Play Now, Start, Continue, Restart, Level 1, Fullscreen), search inputs, primary links, and popup Close/Skip/X buttons visible inside the MAIN APP OR WEBPAGE CONTENT.",
        opts.isBrowser
          ? "STRICT: IGNORE the browser's top tab bar, address bar, bookmarks bar, and Chrome extension icons (top 11% of screen, ymin < 115)!"
          : "",
        'Return STRICT JSON ONLY: {"items":[{"label":"exact visible text","aliases":["short synonym"],"box_2d":[ymin,xmin,ymax,xmax]}]}',
        "Coordinates MUST be tight integer 0..1000 bounding boxes centered on each clickable button.",
      ]
        .filter(Boolean)
        .join("\n");

      const res = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": opts.apiKey,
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
                      data: opts.base64,
                    },
                  },
                ],
              },
            ],
            generationConfig: {
              temperature: 0.05,
              maxOutputTokens: 600,
              responseMimeType: "application/json",
              mediaResolution: "MEDIA_RESOLUTION_MEDIUM",
              thinkingConfig: { thinkingLevel: "MINIMAL" },
            },
          }),
        }
      );

      if (!res.ok) return [];
      const body = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        }>;
      };
      const raw = (body.candidates?.[0]?.content?.parts ?? [])
        .filter((p) => !p.thought && typeof p.text === "string")
        .map((p) => p.text)
        .join("")
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "")
        .trim();
      if (!raw) return [];
      const parsed = JSON.parse(raw) as {
        items?: Array<{ label?: string; aliases?: string[]; box_2d?: number[] }>;
      };
      const out: RadarElement[] = [];
      for (let i = 0; i < (parsed.items ?? []).length; i++) {
        const item = parsed.items![i];
        const label = (item.label || "").trim();
        if (!label) continue;
        const box = parseNormalizedBox2d(item.box_2d, opts.screenWidth, opts.screenHeight);
        if (!box) continue;
        const topChrome = isTopBrowserChromeElement({
          isBrowser: opts.isBrowser,
          cyNorm: box.cyNorm,
          label,
        });
        out.push({
          id: `vis:${i}:${label.toLowerCase().slice(0, 20)}`,
          label,
          aliases: Array.isArray(item.aliases)
            ? item.aliases.map((a) => String(a || "").trim()).filter(Boolean)
            : [],
          source: "vision_prescan",
          box,
          cxNorm: box.cxNorm,
          cyNorm: box.cyNorm,
          isTopChrome: topChrome,
        });
      }
      return out;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
}

const RADAR_VERSION = 2;
const globalForRadar = globalThis as unknown as {
  __ricoLiveScreenRadar?: LiveScreenRadar;
  __ricoLiveScreenRadarVersion?: number;
};

export function getLiveScreenRadar(): LiveScreenRadar {
  if (
    !globalForRadar.__ricoLiveScreenRadar ||
    globalForRadar.__ricoLiveScreenRadarVersion !== RADAR_VERSION
  ) {
    globalForRadar.__ricoLiveScreenRadar = new LiveScreenRadar();
    globalForRadar.__ricoLiveScreenRadarVersion = RADAR_VERSION;
  }
  return globalForRadar.__ricoLiveScreenRadar;
}
