import { describe, expect, it } from "vitest";
import { parseResultItems } from "../../src/core/normalize.js";

describe("parseResultItems", () => {
  it("keeps valid rows, truncates oversized snippets, drops invalid rows, and counts them", () => {
    const { items, invalid } = parseResultItems([
      {
        source: "web",
        id: "1",
        url: "https://a.test",
        title: "A",
        snippet: "x".repeat(600),
        metadata: { dateUnknown: true },
      },
      { source: "web", id: "2", title: "missing url", snippet: "s" },
      "nope",
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]?.snippet.length).toBeLessThanOrEqual(500);
    expect(items[0]?.metadata).toEqual({ dateUnknown: true });
    expect(invalid).toBe(2);
  });
});
