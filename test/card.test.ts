import { describe, expect, test } from "bun:test";
import { headline, parseSummary } from "../src/card.ts";

describe("parseSummary", () => {
  test("reads upstream's own sentence", () => {
    expect(parseSummary("**Exploration: how does auth work**\n\nFound 20 symbols across 2 files.")).toEqual({
      symbols: 20,
      files: 2,
    });
  });

  test("says nothing rather than guessing when the wording differs", () => {
    expect(parseSummary("**Exploration: x**\n\nNo matches.")).toEqual({});
    expect(parseSummary("")).toEqual({});
  });
});

describe("headline", () => {
  test("counts what was found and what it cost", () => {
    expect(headline({ kind: "context", cwd: "/repo", chars: 9140, symbols: 20, files: 2 })).toBe(
      "20 symbols · 2 files · 9.1k chars",
    );
  });

  test("stays a headline when there is no summary", () => {
    expect(headline({ kind: "context", cwd: "/repo", chars: 640 })).toBe("structural context · 640 chars");
  });
});
