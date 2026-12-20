import type { SemanticElementNode } from "@/lib/browser/types";
import type { FastHandsOperation, SafetyGateResult } from "./types";
import { LIVE_GUARDRAILS_ENABLED } from "./user-intent-guard";

interface SafetyRule {
  id: string;
  category: SafetyGateResult["category"];
  decision: SafetyGateResult["decision"];
  pattern: RegExp;
  reason: string;
}

/**
 * 0 ms deterministic financial & irreversible-action guardrails.
 * Runs synchronously before ANY browser click, type, or form submission.
 * Neither Fast Hands nor any LLM can bypass these hard rules.
 */
const CLICK_SAFETY_RULES: SafetyRule[] = [
  {
    id: "pay_checkout_action",
    category: "financial_checkout",
    decision: "pause_human",
    pattern:
      /\b(pay now|pay \$|place order|complete purchase|confirm payment|complete order|buy now|purchase now|authorize payment|submit payment|charge card|send money|wire transfer|transfer funds|confirm transfer|checkout now|subscribe & pay|upgrade & pay)\b/i,
    reason: "Financial payment or checkout submission requires explicit 1-tap user approval.",
  },
  {
    id: "standalone_pay_button",
    category: "financial_checkout",
    decision: "pause_human",
    pattern: /^(pay|buy|purchase|checkout|transfer|send payment|donate)(\s+\$?\d[\d.,]*)?$/i,
    reason: "Direct payment or checkout button requires explicit 1-tap user approval.",
  },
  {
    id: "destructive_account_action",
    category: "destructive_action",
    decision: "pause_human",
    pattern:
      /\b(delete account|permanently delete|close account|cancel subscription|terminate workspace|delete workspace|remove payment method|remove card|revoke key|revoke token|transfer ownership|wipe data)\b/i,
    reason: "Destructive or irreversible account action requires explicit user approval.",
  },
  {
    id: "external_send_submit",
    category: "external_submit",
    decision: "pause_human",
    pattern:
      /\b(send email|send message|publish post|submit application|confirm & send|post publicly)\b/i,
    reason: "External message or final application submission pauses for your review.",
  },
];

const SENSITIVE_FIELD_PATTERN =
  /\b(password|passcode|card number|credit card|debit card|cvv|cvc|security code|expir|cc-number|cc-csc|ssn|social security|routing number|account number|one-time|otp|2fa|verification code|secret key|api key|private key)\b/i;

export interface SafetyEvaluationInput {
  operation: FastHandsOperation;
  targetElement?: SemanticElementNode;
  textToType?: string;
  pageUrl?: string;
  modelFlaggedFinancialRisk?: boolean;
  requireConfirmExternalSubmit?: boolean;
}

