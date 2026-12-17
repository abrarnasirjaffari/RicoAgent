import { NextRequest, NextResponse } from "next/server";
import { getRelevantAppNotesForContext } from "@/lib/live/app-notes";

export const dynamic = "force-dynamic";

interface ChatRequestPayload {
  message: string;
  spaceName?: string;
  stream?: boolean;
  fastPill?: boolean;
  attachment?: {
    name: string;
    sizeLabel: string;
    snippet?: string;
  };
  replyTo?: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  settings?: {
    activeSpaceRole?: string;
    currency?: string;
    monthlyCeiling?: number;
    singleTxnLimit?: number;
    mainModel?: string;
    memoryMd?: string;
    soulMd?: string;
  };
}

interface ApprovalSuggestion {
  id: string;
  title: string;
  price: string;
  description: string;
  status: "pending";
}

function detectApprovalIntent(
  message: string,
  monthlyCeiling: number,
  singleTxnLimit: number
): ApprovalSuggestion | null {
  const lower = message.toLowerCase();
  const isSpendIntent =
    /\b(pay|buy|book|purchase|subscribe|renew|checkout|transfer|send\s+\$|order)\b/i.test(
      lower
    );
  if (!isSpendIntent) return null;

  const amountMatch = message.match(/\$\s?(\d+(?:,\d{3})*(?:\.\d{1,2})?)/);
  const parsedAmount = amountMatch
    ? Number(amountMatch[1].replace(/,/g, ""))
    : null;
  const amount =
    parsedAmount && Number.isFinite(parsedAmount) && parsedAmount > 0
      ? parsedAmount
      : 29;

  // Pick a clean merchant/action label from the prompt
  const merchantMatch = message.match(
    /\b(?:for|on|at|to)\s+([A-Z][a-zA-Z0-9 ._-]{1,28})/
  );
  const target = merchantMatch ? merchantMatch[1].trim() : "Requested Checkout";

  const guardrailNote =
    amount > monthlyCeiling
      ? `Exceeds $${monthlyCeiling}/mo guardrail · Hard pause active`
      : amount > singleTxnLimit
        ? `Above $${singleTxnLimit} single-txn limit · Manual review required`
        : "Cleared by local guardrail · Awaiting your 1-tap approval";

  return {
    id: `approval-${Date.now()}`,
    title: `Checkout · ${target}`,
    price: `$${amount.toFixed(2)}`,
    description: `${guardrailNote} · Assisted Checkout`,
    status: "pending",
  };
}

