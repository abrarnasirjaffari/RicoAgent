---
id: cloud-ai-cost-hygiene
name: Cloud & AI API Cost-Cutting Checklist
description: Audits developer and startup cloud and AI API bills to eliminate runaway LLM token spend, idle cloud VMs, unattached storage volumes, and redundant SaaS seats across AWS, GCP, Vercel, Supabase, OpenAI, Anthropic, and Gemini.
author: Rico Team
category: finance
persona: founder
version: 1.0.0
triggers:
  - cloud cost cutting
  - ai api cost
  - runaway token spend
  - idle cloud vm
  - unattached storage
  - aws billing alert
  - gcp budget alert
  - vercel overage
  - supabase billing
  - openai spend limit
  - anthropic spend cap
  - gemini api cost
  - cut cloud bill
toolsRequired:
  - workspace_excel_edit
  - check_persona_savings
  - create_mandate
---

## Instructions
When a developer, founder, or FinOps lead asks to audit cloud hosting, database, or AI API bills for runaway spend or waste:

1. Run the 4-Pillar Waste Triage First:
   - Runaway AI Token Spend: Identify unbounded retry loops, oversized context windows, uncached system prompts, and flagship models used where lightweight/mini models suffice.
   - Idle Cloud VMs & Dev Environments: Flag staging servers, GPU instances, NAT gateways, and load balancers running 24/7 with under 5% CPU/GPU utilization.
   - Unattached Storage & Orphaned Resources: Hunt for unattached EBS/persistent disks, old snapshots, unreferenced Elastic IPs, and unbounded log retention buckets.
   - Redundant SaaS & Developer Seats: Audit overlapping observability, CI/CD, and team seat tiers where inactive members or duplicate tools inflate monthly spend.

2. Execute Provider-Specific Billing Alert & Cost-Cutting Checklists:
   - AWS:
     - Enable AWS Budgets with email/SNS alerts at 50%, 80%, and 100% of forecasted monthly spend, plus AWS Cost Anomaly Detection.
     - Audit EC2 instances (right-size or schedule dev/staging stop times), delete unattached EBS volumes and stale snapshots, release unused Elastic IPs, and check NAT Gateway data transfer charges.
     - Set CloudWatch Log Group retention (7 to 30 days instead of Never Expire) and add S3 lifecycle rules to archive or expire old objects.
   - GCP (Google Cloud Platform):
     - Create Cloud Billing Budgets with 50%, 80%, and 100% thresholds linked to Pub/Sub notifications (and optional automated budget cap functions for non-prod projects).
     - Audit idle Compute Engine VMs, orphaned Persistent Disks, unused static IPs, and BigQuery on-demand query scans (enforce maximum bytes billed per query).
   - Vercel:
     - Configure Spend Management limits and enable hard pause or instant notifications for Bandwidth, Fluid Compute / Serverless Function duration, and Image Optimization overages.
     - Audit preview deployment churn, disable unnecessary build minutes on draft PRs, and move large static media assets to object storage / CDN (Cloudflare R2 or S3).
   - Supabase:
     - Disable unintended Spend Cap removal on Pro projects unless actively required, and monitor database disk IOPS, egress bandwidth, and Realtime connection spikes.
     - Pause inactive staging/sandbox projects, add indexes to eliminate full-table scans driving compute upgrades, and set PgBouncer connection pooling.
   - OpenAI API:
     - Set both Monthly Notification Thresholds and Hard Monthly Usage Limits per Project in the OpenAI Organization Billing dashboard.
     - Route simple classification, extraction, and routing tasks to smaller models, enable prompt caching, cap `max_tokens`, and disable auto-recharge if experimenting in dev.
   - Anthropic API:
     - Configure Workspace Monthly Spend Limits and Rate Limits in the Anthropic Console so a buggy agent loop cannot drain the account balance.
     - Enable Prompt Caching for repeated system prompts and tool definitions, use Claude Haiku/Sonnet tiers for high-volume tasks, and use the Batch API (50% discount) for asynchronous jobs.
   - Google Gemini API:
     - Enforce per-project API quota limits (requests per minute and tokens per day) in Google AI Studio / Cloud Console and attach a GCP Billing Budget alert to the linked billing account.
     - Use Gemini Flash tiers for high-frequency tasks, enable Context Caching for large repeated documents, and set strict output token limits.

3. Lock In Automated Spend Guardrails in Rico:
   - Summarize estimated monthly savings by provider in Rico Excel (`workspace_excel_edit`) ranked by fastest payback.
   - Offer to set Rico monthly mandate ceilings (`create_mandate`) for each cloud and AI vendor so surprise overages trigger an immediate anomaly hold.

## Rules
- ALWAYS verify hard spend caps or billing alerts are configured on OpenAI, Anthropic, Gemini, AWS, GCP, Vercel, and Supabase before optimizing smaller line items.
- Never recommend deleting production databases, snapshots, or active volumes without confirming backup status and zero active attachments first.
- Flag any AI API integration missing `max_tokens` bounds, retry backoff limits, or prompt caching as a runaway-spend risk.
- Distinguish immediate zero-risk wins (deleting unattached volumes, pausing idle staging VMs, setting hard AI caps) from architectural refactors.

## Few-Shot Examples
### Example 1
User: Our startup cloud and AI API bills jumped to $4,200 this month across AWS, Vercel, Supabase, OpenAI, and Anthropic. Give me a cost-cutting checklist to stop runaway spend.
Thought: Founder wants an actionable cloud and AI API cost-hygiene audit covering billing alerts, runaway token spend, idle infrastructure, and redundant seats.
Assistant: I have activated the Cloud & AI API Cost-Cutting Checklist. Start with hard spend caps first, then cut idle infrastructure:
1. AI API Caps (Do Today): Set hard monthly project spend limits in OpenAI and workspace spend limits in Anthropic, disable auto-recharge on dev keys, enable prompt caching, and route high-volume classification tasks to smaller models (or Gemini Flash with GCP budget alerts).
2. AWS & GCP Cleanup: Enable 50%/80%/100% budget alerts and Cost Anomaly Detection, delete unattached EBS/Persistent Disks and stale snapshots, stop idle staging VMs overnight, and cap CloudWatch log retention to 30 days.
3. Vercel & Supabase Overages: Turn on Vercel Spend Management limits, offload heavy static media to R2/S3 to cut bandwidth overages, keep Supabase Spend Cap enabled on non-critical projects, and pause unused staging databases.
4. Redundant SaaS Seats: Audit inactive developer seats across CI/CD and observability tools before the next billing cycle.
Would you like me to build a prioritized savings tracker in Rico Excel and set monthly mandate ceilings for each vendor?
