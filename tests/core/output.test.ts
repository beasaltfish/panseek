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
  it("aligns the url column by terminal display width across ASCII, Chinese, and Japanese titles", () => {
    const widthOf = (str: string): number => {
      let w = 0;
      for (const ch of str) {
        const cp = ch.codePointAt(0) ?? 0;
        if (
          (cp >= 0x2e80 && cp <= 0x303e) ||
          (cp >= 0x3041 && cp <= 0x33ff) ||
          (cp >= 0x3400 && cp <= 0x4dbf) ||
          (cp >= 0x4e00 && cp <= 0xa4cf) ||
          (cp >= 0xac00 && cp <= 0xd7a3) ||
          (cp >= 0xf900 && cp <= 0xfaff) ||
          (cp >= 0xff01 && cp <= 0xff60) ||
          (cp >= 0x1f300 && cp <= 0x1faff) ||
          (cp >= 0x20000 && cp <= 0x3fffd)
        ) {
          w += 2;
        } else {
          w += 1;
        }
      }
      return w;
    };

    const table = formatReport(
      {
        ...report,
        results: [
          { source: "web", id: "1", url: "https://ascii.test", title: "English title", snippet: "s" },
          { source: "juejin", id: "2", url: "https://zh.test", title: "本地大模型部署指南", snippet: "s" },
          {
            source: "bilibili",
            id: "3",
            url: "https://ja.test",
            title: "ローカルLLM入門ガイド",
            snippet: "s",
          },
        ],
      },
      "table",
    );
    const lines = table.split("\n");
    const urlCols = lines.map((line, i) => {
      const marker = i === 0 ? "url" : "https://";
      return widthOf(line.slice(0, line.indexOf(marker)));
    });
    expect(new Set(urlCols).size).toBe(1);
  });
  it("truncates long CJK and emoji titles to <= 80 display columns without splitting surrogate pairs", () => {
    const longCjk = "中文标题".repeat(30);
    const table = formatReport(
      {
        ...report,
        results: [{ source: "juejin", id: "1", url: "https://cjk.test", title: longCjk, snippet: "s" }],
      },
      "table",
    );
    const row = table.split("\n")[1] ?? "";
    const titleStart = row.indexOf("中");
    const urlStart = row.indexOf("https://cjk.test");
    const titleCell = row.slice(titleStart, urlStart).trimEnd();
    expect(titleCell.endsWith("…")).toBe(true);
    let colWidth = 0;
    for (const ch of titleCell) {
      const cp = ch.codePointAt(0) ?? 0;
      colWidth += cp >= 0x4e00 && cp <= 0x9fff ? 2 : 1;
    }
    expect(colWidth).toBeLessThanOrEqual(80);

    const longEmoji = "🚀".repeat(50);
    const emojiTable = formatReport(
      {
        ...report,
        results: [{ source: "web", id: "2", url: "https://emoji.test", title: longEmoji, snippet: "s" }],
      },
      "table",
    );
    const emojiRow = emojiTable.split("\n")[1] ?? "";
    expect(emojiRow).toContain("…");
    // Ensure no lone surrogate code units exist
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(emojiRow)).toBe(
      false,
    );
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
