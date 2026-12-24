# RicoAgent

[![CI](https://github.com/abrarnasirjaffari/RicoAgent/actions/workflows/ci.yml/badge.svg)](https://github.com/abrarnasirjaffari/RicoAgent/actions/workflows/ci.yml)
[![CodeQL](https://github.com/abrarnasirjaffari/RicoAgent/actions/workflows/codeql.yml/badge.svg)](https://github.com/abrarnasirjaffari/RicoAgent/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

RicoAgent is an AI agent for finance. It helps startups, students, and individuals manage money, spending, and payments, and get credits, discounts, and useful tools to save money.

- Website: [www.ricoagent.tech](https://www.ricoagent.tech)
- Open source (MIT License)
- 500+ waitlist users, built by a 3-person team and contributors

## Who it is for

- **Startups:** Track spending, watch SaaS renewals and price hikes, check invoices, and find startup credit programs.
- **Students:** Find student discounts and free tools, watch free trials, and stay on budget.
- **Individuals:** Set spending limits, organize bills and receipts, and approve payments before money moves.

## Quickstart

Requires Node.js `>= 22.12.0`.

```bash
git clone https://github.com/abrarnasirjaffari/RicoAgent.git
cd RicoAgent
npm install
npm run dev
```

Open `http://localhost:3000` (web app) or `http://localhost:3000/desktop` (desktop UI preview).

Rico runs locally with SQLite and built-in simulator mode by default, so you do not need paid API keys. Copy `.env.example` to `.env.local` to add Gemini, DeepSeek, PayPal Sandbox, or PostgreSQL.

## What works today

- **Spending rules and safety checks:** Budget ceilings, >20% price-spike holds, duplicate charge protection, and two-step payment confirmation (`confirmToken`).
- **AI workspace and desktop UI:** Chat (Gemini, DeepSeek, or local fallback), docs, spreadsheets, dashboards, and the `/desktop` interface with isolated Spaces and local `MEMORY.md` / `SOUL.md`.
- **Credits, discounts, and skills:** Startup and student credit matcher, invoice OCR, trial/renewal watchdog, and modular `SKILL.md` playbooks in `skills/`.
- **Browser checks and alerts:** Playwright price checks, Telegram/WhatsApp/Slack webhooks, PayPal Sandbox/mock execution, and optional MCP adapters.

## Planned for v1 launch (in progress)

We are moving RicoAgent to a local-first desktop app so your financial data stays on your own computer. These decided v1 features are in progress and not all finished yet:

- **Windows and Linux desktop app:** Tauri v2 (`src-tauri/`) with local SQLite and a background scheduler (macOS later).
- **Chromium browser extension:** Works in Chrome, Edge, Brave, Arc, Opera, and Vivaldi with instant mouse/keyboard takeover and `Esc Esc` stop.
- **Browser-first and Teach Mode:** Automate web tools in the browser without developer APIs or MCP setup, and teach Rico new flows once to save reusable `SKILL.md` playbooks.
- **Local vault and assisted checkout:** Keep API keys, logins, and optional cards in your OS Keychain as tokens so the AI never sees raw secrets, with 1-tap approval before paying.
- **Local catalogs:** Built-in lists of startup programs, partner discounts, and active investors in `catalogs/` (currently being populated).
- **Spaces, phone control, and voice:** Separate Personal Finance, Company CFO, and Student Hub spaces, Telegram/WhatsApp remote control, Live Voice, and a fast local decision layer.

## Tests and contributing

Contributions are welcome. New here? Start with the beginner-friendly [CONTRIBUTING.md](CONTRIBUTING.md) guide (Windows, macOS, and Linux setup), then check [open issues](https://github.com/abrarnasirjaffari/RicoAgent/issues) to get started.

```bash
npm --prefix website install
npm test
```

Before opening a PR:
- Always `await` Drizzle database queries (no SQLite-only `.run()`, `.get()`, or `.all()` in `src/`).
- Never bypass `/api/payments/quote` and `/api/payments/execute`, and do not commit changes to `sqlite.db`.
- Report security issues privately via [`SECURITY.md`](SECURITY.md).

## License

MIT — see [`LICENSE`](LICENSE).

## Contributors

Thanks to everyone helping build RicoAgent. New contributors are added here automatically when their PR is merged.

<!-- CONTRIBUTORS:START -->
<table>
  <tr>
    <td align="center" valign="top" width="120">
      <a href="https://github.com/abrarnasirj">
        <img src="https://avatars.githubusercontent.com/u/224425592?v=4&amp;s=100" width="64" height="64" alt="abrarnasirj" /><br />
        <sub><b>@abrarnasirj</b></sub>
      </a>
    </td>
    <td align="center" valign="top" width="120">
      <a href="https://github.com/abrarnasirjaffari">
        <img src="https://avatars.githubusercontent.com/u/186157524?v=4&amp;s=100" width="64" height="64" alt="abrarnasirjaffari" /><br />
        <sub><b>@abrarnasirjaffari</b></sub>
      </a>
    </td>
    <td align="center" valign="top" width="120">
      <a href="https://github.com/saad0-0hehe">
        <img src="https://avatars.githubusercontent.com/u/190999540?v=4&amp;s=100" width="64" height="64" alt="saad0-0hehe" /><br />
        <sub><b>@saad0-0hehe</b></sub>
      </a>
    </td>
    <td align="center" valign="top" width="120">
      <a href="https://github.com/BlazedLith">
        <img src="https://avatars.githubusercontent.com/u/128648028?v=4&amp;s=100" width="64" height="64" alt="BlazedLith" /><br />
        <sub><b>@BlazedLith</b></sub>
      </a>
    </td>
    <td align="center" valign="top" width="120">
      <a href="https://github.com/BernardoCarvajal">
        <img src="https://avatars.githubusercontent.com/u/163200059?v=4&amp;s=100" width="64" height="64" alt="BernardoCarvajal" /><br />
        <sub><b>@BernardoCarvajal</b></sub>
      </a>
    </td>
    <td align="center" valign="top" width="120">
      <a href="https://github.com/faisaliqbalkhattak">
        <img src="https://avatars.githubusercontent.com/u/155758917?v=4&amp;s=100" width="64" height="64" alt="faisaliqbalkhattak" /><br />
        <sub><b>@faisaliqbalkhattak</b></sub>
      </a>
    </td>
  </tr>
  <tr>
    <td align="center" valign="top" width="120">
      <a href="https://github.com/daytonruell">
        <img src="https://avatars.githubusercontent.com/u/361657369?v=4&amp;s=100" width="64" height="64" alt="daytonruell" /><br />
        <sub><b>@daytonruell</b></sub>
      </a>
    </td>
    <td align="center" valign="top" width="120">
      <a href="https://github.com/hammadjaffari472-byte">
        <img src="https://avatars.githubusercontent.com/u/368539965?v=4&amp;s=100" width="64" height="64" alt="hammadjaffari472-byte" /><br />
        <sub><b>@hammadjaffari472-byte</b></sub>
      </a>
    </td>
  </tr>
</table>
<!-- CONTRIBUTORS:END -->
