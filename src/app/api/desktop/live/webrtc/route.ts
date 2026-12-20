import { NextRequest, NextResponse } from "next/server";
import { getConfiguredGeminiApiKey } from "@/lib/live/gemini-decision-client";
import {
  buildLiveInteractionCreateBody,
  isDuplexLiveModel,
  LIVE_WEBRTC_DEFAULT_MODEL,
  LIVE_WEBRTC_DUPLEX_MODEL,
  RICO_VOICE_INTERACTION_TOOLS,
  type LiveInteractionToolDeclaration,
} from "@/lib/live/webrtc-voice-protocol";

export const dynamic = "force-dynamic";

const INTERACTIONS_BASE =
  "https://generativelanguage.googleapis.com/v1beta/interactions";

interface WebRtcSignalingRequest {
  action?: "connect" | "cancel";
  offerSdp?: string;
  model?: string;
  voiceMode?: "standard" | "duplex";
  systemInstruction?: string;
  tools?: LiveInteractionToolDeclaration[];
  silenceDurationMs?: number;
  interactionId?: string;
}

async function negotiateLiveWebRtcSession(opts: {
  apiKey: string;
  model: string;
  offerSdp: string;
  systemInstruction: string;
  tools: LiveInteractionToolDeclaration[];
  silenceDurationMs?: number;
}): Promise<{
  ok: boolean;
  interactionId?: string;
  answerSdp?: string;
  model: string;
  isDuplex: boolean;
  error?: string;
}> {
  const createBody = buildLiveInteractionCreateBody({
    model: opts.model,
    systemInstruction: opts.systemInstruction,
    tools: opts.tools,
    silenceDurationMs: opts.silenceDurationMs,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    // Step 1: Create Live Interaction (store=false, audio + tools + transcription)
    const createRes = await fetch(INTERACTIONS_BASE, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": opts.apiKey,
      },
      body: JSON.stringify(createBody),
      signal: controller.signal,
    });

    const createData = (await createRes.json().catch(() => ({}))) as {
      id?: string;
      error?: { message?: string; code?: string | number };
    };

    if (!createRes.ok || !createData.id) {
      return {
        ok: false,
        model: opts.model,
        isDuplex: isDuplexLiveModel(opts.model),
        error:
          createData?.error?.message ||
          `Failed to create live interaction for ${opts.model} (HTTP ${createRes.status}).`,
      };
    }

    const interactionId = createData.id;

    // Step 2: Exchange WebRTC SDP offer -> answer via `/v1beta/interactions/{id}:webrtc`
    const sdpRes = await fetch(
      `${INTERACTIONS_BASE}/${encodeURIComponent(interactionId)}:webrtc`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": opts.apiKey,
        },
        body: JSON.stringify({ offer_sdp: opts.offerSdp }),
        signal: controller.signal,
      }
    );

    const sdpData = (await sdpRes.json().catch(() => ({}))) as {
      answer_sdp?: string;
      error?: { message?: string; code?: string | number };
    };

    if (!sdpRes.ok || !sdpData.answer_sdp) {
      return {
        ok: false,
        interactionId,
        model: opts.model,
        isDuplex: isDuplexLiveModel(opts.model),
        error:
          sdpData?.error?.message ||
          `WebRTC SDP signaling failed for ${opts.model} (HTTP ${sdpRes.status}).`,
      };
    }

    return {
      ok: true,
      interactionId,
      answerSdp: sdpData.answer_sdp,
      model: opts.model,
      isDuplex: isDuplexLiveModel(opts.model),
    };
  } catch (err) {
    return {
      ok: false,
      model: opts.model,
      isDuplex: isDuplexLiveModel(opts.model),
      error:
        err instanceof Error ? err.message : `WebRTC signaling error for ${opts.model}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Task 10D: Local Server-Side Live Interactions WebRTC Signaling Proxy.
 *
 * Keeps `GEMINI_API_KEY` 100% on the local server while completing BOTH
 * `POST /v1beta/interactions` and `POST /v1beta/interactions/{id}:webrtc`
 * in ONE single client round-trip so the browser establishes a direct
 * peer-to-peer WebRTC Opus + `"events"` RTCDataChannel connection to Google!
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

  const startedAt = Date.now();
  try {
    const body = (await req.json().catch(() => ({}))) as WebRtcSignalingRequest;

    if (body.action === "cancel" && body.interactionId?.trim()) {
      await fetch(
        `${INTERACTIONS_BASE}/${encodeURIComponent(body.interactionId.trim())}:cancel`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: "{}",
        }
      ).catch(() => {});
      return NextResponse.json({ ok: true, cancelled: true });
    }

    const offerSdp = body.offerSdp?.trim() || "";
    if (!offerSdp || !offerSdp.includes("v=0")) {
      return NextResponse.json(
        { ok: false, error: "Valid WebRTC offerSdp is required." },
        { status: 400 }
      );
    }

    const wantDuplex =
      body.voiceMode === "duplex" ||
      (typeof body.model === "string" && isDuplexLiveModel(body.model));
    const candidates = wantDuplex
      ? [LIVE_WEBRTC_DUPLEX_MODEL, LIVE_WEBRTC_DEFAULT_MODEL]
      : [body.model?.trim() || LIVE_WEBRTC_DEFAULT_MODEL, LIVE_WEBRTC_DUPLEX_MODEL];

    const systemInstruction =
      body.systemInstruction?.trim() ||
      "You are Rico, a calm, ultra-fast Windows desktop voice co-pilot. Keep replies crisp (1-5 words).";
    const tools =
      Array.isArray(body.tools) && body.tools.length > 0
        ? body.tools
        : RICO_VOICE_INTERACTION_TOOLS;

    let lastError = "Failed to negotiate Live Interactions WebRTC session.";
    for (const candidateModel of candidates) {
      const attempt = await negotiateLiveWebRtcSession({
        apiKey,
        model: candidateModel,
        offerSdp,
        systemInstruction,
        tools,
        silenceDurationMs: body.silenceDurationMs,
      });
      if (attempt.ok && attempt.answerSdp && attempt.interactionId) {
        return NextResponse.json({
          ok: true,
          transport: "webrtc",
          interactionId: attempt.interactionId,
          answerSdp: attempt.answerSdp,
          model: attempt.model,
          isDuplex: attempt.isDuplex,
          latencyMs: Date.now() - startedAt,
        });
      }
      if (attempt.error) {
        lastError = attempt.error;
        console.warn(`[rico/webrtc] ${candidateModel} signaling failed:`, attempt.error);
      }
    }

    return NextResponse.json(
      { ok: false, error: lastError, latencyMs: Date.now() - startedAt },
      { status: 502 }
    );
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "Unexpected error during WebRTC voice signaling.",
      },
      { status: 500 }
    );
  }
}
