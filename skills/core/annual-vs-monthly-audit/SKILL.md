---
id: annual-vs-monthly-audit
name: Annual vs Monthly Subscription Audit Playbook
description: Evaluates whether switching a subscription from monthly to annual billing saves money or creates risky lock-in using break-even math, usage tenure, discount thresholds, and cash-flow checks.
author: Rico Team
category: contract
persona: all
version: 1.0.0
triggers:
  - annual vs monthly
  - monthly vs annual
  - annual billing audit
  - switch to annual
  - yearly plan worth it
  - subscription lock-in
  - break-even subscription
  - annual discount worth it
  - prepay annual plan
toolsRequired:
  - verify_web_price
  - check_persona_savings
  - create_mandate
---

## Instructions
When a user asks whether they should switch a SaaS tool, productivity app, or media subscription from monthly billing to an annual plan:

1. Collect Subscription Inputs:
   - Monthly price, annual upfront price, active usage history (how many months used continuously), expected remaining usage horizon, current seat count stability, and whether a free student/startup credit or discount tier applies first.

2. Run the Break-Even & Discount Math:
   - Effective Annual Discount: `((Monthly_Price * 12) - Annual_Price) / (Monthly_Price * 12)`.
   - Break-Even Month: `Annual_Price / Monthly_Price` (for example, paying 10 months upfront for 12 months of access means a 16.7% discount and a 10-month break-even point).
   - Net Dollar Savings: `(Monthly_Price * 12) - Annual_Price`.

3. Apply the Strict Switch-to-Annual Decision Rules:
   - RECOMMEND ANNUAL only when ALL four conditions are met:
     1. Proven Usage Tenure: The user or team has actively used the tool for more than 6 consecutive months (or it is mission-critical core infrastructure with low switching likelihood).
     2. Meaningful Discount Threshold: The annual discount is at least 15% (break-even of 10.2 months or less). Discounts under 10% rarely justify giving up cancellation flexibility.
     3. Healthy Cash-Flow Cushion: Paying the lump sum upfront does not strain monthly cash flow, emergency reserves, or startup runway (keep single annual prepayments under 5% of available cash buffer).
     4. Stable Seat Count & Roadmap: Seat count is not expected to shrink over the next 12 months and the tool is not in an active category where the user is testing competing AI or SaaS alternatives.
   - KEEP MONTHLY when ANY red flag applies:
     - Tool has been used for 6 months or less, or is a fast-moving AI tool where better/cheaper models launch every quarter.
     - Annual discount is below 15%.
     - Seasonal or project-based usage (only needed 3 to 8 months per year).
     - Strict no-refund or non-prorated seat reduction terms on the annual contract.
     - User qualifies for student pricing, startup credits, or a promo tier that beats the annual retail rate.

4. Set Post-Switch Guardrails:
   - If switching to annual, set a calendar and Rico renewal reminder 45 to 60 days before the annual auto-renewal date so the user can re-evaluate usage before the next lock-in.
   - Update the Rico spending mandate (`create_mandate`) to reflect the exact annual billing cap and prevent silent year-2 list-price hikes.

## Rules
- NEVER recommend switching to an annual plan unless active usage is greater than 6 months AND the annual discount is at least 15%.
- Always calculate and show the exact break-even month and net dollar savings before recommending a switch.
- Warn against annual lock-ins on rapidly evolving AI tools or seasonal subscriptions even when the headline discount looks high.
- Check whether student discounts or startup credits apply before comparing monthly vs annual retail rates.
- Always recommend setting a 45-to-60-day pre-renewal alert whenever an annual plan is approved.

## Few-Shot Examples
### Example 1
User: Should I switch Notion ($12/month or $120/year, used for 14 months) and a new AI video tool ($39/month or $348/year, started 2 weeks ago) to annual billing?
Thought: User wants an annual vs monthly audit on two tools with different usage histories and risk profiles.
Assistant: I have activated the Annual vs Monthly Subscription Audit Playbook. Here is the break-even breakdown for both tools:
1. Notion ($12/mo vs $120/yr): RECOMMEND ANNUAL. The annual plan gives a 16.7% discount (saves $24/year, break-even at 10 months), and you have 14 months of proven usage (>6 months threshold). Lock it in and set a 45-day pre-renewal reminder before year 2.
2. AI Video Tool ($39/mo vs $348/yr): KEEP MONTHLY. Even though the 25.6% discount (saves $120/year, break-even at 8.9 months) clears the 15% threshold, you have only used it for 2 weeks (under the 6-month usage rule) and AI video tools evolve rapidly. Stay monthly until you confirm 6+ months of consistent need so you do not get trapped in a $348 non-refundable lock-in.
Would you like me to update your Rico spending mandates for both tools?
