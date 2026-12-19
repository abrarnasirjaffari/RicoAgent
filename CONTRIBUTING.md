# Contributing to RicoAgent

Thanks for your interest in RicoAgent! This guide walks first-time
open-source contributors through setup on Windows, macOS, and Linux,
claiming an issue, and opening a clean pull request. If anything here is
unclear, ask on the issue you are working on — questions are welcome.

## Before you start

You will need:

- **Git** — <https://git-scm.com/downloads>
- **Node.js 22.12 or newer** (the project requires `>= 22.12.0`) — check
  your version with `node --version`. Installers and version managers:
  - Windows / macOS: <https://nodejs.org/> (LTS installer), or
    [nvm-windows](https://github.com/coreybutler/nvm-windows) /
    [nvm](https://github.com/nvm-sh/nvm)
  - Linux: your distribution's package may be older than 22.12, so
    [nvm](https://github.com/nvm-sh/nvm) is the easiest way to get a
    current Node: `nvm install 22 && nvm use 22`
- A GitHub account.

Rico runs locally with SQLite and a built-in simulator mode by default,
so you do **not** need any paid API keys to get started.

## 1. Claim an issue

1. Browse the [open issues](https://github.com/abrarnasirjaffari/RicoAgent/issues).
   Issues labelled `good first issue` are designed to be completed in one
   small pull request.
2. Comment **"I'd like to claim this!"** on the issue and wait to be
   assigned before starting, so two people don't build the same thing.
3. Keep your change scoped to that one issue — small, focused PRs are
   reviewed and merged much faster than large ones.

## 2. Fork and clone

Fork the repository on GitHub (the **Fork** button on the repo page),
then clone **your fork**:

### Windows (PowerShell)

```powershell
git clone https://github.com/<your-username>/RicoAgent.git
cd RicoAgent
git remote add upstream https://github.com/abrarnasirjaffari/RicoAgent.git
```

### macOS / Linux

```bash
git clone https://github.com/<your-username>/RicoAgent.git
cd RicoAgent
git remote add upstream https://github.com/abrarnasirjaffari/RicoAgent.git
```

All pull requests target the single **`main`** branch directly — there
are no `dev` or `track/*` branches. Before starting work, sync your fork:

```bash
git checkout main
git pull upstream main
git checkout -b fix/short-description-of-your-change
```

## 3. Install and run

The commands below are the same on Windows (PowerShell), macOS, and
Linux:

```bash
npm install
npm --prefix website install
npm run dev
```

Then open <http://localhost:3000> (web app) or
<http://localhost:3000/desktop> (desktop UI preview).

Optional configuration: copy `.env.example` to `.env.local` if you want
to add Gemini, DeepSeek, PayPal Sandbox, or PostgreSQL. Never commit
`.env.local` or any real keys.

### Where things live

| Folder | What it is |
| --- | --- |
| `src/` | Core app (web UI, API routes, safety/payment logic) |
| `src-tauri/` | Windows/Linux/macOS desktop app (Tauri v2) |
| `extension/` | Chromium MV3 browser extension |
| `website/` | Marketing/docs site |
| `packages/protocol/` | Shared zero-dependency types |
| `packages/sdk/`, `packages/python-sdk/` | SDKs |
| `catalogs/` | Local credit/discount catalogs |
| `skills/` | Modular `SKILL.md` playbooks |
| `mobile/` | Reserved for v1.5 |

Keep a PR scoped to one folder/feature where possible.

## 4. Mandatory guardrail rules

These rules come from the README and are enforced by CI
(`npm run check:guardrails`). In plain language:

- **Always `await` database queries.** Rico uses Drizzle so the same code
  runs on SQLite locally and PostgreSQL in production. The SQLite-only
  shortcuts `.run()`, `.get()`, and `.all()` break that portability, so
  they are banned in `src/` — write `await db.select()...` style queries
  instead.
- **Never bypass the payment safety flow.** Payments must go through
  `/api/payments/quote` and `/api/payments/execute` so budget checks,
  price-spike holds, and two-step confirmation always run. Don't add a
  shortcut that moves money around them.
- **Never commit `sqlite.db`.** It is your local database file, not
  source code. If it shows up in `git status`, leave it out of your
  commit (same for `.env.local` and other secrets).
- **Report security issues privately** via [`SECURITY.md`](SECURITY.md),
  not in a public issue.

## 5. Test before you push

Run the full test suite and make sure it passes:

```bash
npm test
```

`npm test` runs the guardrail checks, typechecking, linting, and the
SQLite unit/guardrail suites. The pull request template lists the
individual commands (`npm run check:guardrails`, `npm run typecheck`,
`npm run lint:all`, `npm run test:ci:sqlite`, `npm run build`,
`npm run build:website`) if you want to run them one at a time. If your
change touches `src/lib/safety/`, `src/lib/payments/`,
`src/lib/paypal/`, `src/db/`, or `drizzle/`, the template also asks for
the PostgreSQL and auth suites.

## 6. Open a pull request

```bash
git add <the files you changed>
git commit -m "docs: short summary of the change"
git push origin fix/short-description-of-your-change
```

Then open a pull request from your branch to
`abrarnasirjaffari/RicoAgent` **`main`**:

- Fill in the pull request template (summary, verification checklist,
  financial-safety impact).
- Link the issue you claimed, e.g. `Closes #93`, so it closes
  automatically when your PR merges.
- Paste the result of `npm test` (or note exactly what you ran) so
  reviewers can see the change was verified.
- Keep unrelated refactors, formatting churn, and generated files out of
  the PR.

A maintainer will review your PR. If changes are requested, push new
commits to the same branch — the PR updates automatically. Thanks for
contributing!
