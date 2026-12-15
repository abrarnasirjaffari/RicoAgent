export type SettingsSectionId =
  | "general"
  | "browser"
  | "connectors"
  | "wallet"
  | "secure-store"
  | "permissions"
  | "messaging"
  | "devices"
  | "data-controls"
  | "voice-avatar"
  | "help-support"
  | "legal-info";

export type SettingsThemeMode = "light" | "dark" | "system";

export type ConnectorPermissionMode = "read-only" | "draft-ask" | "auto";

export interface ConnectorConfig {
  id: string;
  name: string;
  category: string;
  connected: boolean;
  mode: ConnectorPermissionMode;
  accountHint: string;
}

export interface VaultEntry {
  id: string;
  alias: string;
  category: "API Key" | "Portal Login" | "Card Token" | "Channel Bot";
  domain: string;
  addedAt: string;
}

export interface DesktopSettingsState {
  // General
  themeMode: SettingsThemeMode;
  language: string;
  currency: string;
  activeSpaceRole: "Company CFO" | "Personal Finance" | "Student";
  cfoEmail: string;
  mainModel: string;
  decisionModel: string;

  // Browser
  browserSpeed: "turbo" | "human";
  extensionPaired: boolean;
  instantTakeover: boolean;
  inTabHighlights: boolean;
  teachSandboxReadOnly: boolean;
  backgroundTabsLimit: number;

  // Connectors
  connectors: ConnectorConfig[];
  imapEnabled: boolean;
  imapHost: string;

  // Wallet & Guardrails
  monthlyCeiling: number;
  singleTxnLimit: number;
  priceSpikeGuard: boolean;
  requireConfirmEveryPay: boolean;
  assistedCheckoutEnabled: boolean;

  // Secure store (Agent-Blind Vault)
  vaultEntries: VaultEntry[];
  maskSensitiveFields: boolean;
  outboundSecretScrubber: boolean;

  // Permissions
  domainAllowlist: string[];
  policyReadPages: "auto" | "ask";
  policyFillMemory: "auto" | "ask";
  policySendMessages: "draft-ask" | "auto";
  policySubmitApps: "ask" | "auto";

  // Messaging channels
  telegramEnabled: boolean;
  telegramUserId: string;
  whatsappConnected: boolean;
  slackBridgeEnabled: boolean;
  discordBridgeEnabled: boolean;

  // Data controls & Memory
  watchedFolders: string[];
  memoryMd: string;
  soulMd: string;

  // Voice & avatar
  voiceMode: "push-to-talk" | "always-on";
  tokenSaverFrameDiff: boolean;
  bargeInInterrupt: boolean;
  voicePreset: string;
}
