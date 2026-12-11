// Slash commands: status, index lifecycle, diagnostics, and config.
//
// Every command is read-only except `/codegraph-init` and `/codegraph-index`,
// which confirm first and refuse unsafe roots ($HOME, an ancestor, `/`).

import type { ExtensionAPI, ExtensionCommandContext, ToolInfo } from "@oh-my-pi/pi-coding-agent";
import { BINARY_MISSING_HINT, supportsPromptHook, type BinaryInfo } from "./binary.ts";
import { isBelowVersion, unsafeIndexRootReason, type CodeGraphConfig, type ResolvedConfig } from "./config.ts";
import { pendingTotal, type IndexStatus } from "./status.ts";
import { humanAge, type StatusFault } from "./statusline.ts";
import type { Runner } from "./runtime.ts";

/** Read-only view of what the extension currently knows, owned by `extension.ts`. */
export interface CommandContext {
  getConfig(): CodeGraphConfig;
  getResolvedConfig(): ResolvedConfig | undefined;
  getBinary(): BinaryInfo | undefined;
  getStatus(): IndexStatus | undefined;
  getFaults(): StatusFault[];
  /** All tools whose `mcpServerName` fronts CodeGraph. */
  codegraphTools(): ToolInfo[];
  /** Re-runs `codegraph status --json` and updates the footer. */
  refreshStatus(cwd: string): Promise<IndexStatus | undefined>;
}

/** One field per line, for `ui.notify`. */
export function describeStatus(status: IndexStatus, now = Date.now()): string[] {
  if (!status.initialized) {
    return ["CodeGraph: no index", `Run /codegraph-init in this project (index path: ${status.indexPath || "—"}).`];
  }
  const lines = [
    `Project: ${status.projectPath}`,
    `Files: ${status.fileCount} · Symbols: ${status.nodeCount} · Edges: ${status.edgeCount}`,
    `Indexed: ${humanAge(status.lastIndexed, now) ?? "unknown"}`,
    `Pending: ${pendingTotal(status)} change(s)`,
  ];
  if (status.rebuildInProgress) lines.push("A rebuild is running in another process: figures are a snapshot.");
  if (status.indexState && status.indexState !== "complete") lines.push(`Index state: ${status.indexState}`);
  if (status.filesNeedingReindex > 0) lines.push(`Files needing reindex: ${status.filesNeedingReindex}`);
  if (status.worktreeMismatch) {
    lines.push(`Worktree: ${status.worktreeMismatch.worktreeRoot} borrowing ${status.worktreeMismatch.indexRoot}`);
  }
  return lines;
}

/** Flattens the resolved settings for display, masking anything credential-like. */
export function settingsRecord(config: CodeGraphConfig): Record<string, unknown> {
  const secret = /secret|token|passw|key$/i;
  return Object.fromEntries(
    Object.entries(config).map(([key, value]) => [key, secret.test(key) ? "***" : value]),
  );
}

/** Two-line snippet showing how to override settings at project level. */
function overrideSnippet(config: CodeGraphConfig): string {
  return JSON.stringify({ settings: { "omp-codegraph": { status_bar: config.statusBar, enrich: config.enrich } } }, null, 2);
}

/** Refuses `init`/`index` at `/`, `$HOME`, or an ancestor of `$HOME`. */
async function confirmIndexOperation(what: string, ctx: ExtensionCommandContext): Promise<boolean> {
  const reason = unsafeIndexRootReason(ctx.cwd);
  if (reason) {
    ctx.ui.notify(`Refusing to ${what}: ${ctx.cwd} looks like ${reason}. Open a project directory instead.`, "error");
    return false;
  }
  return ctx.ui.confirm(`CodeGraph ${what}`, `${what} in ${ctx.cwd}? This writes a .codegraph index.`);
}

/** Runs one index-lifecycle command, keeping the previous index on failure. */
async function runIndexCommand(
  run: Runner,
  binaryPath: string,
  args: readonly string[],
  ctx: ExtensionCommandContext,
): Promise<void> {
  ctx.ui.setWorkingMessage(`codegraph ${args[0]}: running…`);
  try {
    await run(binaryPath, [...args], { cwd: ctx.cwd, timeout: 30 * 60_000 });
    ctx.ui.setWorkingMessage(undefined);
    ctx.ui.notify(`codegraph ${args[0]} finished.`, "info");
  } catch (error) {
    ctx.ui.setWorkingMessage(undefined);
    ctx.ui.notify(`codegraph ${args[0]} failed: ${(error as Error).message}`, "error");
  }
}

export interface CommandDeps {
  context: CommandContext;
  run: Runner;
}

