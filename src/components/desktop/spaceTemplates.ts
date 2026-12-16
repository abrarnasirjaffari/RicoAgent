import type {
  DesktopGoal,
  DesktopIdea,
  DesktopSpace,
  SpaceTemplateId,
} from "./types";

export interface SpaceTemplateDefinition {
  id: SpaceTemplateId;
  name: string;
  role: Exclude<DesktopSpace["role"], "Custom">;
  badge: string;
  shortDesc: string;
  subtitle: string;
  cfoEmail: string;
  theme: DesktopSpace["theme"];
  kicker: string;
  icon: DesktopSpace["icon"];
  iconColor: string;
  defaultCeiling: number;
  metrics: Array<{ label: string; value: string }>;
}

export const SPACE_TEMPLATES: SpaceTemplateDefinition[] = [
  {
    id: "personal-finance",
    name: "Personal Finance",
    role: "Personal Finance",
    badge: "Everyday",
    shortDesc: "Bills calendar, free-trial auto-killer & FX leak detector",
    subtitle:
      "Bills calendar, free-trial auto-killer, USD ↔ PKR FX leak detector, and safe-to-spend budget.",
    cfoEmail: "finance@personal.local",
    theme: "forest",
    kicker: "PERSONAL FINANCE · PRIVATE ON-DEVICE",
    icon: "wallet",
    iconColor: "#059669",
    defaultCeiling: 300,
    metrics: [
      { label: "Safe to spend", value: "$420" },
      { label: "Upcoming bills", value: "4" },
      { label: "Active trials", value: "2" },
    ],
  },
  {
    id: "company-cfo",
    name: "Company CFO",
    role: "Company CFO",
    badge: "Startups",
    shortDesc: "Burn rate, 100 startup credit programs & 200 active investors",
    subtitle:
      "Startup burn rate, Stripe & AWS bills, 100 startup credit programs, and investor outreach.",
    cfoEmail: "rico@yourcompany.com",
    theme: "navy",
    kicker: "COMPANY CFO SPACE · ISOLATED LEDGER",
    icon: "briefcase",
    iconColor: "#2563EB",
    defaultCeiling: 500,
    metrics: [
      { label: "Monthly SaaS burn", value: "$1,840" },
      { label: "Matched credits", value: "$222,000" },
      { label: "Active mandates", value: "6" },
    ],
  },
  {
    id: "student-hub",
    name: "Student Hub",
    role: "Student",
    badge: "Students",
    shortDesc: ".edu perks, grants & hackathons, weekly allowance cap",
    subtitle:
      ".edu freebies & student packs, grants and hackathons radar, weekly allowance cap, and bill splits.",
    cfoEmail: "student@rico.local",
    theme: "linen",
    kicker: "STUDENT PACK · .EDU PERKS & GRANTS",
    icon: "graduation-cap",
    iconColor: "#D97706",
    defaultCeiling: 100,
    metrics: [
      { label: "Perks claimed", value: "5" },
      { label: "Weekly allowance", value: "$45 left" },
      { label: "Open grants", value: "8" },
    ],
  },
  {
    id: "freelancer-hub",
    name: "Freelancer & Creator",
    role: "Freelancer",
    badge: "Solo Pro",
    shortDesc: "Client invoices, overdue chaser, Wise/Payoneer FX & tax savings",
    subtitle:
      "Client invoicing, polite overdue payment reminders, international FX comparison, and quarterly tax set-aside.",
    cfoEmail: "billing@freelance.local",
    theme: "slate",
    kicker: "FREELANCER SPACE · CLIENT BILLING & FX",
    icon: "calendar-days",
    iconColor: "#7C3AED",
    defaultCeiling: 400,
    metrics: [
      { label: "Unpaid invoices", value: "2" },
      { label: "Tax reserve", value: "20%" },
      { label: "FX saved", value: "$68/mo" },
    ],
  },
];

export function createSpaceFromTemplate(
  templateId: SpaceTemplateId,
  customName?: string
): DesktopSpace {
  const tpl =
    SPACE_TEMPLATES.find((t) => t.id === templateId) ?? SPACE_TEMPLATES[0];
  return {
    id: tpl.id,
    templateId: tpl.id,
    name: customName?.trim() || tpl.name,
    role: tpl.role,
    subtitle: tpl.subtitle,
    cfoEmail: tpl.cfoEmail,
    theme: tpl.theme,
    kicker: tpl.kicker,
    icon: tpl.icon,
    iconColor: tpl.iconColor,
    metrics: tpl.metrics,
    updatedAt: "Just now",
  };
}

