// `codegraph status --json` — the only source of index facts.

import type { Runner } from "./runtime.ts";

export interface PendingChanges {
  added: number;
  modified: number;
  removed: number;
}

export interface WorktreeMismatch {
  worktreeRoot: string;
  indexRoot: string;
}

/** The subset of upstream's `status --json` payload this extension uses. */
export interface IndexStatus {
  /** False when the directory has no `.codegraph/` index. */
  initialized: boolean;
  version: string;
  /** Project root the index belongs to (may be an ancestor of `cwd`). */
  projectPath: string;
  indexPath: string;
  /** ISO timestamp of the last completed index, or `null`. */
  lastIndexed: string | null;
  fileCount: number;
  nodeCount: number;
  edgeCount: number;
  dbSizeBytes: number;
  pendingChanges: PendingChanges;
  rebuildInProgress: boolean;
  /** `complete` | `partial` | `indexing` | `failed` | null (predates the marker). */
  indexState: string | null;
  /** Files whose symbols are missing although their content is current. */
  filesNeedingReindex: number;
  worktreeMismatch: WorktreeMismatch | null;
}

function toNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function toPending(value: unknown): PendingChanges {
  const record = value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    added: toNumber(record.added),
    modified: toNumber(record.modified),
    removed: toNumber(record.removed),
  };
}

function toMismatch(value: unknown): WorktreeMismatch | null {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  return typeof record.worktreeRoot === "string" && typeof record.indexRoot === "string"
    ? { worktreeRoot: record.worktreeRoot, indexRoot: record.indexRoot }
    : null;
}

/** Validates one parsed `status --json` document; `undefined` when it is not one. */
export function parseStatus(document: unknown): IndexStatus | undefined {
  if (document === null || typeof document !== "object" || Array.isArray(document)) return undefined;
  const record = document as Record<string, unknown>;
  if (typeof record.initialized !== "boolean" || typeof record.projectPath !== "string") return undefined;
  const index = record.index !== null && typeof record.index === "object" ? (record.index as Record<string, unknown>) : {};
  return {
    initialized: record.initialized,
    version: typeof record.version === "string" ? record.version : "",
    projectPath: record.projectPath,
    indexPath: typeof record.indexPath === "string" ? record.indexPath : "",
    lastIndexed: typeof record.lastIndexed === "string" ? record.lastIndexed : null,
    fileCount: toNumber(record.fileCount),
    nodeCount: toNumber(record.nodeCount),
    edgeCount: toNumber(record.edgeCount),
    dbSizeBytes: toNumber(record.dbSizeBytes),
    pendingChanges: toPending(record.pendingChanges),
    rebuildInProgress: record.rebuildInProgress === true,
    indexState: typeof index.state === "string" ? index.state : null,
    filesNeedingReindex: toNumber(index.filesNeedingReindex),
    worktreeMismatch: toMismatch(record.worktreeMismatch),
  };
}

/**
 * Reads index status for `cwd`. Returns `undefined` on any failure: a status
 * line is decoration, never a reason to break a session.
 */
export async function readStatus(run: Runner, binaryPath: string, cwd: string): Promise<IndexStatus | undefined> {
  try {
    const stdout = await run(binaryPath, ["status", "--json"], { cwd, timeout: 5000 });
    return parseStatus(JSON.parse(stdout));
  } catch {
    return undefined;
  }
}

/** Total uncommitted-to-the-index file changes. */
export function pendingTotal(status: IndexStatus): number {
  const { added, modified, removed } = status.pendingChanges;
  return added + modified + removed;
}