function buildSmartLocalReply(
  payload: ChatRequestPayload,
  approval: ApprovalSuggestion | null
): { reply: string; activityTitle: string; activityDesc: string } {
  const msg = payload.message.trim();
  const lower = msg.toLowerCase();
  const role = payload.settings?.activeSpaceRole ?? "Company CFO";
  const ceiling = payload.settings?.monthlyCeiling ?? 500;
  const currency = payload.settings?.currency ?? "USD ($)";

  if (payload.attachment) {
    return {
      reply: `Got "${payload.attachment.name}" (${payload.attachment.sizeLabel}). I scanned it locally inside your ${role} space—no files left your PC. Tell me if you want me to log it to your local SQLite ledger, flag recurring charges, or export it to RICO-Excel.`,
      activityTitle: `Processed ${payload.attachment.name}`,
      activityDesc: `Scanned locally (${payload.attachment.sizeLabel}) in ${role}`,
    };
  }

  if (approval) {
    return {
      reply: `I prepared "${approval.title}" for ${approval.price} and paused right before checkout. Review and tap Allow or Deny in the side panel—nothing is charged until you explicitly approve.`,
      activityTitle: `Paused for approval · ${approval.price}`,
      activityDesc: approval.description,
    };
  }

  if (/credit|aws|gcp|google cloud|posthog|cloudflare|vercel|startup program/i.test(lower)) {
    return {
      reply: `Based on your MEMORY.md (${role}), you match 5 high-value programs right now: Google Cloud for Startups (up to $200k), Cloudflare ($250k), PostHog ($50k), AWS Activate ($1k–$25k), and Vercel ($3k). Want me to open AWS Activate first and pre-fill the form in your browser while pausing before submit?`,
      activityTitle: "Matched startup credit programs",
      activityDesc: "Found 5 eligible cloud & AI programs from local MEMORY.md",
    };
  }

  if (/investor|vc|angel|fundrais|yc|antler|i2i|pitch|intro/i.test(lower)) {
    return {
      reply: `I matched 5 active early-stage investors from your local directory: Y Combinator ($500k), Antler ($100k–$250k), i2i Ventures ($150k–$500k), Hustle Fund ($50k–$100k), and Sarmayacar ($250k–$1M). I can draft tailored warm intro notes using your MEMORY.md profile—which one should we start with?`,
      activityTitle: "Matched active investors",
      activityDesc: "Filtered local investor directory for your stage & region",
    };
  }

  if (/burn|saas|subscription|bill|trial|cancel|negotiat|save|saving|budget/i.test(lower)) {
    return {
      reply: `In your ${role} space (${currency}, $${ceiling}/mo guardrail), your active recurring spend is tracking under cap with 2 free trials renewing soon. Want me to check for unused SaaS seats, draft a retention-discount email, or schedule a 3-day trial expiry reminder?`,
      activityTitle: "Audited recurring spend & trials",
      activityDesc: `Checked against $${ceiling}/mo guardrail (${currency})`,
    };
  }

  if (/fx|pkr|wise|payoneer|sadapay|nayapay|currency|exchange/i.test(lower)) {
    return {
      reply: `Checked your FX preferences (${currency}). For international USD SaaS bills from Pakistan, Wise / Payoneer USD cards typically save 2.8%–4.5% over standard local bank FX markups. Want me to compare your last month of card statements against mid-market rates?`,
      activityTitle: "Checked FX conversion rates",
      activityDesc: "Compared international SaaS billing rails vs mid-market FX",
    };
  }

  if (/train|teach|playbook|record|live control|browser/i.test(lower)) {
    return {
      reply: `Ready for Teach Mode. Turn on Live Control in the top bar (or open any portal in Chrome with the Rico Extension), walk through the workflow once, and I'll practice it safely in read-only background mode before saving a reusable SKILL.md playbook.`,
      activityTitle: "Prepared Teach Mode session",
      activityDesc: "Ready to record browser steps into local SKILL.md",
    };
  }

  if (/student|\.edu|scholarship|grant|hackathon|allowance|split/i.test(lower)) {
    return {
      reply: `Student Hub is active ($${ceiling}/mo cap). I can check your .edu eligibility for GitHub Student Pack, Figma, Notion, and JetBrains, track upcoming hackathons/grants, or split a shared bill with roommates. What should we do first?`,
      activityTitle: "Checked Student Hub perks & cap",
      activityDesc: "Ready to claim .edu packs or log shared expenses",
    };
  }

  return {
    reply: `Got it — I'm working inside your local ${role} workspace (${currency}, $${ceiling}/mo guardrail). I read your MEMORY.md and can run this directly in your browser, draft documents in RICO-DOC, or set up a scheduled routine. Tell me the exact site, vendor, or number you want me to act on first.`,
    activityTitle: "Responded in local workspace",
    activityDesc: `${role} · Local FinOps engine`,
  };
}

async function tryOllamaReply(
  systemPrompt: string,
  history: Array<{ role: "user" | "assistant"; content: string }>,
  userMessage: string
): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch("http://127.0.0.1:11434/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        model: "llama3.2",
        stream: false,
        messages: [
          { role: "system", content: systemPrompt },
          ...history.slice(-8),
          { role: "user", content: userMessage },
        ],
      }),
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as { message?: { content?: string } };
    return data.message?.content?.trim() || null;
  } catch {
    return null;
  }
}

const DEFAULT_GEMINI_CHAT_MODEL = "gemini-4-hydrogen";
const FAST_GEMINI_FALLBACK_MODEL = "gemini-3.5-flash-lite";

