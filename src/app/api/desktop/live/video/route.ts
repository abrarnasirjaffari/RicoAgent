import { NextRequest, NextResponse } from "next/server";
import { captureOsRingScreenViaBridge } from "@/lib/live/os-bridge-client";
import { getMultiTaskHub } from "@/lib/live/task-hub";
import {
  analyzeVideoWithHelium,
  evaluateLiveVideoTriggers,
  executeVideoToAction,
  getLiveVideoTriggerWatcher,
  getRecentVideoAnalyses,
  type VideoSourceInput,
  type VideoTriggerRule,
} from "@/lib/live/video-intelligence";
import type { ImageResolution, VideoMimeType, VideoProcessingMode } from "@/lib/live/types";

export const dynamic = "force-dynamic";

function ensureWatcherConnectedToTaskHub() {
  const watcher = getLiveVideoTriggerWatcher();
  watcher.setDeps({
    onTriggerAction: (_event, rule) => {
      if (!rule.actionGoal?.trim()) return;
      const hub = getMultiTaskHub();
      const task = hub.startTask({
        kind: "visual",
        goal: rule.actionGoal.trim(),
        url: rule.actionUrl,
      });
      return task.id;
    },
  });
  return watcher;
}

export async function GET(req: NextRequest) {
  const watcher = ensureWatcherConnectedToTaskHub();

  if (req.nextUrl.searchParams.get("stream") === "1") {
    const encoder = new TextEncoder();
    let unsubscribe: (() => void) | null = null;
    let keepalive: ReturnType<typeof setInterval> | null = null;

    const stream = new ReadableStream({
      start(controller) {
        const pushPayload = (payload: unknown) => {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          } catch {
            // stream closed
          }
        };

        pushPayload({
          type: "snapshot",
          watcher: watcher.getSnapshot(),
          recentAnalyses: getRecentVideoAnalyses(),
        });

        unsubscribe = watcher.subscribe((event) => {
          pushPayload({
            type: "trigger",
            event,
            watcher: watcher.getSnapshot(),
          });
        });

        keepalive = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(": keepalive\n\n"));
          } catch {
            // ignore
          }
        }, 15_000);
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
    watcher: watcher.getSnapshot(),
    recentAnalyses: getRecentVideoAnalyses(),
  });
}

interface VideoRoutePayload {
  action:
    | "analyze"
    | "video_to_action"
    | "check_triggers"
    | "watch_start"
    | "watch_add_rule"
    | "watch_remove_rule"
    | "watch_stop";
  source?: VideoSourceInput;
  prompt?: string;
  userGoal?: string;
  processing?: VideoProcessingMode;
  thinkingLevel?: "minimal" | "low" | "medium";
  saveAsTaughtSkill?: boolean;
  executeNow?: boolean;
  rules?: VideoTriggerRule[];
  rule?: Omit<VideoTriggerRule, "id"> & { id?: string };
  ruleId?: string;
  frames?: Array<{
    base64: string;
    mimeType?: "image/jpeg" | "image/png";
    capturedAt?: number;
  }>;
  video?: {
    data?: string;
    uri?: string;
    mimeType?: VideoMimeType;
    resolution?: ImageResolution;
    processing?: VideoProcessingMode;
  };
  contextNote?: string;
  resolution?: ImageResolution;
  intervalMs?: number;
  maxRollingFrames?: number;
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as VideoRoutePayload;
    const watcher = ensureWatcherConnectedToTaskHub();

    switch (body.action) {
      case "analyze": {
        if (!body.source) {
          return NextResponse.json(
            { ok: false, error: "source is required for video analysis." },
            { status: 400 }
          );
        }
        const result = await analyzeVideoWithHelium({
          source: body.source,
          prompt: body.prompt,
          processing: body.processing ?? "agentic",
          thinkingLevel: body.thinkingLevel ?? "low",
        });
        return NextResponse.json(result, { status: result.ok ? 200 : 500 });
      }

      case "video_to_action": {
        if (!body.source) {
          return NextResponse.json(
            { ok: false, error: "source is required for Video-to-Action." },
            { status: 400 }
          );
        }
        const hub = getMultiTaskHub();
        const result = await executeVideoToAction({
          source: body.source,
          userGoal: body.userGoal ?? body.prompt,
          processing: body.processing ?? "agentic",
          thinkingLevel: body.thinkingLevel ?? "low",
          saveAsTaughtSkill: body.saveAsTaughtSkill !== false,
          executeNow: body.executeNow !== false,
          dispatchTask: ({ goal, url }) => {
            const task = hub.startTask({
              kind: "visual",
              goal,
              url,
            });
            return { taskId: task.id, lane: task.lane };
          },
        });
        return NextResponse.json(result, { status: result.ok ? 200 : 500 });
      }

      case "check_triggers": {
        const rules = Array.isArray(body.rules) ? body.rules : watcher.listRules();
        if (rules.length === 0) {
          return NextResponse.json(
            { ok: false, error: "At least one trigger rule is required." },
            { status: 400 }
          );
        }

        let frames = body.frames;
        if ((!frames || frames.length === 0) && !body.video) {
          const cap = await captureOsRingScreenViaBridge({
            maxWidth: 1024,
            quality: 78,
          });
          if (cap?.ok && cap.base64) {
            frames = [
              {
                base64: cap.base64,
                mimeType: "image/jpeg",
                capturedAt: Date.now(),
              },
            ];
          }
        }

        const result = await evaluateLiveVideoTriggers({
          rules,
          frames,
          video: body.video,
          contextNote: body.contextNote,
          resolution: body.resolution ?? "low",
        });
        return NextResponse.json(result, { status: result.ok ? 200 : 500 });
      }

      case "watch_start": {
        if (Array.isArray(body.rules)) {
          for (const r of body.rules) {
            watcher.addRule(r);
          }
        }
        watcher.start({
          intervalMs: body.intervalMs,
          maxRollingFrames: body.maxRollingFrames,
        });
        return NextResponse.json({
          ok: true,
          watcher: watcher.getSnapshot(),
        });
      }

      case "watch_add_rule": {
        if (!body.rule?.condition?.trim()) {
          return NextResponse.json(
            { ok: false, error: "rule.condition is required." },
            { status: 400 }
          );
        }
        const added = watcher.addRule(body.rule);
        return NextResponse.json({
          ok: true,
          rule: added,
          watcher: watcher.getSnapshot(),
        });
      }

      case "watch_remove_rule": {
        if (!body.ruleId?.trim()) {
          return NextResponse.json(
            { ok: false, error: "ruleId is required." },
            { status: 400 }
          );
        }
        const removed = watcher.removeRule(body.ruleId.trim());
        return NextResponse.json({
          ok: true,
          removed,
          watcher: watcher.getSnapshot(),
        });
      }

      case "watch_stop": {
        watcher.stop();
        return NextResponse.json({
          ok: true,
          watcher: watcher.getSnapshot(),
        });
      }

      default:
        return NextResponse.json(
          { ok: false, error: "Unsupported video intelligence action." },
          { status: 400 }
        );
    }
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Video intelligence request failed.",
      },
      { status: 500 }
    );
  }
}
