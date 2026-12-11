import { describe, expect, test } from "bun:test";
import { isReadLike, STEER_BLOCK, STEER_HINT, steerSystemPrompt } from "../src/steer.ts";

const base = ["You are a coding agent.", "Follow the project rules."];

describe("steerSystemPrompt", () => {
  test("appends the block without replacing the base prompt", () => {
    const steered = steerSystemPrompt({ systemPrompt: base, active: true, hasTools: true });
    expect(steered).toEqual([...base, STEER_BLOCK]);
    expect(steered?.[0]).toBe(base[0]);
  });

  test("stays out of the way without an index and without tools", () => {
    expect(steerSystemPrompt({ systemPrompt: base, active: false, hasTools: true })).toBeUndefined();
    expect(steerSystemPrompt({ systemPrompt: base, active: true, hasTools: false })).toBeUndefined();
  });

  test("the block names the tool the server actually exposes", () => {
    expect(STEER_BLOCK).toContain("codegraph_explore");
  });
});

describe("isReadLike", () => {
  test("covers the tools that read source, and nothing else", () => {
    expect(isReadLike("read")).toBe(true);
    expect(isReadLike("grep")).toBe(true);
    expect(isReadLike("glob")).toBe(true);
    expect(isReadLike("bash")).toBe(false);
    expect(isReadLike("edit")).toBe(false);
    expect(isReadLike("constructor")).toBe(false);
  });

  test("the hint points back at the explore tool", () => {
    expect(STEER_HINT).toContain("codegraph_explore");
  });
});
