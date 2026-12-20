import type { BlindFillRequest, BlindFillResult } from "./vault";

/**
 * Localhost WebSocket protocol between Rico Desktop Core (ws://127.0.0.1:<port>)
 * and the Chromium Manifest V3 Extension.
 */

export type BrowserControlState =
  | "idle"
  | "driving"
  | "user_takeover"
  | "teaching"
  | "killed";

export interface SemanticElementNode {
  /** Deterministic ref inside the active snapshot, e.g. "@e1". */
  ref: string;
  tag: string;
  role: string;
  label: string;
  placeholder?: string;
  inputType?: string;
  /** Current value for non-sensitive input/textarea/select controls. */
  value?: string;
  /** Link destination for anchor elements. */
  href?: string;
  /** True for password, CVV, card number, or OTP fields — values are always redacted. */
  sensitive: boolean;
  bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

export interface SemanticDomSnapshot {
  tabId: number;
  url: string;
  title: string;
  capturedAt: string;
  hasProminentCanvas?: boolean;
  viewport?: { width: number; height: number };
  /** Compact visible headings (h1-h3) for fast parallel Chrome tab reasoning. */
  headings?: string[];
  /** Compact visible page text extract (sensitive inputs never included). */
  pageText?: string;
  elements: SemanticElementNode[];
}

export interface ChromeTabInfo {
  tabId: number;
  windowId?: number;
  url: string;
  title: string;
  active: boolean;
  status?: string;
}

export interface TeachModeRecordedStep {
  stepId: string;
  timestamp: string;
  action: "click" | "type" | "select" | "navigate" | "submit";
  url: string;
  elementRef?: string;
  role?: string;
  label?: string;
  /** Redacted to "[REDACTED]" automatically for sensitive inputs. */
  valuePreview?: string;
}

export type CoreToExtensionMessage =
  | { type: "auth_ok"; sessionId: string }
  | { type: "ping"; ts: number }
  | {
      type: "open_tab";
      requestId: string;
      url: string;
      newTab?: boolean;
      /** When true, opens silently in a background tab (`active: false`, zero window focus steal). */
      background?: boolean;
    }
  | { type: "focus_tab"; requestId: string; tabId: number }
  | { type: "close_tab"; requestId: string; tabId: number }
  | { type: "list_tabs"; requestId: string }
  | { type: "capture_tab"; requestId: string; tabId?: number }
  | { type: "snapshot_dom"; requestId: string; tabId?: number; background?: boolean }
  | {
      type: "act";
      requestId: string;
      tabId?: number;
      /** When true, executes silently in that background tab without stealing focus or foreground highlights. */
      background?: boolean;
      /** Optional bypass for benign games/testing when guardrails are explicitly disabled. */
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
      x?: number;
      y?: number;
      batchFills?: Array<{ elementRef: string; text: string }>;
    }
  | { type: "blind_fill"; payload: BlindFillRequest }
  | {
      type: "highlight";
      tabId?: number;
      elementRef?: string;
      caption?: string;
      clear?: boolean;
    }
  | { type: "set_control_state"; state: BrowserControlState }
  | { type: "emergency_stop"; reason: string };

export type ExtensionToCoreMessage =
  | {
      type: "hello";
      extensionVersion: string;
      browserFamily: "chromium";
      authToken: string;
    }
  | { type: "pong"; ts: number }
  | {
      type: "tab_opened";
      requestId: string;
      ok: boolean;
      tabId?: number;
      url?: string;
      title?: string;
      active?: boolean;
      error?: string;
    }
  | {
      type: "tab_focused";
      requestId: string;
      ok: boolean;
      tabId?: number;
      error?: string;
    }
  | {
      type: "tab_closed";
      requestId: string;
      ok: boolean;
      tabId?: number;
      error?: string;
    }
  | {
      type: "tabs_list";
      requestId: string;
      ok: boolean;
      tabs: ChromeTabInfo[];
      error?: string;
    }
  | {
      type: "tab_screenshot";
      requestId: string;
      ok: boolean;
      base64?: string;
      url?: string;
      title?: string;
      error?: string;
    }
  | { type: "dom_snapshot"; requestId: string; snapshot: SemanticDomSnapshot }
  | { type: "act_result"; requestId: string; ok: boolean; summary?: string; error?: string }
  | { type: "blind_fill_result"; payload: BlindFillResult }
  | {
      type: "user_takeover";
      tabId: number;
      trigger: "pointermove" | "mousedown" | "keydown" | "popup_button";
      ts: number;
    }
  | { type: "hand_back_to_rico"; tabId: number; ts: number }
  | { type: "emergency_kill_switch"; trigger: "double_esc" | "popup_button"; ts: number }
  | { type: "teach_step"; step: TeachModeRecordedStep };
