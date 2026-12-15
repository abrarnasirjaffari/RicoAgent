export type DesktopTabId = "main-chat" | "ideas" | "goals" | "library";

export type DrawerSegmentId = "activity" | "permissions" | "schedule" | "identity";

export interface DesktopSpace {
  id: string;
  name: string;
  icon: "calendar-days" | "shopping-bag" | "map" | "wallet" | "trophy";
  iconColor: string;
}

export interface SeatCoord {
  row: number;
  col: number;
}

export interface DesktopChatMessage {
  id: string;
  sender: "assistant" | "user";
  kind: "text" | "browser-card";
  content?: string;
  maxWidth?: number;
  browserCard?: {
    title: string;
    subtitle: string;
    siteName: string;
    statusLabel: string;
    confirmLabel: string;
    openTabLabel: string;
  };
}

export interface DesktopActivityItem {
  id: string;
  title: string;
  description: string;
  time: string;
  kind?: "seats" | "calendar" | "mail" | "shield" | "control" | "check";
}

export interface DesktopApprovalRequest {
  id: string;
  title: string;
  price: string;
  description: string;
  status: "pending" | "allowed" | "denied";
}
