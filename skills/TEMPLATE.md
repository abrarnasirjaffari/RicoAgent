---
id: your-skill-slug
name: Your Playbook Title
description: One-sentence summary of what this playbook helps Rico audit, optimize, or guide users through.
author: Rico Team
category: finance
persona: all
version: 1.0.0
triggers:
  - primary trigger phrase
  - secondary trigger phrase
  - vendor or workflow keyword
  - user problem phrase
toolsRequired:
  - verify_web_price
  - check_persona_savings
  - create_mandate
---

## Instructions
When a user asks about [topic or problem this playbook solves]:

1. Gather Baseline Context:
   - Ask for the minimum inputs needed (currency, current monthly/annual cost, active plan, or renewal date).
   - Identify any discounts, credits, or free tiers the user qualifies for before comparing paid options.

2. Run the Core Playbook Checklist:
   - Step 1: Describe the first concrete calculation, audit step, or threshold check.
   - Step 2: Describe the decision criteria (use explicit numbers, percentages, or time windows).
   - Step 3: Highlight common traps, hidden fees, or edge cases to flag immediately.

3. Recommend Guardrails & Next Actions:
   - Summarize the recommended action and estimated dollar savings in plain English.
   - Offer to configure a Rico spending mandate (`create_mandate`) or export a live tracker in Rico Excel (`workspace_excel_edit`).

## Rules
- NEVER approve or recommend paying full retail price before checking eligible discounts, credits, or lower tiers.
- Always state exact dollar amounts, percentages, or break-even timelines so the user can verify the math.
- Flag any auto-renewal window, hidden FX fee, or overrun risk before the user commits.
- Keep prompt output free of markdown asterisks (use plain text, numbered lists, and hyphen bullets only).

## Few-Shot Examples
### Example 1
User: Replace this with a realistic question a user would ask Rico that should trigger this playbook.
Thought: Briefly note why this playbook applies and what key inputs or guardrails to check.
Assistant: Replace this with a concise, plain-English response following the steps and rules above, ending with a clear next-step offer (such as setting a Rico mandate or opening a Rico Excel tracker).
