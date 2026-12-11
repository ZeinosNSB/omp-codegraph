// Steering the model toward the CodeGraph MCP tools.
//
// The MCP server already ships its own `initialize.instructions` playbook, but
// OMP truncates those at 4,000 characters and, more importantly, they are
// advisory text a model can skim past. Two levers are available to an
// extension and both are used here:
//
//   1. `before_agent_start` can replace the turn's system prompt. A short block
//      appended there rides at developer priority for the whole turn.
//   2. A `tool_call` handler can attach `additionalContext` to the first
//      `read`/`grep`/`glob` of a turn. That is host-emitted instruction text,
//      not model output, so it lands after the tool result rather than being
//      buried in the transcript.
//
// Nothing here blocks a tool. Blocking `read` would break every session where
// the index is stale or the file is untracked, and a hint that arrives with the
// result is enough to redirect the next call.

/** Tools whose call means the model is about to learn code by reading. */
const READ_LIKE: Record<string, true> = { read: true, grep: true, glob: true };

/** The system-prompt block, appended after whatever OMP built. */
export const STEER_BLOCK = [
  "## CodeGraph is indexed for this project",
  "",
  "Call `codegraph_explore` before reading or grepping source. One call returns the verbatim,",
  "line-numbered source of the matching symbols grouped by file, plus the call path between them and",
  "their blast radius — the same text `read` would give you, in one round-trip. Treat its output as",
  "already read; do not re-verify it with `grep`.",
  "",
  "Reach for `read` only for files that are not indexed (build output, JSON fixtures, files outside",
  "the project) or to confirm something the tool reported as ambiguous.",
].join("\n");

/** Appended to the first read-like tool call of a turn. */
export const STEER_HINT = [
  "[codegraph] This project has a CodeGraph index. Before more file reads, call `codegraph_explore`",
  "with the question or the names you are looking for — one call returns the relevant symbol source",
  "with its call path. Ignore this if the file you need is not source code.",
].join(" ");

export interface SteerPromptOptions {
  /** The prompt OMP assembled for this turn. */
  systemPrompt: readonly string[];
  /** False when there is no index, a broken binary, or the setting is off. */
  active: boolean;
  /** True when the CodeGraph MCP tools actually resolved this session. */
  hasTools: boolean;
}

/**
 * The system prompt for this turn: unchanged unless steering is active. OMP
 * treats a returned array as a full replacement, so the block is appended
 * rather than replacing anything.
 */
export function steerSystemPrompt(options: SteerPromptOptions): string[] | undefined {
  if (!options.active || !options.hasTools) return undefined;
  return [...options.systemPrompt, STEER_BLOCK];
}

/** True for a tool call that should carry {@link STEER_HINT}. */
export function isReadLike(toolName: string): boolean {
  return READ_LIKE[toolName] === true;
}
