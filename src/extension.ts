// `omp-codegraph` — CodeGraph for Oh My Pi.
//
// Three channels, in order of load-bearingness:
//   1. MCP tools, declaratively: the package ships `.mcp.json`, so OMP's MCP
//      discovery registers `codegraph serve --mcp` without a runtime write.
//   2. Structural enrichment, per prompt: `codegraph prompt-hook` on stdin,
//      its stdout injected as a hidden custom message.
//   3. Everything else, read-only: `codegraph status --json`.
//
// This module owns state and event wiring only.

import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import type {
  BeforeAgentStartEvent,
  BeforeAgentStartEventResult,
  ExtensionAPI,
  ExtensionContext,
  InputEvent,
  ToolCallEvent,
  ToolInfo,
} from "@oh-my-pi/pi-coding-agent";
import { probeBinary, type BinaryInfo } from "./binary.ts";
import { registerCommands, type CommandContext } from "./commands.ts";
import {
  isBelowVersion,
  readSettingsLayers,
  resolveConfig,
  type CodeGraphConfig,
  type ResolvedConfig,
} from "./config.ts";
import { runPromptHook, shouldSkipPrompt } from "./enrich.ts";
import { renderContextCard } from "./card.ts";
import { buildContextMessage, CONTEXT_CUSTOM_TYPE } from "./message.ts";
import { nodeRunner, type Runner } from "./runtime.ts";
import { isReadLike, STEER_HINT, steerSystemPrompt } from "./steer.ts";
import { readStatus, type IndexStatus } from "./status.ts";
import { paintStatus, renderStatus, statusGlyph, type StatusFault } from "./statusline.ts";

/** Footer key; also the label OMP shows in `/status`. */
const STATUS_KEY = "codegraph";
/** Cap on remembered injection keys. */
const INJECTION_MEMORY = 64;
/** Minimum gap between full `status --json` probes triggered by a db mtime change. */
const STALENESS_RECHECK_MS = 5 * 60_000;

interface ExtensionState {
  config: CodeGraphConfig;
  resolved: ResolvedConfig | undefined;
  binary: BinaryInfo | undefined;
  status: IndexStatus | undefined;
  faults: StatusFault[];
  /** Parked enrichment child started on `input`, awaited on `before_agent_start`. */
  pending: Promise<string> | undefined;
  /** Abort controllers for in-flight children, so a switch/shutdown can stop them. */
  children: Set<AbortController>;
  /** Session-scoped dedupe of injected payloads (OMP replays branches). */
  injected: Set<string>;
  injectedOrder: string[];
  /** `mtime:size` of the index database at the last full status read. */
  dbStamp: string | undefined;
  lastFullStatusAt: number;
  /** Tools resolved for this session, so steering never points at a missing tool. */
  hasTools: boolean;
  /** True once the current turn has been handed its read hint. */
  hintedThisTurn: boolean;
  /** One notice per session for each condition. */
  notified: Set<string>;
  glyph: string;
}

/**
 * True for a server that fronts CodeGraph. A linked plugin exposes it as
 * `codegraph`; the marketplace route namespaces it `omp-codegraph:codegraph`.
 * Never compare against a single hardcoded name: the route decides it.
 */
function isCodegraphServer(server: string): boolean {
  return server === STATUS_KEY || server.endsWith(`:${STATUS_KEY}`);
}

function harvestCodegraphTools(tools: readonly ToolInfo[]): ToolInfo[] {
  return tools.filter(tool => tool.mcpServerName !== undefined && isCodegraphServer(tool.mcpServerName));
}

/** True for a tool named `*explore` exposed by a different MCP server. */
function findCompetingServers(tools: readonly ToolInfo[]): string[] {
  const servers = new Set<string>();
  for (const tool of tools) {
    const server = tool.mcpServerName;
    if (!server || tool.mcpToolName !== "explore") continue;
    if (isCodegraphServer(server)) continue;
    servers.add(server);
  }
  return [...servers];
}

/** `mtime:size` for `<root>/.codegraph/codegraph.db`, or `undefined` when absent. */
function indexDbStamp(root: string | undefined): string | undefined {
  if (!root) return undefined;
  try {
    const info = statSync(join(root, ".codegraph", "codegraph.db"));
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    return undefined;
  }
}

function injectionKey(cwd: string, prompt: string, payload: string): string {
  return createHash("sha256").update(`${cwd}\u0000${prompt}\u0000${payload}`).digest("hex");
}

/** Records a fault only once per session, returning true the first time. */
function noticeOnce(state: ExtensionState, key: string, ctx: ExtensionContext, message: string, type: "info" | "warning"): void {
  if (state.notified.has(key)) return;
  state.notified.add(key);
  if (ctx.hasUI) ctx.ui.notify(message, type);
}

