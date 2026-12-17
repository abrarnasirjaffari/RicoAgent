import { createHash } from "node:crypto";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { SemanticDomSnapshot } from "@rico/protocol";
import {
  captureSemanticSnapshot,
  executeSemanticAction,
} from "@/lib/browser/semantic-snapshot";
import type {
  HelpTheAgentWallState,
  SemanticElementNode,
  SemanticSnapshotResult,
} from "@/lib/browser/types";
import { captureEyesFrame, locateVisualTargetWithGemini } from "./eyes";
import { getChromeExtensionBridge } from "./extension-bridge";
import { decideNextBrowserStep } from "./fast-hands-driver";
import { getConfiguredGeminiApiKey } from "./gemini-decision-client";
import {
  driveHotkeyOsViaBridge,
  listOsWindowsViaBridge,
} from "./os-bridge-client";
import type {
  BrowserSpeedMode,
  BrowserTargetMode,
  DecisionModelId,
  EyesMode,
  FastHandsStepDecision,
  LiveControlSessionSnapshot,
  LiveCursorState,
  LivePendingApproval,
  LiveSessionStatus,
  LiveStepRecord,
  VisionFrame,
} from "./types";

const VIEWPORT = { width: 1280, height: 760 };
const DEFAULT_START_URL = "https://example.com";

/**
 * Launches Chromium via Playwright bundled binary first, then gracefully
 * falls back to system Google Chrome or Microsoft Edge so Live Control
 * works out-of-the-box on Windows & Linux without extra browser downloads.
 */
