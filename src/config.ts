// Configuration resolution for `omp-codegraph`.
//
// Precedence (highest first), the same shape OMP's own plugin settings use:
//   1. Environment (`OMP_CODEGRAPH_*`)
//   2. Project overrides (`.omp/plugin-overrides.json#settings["omp-codegraph"]`)
//   3. Global plugin settings (`<pluginsDir>/omp-plugins.lock.json#settings["omp-codegraph"]`)
//   4. Schema defaults
//
// Security invariant: `bin` is only ever taken from the environment or the
// global layer. A checked-out repository must never be able to choose the
// executable this extension spawns, so a project override for `bin` is ignored
// (and `/codegraph-doctor` reports that it was seen and dropped).
//
// `resolveConfig` is pure; the settings layers are read once per session in
// `readSettingsLayers` through OMP's own loader.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getPluginSettings } from "@oh-my-pi/pi-coding-agent/extensibility/plugins";
import { getPluginsLockfile } from "@oh-my-pi/pi-utils";

export const PLUGIN_NAME = "omp-codegraph";

/** Footer status verbosity. */
export type StatusBarMode = "compact" | "full" | "errors-only" | "off";

export interface CodeGraphConfig {
  /** Executable name or path used for every spawn. */
  bin: string;
  /** Whether `input`/`before_agent_start` inject structural context. */
  enrich: boolean;
  /**
   * Whether the turn is steered toward `codegraph_explore` before the model
   * reads files: a one-block system-prompt directive while the index exists,
   * plus a hint attached to the first `read`/`grep`/`glob` of a turn.
   */
  steer: boolean;
  /** Upper bound on one `prompt-hook` child, in milliseconds. */
  enrichTimeoutMs: number;
  /** Truncation cap applied to hook output before injection. */
  maxInjectChars: number;
  /**
   * Whether the injected payload also draws a transcript card (one line
   * collapsed, the payload on Ctrl+O). Purely visual: the model receives the
   * payload either way.
   */
  card: boolean;
  statusBar: StatusBarMode;
  /** Optional CodeGraph version floor; empty means no floor. */
  minVersion: string;
  debug: boolean;
}

export const DEFAULT_CONFIG: CodeGraphConfig = {
  bin: "codegraph",
  enrich: true,
  steer: true,
  enrichTimeoutMs: 4000,
  maxInjectChars: 9000,
  card: true,
  statusBar: "compact",
  minVersion: "",
  debug: false,
};

/** Where a resolved setting came from; `/codegraph-doctor` prints this. */
export type SettingSource = "env" | "project" | "global" | "default";

export interface ResolvedConfig {
  config: CodeGraphConfig;
  sources: Record<keyof CodeGraphConfig, SettingSource>;
  /** Present when a project override tried to set `bin`; the value was ignored. */
  ignoredProjectBin?: string;
}

export interface SettingsLayers {
  /** Global layer: `omp-plugins.lock.json#settings["omp-codegraph"]`. */
  global: Record<string, unknown>;
  /** Project layer: `.omp/plugin-overrides.json#settings["omp-codegraph"]`. */
  project: Record<string, unknown>;
  /** Path of the global lock file, for `/codegraph-doctor`. */
  lockPath: string;
}

export interface ResolveConfigOptions {
  env?: Record<string, string | undefined>;
  globalSettings?: Record<string, unknown>;
  projectSettings?: Record<string, unknown>;
}

const STATUS_MODES: readonly StatusBarMode[] = ["compact", "full", "errors-only", "off"];

const LIMITS = {
  enrichTimeoutMs: { min: 250, max: 30_000 },
  maxInjectChars: { min: 500, max: 20_000 },
} as const;

/** Accepts standard shell boolean spellings; anything else is `undefined`. */
export function parseBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  switch ((typeof value === "string" ? value : "").trim().toLowerCase()) {
    case "1":
    case "true":
    case "yes":
    case "on":
      return true;
    case "0":
    case "false":
    case "no":
    case "off":
      return false;
    default:
      return undefined;
  }
}

