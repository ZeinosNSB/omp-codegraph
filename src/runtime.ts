// The process seam: everything this extension does to the outside world goes
// through `nodeRunner`, which is injectable so tests can double the CLI.

import { execFile as nodeExecFile } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type { ExecFileOptions } from "node:child_process";
import { win32 } from "node:path";

export interface RunFileOptions {
  /** Bytes written to the child's stdin, then closed. */
  input?: string;
  /** Hard upper bound; the child is killed when it elapses. */
  timeout?: number;
  /** stdout cap; the child is killed when exceeded. Default 1 MiB. */
  maxBuffer?: number;
  signal?: AbortSignal;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/** Resolves with the child's stdout; stderr rides on the rejection. */
export type Runner = (command: string, args: string[], options?: RunFileOptions) => Promise<string>;

const CMD_META_CHARS = /([()\][%!^"`<>&|;, *?])/g;

/** Quotes one argument for `cmd.exe /d /s /c`, where the whole line is one string. */
function cmdQuote(arg: string): string {
  const quoted = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
  return `"${quoted}"`.replace(CMD_META_CHARS, "^$1");
}

/**
 * Wraps a `.cmd`/`.bat` shim in `cmd.exe`. Node and Bun refuse to spawn batch
 * files directly on Windows, and npm installs `codegraph` as exactly that shim.
 */
function batchCommand(command: string, args: string[], comspec: string): { command: string; args: string[] } {
  if (/[\r\n]/.test(command) || args.some(arg => /[\r\n]/.test(arg))) {
    throw new Error("refusing to run a batch command containing a newline");
  }
  const line = [win32.normalize(command).replace(CMD_META_CHARS, "^$1"), ...args.map(cmdQuote)].join(" ");
  return { command: comspec, args: ["/d", "/s", "/c", `"${line}"`] };
}

/** Kills a batch shim's whole tree; otherwise `cmd.exe` exits and leaks the child. */
function killTree(pid: number | undefined): void {
  if (process.platform === "win32" && pid !== undefined) {
    nodeExecFile("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true }, () => {});
  }
}

/**
 * Real runner. Never detached, stdio never inherited: a chatty CLI must not
 * write into the TUI, and an abandoned child must not outlive the turn.
 */
export const nodeRunner: Runner = (command, args, options = {}) => {
  const { input, timeout, maxBuffer = 1 << 20, signal, cwd, env } = options;
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  if (signal?.aborted) {
    reject(new Error("aborted"));
    return promise;
  }

  const isBatchFile = process.platform === "win32" && /\.(cmd|bat)$/i.test(command);
  const invocation = isBatchFile
    ? batchCommand(command, args, process.env.ComSpec ?? process.env.COMSPEC ?? "cmd.exe")
    : { command, args };
  const execOptions: ExecFileOptions & { encoding: "utf8" } = {
    cwd,
    env,
    timeout,
    maxBuffer,
    signal,
    windowsHide: true,
    encoding: "utf8",
  };

  let child: ChildProcess;
  try {
    child = nodeExecFile(invocation.command, invocation.args, execOptions, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  } catch (error) {
    reject(error);
    return promise;
  }
  child.stdin?.on("error", () => {});
  child.stdin?.end(input ?? "");
  if (isBatchFile) signal?.addEventListener("abort", () => killTree(child.pid), { once: true });
  return promise;
};