export function createBlankCustomSpace(
  name: string,
  theme: DesktopSpace["theme"] = "slate",
  icon: DesktopSpace["icon"] = "shopping-bag"
): DesktopSpace {
  const cleaned = name.trim() || "New Space";
  const slug = cleaned
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const colorByTheme: Record<DesktopSpace["theme"], string> = {
    navy: "#2563EB",
    forest: "#059669",
    linen: "#D97706",
    slate: "#7C3AED",
  };

  return {
    id: `space-${Date.now()}`,
    name: cleaned,
    role: "Custom",
    subtitle:
      "Isolated local space with its own chat context, receipts, budget guardrail, and MEMORY.md rules.",
    cfoEmail: `${slug || "space"}@rico.local`,
    theme,
    kicker: "CUSTOM SPACE · ISOLATED LEDGER",
    icon,
    iconColor: colorByTheme[theme],
    metrics: [
      { label: "Month spend", value: "$0" },
      { label: "Saved docs", value: "0" },
      { label: "Active rules", value: "1" },
    ],
    updatedAt: "Just now",
  };
}

/**
 * Generates clean, non-mixed starter Ideas strictly matching the Space(s) the user picked.
 */
export function buildIdeasForTemplates(
  templateIds: SpaceTemplateId[]
): DesktopIdea[] {
  const picked = new Set(
    templateIds.length > 0 ? templateIds : (["personal-finance"] as SpaceTemplateId[])
  );
  const ideas: DesktopIdea[] = [];

  if (picked.has("personal-finance")) {
    ideas.push(
      {
        id: "idea-trial-killer",
        title: "Before free trials renew, I can time cancellations and alerts",
        description:
          "I log every trial expiry from your receipts, remind you on WhatsApp or Telegram 24 hours ahead, and prepare cancellation steps before any card gets billed.",
        group: "favorites",
        impactLabel: "Zero surprises",
        icon: "ticket",
      },
      {
        id: "idea-price-drop",
        title: "I can get you money back when a tracked price drops",
        description:
          "Forward an order confirmation and I watch retailer and card price-protection windows automatically, alerting you the moment a refund claim opens.",
        group: "favorites",
        impactLabel: "Auto-watch",
        icon: "coins",
      },
      {
        id: "idea-fx-leaks",
        title: "I can spot hidden USD ↔ PKR card conversion leaks",
        description:
          "I compare the rate charged on Wise, Payoneer, and local bank cards against mid-market FX so you always know which card costs the least.",
        group: "productivity",
        impactLabel: "Cut FX fees",
        icon: "card",
      }
    );
  }

  if (picked.has("company-cfo")) {
    ideas.push(
      {
        id: "idea-burn-board",
        title: "Before tomorrow morning, I can prep your live SaaS burn board",
        description:
          "I pull recurring subscriptions from Stripe, AWS, and Gmail receipts into a single monthly ledger, flag idle seats, and surface the top cancellations.",
        group: "favorites",
        impactLabel: "Save ~$340/mo",
        icon: "bar-chart",
      },
      {
        id: "idea-cloud-credits",
        title: "I can draft your Top 12 startup credit applications",
        description:
          "Using your MEMORY.md profile, I prepare copy-ready answers for AWS Activate, Google Cloud, Cloudflare, and Vercel—pausing so you review before submit.",
        group: "favorites",
        impactLabel: "+$25k credits",
        icon: "clipboard",
      },
      {
        id: "idea-invoice-chaser",
        title: "I can chase overdue client invoices every Friday automatically",
        description:
          "I track unpaid receivables in your local SQLite ledger and prepare polite follow-up drafts from your CFO mailbox—waiting for your 1-tap approval.",
        group: "productivity",
        impactLabel: "Faster cash flow",
        icon: "envelope",
      }
    );
  }

  if (picked.has("student-hub")) {
    ideas.push(
      {
        id: "idea-edu-pack",
        title: "I can claim your .edu developer & design student packs",
        description:
          "I check eligibility and pre-fill GitHub Student Pack, Figma Education, Notion Plus, and JetBrains free student licenses in your browser.",
        group: "favorites",
        impactLabel: "$200k+ perks",
        icon: "clipboard",
      },
      {
        id: "idea-grants-radar",
        title: "I can match open scholarships, student grants & hackathons",
        description:
          "I filter active student grants and upcoming hackathons matching your skills so you can apply in minutes without missing deadlines.",
        group: "favorites",
        impactLabel: "Open grants",
        icon: "coins",
      },
      {
        id: "idea-roommate-split",
        title: "I can track roommate bill splits & weekly pocket money",
        description:
          "Drop a quick chat or receipt photo and I keep a simple running balance of shared groceries, Wi-Fi, and your safe-to-spend weekly allowance.",
        group: "productivity",
        impactLabel: "Stay on budget",
        icon: "ticket",
      }
    );
  }

  if (picked.has("freelancer-hub")) {
    ideas.push(
      {
        id: "idea-freelance-chase",
        title: "I can generate client PDF invoices & chase late payments",
        description:
          "Draft clean client invoices in RICO-DOC and queue polite Friday payment follow-ups that wait for your 1-tap approval before sending.",
        group: "favorites",
        impactLabel: "Paid on time",
        icon: "envelope",
      },
      {
        id: "idea-freelance-fx",
        title: "I can compare Wise vs Payoneer payout fees on every client wire",
        description:
          "Spot hidden spread markups when converting USD/EUR client payments into local currency so you keep more of every invoice.",
        group: "productivity",
        impactLabel: "Lower FX fees",
        icon: "card",
      }
    );
  }

  return ideas;
}

