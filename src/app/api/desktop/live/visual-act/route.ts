import { NextRequest, NextResponse } from "next/server";
import {
  abortRunningComputerUseTask,
  runComputerUseTask,
} from "@/lib/live/computer-use-agent";
import {
  abortRunningHeliumStreamingTask,
  runHeliumStreamingTask,
} from "@/lib/live/helium-streaming-engine";
import {
  abortRunningVisualTask,
  clickVisualElementOnScreen,
  locateElementOnDesktopScreen,
  runVisualDesktopTask,
} from "@/lib/live/visual-desktop-agent";

export const dynamic = "force-dynamic";

interface VisualActPayload {
  mode: "locate_only" | "click_element" | "visual_loop" | "stop";
  target?: string;
  goal?: string;
  button?: "left" | "right" | "double";
  text?: string;
  pressEnter?: boolean;
  windowTitle?: string;
  maxSteps?: number;
  stream?: boolean;
  deepMode?: boolean;
  thinkingLevel?: "minimal" | "low";
  guideMode?: boolean;
  cursorPoint?: { x: number; y: number };
  engine?: "helium_streaming" | "helium" | "computer_use" | "legacy";
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as VisualActPayload;

    if (body.mode === "stop") {
      abortRunningHeliumStreamingTask();
      abortRunningComputerUseTask();
      abortRunningVisualTask();
      return NextResponse.json({ ok: true, stopped: true });
    }

    if (body.mode === "locate_only") {
      if (!body.target?.trim()) {
        return NextResponse.json(
          { ok: false, error: "target is required for locate_only." },
          { status: 400 }
        );
      }
      const res = await locateElementOnDesktopScreen({
        target: body.target.trim(),
        windowTitle: body.windowTitle,
      });
      return NextResponse.json(res);
    }

    if (body.mode === "click_element") {
      if (!body.target?.trim()) {
        return NextResponse.json(
          { ok: false, error: "target is required for click_element." },
          { status: 400 }
        );
      }
      const res = await clickVisualElementOnScreen({
        target: body.target.trim(),
        button: body.button,
        text: body.text,
        pressEnter: body.pressEnter,
        windowTitle: body.windowTitle,
      });
      return NextResponse.json(res);
    }

    if (body.mode === "visual_loop") {
      if (!body.goal?.trim()) {
        return NextResponse.json(
          { ok: false, error: "goal is required for visual_loop." },
          { status: 400 }
        );
      }

      const useLegacy =
        body.engine === "legacy" || process.env.RICO_USE_LEGACY_VISUAL_AGENT === "1";
      const useInteractionsCu =
        body.engine === "computer_use" ||
        process.env.RICO_USE_COMPUTER_USE_INTERACTIONS === "1";

      if (body.stream) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          async start(controller) {
            const send = (obj: Record<string, unknown>) => {
              try {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
              } catch {
                // ignore closed stream
              }
            };
            const result = useLegacy
              ? await runVisualDesktopTask({
                  goal: body.goal!.trim(),
                  maxSteps: body.maxSteps,
                  windowTitle: body.windowTitle,
                  onStep: (step) => send({ type: "step", step }),
                })
              : useInteractionsCu
                ? await runComputerUseTask({
                    goal: body.goal!.trim(),
                    maxSteps: body.maxSteps,
                    windowTitle: body.windowTitle,
                    deepMode: body.deepMode,
                    thinkingLevel: body.thinkingLevel,
                    guideMode: body.guideMode,
                    onStep: (step) => send({ type: "step", step }),
                  })
                : await runHeliumStreamingTask({
                    goal: body.goal!.trim(),
                    maxSteps: body.maxSteps,
                    windowTitle: body.windowTitle,
                    deepMode: body.deepMode,
                    thinkingLevel: body.thinkingLevel,
                    guideMode: body.guideMode,
                    cursorPoint: body.cursorPoint,
                    onStep: (step) => send({ type: "step", step }),
                  });
            send({ type: "done", result });
            try {
              controller.close();
            } catch {
              // ignore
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

      const result = useLegacy
        ? await runVisualDesktopTask({
            goal: body.goal.trim(),
            maxSteps: body.maxSteps,
            windowTitle: body.windowTitle,
          })
        : useInteractionsCu
          ? await runComputerUseTask({
              goal: body.goal.trim(),
              maxSteps: body.maxSteps,
              windowTitle: body.windowTitle,
              deepMode: body.deepMode,
              thinkingLevel: body.thinkingLevel,
              guideMode: body.guideMode,
            })
          : await runHeliumStreamingTask({
              goal: body.goal.trim(),
              maxSteps: body.maxSteps,
              windowTitle: body.windowTitle,
              deepMode: body.deepMode,
              thinkingLevel: body.thinkingLevel,
              guideMode: body.guideMode,
              cursorPoint: body.cursorPoint,
            });
      return NextResponse.json(result);
    }

    return NextResponse.json(
      { ok: false, error: `Unknown visual-act mode: ${String(body.mode)}` },
      { status: 400 }
    );
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Visual desktop act failed",
      },
      { status: 500 }
    );
  }
}
