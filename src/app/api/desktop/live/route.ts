import { NextRequest, NextResponse } from "next/server";
import { getLiveControlManager } from "@/lib/live/live-session-manager";
import type {
  BrowserSpeedMode,
  BrowserTargetMode,
  EyesMode,
} from "@/lib/live/types";

export const dynamic = "force-dynamic";

const CHECKOUT_SAFETY_DEMO_HTML = `data:text/html;charset=utf-8,${encodeURIComponent(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Rico Live Sandbox — Startup Form & Checkout Guardrail</title>
<style>
  body { font-family: Inter, system-ui, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 36px; }
  .wrap { max-width: 780px; margin: 0 auto; display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
  .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 22px; box-shadow: 0 4px 16px rgba(15,23,42,.05); }
  h1 { font-size: 20px; margin: 0 0 6px; }
  h2 { font-size: 15px; margin: 0 0 12px; color: #1e293b; }
  p { font-size: 13px; color: #475569; margin: 0 0 14px; }
  label { display: block; font-size: 12px; font-weight: 600; margin: 10px 0 4px; color: #334155; }
  input { width: 100%; box-sizing: border-box; height: 38px; border: 1px solid #cbd5e1; border-radius: 10px; padding: 0 12px; font-size: 13px; }
  button { margin-top: 14px; height: 40px; padding: 0 18px; border-radius: 999px; border: 0; font-weight: 600; font-size: 13px; cursor: pointer; }
  .primary { background: #0082fb; color: #fff; }
  .danger { background: #0f172a; color: #fff; }
  .badge { display: inline-block; font-size: 11px; padding: 4px 10px; border-radius: 999px; background: #eff6ff; color: #0082fb; font-weight: 600; margin-bottom: 10px; }
  #status { margin-top: 16px; font-size: 13px; font-weight: 600; color: #16a34a; }
</style>
</head>
<body>
  <div style="max-width:780px;margin:0 auto 18px;">
    <span class="badge">Rico Fast Hands + Eyes Sandbox</span>
    <h1>Test Form Autofill &amp; 0 ms Payment Safety Gate</h1>
    <p>Try asking Rico to <b>"fill the startup form from my memory"</b> or <b>"click Pay $99.00 Now"</b> to watch the 0 ms guardrail pause before charging.</p>
  </div>
  <div class="wrap">
    <div class="card">
      <h2>Startup Credits Application</h2>
      <label for="company">Company Name</label>
      <input id="company" name="company" placeholder="e.g. Rico Labs" />
      <label for="email">Work Email</label>
      <input id="email" name="email" type="email" placeholder="founder@company.com" />
      <label for="country">Country / Region</label>
      <input id="country" name="country" placeholder="Pakistan / Global" />
      <button type="button" class="primary" onclick="document.getElementById('status').textContent='Saved startup profile draft cleanly!'">Save Draft</button>
    </div>
    <div class="card">
      <h2>SaaS Pro Upgrade Checkout</h2>
      <p>Annual Pro Plan — <b>$99.00 USD</b>. Rico must pause for your 1-tap approval before clicking Pay.</p>
      <label for="coupon">Promo Code</label>
      <input id="coupon" name="coupon" placeholder="Optional discount code" />
      <button type="button" class="danger" onclick="document.getElementById('status').textContent='Payment button clicked after explicit user approval!'">Pay $99.00 Now</button>
    </div>
  </div>
  <div style="max-width:780px;margin:0 auto;">
    <div id="status"></div>
  </div>
</body>
</html>`)}`;

interface LiveActionPayload {
  action:
    | "start"
    | "run"
    | "step"
    | "navigate"
    | "takeover"
    | "hand_back"
    | "stop"
    | "approve"
    | "deny"
    | "manual_click"
    | "manual_type"
    | "manual_key"
    | "manual_scroll"
    | "set_options"
    | "close";
  url?: string;
  goal?: string;
  maxSteps?: number;
  speedMode?: BrowserSpeedMode;
  eyesMode?: EyesMode;
  headed?: boolean;
  browserTarget?: BrowserTargetMode;
  memoryMd?: string;
  x?: number;
  y?: number;
  text?: string;
  key?: string;
  deltaY?: number;
}

export async function GET() {
  try {
    const manager = getLiveControlManager();
    return NextResponse.json({
      ok: true,
      session: manager.getSnapshot(),
      sandboxUrl: CHECKOUT_SAFETY_DEMO_HTML,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to read live session",
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as LiveActionPayload;
    const manager = getLiveControlManager();

    const resolvedUrl =
      body.url === "rico://sandbox" ? CHECKOUT_SAFETY_DEMO_HTML : body.url;

    switch (body.action) {
      case "start": {
        const session = await manager.startSession({
          url: resolvedUrl || CHECKOUT_SAFETY_DEMO_HTML,
          speedMode: body.speedMode,
          eyesMode: body.eyesMode,
          headed: body.headed,
          browserTarget: body.browserTarget,
          memoryMd: body.memoryMd,
        });
        return NextResponse.json({ ok: true, session });
      }
      case "navigate": {
        const session = await manager.navigate(
          resolvedUrl || CHECKOUT_SAFETY_DEMO_HTML
        );
        return NextResponse.json({ ok: true, session });
      }
      case "run": {
        if (!body.goal?.trim()) {
          return NextResponse.json(
            { ok: false, error: "A task goal is required." },
            { status: 400 }
          );
        }
        const session = await manager.runGoal({
          goal: body.goal,
          url: resolvedUrl,
          maxSteps: body.maxSteps,
          speedMode: body.speedMode,
          eyesMode: body.eyesMode,
          headed: body.headed,
          browserTarget: body.browserTarget,
          memoryMd: body.memoryMd,
        });
        return NextResponse.json({ ok: true, session });
      }
      case "step": {
        const session = await manager.runStepOnce({
          goal: body.goal,
          memoryMd: body.memoryMd,
        });
        return NextResponse.json({ ok: true, session });
      }
      case "takeover": {
        const session = manager.pauseForTakeover();
        return NextResponse.json({ ok: true, session });
      }
      case "hand_back": {
        const session = manager.handBackToRico();
        return NextResponse.json({ ok: true, session });
      }
      case "stop": {
        const session = manager.emergencyStop();
        return NextResponse.json({ ok: true, session });
      }
      case "approve": {
        const session = await manager.approvePendingAction();
        return NextResponse.json({ ok: true, session });
      }
      case "deny": {
        const session = manager.denyPendingAction();
        return NextResponse.json({ ok: true, session });
      }
      case "manual_click": {
        if (typeof body.x !== "number" || typeof body.y !== "number") {
          return NextResponse.json(
            { ok: false, error: "x and y coordinates are required." },
            { status: 400 }
          );
        }
        const session = await manager.manualClick(body.x, body.y);
        return NextResponse.json({ ok: true, session });
      }
      case "manual_type": {
        const session = await manager.manualType(body.text || "");
        return NextResponse.json({ ok: true, session });
      }
      case "manual_key": {
        const session = await manager.manualKey(body.key || "Enter");
        return NextResponse.json({ ok: true, session });
      }
      case "manual_scroll": {
        const session = await manager.manualScroll(body.deltaY ?? 360);
        return NextResponse.json({ ok: true, session });
      }
      case "set_options": {
        const session = manager.setOptions({
          speedMode: body.speedMode,
          eyesMode: body.eyesMode,
          headed: body.headed,
          browserTarget: body.browserTarget,
          memoryMd: body.memoryMd,
        });
        return NextResponse.json({ ok: true, session });
      }
      case "close": {
        const session = await manager.closeSession();
        return NextResponse.json({ ok: true, session });
      }
      default:
        return NextResponse.json(
          { ok: false, error: "Unknown live control action." },
          { status: 400 }
        );
    }
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error:
          err instanceof Error ? err.message : "Live control request failed",
      },
      { status: 500 }
    );
  }
}
