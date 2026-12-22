import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const ENV_LINE_RE = /^(\s*)(export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;
const NEEDS_QUOTING_RE = /[\s#"'\\$`\r\n]/;

function formatEnvValue(value: string): string {
  if (value === "") {
    return '""';
  }
  if (!NEEDS_QUOTING_RE.test(value)) {
    return value;
  }
  // Prefer single quotes when value contains double quotes or backslashes (and no single quotes or
  // line breaks) because dotenv v16 preserves them verbatim inside single quotes without unescaping.
  if ((value.includes('"') || value.includes("\\")) && !value.includes("'") && !/[\r\n]/.test(value)) {
    return `'${value}'`;
  }
  // If value has both quote styles and no backticks/line breaks, dotenv v16 supports backtick quoting.
  if (value.includes('"') && value.includes("'") && !value.includes("`") && !/[\r\n]/.test(value)) {
    return `\`${value}\``;
  }
  const escaped = value.replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/"/g, '\\"');
  return `"${escaped}"`;
}

export function upsertEnvFile(filePath: string, updates: Record<string, string>): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  const existingRaw = existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
  const eol = existingRaw.includes("\r\n") ? "\r\n" : "\n";
  const lines = existingRaw === "" ? [] : existingRaw.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const seen = new Set<string>();
  const nextLines = lines.map((line) => {
    const match = ENV_LINE_RE.exec(line);
    if (!match) {
      return line;
    }
    const indent = match[1] ?? "";
    const exportPrefix = match[2] ?? "";
    const key = match[3] ?? "";
    if (!Object.prototype.hasOwnProperty.call(updates, key)) {
      return line;
    }
    const nextValue = updates[key];
    if (nextValue === undefined) {
      return line;
    }
    seen.add(key);
    return `${indent}${exportPrefix}${key}=${formatEnvValue(nextValue)}`;
  });

  for (const [key, value] of Object.entries(updates)) {
    if (!seen.has(key)) {
      nextLines.push(`${key}=${formatEnvValue(value)}`);
    }
  }

  const output = nextLines.length > 0 ? `${nextLines.join(eol)}${eol}` : "";
  const tmpPath = join(dir, `.env.tmp.${process.pid}.${randomBytes(6).toString("hex")}`);

  try {
    writeFileSync(tmpPath, output, { encoding: "utf8", mode: 0o600 });
    renameSync(tmpPath, filePath);
    chmodSync(filePath, 0o600);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failures if temp file was never created or already moved.
    }
    throw err;
  }
}
