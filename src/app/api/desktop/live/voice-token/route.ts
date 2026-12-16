import { NextResponse } from "next/server";
import { getConfiguredGeminiApiKey } from "@/lib/live/gemini-decision-client";

export const dynamic = "force-dynamic";

const AUTH_TOKENS_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/auth_tokens";

const GEMINI_LIVE_MODEL = "gemini-4-live";
const GEMINI_LIVE_WS_BASE =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";

interface RawAuthTokenResponse {
  name?: string;
  error?: { message?: string; status?: string; code?: number };
}

/**
 * Mints a short-lived ephemeral Live API token on the local server so the user's
 * real GEMINI_API_KEY never enters the browser client bundle.
 */
export async function POST() {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "GEMINI_API_KEY is not configured. Add your Google AI Studio key to .env.local.",
      },
      { status: 400 }
    );
  }

  const now = Date.now();
  const expireTime = new Date(now + 30 * 60 * 1000).toISOString();
  const newSessionExpireTime = new Date(now + 2 * 60 * 1000).toISOString();

  try {
    const res = await fetch(AUTH_TOKENS_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        uses: 1,
        expireTime,
        newSessionExpireTime,
      }),
    });

    const data = (await res.json().catch(() => ({}))) as RawAuthTokenResponse;

    if (!res.ok || !data.name) {
      return NextResponse.json(
        {
          ok: false,
          error:
            data?.error?.message ||
            `Failed to mint Gemini 4 Live ephemeral token (HTTP ${res.status}).`,
        },
        { status: res.status || 502 }
      );
    }

    return NextResponse.json({
      ok: true,
      model: GEMINI_LIVE_MODEL,
      wsUrl: `${GEMINI_LIVE_WS_BASE}?access_token=${encodeURIComponent(data.name)}`,
      expireTime,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "Network error minting Gemini 4 Live token",
      },
      { status: 500 }
    );
  }
}
