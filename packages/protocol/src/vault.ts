/**
 * Agent-Blind Local Vault protocol types.
 *
 * Security invariant: Plaintext secrets live ONLY in the OS keystore
 * (Windows Credential Manager / DPAPI, Linux libsecret, macOS Keychain).
 * The AI agent, SQLite, logs, and LLM prompts may ONLY see opaque aliases
 * formatted as `{{vault:<alias>}}`.
 */

export type VaultTokenRef = `{{vault:${string}}}`;

export type VaultSecretKind =
  | "api_key"
  | "login_password"
  | "payment_card"
  | "imap_app_password"
  | "channel_bot_token";

export interface VaultSecretMetadata {
  /** Machine-safe alias (e.g., "gemini_key", "aws_login", "visa_4242"). */
  alias: string;
  /** Opaque reference string safe to expose to the LLM/agent. */
  tokenRef: VaultTokenRef;
  kind: VaultSecretKind;
  /** Human-readable label shown in UI/approval prompts. */
  label: string;
  /**
   * Optional allowlist of hostnames where blind DOM injection is permitted
   * (e.g., ["console.aws.amazon.com", "checkout.stripe.com"]).
   */
  allowedDomains: string[];
  /** Always true for `payment_card` entries; forces explicit 1-tap user approval. */
  requiresExplicitApproval: boolean;
  /** Last 4 digits or non-sensitive hint only (never plaintext secret). */
  maskedHint?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BlindFillRequest {
  requestId: string;
  tabId: number;
  /** Semantic element ref (e.g. "@e12") inside the target tab. */
  elementRef: string;
  tokenRef: VaultTokenRef;
  /** Origin of the page currently loaded in the tab; verified by Rust vault before injection. */
  targetOrigin: string;
  /** Required HMAC confirmation token when `kind === "payment_card"`. */
  confirmToken?: string;
}

export interface BlindFillResult {
  requestId: string;
  ok: boolean;
  reason?:
    | "DOMAIN_NOT_ALLOWED"
    | "APPROVAL_REQUIRED"
    | "INVALID_CONFIRM_TOKEN"
    | "ALIAS_NOT_FOUND"
    | "ELEMENT_NOT_FOUND"
    | "USER_TAKEOVER_ACTIVE";
}

export function isVaultTokenRef(value: string): value is VaultTokenRef {
  return /^\{\{vault:[a-zA-Z0-9._-]{1,64}\}\}$/.test(value);
}

export function parseVaultAlias(tokenRef: VaultTokenRef): string {
  return tokenRef.slice("{{vault:".length, -2);
}
