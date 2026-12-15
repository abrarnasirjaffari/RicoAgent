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
  elements: SemanticElementNode[];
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
  | { type: "snapshot_dom"; requestId: string; tabId?: number }
  | {
      type: "act";
      requestId: string;
      tabId?: number;
      action: "click" | "type" | "scroll" | "press" | "navigate";
      elementRef?: string;
      text?: string;
      url?: string;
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
  | { type: "dom_snapshot"; requestId: string; snapshot: SemanticDomSnapshot }
  | { type: "act_result"; requestId: string; ok: boolean; error?: string }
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
