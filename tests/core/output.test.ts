import { describe, expect, it } from "vitest";
import { formatReport, formatStatusSummary } from "../../src/core/output.js";

const report = {
  query: "q",
  window: { since: "2026-11-21", until: "2026-12-21" },
  results: [
    {
      source: "web",
      id: "1",
      url: "https://a.test",
      title: "Title \u001b[31mA\u001b[0m\nLine2",
      snippet: "s",
      alsoSeenIn: ["hackernews"],
    },
  ],
  sources: {
    web: { source: "web", state: "ok" as const, attempted: true, itemCount: 1 },
    hackernews: { source: "hackernews", state: "ok" as const, attempted: true, itemCount: 1 },
    x: {
      source: "x",
      state: "skipped-unconfigured" as const,
      attempted: false,
      detail: "needs env: X_BEARER_TOKEN",
    },
  },
  meta: { durationMs: 5, version: "0.0.1" },
};

describe("output", () => {
  it("formats JSON as the report envelope", () => {
    expect(JSON.parse(formatReport(report, "json"))).toEqual(report);
  });
  it("formats a table containing source, sanitized/truncated title, and url", () => {
    const t = formatReport(report, "table");
    expect(t).toContain("web");
    expect(t).toContain("Title A Line2");
    expect(t).not.toContain("\u001b[");
    expect(t).toContain("https://a.test");
    const longTitle = "T".repeat(150);
    const tLong = formatReport(
      {
        ...report,
        results: [{ source: "web", id: "1", url: "https://a.test", title: longTitle, snippet: "s" }],
      },
      "table",
    );
    expect(tLong).not.toContain(longTitle);
    expect(tLong).toContain("…");
  });
  it("summarizes statuses using pre-dedupe itemCount and details", () => {
    const s = formatStatusSummary(report);
    expect(s).toContain("web ok (1)");
    expect(s).toContain("hackernews ok (1)");
    expect(s).toContain("x skipped-unconfigured - needs env: X_BEARER_TOKEN");
  });
});
