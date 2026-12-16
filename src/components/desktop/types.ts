export type DesktopTabId = "main-chat" | "ideas" | "goals" | "library";

export type DrawerSegmentId = "activity" | "permissions" | "schedule" | "identity";

export type SpaceTemplateId =
  | "personal-finance"
  | "company-cfo"
  | "student-hub"
  | "freelancer-hub";

export interface DesktopSpace {
  id: string;
  templateId?: SpaceTemplateId;
  name: string;
  role: "Company CFO" | "Personal Finance" | "Student" | "Freelancer" | "Custom";
  subtitle: string;
  cfoEmail: string;
  theme: "navy" | "forest" | "linen" | "slate";
  kicker: string;
  icon: "briefcase" | "wallet" | "graduation-cap" | "calendar-days" | "shopping-bag";
  iconColor: string;
  metrics: Array<{ label: string; value: string }>;
  updatedAt: string;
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
  reaction?: string;
  attachment?: {
    name: string;
    sizeLabel: string;
  };
  replyToSnippet?: string;
  browserCard?: {
    title: string;
    subtitle: string;
    siteName: string;
    statusLabel: string;
    confirmLabel: string;
    openTabLabel: string;
  };
}

export interface DesktopScheduleItem {
  id: string;
  title: string;
  cadence: string;
  enabled: boolean;
  lastRun?: string;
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

import type { Idea3DIconKey } from "./Idea3DIcons";

export type DesktopIdeaGroup = "favorites" | "productivity";

export interface DesktopIdea {
  id: string;
  title: string;
  description: string;
  group: DesktopIdeaGroup;
  impactLabel: string;
  icon: Idea3DIconKey;
  addedToGoals?: boolean;
}

export interface DesktopGoal {
  id: string;
  title: string;
  subtitle: string;
  category: "Savings" | "Credits" | "Runway" | "Personal";
  progress: number;
  targetLabel: string;
  status: "tracking" | "paused" | "completed";
  updatedAt: string;
}
