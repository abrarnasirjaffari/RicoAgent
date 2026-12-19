import { getChromeExtensionBridge } from "./extension-bridge";
import {
  isBlockedByHardSafetyGate,
  type GroundedBox2d,
} from "./live-brain";

/**
 * Lightweight Live Screen Radar (Task 9 Phase 3):
 * Layer 2 background `gemini-3.5-flash-lite` vision scanning and blind Chrome UIA
 * polling are DISABLED — Gemini Helium native `computer_use` sees razor-sharp
 * 1440px–1600px 4:4:4 desktop frames directly without fuzzy cached misclicks.
 * Layer 1 retains optional $0 Chrome Extension `@eN` DOM snapshotting only when paired.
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
   * Lightweight Layer 1 pre-scan ($0 Chrome Extension DOM only when paired).
   * Layer 2 background `gemini-3.5-flash-lite` vision scanning & blind Windows UIA
   * polling are disabled (Task 9 Phase 3).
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
    if (!cleanHash) {
      return { ok: false, cached: false, elementCount: 0, visionIndexed: false };
    }

    if (this.latest?.hash === cleanHash) {
      return {
        ok: true,
        cached: true,
        elementCount: this.latest.elements.length,
        visionIndexed: false,
      };
    }

    const windowTitle = opts.windowTitle || "";
    const isBrowser = CHROME_BROWSER_RE.test(`${opts.processName || ""} ${windowTitle}`);
    const sw = Math.max(1, opts.screenWidth || 1366);
    const sh = Math.max(1, opts.screenHeight || 768);
    const elements: RadarElement[] = [];

    const extBridge = getChromeExtensionBridge();
    if (isBrowser && extBridge.isConnected()) {
      const extSnap = await extBridge.snapshotDom().catch(() => null);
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
            isTopChrome: false,
            controlType: el.role || el.tag,
          });
        }
      }
    }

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

    return {
      ok: true,
      cached: false,
      elementCount: elements.length,
      visionIndexed: false,
    };
  }
}

const RADAR_VERSION = 3;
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
