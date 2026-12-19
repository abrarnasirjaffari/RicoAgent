import React from "react";
import Link from "next/link";

type MilestoneStatus = "Shipped" | "In progress" | "Planned";

interface RoadmapItem {
  title: string;
  description: string;
  status: MilestoneStatus;
  href?: string;
}

interface RoadmapPhase {
  headingLine1: string;
  headingLine2: string;
  items: RoadmapItem[];
}

const ROADMAP_PHASES: RoadmapPhase[] = [
  {
    headingLine1: "Desktop",
    headingLine2: "Local-First",
    items: [
      {
        title: "Local-First Desktop App (macOS, Windows, Linux)",
        description:
          "Run RICO directly on your machine with local SQLite storage, 60-second onboarding, isolated Spaces, and zero cloud lock-in.",
        status: "In progress",
      },
      {
        title: "100% Offline AI (Ollama & LM Studio)",
        description:
          "Connect local open-weight models for private budget audits, receipt OCR, and playbooks with zero monthly API bills.",
        status: "In progress",
      },
      {
        title: "OS Keychain Vault & Encrypted Local Backups",
        description:
          "Store credentials in Windows Credential Manager, macOS Keychain, or Linux Secret Service with AES-256-GCM local backup exports.",
        status: "Planned",
      },
      {
        title: "Persistent Browser Profiles & Watched Folders",
        description:
          "Keep authenticated merchant sessions local and auto-ingest downloaded PDF invoices straight into your Spending Ledger.",
        status: "Planned",
      },
    ],
  },
  {
    headingLine1: "Multi-Rail",
    headingLine2: "Payments",
    items: [
      {
        title: "Global $0 Payment Rails & Multi-Currency Budgets",
        description:
          "Track PKR, EUR, GBP, AED, INR, and USD side by side, catch hidden international FX markups, and budget without requiring PayPal.",
        status: "In progress",
      },
      {
        title: "Pluggable Payment Rail & Virtual Card Adapters",
        description:
          "Bring your own cards and rails via modular adapters for Wise, PayPal, Stripe Link, and virtual card providers.",
        status: "Planned",
      },
      {
        title: "Self-Custody USDC (x402) & Lightning (NWC)",
        description:
          "Optional programmable micro-payment rails with deterministic per-merchant dollar ceilings enforced outside the LLM.",
        status: "Planned",
      },
      {
        title: "Assisted Checkout & 3DS Live Takeover",
        description:
          "Let RICO verify final checkout totals at 30 FPS and hand you instant mouse/keyboard control for OTP, 3DS, or CAPTCHA prompts.",
        status: "Shipped",
      },
    ],
  },
  {
    headingLine1: "Mobile",
    headingLine2: "Companion",
    items: [
      {
        title: "Local-First Mobile Companion (iOS & Android)",
        description:
          "Review spending ceilings, approve pending renewals with 1 tap, and check budgets on the go with offline SQLite storage.",
        status: "Planned",
      },
      {
        title: "Encrypted Local Wi-Fi / LAN Sync",
        description:
          "Sync your Desktop RICO ledger directly with your phone over local Wi-Fi (mDNS) without routing financial data through a cloud server.",
        status: "Planned",
      },
      {
        title: "Camera Receipt Scanner & Quick Cash Entry",
        description:
          "Snap paper receipts or log cash expenses in seconds and categorize them automatically into your monthly budget.",
        status: "Planned",
      },
      {
        title: "Two-Way Telegram, WhatsApp & Slack CFO Chat",
        description:
          "Approve price-spike alerts, freeze mandates, or ask spending questions directly from your favorite messaging app.",
        status: "In progress",
      },
    ],
  },
  {
    headingLine1: "Open-Source",
    headingLine2: "Ecosystem",
    items: [
      {
        title: "Community SKILL.md Playbook Marketplace",
        description:
          "Browse, install, and contribute open-source finance, tax, student credit, and freelancer cash-flow playbooks.",
        status: "Shipped",
        href: "/docs/contributing",
      },
      {
        title: "Rico Chrome Extension Bridge",
        description:
          "See live mandate ceiling badges, spot price hikes on checkout pages, and relay assisted cancellations from your browser.",
        status: "Planned",
      },
      {
        title: "Connectors & MCP Hub Store",
        description:
          "1-click installable MCP adapters for GitHub, Notion, Slack, Stripe, and custom FinOps tools with granular permissions.",
        status: "In progress",
      },
      {
        title: "TypeScript & Python Guardrail SDKs (rico-py)",
        description:
          "Wrap any AI agent with deterministic quoted-price grounding, spending caps, and signed webhook verification.",
        status: "Shipped",
      },
    ],
  },
];

