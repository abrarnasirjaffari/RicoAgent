import { promises as fs } from "node:fs";
import path from "node:path";

export interface FlightRecorderActionEntry {
  callId: string;
  name: string;
  args: Record<string, unknown>;
  intent?: string;
  x?: number;
  y?: number;
  endX?: number;
  endY?: number;
  ok: boolean;
  durationMs: number;
  resultSummary?: string;
  error?: string;
  blockedBySafety?: boolean;
  safetyReason?: string;
}

export interface FlightRecorderTurnEntry {
  turn: number;
  timestamp: string;
  interactionId: string | null;
  model: string;
  thinkingLevel: string;
  escalatedToDeep?: boolean;
  captureMs: number;
  modelMs: number;
  actionMs: number;
  totalTurnMs: number;
  screenshotFile: string | null;
  screenWidth?: number;
  screenHeight?: number;
  activeWindow?: string;
  steeringNotes?: string[];
  actions: FlightRecorderActionEntry[];
  modelText?: string;
  inputTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
}

export interface FlightRecorderTrace {
  version: 1;
  taskId: string;
  goal: string;
  engine: "gemini-helium-computer-use";
  primaryModel: string;
  deepModel: string;
  deepMode: boolean;
  startedAt: string;
  endedAt: string | null;
  status:
    | "running"
    | "completed"
    | "awaiting_user"
    | "blocked_safety"
    | "stopped"
    | "error";
  summary: string;
  totalTurns: number;
  totalActions: number;
  totalMs: number;
  escalations: number;
  turns: FlightRecorderTurnEntry[];
}

export interface FlightTraceSummary {
  taskId: string;
  goal: string;
  status: FlightRecorderTrace["status"];
  primaryModel: string;
  startedAt: string;
  endedAt: string | null;
  totalTurns: number;
  totalActions: number;
  totalMs: number;
  escalations: number;
  summary: string;
  viewerUrl: string;
}

const MAX_RETAINED_TRACES = 30;

export function getTracesRootDir(): string {
  return path.join(process.cwd(), ".rico-desktop", "traces");
}

export function sanitizeTraceId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^\.+/, "");
  return cleaned.slice(0, 96) || `trace_${Date.now()}`;
}

export function getTraceDir(taskId: string): string {
  return path.join(getTracesRootDir(), sanitizeTraceId(taskId));
}

