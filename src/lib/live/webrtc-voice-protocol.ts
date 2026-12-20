/**
 * Task 10D — Pure Live Interactions API WebRTC Voice Protocol + 7 Human-UX Polish Upgrades
 * (browser-safe & Node-safe, zero Node built-ins, zero secrets).
 *
 * Verified live against Google's `/v1beta/interactions` + `/v1beta/interactions/{id}:webrtc`:
 * - Primary default model: `gemini-live-1` over WebRTC (native Opus audio RTP + `"events"`
 *   RTCDataChannel + `input.video.append` screen frames + `mode: "silent"` context updates +
 *   `function_call` / `function_result` + `output.interrupted` barge-in + smart transcripts).
 * - Opt-in pure full-duplex model: `gemini-live-duplex-1` over WebRTC (omits VAD sensitivity
 *   and transcription mode options per live API schema, skips discrete `event_type: "input"` text).
 */

export const LIVE_WEBRTC_DEFAULT_MODEL = "gemini-live-1";
export const LIVE_WEBRTC_DUPLEX_MODEL = "gemini-live-duplex-1";

export type LiveVoiceTransportMode = "idle" | "webrtc" | "websocket";
export type LiveVoiceEngineMode = "standard" | "duplex";

export interface LiveInteractionToolDeclaration {
  type: "function";
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface LiveInteractionServerEvent {
  event_type: string;
  interaction_id?: string;
  status?: string;
  call_id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  transcript_id?: string;
  stream_id?: string;
  source?: "user" | "model" | string;
  text?: string;
  transcription_type?: "interim" | "final" | string;
  error?: { message?: string; code?: string | number; status?: string };
  [k: string]: unknown;
}

export interface WindowGeometryEntry {
  hwnd: number;
  title: string;
  process_name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  is_foreground: boolean;
}

/**
 * Rico's clean 5-tool Interactions API declaration set (`open-sky` 2-part delegation:
 * voice never blocks on multi-step desktop work — delegates immediately to TaskHub's 4 lanes!).
 */
export const RICO_VOICE_INTERACTION_TOOLS: LiveInteractionToolDeclaration[] = [
  {
    type: "function",
    name: "run_desktop_task",
    description:
      "NON-BLOCKING 4-lane delegation: Run any multi-step desktop/browser task end-to-end (automatically routes standard web tasks to silent background Chrome tabs, background native apps to PrintWindow+UIA windows, research to parallel workers, and Canva/games to Main Screen). Always pass the user's FULL verbatim goal.",
    parameters: {
      type: "object",
      properties: {
        goal: {
          type: "string",
          description: "Full verbatim user task or click instruction.",
        },
        deep_mode: {
          type: "boolean",
          description: "Optional: use gemini-4-neon async strategist for complex spreadsheets/math/coding.",
        },
        parallel_background: {
          type: "boolean",
          description: "Optional: force silent parallel background browser/research worker.",
        },
        url: {
          type: "string",
          description: "Optional URL for the task or background Chrome tab.",
        },
      },
      required: ["goal"],
    },
  },
  {
    type: "function",
    name: "quick_os_action",
    description:
      "Instant reflex for single visual click (`click_target`), opening an app/URL, pressing a shortcut, scrolling (`scroll` / `continuous_scroll`), minimizing/maximizing/focusing a window, pasting text, saving a taught rule, or approving/denying.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "click_target",
            "open_app",
            "open_url",
            "hotkey",
            "scroll",
            "continuous_scroll",
            "window_control",
            "focus_window",
            "paste_text",
            "teach_rico",
            "approve_or_deny",
          ],
          description: "The instant OS or single-click action to run.",
        },
        target: {
          type: "string",
          description: "Visible button label, app name, URL, window title, or app scope.",
        },
        value: {
          type: "string",
          description: "Hotkey combo ('Ctrl+T'), text to paste, window state ('minimize'|'maximize'|'restore'), taught rule, or 'approve'|'deny'.",
        },
        direction: {
          type: "string",
          enum: ["up", "down"],
          description: "Scroll direction.",
        },
        press_enter: {
          type: "boolean",
          description: "Optional: press Enter after paste_text.",
        },
      },
      required: ["action"],
    },
  },
  {
    type: "function",
    name: "steer_task",
    description:
      "Live mid-flight partial-fix correction or redirection for the currently running desktop task without restarting from scratch.",
    parameters: {
      type: "object",
      properties: {
        instruction: {
          type: "string",
          description: "Live adjustment or partial-fix instruction.",
        },
        task_id: {
          type: "string",
          description: "Optional specific task ID.",
        },
      },
      required: ["instruction"],
    },
  },
  {
    type: "function",
    name: "stop_all",
    description:
      "Stop ONE specific running task OR all tasks (0-hop cancel, NEVER closes Rico). CRITICAL: When multiple tasks are running and the user says 'stop the game', 'stop muse', 'stop task 2', or 'stop this task', ALWAYS pass `target`, `task_index`, or `current_only: true` so ONLY that task stops while all other tasks keep running! Omit all selectors ONLY when the user explicitly says 'stop everything' / 'stop all'.",
    parameters: {
      type: "object",
      properties: {
        task_id: {
          type: "string",
          description: "Optional exact task ID to stop.",
        },
        target: {
          type: "string",
          description: "Task name/keyword to stop ONLY that task (e.g. 'game', 'password game', 'muse', 'canva', 'whatsapp').",
        },
        task_index: {
          type: "number",
          description: "Optional 1-based running task index (e.g. 2 for 'stop task 2', -1 for 'stop the last task').",
        },
        current_only: {
          type: "boolean",
          description: "Set true when user says 'stop this task' or 'stop the current task' so other background tasks keep running.",
        },
      },
    },
  },
  {
    type: "function",
    name: "guide_on_screen",
    description:
      "NON-BLOCKING Guide Mode: draw circles, arrows, highlights, and notes on screen without clicking anything.",
    parameters: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description: "What to visually show or explain on screen.",
        },
      },
      required: ["question"],
    },
  },
];

