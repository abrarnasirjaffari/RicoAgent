import assert from "node:assert/strict";
import { getConfiguredGeminiApiKey } from "./gemini-decision-client";

const AUTH_TOKENS_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/auth_tokens";
const WS_BASE =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";

async function testGemini4Live() {
  console.log("==================================================");
  console.log("🎙️  LIVE Gemini 4 Live (`gemini-4-live`) WebSocket Test");
  console.log("==================================================\n");

  const apiKey = getConfiguredGeminiApiKey();
  assert.ok(apiKey, "GEMINI_API_KEY is required in .env.local");

  // 1. Mint real short-lived ephemeral token
  const t0 = performance.now();
  const tokenRes = await fetch(AUTH_TOKENS_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      uses: 1,
      expireTime: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      newSessionExpireTime: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
    }),
  });
  const tokenData = (await tokenRes.json()) as {
    name?: string;
    error?: { message?: string };
  };
  assert.ok(
    tokenRes.ok && tokenData.name,
    `Ephemeral token mint failed: ${tokenData.error?.message || tokenRes.status}`
  );
  const tokenMs = Math.round(performance.now() - t0);
  console.log(`PASS  [Ephemeral Token] Minted short-lived token in ${tokenMs}ms`);

  // 2. Open real WebSocket to gemini-4-live using Node 22 built-in WebSocket
  const wsUrl = `${WS_BASE}?access_token=${encodeURIComponent(tokenData.name)}`;
  const wsStart = performance.now();
  const ws = new WebSocket(wsUrl);

  const result = await new Promise<{
    setupMs: number;
    firstAudioMs: number | null;
    audioChunks: number;
    audioBytes: number;
    transcript: string;
    hasResumptionHandle: boolean;
  }>((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("Timed out waiting for gemini-4-live response"));
    }, 15000);

    let setupMs = 0;
    let promptSentAt = 0;
    let firstAudioMs: number | null = null;
    let audioChunks = 0;
    let audioBytes = 0;
    let transcript = "";
    let hasResumptionHandle = false;

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          setup: {
            model: "models/gemini-4-live",
            generationConfig: {
              responseModalities: ["AUDIO"],
              mediaResolution: "MEDIA_RESOLUTION_LOW",
            },
            systemInstruction: {
              parts: [
                {
                  text: "You are Rico. Reply in 5 words or fewer.",
                },
              ],
            },
            outputAudioTranscription: {},
            contextWindowCompression: { slidingWindow: {} },
            sessionResumption: {},
          },
        })
      );
    };

    ws.onmessage = async (event) => {
      try {
        const text =
          typeof event.data === "string"
            ? event.data
            : event.data instanceof Blob
              ? await event.data.text()
              : Buffer.from(event.data as ArrayBuffer).toString("utf8");
        const msg = JSON.parse(text) as {
          setupComplete?: unknown;
          setup_complete?: unknown;
          sessionResumptionUpdate?: { newHandle?: string };
          error?: { message?: string };
          serverContent?: {
            turnComplete?: boolean;
            outputTranscription?: { text?: string };
            modelTurn?: {
              parts?: Array<{
                text?: string;
                inlineData?: { data?: string };
              }>;
            };
          };
        };

        if (msg.error) {
          clearTimeout(timer);
          ws.close();
          reject(new Error(`Gemini 4 Live error: ${msg.error.message}`));
          return;
        }

        if (msg.sessionResumptionUpdate?.newHandle) {
          hasResumptionHandle = true;
        }

        if (msg.setupComplete || msg.setup_complete) {
          setupMs = Math.round(performance.now() - wsStart);
          promptSentAt = performance.now();
          ws.send(
            JSON.stringify({
              realtimeInput: {
                text: "Say hello Rico ready.",
              },
            })
          );
          return;
        }

        const sc = msg.serverContent;
        if (sc) {
          if (sc.outputTranscription?.text) {
            transcript += sc.outputTranscription.text;
          }
          for (const part of sc.modelTurn?.parts ?? []) {
            if (part.inlineData?.data) {
              if (firstAudioMs === null && promptSentAt > 0) {
                firstAudioMs = Math.round(performance.now() - promptSentAt);
              }
              audioChunks += 1;
              audioBytes += Buffer.from(part.inlineData.data, "base64").length;
            }
            if (part.text) {
              transcript += part.text;
            }
          }

          if (sc.turnComplete) {
            clearTimeout(timer);
            ws.close();
            resolve({
              setupMs,
              firstAudioMs,
              audioChunks,
              audioBytes,
              transcript: transcript.trim(),
              hasResumptionHandle,
            });
          }
        }
      } catch (err) {
        clearTimeout(timer);
        ws.close();
        reject(err);
      }
    };

    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error("WebSocket error connecting to gemini-4-live"));
    };

    ws.onclose = (ev) => {
      if (audioChunks === 0) {
        clearTimeout(timer);
        reject(new Error(`WebSocket closed early (code=${ev.code}, reason=${ev.reason || "none"})`));
      }
    };
  });

  assert.ok(result.setupMs > 0, "Expected setupComplete");
  assert.ok(result.audioChunks > 0, "Expected real PCM audio chunks back from gemini-4-live");
  console.log(
    `PASS  [WebSocket Setup] gemini-4-live setupComplete in ${result.setupMs}ms (resumptionHandle=${result.hasResumptionHandle})`
  );
  console.log(
    `PASS  [LIVE Audio Out] Time-to-First-Audio=${result.firstAudioMs}ms · ${result.audioChunks} PCM chunks (${(result.audioBytes / 1024).toFixed(1)} KB)`
  );
  console.log(`PASS  [LIVE Transcript] "${result.transcript}"`);
  console.log("\n🎉 Gemini 4 Live verified end-to-end!");
}

testGemini4Live().catch((err) => {
  console.error("❌ Gemini 4 Live test failed:", err);
  process.exit(1);
});
