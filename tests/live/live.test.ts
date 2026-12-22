import { describe, expect, it } from "vitest";
import type { SourceState } from "../../src/core/types.js";
import { search } from "../../src/index.js";

const VALID_STATES = new Set<SourceState>([
  "ok",
  "no-results",
  "partial",
  "rate-limited",
  "auth-failed",
  "unreachable",
  "timeout",
  "schema-drift",
  "skipped-unconfigured",
  "error",
]);

const LIVE_SOURCES = ["hackernews", "github", "arxiv", "news_rss", "devto", "polymarket"];

describe("live keyless HTTP smoke", () => {
  it("queries keyless HTTP sources and returns valid statuses", async () => {
    const report = await search({
      query: "typescript",
      sources: LIVE_SOURCES,
      limit: 3,
      depth: "quick",
    });

    expect(Array.isArray(report.results)).toBe(true);
    for (const source of LIVE_SOURCES) {
      const status = report.sources[source];
      expect(status).toBeDefined();
      expect(status?.source).toBe(source);
      if (status) {
        expect(VALID_STATES.has(status.state)).toBe(true);
      }
    }
  });
});
