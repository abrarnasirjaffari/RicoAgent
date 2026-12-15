/**
 * Isolated Spaces, App Connection Permissions, and unified ChannelBridge types.
 */

export type RicoSpaceKind = "company" | "personal" | "student";

export interface RicoSpaceConfig {
  id: string;
  kind: RicoSpaceKind;
  displayName: string;
  /** Optional dedicated CFO/finance email owned by Rico for this space. */
  dedicatedEmail?: string;
  /** Relative paths inside the space's isolated local data folder. */
  memoryFile: string;
  soulFile: string;
  sqliteDbFile: string;
  browserProfileDir: string;
  defaultCurrency: string;
}

export type AppConnectionMode = "read_only" | "draft_and_ask" | "auto";

export type SupportedAppConnector =
  | "gmail"
  | "google_drive"
  | "google_calendar"
  | "notion"
  | "slack"
  | "linkedin"
  | "stripe"
  | "aws"
  | "quickbooks"
  | "imap_email";

export interface AppConnectionState {
  app: SupportedAppConnector;
  connected: boolean;
  transport: "browser_extension" | "rico_browser" | "local_imap" | "mcp_optional";
  mode: AppConnectionMode;
  accountHint?: string;
  lastVerifiedAt?: string;
}

export type MessagingChannelKind = "telegram" | "whatsapp" | "slack" | "discord";

export interface ChannelBridgeMessage {
  channel: MessagingChannelKind;
  messageId: string;
  senderId: string;
  text?: string;
  voiceNotePath?: string;
  attachmentPaths?: string[];
  receivedAt: string;
}

export interface ChannelApprovalPrompt {
  channel: MessagingChannelKind;
  approvalId: string;
  confirmToken: string;
  merchant: string;
  amount: number;
  currency: string;
  cardTokenHint?: string;
  reason: string;
  expiresAt: string;
}
