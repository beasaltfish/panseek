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
  it("formats markdown with header, window bounds, sanitized link, cross-source note, and empty message", () => {
    const md = formatReport(report, "md");
    expect(md).toContain("# panseek: q");
    expect(md).toContain("2026-11-21");
    expect(md).toContain("2026-12-21");
    expect(md).toContain("[Title A Line2](https://a.test)");
    expect(md).not.toContain("\u001b[");
    expect(md).toContain("also in hackernews");

    const mdEmpty = formatReport({ ...report, results: [] }, "md");
    expect(mdEmpty).toContain("# panseek: q");
    expect(mdEmpty).toContain("No results.");
  });
  it("formats ndjson with one JSON object per result followed by _meta", () => {
    const lines = formatReport(report, "ndjson").split("\n");
    expect(lines).toHaveLength(report.results.length + 1);
    const parsed = lines.map((line) => JSON.parse(line));
    expect(parsed[0]).toEqual(report.results[0]);
    expect(parsed[1]).toEqual({
      _meta: {
        query: report.query,
        window: report.window,
        sources: report.sources,
        meta: report.meta,
      },
    });

    const emptyLines = formatReport({ ...report, results: [] }, "ndjson").split("\n");
    expect(emptyLines).toHaveLength(1);
    expect(JSON.parse(emptyLines[0] ?? "")).toEqual({
      _meta: {
        query: report.query,
        window: report.window,
        sources: report.sources,
        meta: report.meta,
      },
    });
  });
});