export function isDuplexLiveModel(model: string): boolean {
  return model.trim().toLowerCase().includes("duplex");
}

/**
 * Builds the exact verified JSON body for `POST /v1beta/interactions` supporting BOTH
 * `gemini-live-1` (default) and `gemini-live-duplex-1` (pure full-duplex opt-in).
 */
export function buildLiveInteractionCreateBody(opts: {
  model?: string;
  systemInstruction: string;
  tools?: LiveInteractionToolDeclaration[];
  silenceDurationMs?: number;
}): Record<string, unknown> {
  const model = opts.model?.trim() || LIVE_WEBRTC_DEFAULT_MODEL;
  const duplex = isDuplexLiveModel(model);

  const generationConfig: Record<string, unknown> = duplex
    ? {
        // Per live Google API validation: duplex rejects VAD sensitivity & transcription mode options.
        transcription_config: {},
      }
    : {
        transcription_config: { mode: "smart" },
        audio_config: {
          silence_duration_ms: opts.silenceDurationMs ?? 280,
          prefix_padding_ms: 120,
          start_of_speech_sensitivity: "high",
          end_of_speech_sensitivity: "high",
        },
      };

  return {
    model,
    store: false,
    system_instruction: opts.systemInstruction,
    response_modalities: ["audio"],
    generation_config: generationConfig,
    tools: opts.tools ?? RICO_VOICE_INTERACTION_TOOLS,
  };
}

/**
 * Decodes incoming `"events"` `RTCDataChannel` frames (Google sends UTF-8 JSON inside
 * `ArrayBuffer` or `string`, as either a single event object or `{ events: [...] }`).
 */
export function decodeLiveServerEvents(
  raw: string | ArrayBuffer | Uint8Array
): LiveInteractionServerEvent[] {
  let text = "";
  if (typeof raw === "string") {
    text = raw;
  } else if (raw instanceof ArrayBuffer) {
    text = new TextDecoder().decode(new Uint8Array(raw));
  } else if (raw instanceof Uint8Array) {
    text = new TextDecoder().decode(raw);
  }
  if (!text.trim()) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }

  if (!parsed || typeof parsed !== "object") return [];
  const rec = parsed as Record<string, unknown>;
  if (Array.isArray(rec.events)) {
    return rec.events.filter(
      (ev): ev is LiveInteractionServerEvent =>
        Boolean(ev && typeof ev === "object" && typeof (ev as Record<string, unknown>).event_type === "string")
    );
  }
  if (typeof rec.event_type === "string") {
    return [rec as LiveInteractionServerEvent];
  }
  return [];
}

export function buildClientInputEvent(
  text: string,
  mode: "immediate" | "silent" | "queue" = "immediate"
): Record<string, unknown> {
  return {
    event_type: "input",
    mode,
    content: [{ type: "text", text }],
  };
}

