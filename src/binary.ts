// Binary resolution and capability probing.

import { accessSync, constants, statSync } from "node:fs";
import { extname, posix, win32 } from "node:path";
import type { Runner } from "./runtime.ts";

/**
 * Resolves `bin` directly or through PATH, or returns `undefined`.
 *
 * On Windows the search walks `PATHEXT` (npm places an unspawnable shell script
 * beside its `.cmd` shim, so a bare name is only tried when it already carries
 * an extension).
 */
export function resolveExecutable(
  bin: string,
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const windows = platform === "win32";
  const exts = windows ? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean) : [];
  if (!windows || extname(bin) !== "") exts.unshift("");
  const rawPath = windows ? (env.PATH ?? env.Path ?? "") : (env.PATH ?? "");
  const joinPath = windows ? win32.join : posix.join;
  const candidates = /[\\/]/.test(bin)
    ? [bin]
    : rawPath
        .split(windows ? win32.delimiter : posix.delimiter)
        .map(dir => (windows ? dir.replace(/^"|"$/g, "") : dir))
        .filter(Boolean)
        .map(dir => joinPath(dir, bin));
  for (const candidate of candidates) {
    for (const ext of exts) {
      try {
        accessSync(candidate + ext, windows ? constants.F_OK : constants.X_OK);
        if (statSync(candidate + ext).isFile()) return candidate + ext;
      } catch {
        // not this candidate
      }
    }
  }
  return undefined;
}

/** First line of `codegraph --version`, e.g. `1.6.7`; `undefined` when unusable. */
export function parseVersionOutput(stdout: string): string | undefined {
  const first = stdout.split("\n", 1)[0]?.trim();
  return first && /\d/.test(first) ? first : undefined;
}

export interface BinaryInfo {
  /** Path that was resolved (or the unresolved `bin` when `error` is set). */
  path: string;
  /** Version string reported by the CLI. */
  version?: string;
  /** Why the binary is unusable; absent when it resolved. */
  error?: string;
}

/** Hint shown when the binary cannot be found. */
export const BINARY_MISSING_HINT =
  "Install it with `npm i -g @colbymchenry/codegraph`, or point OMP_CODEGRAPH_BIN / the global `bin` setting at it.";

/** Resolves the binary and reads its version through `run`. Never throws. */
export async function probeBinary(
  bin: string,
  run: Runner,
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<BinaryInfo> {
  const resolved = resolveExecutable(bin, env, platform);
  if (!resolved) return { path: bin, error: `\`${bin}\` was not found on PATH. ${BINARY_MISSING_HINT}` };
  try {
    const version = parseVersionOutput(await run(resolved, ["--version"], { timeout: 3000 }));
    return version ? { path: resolved, version } : { path: resolved, error: "`--version` printed nothing usable." };
  } catch (error) {
    return { path: resolved, error: `\`--version\` failed: ${(error as Error).message}` };
  }
}

/**
 * Probes whether this build still ships the hidden `prompt-hook` contract.
 *
 * Upstream keeps the command out of `--help`, so the probe runs it once with an
 * empty payload, which is documented to exit 0 silently. Only an "unknown
 * command" style failure means the contract is gone; every other failure (no
 * index, timeout) is upstream's own documented no-op path.
 */
export async function supportsPromptHook(run: Runner, binaryPath: string, cwd: string): Promise<boolean> {
  try {
    await run(binaryPath, ["prompt-hook"], {
      input: JSON.stringify({ prompt: "", cwd }),
      timeout: 5000,
      cwd,
    });
    return true;
  } catch (error) {
    return !/unknown command|unknown option|not found|Invalid command/i.test((error as Error).message);
  }
}
