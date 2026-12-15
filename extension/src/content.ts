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
    "a[href], button, input, select, textarea, [role='button'], [role='link'], [role='textbox'], [tabindex]"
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

    const label =
      el.getAttribute("aria-label") ||
      el.innerText?.trim().slice(0, 120) ||
      (el instanceof HTMLInputElement ? el.placeholder : "") ||
      el.getAttribute("title") ||
      el.tagName.toLowerCase();

    elements.push({
      ref,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role") || el.tagName.toLowerCase(),
      label: label.trim(),
      placeholder: el instanceof HTMLInputElement ? el.placeholder || undefined : undefined,
      inputType: el instanceof HTMLInputElement ? el.type : undefined,
      sensitive: isSensitiveElement(el),
      bounds: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    });

    if (elements.length >= 250) break;
  }

  return {
    tabId,
    url: window.location.href,
    title: document.title,
    capturedAt: new Date().toISOString(),
    elements,
  };
}

function renderHighlight(ref?: string, caption?: string, clear?: boolean): void {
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
      background: "rgba(2, 133, 255, 0.08)",
      transition: "all 120ms ease-out",
    });
    document.documentElement.appendChild(highlightEl);
  }

  Object.assign(highlightEl.style, {
    left: `${rect.left - 2}px`,
    top: `${rect.top - 2}px`,
    width: `${rect.width + 4}px`,
    height: `${rect.height + 4}px`,
  });
  highlightEl.textContent = caption ? caption : "";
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
    if (controlState === "user_takeover" || controlState === "killed") {
      sendResponse({
        type: "act_result",
        requestId: message.requestId,
        ok: false,
        error: `BLOCKED_BY_STATE:${controlState}`,
      });
      return true;
    }

    const target = message.elementRef ? refMap.get(message.elementRef) : undefined;
    if (message.action === "click" && target) {
      renderHighlight(message.elementRef, "Clicking");
      target.click();
      sendResponse({ type: "act_result", requestId: message.requestId, ok: true });
      return true;
    }

    if (message.action === "type" && target && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
      if (isSensitiveElement(target)) {
        sendResponse({
          type: "act_result",
          requestId: message.requestId,
          ok: false,
          error: "USE_BLIND_VAULT_FILL_FOR_SENSITIVE_FIELD",
        });
        return true;
      }
      renderHighlight(message.elementRef, "Typing");
      target.focus();
      target.value = message.text ?? "";
      target.dispatchEvent(new Event("input", { bubbles: true }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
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