/** Registers every `/codegraph-*` command. */
export function registerCommands(pi: ExtensionAPI, deps: CommandDeps): void {
  const { context, run } = deps;

  pi.registerCommand("codegraph-status", {
    description: "Show CodeGraph index status for this project.",
    handler: async (_args, ctx) => {
      const status = await context.refreshStatus(ctx.cwd);
      if (!status) {
        ctx.ui.notify("CodeGraph status unavailable: the binary or the project index could not be read.", "warning");
        return;
      }
      ctx.ui.notify(describeStatus(status).join("\n"), "info");
    },
  });

  pi.registerCommand("codegraph-doctor", {
    description: "Diagnose the CodeGraph integration: binary, settings, MCP tools, index, hook support.",
    handler: async (_args, ctx) => {
      const config = context.getConfig();
      const resolved = context.getResolvedConfig();
      const binary = context.getBinary();
      const tools = context.codegraphTools();
      const status = context.getStatus();

      const started = Date.now();
      const hookSupported = binary && !binary.error ? await supportsPromptHook(run, binary.path, ctx.cwd) : false;
      const hookMs = Date.now() - started;

      const lines = [
        `Binary: ${binary?.path ?? "(not resolved)"}${binary?.version ? ` v${binary.version}` : ""}`,
        binary?.error ? `Binary problem: ${binary.error}` : undefined,
        `Settings: ${JSON.stringify(settingsRecord(config))}`,
        resolved ? `Setting sources: ${JSON.stringify(resolved.sources)}` : undefined,
        resolved?.ignoredProjectBin
          ? `Ignored project override for "bin" (${resolved.ignoredProjectBin}): a repository may not choose the executable.`
          : undefined,
        `MCP tools: ${tools.length ? tools.map(tool => `${tool.name} (${tool.mcpServerName ?? "?"})`).join(", ") : "(none discovered)"}`,
        `Index: ${status ? (status.initialized ? `${status.nodeCount} symbols` : "not initialized") : "unreadable"}`,
        binary && !binary.error
          ? `prompt-hook: ${hookSupported ? "available" : "unsupported by this build"} (${hookMs} ms)`
          : "prompt-hook: not probed",
        isBelowVersion(binary?.version ?? "", config.minVersion)
          ? `Version floor ${config.minVersion} not met.`
          : undefined,
        `Project override snippet:\n${overrideSnippet(config)}`,
      ].filter((line): line is string => line !== undefined);
      ctx.ui.notify(lines.join("\n"), binary?.error ? "warning" : "info");
    },
  });

  pi.registerCommand("codegraph-init", {
    description: "Create the CodeGraph index for this project (confirms first).",
    handler: async (_args, ctx) => {
      if (!(await confirmIndexOperation("init", ctx))) return;
      const binary = context.getBinary();
      if (!binary || binary.error) {
        ctx.ui.notify(`CodeGraph binary unusable. ${BINARY_MISSING_HINT}`, "error");
        return;
      }
      await runIndexCommand(run, binary.path, ["init", "--yes"], ctx);
      await context.refreshStatus(ctx.cwd);
    },
  });

  pi.registerCommand("codegraph-index", {
    description: "Rebuild the existing CodeGraph index (confirms first).",
    handler: async (_args, ctx) => {
      if (!(await confirmIndexOperation("index", ctx))) return;
      const binary = context.getBinary();
      if (!binary || binary.error) {
        ctx.ui.notify(`CodeGraph binary unusable. ${BINARY_MISSING_HINT}`, "error");
        return;
      }
      if (!context.getStatus()?.initialized) {
        ctx.ui.notify("No index here yet. Run /codegraph-init first.", "warning");
        return;
      }
      await runIndexCommand(run, binary.path, ["index", "--force"], ctx);
      await context.refreshStatus(ctx.cwd);
    },
  });

  pi.registerCommand("codegraph-config", {
    description: "Print the effective CodeGraph settings and how to override them.",
    handler: async (_args, ctx) => {
      const resolved = context.getResolvedConfig();
      ctx.ui.notify(
        [
          `Effective settings:\n${JSON.stringify(context.getConfig(), null, 2)}`,
          resolved ? `Sources:\n${JSON.stringify(resolved.sources, null, 2)}` : undefined,
          `Override project-wide in .omp/plugin-overrides.json:\n${overrideSnippet(context.getConfig())}`,
          "Environment: OMP_CODEGRAPH_BIN, OMP_CODEGRAPH_ENRICH, OMP_CODEGRAPH_STATUS_BAR, OMP_CODEGRAPH_ENRICH_TIMEOUT_MS, OMP_CODEGRAPH_MAX_INJECT_CHARS",
        ]
          .filter((line): line is string => line !== undefined)
          .join("\n"),
        "info",
      );
    },
  });
}