export function getTraceFilePathSafe(taskId: string, fileName: string): string | null {
  const safeId = sanitizeTraceId(taskId);
  if (!fileName || fileName.includes("..") || fileName.includes("/") || fileName.includes("\\")) {
    return null;
  }
  if (!/^[a-zA-Z0-9._-]+\.(?:json|html|jpg|jpeg|png|webp)$/.test(fileName)) {
    return null;
  }
  const root = path.resolve(getTracesRootDir(), safeId);
  const full = path.resolve(root, fileName);
  if (!full.startsWith(root + path.sep)) {
    return null;
  }
  return full;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Generates a self-contained dark-mode interactive Flight Recorder HTML viewer
 * stored right inside `.rico-desktop/traces/<taskId>/viewer.html`.
 * Works both opened directly via `file://` AND served via `/api/desktop/live/traces?taskId=...&format=html`.
 */
export function buildFlightRecorderViewerHtml(
  trace: FlightRecorderTrace,
  assetBaseUrl = ""
): string {
  const safeJson = JSON.stringify(trace).replace(/</g, "\\u003c");
  const safeAssetBase = JSON.stringify(assetBaseUrl).replace(/</g, "\\u003c");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Rico Flight Recorder · ${escapeHtml(trace.taskId)}</title>
  <style>
    :root {
      --bg: #0b0d12;
      --panel: #131722;
      --panel2: #191f2e;
      --border: #252d40;
      --text: #e7ecf7;
      --muted: #8b96ad;
      --accent: #38bdf8;
      --ok: #34d399;
      --warn: #fbbf24;
      --err: #fb7185;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      height: 100vh;
      display: grid;
      grid-template-rows: auto 1fr auto;
      overflow: hidden;
    }
    header {
      padding: 12px 18px;
      border-bottom: 1px solid var(--border);
      background: var(--panel);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }
    .title-wrap { min-width: 0; }
    .title {
      font-size: 14px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .meta {
      margin-top: 3px;
      font-size: 12px;
      color: var(--muted);
      display: flex;
      gap: 12px;
      flex-wrap: wrap;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      background: #1e293b;
      color: var(--accent);
    }
    .badge.completed { background: rgba(52,211,153,.15); color: var(--ok); }
    .badge.error, .badge.blocked_safety { background: rgba(251,113,133,.15); color: var(--err); }
    .badge.awaiting_user, .badge.stopped { background: rgba(251,191,36,.15); color: var(--warn); }
    main {
      display: grid;
      grid-template-columns: 1fr 400px;
      min-height: 0;
      overflow: hidden;
    }
    .stage {
      padding: 16px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #07090d;
      position: relative;
      overflow: hidden;
    }
    .frame-wrap {
      position: relative;
      max-width: 100%;
      max-height: 100%;
      display: inline-flex;
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
      box-shadow: 0 18px 60px rgba(0,0,0,.6);
    }
    .frame-wrap img {
      display: block;
      max-width: 100%;
      max-height: calc(100vh - 180px);
      width: auto;
      height: auto;
      user-select: none;
    }
    .overlay-svg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
    }
    aside {
      border-left: 1px solid var(--border);
      background: var(--panel);
      display: flex;
      flex-direction: column;
      overflow-y: auto;
      padding: 14px;
      gap: 12px;
    }
    .card {
      background: var(--panel2);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 11px 12px;
    }
    .card h3 {
      margin: 0 0 8px 0;
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
    }
    .timing-bar {
      display: flex;
      height: 8px;
      border-radius: 6px;
      overflow: hidden;
      background: #0d111a;
      margin-bottom: 8px;
    }
    .t-cap { background: #38bdf8; }
    .t-mod { background: #a78bfa; }
    .t-act { background: #34d399; }
    .timing-legend {
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      color: var(--muted);
    }
    .action-item {
      padding: 8px 10px;
      border-radius: 8px;
      background: rgba(11,13,18,.7);
      border: 1px solid var(--border);
      margin-bottom: 8px;
      font-size: 12px;
    }
    .action-item:last-child { margin-bottom: 0; }
    .action-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-weight: 600;
      margin-bottom: 4px;
    }
    .action-ok { color: var(--ok); }
    .action-err { color: var(--err); }
    .action-intent { color: #cbd5e1; margin-bottom: 4px; line-height: 1.35; }
    pre {
      margin: 4px 0 0 0;
      padding: 6px 8px;
      background: #090b10;
      border-radius: 6px;
      font-size: 11px;
      color: #93c5fd;
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 140px;
      overflow-y: auto;
    }
    footer {
      padding: 10px 16px;
      border-top: 1px solid var(--border);
      background: var(--panel);
      display: flex;
      align-items: center;
      gap: 10px;
    }
    button {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 6px 12px;
      font-size: 12px;
      cursor: pointer;
    }
    button:hover { border-color: var(--accent); }
    button:disabled { opacity: .4; cursor: default; }
    input[type="range"] { flex: 1; accent-color: var(--accent); }
    .empty { color: var(--muted); font-size: 13px; }
  </style>
</head>
<body>
  <header>
    <div class="title-wrap">
      <div class="title" id="goalTitle"></div>
      <div class="meta" id="traceMeta"></div>
    </div>
    <span class="badge" id="statusBadge"></span>
  </header>
  <main>
    <section class="stage">
      <div class="frame-wrap" id="frameWrap" style="display:none">
        <img id="shot" alt="Turn screenshot" />
        <svg class="overlay-svg" id="overlaySvg" viewBox="0 0 1000 1000" preserveAspectRatio="none"></svg>
      </div>
      <div class="empty" id="emptyState" style="display:none">No screenshot recorded for this turn.</div>
    </section>
    <aside>
      <div class="card">
        <h3>Turn & Timing Breakdown</h3>
        <div class="timing-bar" id="timingBar"></div>
        <div class="timing-legend" id="timingLegend"></div>
        <div class="meta" id="turnMeta" style="margin-top:8px"></div>
      </div>
      <div class="card">
        <h3>Actions & Coordinates (0–999)</h3>
        <div id="actionsList"></div>
      </div>
      <div class="card" id="modelTextCard" style="display:none">
        <h3>Model Output</h3>
        <div id="modelText" style="font-size:12px;line-height:1.45;white-space:pre-wrap"></div>
      </div>
    </aside>
  </main>
  <footer>
    <button id="prevBtn">← Prev</button>
    <input type="range" id="scrubber" min="0" max="0" value="0" />
    <button id="nextBtn">Next →</button>
    <span id="turnCounter" style="font-size:12px;color:var(--muted);min-width:92px;text-align:right"></span>
  </footer>
  <script>
    const TRACE = ${safeJson};
    const ASSET_BASE = ${safeAssetBase};
    let idx = 0;

    document.getElementById("goalTitle").textContent = TRACE.goal || TRACE.taskId;
    const badge = document.getElementById("statusBadge");
    badge.textContent = TRACE.status;
    badge.className = "badge " + TRACE.status;
    document.getElementById("traceMeta").textContent =
      "Task: " + TRACE.taskId +
      " · Turns: " + TRACE.totalTurns +
      " · Actions: " + TRACE.totalActions +
      " · Total: " + (TRACE.totalMs / 1000).toFixed(2) + "s" +
      (TRACE.escalations ? " · Deep Escalations: " + TRACE.escalations : "");

    const scrubber = document.getElementById("scrubber");
    const prevBtn = document.getElementById("prevBtn");
    const nextBtn = document.getElementById("nextBtn");
    scrubber.max = Math.max(0, (TRACE.turns || []).length - 1);

    function esc(s) {
      return String(s == null ? "" : s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function render() {
      const turns = TRACE.turns || [];
      if (!turns.length) {
        document.getElementById("emptyState").style.display = "block";
        document.getElementById("turnCounter").textContent = "0 / 0";
        return;
      }
      const t = turns[idx];
      scrubber.value = String(idx);
      prevBtn.disabled = idx <= 0;
      nextBtn.disabled = idx >= turns.length - 1;
      document.getElementById("turnCounter").textContent = "Turn " + t.turn + " / " + turns.length;

      const frameWrap = document.getElementById("frameWrap");
      const emptyState = document.getElementById("emptyState");
      const img = document.getElementById("shot");
      const svg = document.getElementById("overlaySvg");

      if (t.screenshotFile) {
        frameWrap.style.display = "inline-flex";
        emptyState.style.display = "none";
        img.src = ASSET_BASE ? (ASSET_BASE + encodeURIComponent(t.screenshotFile)) : t.screenshotFile;
      } else {
        frameWrap.style.display = "none";
        emptyState.style.display = "block";
      }

      // Draw SVG click crosshairs & drag arrows at exact 0..999 coordinates
      const shapes = [];
      (t.actions || []).forEach((a, i) => {
        if (typeof a.x === "number" && typeof a.y === "number") {
          const color = a.blockedBySafety ? "#fb7185" : a.ok ? "#38bdf8" : "#fbbf24";
          shapes.push(
            '<circle cx="' + a.x + '" cy="' + a.y + '" r="18" fill="none" stroke="' + color + '" stroke-width="3" opacity="0.9"/>',
            '<circle cx="' + a.x + '" cy="' + a.y + '" r="4" fill="' + color + '"/>',
            '<line x1="' + (a.x - 28) + '" y1="' + a.y + '" x2="' + (a.x + 28) + '" y2="' + a.y + '" stroke="' + color + '" stroke-width="2"/>',
            '<line x1="' + a.x + '" y1="' + (a.y - 28) + '" x2="' + a.x + '" y2="' + (a.y + 28) + '" stroke="' + color + '" stroke-width="2"/>',
            '<text x="' + Math.min(930, a.x + 14) + '" y="' + Math.max(24, a.y - 14) + '" fill="' + color + '" font-size="18" font-weight="700">#' + (i + 1) + ' ' + esc(a.name) + '</text>'
          );
          if (typeof a.endX === "number" && typeof a.endY === "number") {
            shapes.push(
              '<line x1="' + a.x + '" y1="' + a.y + '" x2="' + a.endX + '" y2="' + a.endY + '" stroke="#34d399" stroke-width="3" stroke-dasharray="8 6"/>',
              '<circle cx="' + a.endX + '" cy="' + a.endY + '" r="10" fill="#34d399" opacity="0.85"/>'
            );
          }
        }
      });
      svg.innerHTML = shapes.join("");

      const total = Math.max(1, t.captureMs + t.modelMs + t.actionMs);
      document.getElementById("timingBar").innerHTML =
        '<div class="t-cap" style="width:' + ((t.captureMs / total) * 100).toFixed(1) + '%"></div>' +
        '<div class="t-mod" style="width:' + ((t.modelMs / total) * 100).toFixed(1) + '%"></div>' +
        '<div class="t-act" style="width:' + ((t.actionMs / total) * 100).toFixed(1) + '%"></div>';
      document.getElementById("timingLegend").textContent =
        "Capture " + t.captureMs + "ms · Model " + t.modelMs + "ms · Action " + t.actionMs + "ms";
      document.getElementById("turnMeta").textContent =
        t.model + " (" + t.thinkingLevel + ")" +
        (t.activeWindow ? " · " + t.activeWindow : "") +
        (t.inputTokens ? " · in:" + t.inputTokens + " out:" + (t.outputTokens || 0) + " thought:" + (t.thoughtTokens || 0) : "");

      const actionsEl = document.getElementById("actionsList");
      actionsEl.innerHTML = "";
      if (!(t.actions || []).length) {
        actionsEl.innerHTML = '<div class="empty">No tool calls (text output turn).</div>';
      } else {
        t.actions.forEach((a, i) => {
          const div = document.createElement("div");
          div.className = "action-item";
          const coordText = typeof a.x === "number" && typeof a.y === "number"
            ? " @ (" + a.x + ", " + a.y + ")" + (typeof a.endX === "number" ? " → (" + a.endX + ", " + a.endY + ")" : "")
            : "";
          div.innerHTML =
            '<div class="action-head"><span>#' + (i + 1) + ' ' + esc(a.name) + coordText + '</span>' +
            '<span class="' + (a.ok ? "action-ok" : "action-err") + '">' + (a.blockedBySafety ? "SAFETY BLOCK" : a.ok ? (a.durationMs + "ms") : "ERR") + '</span></div>' +
            (a.intent ? '<div class="action-intent">' + esc(a.intent) + '</div>' : "") +
            (a.error ? '<div class="action-err" style="font-size:11px;margin-bottom:4px">' + esc(a.error) + '</div>' : "") +
            '<pre>' + esc(JSON.stringify(a.args, null, 2)) + '</pre>';
          actionsEl.appendChild(div);
        });
      }

      const mtCard = document.getElementById("modelTextCard");
      if (t.modelText) {
        mtCard.style.display = "block";
        document.getElementById("modelText").textContent = t.modelText;
      } else {
        mtCard.style.display = "none";
      }
    }

    prevBtn.onclick = () => { if (idx > 0) { idx--; render(); } };
    nextBtn.onclick = () => { if (idx < (TRACE.turns || []).length - 1) { idx++; render(); } };
    scrubber.oninput = () => { idx = Number(scrubber.value) || 0; render(); };
    window.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft" && idx > 0) { idx--; render(); }
      if (e.key === "ArrowRight" && idx < (TRACE.turns || []).length - 1) { idx++; render(); }
    });
    render();
  </script>
</body>
</html>`;
}

export class FlightRecorderSession {
  public readonly taskId: string;
  public readonly traceDir: string;
  private readonly startedAtMs: number;
  private trace: FlightRecorderTrace;
  private initialized = false;
  private disabled = false;

  constructor(opts: {
    taskId?: string;
    goal: string;
    primaryModel: string;
    deepModel: string;
    deepMode: boolean;
    disabled?: boolean;
  }) {
    this.startedAtMs = Date.now();
    this.taskId = sanitizeTraceId(
      opts.taskId || `cu_${this.startedAtMs}_${Math.random().toString(36).slice(2, 6)}`
    );
    this.traceDir = getTraceDir(this.taskId);
    this.disabled = Boolean(opts.disabled);
    this.trace = {
      version: 1,
      taskId: this.taskId,
      goal: opts.goal,
      engine: "gemini-helium-computer-use",
      primaryModel: opts.primaryModel,
      deepModel: opts.deepModel,
      deepMode: opts.deepMode,
      startedAt: new Date(this.startedAtMs).toISOString(),
      endedAt: null,
      status: "running",
      summary: "",
      totalTurns: 0,
      totalActions: 0,
      totalMs: 0,
      escalations: 0,
      turns: [],
    };
  }

  private async ensureDir(): Promise<void> {
    if (this.disabled || this.initialized) return;
    try {
      await fs.mkdir(this.traceDir, { recursive: true });
      this.initialized = true;
    } catch {
      this.disabled = true;
    }
  }

  public async recordTurn(
    entry: Omit<FlightRecorderTurnEntry, "screenshotFile">,
    screenshot?: { base64: string; mimeType: string } | null
  ): Promise<void> {
    if (this.disabled) return;
    await this.ensureDir();
    if (this.disabled) return;

    let screenshotFile: string | null = null;
    if (screenshot?.base64) {
      const ext = screenshot.mimeType.includes("png") ? "png" : "jpg";
      const fileName = `turn-${String(entry.turn).padStart(3, "0")}.${ext}`;
      try {
        await fs.writeFile(
          path.join(this.traceDir, fileName),
          Buffer.from(screenshot.base64, "base64")
        );
        screenshotFile = fileName;
      } catch {
        screenshotFile = null;
      }
    }

    const fullTurn: FlightRecorderTurnEntry = {
      ...entry,
      screenshotFile,
    };
    this.trace.turns.push(fullTurn);
    this.trace.totalTurns = this.trace.turns.length;
    this.trace.totalActions += fullTurn.actions.length;
    this.trace.totalMs = Date.now() - this.startedAtMs;
    if (fullTurn.escalatedToDeep) {
      this.trace.escalations += 1;
    }

    await this.flush();
  }

  public async finish(
    status: FlightRecorderTrace["status"],
    summary: string
  ): Promise<FlightRecorderTrace> {
    this.trace.status = status;
    this.trace.summary = summary;
    this.trace.endedAt = new Date().toISOString();
    this.trace.totalMs = Date.now() - this.startedAtMs;
    if (!this.disabled) {
      await this.ensureDir();
      await this.flush();
      await pruneOldTraces().catch(() => {});
    }
    return this.trace;
  }

  public getTrace(): FlightRecorderTrace {
    return this.trace;
  }

  private async flush(): Promise<void> {
    if (this.disabled) return;
    try {
      await fs.writeFile(
        path.join(this.traceDir, "trace.json"),
        JSON.stringify(this.trace, null, 2),
        "utf8"
      );
      await fs.writeFile(
        path.join(this.traceDir, "viewer.html"),
        buildFlightRecorderViewerHtml(this.trace),
        "utf8"
      );
    } catch {
      // Non-fatal in read-only filesystems
    }
  }
}

async function pruneOldTraces(): Promise<void> {
  const root = getTracesRootDir();
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const dirs = entries.filter((e) => e.isDirectory());
  if (dirs.length <= MAX_RETAINED_TRACES) return;

  const stats = await Promise.all(
    dirs.map(async (d) => {
      const full = path.join(root, d.name);
      const st = await fs.stat(full).catch(() => null);
      return { full, mtimeMs: st?.mtimeMs ?? 0 };
    })
  );
  stats.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const stale of stats.slice(MAX_RETAINED_TRACES)) {
    await fs.rm(stale.full, { recursive: true, force: true }).catch(() => {});
  }
}

export async function listFlightTraces(limit = 20): Promise<FlightTraceSummary[]> {
  const root = getTracesRootDir();
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const dirs = entries.filter((e) => e.isDirectory());
  const summaries: FlightTraceSummary[] = [];

  for (const d of dirs) {
    try {
      const raw = await fs.readFile(path.join(root, d.name, "trace.json"), "utf8");
      const parsed = JSON.parse(raw) as FlightRecorderTrace;
      summaries.push({
        taskId: parsed.taskId,
        goal: parsed.goal,
        status: parsed.status,
        primaryModel: parsed.primaryModel,
        startedAt: parsed.startedAt,
        endedAt: parsed.endedAt,
        totalTurns: parsed.totalTurns,
        totalActions: parsed.totalActions,
        totalMs: parsed.totalMs,
        escalations: parsed.escalations,
        summary: parsed.summary,
        viewerUrl: `/api/desktop/live/traces?taskId=${encodeURIComponent(parsed.taskId)}&format=html`,
      });
    } catch {
      // skip incomplete/corrupt trace folders
    }
  }

  summaries.sort((a, b) => (b.startedAt || "").localeCompare(a.startedAt || ""));
  return summaries.slice(0, Math.max(1, Math.min(limit, 50)));
}

export async function readFlightTrace(taskId: string): Promise<FlightRecorderTrace | null> {
  const filePath = getTraceFilePathSafe(taskId, "trace.json");
  if (!filePath) return null;
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw) as FlightRecorderTrace;
  } catch {
    return null;
  }
}