export async function launchLiveChromium(headless: boolean): Promise<Browser> {
  const args = [
    "--disable-blink-features=AutomationControlled",
    "--no-sandbox",
  ];

  const attempts: Array<{ channel?: "chrome" | "msedge"; label: string }> = [
    { channel: "chrome", label: "system-chrome" },
    { label: "bundled-chromium" },
    { channel: "msedge", label: "system-edge" },
  ];

  let lastError: unknown;
  for (const attempt of attempts) {
    try {
      return await chromium.launch({
        headless,
        channel: attempt.channel,
        args,
      });
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("No Chromium/Chrome/Edge browser executable found.");
}

function nowLabel(): string {
  return new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function normalizeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return DEFAULT_START_URL;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^data:text\/html/i.test(trimmed)) return trimmed;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return `https://duckduckgo.com/?q=${encodeURIComponent(trimmed)}`;
}

function convertExtensionSnapshot(
  extSnap: SemanticDomSnapshot,
  generation: number
): SemanticSnapshotResult {
  const elements: SemanticElementNode[] = extSnap.elements.map((el) => ({
    ref: el.ref,
    generation,
    role: el.role,
    name: el.label,
    tagName: el.tag,
    inputType: el.inputType,
    placeholder: el.placeholder,
    isSensitive: el.sensitive || undefined,
    rect: el.bounds,
  }));

  return {
    tabId: `chrome-${extSnap.tabId}`,
    url: extSnap.url,
    title: extSnap.title,
    generation,
    capturedAt: extSnap.capturedAt,
    elements,
    treeText: `[page] "${extSnap.title}" (${extSnap.url}) · elements=${elements.length}`,
    wall: null,
    groundedPrices: [],
  };
}

class LiveControlSessionManager {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;

  private sessionId: string | null = null;
  private status: LiveSessionStatus = "idle";
  private url = DEFAULT_START_URL;
  private title = "Ready for Live Control";
  private goal = "";
  private speedMode: BrowserSpeedMode = "turbo";
  private eyesMode: EyesMode = "auto";
  /** Default to VISIBLE real browser window when using Playwright fallback so user always sees Canva/sites! */
  private headed = true;
  private browserTarget: BrowserTargetMode = "auto";
  private memoryMd = "";

  private generation = 1;
  private nextRefCounter = { value: 1 };
  private lastSnapshot: SemanticSnapshotResult | null = null;
  private frameBase64: string | null = null;
  private frameUpdatedAt: number | null = null;
  private hasProminentCanvas = false;
  private activeViewport = VIEWPORT;
  private cursor: LiveCursorState | null = null;
  private wall: HelpTheAgentWallState | null = null;
  private pendingApproval: LivePendingApproval | null = null;
  private pendingDecision: FastHandsStepDecision | null = null;
  private steps: LiveStepRecord[] = [];
  private recentActionStrings: string[] = [];
  private lastMessage =
    "Ready. Connect the Rico Chrome Extension to drive your own Chrome, or run any task to open a visible Chrome window.";
  private error: string | null = null;

  private activeDecisionModel: DecisionModelId = "offline-heuristic";
  private totalInputTokens = 0;
  private totalCostUsd = 0;
  private eyesFramesSent = 0;
  private lastScrollDeltaY: number | null = null;
  private lastScrollAt: number | null = null;
  private abortRequested = false;
  private runInProgress = false;
  private bridgeInitialized = false;

  private ensureBridgeWired(): void {
    const bridge = getChromeExtensionBridge();
    if (!this.bridgeInitialized) {
      this.bridgeInitialized = true;
      bridge.onUserTakeover = (_tabId, trigger) => {
        this.abortRequested = true;
        this.status = "paused_takeover";
        this.lastMessage = `Instant takeover (${trigger}) in your Chrome — click Hand Back when ready.`;
      };
      bridge.onHandBack = () => {
        this.abortRequested = false;
        this.status = "idle";
        this.lastMessage = "Control handed back to Rico in your Chrome.";
      };
      bridge.onEmergencyKill = (trigger) => {
        this.emergencyStop(`Emergency stop (${trigger}) from your Chrome.`);
      };
    }
    void bridge.ensureStarted();
  }

  private shouldUseYourChrome(): boolean {
    this.ensureBridgeWired();
    const bridge = getChromeExtensionBridge();
    if (this.browserTarget === "rico-window") return false;
    return bridge.isConnected();
  }

  private getCurrentStatus(): LiveSessionStatus {
    return this.status;
  }

  public getSnapshot(): LiveControlSessionSnapshot {
    this.ensureBridgeWired();
    const bridge = getChromeExtensionBridge();
    const bridgeStatus = bridge.getStatus();
    const usingYourChrome = this.shouldUseYourChrome();

    const totalSteps = this.steps.length;
    const avgDecisionMs =
      totalSteps > 0
        ? Math.round(
            this.steps.reduce((acc, s) => acc + s.latencyMs, 0) / totalSteps
          )
        : 0;
    const avgStepMs =
      totalSteps > 0
        ? Math.round(
            this.steps.reduce((acc, s) => acc + s.latencyMs + s.execMs, 0) /
              totalSteps
          )
        : 0;
    const clicksPerSec =
      avgStepMs > 0 ? Number((1000 / avgStepMs).toFixed(2)) : 0;

    return {
      sessionId: this.sessionId,
      status: this.status,
      url: this.url,
      title: this.title,
      goal: this.goal,
      speedMode: this.speedMode,
      eyesMode: this.eyesMode,
      headed: this.headed,
      browserTarget: this.browserTarget,
      activeBrowserEngine: usingYourChrome ? "your-chrome" : "rico-window",
      extensionConnected: bridgeStatus.connected,
      extensionWsUrl: bridgeStatus.wsUrl,
      hasGeminiApiKey: Boolean(getConfiguredGeminiApiKey()),
      activeDecisionModel: getConfiguredGeminiApiKey()
        ? this.activeDecisionModel === "offline-heuristic"
          ? "gemini-decision-2"
          : this.activeDecisionModel
        : "offline-heuristic",
      hasProminentCanvas: this.hasProminentCanvas,
      elementCount: this.lastSnapshot?.elements.length ?? 0,
      viewport: this.activeViewport,
      frameBase64: this.frameBase64,
      frameUpdatedAt: this.frameUpdatedAt,
      cursor: this.cursor,
      wall: this.wall,
      pendingApproval: this.pendingApproval,
      steps: this.steps.slice(-30),
      lastMessage: this.lastMessage,
      error: this.error,
      metrics: {
        totalSteps,
        avgDecisionMs,
        avgStepMs,
        clicksPerSec,
        totalInputTokens: this.totalInputTokens,
        totalCostUsd: Number(this.totalCostUsd.toFixed(6)),
        eyesFramesSent: this.eyesFramesSent,
      },
    };
  }

  private async ensurePage(opts?: { headed?: boolean }): Promise<Page> {
    const wantsHeaded = opts?.headed ?? this.headed;
    if (this.page && !this.page.isClosed() && this.headed === wantsHeaded) {
      return this.page;
    }

    await this.closeBrowserOnly();
    this.headed = wantsHeaded;
    this.status = "starting";
    this.error = null;

    this.browser = await launchLiveChromium(!this.headed);
    this.context = await this.browser.newContext({
      viewport: VIEWPORT,
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
    });

    this.page = await this.context.newPage();
    this.page.setDefaultTimeout(10000);
    this.page.on("framenavigated", (frame) => {
      if (frame === this.page?.mainFrame()) {
        this.generation += 1;
        this.url = frame.url() || this.url;
      }
    });

    this.sessionId = `live-${Date.now()}`;
    return this.page;
  }

  private async refreshEyesAndDom(annotateSetOfMark = false): Promise<{
    snapshot: SemanticSnapshotResult;
    frame: VisionFrame | null;
  }> {
    // Path A: User's REAL Chrome via Rico Extension WebSocket Bridge
    if (this.shouldUseYourChrome()) {
      const bridge = getChromeExtensionBridge();
      const [extSnap, shot] = await Promise.all([
        bridge.snapshotDom(),
        bridge.captureTabScreenshot(),
      ]);
      const snapshot = convertExtensionSnapshot(extSnap, this.generation);
      const vp = extSnap.viewport ?? VIEWPORT;
      this.activeViewport = vp;

      let frame: VisionFrame | null = null;
      if (shot?.base64) {
        const buf = Buffer.from(shot.base64, "base64");
        frame = {
          base64: shot.base64,
          mimeType: "image/jpeg",
          width: vp.width,
          height: vp.height,
          byteSize: buf.byteLength,
          hash: createHash("sha256").update(buf).digest("hex").slice(0, 16),
          annotated: false,
          hasProminentCanvas: Boolean(extSnap.hasProminentCanvas),
          capturedAt: Date.now(),
        };
      }

      this.lastSnapshot = snapshot;
      this.url = snapshot.url;
      this.title = snapshot.title;
      this.wall = null;
      this.frameBase64 = frame?.base64 ?? this.frameBase64;
      this.frameUpdatedAt = frame?.capturedAt ?? Date.now();
      this.hasProminentCanvas = Boolean(extSnap.hasProminentCanvas);
      this.sessionId = this.sessionId || `chrome-ext-${Date.now()}`;

      return { snapshot, frame };
    }

    // Path B: Visible Playwright Chrome/Edge window
    const page = await this.ensurePage();
    this.activeViewport = VIEWPORT;
    const snapshot = await captureSemanticSnapshot(page, {
      tabId: this.sessionId || "live-1",
      generation: this.generation,
      nextRefCounter: this.nextRefCounter,
      maxNodes: 110,
    });
    const frame = await captureEyesFrame(page, {
      annotateSetOfMark,
      elements: snapshot.elements,
      quality: 66,
    });

    this.lastSnapshot = snapshot;
    this.url = snapshot.url;
    this.title = snapshot.title;
    this.wall = snapshot.wall;
    this.frameBase64 = frame.base64;
    this.frameUpdatedAt = frame.capturedAt;
    this.hasProminentCanvas = frame.hasProminentCanvas;

    return { snapshot, frame };
  }

  public async startSession(opts?: {
    url?: string;
    speedMode?: BrowserSpeedMode;
    eyesMode?: EyesMode;
    headed?: boolean;
    browserTarget?: BrowserTargetMode;
    memoryMd?: string;
  }): Promise<LiveControlSessionSnapshot> {
    this.ensureBridgeWired();
    if (opts?.speedMode) this.speedMode = opts.speedMode;
    if (opts?.eyesMode) this.eyesMode = opts.eyesMode;
    if (opts?.browserTarget) this.browserTarget = opts.browserTarget;
    if (opts?.memoryMd !== undefined) this.memoryMd = opts.memoryMd;

    this.abortRequested = false;
    this.pendingApproval = null;
    this.pendingDecision = null;
    this.error = null;

    const wantsUrl = opts?.url ? normalizeUrl(opts.url) : null;

    if (this.shouldUseYourChrome()) {
      const bridge = getChromeExtensionBridge();
      bridge.setControlState("driving");
      if (wantsUrl && !wantsUrl.startsWith("data:text/html")) {
        await bridge.openTab(wantsUrl, false);
      }
      await this.refreshEyesAndDom(false);
      this.status = "idle";
      this.lastMessage = `Connected to YOUR Chrome · ${this.title || this.url} (${this.lastSnapshot?.elements.length ?? 0} @eN targets).`;
      return this.getSnapshot();
    }

    const targetUrl = wantsUrl || normalizeUrl(this.url || DEFAULT_START_URL);
    const page = await this.ensurePage({ headed: opts?.headed ?? this.headed });
    await page.bringToFront().catch(() => {});
    await page
      .goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 15000 })
      .catch(() => {});
    await new Promise((r) => setTimeout(r, 200));
    await this.refreshEyesAndDom(false);

    this.status = "idle";
    this.lastMessage = `Visible Chrome window ready on ${this.title || this.url} (${this.lastSnapshot?.elements.length ?? 0} @eN targets).`;
    return this.getSnapshot();
  }

  public async navigate(rawUrl: string): Promise<LiveControlSessionSnapshot> {
    const targetUrl = normalizeUrl(rawUrl);
    this.abortRequested = false;
    this.pendingApproval = null;
    this.pendingDecision = null;
    this.error = null;

    if (this.shouldUseYourChrome()) {
      const bridge = getChromeExtensionBridge();
      bridge.setControlState("driving");
      await bridge.openTab(targetUrl, false);
      await new Promise((r) => setTimeout(r, 220));
      await this.refreshEyesAndDom(false);
      this.status = "idle";
      this.lastMessage = `Opened ${this.title || targetUrl} in YOUR Chrome.`;
      return this.getSnapshot();
    }

    const page = await this.ensurePage();
    await page.bringToFront().catch(() => {});
    await page
      .goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 15000 })
      .catch(() => {});
    await new Promise((r) => setTimeout(r, 200));
    await this.refreshEyesAndDom(false);

    this.status = "idle";
    this.lastMessage = `Opened ${this.title || this.url}`;
    return this.getSnapshot();
  }

  public setOptions(opts: {
    speedMode?: BrowserSpeedMode;
    eyesMode?: EyesMode;
    headed?: boolean;
    browserTarget?: BrowserTargetMode;
    memoryMd?: string;
  }): LiveControlSessionSnapshot {
    if (opts.speedMode) this.speedMode = opts.speedMode;
    if (opts.eyesMode) this.eyesMode = opts.eyesMode;
    if (typeof opts.headed === "boolean") this.headed = opts.headed;
    if (opts.browserTarget) this.browserTarget = opts.browserTarget;
    if (opts.memoryMd !== undefined) this.memoryMd = opts.memoryMd;
    return this.getSnapshot();
  }

  private async waitSmartSettle(page: Page): Promise<void> {
    const minDelay = this.speedMode === "turbo" ? 30 : 240;
    await page
      .evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          })
      )
      .catch(() => {});
    await new Promise((r) => setTimeout(r, minDelay));
  }

  private async executeInYourChrome(
    decision: FastHandsStepDecision
  ): Promise<{ summary: string; execMs: number }> {
    const execStart = performance.now();
    const bridge = getChromeExtensionBridge();
    bridge.setControlState("driving");
    const settleMs = this.speedMode === "turbo" ? 60 : 260;

    if (decision.operation === "batch_fill_memory" && decision.batchFills?.length) {
      const res = await bridge.act({
        action: "batch_fill",
        batchFills: decision.batchFills.map((f) => ({
          elementRef: f.ref,
          text: f.value,
        })),
      });
      await new Promise((r) => setTimeout(r, settleMs));
      return {
        summary:
          res.summary ||
          `Batch-filled ${decision.batchFills.length} fields in your Chrome`,
        execMs: Math.round(performance.now() - execStart),
      };
    }

    if (decision.operation === "navigate" && decision.navigateUrl) {
      const targetUrl = normalizeUrl(decision.navigateUrl);
      const opened = await bridge.openTab(targetUrl, false);
      return {
        summary: `Opened ${opened.title || targetUrl} in your Chrome`,
        execMs: Math.round(performance.now() - execStart),
      };
    }

    if (
      (decision.operation === "click" ||
        decision.operation === "double_click" ||
        decision.operation === "right_click" ||
        decision.operation === "hover") &&
      decision.targetRef
    ) {
      await bridge.act({
        action: decision.operation,
        elementRef: decision.targetRef,
      });
      await new Promise((r) => setTimeout(r, settleMs));
      return {
        summary: `${decision.operation} ${decision.targetRef} in your Chrome`,
        execMs: Math.round(performance.now() - execStart),
      };
    }

    if (
      (decision.operation === "type" || decision.operation === "fill_memory") &&
      decision.textToType
    ) {
      await bridge.act({
        action: "type",
        elementRef: decision.targetRef,
        text: decision.textToType,
      });
      if (decision.targetElement?.role === "searchbox") {
        await bridge.act({ action: "press", key: "Enter" });
      }
      await new Promise((r) => setTimeout(r, settleMs));
      return {
        summary: `Typed "${decision.textToType.slice(0, 36)}" in your Chrome`,
        execMs: Math.round(performance.now() - execStart),
      };
    }

    if (decision.operation === "scroll_down" || decision.operation === "scroll_up") {
      const deltaY =
        typeof decision.scrollDeltaY === "number"
          ? decision.scrollDeltaY
          : decision.operation === "scroll_down"
            ? 520
            : -520;
      this.lastScrollDeltaY = deltaY;
      this.lastScrollAt = Date.now();
      await bridge.act({ action: "scroll", deltaY });
      await new Promise((r) => setTimeout(r, settleMs));
      return {
        summary: `Scrolled ${deltaY >= 0 ? "down" : "up"} ${Math.abs(deltaY)}px in your Chrome`,
        execMs: Math.round(performance.now() - execStart),
      };
    }

    if (decision.operation === "press" && decision.keyCombo) {
      await bridge.act({ action: "press", key: decision.keyCombo });
      await new Promise((r) => setTimeout(r, settleMs));
      return {
        summary: `Pressed ${decision.keyCombo} in your Chrome`,
        execMs: Math.round(performance.now() - execStart),
      };
    }

    if (
      decision.operation === "go_back" ||
      decision.operation === "go_forward" ||
      decision.operation === "reload"
    ) {
      await bridge.act({ action: decision.operation });
      await new Promise((r) => setTimeout(r, 200));
      return {
        summary: `${decision.operation.replace("_", " ")} in your Chrome`,
        execMs: Math.round(performance.now() - execStart),
      };
    }

    if (decision.operation === "escalate_vision" && this.frameBase64) {
      const visualTarget = await locateVisualTargetWithGemini({
        frameBase64: this.frameBase64,
        goal: this.goal,
        pageTitle: this.title,
        pageUrl: this.url,
        viewport: this.activeViewport,
      });
      if (visualTarget) {
        await bridge.act({
          action: "click_coords",
          x: visualTarget.x,
          y: visualTarget.y,
        });
        await new Promise((r) => setTimeout(r, settleMs));
        return {
          summary: `Eyes clicked (${visualTarget.x}, ${visualTarget.y}) — ${visualTarget.label} in your Chrome`,
          execMs: Math.round(performance.now() - execStart),
        };
      }
    }

    return {
      summary: decision.reason,
      execMs: Math.round(performance.now() - execStart),
    };
  }

  private async executeDecisionAction(
    decision: FastHandsStepDecision
  ): Promise<{ summary: string; execMs: number }> {
    if (this.shouldUseYourChrome()) {
      return await this.executeInYourChrome(decision);
    }

    const page = await this.ensurePage();
    await page.bringToFront().catch(() => {});
    const execStart = performance.now();

    if (decision.operation === "batch_fill_memory" && decision.batchFills?.length) {
      const filledNames: string[] = [];
      for (const item of decision.batchFills) {
        try {
          await executeSemanticAction(
            page,
            {
              action: "fill",
              ref: item.ref,
              value: item.value,
              generation: this.generation,
            },
            {
              tabId: this.sessionId || "live-1",
              getGeneration: () => this.generation,
              nextRefCounter: this.nextRefCounter,
              onCursorMove: async (x, y, action, label) => {
                this.cursor = { x, y, action, label, timestamp: Date.now() };
              },
            }
          );
          filledNames.push(`${item.field} (${item.ref})`);
        } catch {
          // continue
        }
      }
      await this.waitSmartSettle(page);
      return {
        summary: `Batch-filled ${filledNames.length} fields in 1 pass: ${filledNames.join(", ")}`,
        execMs: Math.round(performance.now() - execStart),
      };
    }

    if (
      (decision.operation === "click" ||
        decision.operation === "double_click" ||
        decision.operation === "right_click" ||
        decision.operation === "hover") &&
      decision.targetRef
    ) {
      if (decision.operation === "click") {
        const res = await executeSemanticAction(
          page,
          {
            action: "click",
            ref: decision.targetRef,
            generation: this.generation,
          },
          {
            tabId: this.sessionId || "live-1",
            getGeneration: () => this.generation,
            nextRefCounter: this.nextRefCounter,
            onCursorMove: async (x, y, action, label) => {
              this.cursor = { x, y, action, label, timestamp: Date.now() };
            },
          }
        );
        await this.waitSmartSettle(page);
        return {
          summary: res.summary,
          execMs: Math.round(performance.now() - execStart),
        };
      }

      const bareRef = decision.targetRef.replace(/^@/, "");
      const locator = page
        .locator(`[data-rico-ref="${bareRef}"][data-rico-gen="${this.generation}"]`)
        .first();
      await locator.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
      const box = await locator.boundingBox().catch(() => null);
      if (box) {
        this.cursor = {
          x: Math.round(box.x + box.width / 2),
          y: Math.round(box.y + box.height / 2),
          action: decision.operation === "hover" ? "move" : "click",
          label: `${decision.operation} ${decision.targetRef}`,
          timestamp: Date.now(),
        };
      }
      if (decision.operation === "double_click") {
        await locator.dblclick({ timeout: 4000 });
      } else if (decision.operation === "right_click") {
        await locator.click({ button: "right", timeout: 4000 });
      } else {
        await locator.hover({ timeout: 4000 });
      }
      await this.waitSmartSettle(page);
      return {
        summary: `${decision.operation.replace("_", " ")} on ${decision.targetRef}${
          decision.targetElement?.name ? ` ("${decision.targetElement.name.slice(0, 36)}")` : ""
        }`,
        execMs: Math.round(performance.now() - execStart),
      };
    }

    if (decision.operation === "drag" && decision.dragCoords) {
      const { x1, y1, x2, y2 } = decision.dragCoords;
      this.cursor = { x: x1, y: y1, action: "move", label: "Dragging", timestamp: Date.now() };
      await page.mouse.move(x1, y1);
      await page.mouse.down();
      await page.mouse.move(x2, y2, { steps: 12 });
      await page.mouse.up();
      this.cursor = { x: x2, y: y2, action: "click", label: `Dropped (${x2}, ${y2})`, timestamp: Date.now() };
      await this.waitSmartSettle(page);
      return {
        summary: `Dragged from (${x1}, ${y1}) to (${x2}, ${y2})`,
        execMs: Math.round(performance.now() - execStart),
      };
    }

    if (
      (decision.operation === "type" || decision.operation === "fill_memory") &&
      decision.textToType
    ) {
      if (decision.targetRef) {
        const res = await executeSemanticAction(
          page,
          {
            action: "fill",
            ref: decision.targetRef,
            value: decision.textToType,
            generation: this.generation,
          },
          {
            tabId: this.sessionId || "live-1",
            getGeneration: () => this.generation,
            nextRefCounter: this.nextRefCounter,
            onCursorMove: async (x, y, action, label) => {
              this.cursor = { x, y, action, label, timestamp: Date.now() };
            },
          }
        );

        if (decision.targetElement?.role === "searchbox") {
          await page.keyboard.press("Enter").catch(() => {});
        }
        await this.waitSmartSettle(page);
        return {
          summary: res.summary,
          execMs: Math.round(performance.now() - execStart),
        };
      }

      await page.keyboard.type(decision.textToType, { delay: 10 });
      await this.waitSmartSettle(page);
      return {
        summary: `Typed "${decision.textToType.slice(0, 40)}"`,
        execMs: Math.round(performance.now() - execStart),
      };
    }

    if (decision.operation === "press" && decision.keyCombo) {
      await page.keyboard.press(decision.keyCombo);
      await this.waitSmartSettle(page);
      return {
        summary: `Pressed ${decision.keyCombo}`,
        execMs: Math.round(performance.now() - execStart),
      };
    }

    if (decision.operation === "scroll_down" || decision.operation === "scroll_up") {
      const delta =
        typeof decision.scrollDeltaY === "number"
          ? decision.scrollDeltaY
          : decision.operation === "scroll_down"
            ? 520
            : -520;
      this.lastScrollDeltaY = delta;
      this.lastScrollAt = Date.now();
      await page.mouse.wheel(0, delta);
      this.cursor = {
        x: Math.round(VIEWPORT.width / 2),
        y: Math.round(VIEWPORT.height / 2),
        action: "scroll",
        label: delta >= 0 ? `Scroll down ${Math.abs(delta)}px` : `Scroll up ${Math.abs(delta)}px`,
        timestamp: Date.now(),
      };
      await this.waitSmartSettle(page);
      return {
        summary: `Scrolled ${delta >= 0 ? "down" : "up"} ${Math.abs(delta)}px`,
        execMs: Math.round(performance.now() - execStart),
      };
    }

    if (decision.operation === "go_back") {
      await page.goBack({ waitUntil: "domcontentloaded", timeout: 8000 }).catch(() => {});
      await this.waitSmartSettle(page);
      return { summary: "Navigated back", execMs: Math.round(performance.now() - execStart) };
    }

    if (decision.operation === "go_forward") {
      await page.goForward({ waitUntil: "domcontentloaded", timeout: 8000 }).catch(() => {});
      await this.waitSmartSettle(page);
      return { summary: "Navigated forward", execMs: Math.round(performance.now() - execStart) };
    }

    if (decision.operation === "reload") {
      await page.reload({ waitUntil: "domcontentloaded", timeout: 12000 }).catch(() => {});
      await this.waitSmartSettle(page);
      return { summary: "Reloaded page", execMs: Math.round(performance.now() - execStart) };
    }

    if (decision.operation === "navigate" && decision.navigateUrl) {
      const targetUrl = normalizeUrl(decision.navigateUrl);
      await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
      await this.waitSmartSettle(page);
      return { summary: `Opened ${targetUrl}`, execMs: Math.round(performance.now() - execStart) };
    }

    if (decision.operation === "escalate_vision" && this.frameBase64) {
      const visualTarget = await locateVisualTargetWithGemini({
        frameBase64: this.frameBase64,
        goal: this.goal,
        pageTitle: this.title,
        pageUrl: this.url,
        viewport: VIEWPORT,
      });

      if (visualTarget) {
        this.cursor = {
          x: visualTarget.x,
          y: visualTarget.y,
          action: "click",
          label: `Eyes · ${visualTarget.label}`,
          timestamp: Date.now(),
        };
        if (visualTarget.action === "double_click") {
          await page.mouse.dblclick(visualTarget.x, visualTarget.y);
        } else {
          await page.mouse.click(visualTarget.x, visualTarget.y);
        }
        if (visualTarget.action === "type" && visualTarget.text) {
          await page.keyboard.type(visualTarget.text, { delay: 15 });
        }
        await this.waitSmartSettle(page);
        return {
          summary: `Eyes visual ${visualTarget.action} at (${visualTarget.x}, ${visualTarget.y}) — ${visualTarget.label}`,
          execMs: Math.round(performance.now() - execStart),
        };
      }
    }

    return {
      summary: decision.reason,
      execMs: Math.round(performance.now() - execStart),
    };
  }

  public async runStepOnce(opts?: {
    goal?: string;
    memoryMd?: string;
  }): Promise<LiveControlSessionSnapshot> {
    if (opts?.goal) this.goal = opts.goal;
    if (opts?.memoryMd !== undefined) this.memoryMd = opts.memoryMd;

    this.error = null;
    this.status = "running";

    const useSomForEyes =
      this.eyesMode === "always" ||
      (this.eyesMode === "auto" && this.hasProminentCanvas);
    const { snapshot, frame } = await this.refreshEyesAndDom(useSomForEyes);

    const decision = await decideNextBrowserStep({
      goal: this.goal || "Inspect this page",
      snapshot,
      frame,
      eyesMode: this.eyesMode,
      memoryMd: this.memoryMd,
      recentSteps: this.recentActionStrings,
      lastScrollDeltaY: this.lastScrollDeltaY,
      lastScrollAt: this.lastScrollAt,
      viewportHeight: this.activeViewport.height,
    });

    this.activeDecisionModel = decision.provider;
    this.totalInputTokens += decision.inputTokens;
    this.totalCostUsd += decision.estimatedCostUsd;
    if (decision.usedEyes) this.eyesFramesSent += 1;

    if (decision.safetyGate.decision !== "allow") {
      this.status = "paused_safety";
      this.pendingDecision = decision;
      this.pendingApproval = {
        id: `live-appr-${Date.now()}`,
        title: `Approve ${decision.targetElement?.name || decision.targetRef || "action"}`,
        reason: decision.safetyGate.reason,
        category: decision.safetyGate.category,
        targetRef: decision.targetRef,
        targetLabel: decision.targetElement?.name,
        url: snapshot.url,
        operation: decision.targetRef ? "click" : decision.operation,
        textToType: decision.textToType,
        createdAt: nowLabel(),
      };
      this.steps.push({
        stepNumber: this.steps.length + 1,
        timestamp: nowLabel(),
        operation: "pause_human",
        targetRef: decision.targetRef,
        targetLabel: decision.targetElement?.name,
        summary: `SAFETY PAUSE: ${decision.safetyGate.reason}`,
        provider: decision.provider,
        usedEyes: decision.usedEyes,
        latencyMs: decision.latencyMs,
        execMs: 0,
        confidence: decision.confidence,
        inputTokens: decision.inputTokens,
        estimatedCostUsd: decision.estimatedCostUsd,
        safetyDecision: decision.safetyGate.decision,
        wallType: decision.wallType,
      });
      this.lastMessage = `Paused by 0 ms Safety Gate: ${decision.safetyGate.reason}`;
      return this.getSnapshot();
    }

    if (decision.operation === "pause_human") {
      this.status = "paused_wall";
      this.steps.push({
        stepNumber: this.steps.length + 1,
        timestamp: nowLabel(),
        operation: "pause_human",
        summary: decision.reason,
        provider: decision.provider,
        usedEyes: decision.usedEyes,
        latencyMs: decision.latencyMs,
        execMs: 0,
        confidence: decision.confidence,
        inputTokens: decision.inputTokens,
        estimatedCostUsd: decision.estimatedCostUsd,
        safetyDecision: "allow",
        wallType: decision.wallType,
      });
      this.lastMessage = decision.reason;
      return this.getSnapshot();
    }

    if (decision.operation === "done") {
      this.status = "completed";
      this.steps.push({
        stepNumber: this.steps.length + 1,
        timestamp: nowLabel(),
        operation: "done",
        summary: decision.reason,
        provider: decision.provider,
        usedEyes: decision.usedEyes,
        latencyMs: decision.latencyMs,
        execMs: 0,
        confidence: decision.confidence,
        inputTokens: decision.inputTokens,
        estimatedCostUsd: decision.estimatedCostUsd,
        safetyDecision: "allow",
        wallType: decision.wallType,
      });
      this.lastMessage = decision.reason;
      return this.getSnapshot();
    }

    const { summary, execMs } = await this.executeDecisionAction(decision);
    this.recentActionStrings.push(
      `${decision.operation} ${decision.targetRef || ""} (${summary})`.trim()
    );
    await this.refreshEyesAndDom(false);

    this.steps.push({
      stepNumber: this.steps.length + 1,
      timestamp: nowLabel(),
      operation: decision.operation,
      targetRef: decision.targetRef,
      targetLabel: decision.targetElement?.name,
      summary,
      provider: decision.provider,
      usedEyes: decision.usedEyes,
      latencyMs: decision.latencyMs,
      execMs,
      confidence: decision.confidence,
      inputTokens: decision.inputTokens,
      estimatedCostUsd: decision.estimatedCostUsd,
      safetyDecision: decision.safetyGate.decision,
      wallType: decision.wallType,
    });

    this.lastMessage = summary;
    if (decision.provider === "instant-command") {
      this.status = "completed";
    }
    return this.getSnapshot();
  }

  public async runGoal(opts: {
    goal: string;
    url?: string;
    maxSteps?: number;
    speedMode?: BrowserSpeedMode;
    eyesMode?: EyesMode;
    headed?: boolean;
    browserTarget?: BrowserTargetMode;
    memoryMd?: string;
  }): Promise<LiveControlSessionSnapshot> {
    if (this.runInProgress) {
      return this.getSnapshot();
    }

    this.ensureBridgeWired();
    this.runInProgress = true;
    this.abortRequested = false;
    this.pendingApproval = null;
    this.pendingDecision = null;
    this.error = null;
    this.goal = opts.goal.trim();
    this.recentActionStrings = [];
    if (opts.speedMode) this.speedMode = opts.speedMode;
    if (opts.eyesMode) this.eyesMode = opts.eyesMode;
    if (opts.browserTarget) this.browserTarget = opts.browserTarget;
    if (typeof opts.headed === "boolean") this.headed = opts.headed;
    if (opts.memoryMd !== undefined) this.memoryMd = opts.memoryMd;

    const maxSteps = Math.max(1, Math.min(15, opts.maxSteps ?? 6));

    try {
      // P0 Safeguard: When Chrome Extension is not yet paired and browserTarget is "auto",
      // handle direct tab/profile hotkey goals ("in this profile open new tab", "close tab",
      // "reload", "go back") directly on the user's ALREADY-OPEN Chrome window via OS Engine
      // instead of cold-spawning a separate Playwright Chrome window!
      if (!this.shouldUseYourChrome() && this.browserTarget === "auto" && !opts.url?.trim()) {
        const cleanGoal = this.goal
          .replace(
            /^(?:please\s+|hey\s+rico[,\s]+|in\s+(?:this|my|the|current)\s+(?:chrome\s+|browser\s+)?(?:profile|window|browser)[,\s]+)+/i,
            ""
          )
          .replace(/\s+in\s+(?:this|my|the|current)\s+(?:chrome\s+|browser\s+)?(?:profile|window|browser)$/i, "")
          .replace(/[.!?]+$/g, "")
          .trim()
          .toLowerCase();

        const openBrowserShortcut: { combo: string; label: string } | null =
          /^(?:open\s+)?(?:a\s+|another\s+)?new\s+tab$/i.test(cleanGoal)
            ? { combo: "Ctrl+T", label: "Opened new tab in your open Chrome profile." }
            : /^close\s+(?:this\s+|the\s+|current\s+)?tab$/i.test(cleanGoal)
              ? { combo: "Ctrl+W", label: "Closed tab in your open Chrome profile." }
              : /^(?:reopen|restore)\s+(?:the\s+|last\s+)?(?:closed\s+)?tab$/i.test(cleanGoal)
                ? { combo: "Ctrl+Shift+T", label: "Reopened closed tab in your Chrome." }
                : /^(?:reload|refresh)(?:\s+(?:the\s+|this\s+)?(?:page|tab))?$/i.test(cleanGoal)
                  ? { combo: "Ctrl+R", label: "Reloaded tab in your open Chrome." }
                  : /^(?:go\s+)?back(?:\s+(?:a\s+)?page)?$/i.test(cleanGoal)
                    ? { combo: "Alt+Left", label: "Went back in your open Chrome." }
                    : /^(?:go\s+)?forward(?:\s+(?:a\s+)?page)?$/i.test(cleanGoal)
                      ? { combo: "Alt+Right", label: "Went forward in your open Chrome." }
                      : null;

        if (openBrowserShortcut) {
          const osWindows = await listOsWindowsViaBridge();
          const chromeWin =
            osWindows.find((w) =>
              `${w.process_name} ${w.title}`.toLowerCase().includes("chrome")
            ) ??
            osWindows.find((w) =>
              /\b(msedge|edge|brave|firefox|arc)\b/i.test(`${w.process_name} ${w.title}`)
            );
          if (chromeWin) {
            const t0 = performance.now();
            const res = await driveHotkeyOsViaBridge(openBrowserShortcut.combo, {
              targetHwnd: chromeWin.hwnd,
              targetTitle: chromeWin.title,
            });
            if (res?.ok) {
              const execMs = Math.round(performance.now() - t0);
              this.status = "completed";
              this.lastMessage = openBrowserShortcut.label;
              this.steps.push({
                stepNumber: this.steps.length + 1,
                timestamp: nowLabel(),
                operation: "press",
                summary: `${openBrowserShortcut.label} (${openBrowserShortcut.combo})`,
                provider: "instant-command",
                usedEyes: false,
                latencyMs: 0,
                execMs,
                confidence: 1,
                inputTokens: 0,
                estimatedCostUsd: 0,
                safetyDecision: "allow",
                wallType: "none",
              });
              return this.getSnapshot();
            }
          }
        }
      }

      if (this.shouldUseYourChrome()) {
        const bridge = getChromeExtensionBridge();
        bridge.setControlState("driving");
        if (opts.url?.trim()) {
          await bridge.openTab(normalizeUrl(opts.url), false);
          await new Promise((r) => setTimeout(r, 200));
        }
      } else {
        const page = await this.ensurePage({ headed: this.headed });
        await page.bringToFront().catch(() => {});
        if (opts.url && opts.url.trim()) {
          const nextUrl = normalizeUrl(opts.url);
          await page
            .goto(nextUrl, { waitUntil: "domcontentloaded", timeout: 15000 })
            .catch(() => {});
          await new Promise((r) => setTimeout(r, 200));
        } else if (page.url() === "about:blank") {
          await page
            .goto(DEFAULT_START_URL, { waitUntil: "domcontentloaded", timeout: 12000 })
            .catch(() => {});
        }
      }

      this.status = "running";

      for (let i = 0; i < maxSteps; i++) {
        const beforeStatus = this.getCurrentStatus();
        if (
          this.abortRequested ||
          beforeStatus === "paused_takeover" ||
          beforeStatus === "stopped"
        ) {
          break;
        }
        await this.runStepOnce({ goal: this.goal, memoryMd: this.memoryMd });
        const afterStatus = this.getCurrentStatus();
        if (
          afterStatus === "completed" ||
          afterStatus === "paused_safety" ||
          afterStatus === "paused_wall" ||
          afterStatus === "paused_takeover" ||
          afterStatus === "stopped"
        ) {
          break;
        }
      }

      if (this.getCurrentStatus() === "running") {
        this.status = "idle";
        this.lastMessage = `Done (${maxSteps} steps).`;
      }
    } catch (err) {
      this.status = "error";
      this.error =
        err instanceof Error ? err.message : "Live Control execution failed";
      this.lastMessage = `Error: ${this.error}`;
    } finally {
      this.runInProgress = false;
    }

    return this.getSnapshot();
  }

  public async approvePendingAction(): Promise<LiveControlSessionSnapshot> {
    if (!this.pendingApproval || !this.pendingDecision) {
      return this.getSnapshot();
    }
    const decision = this.pendingDecision;
    const approvedOp =
      this.pendingApproval.targetRef && decision.operation === "pause_human"
        ? "click"
        : decision.operation;

    this.pendingApproval = null;
    this.pendingDecision = null;
    this.status = "running";

    try {
      const { summary, execMs } = await this.executeDecisionAction({
        ...decision,
        operation: approvedOp,
      });
      await this.refreshEyesAndDom(false);
      this.steps.push({
        stepNumber: this.steps.length + 1,
        timestamp: nowLabel(),
        operation: approvedOp,
        targetRef: decision.targetRef,
        targetLabel: decision.targetElement?.name,
        summary: `Approved & executed: ${summary}`,
        provider: decision.provider,
        usedEyes: decision.usedEyes,
        latencyMs: 0,
        execMs,
        confidence: 1,
        inputTokens: 0,
        estimatedCostUsd: 0,
        safetyDecision: "allow",
        wallType: "none",
      });
      this.status = "idle";
      this.lastMessage = `Approved & executed: ${summary}`;
    } catch (err) {
      this.status = "error";
      this.error = err instanceof Error ? err.message : "Approved action failed";
    }
    return this.getSnapshot();
  }

  public denyPendingAction(): LiveControlSessionSnapshot {
    if (this.pendingApproval) {
      this.steps.push({
        stepNumber: this.steps.length + 1,
        timestamp: nowLabel(),
        operation: "pause_human",
        targetRef: this.pendingApproval.targetRef,
        targetLabel: this.pendingApproval.targetLabel,
        summary: `Denied by user: ${this.pendingApproval.title}`,
        provider: this.activeDecisionModel,
        usedEyes: false,
        latencyMs: 0,
        execMs: 0,
        confidence: 1,
        inputTokens: 0,
        estimatedCostUsd: 0,
        safetyDecision: "block",
        wallType: "none",
      });
    }
    this.pendingApproval = null;
    this.pendingDecision = null;
    this.status = "idle";
    this.lastMessage = "Action denied — nothing was submitted or charged.";
    return this.getSnapshot();
  }

  public pauseForTakeover(): LiveControlSessionSnapshot {
    this.abortRequested = true;
    this.status = "paused_takeover";
    if (this.shouldUseYourChrome()) {
      getChromeExtensionBridge().setControlState("user_takeover");
    }
    this.lastMessage = "Manual takeover active.";
    return this.getSnapshot();
  }

  public handBackToRico(): LiveControlSessionSnapshot {
    this.abortRequested = false;
    this.status = "idle";
    if (this.shouldUseYourChrome()) {
      getChromeExtensionBridge().setControlState("driving");
    }
    this.lastMessage = "Handed control back to Rico.";
    return this.getSnapshot();
  }

  public emergencyStop(reason = "Emergency stop (Esc Esc) — halted all tasks."): LiveControlSessionSnapshot {
    this.abortRequested = true;
    this.pendingApproval = null;
    this.pendingDecision = null;
    this.status = "stopped";
    if (getChromeExtensionBridge().isConnected()) {
      getChromeExtensionBridge().emergencyStop(reason);
    }
    this.lastMessage = reason;
    return this.getSnapshot();
  }

  public async manualClick(x: number, y: number): Promise<LiveControlSessionSnapshot> {
    this.abortRequested = true;
    this.status = "paused_takeover";
    const clampedX = Math.max(0, Math.min(this.activeViewport.width, Math.round(x)));
    const clampedY = Math.max(0, Math.min(this.activeViewport.height, Math.round(y)));
    this.cursor = {
      x: clampedX,
      y: clampedY,
      action: "click",
      label: `You clicked (${clampedX}, ${clampedY})`,
      timestamp: Date.now(),
    };

    if (this.shouldUseYourChrome()) {
      await getChromeExtensionBridge().act({
        action: "click_coords",
        x: clampedX,
        y: clampedY,
      });
      await new Promise((r) => setTimeout(r, 140));
      await this.refreshEyesAndDom(false);
      this.lastMessage = `Clicked (${clampedX}, ${clampedY}) in your Chrome`;
      return this.getSnapshot();
    }

    const page = await this.ensurePage();
    await page.mouse.click(clampedX, clampedY);
    await new Promise((r) => setTimeout(r, 140));
    await this.refreshEyesAndDom(false);
    this.lastMessage = `Manual click at (${clampedX}, ${clampedY})`;
    return this.getSnapshot();
  }

  public async manualType(text: string): Promise<LiveControlSessionSnapshot> {
    this.abortRequested = true;
    this.status = "paused_takeover";
    if (this.shouldUseYourChrome()) {
      await getChromeExtensionBridge().act({ action: "type", text });
      await new Promise((r) => setTimeout(r, 120));
      await this.refreshEyesAndDom(false);
      return this.getSnapshot();
    }
    const page = await this.ensurePage();
    await page.keyboard.type(text, { delay: 12 });
    await new Promise((r) => setTimeout(r, 120));
    await this.refreshEyesAndDom(false);
    this.lastMessage = `Typed "${text.slice(0, 32)}" manually`;
    return this.getSnapshot();
  }

  public async manualKey(key: string): Promise<LiveControlSessionSnapshot> {
    this.abortRequested = true;
    this.status = "paused_takeover";
    if (this.shouldUseYourChrome()) {
      await getChromeExtensionBridge().act({ action: "press", key });
      await new Promise((r) => setTimeout(r, 120));
      await this.refreshEyesAndDom(false);
      return this.getSnapshot();
    }
    const page = await this.ensurePage();
    await page.keyboard.press(key);
    await new Promise((r) => setTimeout(r, 140));
    await this.refreshEyesAndDom(false);
    this.lastMessage = `Pressed ${key}`;
    return this.getSnapshot();
  }

  public async manualScroll(deltaY: number): Promise<LiveControlSessionSnapshot> {
    if (this.shouldUseYourChrome()) {
      await getChromeExtensionBridge().act({ action: "scroll", deltaY });
      await new Promise((r) => setTimeout(r, 120));
      await this.refreshEyesAndDom(false);
      return this.getSnapshot();
    }
    const page = await this.ensurePage();
    await page.mouse.wheel(0, deltaY);
    await new Promise((r) => setTimeout(r, 120));
    await this.refreshEyesAndDom(false);
    return this.getSnapshot();
  }

  private async closeBrowserOnly(): Promise<void> {
    try {
      await this.page?.close().catch(() => {});
      await this.context?.close().catch(() => {});
      await this.browser?.close().catch(() => {});
    } finally {
      this.page = null;
      this.context = null;
      this.browser = null;
    }
  }

  public async closeSession(): Promise<LiveControlSessionSnapshot> {
    this.abortRequested = true;
    await this.closeBrowserOnly();
    this.sessionId = null;
    this.status = "idle";
    this.frameBase64 = null;
    this.frameUpdatedAt = null;
    this.pendingApproval = null;
    this.pendingDecision = null;
    this.cursor = null;
    this.wall = null;
    this.lastMessage = "Live Control browser closed.";
    return this.getSnapshot();
  }
}

const globalForLive = globalThis as unknown as {
  __ricoLiveControlManager?: LiveControlSessionManager;
};

export function getLiveControlManager(): LiveControlSessionManager {
  if (!globalForLive.__ricoLiveControlManager) {
    globalForLive.__ricoLiveControlManager = new LiveControlSessionManager();
  }
  return globalForLive.__ricoLiveControlManager;
}
