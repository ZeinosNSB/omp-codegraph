import { describe, expect, test } from "bun:test";
import { parseStatus, pendingTotal } from "../src/status.ts";

const initialized = {
  initialized: true,
  version: "1.6.7",
  projectPath: "/repo",
  indexPath: "/repo/.codegraph",
  lastIndexed: "2026-12-11T09:56:13.479Z",
  fileCount: 12,
  nodeCount: 40,
  edgeCount: 90,
  dbSizeBytes: 217088,
  pendingChanges: { added: 1, modified: 2, removed: 3 },
  worktreeMismatch: null,
  rebuildInProgress: false,
  index: { state: "complete", filesNeedingReindex: 4 },
};

describe("parseStatus", () => {
  test("reads the fields the extension uses", () => {
    const status = parseStatus(initialized);
    expect(status?.initialized).toBe(true);
    expect(status?.nodeCount).toBe(40);
    expect(status?.fileCount).toBe(12);
    expect(status?.indexState).toBe("complete");
    expect(status?.filesNeedingReindex).toBe(4);
    expect(pendingTotal(status!)).toBe(6);
  });

  test("an uninitialized project is a valid status", () => {
    const status = parseStatus({
      initialized: false,
      version: "1.6.7",
      projectPath: "/repo",
      indexPath: "/repo/.codegraph",
      lastIndexed: null,
    });
    expect(status?.initialized).toBe(false);
    expect(status?.nodeCount).toBe(0);
  });

  test("worktree mismatch is carried through", () => {
    const status = parseStatus({
      ...initialized,
      worktreeMismatch: { worktreeRoot: "/wt", indexRoot: "/repo" },
    });
    expect(status?.worktreeMismatch?.worktreeRoot).toBe("/wt");
  });

  test("anything that is not a status document is rejected", () => {
    expect(parseStatus(null)).toBeUndefined();
    expect(parseStatus([])).toBeUndefined();
    expect(parseStatus({ initialized: "yes" })).toBeUndefined();
    expect(parseStatus({ initialized: true })).toBeUndefined();
  });
});