/**
 * Generates clean, non-mixed starter Goals strictly matching the Space(s) the user picked.
 */
export function buildGoalsForTemplates(
  templateIds: SpaceTemplateId[],
  monthlyCeiling: number
): DesktopGoal[] {
  const picked = new Set(
    templateIds.length > 0 ? templateIds : (["personal-finance"] as SpaceTemplateId[])
  );
  const goals: DesktopGoal[] = [];

  if (picked.has("personal-finance")) {
    goals.push(
      {
        id: "goal-monthly-savings",
        title: "Monthly Savings Target",
        subtitle: `On track · Guardrail set to $${monthlyCeiling}/mo`,
        category: "Personal",
        progress: 65,
        targetLabel: `$${monthlyCeiling} / mo`,
        status: "tracking",
        updatedAt: "Today",
      },
      {
        id: "goal-zero-surprise-trials",
        title: "Zero Surprise Trial Charges",
        subtitle: "Watching 2 active free trials · 3-day alert enabled",
        category: "Savings",
        progress: 80,
        targetLabel: "Auto-protected",
        status: "tracking",
        updatedAt: "Today",
      }
    );
  }

  if (picked.has("company-cfo")) {
    goals.push(
      {
        id: "goal-saas-cap",
        title: "Monthly SaaS Spend Cap",
        subtitle: `Tracking under $${monthlyCeiling}/mo guardrail`,
        category: "Savings",
        progress: 68,
        targetLabel: `$${monthlyCeiling} / mo`,
        status: "tracking",
        updatedAt: "Today",
      },
      {
        id: "goal-cloud-credits",
        title: "Claim $50,000 in Startup Cloud Credits",
        subtitle: "AWS Activate, Google Cloud & PostHog ready to auto-fill",
        category: "Credits",
        progress: 30,
        targetLabel: "$50,000 credits",
        status: "tracking",
        updatedAt: "Today",
      }
    );
  }

  if (picked.has("student-hub")) {
    goals.push(
      {
        id: "goal-student-pack",
        title: "Claim Core .edu Student Freebies",
        subtitle: "GitHub Student Pack, Figma, Notion & JetBrains matched",
        category: "Credits",
        progress: 40,
        targetLabel: "5 packs",
        status: "tracking",
        updatedAt: "Today",
      },
      {
        id: "goal-weekly-allowance",
        title: "Stay Within Weekly Pocket-Money Cap",
        subtitle: `Guarded under $${monthlyCeiling}/mo total spend`,
        category: "Personal",
        progress: 72,
        targetLabel: `$${monthlyCeiling} / mo`,
        status: "tracking",
        updatedAt: "Today",
      }
    );
  }

  if (picked.has("freelancer-hub")) {
    goals.push({
      id: "goal-tax-reserve",
      title: "Set Aside 20% Tax Reserve From Invoices",
      subtitle: "Tracking across local receipts and client payouts",
      category: "Runway",
      progress: 50,
      targetLabel: "20% reserve",
      status: "tracking",
      updatedAt: "Today",
    });
  }

  goals.push({
    id: "goal-guardrails-active",
    title: "Enable Local Guardrails & OS Keychain Vault",
    subtitle: "20% price-spike hold and 1-tap payment approval active",
    category: "Runway",
    progress: 100,
    targetLabel: "Completed",
    status: "completed",
    updatedAt: "Completed today",
  });

  return goals;
}