export function buildClientVideoFrameEvent(
  base64: string,
  mimeType: "image/jpeg" | "image/png" = "image/jpeg"
): Record<string, unknown> {
  return {
    event_type: "input.video.append",
    mime_type: mimeType,
    data: base64,
  };
}

export function buildClientFunctionResultEvent(
  callId: string,
  name: string,
  result: unknown,
  isError = false
): Record<string, unknown> {
  return {
    event_type: "function_result",
    call_id: callId,
    name,
    result,
    ...(isError ? { is_error: true } : {}),
  };
}

export function buildClientCancelEvent(): Record<string, unknown> {
  return { event_type: "interaction.cancel" };
}

export function buildClientDisconnectEvent(): Record<string, unknown> {
  return { event_type: "interaction.disconnect" };
}

// ============================================================================
// 7 Human-UX Polish Upgrades (Adapted From `shreyvaughn/osmodive`, MIT)
// ============================================================================

const EARLY_LAUNCH_APP_MAP: Record<string, string> = {
  chrome: "chrome",
  "google chrome": "chrome",
  whatsapp: "whatsapp",
  canva: "canva",
  notepad: "notepad",
  excel: "excel",
  "microsoft excel": "excel",
  word: "word",
  "microsoft word": "word",
  calculator: "calculator",
  vscode: "vscode",
  "vs code": "vscode",
  "visual studio code": "vscode",
  figma: "figma",
  slack: "slack",
  discord: "discord",
  notion: "notion",
  youtube: "youtube",
  gmail: "gmail",
  github: "github",
  stripe: "stripe",
  downloads: "downloads",
  explorer: "explorer",
  "file explorer": "explorer",
  terminal: "terminal",
};

/**
 * osmodive UX #1 — Early Mid-Sentence App Opening:
 * The instant `"Open Chrome and..."` or `"Go to Canva and..."` is heard mid-sentence,
 * returns the canonical app target so Rico starts launching it while the user is STILL
 * finishing the rest of the sentence!
 */
export function extractEarlyMidSentenceApp(partialTranscript: string): string | null {
  const clean = partialTranscript
    .trim()
    .replace(/^(?:hey\s+rico[,\s]+|rico[,\s]+|please\s+|can\s+you\s+|could\s+you\s+)/i, "")
    .trim();
  if (clean.length < 8) return null;

  // Trigger only once the user has clearly moved past the app name into a continuation ("and...", "then...", ",")
  const match = clean.match(
    /^(?:open|launch|start|go\s+to|switch\s+to)\s+(google\s+chrome|chrome|whatsapp|canva|notepad|microsoft\s+excel|excel|microsoft\s+word|word|calculator|vs\s*code|vscode|visual\s+studio\s+code|figma|slack|discord|notion|youtube|gmail|github|stripe|downloads|file\s+explorer|explorer|terminal)\s*(?:,|\b(?:and|then|to|for)\b)/i
  );
  if (!match) return null;
  const raw = match[1].toLowerCase().replace(/\s+/g, " ");
  return EARLY_LAUNCH_APP_MAP[raw] ?? null;
}

/**
 * osmodive UX #2 — Mouse Pointer "This" / "Here" Context:
 * Detects deictic pointer references ("click this", "type here", "what is this", "paste here")
 * so Rico attaches live normalized `(0..999)` cursor coordinates automatically!
 */
export function needsHoverCursorContext(utterance: string): boolean {
  return /\b(?:click\s+(?:this|here|that)|press\s+(?:this|that)|type\s+(?:here|in\s+this|in\s+here)|paste\s+(?:here|in\s+this)|write\s+here|fill\s+this|drag\s+this|delete\s+this|select\s+this|what\s+is\s+(?:this|here)|under\s+(?:my\s+)?(?:mouse|cursor|pointer)|where\s+my\s+(?:mouse|cursor|pointer)\s+is)\b/i.test(
    utterance
  );
}

const UNFINISHED_CONNECTOR_END_RE =
  /(?:[,;:]|\.\.\.|\b(?:and|or|but|to|for|in|on|at|with|from|into|about|then|while|so|because|that|which|where|when|the|a|an|my|our|your|this|of))\s*$/i;

/**
 * osmodive UX #3 — Smarter Mid-Sentence Pause Timing:
 * Waits longer (~2,150 ms) when speech pauses on an unfinished connector ("and...", "to...", "for...")
 * vs. fast (~780 ms) on a completed thought (or 0 ms when final transcript arrives).
 */
