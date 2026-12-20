import type {
  BrowserControlState,
  CoreToExtensionMessage,
  SemanticDomSnapshot,
  SemanticElementNode,
} from "@rico/protocol";

const SENSITIVE_AUTOCOMPLETE = /cc-number|cc-csc|cc-exp|current-password|new-password|one-time-code/i;
const SENSITIVE_NAME_PATTERN = /password|passwd|cvv|cvc|card|pan|otp|secret|token/i;

let controlState: BrowserControlState = "idle";
let lastEscTimestamp = 0;
const refMap = new Map<string, HTMLElement>();
let highlightEl: HTMLDivElement | null = null;
let lastInteractedElement: HTMLElement | null = null;

function isSensitiveElement(el: HTMLElement): boolean {
  if (el instanceof HTMLInputElement) {
    if (el.type === "password") return true;
    const auto = el.getAttribute("autocomplete") ?? "";
    const meta = `${el.name} ${el.id} ${el.placeholder} ${el.getAttribute("aria-label") ?? ""}`;
    if (SENSITIVE_AUTOCOMPLETE.test(auto) || SENSITIVE_NAME_PATTERN.test(meta)) {
      return true;
    }
  }
  return false;
}

function buildSemanticSnapshot(tabId: number): SemanticDomSnapshot {
  refMap.clear();
  const candidates = document.querySelectorAll<HTMLElement>(
    "a[href], button, input, select, textarea, [contenteditable='true'], [role='button'], [role='link'], [role='textbox'], [role='combobox'], [tabindex]"
  );

  const elements: SemanticElementNode[] = [];
  let idx = 1;

  for (const el of candidates) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") continue;

    const ref = `@e${idx++}`;
    refMap.set(ref, el);

    const sensitive = isSensitiveElement(el);
    const label =
      el.getAttribute("aria-label") ||
      el.innerText?.trim().slice(0, 120) ||
      (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.placeholder : "") ||
      el.getAttribute("title") ||
      el.getAttribute("name") ||
      el.tagName.toLowerCase();

    let value: string | undefined;
    if (!sensitive) {
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
        if (el.value && el.value.trim()) {
          value = el.value.trim().slice(0, 120);
        }
      } else if (el.isContentEditable) {
        const txt = el.innerText?.trim();
        if (txt) value = txt.slice(0, 120);
      }
    }

    const href =
      el instanceof HTMLAnchorElement && el.href && /^https?:\/\//i.test(el.href)
        ? el.href.slice(0, 220)
        : undefined;

    elements.push({
      ref,
      tag: el.tagName.toLowerCase(),
      role:
        el.getAttribute("role") ||
        (el.isContentEditable ? "textbox" : el.tagName.toLowerCase()),
      label: label.trim(),
      placeholder:
        el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
          ? el.placeholder || undefined
          : undefined,
      inputType: el instanceof HTMLInputElement ? el.type : undefined,
      value,
      href,
      sensitive,
      bounds: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    });

    if (elements.length >= 250) break;
  }

  let hasProminentCanvas = false;
  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);
  const canvases = document.querySelectorAll("canvas");
  for (const c of canvases) {
    const r = c.getBoundingClientRect();
    if (r.width >= 300 && r.height >= 200 && (r.width * r.height) / (vw * vh) >= 0.22) {
      hasProminentCanvas = true;
      break;
    }
  }

  const headings = Array.from(document.querySelectorAll("h1, h2, h3"))
    .slice(0, 12)
    .map((h) => (h.textContent || "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((h) => h.slice(0, 120));

  const pageText = (document.body?.innerText || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 9000);

  return {
    tabId,
    url: window.location.href,
    title: document.title,
    capturedAt: new Date().toISOString(),
    hasProminentCanvas,
    viewport: { width: vw, height: vh },
    headings,
    pageText,
    elements,
  };
}

let highlightClearTimer: ReturnType<typeof setTimeout> | null = null;

function renderHighlight(ref?: string, _caption?: string, clear?: boolean): void {
  if (highlightClearTimer) {
    clearTimeout(highlightClearTimer);
    highlightClearTimer = null;
  }
  if (clear || !ref) {
    highlightEl?.remove();
    highlightEl = null;
    return;
  }
  const target = refMap.get(ref);
  if (!target) return;

  const rect = target.getBoundingClientRect();
  if (!highlightEl) {
    highlightEl = document.createElement("div");
    highlightEl.id = "rico-live-highlight";
    Object.assign(highlightEl.style, {
      position: "fixed",
      pointerEvents: "none",
      zIndex: "2147483647",
      border: "2px solid #0285FF",
      borderRadius: "8px",
      background: "rgba(2, 133, 255, 0.06)",
      transition: "all 90ms ease-out",
    });
    document.documentElement.appendChild(highlightEl);
  }

  Object.assign(highlightEl.style, {
    left: `${rect.left - 2}px`,
    top: `${rect.top - 2}px`,
    width: `${rect.width + 4}px`,
    height: `${rect.height + 4}px`,
  });
  // Never paint text over button labels (keeps vision & screenshots 100% unobstructed)
  highlightEl.textContent = "";
  highlightClearTimer = setTimeout(() => {
    highlightEl?.remove();
    highlightEl = null;
    highlightClearTimer = null;
  }, 220);
}

function triggerInstantTakeover(trigger: "pointermove" | "mousedown" | "keydown"): void {
  if (controlState !== "driving") return;
  controlState = "user_takeover";
  renderHighlight(undefined, undefined, true);
  void chrome.runtime.sendMessage({ type: "user_takeover", trigger });
}

// Zero-button instant takeover when the user moves mouse or types while Rico is driving
window.addEventListener(
  "pointermove",
  (event) => {
    if (event.isTrusted) triggerInstantTakeover("pointermove");
  },
  { passive: true, capture: true }
);

window.addEventListener(
  "mousedown",
  (event) => {
    if (event.isTrusted) triggerInstantTakeover("mousedown");
  },
  { passive: true, capture: true }
);

window.addEventListener(
  "keydown",
  (event) => {
    if (!event.isTrusted) return;

    if (event.key === "Escape") {
      const now = Date.now();
      if (now - lastEscTimestamp < 450) {
        controlState = "killed";
        renderHighlight(undefined, undefined, true);
        void chrome.runtime.sendMessage({
          type: "emergency_kill_switch",
          trigger: "double_esc",
        });
        lastEscTimestamp = 0;
        return;
      }
      lastEscTimestamp = now;
    }

    triggerInstantTakeover("keydown");
  },
  { passive: true, capture: true }
);

chrome.runtime.onMessage.addListener((message: CoreToExtensionMessage, _sender, sendResponse) => {
  if (message.type === "set_control_state") {
    controlState = message.state;
    if (controlState !== "driving") {
      renderHighlight(undefined, undefined, true);
    }
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "highlight") {
    renderHighlight(message.elementRef, message.caption, message.clear);
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "snapshot_dom") {
    const snapshot = buildSemanticSnapshot(message.tabId ?? -1);
    sendResponse({
      type: "dom_snapshot",
      requestId: message.requestId,
      snapshot,
    });
    return true;
  }

  if (message.type === "act") {
    const isBg = Boolean(message.background);
    if (controlState === "killed" || (!isBg && controlState === "user_takeover")) {
      sendResponse({
        type: "act_result",
        requestId: message.requestId,
        ok: false,
        error: `BLOCKED_BY_STATE:${controlState}`,
      });
      return true;
    }

    const writeTextToElement = (el: HTMLElement, text: string): boolean => {
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        if (isSensitiveElement(el) && !message.allowSensitive) {
          return false;
        }
        // Focusing inside a background tab never steals OS window focus, and ensures
        // subsequent `press Enter` lands on this exact input!
        el.focus({ preventScroll: isBg });
        lastInteractedElement = el;
        const proto =
          el instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
        const nativeSetter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (nativeSetter) {
          nativeSetter.call(el, text);
        } else {
          el.value = text;
        }
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      }
      if (el.isContentEditable) {
        el.focus({ preventScroll: isBg });
        lastInteractedElement = el;
        try {
          const sel = window.getSelection();
          if (sel) {
            const range = document.createRange();
            range.selectNodeContents(el);
            sel.removeAllRanges();
            sel.addRange(range);
          }
          // Try synthetic ClipboardEvent('paste') / beforeinput first for ProseMirror, Lexical, Slate,
          // and React rich-text chat inputs (muse.ai, ChatGPT, Notion, WhatsApp Web, Password Game)
          // — ZERO OS clipboard access, 100% isolated inside this Chrome tab!
          let applied = false;
          try {
            const dt = new DataTransfer();
            dt.setData("text/plain", text);
            const pasteEv = new ClipboardEvent("paste", {
              bubbles: true,
              cancelable: true,
              clipboardData: dt,
            });
            el.dispatchEvent(pasteEv);
            if ((el.innerText || "").replace(/\s+$/, "") === text.replace(/\s+$/, "")) {
              applied = true;
            }
          } catch {
            // DataTransfer/ClipboardEvent fallback below
          }
          if (!applied) {
            const inserted =
              typeof document.execCommand === "function" &&
              document.execCommand("insertText", false, text);
            if (!inserted || (el.innerText || "").replace(/\s+$/, "") !== text.replace(/\s+$/, "")) {
              el.textContent = text;
            }
          }
        } catch {
          el.textContent = text;
        }
        el.dispatchEvent(
          new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" })
        );
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      }
      return false;
    };

    const target = message.elementRef ? refMap.get(message.elementRef) : undefined;
    if (message.action === "click" && target) {
      if (!isBg) {
        renderHighlight(message.elementRef, "Clicking");
        target.scrollIntoView({ block: "center", behavior: "instant" });
      }
      lastInteractedElement = target;
      const rect = target.getBoundingClientRect();
      const mouseOpts: MouseEventInit = {
        bubbles: true,
        cancelable: true,
        clientX: Math.round(rect.left + rect.width / 2),
        clientY: Math.round(rect.top + rect.height / 2),
      };
      target.dispatchEvent(new PointerEvent("pointerdown", { ...mouseOpts, pointerId: 1 }));
      target.dispatchEvent(new MouseEvent("mousedown", mouseOpts));
      target.dispatchEvent(new PointerEvent("pointerup", { ...mouseOpts, pointerId: 1 }));
      target.dispatchEvent(new MouseEvent("mouseup", mouseOpts));
      target.click();
      sendResponse({ type: "act_result", requestId: message.requestId, ok: true });
      return true;
    }

    if (message.action === "double_click" && target) {
      if (!isBg) {
        renderHighlight(message.elementRef, "Double-clicking");
        target.scrollIntoView({ block: "center", behavior: "instant" });
      }
      target.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      sendResponse({ type: "act_result", requestId: message.requestId, ok: true });
      return true;
    }

    if (message.action === "right_click" && target) {
      if (!isBg) {
        renderHighlight(message.elementRef, "Right-clicking");
        target.scrollIntoView({ block: "center", behavior: "instant" });
      }
      target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
      sendResponse({ type: "act_result", requestId: message.requestId, ok: true });
      return true;
    }

    if (message.action === "hover" && target) {
      if (!isBg) {
        renderHighlight(message.elementRef, "Hovering");
        target.scrollIntoView({ block: "center", behavior: "instant" });
      }
      target.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      target.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
      sendResponse({ type: "act_result", requestId: message.requestId, ok: true });
      return true;
    }

    if (
      message.action === "type" &&
      target &&
      (target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target.isContentEditable)
    ) {
      if (isSensitiveElement(target) && !message.allowSensitive) {
        sendResponse({
          type: "act_result",
          requestId: message.requestId,
          ok: false,
          error: "USE_BLIND_VAULT_FILL_FOR_SENSITIVE_FIELD",
        });
        return true;
      }
      if (!isBg) renderHighlight(message.elementRef, "Typing");
      const ok = writeTextToElement(target, message.text ?? "");
      sendResponse({ type: "act_result", requestId: message.requestId, ok });
      return true;
    }

    if (message.action === "batch_fill" && Array.isArray(message.batchFills)) {
      let filled = 0;
      for (const item of message.batchFills) {
        const el = refMap.get(item.elementRef);
        if (!el) continue;
        if (writeTextToElement(el, item.text)) {
          filled++;
        }
      }
      sendResponse({
        type: "act_result",
        requestId: message.requestId,
        ok: filled > 0,
        summary: `Batch-filled ${filled} fields in your Chrome`,
      });
      return true;
    }

    if (
      message.action === "click_coords" &&
      typeof message.x === "number" &&
      typeof message.y === "number"
    ) {
      const targetAtPt = document.elementFromPoint(message.x, message.y) as HTMLElement | null;
      if (targetAtPt) {
        lastInteractedElement = targetAtPt;
        const opts: MouseEventInit = {
          bubbles: true,
          cancelable: true,
          clientX: message.x,
          clientY: message.y,
        };
        targetAtPt.dispatchEvent(new PointerEvent("pointerdown", { ...opts, pointerId: 1 }));
        targetAtPt.dispatchEvent(new MouseEvent("mousedown", opts));
        targetAtPt.dispatchEvent(new PointerEvent("pointerup", { ...opts, pointerId: 1 }));
        targetAtPt.dispatchEvent(new MouseEvent("mouseup", opts));
        targetAtPt.dispatchEvent(new MouseEvent("click", opts));
        if (typeof targetAtPt.focus === "function") {
          targetAtPt.focus({ preventScroll: isBg });
        }
        sendResponse({
          type: "act_result",
          requestId: message.requestId,
          ok: true,
          summary: `Clicked (${message.x}, ${message.y}) in your Chrome`,
        });
        return true;
      }
    }

    if (message.action === "select" && target instanceof HTMLSelectElement) {
      if (!isBg) renderHighlight(message.elementRef, "Selecting");
      const desired = (message.text ?? "").trim();
      const desiredLower = desired.toLowerCase();
      const opts = Array.from(target.options);
      // 2-pass match: exact match FIRST (so "Seed" NEVER wrongly matches "Pre-Seed"!),
      // substring fallback only if no exact match exists!
      const matchedOpt =
        opts.find(
          (opt) =>
            opt.value.trim().toLowerCase() === desiredLower ||
            opt.text.trim().toLowerCase() === desiredLower
        ) ??
        opts.find((opt) => opt.text.trim().toLowerCase().includes(desiredLower));
      target.value = matchedOpt ? matchedOpt.value : desired;
      target.dispatchEvent(new Event("input", { bubbles: true }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
      sendResponse({ type: "act_result", requestId: message.requestId, ok: true });
      return true;
    }

    if (message.action === "scroll") {
      window.scrollBy({ top: message.deltaY ?? 480, behavior: isBg ? "instant" : "smooth" });
      sendResponse({ type: "act_result", requestId: message.requestId, ok: true });
      return true;
    }

    if (message.action === "press") {
      const key = message.key ?? message.text ?? "Enter";
      const docActive =
        document.activeElement instanceof HTMLElement && document.activeElement !== document.body
          ? document.activeElement
          : null;
      const pressTarget = target ?? docActive ?? lastInteractedElement ?? document.body;
      const keyCodeMap: Record<string, { code: string; keyCode: number }> = {
        Enter: { code: "Enter", keyCode: 13 },
        Tab: { code: "Tab", keyCode: 9 },
        Escape: { code: "Escape", keyCode: 27 },
        Backspace: { code: "Backspace", keyCode: 8 },
        Delete: { code: "Delete", keyCode: 46 },
        ArrowUp: { code: "ArrowUp", keyCode: 38 },
        ArrowDown: { code: "ArrowDown", keyCode: 40 },
        ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
        ArrowRight: { code: "ArrowRight", keyCode: 39 },
        " ": { code: "Space", keyCode: 32 },
        Space: { code: "Space", keyCode: 32 },
      };
      const meta = keyCodeMap[key];
      const kbInit: KeyboardEventInit = {
        key: key === "Space" ? " " : key,
        code: meta?.code,
        keyCode: meta?.keyCode,
        which: meta?.keyCode,
        bubbles: true,
        cancelable: true,
      };
      pressTarget.dispatchEvent(new KeyboardEvent("keydown", kbInit));
      pressTarget.dispatchEvent(new KeyboardEvent("keypress", kbInit));
      pressTarget.dispatchEvent(new KeyboardEvent("keyup", kbInit));
      if (
        key === "Enter" &&
        (pressTarget instanceof HTMLInputElement || pressTarget instanceof HTMLTextAreaElement) &&
        pressTarget.form
      ) {
        pressTarget.form.requestSubmit();
      }
      sendResponse({ type: "act_result", requestId: message.requestId, ok: true });
      return true;
    }

    if (message.action === "navigate" && message.url) {
      window.location.assign(message.url);
      sendResponse({ type: "act_result", requestId: message.requestId, ok: true });
      return true;
    }

    sendResponse({
      type: "act_result",
      requestId: message.requestId,
      ok: false,
      error: "ELEMENT_OR_ACTION_UNSUPPORTED",
    });
    return true;
  }

  return false;
});