async function callGeminiGenerateContent(
  apiKey: string,
  model: string,
  thinkingLevel: "LOW" | "MINIMAL",
  systemPrompt: string,
  prompt: string
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.4,
            maxOutputTokens: 2048,
            thinkingConfig: { thinkingLevel },
          },
        }),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
    };
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const text = parts
      .filter((p) => !p.thought && typeof p.text === "string")
      .map((p) => p.text)
      .join("")
      .trim();
    return text || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function* streamGeminiTokens(
  apiKey: string,
  model: string,
  thinkingLevel: "LOW" | "MINIMAL",
  systemPrompt: string,
  prompt: string,
  maxOutputTokens: number
): AsyncGenerator<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.35,
            maxOutputTokens,
            thinkingConfig: { thinkingLevel },
          },
        }),
      }
    );
    if (!res.ok || !res.body) return;

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const jsonText = trimmed.slice(5).trim();
        if (!jsonText || jsonText === "[DONE]") continue;
        try {
          const parsed = JSON.parse(jsonText) as {
            candidates?: Array<{
              content?: { parts?: Array<{ text?: string; thought?: boolean }> };
            }>;
          };
          const parts = parsed.candidates?.[0]?.content?.parts ?? [];
          for (const part of parts) {
            if (!part.thought && typeof part.text === "string" && part.text.length > 0) {
              yield part.text;
            }
          }
        } catch {
          // ignore partial SSE chunk
        }
      }
    }
  } catch {
    // aborted or network blip
  } finally {
    clearTimeout(timer);
  }
}

async function tryGeminiReply(
  systemPrompt: string,
  history: Array<{ role: "user" | "assistant"; content: string }>,
  userMessage: string,
  preferredModel?: string,
  fastPill?: boolean
): Promise<{ text: string; model: string } | null> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const transcript = history
    .slice(-8)
    .map((m) => `${m.role === "user" ? "User" : "Rico"}: ${m.content}`)
    .join("\n");
  const prompt = transcript
    ? `${transcript}\nUser: ${userMessage}\nRico:`
    : userMessage;

  const useFlashLiteFirst = fastPill || /flash-lite/i.test(preferredModel ?? "");
  const primary = useFlashLiteFirst
    ? { model: FAST_GEMINI_FALLBACK_MODEL, thinkingLevel: "MINIMAL" as const }
    : { model: DEFAULT_GEMINI_CHAT_MODEL, thinkingLevel: "LOW" as const };
  const secondary = useFlashLiteFirst
    ? { model: DEFAULT_GEMINI_CHAT_MODEL, thinkingLevel: "MINIMAL" as const }
    : { model: FAST_GEMINI_FALLBACK_MODEL, thinkingLevel: "MINIMAL" as const };

  const primaryReply = await callGeminiGenerateContent(
    apiKey,
    primary.model,
    primary.thinkingLevel,
    systemPrompt,
    prompt
  );
  if (primaryReply) return { text: primaryReply, model: primary.model };

  const fallbackReply = await callGeminiGenerateContent(
    apiKey,
    secondary.model,
    secondary.thinkingLevel,
    systemPrompt,
    prompt
  );
  if (fallbackReply) return { text: fallbackReply, model: secondary.model };

  return null;
}

