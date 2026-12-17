export type OverlayMode = "act" | "guide";

export type OverlayStatus =
  | "idle"
  | "listening"
  | "thinking"
  | "acting"
  | "guiding"
  | "approval"
  | "error";

export type OverlayAnswerTheme = "obsidian" | "frost" | "midnight" | "amber";

export type OverlayInkColor = "blue" | "emerald" | "amber" | "rose";

export type OverlayDockPosition = "top-center" | "top-left" | "top-right";

export type OverlayDrawCommand =
  | {
      type: "cursor_move";
      x: number;
      y: number;
      label?: string;
      state?: "moving" | "clicking" | "typing" | "idle";
      speedMs?: number;
    }
  | {
      type: "cursor_hide";
    }
  | {
      type: "click_ripple";
      x: number;
      y: number;
      button?: "left" | "right" | "double";
      color?: OverlayInkColor;
    }
  | {
      type: "guide_circle";
      id?: string;
      x: number;
      y: number;
      radius?: number;
      color?: OverlayInkColor;
      label?: string;
      durationMs?: number;
    }
  | {
      type: "guide_arrow";
      id?: string;
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      color?: OverlayInkColor;
      label?: string;
      durationMs?: number;
    }
  | {
      type: "guide_highlight";
      id?: string;
      x: number;
      y: number;
      width: number;
      height: number;
      refTag?: string;
      label?: string;
      color?: OverlayInkColor;
      durationMs?: number;
    }
  | {
      type: "guide_note";
      id?: string;
      x: number;
      y: number;
      title?: string;
      text: string;
      theme?: OverlayAnswerTheme;
      durationMs?: number;
    }
  | {
      type: "drive_status";
      active: boolean;
      mode?: "background" | "drive" | "guide";
      label?: string;
    }
  | {
      type: "clear_ink";
    }
  | {
      type: "clear_all";
    };

export interface OverlayPendingApproval {
  id: string;
  title: string;
  detail: string;
  amount?: string;
  riskLevel: "financial" | "credential" | "destructive";
}

export interface OverlayPendingMessage {
  id: string;
  app: string;
  recipient: string;
  message: string;
  totalSeconds: number;
}

export interface OverlayPillSyncState {
  status?: OverlayStatus;
  mode?: OverlayMode;
  answerText?: string | null;
  stepSummary?: string | null;
  latencyMs?: number | null;
  costLabel?: string | null;
  extensionConnected?: boolean;
  pendingApproval?: OverlayPendingApproval | null;
  pendingMessage?: OverlayPendingMessage | null;
}

export type OverlayCommandMessage =
  | { action: "emergency_stop" }
  | { action: "open_workspace" }
  | { action: "approve_action"; id: string }
  | { action: "deny_action"; id: string }
  | { action: "send_message_now"; id: string }
  | { action: "cancel_message"; id: string }
  | { action: "run_goal"; goal: string; mode: OverlayMode };
