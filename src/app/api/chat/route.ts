import { NextRequest, NextResponse } from "next/server";
import { ensureOwnerRecord, requireSession } from "@/lib/auth/require-session";
import { geminiAgent } from "@/lib/gemini";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = await requireSession(req);
  if (!auth.ok) return auth.response;

  try {
    await ensureOwnerRecord(auth.session);
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        {
          code: "INVALID_JSON",
          error: "Request body must be valid JSON.",
          guidance: "Send a JSON payload with a non-empty string 'message' field.",
        },
        { status: 400 }
      );
    }

    const { message, model, strictMode, mandates, workspaceSnapshot, history } = body;

    if (!message || typeof message !== "string") {
      return NextResponse.json(
        {
          code: "INVALID_MESSAGE",
          error: "Message is required and must be a string.",
          guidance: "Provide a non-empty prompt in the 'message' field.",
        },
        { status: 400 }
      );
    }

    const safeHistory = Array.isArray(history)
      ? history
          .filter(
            (h): h is { role: "user" | "assistant"; content: string } =>
              Boolean(
                h &&
                  (h.role === "user" || h.role === "assistant") &&
                  typeof h.content === "string" &&
                  h.content.trim().length > 0
              )
          )
          .slice(-10)
      : undefined;

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        try {
          const generator = geminiAgent.streamResponse(message, {
            ownerId: auth.session.user.id,
            model: typeof model === "string" ? model : undefined,
            strictMode,
            activeMandates: mandates,
            workspaceSnapshot,
            history: safeHistory,
          });

          for await (const event of generator) {
            const data = `data: ${JSON.stringify(event)}\n\n`;
            controller.enqueue(encoder.encode(data));
          }

          controller.close();
        } catch (err: unknown) {
          console.warn(
            "[/api/chat] Stream fallback error:",
            err instanceof Error ? err.message : String(err)
          );
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                type: "error",
                code: "CHAT_STREAM_UNAVAILABLE",
                error: "Rico could not complete the live AI stream.",
                guidance:
                  "Verify optional GEMINI_API_KEY / DEEPSEEK_API_KEY settings or retry in local deterministic mode.",
              })}\n\n`
            )
          );
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch (err: unknown) {
    console.warn(
      "[/api/chat] Request error:",
      err instanceof Error ? err.message : String(err)
    );
    return NextResponse.json(
      {
        code: "CHAT_REQUEST_FAILED",
        error: "Unable to process chat request right now.",
        guidance:
          "Check your local setup or optional AI provider keys in Settings, then try again.",
      },
      { status: 500 }
    );
  }
}