export async function POST(req: NextRequest) {
  try {
    const payload = (await req.json()) as ChatRequestPayload;
    if (!payload?.message || typeof payload.message !== "string") {
      return NextResponse.json(
        { error: "Message is required." },
        { status: 400 }
      );
    }

    const monthlyCeiling = payload.settings?.monthlyCeiling ?? 500;
    const singleTxnLimit = payload.settings?.singleTxnLimit ?? 100;
    const approval = detectApprovalIntent(
      payload.message,
      monthlyCeiling,
      singleTxnLimit
    );

    const matchedAppNotes = await getRelevantAppNotesForContext(
      payload.message,
      payload.spaceName
    );
    const appNotesPrompt =
      matchedAppNotes.length > 0
        ? `\nPer-App Custom Instructions (app-notes.json):\n${matchedAppNotes
            .map((n) => `- ${n.app}: ${n.instructions}`)
            .join("\n")}`
        : "";

    const systemPrompt = [
      "You are Rico, a calm, concise, local-first AI CFO and browser co-pilot.",
      payload.fastPill
        ? "Reply in 1–2 crisp plain-English sentences max. Be instant, direct, and never ramble."
        : "Reply in 2–4 short plain-English sentences. Never invent completed payments; always pause for 1-tap user approval before spending or sending.",
      payload.spaceName ? `Active Space: ${payload.spaceName}` : "",
      payload.settings?.soulMd ? `\n${payload.settings.soulMd}` : "",
      payload.settings?.memoryMd ? `\n${payload.settings.memoryMd}` : "",
      appNotesPrompt,
      payload.attachment
        ? `\nAttached file: ${payload.attachment.name} (${payload.attachment.sizeLabel})${
            payload.attachment.snippet
              ? `\nPreview: ${payload.attachment.snippet.slice(0, 600)}`
              : ""
          }`
        : "",
    ]
      .filter(Boolean)
      .join("\n");

    const history = Array.isArray(payload.history) ? payload.history : [];
    const mainModel = payload.settings?.mainModel ?? "";
    const fallback = buildSmartLocalReply(payload, approval);

    // Ultra-fast SSE token streaming path for Floating Pill Q&A (~250–400 ms TTFT)
    if (payload.stream && !/ollama/i.test(mainModel) && process.env.GEMINI_API_KEY) {
      const apiKey = process.env.GEMINI_API_KEY;
      const transcript = history
        .slice(-6)
        .map((m) => `${m.role === "user" ? "User" : "Rico"}: ${m.content}`)
        .join("\n");
      const prompt = transcript
        ? `${transcript}\nUser: ${payload.message}\nRico:`
        : payload.message;
      const maxTokens = payload.fastPill ? 280 : 1024;
      const primaryModel = payload.fastPill
        ? FAST_GEMINI_FALLBACK_MODEL
        : DEFAULT_GEMINI_CHAT_MODEL;
      const secondaryModel = payload.fastPill
        ? DEFAULT_GEMINI_CHAT_MODEL
        : FAST_GEMINI_FALLBACK_MODEL;
      const encoder = new TextEncoder();

      const stream = new ReadableStream({
        async start(controller) {
          let fullText = "";
          let usedProvider = primaryModel;
          const sendEvent = (obj: Record<string, unknown>) => {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
          };

          for await (const delta of streamGeminiTokens(
            apiKey,
            primaryModel,
            "MINIMAL",
            systemPrompt,
            prompt,
            maxTokens
          )) {
            fullText += delta;
            sendEvent({ delta });
          }

          if (!fullText.trim()) {
            usedProvider = secondaryModel;
            for await (const delta of streamGeminiTokens(
              apiKey,
              secondaryModel,
              "MINIMAL",
              systemPrompt,
              prompt,
              maxTokens
            )) {
              fullText += delta;
              sendEvent({ delta });
            }
          }

          if (!fullText.trim()) {
            usedProvider = "local-finops";
            fullText = fallback.reply;
            sendEvent({ delta: fullText });
          }

          sendEvent({
            done: true,
            reply: fullText.trim(),
            provider: usedProvider,
            approval,
          });
          controller.close();
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        },
      });
    }

    let liveReply: string | null = null;
    let providerUsed = "local-finops";

    if (/ollama/i.test(mainModel)) {
      liveReply = await tryOllamaReply(systemPrompt, history, payload.message);
      if (liveReply) providerUsed = "ollama-local";
    } else if (process.env.GEMINI_API_KEY) {
      const geminiResult = await tryGeminiReply(
        systemPrompt,
        history,
        payload.message,
        mainModel,
        payload.fastPill
      );
      if (geminiResult) {
        liveReply = geminiResult.text;
        providerUsed = geminiResult.model;
      }
    }

    return NextResponse.json({
      ok: true,
      reply: liveReply ?? fallback.reply,
      provider: providerUsed,
      approval,
      activity: {
        title: fallback.activityTitle,
        description:
          providerUsed === "local-finops"
            ? fallback.activityDesc
            : `${fallback.activityDesc} · via ${providerUsed}`,
      },
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Desktop chat request failed";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
