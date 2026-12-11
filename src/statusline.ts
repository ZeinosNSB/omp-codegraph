// Rendering for the footer status segment.

import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import type { StatusBarMode } from "./config.ts";
import { pendingTotal, type IndexStatus } from "./status.ts";

export type StatusFault = "binary" | "unindexed" | "version";

export interface StatusState {
  /** Index facts, absent when the status probe failed. */
  index?: IndexStatus;
  /** Faults surfaced by `errors-only` and above. */
  faults: StatusFault[];
}

const NERD_GLYPH = "\u{f0e8}";

/** `1234` → `1.2k`, `12345` → `12k`, `1234567` → `1.2m`. */
export function humanCount(value: number): string {
  if (value < 1000) return String(value);
  if (value < 10_000) return `${(value / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (value < 1_000_000) return `${Math.round(value / 1000)}k`;
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}

/** `just now`, `5m ago`, `3h ago`, `2d ago`; `undefined` without a timestamp. */
export function humanAge(iso: string | null, now = Date.now()): string | undefined {
  if (!iso) return undefined;
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return undefined;
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/** The worst condition the state currently has, as a segment. */
function faultSegment(state: StatusState, prefix: string): string | undefined {
  const { index, faults } = state;
  if (faults.includes("binary")) return `${prefix}: bin?`;
  if (faults.includes("version")) return `${prefix}: v?`;
  if (faults.includes("unindexed")) return `${prefix}: no index`;
  if (!index) return `${prefix}: ?`;
  if (!index.initialized) return `${prefix}: no index`;
  if (index.rebuildInProgress || index.indexState === "indexing") return `${prefix}: indexing`;
  if (index.indexState === "failed" || index.indexState === "partial") return `${prefix}: ${index.indexState}`;
  return undefined;
}

/** Tone a segment is drawn in; folded to a theme colour by `paintStatus`. */
export type StatusTone = "ok" | "stale" | "warn" | "error";

export interface StatusRender {
  /** Plain text, no escapes: what the status bar segment shows. */
  text: string;
  tone: StatusTone;
}

/**
 * Classifies and renders one segment. `off` and a healthy `errors-only` return
 * `undefined`; everything else carries a tone so the hook row can colour it.
 */
export function renderStatus(mode: StatusBarMode, state: StatusState, prefix: string): StatusRender | undefined {
  if (mode === "off") return undefined;
  const failure = faultSegment(state, prefix);
  if (mode === "errors-only") return failure ? { text: failure, tone: faultTone(state) } : undefined;
  if (failure) return { text: failure, tone: faultTone(state) };
  const index = state.index;
  if (!index) return { text: `${prefix}: ?`, tone: "warn" };

  const pending = pendingTotal(index);
  if (mode === "compact") {
    return pending > 0
      ? { text: `${prefix}: stale`, tone: "stale" }
      : { text: `${prefix} ${humanCount(index.nodeCount)}`, tone: "ok" };
  }

  const parts = [`${prefix} ${humanCount(index.nodeCount)} sym`, `${humanCount(index.fileCount)} files`];
  const age = humanAge(index.lastIndexed);
  if (pending > 0) parts.push(`${pending} pending`);
  else if (age) parts.push(age);
  if (index.worktreeMismatch) parts.push("worktree");
  if (index.filesNeedingReindex > 0) parts.push(`${index.filesNeedingReindex} reindex`);
  const degraded = index.worktreeMismatch !== null || index.filesNeedingReindex > 0;
  return { text: parts.join(" · "), tone: pending > 0 ? "stale" : degraded ? "warn" : "ok" };
}

function faultTone(state: StatusState): StatusTone {
  const { faults, index } = state;
  if (faults.includes("binary") || faults.includes("version")) return "error";
  if (index && (index.indexState === "failed" || index.indexState === "partial")) return "error";
  return "warn";
}

/**
 * Colours a rendered segment for the hook row, which is the only channel that
 * keeps SGR (the `status` bar segment is drawn from plain spans and strips it).
 * Falls back to the plain text whenever the theme runtime is unavailable.
 */
export function paintStatus(rendered: StatusRender): string {
  const colour = { ok: "accent", stale: "warning", warn: "warning", error: "error" }[rendered.tone];
  try {
    return currentTheme().fg(colour, rendered.text);
  } catch {
    return rendered.text;
  }
}

/**
 * Glyph for the current theme. The theme runtime can be unavailable during
 * early startup or in a headless host, which is not an error.
 */
export function statusGlyph(): string {
  try {
    return currentTheme().symbols.preset === "nerd" ? NERD_GLYPH : "cg";
  } catch {
    return "cg";
  }
}