export function computeSmartEndpointDelayMs(
  partialTranscript: string,
  isFinished: boolean
): number {
  if (isFinished) return 0;
  const trimmed = partialTranscript.trim();
  if (!trimmed) return 900;
  if (UNFINISHED_CONNECTOR_END_RE.test(trimmed)) {
    return 2150;
  }
  return 780;
}

/**
 * osmodive UX #4 — "Go Back To That" Recent Task/Window Memory (Last 8 Tasks):
 * Detects recall queries so Rico jumps straight back to the previous task's window or checks its live status.
 */
export function isRecentTaskRecallQuery(utterance: string): boolean {
  return /\b(?:go\s+back\s+to\s+(?:that|the\s+(?:last|previous)\s+(?:task|window|app|one))|switch\s+back\s+to\s+(?:that|it|the\s+(?:last|previous)\s+(?:task|window|app))|is\s+(?:it|that|the\s+(?:last|other)\s+task)\s+(?:done|finished|ready)|check\s+(?:if\s+)?(?:it|that)\s+(?:finished|is\s+done)|what\s+happened\s+to\s+that)\b/i.test(
    utterance
  );
}

/**
 * osmodive UX #5 — Casual Wishes & Partial-Fix Corrections:
 * Detects natural complaints/adjustments ("I don't like this, try something else",
 * "no, the other one", "too bright", "make it darker") so Rico keeps what is already right
 * and fixes ONLY the mistake instead of restarting from scratch!
 */
