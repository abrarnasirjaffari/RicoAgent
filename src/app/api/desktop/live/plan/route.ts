import { NextRequest, NextResponse } from "next/server";
import { getStreamingPlanner } from "@/lib/live/streaming-planner";

export const dynamic = "force-dynamic";

interface PlanRequestPayload {
  action:
    | "start"
    | "steer"
    | "confirm_message"
    | "cancel_message"
    | "pair_chrome"
    | "stop";
  goal?: string;
  instruction?: string;
  maxSteps?: number;
  memoryMd?: string;
  url?: string;
  id?: string;
  dryRun?: boolean;
}

export async function GET(req: NextRequest) {
  try {
    const planner = getStreamingPlanner();

    // Instant SSE push stream (?stream=1) — eliminates 350 ms HTTP polling lag!
    if (req.nextUrl.searchParams.get("stream") === "1") {
      const encoder = new TextEncoder();
      let unsubscribe: (() => void) | null = null;
      let heartbeat: ReturnType<typeof setInterval> | null = null;

      const stream = new ReadableStream({
        start(controller) {
          const push = (snap: ReturnType<typeof planner.getSnapshot>) => {
            try {
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify({ ok: true, plan: snap })}\n\n`)
              );
              if (
                snap.status === "completed" ||
                snap.status === "stopped" ||
                snap.status === "error" ||
                snap.status === "paused_message" ||
                snap.status === "paused_safety"
              ) {
                if (unsubscribe) {
                  unsubscribe();
                  unsubscribe = null;
                }
                if (heartbeat) {
                  clearInterval(heartbeat);
                  heartbeat = null;
                }
                controller.close();
              }
            } catch {
              // stream already closed
            }
          };

          const initial = planner.getSnapshot();
          push(initial);
          if (initial.status === "running" || initial.status === "idle") {
            unsubscribe = planner.subscribe(push);
            heartbeat = setInterval(() => {
              try {
                controller.enqueue(encoder.encode(": keepalive\n\n"));
              } catch {
                // ignore
              }
            }, 15000);
          }
        },
        cancel() {
          if (unsubscribe) {
            unsubscribe();
            unsubscribe = null;
          }
          if (heartbeat) {
            clearInterval(heartbeat);
            heartbeat = null;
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
    }

    return NextResponse.json({
      ok: true,
      plan: planner.getSnapshot(),
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to read planner state",
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as PlanRequestPayload;
    const planner = getStreamingPlanner();

    switch (body.action) {
      case "start": {
        if (!body.goal?.trim()) {
          return NextResponse.json(
            { ok: false, error: "A goal is required to start a multi-step plan." },
            { status: 400 }
          );
        }
        const plan = await planner.startPlan({
          goal: body.goal,
          maxSteps: body.maxSteps,
          memoryMd: body.memoryMd,
          dryRun: body.dryRun,
        });
        return NextResponse.json({ ok: true, plan });
      }
      case "steer": {
        if (!body.instruction?.trim()) {
          return NextResponse.json(
            { ok: false, error: "A steering instruction is required." },
            { status: 400 }
          );
        }
        const plan = planner.steer(body.instruction);
        return NextResponse.json({ ok: true, plan });
      }
      case "confirm_message": {
        const plan = await planner.confirmPendingMessage(body.id);
        return NextResponse.json({ ok: true, plan });
      }
      case "cancel_message": {
        const plan = planner.cancelPendingMessage(body.id);
        return NextResponse.json({ ok: true, plan });
      }
      case "pair_chrome": {
        const result = await planner.ensureRealChromeLane(body.url);
        return NextResponse.json({
          ok: true,
          chrome: result,
          plan: planner.getSnapshot(),
        });
      }
      case "stop": {
        const plan = planner.stop();
        return NextResponse.json({ ok: true, plan });
      }
      default:
        return NextResponse.json(
          { ok: false, error: `Unknown planner action: ${String(body.action)}` },
          { status: 400 }
        );
    }
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Streaming planner request failed",
      },
      { status: 500 }
    );
  }
}