export default function ompCodegraph(pi: ExtensionAPI): void {
  const runner: Runner = nodeRunner;
  const state: ExtensionState = {
    config: resolveConfig({ env: {} }).config,
    resolved: undefined,
    binary: undefined,
    status: undefined,
    faults: [],
    pending: undefined,
    children: new Set(),
    injected: new Set(),
    injectedOrder: [],
    dbStamp: undefined,
    lastFullStatusAt: 0,
    hasTools: false,
    hintedThisTurn: false,
    notified: new Set(),
    glyph: "cg",
  };

  const isSubagent = (ctx: ExtensionContext): boolean => ctx.agent.kind === "sub";
  /** Last non-subagent context, so a command can repaint after it refreshed status. */
  let lastCtx: ExtensionContext | undefined;

  const repaint = (ctx: ExtensionContext): void => {
    if (isSubagent(ctx) || !ctx.hasUI) return;
    const rendered = renderStatus(state.config.statusBar, { index: state.status, faults: state.faults }, state.glyph);
    ctx.ui.setStatus(STATUS_KEY, rendered ? paintStatus(rendered) : undefined);
  };

  const refreshStatus = async (cwd: string): Promise<IndexStatus | undefined> => {
    const binary = state.binary;
    if (!binary || binary.error) {
      state.status = undefined;
      return undefined;
    }
    const status = await readStatus(runner, binary.path, cwd);
    state.status = status;
    state.dbStamp = indexDbStamp(status?.projectPath);
    state.lastFullStatusAt = Date.now();
    state.faults = state.faults.filter(fault => fault !== "unindexed");
    if (status && !status.initialized) state.faults.push("unindexed");
    return status;
  };

  const abortChildren = (): void => {
    for (const controller of state.children) controller.abort();
    state.children.clear();
    state.pending = undefined;
  };

  const startEnrichment = (prompt: string, cwd: string): Promise<string> => {
    const controller = new AbortController();
    state.children.add(controller);
    const timeout = setTimeout(() => controller.abort(), state.config.enrichTimeoutMs);
    const settled = runPromptHook(runner, state.binary?.path ?? state.config.bin, {
      prompt,
      cwd,
      timeout: state.config.enrichTimeoutMs,
      signal: controller.signal,
    })
      .catch(() => "")
      .finally(() => {
        clearTimeout(timeout);
        state.children.delete(controller);
      });
    return settled;
  };

  const commandContext: CommandContext = {
    getConfig: () => state.config,
    getResolvedConfig: () => state.resolved,
    getBinary: () => state.binary,
    getStatus: () => state.status,
    getFaults: () => state.faults,
    codegraphTools: () => harvestCodegraphTools(pi.getAllTools()),
    refreshStatus: async cwd => {
      const status = await refreshStatus(cwd);
      if (lastCtx) repaint(lastCtx);
      return status;
    },
  };
  registerCommands(pi, { context: commandContext, run: runner });

  // Display-only: the model reads `content` either way, so a rendering failure
  // costs nothing but the card.
  pi.registerMessageRenderer(CONTEXT_CUSTOM_TYPE, (message, options, theme) =>
    renderContextCard(message as { content: unknown; details?: unknown }, options, theme),
  );

  pi.on("session_start", async (_event, ctx) => {
    lastCtx = ctx;
    state.glyph = statusGlyph();
    const layers = await readSettingsLayers(ctx.cwd);
    state.resolved = resolveConfig({
      globalSettings: layers.global,
      projectSettings: layers.project,
    });
    state.config = state.resolved.config;

    state.binary = await probeBinary(state.config.bin, runner, process.env);
    state.faults = [];
    if (state.binary.error) {
      state.faults.push("binary");
      noticeOnce(
        state,
        "binary",
        ctx,
        `CodeGraph not usable: ${state.binary.error}`,
        "warning",
      );
      repaint(ctx);
      return;
    }
    if (state.config.minVersion && isBelowVersion(state.binary.version ?? "", state.config.minVersion)) {
      state.faults.push("version");
      noticeOnce(
        state,
        "version",
        ctx,
        `CodeGraph ${state.binary.version ?? "?"} is below the configured floor ${state.config.minVersion}; enrichment is off.`,
        "warning",
      );
    }

    const status = await refreshStatus(ctx.cwd);
    if (status && !status.initialized) {
      noticeOnce(state, "unindexed", ctx, "CodeGraph: no index for this project. Run /codegraph-init to build one.", "info");
    }

    const tools = pi.getAllTools();
    const competing = findCompetingServers(tools);
    if (competing.length > 0) {
      noticeOnce(
        state,
        "competing",
        ctx,
        `Another MCP server also exposes an \`explore\` tool (${competing.join(", ")}). Disable one to avoid duplicate tool calls.`,
        "warning",
      );
    }
    state.hasTools = harvestCodegraphTools(tools).length > 0;
    if (!state.hasTools) {
      noticeOnce(
        state,
        "no-tools",
        ctx,
        "CodeGraph MCP tools did not appear. Check /mcp, and note that a user-level `codegraph` entry in ~/.omp/agent/mcp.json takes precedence.",
        "warning",
      );
    }
    repaint(ctx);
    if (state.config.debug) pi.logger.debug("[codegraph] session_start", { status: status?.initialized ?? false });
  });

  pi.on("session_switch", async (_event, ctx) => {
    abortChildren();
    state.injected.clear();
    state.injectedOrder = [];
    state.notified.clear();
    state.hintedThisTurn = false;
    await refreshStatus(ctx.cwd);
    repaint(ctx);
  });

  pi.on("session_clear", async (_event, ctx) => {
    abortChildren();
    state.injected.clear();
    state.injectedOrder = [];
    repaint(ctx);
  });

  pi.on("session_compact", () => {
    // The branch is about to be rewritten; a parked child's payload would be
    // replayed against a different history.
    abortChildren();
  });

  pi.on("session_shutdown", () => {
    abortChildren();
  });

  pi.on("input", (event: InputEvent, ctx) => {
    state.pending = undefined;
    if (event.source === "extension") return;
    if (!state.config.enrich) return;
    if (!state.binary || state.binary.error) return;
    if (state.faults.includes("version")) return;
    if (shouldSkipPrompt(event.text)) return;
    // OMP awaits this handler before accepting the submission, so return at
    // once: the child runs while the turn is being prepared.
    state.pending = startEnrichment(event.text, ctx.cwd);
  });

  pi.on("before_agent_start", (event): BeforeAgentStartEventResult | void => {
    if (event.reason === "revive") return;
    const systemPrompt = steerSystemPrompt({
      systemPrompt: event.systemPrompt,
      active: state.config.steer && state.faults.length === 0 && state.status?.initialized === true,
      hasTools: state.hasTools,
    });
    if (state.config.debug) pi.logger.debug("[codegraph] steer prompt", { active: systemPrompt !== undefined, blocks: systemPrompt?.length ?? 0 });
    return systemPrompt ? { systemPrompt } : undefined;
  });

  pi.on("before_agent_start", async (event: BeforeAgentStartEvent, ctx): Promise<BeforeAgentStartEventResult | void> => {
    if (event.reason === "revive") return;
    if (!state.config.enrich) return;
    if (!state.binary || state.binary.error || state.faults.includes("version")) return;
    if (shouldSkipPrompt(event.prompt)) return;

    const parked = state.pending;
    state.pending = undefined;
    let payload = parked ? await parked : "";
    if (!payload.trim()) payload = await startEnrichment(event.prompt, ctx.cwd).catch(() => "");
    if (!payload.trim()) return;

    const key = injectionKey(ctx.cwd, event.prompt, payload);
    if (state.injected.has(key)) {
      if (state.config.debug) pi.logger.debug("[codegraph] suppressed duplicate injection");
      return;
    }
    state.injected.add(key);
    state.injectedOrder.push(key);
    if (state.injectedOrder.length > INJECTION_MEMORY) {
      const evicted = state.injectedOrder.shift();
      if (evicted !== undefined) state.injected.delete(evicted);
    }

    const message = buildContextMessage(payload, {
      cwd: ctx.cwd,
      maxChars: state.config.maxInjectChars,
      card: state.config.card,
    });
    if (!message) return;
    if (state.config.debug) pi.logger.debug("[codegraph] injected", { chars: message.content.length });
    return { message };
  });

  pi.on("turn_start", () => {
    state.hintedThisTurn = false;
  });

  pi.on("turn_end", (_event, ctx) => {
    if (isSubagent(ctx)) return;
    const stamp = indexDbStamp(state.status?.projectPath);
    if (stamp === undefined || stamp === state.dbStamp) return;
    if (Date.now() - state.lastFullStatusAt < STALENESS_RECHECK_MS) return;
    void refreshStatus(ctx.cwd).then(() => repaint(ctx));
  });

  // The steer hint: attached to the first read-like call of a turn, once the
  // model has shown it is about to learn code by reading. Not a block — the
  // call still runs, and the hint rides after its result at host priority.
  pi.on("tool_call", (event: ToolCallEvent) => {
    if (!state.config.steer || state.hintedThisTurn) return;
    if (!state.hasTools || state.faults.length > 0) return;
    if (state.status?.initialized !== true) return;
    if (!isReadLike(event.toolName)) return;
    state.hintedThisTurn = true;
    if (state.config.debug) pi.logger.debug("[codegraph] steer hint", { tool: event.toolName });
    return { additionalContext: STEER_HINT };
  });

  pi.on("mcp_notification", (event, ctx) => {
    if (!isCodegraphServer(event.server)) return;
    if (event.method !== "notifications/tools/list_changed") return;
    if (state.config.debug) pi.logger.debug("[codegraph] tool list changed", { server: event.server });
    repaint(ctx);
  });
}
