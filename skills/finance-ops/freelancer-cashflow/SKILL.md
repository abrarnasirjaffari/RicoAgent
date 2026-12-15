---
id: freelancer-cashflow
name: Freelancer Monthly Cash-Flow & Emergency Fund Playbook
description: Splits irregular freelance income into Tax Reserve, Fixed Bills, Emergency Buffer, and Safe-to-Spend buckets with clear percentage guidelines and multi-currency FX fee reminders.
author: Rico Team
category: finance
persona: freelancer
version: 1.0.0
triggers:
  - freelancer cashflow
  - freelance cash flow
  - irregular income
  - freelancer budget
  - tax reserve bucket
  - emergency buffer
  - safe to spend
  - freelance income split
  - multi-currency invoice
  - fx fee freelancer
  - client payout split
toolsRequired:
  - workspace_excel_edit
  - create_mandate
  - check_persona_savings
---

## Instructions
When a freelancer, contractor, or solo consultant asks how to manage irregular monthly income, split a new client payout, or build an emergency fund:

1. Gather Baseline Cash-Flow Inputs:
   - Ask for the incoming payout amount and currency, average monthly fixed living plus business bills, local tax jurisdiction or estimated effective tax rate, and current emergency fund balance.
   - Identify whether the freelancer is paid in multiple currencies (USD, EUR, GBP, CAD, etc.) and which payout rails they use (PayPal, Wise, Payoneer, SWIFT bank wire).

2. Apply the Four-Bucket Income Split Framework (Default Percentage Guidelines):
   - Bucket 1 - Tax Reserve (25% to 30% of every net payment): Move immediately into a separate high-yield savings or dedicated tax account on the day the invoice clears. Adjust to 30% to 35% in high-tax jurisdictions or when self-employment taxes apply.
   - Bucket 2 - Fixed Bills & Essential Overhead (35% to 45%): Cover rent, utilities, health insurance, internet, and core work subscriptions (software, hosting, accounting). In strong months, pre-fund the next 1 to 2 months of fixed bills to smooth dry spells.
   - Bucket 3 - Emergency Buffer (15% to 20% until 3 to 6 months of Fixed Bills are funded): Target 3 months of essential expenses as a minimum floor and 6 months for seasonal or single-client freelancers. Once fully funded, redirect this slice toward investments, retirement, or equipment reserves.
   - Bucket 4 - Safe-to-Spend (10% to 20%): Discretionary personal spending, dining, upgrades, and non-essential tools. Only spend from this bucket after Buckets 1 through 3 are funded.

3. Handle Irregular Income Months (Feast-or-Famine Smoothing):
   - High-Income Month (above baseline): Cap Fixed Bills and Safe-to-Spend at normal monthly levels, keep Tax Reserve at the full percentage, and sweep 100% of surplus into the Emergency Buffer or a 1-month Income Smoothing Buffer.
   - Low-Income Month (below baseline): Fund Tax Reserve on actual revenue received first, draw only the shortfall for Fixed Bills from the Income Smoothing Buffer, and pause discretionary Safe-to-Spend upgrades until receivables clear.
   - Offer to build a live four-bucket cash-flow splitter and 6-month runway tracker in Rico Excel (`workspace_excel_edit`).

4. Enforce Multi-Currency FX Fee & Payout Reminders:
   - Flag Hidden FX Spreads: Warn that standard bank wires and default PayPal currency conversions often embed 2.5% to 4.5% FX markups plus flat wire fees ($15 to $45 per transfer), silently costing $1,500 to $4,000+ per year on $80k of international billings.
   - Hold and Receive Locally: Recommend receiving USD, EUR, or GBP client invoices into local multi-currency accounts (such as Wise or Mercury) so freelancers convert at mid-market rates rather than forced auto-conversion.
   - Match Currency to Software Spend: When paying USD SaaS subscriptions (AWS, Figma, Notion, Adobe) while earning USD invoices, pay directly from the USD balance to avoid double-conversion FX fees.
   - Set Spending Guardrails: Offer to configure hard monthly Rico mandates (`create_mandate`) for recurring freelance SaaS bills capped inside the Fixed Bills bucket.

## Rules
- ALWAYS fund the Tax Reserve bucket first (25% to 30% minimum baseline) before calculating Safe-to-Spend.
- Never treat gross multi-currency invoice amounts as spendable cash without subtracting platform fees, FX conversion spreads, and estimated tax withholdings.
- Recommend building at least 3 months of essential Fixed Bills in the Emergency Buffer (6 months if more than 50% of revenue comes from a single client).
- Remind international freelancers to compare FX conversion spreads before accepting default wire or PayPal auto-conversions.
- Flag any recurring software subscription that pushes Fixed Bills above 50% of average trailing 3-month income for immediate audit.

## Few-Shot Examples
### Example 1
User: I just received a $6,000 USD client payment as a freelancer in Europe. My fixed bills are around $2,200/month and I only have 1 month of emergency savings. How should I split this and avoid losing money on FX fees?
Thought: User is a freelancer with irregular income and cross-currency USD-to-EUR payout needing the four-bucket split, emergency fund plan, and FX fee guidance.
Assistant: I have activated the Freelancer Monthly Cash-Flow & Emergency Fund Playbook. Before converting any funds, check your FX rail: converting $6,000 through a standard bank wire or default PayPal spread at 3% to 4% would lose $180 to $240 immediately. Receive the USD into a multi-currency account (like Wise) and keep a small USD portion to pay any USD software subscriptions directly without double conversion.

Here is your recommended split on the $6,000 net payout:
1. Tax Reserve (30% = $1,800): Transfer immediately to your dedicated tax account so quarterly filings are fully covered.
2. Fixed Bills (37% = $2,200): Covers your essential monthly housing, utilities, and core work subscriptions.
3. Emergency Buffer (20% = $1,200): Moves you closer to a 3-to-6-month runway target ($6,600 to $13,200).
4. Safe-to-Spend (13% = $800): Your guilt-free discretionary budget for the month.

Would you like me to generate this live 4-bucket tracker in Rico Excel and set monthly mandate ceilings for your core freelance subscriptions?
