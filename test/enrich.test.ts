import { describe, expect, test } from "bun:test";
import { clipInjection, shouldSkipPrompt, UPSTREAM_INJECTION_CAP } from "../src/enrich.ts";
import { buildContextMessage, CONTEXT_CUSTOM_TYPE, DATA_NOT_INSTRUCTIONS } from "../src/message.ts";

describe("shouldSkipPrompt", () => {
  test("skips shell, python, and slash-command prefixes", () => {
    expect(shouldSkipPrompt("!git status")).toBe(true);
    expect(shouldSkipPrompt("$HOME is odd")).toBe(true);
    expect(shouldSkipPrompt("/codegraph-status")).toBe(true);
    expect(shouldSkipPrompt("   /skill:review")).toBe(true);
  });

  test("skips empty input", () => {
    expect(shouldSkipPrompt("   ")).toBe(true);
  });

  test("keeps ordinary prompts, including a conversational slash mid-sentence", () => {
    expect(shouldSkipPrompt("how does auth refresh work")).toBe(false);
    expect(shouldSkipPrompt("what does a / b mean here")).toBe(false);
  });
});

describe("clipInjection", () => {
  test("trims and passes short payloads through", () => {
    expect(clipInjection("  <codegraph_context>x</codegraph_context>\n", 9000)).toBe(
      "<codegraph_context>x</codegraph_context>",
    );
  });

  test("caps long payloads and says how to get the rest", () => {
    const clipped = clipInjection("x".repeat(20_000), UPSTREAM_INJECTION_CAP);
    expect(clipped.length).toBeLessThanOrEqual(UPSTREAM_INJECTION_CAP);
    expect(clipped.endsWith("call the CodeGraph explore tool for the rest)")).toBe(true);
  });
});

describe("buildContextMessage", () => {
  const envelope = '<codegraph_context note="n">body</codegraph_context>';

  test("labels the payload as data and lets it draw a card", () => {
    const message = buildContextMessage(envelope, { cwd: "/repo", maxChars: 9000 });
    expect(message?.customType).toBe(CONTEXT_CUSTOM_TYPE);
    expect(message?.display).toBe(true);
    expect(message?.content).toBe(`${DATA_NOT_INSTRUCTIONS}\n${envelope}`);
    expect(message?.details).toMatchObject({ kind: "context", cwd: "/repo", chars: envelope.length });
  });

  test("never wraps upstream's envelope in a second one", () => {
    const content = buildContextMessage(envelope, { cwd: "/repo", maxChars: 9000 })?.content as string;
    expect(content.match(/<codegraph_context/g)?.length).toBe(1);
  });

  test("stays in context: excludeFromContext is never set", () => {
    expect(Object.keys(buildContextMessage(envelope, { cwd: "/repo", maxChars: 9000 }) ?? {})).not.toContain("excludeFromContext");
  });

  test("no payload means no message", () => {
    expect(buildContextMessage("   ", { cwd: "/repo", maxChars: 9000 })).toBeUndefined();
  });

  test("card: false hides the row but keeps the payload in context", () => {
    const message = buildContextMessage(envelope, { cwd: "/repo", maxChars: 9000, card: false });
    expect(message?.display).toBe(false);
    expect(message?.content).toContain(envelope);
    expect(Object.keys(message ?? {})).not.toContain("excludeFromContext");
  });
});