function StatusBadge({ status }: { status: MilestoneStatus }) {
  const dotClass =
    status === "Shipped"
      ? "bg-[#34D399]"
      : status === "In progress"
        ? "bg-[#FFFFFFB3]"
        : "bg-[#FFFFFF38]";

  return (
    <div className="box-border w-fit shrink-0 h-fit flex flex-row gap-[8px] p-[3px_0px_0px_0px] justify-start items-center">
      <div className={`box-border w-[6px] shrink-0 h-[6px] rounded-[50%] ${dotClass}`} />
      <div className="text-[13.5px]/[normal] box-border text-[#F4F4F6A3] font-[Geist,system-ui,sans-serif] font-medium tracking-[-0.067px] text-left [white-space:nowrap]">
        {status}
      </div>
    </div>
  );
}

function OutArrowIcon({ stroke = "#F4F4F6" }: { stroke?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      preserveAspectRatio="none"
      xmlns="http://www.w3.org/2000/svg"
      className="box-border w-[15px] shrink-0 h-[15px] overflow-visible"
    >
      <path
        d="M9 6.65032c0 0 6.9383-0.54273 7.9154 0.43431 0.977 0.97704 0.4342 7.91537 0.4342 7.91537m-0.8496-7.5l-10 10"
        fill="none"
        stroke={stroke}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export function RoadmapMainShell() {
  return (
    <div
      data-pencil-id="Y8kKZQ"
      data-pencil-name="Roadmap Main Shell"
      className="box-border w-full max-w-[1440px] h-fit shrink-0 flex flex-col gap-0 p-[112px_120px_48px_120px] justify-start items-center bg-[#09090B]"
    >
      <div
        data-pencil-id="sTdxZ"
        data-pencil-name="Roadmap Header"
        className="box-border w-full max-w-[736px] h-fit shrink-0 flex flex-col gap-[20px] justify-start items-center"
      >
        <div
          data-pencil-id="ZEqIB"
          data-pencil-name="Roadmap Title"
          className="text-[68px]/[68px] box-border text-[#F4F4F6] font-[Geist,system-ui,sans-serif] font-semibold tracking-[-3.06px] text-center"
        >
          Roadmap
        </div>
        <div
          data-pencil-id="PTZ3r"
          data-pencil-name="Roadmap Lede"
          className="text-[20px]/[30px] box-border text-[#F4F4F6A3] font-[Geist,system-ui,sans-serif] font-normal text-center"
        >
          Local-first desktop and mobile, global $0 payment rails, and open-source contributor
          tracks—built in the open.
        </div>
      </div>

      <div
        data-pencil-id="clqs5"
        data-pencil-name="Roadmap Groups Container"
        className="box-border w-full max-w-[960px] h-fit shrink-0 flex flex-col gap-0 p-[88px_0px_0px_0px] justify-start items-start bg-[#09090B]"
      >
        {ROADMAP_PHASES.map((phase) => (
          <div
            key={`${phase.headingLine1}-${phase.headingLine2}`}
            className="box-border w-full h-fit shrink-0 flex flex-row gap-[48px] p-[40px_0px] justify-start items-start border-t border-[#FFFFFF14]"
          >
            <div className="box-border w-[224px] shrink-0 h-fit flex flex-col gap-0 justify-start items-start">
              <div className="text-[28px]/[32px] box-border text-[#F4F4F6] font-[Geist,system-ui,sans-serif] font-semibold tracking-[-0.98px] text-left">
                {phase.headingLine1}
                <br />
                {phase.headingLine2}
              </div>
            </div>

            <div className="box-border flex-1 h-fit flex flex-col gap-0 justify-start items-start">
              {phase.items.map((item, idx) => (
                <div
                  key={item.title}
                  className={`box-border w-full h-fit shrink-0 flex flex-row gap-[24px] justify-between items-start ${
                    idx === 0
                      ? "p-[4px_0px_20px_0px]"
                      : "p-[20px_0px] border-t border-[#FFFFFF1A]"
                  }`}
                >
                  <div className="box-border flex-1 h-fit flex flex-col gap-[4px] justify-start items-start">
                    <div className="box-border w-fit h-fit shrink-0 flex flex-row gap-[6px] justify-start items-center">
                      {item.href ? (
                        <Link
                          href={item.href}
                          className="text-[18px]/[23px] box-border text-[#F4F4F6] font-[Geist,system-ui,sans-serif] font-semibold tracking-[-0.36px] text-left no-underline hover:underline inline-flex items-center gap-[6px]"
                        >
                          <span>{item.title}</span>
                          <OutArrowIcon stroke="#F4F4F66B" />
                        </Link>
                      ) : (
                        <div className="text-[18px]/[23px] box-border text-[#F4F4F6] font-[Geist,system-ui,sans-serif] font-semibold tracking-[-0.36px] text-left">
                          {item.title}
                        </div>
                      )}
                    </div>
                    <div className="text-[15.5px]/[24px] box-border text-[#F4F4F6A3] font-[Geist,system-ui,sans-serif] font-normal text-left">
                      {item.description}
                    </div>
                  </div>
                  <StatusBadge status={item.status} />
                </div>
              ))}
            </div>
          </div>
        ))}

        {/* Open-Source Contributor Callout */}
        <div className="box-border w-full h-fit shrink-0 flex flex-col gap-[20px] p-[48px_0px_24px_0px] justify-start items-center border-t border-[#FFFFFF14]">
          <div className="text-[28px]/[34px] box-border text-[#F4F4F6] font-[Geist,system-ui,sans-serif] font-semibold tracking-[-0.84px] text-center">
            Want to build a milestone with us?
          </div>
          <div className="text-[16px]/[24px] max-w-[600px] box-border text-[#F4F4F6A3] font-[Geist,system-ui,sans-serif] font-normal text-center">
            Every track has beginner-friendly issues scoped for a single Pull Request—from finance
            playbooks and UI polish to offline AI and global payment adapters.
          </div>
          <div className="box-border w-fit h-fit flex flex-row flex-wrap gap-[12px] p-[8px_0px_0px_0px] justify-center items-center">
            <Link
              href="https://github.com/abrarnasirjaffari/RicoAgent/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22"
              target="_blank"
              rel="noopener noreferrer"
              className="box-border w-fit shrink-0 h-[48px] flex flex-row gap-[8px] p-[0px_22px] justify-center items-center bg-[#F4F4F6] text-[#09090B] rounded-[999px] no-underline hover:bg-[#FFFFFF] transition-colors"
            >
              <span className="text-[15.5px]/[normal] font-[Geist,system-ui,sans-serif] font-semibold tracking-[-0.186px] [white-space:nowrap]">
                Browse good first issues
              </span>
              <OutArrowIcon stroke="#09090B" />
            </Link>
            <Link
              href="https://github.com/abrarnasirjaffari/RicoAgent/issues"
              target="_blank"
              rel="noopener noreferrer"
              className="box-border w-fit shrink-0 h-[48px] flex flex-row gap-[8px] p-[0px_22px] justify-center items-center bg-[#FFFFFF14] [outline:1px_solid_#FFFFFF24] [outline-offset:-0.5px] rounded-[999px] no-underline hover:bg-[#FFFFFF1F] transition-colors"
            >
              <span className="text-[15.5px]/[normal] text-[#F4F4F6] font-[Geist,system-ui,sans-serif] font-medium tracking-[-0.186px] [white-space:nowrap]">
                All GitHub Issues
              </span>
              <OutArrowIcon stroke="#F4F4F6" />
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