export function classifyCasualCorrectionOrWish(
  utterance: string,
  hasActiveTask: boolean
): { isPartialFix: boolean; normalizedInstruction: string } | null {
  const clean = utterance.trim();
  if (clean.length < 4) return null;

  const isCasualWish =
    /\b(?:i\s+don'?t\s+like\s+(?:this|that|it)|try\s+something\s+else|no[,\s]+(?:the\s+)?other\s+one|not\s+that\s+one|wrong\s+one|too\s+(?:bright|dark|big|small|long|short|formal|casual)|make\s+(?:it|this|that)\s+(?:darker|lighter|bigger|smaller|cleaner|shorter|longer|bolder|simpler|blue|red|green|black|white)|change\s+(?:just|only)\s+(?:the|that)|keep\s+(?:the\s+rest|everything\s+else)|undo\s+that|fix\s+(?:just|only)\s+(?:the|that)|actually\s+(?:use|make|send|change|put))\b/i.test(
      clean
    );

  if (!isCasualWish) return null;
  if (!hasActiveTask && !/\b(?:i\s+don'?t\s+like|try\s+something\s+else|no[,\s]+(?:the\s+)?other\s+one|undo\s+that)\b/i.test(clean)) {
    return null;
  }

  return {
    isPartialFix: true,
    normalizedInstruction: `Partial fix (keep everything else intact, adjust only this): ${clean}`,
  };
}

export interface WindowGeometryResolution {
  op: "focus" | "minimize" | "maximize" | "close";
  window: WindowGeometryEntry;
  reason: string;
}

/**
 * osmodive UX #6 — Window Location Awareness Without Screenshots:
 * Resolves spatial window commands ("close the app on the left", "focus the window on the right",
 * "switch to the window behind Chrome", "minimize the left window") in 0 ms directly from
 * `[x, y, width, height]` front-to-back window geometry!
 */
export function resolveWindowGeometryCommand(
  utterance: string,
  openWindows: WindowGeometryEntry[]
): WindowGeometryResolution | null {
  const clean = utterance.trim();
  if (!clean || openWindows.length === 0) return null;

  const opMatch = clean.match(
    /^(?:please\s+|hey\s+rico[,\s]+|rico[,\s]+)?(close|minimize|minimise|maximize|maximise|focus|switch\s+to|show|bring\s+up)\s+(.+)$/i
  );
  if (!opMatch) return null;

  const rawOp = opMatch[1].toLowerCase();
  const rest = opMatch[2].trim();
  const op: WindowGeometryResolution["op"] =
    rawOp === "close"
      ? "close"
      : rawOp.startsWith("min")
        ? "minimize"
        : rawOp.startsWith("max")
          ? "maximize"
          : "focus";

  // 1. "the window behind <App>" or "the app behind Chrome"
  const behindMatch = rest.match(
    /\b(?:window|app|tab)\s+behind\s+([a-z0-9 ._-]{2,32})/i
  );
  if (behindMatch) {
    const refName = behindMatch[1].trim().toLowerCase();
    const refIdx = openWindows.findIndex(
      (w) =>
        w.title.toLowerCase().includes(refName) ||
        w.process_name.toLowerCase().includes(refName)
    );
    if (refIdx >= 0 && refIdx + 1 < openWindows.length) {
      const target = openWindows[refIdx + 1];
      return {
        op,
        window: target,
        reason: `Window directly behind "${openWindows[refIdx].title}"`,
      };
    }
    return null;
  }

  // 2. Spatial side matching: "on the left" / "left window" / "on the right" / "right window"
  const wantsLeft = /\b(?:on\s+the\s+left|left(?:\s+side)?\s+(?:window|app)|leftmost)\b/i.test(rest);
  const wantsRight = /\b(?:on\s+the\s+right|right(?:\s+side)?\s+(?:window|app)|rightmost)\b/i.test(rest);
  if (wantsLeft || wantsRight) {
    const withCenter = openWindows
      .filter((w) => w.width > 40 && w.height > 40)
      .map((w) => ({ w, centerX: w.x + w.width / 2 }));
    if (withCenter.length === 0) return null;
    withCenter.sort((a, b) => (wantsLeft ? a.centerX - b.centerX : b.centerX - a.centerX));
    return {
      op,
      window: withCenter[0].w,
      reason: wantsLeft ? "Leftmost open window by geometry" : "Rightmost open window by geometry",
    };
  }

  return null;
}

export type ReadingScrollVoiceAction =
  | { kind: "start_slow"; direction: "up" | "down" }
  | { kind: "faster" }
  | { kind: "slower" }
  | { kind: "stop" };

/**
 * osmodive UX #7A — Voice-Paced Slow Reading Scroll ("scroll down slowly", "faster", "slower", "stop").
 */
export function parseReadingScrollSpeedCommand(
  utterance: string,
  isScrollCurrentlyActive: boolean
): ReadingScrollVoiceAction | null {
  const clean = utterance.trim();
  if (!clean) return null;

  if (/\bscroll\s+(down|up)\s+(?:slowly|gently|for\s+reading|reading\s+pace)\b/i.test(clean)) {
    const dir = /\bup\b/i.test(clean) ? "up" : "down";
    return { kind: "start_slow", direction: dir };
  }
  if (/\bslow(?:ly)?\s+scroll\s+(down|up)\b/i.test(clean)) {
    const dir = /\bup\b/i.test(clean) ? "up" : "down";
    return { kind: "start_slow", direction: dir };
  }

  if (isScrollCurrentlyActive) {
    if (/^(?:a\s+bit\s+|little\s+)?(?:faster|speed\s+up|scroll\s+faster|quicker)[.!]?$/i.test(clean)) {
      return { kind: "faster" };
    }
    if (/^(?:a\s+bit\s+|little\s+)?(?:slower|slow\s+down|scroll\s+slower)[.!]?$/i.test(clean)) {
      return { kind: "slower" };
    }
    if (/^(?:stop|stop\s+scrolling|pause|hold\s+on|enough|that'?s\s+good)[.!]?$/i.test(clean)) {
      return { kind: "stop" };
    }
  }

  return null;
}

const EXTERNAL_MIC_CALL_OR_RECORDER_RE =
  /\b(zoom\s+meeting|zoom\.exe|meet\.google\.com|google\s+meet|microsoft\s+teams|ms-teams|teams\.exe|obs\s*studio|obs64\.exe|loom\.exe|audacity\.exe|sound\s+recorder|voice\s+recorder|webex|facetime|huddle|voice\s+call|video\s+call)\b/i;

/**
 * osmodive UX #7B — Polite Mic Yielding:
 * Detects when an external meeting, call, or voice-recording app takes foreground focus
 * so Rico politely yields the microphone instead of fighting over audio capture!
 */
export function detectActiveExternalCallOrRecorderApp(
  activeWindow: WindowGeometryEntry | null | undefined
): string | null {
  if (!activeWindow) return null;
  const hay = `${activeWindow.title} ${activeWindow.process_name}`;
  const m = hay.match(EXTERNAL_MIC_CALL_OR_RECORDER_RE);
  if (!m) return null;
  return activeWindow.title.slice(0, 48) || activeWindow.process_name;
}
