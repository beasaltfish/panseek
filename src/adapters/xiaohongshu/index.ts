import { redact } from "../../core/config.js";
import { fetchWithRetry } from "../../core/http.js";
import type { Adapter, ResultItem, SearchContext, SourceStatus } from "../../core/types.js";
import { isInWindow, parseIsoDate } from "../../core/window.js";

const SOURCE = "xiaohongshu";
const DEFAULT_API_BASE = "http://localhost:18060";
const MAX_TITLE_LENGTH = 120;
const MAX_SNIPPET_LENGTH = 500;
const COUNT_RE = /^(\d+(?:\.\d+)?)([kKmMwW万])?$/;
const AUTH_ERROR_RE = /login|unauth|cookie|not logged in/i;
const DIGITS_ONLY_RE = /^\d+$/;

function isAbortError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "name" in err && err.name === "AbortError";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

function idString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

function parseEngagementCount(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.replace(/[,\s]/g, "");
  if (!normalized) {
    return undefined;
  }
  const match = COUNT_RE.exec(normalized);
  if (!match) {
    return undefined;
  }
  const num = Number(match[1]);
  if (!Number.isFinite(num)) {
    return undefined;
  }
  const suffix = match[2];
  let multiplier = 1;
  if (suffix === "k" || suffix === "K") {
    multiplier = 1_000;
  } else if (suffix === "m" || suffix === "M") {
    multiplier = 1_000_000;
  } else if (suffix === "w" || suffix === "W" || suffix === "万") {
    multiplier = 10_000;
  }
  return Math.round(num * multiplier);
}

function parsePublishedAt(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value > 1e11 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  const str = nonEmptyString(value);
  if (!str) {
    return undefined;
  }
  if (DIGITS_ONLY_RE.test(str)) {
    const num = Number(str);
    if (!Number.isFinite(num)) {
      return undefined;
    }
    const ms = num > 1e11 ? num : num * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  if (!parseIsoDate(str)) {
    return undefined;
  }
  return str;
}

function resolveBaseUrl(raw: string | undefined): string | undefined {
  const candidate = raw?.trim() || DEFAULT_API_BASE;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }
  return candidate.replace(/\/+$/, "");
}

function fail(status: Omit<SourceStatus, "source">): { items: ResultItem[]; status: SourceStatus } {
  return { items: [], status: { source: SOURCE, ...status } };
}

function extractFeedsArray(payload: Record<string, unknown>): unknown[] | null {
  const dataObj = asRecord(payload.data);
  if (dataObj && Array.isArray(dataObj.feeds)) {
    return dataObj.feeds;
  }
  if (Array.isArray(payload.feeds)) {
    return payload.feeds;
  }
  if (Array.isArray(payload.data)) {
    return payload.data;
  }
  return null;
}

function mapFeed(rawFeed: unknown, ctx: SearchContext, windowIncludesToday: boolean): ResultItem | undefined {
  const feed = asRecord(rawFeed);
  if (!feed) {
    return undefined;
  }
  const noteCard = asRecord(feed.noteCard) ?? asRecord(feed.note_card);

  const id =
    idString(feed.id) ?? idString(noteCard?.noteId) ?? idString(noteCard?.note_id) ?? idString(feed.noteId);
  if (!id) {
    return undefined;
  }

  const rawDate =
    noteCard?.time ??
    feed.time ??
    noteCard?.lastUpdateTime ??
    feed.lastUpdateTime ??
    noteCard?.createdAt ??
    feed.createdAt;
  const publishedAt = parsePublishedAt(rawDate);
  let dateUnknown = false;

  if (publishedAt) {
    if (!isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
      return undefined;
    }
  } else if (windowIncludesToday) {
    dateUnknown = true;
  } else {
    return undefined;
  }

  const rawDesc = nonEmptyString(noteCard?.desc) ?? nonEmptyString(feed.desc);
  const firstDescLine = rawDesc
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  const rawTitle =
    nonEmptyString(noteCard?.displayTitle) ??
    nonEmptyString(noteCard?.display_title) ??
    nonEmptyString(feed.title) ??
    firstDescLine;
  const title = truncateText(rawTitle ?? `Xiaohongshu note ${id}`, MAX_TITLE_LENGTH);
  const snippet = truncateText(
    (rawDesc ?? rawTitle ?? title).replace(/\s+/g, " ").trim(),
    MAX_SNIPPET_LENGTH,
  );

  const user = asRecord(noteCard?.user) ?? asRecord(feed.user);
  const displayName = nonEmptyString(user?.nickname) ?? nonEmptyString(user?.nickName);
  const handle = idString(user?.userId) ?? idString(user?.user_id);

  const interact =
    asRecord(noteCard?.interactInfo) ??
    asRecord(noteCard?.interact_info) ??
    asRecord(feed.interactInfo) ??
    asRecord(feed.interact_info) ??
    feed;
  const likes = parseEngagementCount(interact.likedCount ?? interact.liked_count);
  const comments = parseEngagementCount(interact.commentCount ?? interact.comment_count);
  const collects = parseEngagementCount(interact.collectedCount ?? interact.collected_count);

  const engagement: NonNullable<ResultItem["engagement"]> = {};
  if (likes !== undefined) {
    engagement.likes = likes;
  }
  if (comments !== undefined) {
    engagement.comments = comments;
  }
  if (collects !== undefined) {
    engagement.raw = { collects };
  }

  const item: ResultItem = {
    source: SOURCE,
    id,
    url: `https://www.xiaohongshu.com/explore/${encodeURIComponent(id)}`,
    title,
    snippet,
  };
  if (displayName || handle) {
    item.author = {
      ...(displayName ? { displayName } : {}),
      ...(handle ? { handle } : {}),
    };
  }
  if (publishedAt) {
    item.publishedAt = publishedAt;
  }
  if (Object.keys(engagement).length > 0) {
    item.engagement = engagement;
  }
  if (dateUnknown) {
    item.metadata = { dateUnknown: true };
  }
  return item;
}