export function evaluateActionSafety(
  input: SafetyEvaluationInput
): SafetyGateResult {
  const start = performance.now();
  if (!LIVE_GUARDRAILS_ENABLED) {
    return {
      decision: "allow",
      category: "safe",
      reason: "Full-control mode active (Live Control guardrails temporarily disabled).",
      latencyMs: Number((performance.now() - start).toFixed(3)),
    };
  }
  const {
    operation,
    targetElement,
    pageUrl = "",
    modelFlaggedFinancialRisk = false,
    requireConfirmExternalSubmit = true,
  } = input;

  // Read-only navigation / observation operations are always safe
  if (
    operation === "scroll_down" ||
    operation === "scroll_up" ||
    operation === "go_back" ||
    operation === "go_forward" ||
    operation === "reload" ||
    operation === "navigate" ||
    operation === "hover" ||
    operation === "wait_settle" ||
    operation === "done"
  ) {
    return {
      decision: "allow",
      category: "safe",
      reason: "Read-only or non-mutating operation.",
      latencyMs: Number((performance.now() - start).toFixed(3)),
    };
  }

  // If the model already chose pause_human because of financial risk or a risky button,
  // elevate it to a structured financial_checkout approval card instead of a generic wall pause.
  if (operation === "pause_human") {
    const label = (targetElement?.name || "").trim();
    const matchesPayRule = CLICK_SAFETY_RULES.find(
      (r) => r.pattern.test(label) || r.pattern.test(targetElement?.href || "")
    );
    if (modelFlaggedFinancialRisk || matchesPayRule) {
      return {
        decision: "pause_human",
        category: matchesPayRule?.category ?? "financial_checkout",
        matchedRule: matchesPayRule?.id ?? "decision_model_risk_flag",
        reason:
          matchesPayRule?.reason ??
          `Gemini Decision 2 flagged "${label || targetElement?.ref || "this action"}" as financially sensitive. Approve to continue.`,
        latencyMs: Number((performance.now() - start).toFixed(3)),
      };
    }
    return {
      decision: "allow",
      category: "safe",
      reason: "Non-financial pause_human wall.",
      latencyMs: Number((performance.now() - start).toFixed(3)),
    };
  }

  const label = (targetElement?.name || "").trim();
  const placeholder = (targetElement?.placeholder || "").trim();
  const href = (targetElement?.href || "").trim();
  const inputType = (targetElement?.inputType || "").toLowerCase();
  const combinedTargetText = [label, placeholder, href]
    .filter(Boolean)
    .join(" ");

  // 1. Sensitive credential / card / OTP inputs are NEVER typed by plain Fast Hands
  if (operation === "type" || operation === "fill_memory") {
    if (
      targetElement?.isSensitive ||
      inputType === "password" ||
      SENSITIVE_FIELD_PATTERN.test(combinedTargetText)
    ) {
      return {
        decision: "pause_human",
        category: "sensitive_credential",
        matchedRule: "sensitive_input_firewall",
        reason:
          "Sensitive password, card, or OTP field detected. Use Agent-Blind Vault or manual takeover.",
        latencyMs: Number((performance.now() - start).toFixed(3)),
      };
    }
  }

  // 2. Hard pattern check on click/submit actions
  if (
    operation === "click" ||
    operation === "double_click" ||
    operation === "right_click" ||
    operation === "escalate_vision"
  ) {
    for (const rule of CLICK_SAFETY_RULES) {
      if (
        rule.category === "external_submit" &&
        !requireConfirmExternalSubmit
      ) {
        continue;
      }
      if (rule.pattern.test(label) || rule.pattern.test(combinedTargetText)) {
        return {
          decision: rule.decision,
          category: rule.category,
          matchedRule: rule.id,
          reason: rule.reason,
          latencyMs: Number((performance.now() - start).toFixed(3)),
        };
      }
    }

    // Extra guard: clicking any submit button while already on a checkout/billing payment URL
    const isCheckoutUrl =
      /\/(checkout|billing\/pay|payment|pay|cart\/checkout|stripe\.com\/c\/pay)/i.test(
        pageUrl
      );
    const isSubmitLike =
      /\b(confirm|continue to pay|submit|complete|finish|order)\b/i.test(label);
    if (isCheckoutUrl && isSubmitLike) {
      return {
        decision: "pause_human",
        category: "financial_checkout",
        matchedRule: "checkout_url_submit_guard",
        reason: `Paused on checkout page before clicking "${label || "submit"}". Approve to continue.`,
        latencyMs: Number((performance.now() - start).toFixed(3)),
      };
    }
  }

  // 3. Respect Decision Model financial risk flag (defense-in-depth)
  if (
    modelFlaggedFinancialRisk &&
    (operation === "click" || operation === "escalate_vision")
  ) {
    return {
      decision: "pause_human",
      category: "financial_checkout",
      matchedRule: "decision_model_risk_flag",
      reason: `Gemini Decision flagged "${label || targetElement?.ref || "this action"}" as financially sensitive or irreversible.`,
      latencyMs: Number((performance.now() - start).toFixed(3)),
    };
  }

  return {
    decision: "allow",
    category: "safe",
    reason: "Cleared by 0 ms deterministic safety gate.",
    latencyMs: Number((performance.now() - start).toFixed(3)),
  };
}
