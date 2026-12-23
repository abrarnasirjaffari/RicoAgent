import assert from "node:assert/strict";
import { GeminiAgentClient, isUsableApiKey } from "./client";
import { DeepSeekClient } from "@/lib/deepseek/client";

async function runZeroKeyFallbackTests() {
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  const prevDeepSeekKey = process.env.DEEPSEEK_API_KEY;

  try {
    // 1. Placeholder and missing key rejection
    assert.equal(isUsableApiKey(undefined), false);
    assert.equal(isUsableApiKey(""), false);
    assert.equal(isUsableApiKey("your_gemini_api_key_here"), false);
    assert.equal(isUsableApiKey("placeholder"), false);
    assert.equal(isUsableApiKey("REPLACE_ME"), false);
    assert.equal(isUsableApiKey("short"), false);
    assert.equal(isUsableApiKey("AIzaSyFakeButLongEnoughKey12345"), true);

    // 2. Zero-API-key startup for GeminiAgentClient
    delete process.env.GEMINI_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;

    const gemini = new GeminiAgentClient();
    assert.equal(gemini.isLiveKeyConfigured(), false, "Gemini should run in fallback mode when key is unset");

    const events = [];
    for await (const ev of gemini.streamResponse("Help me set up my budget rules")) {
      events.push(ev);
    }
    const doneEvent = events.find((e) => e.type === "done");
    const errorEvent = events.find((e) => e.type === "error");
    assert.ok(doneEvent, "Gemini fallback must emit a done event without throwing");
    assert.equal(errorEvent, undefined, "Gemini fallback must not emit an error event");

    // 3. Zero-API-key & placeholder startup for DeepSeekClient
    const deepseekUnset = new DeepSeekClient();
    assert.equal(deepseekUnset.isLiveKeyConfigured(), false, "DeepSeek should run in sandbox mode when unset");

    const deepseekPlaceholder = new DeepSeekClient({ apiKey: "your_deepseek_api_key_here" });
    assert.equal(deepseekPlaceholder.isLiveKeyConfigured(), false, "DeepSeek rejects placeholder key");

    const chatRes = await deepseekUnset.chat([
      { role: "user", content: "Summarize my monthly SaaS spend" },
    ]);
    assert.equal(chatRes.mode, "SIMULATED_SANDBOX");
    assert.ok(chatRes.content.length > 0, "DeepSeek sandbox returns non-empty content");

    let streamed = "";
    for await (const chunk of deepseekUnset.streamChat([
      { role: "user", content: "Check recurring subscriptions" },
    ])) {
      streamed += chunk.delta;
    }
    assert.ok(streamed.length > 0, "DeepSeek streamChat completes cleanly without API key");

    console.log("✅ All zero-API-key LLM fallback regression tests passed!");
  } finally {
    if (prevGeminiKey !== undefined) process.env.GEMINI_API_KEY = prevGeminiKey;
    else delete process.env.GEMINI_API_KEY;
    if (prevDeepSeekKey !== undefined) process.env.DEEPSEEK_API_KEY = prevDeepSeekKey;
    else delete process.env.DEEPSEEK_API_KEY;
  }
}

runZeroKeyFallbackTests();
