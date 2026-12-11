import { describe, expect, test } from "bun:test";
import { humanAge, humanCount, renderStatus, type StatusState } from "../src/statusline.ts";
import type { IndexStatus } from "../src/status.ts";

function status(overrides: Partial<IndexStatus> = {}): IndexStatus {
  return {
    initialized: true,
    version: "1.6.7",
    projectPath: "/repo",
    indexPath: "/repo/.codegraph",
    lastIndexed: new Date(Date.now() - 120_000).toISOString(),
    fileCount: 3100,
    nodeCount: 12_400,
    edgeCount: 30_000,
    dbSizeBytes: 1_000_000,
    pendingChanges: { added: 0, modified: 0, removed: 0 },
    rebuildInProgress: false,
    indexState: "complete",
    filesNeedingReindex: 0,
    worktreeMismatch: null,
    ...overrides,
  };
}

const ready: StatusState = { index: status(), faults: [] };

describe("humanCount", () => {
  test("rounds into k and m", () => {
    expect(humanCount(999)).toBe("999");
    expect(humanCount(1240)).toBe("1.2k");
    expect(humanCount(12_400)).toBe("12k");
    expect(humanCount(1_240_000)).toBe("1.2m");
  });
});

describe("humanAge", () => {
  test("reports the coarsest sensible unit", () => {
    const now = Date.parse("2026-01-01T12:00:00Z");
    expect(humanAge("2026-01-01T11:59:40Z", now)).toBe("just now");
    expect(humanAge("2026-01-01T11:55:00Z", now)).toBe("5m ago");
    expect(humanAge("2026-01-01T09:00:00Z", now)).toBe("3h ago");
    expect(humanAge("2025-12-30T12:00:00Z", now)).toBe("2d ago");
    expect(humanAge(null, now)).toBeUndefined();
  });
});

describe("renderStatus", () => {
  test("compact shows the node count, or staleness", () => {
    expect(renderStatus("compact", ready, "cg")).toEqual({ text: "cg 12k", tone: "ok" });
    const stale = { index: status({ pendingChanges: { added: 2, modified: 1, removed: 0 } }), faults: [] };
    expect(renderStatus("compact", stale, "cg")).toEqual({ text: "cg: stale", tone: "stale" });
  });

  test("full adds files, age, and worktree markers", () => {
    const full = renderStatus("full", ready, "cg");
    expect(full?.text).toContain("cg 12k sym");
    expect(full?.text).toContain("3.1k files");
    expect(full?.text).toContain("2m ago");
    expect(full?.tone).toBe("ok");
    const worktree = { index: status({ worktreeMismatch: { worktreeRoot: "/wt", indexRoot: "/repo" } }), faults: [] };
    expect(renderStatus("full", worktree, "cg")).toEqual({ text: expect.stringContaining("worktree"), tone: "warn" });
  });

  test("off draws nothing", () => {
    expect(renderStatus("off", ready, "cg")).toBeUndefined();
  });

  test("errors-only hides a healthy index but shows every fault", () => {
    expect(renderStatus("errors-only", ready, "cg")).toBeUndefined();
    expect(renderStatus("errors-only", { faults: ["binary"] }, "cg")).toEqual({ text: "cg: bin?", tone: "error" });
    expect(renderStatus("errors-only", { faults: ["unindexed"] }, "cg")).toEqual({ text: "cg: no index", tone: "warn" });
    expect(renderStatus("errors-only", { index: status({ rebuildInProgress: true }), faults: [] }, "cg")).toEqual({
      text: "cg: indexing",
      tone: "warn",
    });
  });

  test("a fault outranks a healthy index in every visible mode", () => {
    expect(renderStatus("compact", { faults: ["binary"] }, "cg")?.text).toBe("cg: bin?");
    expect(renderStatus("compact", { faults: ["binary"] }, "cg")?.tone).toBe("error");
    expect(renderStatus("full", { faults: ["version"] }, "cg")?.text).toBe("cg: v?");
  });

  test("an unreadable status is a warning, not a crash", () => {
    expect(renderStatus("compact", { faults: [], index: undefined }, "cg")).toEqual({ text: "cg: ?", tone: "warn" });
  });
});
