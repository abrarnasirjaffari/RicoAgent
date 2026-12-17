import { NextRequest, NextResponse } from "next/server";
import { getConfiguredGeminiApiKey } from "@/lib/live/gemini-decision-client";

export const dynamic = "force-dynamic";

const AUTH_TOKENS_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/auth_tokens";

const GEMINI_LIVE_MODEL = "gemini-live-1";
const GEMINI_LIVE_WS_BASE =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";

interface RawAuthTokenResponse {
  name?: string;
  error?: { message?: string; status?: string; code?: number };
}

interface CachedVoiceToken {
  model: string;
  wsUrl: string;
  expireTime: string;
  newSessionExpiresAt: number;
}

const globalForVoiceToken = globalThis as unknown as {
  __ricoCachedVoiceToken?: CachedVoiceToken | null;
  __ricoInFlightVoiceToken?: Promise<CachedVoiceToken> | null;
};

async function mintFreshToken(apiKey: string): Promise<CachedVoiceToken> {
  const now = Date.now();
  const expireTime = new Date(now + 30 * 60 * 1000).toISOString();
  const newSessionExpiresAt = now + 2 * 60 * 1000;
  const newSessionExpireTime = new Date(newSessionExpiresAt).toISOString();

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
    throw new Error(
      data?.error?.message ||
        `Failed to mint Gemini Live 1 ephemeral token (HTTP ${res.status}).`
    );
  }

  return {
    model: GEMINI_LIVE_MODEL,
    wsUrl: `${GEMINI_LIVE_WS_BASE}?access_token=${encodeURIComponent(data.name)}`,
    expireTime,
    newSessionExpiresAt,
  };
}

function scheduleBackgroundPrefetch(apiKey: string): void {
  const cached = globalForVoiceToken.__ricoCachedVoiceToken;
  if (cached && cached.newSessionExpiresAt - Date.now() > 25_000) {
    return;
  }
  if (globalForVoiceToken.__ricoInFlightVoiceToken) {
    return;
  }
  globalForVoiceToken.__ricoInFlightVoiceToken = mintFreshToken(apiKey)
    .then((tok) => {
      globalForVoiceToken.__ricoCachedVoiceToken = tok;
      return tok;
    })
    .catch(() => {
      globalForVoiceToken.__ricoCachedVoiceToken = null;
      throw new Error("prefetch_failed");
    })
    .finally(() => {
      globalForVoiceToken.__ricoInFlightVoiceToken = null;
    });
  // Suppress unhandled rejection on background warm-up
  globalForVoiceToken.__ricoInFlightVoiceToken.catch(() => {});
}

/**
 * Mints a short-lived ephemeral Live API token on the local server so the user's
 * real GEMINI_API_KEY never enters the browser client bundle.
 *
 * Maintains a 1-slot pre-minted cache (`?prefetch=1` to warm) so Ctrl+Space
 * summon connects in < 2 ms instead of waiting 400–1,350 ms for token minting.
 */
export async function POST(req: NextRequest) {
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

  const isPrefetch = req.nextUrl.searchParams.get("prefetch") === "1";

  try {
    if (isPrefetch) {
      scheduleBackgroundPrefetch(apiKey);
      return NextResponse.json({
        ok: true,
        warmed: true,
        cached: Boolean(
          globalForVoiceToken.__ricoCachedVoiceToken &&
            globalForVoiceToken.__ricoCachedVoiceToken.newSessionExpiresAt - Date.now() > 15_000
        ),
      });
    }

    // Fast path: pop a valid pre-minted token in < 1 ms and immediately warm the next one
    const cached = globalForVoiceToken.__ricoCachedVoiceToken;
    if (cached && cached.newSessionExpiresAt - Date.now() > 12_000) {
      globalForVoiceToken.__ricoCachedVoiceToken = null;
      scheduleBackgroundPrefetch(apiKey);
      return NextResponse.json({
        ok: true,
        model: cached.model,
        wsUrl: cached.wsUrl,
        expireTime: cached.expireTime,
        fromCache: true,
      });
    }

    // If a background prefetch is already in flight, reuse it instead of double-minting
    const inFlight = globalForVoiceToken.__ricoInFlightVoiceToken;
    let token: CachedVoiceToken;
    if (inFlight) {
      try {
        token = await inFlight;
        if (globalForVoiceToken.__ricoCachedVoiceToken === token) {
          globalForVoiceToken.__ricoCachedVoiceToken = null;
        }
      } catch {
        token = await mintFreshToken(apiKey);
      }
    } else {
      token = await mintFreshToken(apiKey);
    }

    scheduleBackgroundPrefetch(apiKey);

    return NextResponse.json({
      ok: true,
      model: token.model,
      wsUrl: token.wsUrl,
      expireTime: token.expireTime,
      fromCache: false,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "Network error minting Gemini Live 1 token",
      },
      { status: 500 }
    );
  }
}
