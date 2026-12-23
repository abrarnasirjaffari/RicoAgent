import React from "react";
import Link from "next/link";
import { RoadmapNavbar } from "@/components/roadmap/RoadmapNavbar";
import { SiteFooter } from "@/components/home/SiteFooter";
import {
  DocsArticleLayout,
  DocsSection,
  DocsParagraph,
  DocsTable,
  DocsSteps,
  DocsBullets,
  DocsCallout,
} from "@/components/docs/DocsArticleLayout";

function CommandBlock({ label, command }: { label: string; command: string }) {
  return (
    <div className="w-full rounded-[8px] bg-[#111114] border border-[#27272A] px-[16px] py-[12px] flex flex-col gap-[6px]">
      <span className="font-sans text-[12px] leading-[16px] text-[#7A7A86]">{label}</span>
      <pre className="m-0 overflow-x-auto font-mono text-[13px] leading-[20px] text-[#F4F4F6] select-all">
        <code>{command}</code>
      </pre>
    </div>
  );
}

export default function ContributingDocsPage() {
  return (
    <main className="w-full min-h-screen bg-[#09090B] flex flex-col items-center overflow-x-hidden">
      <div className="box-border w-full h-fit flex flex-col gap-0 justify-start items-center bg-[#09090B] overflow-hidden">
        <RoadmapNavbar />
        <DocsArticleLayout
          activeSlug="contributing"
          title="Contributing & Local Tests"
          lede={
            <>
              A quick-guide to the RICO codebase architecture, your first pull request workflow,
              and the exact local test commands used by our 6-Gate CI pipeline.
            </>
          }
          outline={[
            { id: "architecture-folder-map", label: "Architecture Folder Map" },
            { id: "first-pr-workflow", label: "First PR Quick-Start" },
            { id: "core-verification-commands", label: "Core Verification Commands" },
            { id: "individual-test-suites", label: "Running Individual Suites" },
            { id: "engineering-guardrails", label: "Engineering Guardrails" },
          ]}
          prevPager={{ title: "Keyboard shortcuts", href: "/docs/keyboard-shortcuts" }}
        >
          <DocsSection id="architecture-folder-map" title="Architecture Folder Map" first>
            <DocsParagraph>
              RICO is organized as a single repository containing the core Next.js + SQLite
              financial agent app, modular community playbooks, and the public marketing and
              documentation site.
            </DocsParagraph>
            <DocsTable
              headers={["Directory", "Purpose", "Key Entry Points"]}
              colWidths={["w-[180px]", "w-[320px]", "w-[220px]"]}
              rows={[
                [
                  <code key="lib">src/lib/</code>,
                  "Core financial guardrails, payment rails, SKILL.md parser & injector, OCR, watchdog, MCP adapters, and RicoUI runtime.",
                  "skills/, safety/, paypal/, browser/, ricoui/",
                ],
                [
                  <code key="comp">src/components/</code>,
                  "Workspace UI, Spending Ledger, RICO-DOC, RICO-Excel, desktop views, and live verification viewport components.",
                  "RICO/, RICO-DOC/, RICO-Excel/, desktop/",
                ],
                [
                  <code key="skills">skills/</code>,
                  "Open-source modular SKILL.md playbooks auto-discovered at runtime and shown in the in-app Skill Store.",
                  "core/, finance-ops/, founder-playbooks/, TEMPLATE.md",
                ],
                [
                  <code key="web">website/</code>,
                  "Public marketing, pricing, roadmap, changelog, FAQ, and documentation site (ricoagent.tech).",
                  "website/src/app/, website/src/components/",
                ],
              ]}
            />
          </DocsSection>

          <DocsSection id="first-pr-workflow" title="First PR Quick-Start">
            <DocsParagraph>
              Most beginner-friendly issues are scoped to be completed in a single focused Pull
              Request. Start by browsing open{" "}
              <Link
                href="https://github.com/abrarnasirjaffari/RicoAgent/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#F4F4F6] underline decoration-[#52525B] underline-offset-4 hover:decoration-[#F4F4F6]"
              >
                good first issue
              </Link>{" "}
              tickets on GitHub.
            </DocsParagraph>
            <DocsSteps
              steps={[
                {
                  lead: "Claim an issue.",
                  body: 'Comment "I\'d like to claim this!" on an unassigned issue with a brief plan so maintainers can assign it and prevent duplicate work.',
                },
                {
                  lead: "Fork & branch off main.",
                  body: "Clone your fork locally and create a descriptive feature branch such as feat/my-playbook or fix/ledger-date-format.",
                },
                {
                  lead: "Run local checks before pushing.",
                  body: "Execute the targeted test suite for your area plus the full guardrail and typecheck scripts below.",
                },
                {
                  lead: "Open a small, focused PR.",
                  body: "Reference the issue number (e.g., Closes #123) and include a short summary of the tests you ran locally.",
                },
              ]}
            />
          </DocsSection>

          <DocsSection id="core-verification-commands" title="Core Verification Commands">
            <DocsParagraph>
              Every Pull Request is validated by RICO&apos;s automated CI pipeline. Run these
              commands locally from the repository root to verify your changes before opening a PR:
            </DocsParagraph>
            <div className="w-full flex flex-col gap-[12px]">
              <CommandBlock
                label="Run the full local verification suite (guardrails + typecheck + lint + all SQLite suites)"
                command="npm test"
              />
              <CommandBlock
                label="Type-check both the main RICO app and the website/ app"
                command="npm run typecheck"
              />
              <CommandBlock
                label="Run static architectural & financial security guardrails"
                command="npm run check:guardrails"
              />
              <CommandBlock
                label="Lint and build the public website (required for website/ PRs)"
                command="npm run lint:website && npm run build:website"
              />
            </div>
          </DocsSection>

          <DocsSection id="individual-test-suites" title="Running Individual Suites">
            <DocsParagraph>
              While iterating on a specific subsystem, you can run its individual test script in
              under a second instead of running the full suite:
            </DocsParagraph>
            <DocsTable
              headers={["Area", "Command", "What It Tests"]}
              colWidths={["w-[180px]", "w-[220px]", "w-[320px]"]}
              rows={[
                [
                  "Modular Skills",
                  <code key="t-skills">npm run test:skills</code>,
                  "SKILL.md YAML parser, registry discovery, zero-asterisk prompt injection, and trigger matching.",
                ],
                [
                  "Financial Safety",
                  <code key="t-safety">npm run test:safety</code>,
                  "Hard budget ceiling enforcement, anomaly holds, and guardrail blocks.",
                ],
                [
                  "Payment Intents",
                  <code key="t-pay">npm run test:payment-intent</code>,
                  "Two-step quote + confirmToken verification and UI bypass guards.",
                ],
                [
                  "Invoice OCR",
                  <code key="t-ocr">npm run test:ocr</code>,
                  "Receipt line-item math, multi-currency parsing, and tax deduction rules.",
                ],
                [
                  "Watchdog & Credits",
                  <code key="t-watch">npm run test:watchdog</code>,
                  "Free-trial expiry alerts, 60-day auto-renew lock-in windows, and zombie seats.",
                ],
                [
                  "All SQLite Suites",
                  <code key="t-sql">npm run test:ci:sqlite</code>,
                  "Runs all 25 unit, guardrail, PayPal stub, and ownership isolation suites.",
                ],
              ]}
            />
          </DocsSection>

          <DocsSection id="engineering-guardrails" title="Engineering Guardrails">
            <DocsParagraph>
              Because RICO handles financial mandates and payment guardrails,{" "}
              <code>npm run check:guardrails</code> automatically enforces a few strict rules on
              every PR:
            </DocsParagraph>
            <DocsBullets
              items={[
                {
                  lead: "Zero leaked secrets or test keys.",
                  body: "Never commit .env files, live API keys, or realistic-looking credentials in example files.",
                },
                {
                  lead: "No @ts-ignore in critical paths.",
                  body: "Payment, safety, and authentication modules must stay strictly typed with zero type suppressions.",
                },
                {
                  lead: "Clean SKILL.md formatting.",
                  body: "Playbooks under skills/ must avoid markdown asterisks (** or * ) so injected prompts remain clean.",
                },
              ]}
            />
            <DocsCallout title="Looking for a first issue?">
              Check out{" "}
              <code className="text-[#F4F4F6]">skills/TEMPLATE.md</code> to contribute a community
              finance playbook, or grab any unassigned{" "}
              <code className="text-[#F4F4F6]">good first issue</code> in the GitHub Issues tab.
            </DocsCallout>
          </DocsSection>
        </DocsArticleLayout>
        <SiteFooter />
      </div>
    </main>
  );
}