/** Parses a footer mode, or `undefined` so lower layers can supply one. */
export function parseStatusBar(value: unknown): StatusBarMode | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  return (STATUS_MODES as readonly string[]).includes(normalized) ? (normalized as StatusBarMode) : undefined;
}

function parseNumber(value: unknown, limits: { min: number; max: number }): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(limits.max, Math.max(limits.min, Math.floor(value)));
}

/** Trimmed non-empty string, or `undefined` so lower layers can supply one. */
function parseString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** Reads an `OMP_CODEGRAPH_*` number, or `undefined` when unset or malformed. */
function fromEnvNumber(env: Record<string, string | undefined>, key: string): number | undefined {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Resolves the effective configuration. Pure: no disk access, so the extension
 * and its tests share one code path.
 */
export function resolveConfig(options: ResolveConfigOptions = {}): ResolvedConfig {
  const env = options.env ?? process.env;
  const globalSettings = options.globalSettings ?? {};
  const projectSettings = options.projectSettings ?? {};
  const merged = { ...globalSettings, ...projectSettings };
  const config: CodeGraphConfig = { ...DEFAULT_CONFIG };
  const sources = Object.fromEntries(
    (Object.keys(DEFAULT_CONFIG) as (keyof CodeGraphConfig)[]).map(key => [key, "default" as SettingSource]),
  ) as Record<keyof CodeGraphConfig, SettingSource>;

  // `bin`: environment and the global layer only; the project layer is not consulted.
  const envBin = parseString(env.OMP_CODEGRAPH_BIN);
  const globalBin = parseString(globalSettings.bin);
  if (envBin !== undefined) {
    config.bin = envBin;
    sources.bin = "env";
  } else if (globalBin !== undefined) {
    config.bin = globalBin;
    sources.bin = "global";
  }

  const apply = <T>(
    key: keyof CodeGraphConfig,
    settingsKey: string,
    envValue: T | undefined,
    mergedValue: T | undefined,
    assign: (value: T) => void,
  ): void => {
    if (envValue !== undefined) {
      assign(envValue);
      sources[key] = "env";
      return;
    }
    if (mergedValue === undefined) return;
    assign(mergedValue);
    sources[key] = projectSettings[settingsKey] !== undefined ? "project" : "global";
  };

  apply("enrich", "enrich", parseBoolean(env.OMP_CODEGRAPH_ENRICH), parseBoolean(merged.enrich), value => {
    config.enrich = value;
  });
  apply("steer", "steer", parseBoolean(env.OMP_CODEGRAPH_STEER), parseBoolean(merged.steer), value => {
    config.steer = value;
  });
  apply(
    "enrichTimeoutMs",
    "enrich_timeout_ms",
    parseNumber(fromEnvNumber(env, "OMP_CODEGRAPH_ENRICH_TIMEOUT_MS"), LIMITS.enrichTimeoutMs),
    parseNumber(merged.enrich_timeout_ms, LIMITS.enrichTimeoutMs),
    value => {
      config.enrichTimeoutMs = value;
    },
  );
  apply(
    "maxInjectChars",
    "max_inject_chars",
    parseNumber(fromEnvNumber(env, "OMP_CODEGRAPH_MAX_INJECT_CHARS"), LIMITS.maxInjectChars),
    parseNumber(merged.max_inject_chars, LIMITS.maxInjectChars),
    value => {
      config.maxInjectChars = value;
    },
  );
  apply("card", "card", parseBoolean(env.OMP_CODEGRAPH_CARD), parseBoolean(merged.card), value => {
    config.card = value;
  });
  apply(
    "statusBar",
    "status_bar",
    parseStatusBar(env.OMP_CODEGRAPH_STATUS_BAR),
    parseStatusBar(merged.status_bar),
    value => {
      config.statusBar = value;
    },
  );
  apply(
    "minVersion",
    "min_version",
    parseString(env.OMP_CODEGRAPH_MIN_VERSION),
    parseString(merged.min_version),
    value => {
      config.minVersion = value;
    },
  );
  apply("debug", "debug", parseBoolean(env.OMP_CODEGRAPH_DEBUG), parseBoolean(merged.debug), value => {
    config.debug = value;
  });

  const resolvedConfig: ResolvedConfig = { config, sources };
  const ignoredProjectBin = parseString(projectSettings.bin);
  if (ignoredProjectBin !== undefined) resolvedConfig.ignoredProjectBin = ignoredProjectBin;
  return resolvedConfig;
}

/** The `settings[pluginName]` record of a parsed JSON document, or `{}`. */
export function settingsFromDocument(document: unknown, pluginName = PLUGIN_NAME): Record<string, unknown> {
  if (document === null || typeof document !== "object" || Array.isArray(document)) return {};
  const settings = (document as Record<string, unknown>).settings;
  if (settings === null || typeof settings !== "object" || Array.isArray(settings)) return {};
  const entry = (settings as Record<string, unknown>)[pluginName];
  return entry !== null && typeof entry === "object" && !Array.isArray(entry)
    ? (entry as Record<string, unknown>)
    : {};
}

/** Project-level record only: `.omp/plugin-overrides.json`, then `.pi/`. */
export function readProjectSettings(cwd: string, pluginName = PLUGIN_NAME): Record<string, unknown> {
  for (const dir of [".omp", ".pi"]) {
    let raw: string;
    try {
      raw = readFileSync(join(resolve(cwd), dir, "plugin-overrides.json"), "utf8");
    } catch {
      continue;
    }
    try {
      const settings = settingsFromDocument(JSON.parse(raw), pluginName);
      if (Object.keys(settings).length > 0) return settings;
    } catch {
      // malformed project overrides are OMP's to report, not ours
    }
  }
  return {};
}

/**
 * Reads both settings layers once. The merged record is what OMP itself uses;
 * the project record is read separately only to spot an ignored `bin`.
 */
export async function readSettingsLayers(cwd: string): Promise<SettingsLayers> {
  const merged = await getPluginSettings(PLUGIN_NAME, cwd);
  const project = readProjectSettings(cwd);
  const global: Record<string, unknown> = { ...merged };
  for (const key of Object.keys(project)) {
    if (key in merged) delete global[key];
  }
  return { global, project, lockPath: getPluginsLockfile() };
}

/** True when `path` resolves to `/`, `$HOME`, or an ancestor of `$HOME`. */
export function unsafeIndexRootReason(
  path: string,
  home = process.env.HOME ?? process.env.USERPROFILE ?? "",
): string | null {
  const resolved = resolve(path);
  if (resolved === resolve("/")) return "the filesystem root";
  if (!home) return null;
  const normalizedHome = resolve(home);
  if (resolved === normalizedHome) return "your home directory";
  if (normalizedHome.startsWith(resolved.endsWith("/") ? resolved : `${resolved}/`)) {
    return "a parent of your home directory";
  }
  return null;
}

/** Parses a `1.2.3` version into comparable parts; `undefined` when it is not one. */
export function parseVersion(value: string): number[] | undefined {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(value.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

/** True when `actual` is below `floor`. Unparseable values never fail the floor. */
export function isBelowVersion(actual: string, floor: string): boolean {
  const a = parseVersion(actual);
  const f = parseVersion(floor);
  if (!a || !f) return false;
  const width = Math.max(a.length, f.length);
  for (let i = 0; i < width; i++) {
    const left = a[i] ?? 0;
    const right = f[i] ?? 0;
    if (left !== right) return left < right;
  }
  return false;
}

/** `~/.omp/agent` when derivable, else `undefined`. */
export function resolveAgentDir(env: Record<string, string | undefined> = process.env): string | undefined {
  const explicit = env.PI_CODING_AGENT_DIR?.trim();
  if (explicit) return resolve(explicit);
  const home = env.HOME ?? env.USERPROFILE;
  if (!home) return undefined;
  const xdg = env.XDG_DATA_HOME?.trim();
  const xdgCandidate = xdg ? join(xdg, "omp", "agent") : undefined;
  if (xdgCandidate && existsSync(xdgCandidate)) return xdgCandidate;
  return join(home, ".omp", "agent");
}
