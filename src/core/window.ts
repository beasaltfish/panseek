import type { Window } from "./types.js";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATE_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/;
const MS_PER_DAY = 86_400_000;

export class WindowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WindowError";
  }
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function parseStrictDate(raw: string): string | undefined {
  const match = DATE_RE.exec(raw);
  if (!match) {
    return undefined;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDate(year, month, day)) {
    return undefined;
  }
  return raw;
}

function toUtcDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function resolveWindow(
  opts: { days?: number; from?: string; to?: string },
  now: Date = new Date(),
): Window {
  const hasDays = opts.days !== undefined;
  const hasFrom = opts.from !== undefined;
  const hasTo = opts.to !== undefined;

  if (hasDays && (hasFrom || hasTo)) {
    throw new WindowError("Cannot combine --days with --from/--to");
  }

  if (hasFrom !== hasTo) {
    throw new WindowError("Both --from and --to must be provided together");
  }

  if (hasFrom && hasTo && opts.from !== undefined && opts.to !== undefined) {
    const since = parseStrictDate(opts.from);
    if (!since) {
      throw new WindowError(`Invalid --from date: "${opts.from}" (expected YYYY-MM-DD)`);
    }
    const until = parseStrictDate(opts.to);
    if (!until) {
      throw new WindowError(`Invalid --to date: "${opts.to}" (expected YYYY-MM-DD)`);
    }
    if (since > until) {
      throw new WindowError(`Invalid range: --from (${since}) is after --to (${until})`);
    }
    return { since, until };
  }

  const days = opts.days ?? 30;
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    throw new WindowError(`Invalid --days value: ${days} (expected integer 1..3650)`);
  }

  const today = toUtcDateString(now);
  const todayUtcMs = Date.parse(`${today}T00:00:00Z`);
  const since = toUtcDateString(new Date(todayUtcMs - days * MS_PER_DAY));
  return { since, until: today };
}

export function parseIsoDate(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }

  const exact = parseStrictDate(trimmed);
  if (exact) {
    return exact;
  }

  const prefixMatch = ISO_DATE_PREFIX_RE.exec(trimmed);
  if (prefixMatch) {
    const year = Number(prefixMatch[1]);
    const month = Number(prefixMatch[2]);
    const day = Number(prefixMatch[3]);
    if (!isValidCalendarDate(year, month, day)) {
      return undefined;
    }
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return undefined;
  }
  return toUtcDateString(parsed);
}

export function isInWindow(publishedAt: string | undefined, window: Window): boolean {
  if (!publishedAt) {
    return false;
  }
  const date = parseIsoDate(publishedAt);
  if (!date) {
    return false;
  }
  return date >= window.since && date <= window.until;
}
