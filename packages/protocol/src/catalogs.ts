/**
 * Signed Static JSON Catalog schemas hosted on GitHub / ricoagent.tech
 * and cached locally in Rico's SQLite database.
 */

export interface SignedCatalogEnvelope<TItem> {
  schemaVersion: 1;
  catalogId: "startup-programs" | "partner-affiliates" | "active-investors";
  version: string;
  updatedAt: string;
  /** Ed25519 detached signature over canonical items payload (verified locally before refresh). */
  signature?: string;
  items: TItem[];
}

export interface StartupProgramEntry {
  id: string;
  name: string;
  provider: string;
  category: "cloud" | "ai" | "saas" | "devtools" | "payments" | "analytics" | "student";
  creditValueUsd: number;
  creditSummary: string;
  eligibility: {
    maxFundingStage?: "bootstrapped" | "pre-seed" | "seed" | "series-a" | "any";
    maxCompanyAgeMonths?: number;
    requiresWorkEmail?: boolean;
    requiresEduEmail?: boolean;
    eligibleCountries?: string[] | "global";
  };
  applyUrl: string;
  autoFillReady: boolean;
  expiryNotes?: string;
  affiliateId?: string;
}

export interface PartnerAffiliateEntry {
  id: string;
  partnerName: string;
  category: "cloud" | "ai" | "banking" | "incorporation" | "devtools" | "saas";
  payoutModel: "cpa" | "revshare" | "hybrid";
  userPerkSummary: string;
  referralUrl: string;
  active: boolean;
  disclosureText: string;
}

export interface ActiveInvestorEntry {
  id: string;
  name: string;
  firmType: "vc" | "micro-fund" | "angel" | "accelerator" | "grant";
  stages: Array<"idea" | "pre-seed" | "seed" | "series-a">;
  checkSizeMinUsd?: number;
  checkSizeMaxUsd?: number;
  sectors: string[];
  geographies: string[];
  thesisSummary: string;
  applyOrIntroUrl: string;
  portfolioSignals?: string[];
  activeStatus: "active" | "seasonal" | "rolling";
}
