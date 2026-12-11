// The transcript card for one injected context payload.
//
// OMP draws a custom message only when `display` is true, and then asks the
// registered renderer for its rows. Collapsed, the card is one green line —
// enough to see that CodeGraph answered, with what, and how big. Expanded
// (Ctrl+O, the same key that unfolds tool output), it is the payload itself,
// which is what the model was given.
//
// This is presentation only: the model always receives `content`, whatever the
// card shows.

import type { ExtensionRender, ExtensionTheme } from "@oh-my-pi/pi-coding-agent";
import type { ContextDetails } from "./message.ts";

/** `Found 20 symbols across 2 files.` → counts; absent when upstream phrased it differently. */
export function parseSummary(payload: string): { symbols?: number; files?: number } {
  const match = /Found (\d+) symbols? across (\d+) files?/.exec(payload);
  if (!match) return {};
  return { symbols: Number(match[1]), files: Number(match[2]) };
}

/** `9140` → `9.1k`, so the collapsed line stays one line at any payload size. */
function compactCount(value: number): string {
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${(value / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}

/** The one-line headline: what was found, and how much text it cost. */
export function headline(details: ContextDetails): string {
  const parts: string[] = [];
  if (details.symbols !== undefined) parts.push(`${details.symbols} symbols`);
  if (details.files !== undefined) parts.push(`${details.files} files`);
  if (parts.length === 0) parts.push("structural context");
  parts.push(`${compactCount(details.chars)} chars`);
  return parts.join(" · ");
}

/**
 * Draws the card. `expanded` is OMP's transcript-wide fold state, so Ctrl+O
 * opens every card and tool block together.
 */
export function renderContextCard(
  message: { readonly content: unknown; readonly details?: unknown },
  options: { readonly expanded: boolean },
  theme: ExtensionTheme,
): ExtensionRender {
  const details = (message.details ?? {}) as Partial<ContextDetails>;
  const glyph = theme.symbols.icon("status.success") || "✔";
  const head = theme.fg("customMessageLabel", `${glyph} ${headline({ chars: 0, cwd: "", kind: "context", ...details })}`);
  if (!options.expanded) return [head];

  const body = typeof message.content === "string" ? message.content : "";
  const rows: string[] = [head];
  for (const line of body.split("\n")) rows.push(theme.fg("customMessageText", line));
  return rows;
}
