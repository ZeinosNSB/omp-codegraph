// Prompt enrichment: spawn `codegraph prompt-hook`, hand it `{prompt, cwd}` on
// stdin, take its stdout verbatim.
//
// Upstream's contract (`src/bin/codegraph.ts` in @colbymchenry/codegraph): every
// failure path exits 0 with no output, and output is the single
// `<codegraph_context …>…</codegraph_context>` envelope. So a non-zero exit is a
// genuine fault, an empty stdout is a normal "this prompt is not structural".

import type { Runner } from "./runtime.ts";

export interface PromptHookOptions {
  prompt: string;
  cwd: string;
  /** Hard upper bound for the child, in milliseconds. */
  timeout: number;
  signal?: AbortSignal;
}

/** The hook's own hard cap upstream; anything larger is not ours to accept. */
export const UPSTREAM_INJECTION_CAP = 9000;

/** Trimmed hook output, or `""`; never throws and never exceeds `cap`. */
export function clipInjection(text: string, cap: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= cap) return trimmed;
  const note = "\n…(truncated; call the CodeGraph explore tool for the rest)";
  return `${trimmed.slice(0, Math.max(0, cap - note.length))}${note}`;
}

/**
 * Runs the hook once. Returns its stdout, `""` when upstream declined, and
 * throws only on a real fault (missing binary, timeout, non-zero exit).
 */
export async function runPromptHook(run: Runner, binaryPath: string, options: PromptHookOptions): Promise<string> {
  const stdout = await run(binaryPath, ["prompt-hook"], {
    input: JSON.stringify({ prompt: options.prompt, cwd: options.cwd }),
    cwd: options.cwd,
    timeout: options.timeout,
    signal: options.signal,
    maxBuffer: 1 << 20,
  });
  return stdout;
}

/**
 * True when a prompt must not be enriched at all:
 * shell/python prefixes (`!`, `$`), slash commands and skills (`/`), and empties.
 */
export function shouldSkipPrompt(text: string): boolean {
  const trimmed = text.trimStart();
  return trimmed === "" || trimmed.startsWith("!") || trimmed.startsWith("$") || trimmed.startsWith("/");
}
