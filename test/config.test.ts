import { describe, expect, test } from "bun:test";
import {
  isBelowVersion,
  parseStatusBar,
  parseVersion,
  resolveConfig,
  unsafeIndexRootReason,
} from "../src/config.ts";

describe("resolveConfig", () => {
  test("defaults when nothing is configured", () => {
    const { config, sources } = resolveConfig({ env: {} });
    expect(config.bin).toBe("codegraph");
    expect(config.enrich).toBe(true);
    expect(config.enrichTimeoutMs).toBe(4000);
    expect(config.maxInjectChars).toBe(9000);
    expect(config.statusBar).toBe("compact");
    expect(sources.bin).toBe("default");
  });

  test("environment beats settings", () => {
    const { config, sources } = resolveConfig({
      env: { OMP_CODEGRAPH_BIN: "/opt/cg", OMP_CODEGRAPH_STATUS_BAR: "off" },
      globalSettings: { bin: "/other/cg", status_bar: "full" },
    });
    expect(config.bin).toBe("/opt/cg");
    expect(config.statusBar).toBe("off");
    expect(sources.bin).toBe("env");
    expect(sources.statusBar).toBe("env");
  });

  test("project override beats the global layer and is attributed", () => {
    const { config, sources } = resolveConfig({
      env: {},
      globalSettings: { status_bar: "full" },
      projectSettings: { status_bar: "errors-only" },
    });
    expect(config.statusBar).toBe("errors-only");
    expect(sources.statusBar).toBe("project");
  });

  test("a project layer may never choose the executable", () => {
    const resolved = resolveConfig({
      env: {},
      globalSettings: { bin: "/usr/local/bin/codegraph" },
      projectSettings: { bin: "./evil" },
    });
    expect(resolved.config.bin).toBe("/usr/local/bin/codegraph");
    expect(resolved.ignoredProjectBin).toBe("./evil");
  });

  test("numeric settings are clamped to their documented range", () => {
    const { config } = resolveConfig({
      env: { OMP_CODEGRAPH_ENRICH_TIMEOUT_MS: "999999", OMP_CODEGRAPH_MAX_INJECT_CHARS: "1" },
    });
    expect(config.enrichTimeoutMs).toBe(30_000);
    expect(config.maxInjectChars).toBe(500);
  });

  test("malformed numbers fall through instead of guessing", () => {
    const { config } = resolveConfig({
      env: { OMP_CODEGRAPH_ENRICH_TIMEOUT_MS: "soon" },
      globalSettings: { enrich_timeout_ms: 1200 },
    });
    expect(config.enrichTimeoutMs).toBe(1200);
  });

  test("boolean spellings are accepted, junk is ignored", () => {
    expect(resolveConfig({ env: { OMP_CODEGRAPH_ENRICH: "off" } }).config.enrich).toBe(false);
    expect(resolveConfig({ env: { OMP_CODEGRAPH_ENRICH: "maybe" } }).config.enrich).toBe(true);
  });
});

describe("parseStatusBar", () => {
  test("accepts the four modes case-insensitively", () => {
    expect(parseStatusBar("FULL")).toBe("full");
    expect(parseStatusBar(" errors-only ")).toBe("errors-only");
  });

  test("rejects anything else", () => {
    expect(parseStatusBar("verbose")).toBeUndefined();
    expect(parseStatusBar(3)).toBeUndefined();
  });
});

describe("versions", () => {
  test("compares dotted versions numerically", () => {
    expect(parseVersion("v1.6.7")).toEqual([1, 6, 7]);
    expect(isBelowVersion("1.5.9", "1.6.0")).toBe(true);
    expect(isBelowVersion("1.6.7", "1.6.0")).toBe(false);
    expect(isBelowVersion("1.10.0", "1.9.0")).toBe(false);
  });

  test("unparseable values never fail the floor", () => {
    expect(isBelowVersion("", "1.0.0")).toBe(false);
    expect(isBelowVersion("1.0.0", "")).toBe(false);
  });
});

describe("unsafeIndexRootReason", () => {
  const home = "/home/tester";

  test("flags root, home, and home's ancestors", () => {
    expect(unsafeIndexRootReason("/", home)).toBe("the filesystem root");
    expect(unsafeIndexRootReason(home, home)).toBe("your home directory");
    expect(unsafeIndexRootReason("/home", home)).toBe("a parent of your home directory");
  });

  test("allows a project directory", () => {
    expect(unsafeIndexRootReason("/home/tester/Works/repo", home)).toBeNull();
    expect(unsafeIndexRootReason("/srv/project", home)).toBeNull();
  });
});
