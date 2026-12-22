import type { SearchReport } from "./types.js";

const MAX_TITLE_LENGTH = 80;

function stripAnsiAndControl(value: string): string {
  let out = "";
  let i = 0;

  while (i < value.length) {
    const code = value.charCodeAt(i);
    if (code === 0x1b) {
      const next = value.charCodeAt(i + 1);
      if (next === 0x5b) {
        // CSI sequence: ESC [ ... <final byte 0x40..0x7E>
        i += 2;
        while (i < value.length) {
          const c = value.charCodeAt(i);
          i += 1;
          if (c >= 0x40 && c <= 0x7e) break;
        }
        continue;
      }
      if (next === 0x5d) {
        // OSC sequence: ESC ] ... (BEL or ESC \)
        i += 2;
        while (i < value.length) {
          const c = value.charCodeAt(i);
          if (c === 0x07) {
            i += 1;
            break;
          }
          if (c === 0x1b && value.charCodeAt(i + 1) === 0x5c) {
            i += 2;
            break;
          }
          i += 1;
        }
        continue;
      }
      i += 2;
      continue;
    }

    if (code < 0x20 || code === 0x7f) {
      out += " ";
      i += 1;
      continue;
    }

    out += value[i] ?? "";
    i += 1;
  }

  return out.replace(/\s+/g, " ").trim();
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 1)}…`;
}

export type OutputFormat = "table" | "md" | "json" | "ndjson";

function escapeMdLinkText(value: string): string {
  return stripAnsiAndControl(value).replace(/([\\[\]])/g, "\\$1");
}

function formatMarkdown(report: SearchReport): string {
  const header = `# panseek: ${stripAnsiAndControl(report.query)}`;
  const subheader = `_Window: ${report.window.since} .. ${report.window.until}_`;

  if (report.results.length === 0) {
    return [header, subheader, "", "No results."].join("\n");
  }

  const lines = [header, subheader, ""];
  report.results.forEach((item, idx) => {
    const title = escapeMdLinkText(item.title);
    const url = stripAnsiAndControl(item.url);
    const source = stripAnsiAndControl(item.source);
    const alsoIn =
      item.alsoSeenIn && item.alsoSeenIn.length > 0
        ? `, also in ${item.alsoSeenIn.map((s) => stripAnsiAndControl(s)).join(", ")}`
        : "";
    lines.push(`${idx + 1}. **[${title}](${url})** (${source}${alsoIn})`);

    const date = item.publishedAt ? stripAnsiAndControl(item.publishedAt) : "";
    const snippet = item.snippet ? stripAnsiAndControl(item.snippet) : "";
    const detail = [date, snippet].filter(Boolean).join(" — ");
    if (detail) {
      lines.push(`   ${detail}`);
    }
  });

  return lines.join("\n");
}

export function formatReport(report: SearchReport, format: OutputFormat): string {
  if (format === "json") {
    return JSON.stringify(report, null, 2);
  }

  if (format === "ndjson") {
    return [
      ...report.results.map((r) => JSON.stringify(r)),
      JSON.stringify({
        _meta: {
          query: report.query,
          window: report.window,
          sources: report.sources,
          meta: report.meta,
        },
      }),
    ].join("\n");
  }

  if (format === "md") {
    return formatMarkdown(report);
  }

  if (report.results.length === 0) {
    return "No results.";
  }

  const headers = ["#", "source", "title", "url"] as const;
  const rows = report.results.map((item, idx) => [
    String(idx + 1),
    stripAnsiAndControl(item.source),
    truncate(stripAnsiAndControl(item.title), MAX_TITLE_LENGTH),
    stripAnsiAndControl(item.url),
  ]);

  const colWidths = [headers[0].length, headers[1].length, headers[2].length, 0];
  for (const row of rows) {
    for (let c = 0; c < 3; c += 1) {
      const cellLen = row[c]?.length ?? 0;
      const curWidth = colWidths[c] ?? 0;
      if (cellLen > curWidth) {
        colWidths[c] = cellLen;
      }
    }
  }

  const formatRow = (cells: readonly string[]): string => {
    const c0 = (cells[0] ?? "").padEnd(colWidths[0] ?? 0);
    const c1 = (cells[1] ?? "").padEnd(colWidths[1] ?? 0);
    const c2 = (cells[2] ?? "").padEnd(colWidths[2] ?? 0);
    const c3 = cells[3] ?? "";
    return `${c0}  ${c1}  ${c2}  ${c3}`;
  };

  return [formatRow(headers), ...rows.map(formatRow)].join("\n");
}

export function formatStatusSummary(report: SearchReport): string {
  const parts = Object.values(report.sources).map((status) => {
    const count = status.attempted && status.itemCount !== undefined ? ` (${status.itemCount})` : "";
    const detail = status.detail ? ` - ${status.detail}` : "";
    return `${status.source} ${status.state}${count}${detail}`;
  });
  return `sources: ${parts.join(" · ")}`;
}
