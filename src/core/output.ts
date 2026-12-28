import type { SearchReport } from "./types.js";

const MAX_TITLE_LENGTH = 80;
const ZERO_WIDTH_MARK_RE = /\p{Mn}|\p{Me}/u;

function charDisplayWidth(ch: string): number {
  if (ZERO_WIDTH_MARK_RE.test(ch)) return 0;
  const cp = ch.codePointAt(0);
  if (cp === undefined) return 0;
  if (
    (cp >= 0x200b && cp <= 0x200d) ||
    cp === 0x20e3 ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef)
  ) {
    return 0;
  }
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0xa4cf) ||
    (cp >= 0xa960 && cp <= 0xa97f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

function displayWidth(value: string): number {
  let width = 0;
  for (const ch of value) {
    width += charDisplayWidth(ch);
  }
  return width;
}

function truncateToWidth(value: string, maxWidth: number): string {
  if (displayWidth(value) <= maxWidth) return value;
  if (maxWidth <= 0) return "";
  let out = "";
  let width = 0;
  for (const ch of value) {
    const w = charDisplayWidth(ch);
    if (width + w > maxWidth - 1) break;
    out += ch;
    width += w;
  }
  return `${out}…`;
}

function padEndToWidth(value: string, targetWidth: number): string {
  const padding = Math.max(0, targetWidth - displayWidth(value));
  return value + " ".repeat(padding);
}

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
    truncateToWidth(stripAnsiAndControl(item.title), MAX_TITLE_LENGTH),
    stripAnsiAndControl(item.url),
  ]);

  const colWidths = [displayWidth(headers[0]), displayWidth(headers[1]), displayWidth(headers[2]), 0];
  for (const row of rows) {
    for (let c = 0; c < 3; c += 1) {
      const cellWidth = displayWidth(row[c] ?? "");
      const curWidth = colWidths[c] ?? 0;
      if (cellWidth > curWidth) {
        colWidths[c] = cellWidth;
      }
    }
  }

  const formatRow = (cells: readonly string[]): string => {
    const c0 = padEndToWidth(cells[0] ?? "", colWidths[0] ?? 0);
    const c1 = padEndToWidth(cells[1] ?? "", colWidths[1] ?? 0);
    const c2 = padEndToWidth(cells[2] ?? "", colWidths[2] ?? 0);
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
