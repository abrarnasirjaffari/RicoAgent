/**
 * Test Suite for Modular SKILL.md Parser & Runtime Injector
 * Run with tsx or node
 */

import fs from "fs";
import path from "path";
import { parseSkillMarkdown } from "./parser";
import { skillRegistry } from "./registry";
import { skillInjector } from "./injector";

export async function runSkillTests(): Promise<{
  passed: number;
  failed: number;
  results: Array<{ name: string; success: boolean; error?: string }>;
}> {
  const results: Array<{ name: string; success: boolean; error?: string }> = [];

  function assert(condition: boolean, message: string) {
    if (!condition) {
      throw new Error(`Assertion failed: ${message}`);
    }
  }

  const testCases: Array<{ name: string; fn: () => void | Promise<void> }> = [
    {
      name: "1. Parse standard SKILL.md with YAML frontmatter",
      fn: () => {
        const raw = `---
id: crypto-yield-audit
name: Crypto Yield & Staking Auditor
description: Audits DeFi yields and tokenized cash buffers.
category: finance
persona: founder
version: 2.1.0
triggers:
  - staking yield
  - crypto treasury
  - defi audit
toolsRequired:
  - verify_web_price
  - execute_paypal_payment
---

## Instructions
1. Inspect smart contract APYs.
2. Check slippage and liquidity depth.

## Rules
- Never allocate more than 15% to unaudited protocols.
- Flag high-volatility token payouts.

## Few-Shot Examples
### Example 1
User: Can you check staking yield on Solana?
Thought: User wants a DeFi audit.
Assistant: Staking audit complete. Average risk-adjusted yield is 6.8%.
`;
        const skill = parseSkillMarkdown(raw);
        assert(skill.metadata.id === "crypto-yield-audit", "ID matches");
        assert(skill.metadata.name === "Crypto Yield & Staking Auditor", "Name matches");
        assert(skill.metadata.category === "finance", "Category matches");
        assert(skill.metadata.persona === "founder", "Persona matches");
        assert(skill.metadata.triggers.includes("staking yield"), "Trigger parsed");
        assert(skill.rules.length === 2, "Rules count matches 2");
        assert(skill.fewShotExamples.length === 1, "Example parsed");
        assert(skill.enabled === true, "Default enabled is true");
      },
    },
    {
      name: "2. Parse header-based SKILL.md without YAML frontmatter",
      fn: () => {
        const raw = `# Freelance Invoice Follow-up
Description: Automated reminders for overdue client invoices.

## Triggers
- unpaid invoice
- late payment
- client reminder

## Rules
- Only send reminders after net-30 has passed.
- Maintain professional and courteous tone.

## Instructions
Send respectful payment links via PayPal Invoicing.
`;
        const skill = parseSkillMarkdown(raw);
        assert(skill.metadata.name.includes("Freelance Invoice Follow-up"), "Header name extracted");
        assert(skill.metadata.triggers.includes("unpaid invoice"), "Markdown triggers extracted");
        assert(skill.rules.length === 2, "Rules extracted");
      },
    },
    {
      name: "3. Skill Registry operations",
      fn: () => {
        skillRegistry.reset();
        const initialCount = skillRegistry.getAllSkills().length;
        assert(initialCount >= 3, "Built-in skills registered on boot");

        const testSkillRaw = `---
id: test-temp-skill
name: Temporary Test Skill
description: Testing registry additions.
category: custom
triggers:
  - test query
---
Instructions here.
`;
        const created = skillRegistry.registerSkillFromMarkdown(testSkillRaw);
        assert(created.metadata.id === "test-temp-skill", "Created skill has right ID");
        assert(skillRegistry.getSkill("test-temp-skill") !== undefined, "Retrieved from registry");

        // Toggle enabled
        skillRegistry.setSkillEnabled("test-temp-skill", false);
        const disabled = skillRegistry.getSkill("test-temp-skill");
        assert(disabled?.enabled === false, "Skill successfully disabled");

        // Filter enabled only
        const enabledOnly = skillRegistry.getAllSkills({ enabledOnly: true });
        assert(!enabledOnly.some((s) => s.metadata.id === "test-temp-skill"), "Disabled excluded");

        // Remove
        const removed = skillRegistry.unregisterSkill("test-temp-skill");
        assert(removed === true, "Skill unregistered");
        assert(skillRegistry.getSkill("test-temp-skill") === undefined, "Skill no longer exists");
      },
    },
    {
      name: "4. Skill Injector matching & confidence scoring",
      fn: () => {
        skillRegistry.reset();

        // Should match startup credits skill
        const startupMatches = skillInjector.matchSkills(
          "I am starting a company and need PostHog credit and AWS Activate",
          { persona: "founder" }
        );
        assert(startupMatches.length > 0, "Matches startup query");
        assert(startupMatches[0].skill.metadata.id === "startup-credit-grant", "Top match is startup credit");
        assert(startupMatches[0].score >= 0.5, "Confidence score is strong");

        // Should match student discount skill
        const studentMatches = skillInjector.matchSkills(
          "Do you have a student discount for Spotify and university pricing?",
          { persona: "student" }
        );
        assert(studentMatches.length > 0, "Matches student query");
        assert(studentMatches[0].skill.metadata.id === "student-discount-enforcer", "Top match is student discount");

        // Should match SaaS renewal & zombie seats skill
        const renewalMatches = skillInjector.matchSkills(
          "Help me audit our upcoming saas renewal and remove unused zombie seats before annual lock-in"
        );
        assert(renewalMatches.length > 0, "Matches SaaS renewal query");
        assert(renewalMatches[0].skill.metadata.id === "saas-renewal-negotiator", "Top match is saas-renewal-negotiator");

        // Unrelated query should not match
        const unrelatedMatches = skillInjector.matchSkills("The quick brown fox jumps over the lazy dog");
        assert(unrelatedMatches.length === 0, "No false positive matches");
      },
    },
    {
      name: "5. Prompt injection formatting conforms to zero-asterisk rules",
      fn: () => {
        skillRegistry.reset();
        const injection = skillInjector.injectSkills("Can I write off my AWS and software subscriptions for tax deduction?", {
          persona: "freelancer",
        });

        assert(injection.activeSkills.length > 0, "Tax skill matched");
        assert(injection.injectedPrompt.includes("DYNAMICALLY INJECTED DOMAIN SKILLS"), "Section header exists");
        assert(injection.injectedPrompt.includes("TAX DEDUCTION"), "Skill name included");

        // Verify Anas's rule: zero markdown asterisks
        assert(!injection.injectedPrompt.includes("**"), "No double asterisks in prompt");
        assert(!injection.injectedPrompt.includes("* "), "No asterisk bullet points");
      },
    },
    {
      name: "6. Organized skills/ directory (core, finance-ops, founder-playbooks) loads cleanly",
      fn: () => {
        skillRegistry.reset();
        const expectedIds = [
          "startup-credit-grant",
          "student-discount-enforcer",
          "student-free-tools",
          "tax-deduction-ocr",
          "saas-renewal-negotiator",
          "annual-vs-monthly-audit",
          "onboarding-budget-setup",
          "payment-reconciler",
          "monthly-spend-closer",
          "saas-unit-economics",
          "invoice-statement-auditor",
          "freelancer-cashflow",
          "cloud-ai-cost-hygiene",
          "cloud-credit-domino",
        ];

        for (const id of expectedIds) {
          const found = skillRegistry.getSkill(id);
          assert(found !== undefined, `Expected skill '${id}' to be loaded from skills/ directory`);
          assert(found?.metadata.author === "Rico Team", `Skill '${id}' has clean Rico Team authorship`);
        }

        // Match founder domino chain playbook
        const dominoMatches = skillInjector.matchSkills(
          "We got rejected from AWS $1000 tier, how do we use the partner chain and NVIDIA Inception for 25k GCP?",
          { persona: "founder" }
        );
        assert(dominoMatches.length > 0, "Matches founder credit domino playbook");
        assert(dominoMatches[0].skill.metadata.id === "cloud-credit-domino", "Top match is cloud-credit-domino");
        assert(
          dominoMatches[0].skill.instructions.toLowerCase().includes("skip depot completely"),
          "Includes stack-aware skipping rule for unneeded tools like Depot"
        );

        // Match finance-ops payment reconciler
        const reconMatches = skillInjector.matchSkills(
          "Please reconcile payment mismatches and check for a double charge ledger break"
        );
        assert(reconMatches.length > 0 && reconMatches[0].skill.metadata.id === "payment-reconciler", "Matches payment-reconciler");

        // Match student free-tools & credits playbook
        const studentToolsMatches = skillInjector.matchSkills(
          "How do I claim GitHub Student Pack, JetBrains student, Figma education, and student cloud credits?",
          { persona: "student" }
        );
        assert(
          studentToolsMatches.length > 0 && studentToolsMatches[0].skill.metadata.id === "student-free-tools",
          "Matches student-free-tools"
        );
        const studentToolsInstructions = studentToolsMatches[0].skill.instructions.toLowerCase();
        assert(studentToolsInstructions.includes("eligibility"), "Includes eligibility checklist");
        assert(studentToolsInstructions.includes("verification"), "Includes verification steps");
        assert(studentToolsInstructions.includes("graduation"), "Includes post-graduation renewal-trap warnings");

        // Match freelancer cashflow playbook
        const freelancerMatches = skillInjector.matchSkills(
          "Help me split irregular income into a tax reserve bucket, emergency buffer, and check multi-currency invoice FX fees",
          { persona: "freelancer" }
        );
        assert(
          freelancerMatches.length > 0 && freelancerMatches[0].skill.metadata.id === "freelancer-cashflow",
          "Matches freelancer-cashflow"
        );
        const freelancerInstructions = freelancerMatches[0].skill.instructions.toLowerCase();
        assert(freelancerInstructions.includes("tax reserve"), "Includes tax reserve bucket");
        assert(freelancerInstructions.includes("emergency buffer"), "Includes emergency buffer bucket");
        assert(freelancerInstructions.includes("fx"), "Includes multi-currency FX fee reminders");

        // Match cloud & AI API cost-cutting checklist
        const cloudCostMatches = skillInjector.matchSkills(
          "Help with cloud cost cutting, runaway token spend, idle cloud vm, and aws billing alert setup",
          { persona: "founder" }
        );
        assert(
          cloudCostMatches.length > 0 && cloudCostMatches[0].skill.metadata.id === "cloud-ai-cost-hygiene",
          "Matches cloud-ai-cost-hygiene"
        );
        const cloudCostInstructions = cloudCostMatches[0].skill.instructions.toLowerCase();
        for (const provider of ["aws", "gcp", "vercel", "supabase", "openai", "anthropic", "gemini"]) {
          assert(cloudCostInstructions.includes(provider), `Includes ${provider} billing checklist`);
        }

        // Match annual vs monthly subscription audit playbook
        const annualAuditMatches = skillInjector.matchSkills(
          "Run an annual vs monthly billing audit to see if switching to annual is worth it with break-even subscription math"
        );
        assert(
          annualAuditMatches.length > 0 && annualAuditMatches[0].skill.metadata.id === "annual-vs-monthly-audit",
          "Matches annual-vs-monthly-audit"
        );
        const annualAuditInstructions = annualAuditMatches[0].skill.instructions.toLowerCase();
        assert(annualAuditInstructions.includes("break-even"), "Includes break-even math");
        assert(annualAuditInstructions.includes("6") && annualAuditInstructions.includes("15%"), "Includes >6 months and >=15% rules");

        // Match first-time budget rules & spending guardrails onboarding playbook
        const onboardingMatches = skillInjector.matchSkills(
          "I am new to Rico. Help me set up my budget rules and starter guardrails"
        );
        assert(
          onboardingMatches.length > 0 && onboardingMatches[0].skill.metadata.id === "onboarding-budget-setup",
          "Matches onboarding-budget-setup"
        );
        const onboardingInstructions = onboardingMatches[0].skill.instructions.toLowerCase();
        assert(onboardingInstructions.includes("home currency"), "Asks for home currency");
        assert(onboardingInstructions.includes("top 5 recurring bills"), "Asks for top 5 recurring bills");
        assert(onboardingInstructions.includes("alert threshold"), "Asks for alert threshold");
        assert(onboardingInstructions.includes("template"), "Includes sample mandate templates");

        // Verify skills/TEMPLATE.md exists, parses cleanly, and is not auto-loaded as a live skill
        const templatePath = path.resolve(process.cwd(), "skills", "TEMPLATE.md");
        assert(fs.existsSync(templatePath), "skills/TEMPLATE.md exists");
        const templateRaw = fs.readFileSync(templatePath, "utf-8");
        const parsedTemplate = parseSkillMarkdown(templateRaw, templatePath);
        assert(parsedTemplate.metadata.id === "your-skill-slug", "TEMPLATE.md frontmatter ID parses cleanly");
        assert(parsedTemplate.rules.length >= 3, "TEMPLATE.md includes example rules");
        assert(parsedTemplate.fewShotExamples.length >= 1, "TEMPLATE.md includes a few-shot example");
        assert(!templateRaw.includes("**") && !templateRaw.includes("* "), "TEMPLATE.md conforms to zero-asterisk rule");
        assert(
          skillRegistry.getSkill("your-skill-slug") === undefined,
          "TEMPLATE.md is not auto-registered as a live runtime skill"
        );
      },
    },
  ];

  let passed = 0;
  let failed = 0;

  for (const tc of testCases) {
    try {
      await tc.fn();
      results.push({ name: tc.name, success: true });
      passed++;
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      results.push({ name: tc.name, success: false, error: errorMsg });
      failed++;
    }
  }

  return { passed, failed, results };
}

// Allow CLI direct execution
if (process.argv[1]?.includes("test")) {
  runSkillTests().then((res) => {
    console.log(`\n=== SKILL RUNTIME INJECTOR TEST RESULTS ===`);
    console.log(`Passed: ${res.passed}/${res.passed + res.failed}`);
    for (const r of res.results) {
      console.log(`${r.success ? "✅" : "❌"} ${r.name}`);
      if (r.error) {
        console.error(`   Error: ${r.error}`);
      }
    }
    process.exit(res.failed > 0 ? 1 : 0);
  });
}
