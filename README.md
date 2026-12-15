# ⚡ Rico — Enterprise Autonomous Financial & Agentic Commerce Platform

[![CI/CD Pipeline](https://github.com/abrarnasirjaffari/RicoAgent/actions/workflows/ci.yml/badge.svg)](https://github.com/abrarnasirjaffari/RicoAgent/actions/workflows/ci.yml)
[![CodeQL Security](https://github.com/abrarnasirjaffari/RicoAgent/actions/workflows/codeql.yml/badge.svg)](https://github.com/abrarnasirjaffari/RicoAgent/actions/workflows/codeql.yml)
[![Node.js >= 22.12](https://img.shields.io/badge/node-%3E%3D22.12.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript 5.0](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Rico** is an open-source, enterprise-grade autonomous financial operations (FinOps) and agentic commerce platform. It unifies **multi-model AI reasoning** (Google Gemini & DeepSeek), a **split-screen financial workspace** (`RICO-Dashboard`, `RICO-DOC`, `RICO-Excel`, `RICO-Browser`), **self-contained adaptive generative UI** (`RicoUI`), **real headless Chromium browser automation** (Playwright CDP), **cryptographically confirmed dual-rail payment execution** (PayPal Orders v2, Vault v3 & Universal MCP), and **database-enforced financial guardrails** (SQLite & PostgreSQL).

🌐 **Website:** [ricoagent.tech](https://ricoagent.tech)  
🔗 **Architecture Board:** [Miro System Architecture](https://miro.com/app/board/uXjVETEzN_g=/)  
🐙 **Repository:** [github.com/abrarnasirjaffari/RicoAgent](https://github.com/abrarnasirjaffari/RicoAgent)

---

## 📝 Description

Modern SaaS, cloud, and recurring spend is fragmented across dashboards, billing portals, PDF invoices, spreadsheets, and chat tools. Giving an AI agent unrestricted payment access is unsafe, while passive expense trackers still leave humans to verify prices, audit renewals, reconcile statements, and hunt for credits by hand.

**Rico bridges that gap with bounded, verifiable financial autonomy:**

- **Natural-Language Spending Mandates:** Individuals, founders, and finance teams define strict financial rules (merchant, budget ceiling, recurrence, currency, and strict approval mode) in plain language or via the Spending Ledger workspace.
- **Deterministic Financial Safety:** No LLM tool call, UI button, or webhook can bypass hard budget ceilings, >20% price-spike holds, billing-period idempotency, PostgreSQL row locks, or HMAC-signed two-step confirmation tokens.
- **Interactive AI Workspace:** A smart surface router automatically dispatches prompts across interactive `RicoUI` cards, live SQL dashboards (`RICO-Dashboard`), rich documents (`RICO-DOC`), live spreadsheets (`RICO-Excel`), and a semantic headless browser (`RICO-Browser`) with 30FPS CDP streaming.
- **End-to-End FinOps Intelligence:** Beyond payment execution, Rico continuously monitors merchant pricing 24/7, routes interactive approval alerts to Telegram/WhatsApp/Slack, parses multi-currency invoices for IRS Schedule C deductions, detects zombie seats and renewal traps, and matches founders/students to $300k+ in verified cloud and SaaS credits via stack-aware playbooks.

---

## 📖 Table of Contents

1. [Description](#-description)
2. [System Architecture](#-system-architecture)
3. [Core Subsystems & Capabilities](#-core-subsystems--capabilities)
4. [Monorepo Directory Structure](#-monorepo-directory-structure)
5. [Quickstart & Local Development](#-quickstart--local-development)
6. [Database Modes: SQLite vs. PostgreSQL](#-database-modes-sqlite-vs-postgresql)
7. [Testing & Verification Matrix](#-testing--verification-matrix)
8. [Contributing & Engineering Standards](#-contributing--engineering-standards)
9. [6-Gate Automated CI/CD Pipeline](#-6-gate-automated-cicd-pipeline)
10. [Production Deployment & Scheduled Monitoring](#-production-deployment--scheduled-monitoring)
11. [Security Model](#-security-model)
12. [License](#-license)

---

## 🏗️ System Architecture

```text
[ Web Workspace (RicoUI + Split Workspace) / Telegram / WhatsApp / Slack ]
                                   │
                                   ▼
      ┌─────────────────────────────────────────────────────┐
      │         1. Multi-Agent Reasoning & Routing          │
      │  • Gemini & DeepSeek V3/R1 (Configurable Catalog)   │
      │  • Smart Surface Router (Chat/Doc/Excel/Dash/Web)   │
      │  • Modular SKILL.md Runtime Injector (skills/)      │
      └──────────────────────────┬──────────────────────────┘
                                 │
      ┌──────────────────────────┼──────────────────────────┐
      ▼                          ▼                          ▼
┌───────────────────┐  ┌───────────────────┐  ┌───────────────────┐
│ 2. Split Workspace│  │ 3. FinOps &       │  │ 4. Universal      │
│ • RICO-Browser    │  │    Savings Core   │  │    MCP Hub        │
│   (CDP + @eN DOM) │  │ • Founder Credits │  │ • PayPal MCP      │
│ • RICO-DOC / Excel│  │ • Bulk OCR & Tax  │  │ • GitHub / Slack  │
│ • RICO-Dashboard  │  │ • Contract Guard  │  │ • Notion / Stripe │
└─────────┬─────────┘  └─────────┬─────────┘  └─────────┬─────────┘
          └──────────────────────┼──────────────────────┘
                                 ▼
      ┌─────────────────────────────────────────────────────┐
      │       5. Financial Safety & Reservation Engine      │
      │  • Tier 1: Hard Budget Ceiling Block                │
      │  • Tier 2: >20% Price Spike Anomaly Hold            │
      │  • Tier 3: Two-Step HMAC confirmToken Flow          │
      │  • Tier 4: PG Row Locks & Billing-Period Idempotency│
      └──────────────────────────┬──────────────────────────┘
                                 ▼
      ┌─────────────────────────────────────────────────────┐
      │          6. Dual-Rail Payment Execution             │
      │  • Primary: PayPal Orders v2 & MCP                  │
      │  • Backup: Vaulted Visa / Mastercard Failover       │
      │  • Spending Ledger, AG Grid Audit & Telemetry       │
      └─────────────────────────────────────────────────────┘
```

---

## 🌟 Core Subsystems & Capabilities

### 1. 🛡️ Multi-Tier Financial Guardrail & Atomic Reservation Engine (`src/lib/safety/`, `src/lib/payments/`)
- **Two-Step Quote & Confirm Flow:** AI chat tools (`execute_paypal_payment`) and UI triggers **never** capture money directly. They generate a server-verified quote and a short-lived HMAC-signed `confirmToken` (`/api/payments/quote` ➔ `/api/payments/execute`).
- **Billing-Period Idempotency:** Every mandate enforces a deterministic period key (`period:<mandateId>:YYYY-MM`, `YYYY-Www`, `YYYY-Qn`, or `YYYY`). Concurrent requests across multiple database pools cannot double-charge a mandate within the same billing cycle.
- **Fail-Closed Reconciliation:** If a network timeout or 5xx occurs during PayPal capture, the reservation stays `PENDING` (`NEEDS_RECONCILIATION`) and blocks all retries until reconciled—preventing blind double-captures.

### 2. 🧩 Adaptive `RicoUI` Generative Interface & Split Workspace (`src/lib/ricoui/`, `src/components/RICO/`, `src/components/ricoui/`)
- **Self-Contained `RicoUI` Engine:** Composes AI responses as interactive financial cards (KPI summaries, filterable program catalogs, calculators, live inspect links, and saved live dashboards) with zero external UI cloud dependencies.
- **Unified Split Workspace:** Live agent-synced side-by-side surfaces for **`RICO-Dashboard`** (live SQL CFO dashboards), **`RICO-DOC`** (BlockNote rich financial memos), **`RICO-Excel`** (FortuneSheet live budget spreadsheets), and **`RICO-Browser`** (live interactive web viewport).
- **Smart Surface Routing (`src/lib/gemini/surface-router.ts`):** Automatically routes user turns to Chat, Doc, Excel, Dashboard, or Browser based on intent and workspace state.
- **Spending Ledger & Theme System (`RicoSpendingView`, `brand.md`):** High-contrast light mode and dark mode with alpha-stacked ink tokens, AG Grid mandates & transactions tables, and consistent tabular currency formatting (`src/lib/format-number.ts`).

### 3. 🌐 Semantic Headless Chromium Browser Engine (`src/lib/browser/`)
- Launches real headless Chromium instances via Playwright to navigate merchant pricing pages, extract live DOM pricing, build `@eN` semantic element snapshots, manage pooled browser tabs, detect paywalls/login walls, stream 30FPS CDP screencast frames to the UI, and power the **Calm Pricing Lens**.
- Strictly separates `live_browser` verified prices from `cache_fallback` baselines so scheduled audits never trigger false holds on unverified cache data.

### 4. 💳 Dual-Rail PayPal Orders v2, Vault v3 & Universal MCP Hub (`src/lib/paypal/`, `src/lib/mcp/`)
- **Primary Rail:** PayPal Orders v2 with deterministic `PayPal-Request-Id` idempotency headers and `Prefer: return=representation`.
- **Secondary Backup Rail:** Zero-knowledge tokenized Visa/Mastercard failover via PayPal Vault and Stripe backup adapters.
- **Universal MCP Registry:** Built-in Model Context Protocol client and dynamic server registry supporting PayPal, GitHub, Slack, Notion, Stripe, and custom HTTP/SSE MCP endpoints with automatic token redaction and health checks.

### 5. 📱 24/7 Price Sentinel & Omnichannel Callbacks (`src/lib/sentinel/`)
- Background price auditing (`POST /api/cron/sentinel`) protected by PostgreSQL transactional advisory locks (`pg_advisory_xact_lock`) so overlapping cron triggers never run duplicate scrapes or alerts.
- Interactive two-way webhook handlers for **Telegram**, **WhatsApp Cloud API**, and **Slack Block Kit** (`Approve One-Time`, `Pay with Backup Card`, `1-Click Cancel`).

### 6. 🧾 FinOps Intelligence, Founder Playbooks & Modular `SKILL.md` Runtime (`src/lib/savings/`, `src/lib/credits/`, `src/lib/ocr/`, `src/lib/watchdog/`, `skills/`)
- **Founder Playbooks & Startup Credit Matcher (`src/lib/credits/`, `skills/founder-playbooks/`):** Matches founder, student, and developer profiles against $300k+ in verified cloud/SaaS credits (PostHog, AWS Activate, GCP, Notion, NVIDIA Inception, GitHub Student Pack) with stack-aware partner domino routing and application drafting.
- **Bulk Invoice OCR & IRS Tax Engine (`src/lib/ocr/`):** Decomposes multi-currency (USD/EUR/GBP) receipts into line items, verifies mathematical integrity, matches active mandates, and classifies IRS Schedule C deductions (100% SaaS vs. 50% business meals).
- **Contract & Subscription Watchdog (`src/lib/watchdog/`, `src/lib/batch/`):** Detects 24-hour free-trial expirations, 60-day annual auto-renewal lock-in windows, and wasted "zombie seat" licenses across parallel worker pools.
- **Modular `SKILL.md` Runtime Injector (`src/lib/skills/`, `skills/`):** Discovers and loads domain skills across `skills/core/`, `skills/finance-ops/` (payment reconciliation, month-end close, SaaS unit economics, invoice auditing), and `skills/founder-playbooks/` and injects matching rules into agent prompts.

---

## 📂 Monorepo Directory Structure

```text
Rico/
├── .github/
│   ├── workflows/
│   │   ├── ci.yml                  # 6-Gate Battle-Tested CI/CD Pipeline & PR Diagnostic Bot
│   │   ├── codeql.yml              # CodeQL SAST Security Analysis
│   │   └── sentinel-cron.yml       # Scheduled Daily Price Sentinel Trigger
│   ├── CODEOWNERS                  # Mandatory review rules for safety, payment & DB paths
│   ├── dependabot.yml              # Weekly automated dependency security updates
│   └── pull_request_template.md    # Contributor pre-review verification checklist
├── drizzle/
│   ├── pg/                         # PostgreSQL schema migrations & payment reservation indexes
│   └── sqlite-manual/              # SQLite foreign-key & mandate ownership migrations
├── scripts/
│   ├── ci-guardrails.mjs           # 8 static architectural & security guardrail checks
│   ├── run-sqlite-suites.mjs       # Ephemeral SQLite runner for all 25 unit/subsystem suites
│   └── run-postgres-suites.mjs     # Real PostgreSQL 16 concurrency & fault-injection runner
├── skills/
│   ├── core/                       # Core savings, tax OCR, pitch & renewal negotiation skills
│   ├── finance-ops/                # Reconciliation, month-end close, unit economics & audits
│   └── founder-playbooks/          # Stack-aware Cloud Credit Domino partner routing playbooks
├── src/
│   ├── app/                        # Next.js 14 App Router UI & 60+ REST/SSE API routes
│   ├── components/                 # RICO workspace (Browser/Doc/Excel/Dashboard/Ledger),
│   │                               # RicoUI cards, AG Grid tables & shadcn/ui primitives
│   ├── db/                         # Dual Drizzle ORM layer (SQLite default + PostgreSQL)
│   └── lib/                        # Core engines (safety, payments, paypal, auth, sentinel,
│                                   # mcp, ricoui, gemini, deepseek, browser, batch, ocr,
│                                   # watchdog, credits, savings, simulation, skills, telemetry)
├── website/                        # Standalone Next.js 14 marketing, docs, workflows & pricing app
├── brand.md                        # Design tokens, color palette, typography & voice spec
├── package.json                    # Root dependencies, scripts & test runners
└── render.yaml                     # Turnkey Render cloud deployment blueprint
```

---

## 🚀 Quickstart & Local Development

### Prerequisites
- **Node.js `>= 22.12.0`** *(Required: `src/db/postgres.ts` uses Node's synchronous `process.getBuiltinModule("module")` introduced in Node 22.12)*.
- **npm `>= 10.x`**
- *(Optional)* **PostgreSQL 16+** if running PostgreSQL concurrency suites locally.

### 1. Clone & Install Dependencies
```bash
git clone https://github.com/abrarnasirjaffari/RicoAgent.git
cd RicoAgent

# Install core platform dependencies
npm install

# Install standalone documentation/marketing website dependencies
npm --prefix website install
```

### 2. Configure Environment Variables
```bash
cp .env.example .env.local
```
By default, Rico runs out-of-the-box in **local SQLite + High-Fidelity Sandbox Simulator Mode** without requiring paid external API keys. To connect live sandbox services, configure `.env.local`:

| Variable | Required In Prod | Description |
| :--- | :---: | :--- |
| `DATABASE_PROVIDER` | Yes | `"sqlite"` (default local) or `"postgres"` (never falls back to SQLite). |
| `DATABASE_URL` | SQLite only | Path to SQLite file (default `./sqlite.db`). |
| `SUPABASE_DATABASE_URL` | Postgres only | PostgreSQL connection string when `DATABASE_PROVIDER=postgres`. |
| `AUTH_SECRET` | Yes | 32+ char secret used to sign `rico_auth_session` and `confirmToken` HMACs. |
| `PAYPAL_MODE` | Yes | `"mock"` for deterministic simulator or `"real"` for PayPal Sandbox HTTP API. |
| `PAYPAL_CLIENT_ID` / `PAYPAL_CLIENT_SECRET` | Real PayPal | PayPal Developer Sandbox credentials (`PAYPAL_ENVIRONMENT=sandbox`). |
| `GEMINI_API_KEY` | Optional | Google Gemini API key (falls back to deterministic simulator if omitted). |
| `DEEPSEEK_API_KEY` | Optional | DeepSeek API key for reasoning and batch workloads. |
| `CRON_SECRET` | Optional | 32+ char Bearer secret for `POST /api/cron/sentinel` scheduled audits. |
| `DECISION_MODEL_ENABLED` | Optional | Opt-in Decision Model toggle (`"false"` by default — uses zero-cost local heuristics when unset). |
| `DECISION_MODEL_PROVIDER` | Optional | Active BYOK decision provider (`"none"` default, or `"google"`, `"jev"`, `"openai"`, `"openrouter"`, `"local"`). |
| `TYPESAFE_API_KEY` / `OPENAI_API_KEY` / `OPENROUTER_API_KEY` | Optional | BYOK keys for TypeSafe `jev-1.14`, OpenAI Decisions, or OpenRouter (Google uses `GEMINI_API_KEY`). |
| `LOCAL_DECISION_BASE_URL` | Optional | Local open-weight decision model endpoint (e.g., `http://127.0.0.1:11434` for Ollama/Clef/OpenJev). |

### 3. Start the Development Servers
```bash
# Start Core Financial Platform & Agent Command Center (http://localhost:3000)
npm run dev

# In a second terminal, start the Website & Documentation App (http://localhost:3001)
npm run dev:website
```

---

## 🗄️ Database Modes: SQLite vs. PostgreSQL

Rico's data layer (`src/db/index.ts`) supports two strict providers:
1. **SQLite Mode (`DATABASE_PROVIDER=sqlite`):** Default for instant local development and zero-config evaluations. Uses `better-sqlite3` in WAL mode with `foreign_keys = ON`.
2. **PostgreSQL Mode (`DATABASE_PROVIDER=postgres`):** Production multi-tenant mode backed by `postgres` + Drizzle ORM (`src/db/schema.pg.ts`).
   - Enforces partial unique indexes on `transactions` (`transactions_mandate_pending_uq`) to guarantee only one in-flight payment per mandate at the database level.
   - Uses `SELECT ... FOR UPDATE` row-level locking on `mandates` inside `src/lib/safety/payment-reservation.pg.ts`.
   - **Strict Rule:** Production code in `src/` must **never** call synchronous SQLite methods (`.run()`, `.get()`, `.all()`). All Drizzle queries must be `await`ed so they work identically across both SQLite and PostgreSQL.

---

## 🧪 Testing & Verification Matrix

Rico includes **31 automated test suites** covering financial guardrails, dual-database safety, payment provider safety, generative UI, semantic browser automation, and live auth E2E. Run the full local pre-flight check (static guardrails + dual typecheck + dual ESLint + all 25 isolated SQLite suites) with a single command:

```bash
npm test
```

### Individual Test Commands

| Command | Scope | What It Verifies |
| :--- | :--- | :--- |
| `npm run check:guardrails` | 8 Static Checks | Node >=22.12 check, zero `.run()/.get()/.all()` in prod code, zero `@ts-ignore` in safety/payment/auth/cron paths, sentinel isolation, two-step UI payment flow, zero secret leaks, lockfile/migration integrity, and `RicoUI` self-containment. |
| `npm run typecheck` | TypeScript | Runs `tsc --noEmit` across both root `Rico` and `website/`. |
| `npm run lint:all` | ESLint | Runs `next lint` across both root `Rico` and `website/`. |
| `npm run test:ci:sqlite` | 25 Suites (SQLite) | Runs all 25 unit, guardrail, PayPal stub, ownership isolation, AI agent, `RicoUI`, semantic browser, MCP, OCR, watchdog, credits & omnichannel suites against an ephemeral temp DB. |
| `npm run test:ci:postgres` | 4 Suites (81 PG Cases) | Runs `test:postgres-runtime`, `test:payment-pg`, `test:payment-paths`, and `test:sentinel-cron` against a real PostgreSQL 16 server (`TEST_DATABASE_URL`). |
| `npm run build:auth-test && npm run test:supabase-auth` | 32 Cases (E2E Server) | Builds production Next.js bundle, boots `next start` with a local GoTrue auth server, and tests login, refresh rotation, cookie tampering & payment confirmation. |
| `npm run test:browser` | 5 Cases (Playwright) | Launches headless Chromium to verify DOM price scraping and parallel helper bots. |
| `npm run eval:decisions` | Decision Evals (7 Domains) | Benchmarks accuracy, P50/P95 latency, calibration error (ECE), estimated cost & multi-provider parity offline (or `--live` with BYOK keys). |

---

## 🤝 Contributing & Engineering Standards

Contributions from humans and AI coding agents are welcome. Because financial software cannot tolerate subtle regressions or type-safety shortcuts, **every Pull Request is automatically audited before maintainer review.**

### Mandatory Rules for All Contributors

1. **Never Use SQLite-Only Synchronous Calls in Production Code:**
   - Do **not** use `.run()`, `.get()`, or `.all()` on Drizzle queries in `src/` outside of test files. Always `await` Drizzle queries so PostgreSQL compatibility is preserved.
2. **Zero Type-Safety Suppressions in Critical Paths:**
   - `@ts-ignore`, `@ts-nocheck`, and `@ts-expect-error` are strictly blocked by `scripts/ci-guardrails.mjs` inside `src/lib/safety/`, `src/lib/payments/`, `src/lib/paypal/`, `src/lib/auth/`, `src/app/api/payments/`, `src/app/api/paypal/`, and `src/app/api/cron/`.
3. **Never Bypass Two-Step Payment Confirmation:**
   - New UI actions, chat tools, or webhooks must never capture payments directly or write raw records to `/api/transactions`. All user-initiated mandate runs must go through `/api/payments/quote` and `/api/payments/execute` with a server-signed `confirmToken`, and all payment captures must pass through `executeAtomicPaymentTransaction`.
4. **Never Mutate `sqlite.db` in Commits:**
   - Do not commit changes to `sqlite.db`. Always use `npm run test:ci:sqlite` (which uses an isolated temporary SQLite file) or reset `sqlite.db` via `git checkout -- sqlite.db` before committing.
5. **Verify Both Apps When Touching Shared Types or Assets:**
   - Always run `npm test` and `npm run build:website` locally before pushing your branch.

---

## 🛡️ 6-Gate Automated CI/CD Pipeline

Every Pull Request and every merge to `main` automatically triggers `.github/workflows/ci.yml`:

```text
[ PR Opened / Synchronized or Push to main ]
                     │
   ┌─────────────────┼─────────────────┬──────────────────────┬──────────────────────┐
   ▼                 ▼                 ▼                      ▼                      ▼
[Gate 1]          [Gate 2]          [Gate 3]               [Gate 4]               [Gate 5]
Static Guardrails 25 Isolated       PostgreSQL 16          Dual Next.js Build     Playwright
TS + ESLint       SQLite Suites     Concurrency & Chaos    + Live Auth E2E        Chromium DOM
   │                 │                 │                      │                      │
   └─────────────────┴─────────────────┴──────────┬───────────┴──────────────────────┘
                                                  ▼
                                     [ Gate 6: ci-gate Verdict ]
                            • Posts diagnostic table comment on the PR
                            • Gives exact local repro command if any gate fails
                            • Unlocks merge to main only when all 5 gates pass
```

If any check fails on your PR, the **Rico Automated Pipeline Verdict Bot** comments directly on the PR with the failing gate and the exact command to reproduce and fix it locally.

---

## ☁️ Production Deployment & Scheduled Monitoring

### Deploying on Render
Rico includes a declarative `render.yaml` Blueprint:
1. Push or fork this repository to GitHub.
2. In the [Render Dashboard](https://dashboard.render.com), select **New +** ➔ **Blueprint** and connect your repository.
3. Configure your secret environment variables (`AUTH_SECRET`, `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `GEMINI_API_KEY`, `CRON_SECRET`, and `SUPABASE_DATABASE_URL` if running in PostgreSQL mode).
4. Set **Auto-Deploy** to **After CI Checks Pass**.

### Scheduled 24/7 Price Sentinel Monitoring
Rico's background price auditor (`POST /api/cron/sentinel`) is triggered externally so it works cleanly on serverless and container platforms:
- Set `CRON_SECRET` (at least 32 characters, e.g., `openssl rand -hex 32`) on your production server.
- Add `RICO_PRODUCTION_URL` and `CRON_SECRET` to your GitHub Repository Secrets (`Settings` ➔ `Secrets and variables` ➔ `Actions`).
- `.github/workflows/sentinel-cron.yml` will automatically invoke `POST /api/cron/sentinel` daily at `06:00 UTC` (or on-demand via `workflow_dispatch`). Audits only inspect prices and raise anomaly holds/alerts—**monitoring never executes payments.**

---

## 🔒 Security Model

- **Zero-Knowledge Card Vaulting:** Payment card numbers and CVVs are isolated inside hosted payment frames and tokenized vault rails; raw PANs are never exposed to LLM prompts or application logs.
- **Sealed HttpOnly Session & Refresh Cookies:** Supabase access and refresh tokens are never exposed to browser JavaScript (`accessToken: ""` in JSON responses) and are sealed inside HMAC-SHA256 / AES-GCM `HttpOnly; Secure; SameSite=Lax` cookies (`src/lib/auth/`).
- **Cross-Tenant Mandate Isolation:** Every mandate, transaction, audit log, and Sentinel alert is strictly bound to its verified `owner_id` foreign key and enforced across every API route.
- **Vulnerability Disclosure:** See [`SECURITY.md`](SECURITY.md) for private security reporting guidelines.

---

## 📄 License

Distributed under the **MIT License**. See [`LICENSE`](LICENSE) for full details.
