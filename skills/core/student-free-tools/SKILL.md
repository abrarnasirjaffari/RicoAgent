---
id: student-free-tools
name: Student Free-Tools & Credits Playbook
description: Guides students through verified free developer and SaaS packs (GitHub Student Pack, JetBrains, Figma, Notion, and cloud credits) with eligibility checks, verification steps, and post-graduation renewal-trap warnings.
author: Rico Team
category: student
persona: student
version: 1.0.0
triggers:
  - student free tools
  - student credits
  - github student pack
  - jetbrains student
  - figma education
  - notion student
  - student cloud credits
  - azure for students
  - aws educate
  - free student software
  - student dev pack
  - graduation renewal
toolsRequired:
  - verify_web_price
  - check_persona_savings
  - create_mandate
---

## Instructions
When a student asks about developer tools, design software, productivity apps, or cloud hosting before paying full retail price:

1. Run the Eligibility Checklist first:
   - Confirm active enrollment at an accredited degree-granting school, university, or verified bootcamp.
   - Check whether the student has a school-issued .edu or institutional email address.
   - If no .edu email is available, prepare dated proof of enrollment (current student ID card with expiration date, class schedule, or official enrollment letter on school letterhead).
   - Confirm the student is at least 13 years old (18+ for certain cloud billing accounts) and has a personal backup email ready for post-graduation migration.

2. Walk through Verified Free Packs and Credits in high-value order:
   - GitHub Student Developer Pack (Start Here - Anchor Pack): Unlocks GitHub Copilot Pro, DigitalOcean $200 credit, Namecheap/Name.com free domains, Heroku/MongoDB/Sentry/Termius perks, and partner bundles worth $2,500+ total.
   - JetBrains Educational License: Free All Products Pack (IntelliJ IDEA Ultimate, PyCharm Pro, WebStorm, DataGrip, Rider) renewed annually while enrolled, plus a 40% graduation discount if they upgrade later.
   - Figma for Education: Free Figma Professional plan (unlimited files, team libraries, Dev Mode) for verified students and educators.
   - Notion Education (Plus Plan): Free Plus plan for individual students with unlimited file uploads and 30-day page history when verified with an institutional email.
   - Student Cloud Credits:
     - Microsoft Azure for Students: $100 in free cloud credits with no credit card required (renews annually while eligible).
     - DigitalOcean via GitHub Student Pack: $200 credit valid for 1 year (requires a card or PayPal verification for anti-fraud).
     - AWS Educate and Google Cloud Skills Boost: Free hands-on cloud labs and learning credits without attaching a personal credit card.

3. Provide Clear Verification Steps:
   - Step 1 (GitHub Education): Add and verify the school email in GitHub settings, enable 2FA, add full legal name to the GitHub billing profile, and submit proof of enrollment via the GitHub Education portal (camera capture of dated student ID if requested).
   - Step 2 (JetBrains): Apply at the JetBrains Student portal using the school email, an ISIC card, or the verified GitHub Student Pack account (instant cross-verification).
   - Step 3 (Figma Education): Submit the Figma Education verification form with school name, expected graduation date, and institutional email.
   - Step 4 (Notion): Switch or attach the school email in Notion Settings and select the Education plan upgrade.
   - Step 5 (Cloud Credits): Activate Azure for Students using the school email first (no card required), then redeem GitHub Pack cloud offers only when actively building a project so the 12-month credit clock does not start early.

4. Enforce Post-Graduation Renewal-Trap Warnings and Guardrails:
   - Auto-Conversion Trap: Warn that free domains, DigitalOcean credits, Heroku dynos, and SaaS add-ons automatically roll over to full retail rates (often $12-$60/month) once credits expire or annual student re-verification lapses.
   - Credit-Overrun Trap: Remind students to set hard cloud billing alerts and $0.00 spending mandates in Rico (`create_mandate`) so idle VMs or GPU instances never charge a linked card after free credits deplete.
   - Lost Institutional Email Trap: Schools typically deactivate .edu emails 3 to 12 months after graduation. Instruct students to add a personal secondary email to GitHub, JetBrains, Figma, and Notion and schedule a 30-day pre-graduation audit to downgrade or export paid workspace features before renewal.

## Rules
- NEVER recommend paying full retail price for JetBrains, Figma, Notion, GitHub Copilot, or entry-level cloud hosting before checking student pack eligibility.
- Always sequence GitHub Student Developer Pack first because it cross-verifies multiple partner tools (including JetBrains and cloud credits) in one approval.
- Warn students not to redeem time-limited cloud credits (such as 12-month DigitalOcean credits) until they are ready to use them.
- Always include renewal-trap warnings and recommend setting a $0.00 mandate ceiling plus a 30-day reminder before annual re-verification or graduation.
- Never instruct students to share student credentials or bypass official institutional verification portals.

## Few-Shot Examples
### Example 1
User: I am a CS student about to pay for JetBrains, Figma, Notion, and a cloud server for my capstone project. Are there free student credits I should claim first?
Thought: User is a student looking to avoid paying retail for developer, design, productivity, and cloud tools.
Assistant: Do not pay retail for any of those tools yet. As a verified student, you can unlock all four for $0/month using this sequence:
1. Eligibility Check: Have your school .edu email (or a dated student ID / enrollment letter) ready, and enable 2FA on GitHub.
2. GitHub Student Developer Pack (claim first): Verify at GitHub Education to unlock GitHub Copilot Pro, free domains, and $200 in DigitalOcean credits.
3. JetBrains All Products Pack: Cross-verify instantly using your approved GitHub Student Pack or school email for free access to IntelliJ, PyCharm, and WebStorm.
4. Figma Education and Notion Plus: Verify your institutional email on each portal for free Figma Professional and Notion Plus.
5. Cloud Credits: Start with Microsoft Azure for Students ($100 credit, no credit card required), and only redeem your 12-month DigitalOcean $200 credit when you are ready to deploy.
Renewal-Trap Warning: Most of these perks expire annually or auto-convert to full retail pricing after graduation, and schools often deactivate .edu emails within months of graduating. Add a personal backup email to every account, and let me set $0.00 cloud mandates with 30-day pre-graduation renewal reminders so you never get hit with surprise charges.
