import type { UniversalLiveAction } from "./live-brain";

/**
 * Freefall-style 1-command-per-line streaming parser (MIT-inspired, adapted for Rico's
 * 0-1000 normalized grid, Chrome Extension `@eN` DOM hybrid, and Win32 clipboard `paste`).
 *
 * Why plain-text 1-command-per-line beats JSON for real-time screen control:
 * - ~6 output tokens (`click 512 740`) vs ~100 JSON tokens -> 3x-4x faster TTFT!
 * - Executes Line 1 the exact millisecond `\n` arrives while Line 2 is still streaming.
 * - Never loses visual precision (runs at full crisp 1024px `MEDIA_RESOLUTION_MEDIUM`).
 */

export interface ParsedCommandLine {
  raw: string;
  normalizedKey: string;
  action: UniversalLiveAction;
}

function unescapeQuoted(raw: string): string {
  return raw
    .replace(/\\n/g, "\n")
    .replace(/\\t/g, "\t")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\");
}

function clampNorm(n: number): number {
  return Math.max(0, Math.min(1000, Math.round(n)));
}

/** Converts a center point `(x, y)` in 0..1000 into a tight `box_2d` `[ymin, xmin, ymax, xmax]`. */
function pointToBox2d(x: number, y: number): [number, number, number, number] {
  const cx = clampNorm(x);
  const cy = clampNorm(y);
  return [Math.max(0, cy - 6), Math.max(0, cx - 6), Math.min(1000, cy + 6), Math.min(1000, cx + 6)];
}

function extractQuotedString(rest: string): string | null {
  const trimmed = rest.trim();
  const doubleMatch = trimmed.match(/^"((?:\\.|[^"\\])*)"/);
  if (doubleMatch) return unescapeQuoted(doubleMatch[1]);
  const singleMatch = trimmed.match(/^'((?:\\.|[^'\\])*)'/);
  if (singleMatch) return unescapeQuoted(singleMatch[1]);
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Parses a single Freefall-style command line into a typed `UniversalLiveAction`.
 * Returns `null` for blank lines, markdown fences, or conversational prose.
 */