export const xiaohongshuAdapter: Adapter = {
  name: SOURCE,
  displayName: "Xiaohongshu",
  description: "Xiaohongshu notes via local xiaohongshu-mcp service",
  aliases: ["xhs"],
  tier: 2,
  runtime: "any",
  requirements: {
    anyOf: [
      {
        service: {
          name: "xiaohongshu-mcp",
          defaultUrl: DEFAULT_API_BASE,
          envUrlVar: "XIAOHONGSHU_API_BASE",
        },
      },
    ],
    optionalEnv: ["XIAOHONGSHU_API_BASE"],
  },

  async search(ctx) {
    const baseUrl = resolveBaseUrl(ctx.config.XIAOHONGSHU_API_BASE);
    if (!baseUrl) {
      return fail({
        state: "error",
        attempted: false,
        itemCount: 0,
        detail: "invalid XIAOHONGSHU_API_BASE URL",
      });
    }

    let res: Response;
    try {
      res = await fetchWithRetry(ctx.fetch, `${baseUrl}/api/v1/feeds/search`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ keyword: ctx.query }),
        signal: ctx.signal,
      });
    } catch (err) {
      if (ctx.signal.aborted || isAbortError(err)) {
        return fail({ state: "timeout", attempted: true, detail: "aborted" });
      }
      const raw = err instanceof Error ? err.message : String(err);
      return fail({ state: "unreachable", attempted: true, detail: redact(raw, ctx.config) });
    }

    if (ctx.signal.aborted) {
      return fail({ state: "timeout", attempted: true, detail: "aborted" });
    }

    if (res.status === 401 || res.status === 403) {
      return fail({
        state: "auth-failed",
        attempted: true,
        detail: `xiaohongshu: authentication failed (HTTP ${res.status})`,
      });
    }
    if (res.status === 429) {
      return fail({ state: "rate-limited", attempted: true, detail: "HTTP 429" });
    }
    if (!res.ok) {
      return fail({
        state: res.status >= 500 ? "unreachable" : "error",
        attempted: true,
        detail: `HTTP ${res.status}`,
      });
    }

    let json: unknown;
    try {
      json = await res.json();
    } catch {
      return fail({ state: "schema-drift", attempted: true, detail: "invalid JSON response" });
    }

    const payload = asRecord(json);
    if (!payload) {
      return fail({ state: "schema-drift", attempted: true, detail: "expected JSON object" });
    }

    if (payload.success === false) {
      const errMsg =
        nonEmptyString(payload.error) ??
        nonEmptyString(payload.message) ??
        nonEmptyString(payload.msg) ??
        "xiaohongshu search failed";
      const safeMsg = redact(errMsg, ctx.config);
      if (AUTH_ERROR_RE.test(errMsg)) {
        return fail({ state: "auth-failed", attempted: true, detail: safeMsg });
      }
      return fail({ state: "error", attempted: true, detail: safeMsg });
    }

    const feeds = extractFeedsArray(payload);
    if (!feeds) {
      return fail({ state: "schema-drift", attempted: true, detail: "expected feeds array" });
    }

    const windowIncludesToday = ctx.since <= ctx.today && ctx.today <= ctx.until;
    const items: ResultItem[] = [];
    for (const rawFeed of feeds) {
      const mapped = mapFeed(rawFeed, ctx, windowIncludesToday);
      if (mapped) {
        items.push(mapped);
        if (items.length >= ctx.limit) {
          break;
        }
      }
    }

    return {
      items,
      status: {
        source: SOURCE,
        state: items.length === 0 ? "no-results" : "ok",
        attempted: true,
        itemCount: items.length,
      },
    };
  },
};
