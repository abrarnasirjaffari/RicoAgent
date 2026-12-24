# Rico Modular Skills Directory (`skills/`)

Rico automatically discovers and loads every `SKILL.md` file inside `skills/` at runtime via `SkillRegistry` (`src/lib/skills/registry.ts`). All skills in this directory are 100% open-source, native to Rico, and visible in Rico's in-app Skill Store.

## Folder Structure

```text
skills/
├── TEMPLATE.md                   # Copy-paste starter template for new community playbooks
├── core/                         # Core spending, savings, tax & renewal guardrails
│   ├── startup-pitch/            # Startup Credit & Grant Application Drafter
│   ├── student-discount/         # Student 50% Discount Enforcer
│   ├── student-free-tools/       # Student Free-Tools & Credits Playbook
│   ├── tax-deduction-ocr/        # IRS Schedule C Tax Deduction Classifier
│   ├── saas-renewal-negotiator/  # Annual Lock-In & Zombie Seat Negotiator
│   ├── annual-vs-monthly-audit/  # Annual vs Monthly Break-Even & Lock-In Auditor
│   └── onboarding-budget-setup/  # First-Time Budget Rules & Starter Guardrails Guide
│
├── finance-ops/                  # Autonomous FinOps, reconciliation & runway auditing
│   ├── payment-reconciler/       # PayPal, card & mandate variance reconciler
│   ├── monthly-spend-closer/     # Month-end close, accruals & variance commentary
│   ├── saas-unit-economics/      # Burn rate, runway & AI/cloud gross margin modeler
│   ├── invoice-statement-auditor/# Line-item math, rate & billing error auditor
│   ├── freelancer-cashflow/      # Irregular income buckets, emergency fund & FX fee guide
│   └── cloud-ai-cost-hygiene/    # Cloud & AI API billing alerts and waste checklist
│
└── founder-playbooks/            # Real-world founder credit chains & approval patterns
    └── cloud-credit-domino/      # Stack-filtered partner chain ($50k PostHog -> $25k AWS & GCP)
```

## How Founder Playbooks Work

Skills inside `founder-playbooks/` encode battle-tested application sequences and partner-bridge routes that standard search results miss:

1. **Stack-Aware Filtering:** Rico checks what the startup actually builds first and **completely skips** any perk or tool the startup does not need (for example, skipping Docker/CI credits like Depot if the team does not use containers).
2. **Partner Domino Routing:** Instead of sending founders into high-rejection cold tiers (such as cold $1k AWS applications or $2k bootstrapped GCP caps), Rico routes founders through high-approval partner bridges (PostHog, Retool, Zendesk for Startups, NVIDIA Inception).
3. **Zero-Burn Mandate Protection:** Once credits are unlocked, Rico sets `$0.00` budget mandates and pre-expiration reminders so free credits never turn into surprise charges.

## Worked Example

Before writing your first playbook, inspect a real, merged community playbook to see how frontmatter, rules, and few-shot examples fit together:

- [`skills/finance-ops/freelancer-cashflow/SKILL.md`](./finance-ops/freelancer-cashflow/SKILL.md) — Splits irregular freelancer income into Tax Reserve, Fixed Bills, Emergency Buffer, and Safe-to-Spend buckets with multi-currency FX fee reminders.

## Frontmatter Schema Reference

Every `SKILL.md` starts with YAML frontmatter parsed by `src/lib/skills/parser.ts`:

| Field | Required | Allowed Values / Format |
| --- | --- | --- |
| `id` | Yes | Lowercase kebab-case slug matching the folder name (e.g., `freelancer-cashflow`) |
| `name` | Yes | Human-readable playbook title |
| `description` | Yes | Concise 1-sentence summary shown in the Skill Store |
| `author` | Yes | `Rico Team` (or your contributor handle for community packs) |
| `category` | Yes | `finance`, `startup`, `student`, `tax`, `commerce`, `contract`, or `custom` |
| `persona` | Yes | `all`, `founder`, `student`, `freelancer`, or `consumer` |
| `version` | Yes | Semantic version string (e.g., `1.0.0`) |
| `triggers` | Yes | List of lowercase phrases that activate this skill in `SkillInjector` |
| `toolsRequired` | Optional | Rico tools referenced in instructions (e.g., `verify_web_price`, `check_persona_savings`, `create_mandate`, `workspace_excel_edit`, `workspace_doc_edit`) |

## Step-by-Step: Contributing a New Playbook

1. **Fork and branch off `main`:**
   ```bash
   git checkout -b feat/my-playbook-name
   ```

2. **Choose the right folder:**
   - `skills/core/` — General spending guardrails, discounts, onboarding, and subscription audits.
   - `skills/finance-ops/` — Cash-flow management, cloud/AI FinOps, reconciliation, and tax/accounting workflows.
   - `skills/founder-playbooks/` — Startup credit chains, grant playbooks, and partner-bridge routes.

3. **Copy `skills/TEMPLATE.md` into your new skill folder:**
   ```bash
   mkdir -p skills/finance-ops/my-playbook-name
   cp skills/TEMPLATE.md skills/finance-ops/my-playbook-name/SKILL.md
   ```
   > **Note:** The filename inside your folder must be `SKILL.md` so `SkillRegistry` discovers it automatically. `skills/TEMPLATE.md` is intentionally ignored at runtime.

4. **Fill in your playbook following Rico's formatting rules:**
   - Keep `## Instructions`, `## Rules`, and `## Few-Shot Examples` clear and actionable.
   - **Zero-asterisk rule:** Do not use `**bold**` or `* ` asterisk bullets inside `SKILL.md` bodies—use plain text, numbered lists, and `- ` hyphen bullets so injected prompts stay clean.
   - Add at least 4–8 realistic `triggers` so `SkillInjector` matches natural user queries cleanly.

5. **Add test coverage and register your playbook in `skills/README.md`:**
   - Add your skill `id` and a matching assertion in `src/lib/skills/test.ts` (see Test 6 for examples).
   - Add a one-line entry for your folder in the Folder Structure tree above.

6. **Run the skill test suite and full verification locally:**
   ```bash
   npm run test:skills
   npm test
   ```
   Confirm `npm run test:skills` passes all assertions and `npm test` passes guardrails, typecheck, lint, and SQLite suites.

7. **Open a Pull Request:**
   - Push your branch to your fork and open a PR targeting `main`.
   - Reference the issue number (e.g., `Closes #123`) and paste your local `npm run test:skills` pass output in the PR summary.