export function parseStreamCommandLine(rawLine: string): ParsedCommandLine | null {
  const cleaned = rawLine
    .trim()
    .replace(/^```[a-z]*$/i, "")
    .replace(/^(?:[-*•>]+\s*|\d+[.)]\s+)/, "")
    .replace(/^`+|`+$/g, "")
    .trim();

  if (!cleaned || cleaned.startsWith("#") || cleaned.startsWith("//")) {
    return null;
  }

  const verbMatch = cleaned.match(/^([A-Za-z_]+)(?:\s+(.*))?$/);
  if (!verbMatch) return null;

  const verb = verbMatch[1].toLowerCase();
  const rest = (verbMatch[2] || "").trim();

  // 0. clickbox / doublebox / triplebox / rightbox YMIN XMIN YMAX XMAX [left|right|double|triple|middle] ["label"]
  // Gemini's native 0-1000 bounding-box format -> 1-pixel dead-center accuracy!
  if (
    verb === "clickbox" ||
    verb === "doublebox" ||
    verb === "triplebox" ||
    verb === "rightbox"
  ) {
    const bm = rest.match(
      /^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(?:\s+(left|right|double|triple|middle))?(?:\s+"([^"]*)")?/i
    );
    if (!bm) return null;
    let [ymin, xmin, ymax, xmax] = [
      Number(bm[1]),
      Number(bm[2]),
      Number(bm[3]),
      Number(bm[4]),
    ];
    if ([ymin, xmin, ymax, xmax].some((v) => !Number.isFinite(v) || v < 0 || v > 1000)) {
      return null;
    }
    if (ymax < ymin) [ymin, ymax] = [ymax, ymin];
    if (xmax < xmin) [xmin, xmax] = [xmax, xmin];
    const mod = (bm[5] || "").toLowerCase();
    const op =
      verb === "triplebox" || mod === "triple"
        ? "triple_click"
        : verb === "doublebox" || mod === "double"
          ? "double_click"
          : verb === "rightbox" || mod === "right"
            ? "right_click"
            : mod === "middle"
              ? "middle_click"
              : "click";
    const cx = Math.round((xmin + xmax) / 2);
    const cy = Math.round((ymin + ymax) / 2);
    const label = bm[6]?.trim() || `${op} (${cx}, ${cy})`;
    return {
      raw: cleaned,
      normalizedKey: `${op}:${Math.round(cx / 10) * 10},${Math.round(cy / 10) * 10}`,
      action: {
        action: op,
        box_2d: [clampNorm(ymin), clampNorm(xmin), clampNorm(ymax), clampNorm(xmax)],
        label,
      },
    };
  }

  // 1. click / double / triple / right / middle X Y  OR  @eN  OR  #N / @uN (Windows UIA!)
  if (
    verb === "click" ||
    verb === "double" ||
    verb === "double_click" ||
    verb === "triple" ||
    verb === "triple_click" ||
    verb === "middle" ||
    verb === "middle_click" ||
    verb === "right" ||
    verb === "right_click"
  ) {
    const resolveClickOp = (mod?: string) => {
      const m = (mod || "").toLowerCase();
      if (verb === "triple" || verb === "triple_click" || m === "triple") return "triple_click" as const;
      if (verb === "double" || verb === "double_click" || m === "double") return "double_click" as const;
      if (verb === "right" || verb === "right_click" || m === "right") return "right_click" as const;
      if (verb === "middle" || verb === "middle_click" || m === "middle") return "middle_click" as const;
      return "click" as const;
    };

    const uiaMatch = rest.match(/^(?:#(\d+)|@u(\d+))\b(?:\s+"([^"]*)")?/i);
    if (uiaMatch) {
      const num = uiaMatch[1] || uiaMatch[2];
      const uiaRef = `@u${num}`;
      const op = resolveClickOp();
      return {
        raw: cleaned,
        normalizedKey: `${op}:#${num}`,
        action: {
          action: op,
          uia_ref: uiaRef,
          label: uiaMatch[3]?.trim() || `${op} #${num}`,
        },
      };
    }

    const refMatch = rest.match(/^(@?e\d+)\b(?:\s+"([^"]*)")?/i);
    if (refMatch) {
      const ref = refMatch[1].startsWith("@") ? refMatch[1] : `@${refMatch[1]}`;
      const op = resolveClickOp();
      return {
        raw: cleaned,
        normalizedKey: `${op}:${ref}`,
        action: {
          action: op,
          ref,
          label: refMatch[2]?.trim() || `${op} ${ref}`,
        },
      };
    }

    const coordMatch = rest.match(
      /^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(?:\s+(left|right|double|triple|middle))?(?:\s+"([^"]*)")?/i
    );
    if (!coordMatch) return null;
    const x = Number(coordMatch[1]);
    const y = Number(coordMatch[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1000 || y < 0 || y > 1000) {
      return null;
    }
    const op = resolveClickOp(coordMatch[3]);
    const label = coordMatch[4]?.trim() || `${op} (${Math.round(x)}, ${Math.round(y)})`;
    return {
      raw: cleaned,
      normalizedKey: `${op}:${Math.round(x / 10) * 10},${Math.round(y / 10) * 10}`,
      action: {
        action: op,
        box_2d: pointToBox2d(x, y),
        label,
      },
    };
  }

  // 2. drag X1 Y1 X2 Y2 ["label"]
  if (verb === "drag") {
    const m = rest.match(
      /^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(?:\s+"([^"]*)")?/
    );
    if (!m) return null;
    const [x1, y1, x2, y2] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    if ([x1, y1, x2, y2].some((v) => !Number.isFinite(v) || v < 0 || v > 1000)) return null;
    return {
      raw: cleaned,
      normalizedKey: `drag:${Math.round(x1)},${Math.round(y1)}->${Math.round(x2)},${Math.round(y2)}`,
      action: {
        action: "drag",
        box_2d: pointToBox2d(x1, y1),
        end_box_2d: pointToBox2d(x2, y2),
        label: m[5]?.trim() || `drag (${Math.round(x1)},${Math.round(y1)})→(${Math.round(x2)},${Math.round(y2)})`,
      },
    };
  }

  // 3. press #N / @uN  OR  press @eN  OR  press KEY[+KEY]
  if (verb === "press" || verb === "hotkey") {
    const uiaMatch = rest.match(/^(?:#(\d+)|@u(\d+))\b(?:\s+"([^"]*)")?/i);
    if (uiaMatch) {
      const num = uiaMatch[1] || uiaMatch[2];
      const uiaRef = `@u${num}`;
      return {
        raw: cleaned,
        normalizedKey: `click:#${num}`,
        action: { action: "click", uia_ref: uiaRef, label: uiaMatch[3]?.trim() || `press #${num}` },
      };
    }
    const refMatch = rest.match(/^(@?e\d+)\b/i);
    if (refMatch) {
      const ref = refMatch[1].startsWith("@") ? refMatch[1] : `@${refMatch[1]}`;
      return {
        raw: cleaned,
        normalizedKey: `click:${ref}`,
        action: { action: "click", ref, label: `press ${ref}` },
      };
    }
    const combo = rest
      .replace(/^["']|["']$/g, "")
      .replace(/\breturn\b/gi, "Enter")
      .replace(/\bcmd\b/gi, "Ctrl")
      .replace(/\bcontrol\b/gi, "Ctrl")
      .trim();
    if (!combo || combo.length > 32) return null;
    return {
      raw: cleaned,
      normalizedKey: `hotkey:${combo.toLowerCase()}`,
      action: { action: "hotkey", combo, label: `press ${combo}` },
    };
  }

  // 4. type [#N / @uN / @eN] "text"  OR  paste "text"
  if (verb === "type" || verb === "paste") {
    const uiaType = rest.match(/^(?:#(\d+)|@u(\d+))\s+(.+)$/i);
    if (uiaType) {
      const num = uiaType[1] || uiaType[2];
      const uiaRef = `@u${num}`;
      const text = extractQuotedString(uiaType[3]);
      if (text === null) return null;
      return {
        raw: cleaned,
        normalizedKey: `type:#${num}:${text.slice(0, 24)}`,
        action: { action: "type", uia_ref: uiaRef, text, label: `type into #${num}` },
      };
    }
    const refType = rest.match(/^(@?e\d+)\s+(.+)$/i);
    if (refType) {
      const ref = refType[1].startsWith("@") ? refType[1] : `@${refType[1]}`;
      const text = extractQuotedString(refType[2]);
      if (text === null) return null;
      return {
        raw: cleaned,
        normalizedKey: `type:${ref}:${text.slice(0, 24)}`,
        action: { action: "type", ref, text, label: `type into ${ref}` },
      };
    }
    const text = extractQuotedString(rest);
    if (text === null) return null;
    const isPaste = verb === "paste" || text.length >= 18 || text.includes("\n");
    return {
      raw: cleaned,
      normalizedKey: `${isPaste ? "paste" : "type"}:${text.slice(0, 24)}`,
      action: {
        action: isPaste ? "paste" : "type",
        text,
        label: `${isPaste ? "paste" : "type"} "${text.slice(0, 28)}"`,
      },
    };
  }

  // 5. scroll [X Y] (up|down|left|right) [MAG]  OR  scroll down/up/left/right [N]  OR  scroll X Y DX DY
  if (verb === "scroll") {
    const targetedDir = rest.match(
      /^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(up|down|left|right)(?:\s+(\d+))?$/i
    );
    if (targetedDir) {
      const sx = clampNorm(Number(targetedDir[1]));
      const sy = clampNorm(Number(targetedDir[2]));
      const dir = targetedDir[3].toLowerCase() as "up" | "down" | "left" | "right";
      const mag = Math.max(1, Math.min(20, Number(targetedDir[4]) || 5));
      const delta = dir === "down" ? -mag * 120 : dir === "up" ? mag * 120 : 0;
      return {
        raw: cleaned,
        normalizedKey: `scroll:${dir}:${sx},${sy}`,
        action: {
          action: "scroll",
          box_2d: pointToBox2d(sx, sy),
          delta_y: delta,
          scroll_direction: dir,
          scroll_magnitude: mag,
          label: `scroll ${dir} at (${sx},${sy})`,
        },
      };
    }
    const dirMatch = rest.match(/^(down|up|left|right)(?:\s+(\d+))?$/i);
    if (dirMatch) {
      const dir = dirMatch[1].toLowerCase() as "up" | "down" | "left" | "right";
      const rawNum = Number(dirMatch[2]) || 0;
      // Treat small numbers (1..20) as wheel clicks, larger (120..1200) as pixel deltas
      const mag =
        rawNum > 0 && rawNum <= 20
          ? rawNum
          : rawNum > 20
            ? Math.max(1, Math.min(12, Math.round(rawNum / 120)))
            : 5;
      const delta = dir === "down" ? -mag * 120 : dir === "up" ? mag * 120 : 0;
      return {
        raw: cleaned,
        normalizedKey: `scroll:${dir}`,
        action: {
          action: "scroll",
          delta_y: delta,
          scroll_direction: dir,
          scroll_magnitude: mag,
          label: `scroll ${dir}`,
        },
      };
    }
    const nums = rest.match(/-?\d+/g)?.map(Number) ?? [];
    if (nums.length >= 1) {
      // Freefall convention: `scroll X Y DX DY` where DY > 0 means scroll down -> Windows wheel negative!
      const rawDy = nums[nums.length - 1];
      const deltaY = nums.length >= 3 ? -Math.sign(rawDy || 1) * Math.max(180, Math.min(1000, Math.abs(rawDy) * 3)) : rawDy;
      return {
        raw: cleaned,
        normalizedKey: `scroll:${deltaY > 0 ? "up" : "down"}`,
        action: { action: "scroll", delta_y: deltaY, label: deltaY < 0 ? "scroll down" : "scroll up" },
      };
    }
    return null;
  }

  // 6. open "https://..."  OR  open "AppName"
  if (verb === "open" || verb === "launch") {
    const target = extractQuotedString(rest);
    if (!target) return null;
    const isExecutableOrLocalFile = /\.(?:exe|lnk|bat|cmd|msi|app|sh|ps1|txt|pdf|docx?|xlsx?)$/i.test(
      target
    );
    const isUrl =
      !isExecutableOrLocalFile &&
      (/^https?:\/\//i.test(target) ||
        /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?$/i.test(target));
    if (isUrl) {
      const url = /^https?:\/\//i.test(target) ? target : `https://${target}`;
      return {
        raw: cleaned,
        normalizedKey: `open_url:${url.toLowerCase()}`,
        action: { action: "open_url", url, label: `open ${target}` },
      };
    }
    return {
      raw: cleaned,
      normalizedKey: `launch:${target.toLowerCase()}`,
      action: { action: "launch", app: target, label: `open ${target}` },
    };
  }

  // 7. focus #N / @uN  OR  focus / minimize / maximize / restore ["Window"]
  if (verb === "focus") {
    const uiaFocus = rest.match(/^(?:#(\d+)|@u(\d+))\b/i);
    if (uiaFocus) {
      const num = uiaFocus[1] || uiaFocus[2];
      return {
        raw: cleaned,
        normalizedKey: `focus_el:#${num}`,
        action: { action: "focus_element", uia_ref: `@u${num}`, label: `focus #${num}` },
      };
    }
    const target = extractQuotedString(rest);
    if (!target) return null;
    return {
      raw: cleaned,
      normalizedKey: `focus:${target.toLowerCase()}`,
      action: { action: "focus", app: target, label: `focus ${target}` },
    };
  }
  if (verb === "minimize" || verb === "minimise" || verb === "maximize" || verb === "maximise" || verb === "restore") {
    const normVerb: "minimize" | "maximize" | "restore" =
      verb.startsWith("min") ? "minimize" : verb.startsWith("max") ? "maximize" : "restore";
    const target = rest ? extractQuotedString(rest) || undefined : undefined;
    return {
      raw: cleaned,
      normalizedKey: `${normVerb}:${(target || "active").toLowerCase()}`,
      action: { action: normVerb, app: target, label: target ? `${normVerb} ${target}` : `${normVerb} window` },
    };
  }

  // 8. wait MS ["label"]  (up to 10,000 ms, wakes early on DXGI screen change!)
  if (verb === "wait") {
    const m = rest.match(/^(\d+)(?:\s+"([^"]*)")?/);
    const ms = Math.max(250, Math.min(10000, Number(m?.[1]) || 2000));
    const label = m?.[2]?.trim() || `Waiting ${ms}ms for screen/turn`;
    return {
      raw: cleaned,
      normalizedKey: `wait:${ms}`,
      action: {
        action: "wait",
        wait_ms: ms,
        wait_for_change: true,
        label,
      },
    };
  }

  // 9. inspect X Y W H  (3 ms high-res DXGI zoom crop!)
  if (verb === "inspect" || verb === "zoom") {
    const m = rest.match(/^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)/);
    if (!m) return null;
    const x = clampNorm(Number(m[1]));
    const y = clampNorm(Number(m[2]));
    const w = Math.max(40, Math.min(1000 - x, Math.round(Number(m[3]))));
    const h = Math.max(40, Math.min(1000 - y, Math.round(Number(m[4]))));
    return {
      raw: cleaned,
      normalizedKey: `zoom:${y},${x},${y + h},${x + w}`,
      action: {
        action: "screenshot_zoom",
        box_2d: [y, x, y + h, x + w],
        label: `inspect (${x},${y} ${w}x${h})`,
      },
    };
  }

  // 10. done "summary"
  if (verb === "done") {
    const summary = extractQuotedString(rest) || "Done.";
    return {
      raw: cleaned,
      normalizedKey: "done",
      action: { action: "done", summary, label: summary },
    };
  }

  // 11. task add "..." | task activate N | task done N (Freefall-style sub-task checklist!)
  if (verb === "task") {
    const addMatch = rest.match(/^add\s+(.+)$/i);
    if (addMatch) {
      const title = extractQuotedString(addMatch[1]);
      if (!title) return null;
      return {
        raw: cleaned,
        normalizedKey: `task_add:${title.slice(0, 32).toLowerCase()}`,
        action: {
          action: "subtask",
          subtask_op: "add",
          text: title,
          label: title,
        },
      };
    }
    const idMatch = rest.match(/^(activate|done)\s+#?(\d+)$/i);
    if (idMatch) {
      const op = idMatch[1].toLowerCase() as "activate" | "done";
      const id = Number(idMatch[2]);
      return {
        raw: cleaned,
        normalizedKey: `task_${op}:${id}`,
        action: {
          action: "subtask",
          subtask_op: op,
          subtask_id: id,
          label: `task ${op} #${id}`,
        },
      };
    }
    return null;
  }

  // 12. note "plan or progress" -> general self-memory across 1,000 turns (zero per-task hacks!)
  if (verb === "note") {
    const noteText = extractQuotedString(rest);
    if (!noteText) return null;
    return {
      raw: cleaned,
      normalizedKey: `note:${noteText.slice(0, 32)}`,
      action: { action: "note", text: noteText, label: noteText },
    };
  }

  // 12. say "status" -> non-blocking status update (does NOT stop the loop!)
  if (verb === "say") {
    const msg = extractQuotedString(rest);
    if (!msg) return null;
    return {
      raw: cleaned,
      normalizedKey: `say:${msg.slice(0, 24)}`,
      action: { action: "wait", wait_ms: 300, wait_for_change: false, label: msg, reason: "status_say" },
    };
  }

  return null;
}

/**
 * Incremental line splitter for SSE text streams: yields each complete line the
 * exact millisecond `\n` arrives so Command #1 executes while Command #2 is still
 * being generated!
 */
export class StreamingCommandLineParser {
  private buffer = "";

  public feed(chunk: string): ParsedCommandLine[] {
    this.buffer += chunk;
    const out: ParsedCommandLine[] = [];
    let nl = this.buffer.indexOf("\n");
    while (nl !== -1) {
      const raw = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      const parsed = parseStreamCommandLine(raw);
      if (parsed) out.push(parsed);
      nl = this.buffer.indexOf("\n");
    }
    return out;
  }

  /** Flushes the final line ONLY when the stream finished cleanly (never on truncation!). */
  public flush(truncated = false): ParsedCommandLine[] {
    if (truncated || !this.buffer.trim()) {
      this.buffer = "";
      return [];
    }
    const parsed = parseStreamCommandLine(this.buffer);
    this.buffer = "";
    return parsed ? [parsed] : [];
  }
}
