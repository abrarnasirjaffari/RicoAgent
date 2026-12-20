import { NextRequest, NextResponse } from "next/server";
import { getMultiTaskHub, type ManagedTaskKind } from "@/lib/live/task-hub";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const hub = getMultiTaskHub();

  if (req.nextUrl.searchParams.get("stream") === "1") {
    const encoder = new TextEncoder();
    let unsubscribe: (() => void) | null = null;
    let keepalive: ReturnType<typeof setInterval> | null = null;

    const stream = new ReadableStream({
      start(controller) {
        const push = (snap: ReturnType<typeof hub.getSnapshot>) => {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(snap)}\n\n`));
          } catch {
            // stream closed
          }
        };
        push(hub.getSnapshot());
        unsubscribe = hub.subscribe(push);
        keepalive = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(": keepalive\n\n"));
          } catch {
            // ignore
          }
        }, 15000);
      },
      cancel() {
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        if (keepalive) {
          clearInterval(keepalive);
          keepalive = null;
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
    ...hub.getSnapshot(),
  });
}

interface TaskActionPayload {
  action: "start" | "steer" | "stop" | "dismiss" | "pair_chrome";
  kind?: ManagedTaskKind;
  goal?: string;
  url?: string;
  instruction?: string;
  taskId?: string;
  /** Fuzzy task name/keyword to stop ONLY that task (e.g. "game", "password game", "muse", "canva"). */
  target?: string;
  /** 1-based task index (or -1 for latest) to stop ONLY that single task. */
  index?: number;
  /** When true, stops ONLY the current foreground/active task while keeping all other running tasks alive. */
  currentOnly?: boolean;
  windowTitle?: string;
  maxSteps?: number;
  preferBackgroundWindow?: boolean;
  deepMode?: boolean;
  guideMode?: boolean;
  cursorPoint?: { x: number; y: number };
  force?: boolean;
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as TaskActionPayload;
    const hub = getMultiTaskHub();

    switch (body.action) {
      case "start": {
        if (!body.goal?.trim()) {
          return NextResponse.json(
            { ok: false, error: "goal is required." },
            { status: 400 }
          );
        }
        const task = hub.startTask({
          kind: body.kind ?? "visual",
          goal: body.goal.trim(),
          url: body.url,
          windowTitle: body.windowTitle,
          maxSteps: body.maxSteps,
          preferBackgroundWindow: body.preferBackgroundWindow,
          deepMode: body.deepMode,
          guideMode: body.guideMode,
          cursorPoint: body.cursorPoint,
        });
        return NextResponse.json({
          ok: true,
          task,
          ...hub.getSnapshot(),
        });
      }
      case "steer": {
        if (!body.instruction?.trim()) {
          return NextResponse.json(
            { ok: false, error: "instruction is required." },
            { status: 400 }
          );
        }
        const task = hub.steerTask(body.instruction.trim(), body.taskId);
        return NextResponse.json({
          ok: Boolean(task),
          task,
          ...hub.getSnapshot(),
        });
      }
      case "stop": {
        const result = hub.stopTasks({
          taskId: body.taskId,
          target: body.target,
          index: body.index,
          currentOnly: body.currentOnly,
          activeWindowTitle: body.windowTitle,
        });
        return NextResponse.json({
          ok: true,
          stoppedTasks: result.stoppedTasks,
          message: result.message,
          ...result.snapshot,
        });
      }
      case "dismiss": {
        const snap = body.taskId ? hub.dismissTask(body.taskId) : hub.getSnapshot();
        return NextResponse.json({ ok: true, ...snap });
      }
      case "pair_chrome": {
        const pairing = await hub.pairChromeExtension({
          url: body.url,
          force: body.force,
        });
        return NextResponse.json({
          ok: true,
          pairing,
          ...hub.getSnapshot(),
        });
      }
      default:
        return NextResponse.json(
          { ok: false, error: `Unknown task action: ${String(body.action)}` },
          { status: 400 }
        );
    }
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Task hub request failed",
      },
      { status: 500 }
    );
  }
}
