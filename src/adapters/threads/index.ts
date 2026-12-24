import { redact } from "../../core/config.js";
import { ResponseTooLargeError, fetchWithRetry, readJsonCapped } from "../../core/http.js";
import type { Adapter, ResultItem, SearchContext, SourceState, SourceStatus } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const SOURCE = "threads";
const SC_SEARCH_URL = "https://api.scrapecreators.com/v1/threads/search";
const GRAPH_SEARCH_URL = "https://graph.threads.net/v1.0/keyword_search";
const MIN_SINCE_EPOCH = 1688540400;
const MAX_TITLE_LENGTH = 120;
const MAX_SNIPPET_LENGTH = 500;
const FIELDS = "id,shortcode,text,media_type,permalink,timestamp,username,is_quote_post,is_reply";
const REQUEST_HEADERS = { Accept: "application/json", "User-Agent": "panseek" };
const NOISE_WORDS = new Set([
  "the",
  "a",
  "an",
  "best",
  "top",
  "new",
  "vs",
  "review",
  "reviews",
  "and",
  "or",
  "not",
]);

type Failure = { ok: false; state: SourceState; detail: string };
type JsonOutcome = { ok: true; data: unknown } | Failure;
type PathOutcome = { ok: true; rows: ThreadsRow[] } | Failure;

interface ThreadsRow {
  item: ResultItem;
  key: string;
  hasCounts: boolean;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  return undefined;
}

function idString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function collapseWhitespace(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

function parseTimestamp(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value > 1e11 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  const raw = nonEmptyString(value);
  if (!raw) {
    return undefined;
  }
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function failureStatus(failure: Failure): SourceStatus {
  return {
    source: SOURCE,
    state: failure.state,
    attempted: true,
    detail: failure.detail,
  };
}

async function requestJson(
  url: string,
  ctx: SearchContext,
  headers: Record<string, string>,
): Promise<JsonOutcome> {
  let res: Response;
  try {
    res = await fetchWithRetry(ctx.fetch, url, { headers, signal: ctx.signal });
  } catch (err) {
    if (ctx.signal.aborted || isAbortError(err)) {
      return { ok: false, state: "timeout", detail: "aborted" };
    }
    return {
      ok: false,
      state: "unreachable",
      detail: redact(err instanceof Error ? err.message : String(err), ctx.config),
    };
  }

  if (res.status === 429) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, state: "rate-limited", detail: "HTTP 429" };
  }
  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, state: "auth-failed", detail: `HTTP ${res.status}` };
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, state: "error", detail: `HTTP ${res.status}` };
  }

  try {
    return { ok: true, data: await readJsonCapped(res) };
  } catch (err) {
    if (err instanceof ResponseTooLargeError) {
      return { ok: false, state: "error", detail: err.message };
    }
    if (ctx.signal.aborted || isAbortError(err)) {
      return { ok: false, state: "timeout", detail: "aborted" };
    }
    if (err instanceof SyntaxError) {
      return { ok: false, state: "schema-drift", detail: "invalid JSON" };
    }
    return {
      ok: false,
      state: "unreachable",
      detail: redact(err instanceof Error ? err.message : String(err), ctx.config),
    };
  }
}

function cleanQuery(query: string): string {
  const words = query
    .replace(/["()]/g, " ")
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => word.length > 0 && !NOISE_WORDS.has(word.toLowerCase()));
  return words.slice(0, 3).join(" ");
}

function queryLadder(query: string): string[] {
  const core = cleanQuery(query);
  if (!core) {
    return [];
  }
  const words = core.split(" ");
  if (words.length <= 1) {
    return [core];
  }
  const two = words.slice(0, 2).join(" ");
  return two !== core ? [core, two] : [core];
}

function validThreadsUrl(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return undefined;
    }
    const host = url.hostname.toLowerCase();
    if (
      host === "www.threads.com" ||
      host === "threads.com" ||
      host === "www.threads.net" ||
      host === "threads.net"
    ) {
      return raw;
    }
  } catch {
    // ignore invalid URL
  }
  return undefined;
}

function buildPostUrl(rawUrl: unknown, handle: string, code: string): string | undefined {
  const direct = validThreadsUrl(nonEmptyString(rawUrl));
  if (direct) {
    return direct;
  }
  if (code && handle) {
    return `https://www.threads.com/@${encodeURIComponent(handle)}/post/${encodeURIComponent(code)}`;
  }
  if (code) {
    return `https://www.threads.com/post/${encodeURIComponent(code)}`;
  }
  return undefined;
}

function postKey(id: string, code: string, url: string): string {
  if (code) {
    return `code:${code}`;
  }
  if (id) {
    return `id:${id}`;
  }
  return `url:${url}`;
}

function extractRawList(data: unknown): Record<string, unknown>[] | undefined {
  if (Array.isArray(data)) {
    return data.filter((row): row is Record<string, unknown> => isRecord(row));
  }
  if (!isRecord(data)) {
    return undefined;
  }
  for (const key of ["items", "data", "threads", "posts", "search_results"]) {
    const value = data[key];
    if (Array.isArray(value)) {
      return value.filter((row): row is Record<string, unknown> => isRecord(row));
    }
  }
  return undefined;
}

function mapScRow(raw: Record<string, unknown>, index: number, ctx: SearchContext): ThreadsRow | undefined {
  const id = idString(raw.id) ?? idString(raw.pk) ?? "";
  const code = nonEmptyString(raw.code) ?? nonEmptyString(raw.shortcode) ?? "";
  const captionRaw = raw.caption;
  const caption = isRecord(captionRaw)
    ? nonEmptyString(captionRaw.text)
    : (nonEmptyString(captionRaw) ?? nonEmptyString(raw.text) ?? nonEmptyString(raw.content));
  const text = caption ?? "";
  const userRaw = raw.user ?? raw.author;
  const user = isRecord(userRaw) ? userRaw : undefined;
  const handle =
    nonEmptyString(user?.username) ??
    nonEmptyString(user?.handle) ??
    (typeof userRaw === "string" ? userRaw.trim() : "");
  const displayName = nonEmptyString(user?.full_name) ?? nonEmptyString(user?.displayName);
  const url = buildPostUrl(raw.url ?? raw.share_url ?? raw.permalink ?? raw.canonical_url, handle, code);
  if (!url) {
    return undefined;
  }
  const publishedAt = parseTimestamp(
    raw.timestamp ?? raw.taken_at ?? raw.create_time ?? raw.created_at ?? raw.published_at ?? raw.date,
  );
  if (!publishedAt || !isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
    return undefined;
  }
  const fallbackId = id || code || `TH${index + 1}`;
  const collapsed = collapseWhitespace(text);
  const firstLine =
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  const title = truncateText(firstLine || (handle ? `@${handle}` : "Threads post"), MAX_TITLE_LENGTH);
  const snippet = truncateText(collapsed || title, MAX_SNIPPET_LENGTH);

  const likes = finiteNumber(raw.like_count) ?? finiteNumber(raw.likes);
  const replies = finiteNumber(raw.reply_count) ?? finiteNumber(raw.replies);
  const reposts = finiteNumber(raw.repost_count) ?? finiteNumber(raw.reposts);
  const quotes = finiteNumber(raw.quote_count) ?? finiteNumber(raw.quotes);
  const engagement: NonNullable<ResultItem["engagement"]> = {};
  if (likes !== undefined) {
    engagement.likes = likes;
  }
  if (replies !== undefined) {
    engagement.comments = replies;
  }
  if (reposts !== undefined) {
    engagement.reposts = reposts;
  }
  if (quotes !== undefined) {
    engagement.raw = { quotes };
  }

  const mediaType = nonEmptyString(raw.media_type);
  const isQuotePost = typeof raw.is_quote_post === "boolean" ? raw.is_quote_post : undefined;
  const isReply = typeof raw.is_reply === "boolean" ? raw.is_reply : undefined;
  const metadata: Record<string, unknown> = {
    ...(code ? { shortcode: code } : {}),
    ...(mediaType ? { mediaType } : {}),
    ...(isQuotePost !== undefined ? { isQuotePost } : {}),
    ...(isReply !== undefined ? { isReply } : {}),
  };

  const item: ResultItem = {
    source: SOURCE,
    id: fallbackId,
    url,
    title,
    snippet,
    publishedAt,
    metadata,
  };
  if (handle || displayName) {
    item.author = {
      ...(handle ? { handle } : {}),
      ...(displayName ? { displayName } : {}),
    };
  }
  if (Object.keys(engagement).length > 0) {
    item.engagement = engagement;
  }
  return {
    item,
    key: postKey(id, code, url),
    hasCounts: [likes, replies, reposts, quotes].some((value) => value !== undefined),
  };
}

function mapApiRow(raw: Record<string, unknown>, index: number, ctx: SearchContext): ThreadsRow | undefined {
  const id = idString(raw.id) ?? "";
  const code = nonEmptyString(raw.shortcode) ?? "";
  const handle = nonEmptyString(raw.username) ?? "";
  const text = nonEmptyString(raw.text) ?? "";
  const url = buildPostUrl(raw.permalink, handle, code);
  if (!url) {
    return undefined;
  }
  const publishedAt = parseTimestamp(raw.timestamp);
  if (!publishedAt || !isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
    return undefined;
  }
  const fallbackId = id || code || `TH${index + 1}`;
  const collapsed = collapseWhitespace(text);
  const title = truncateText(collapsed || (handle ? `@${handle}` : "Threads post"), MAX_TITLE_LENGTH);
  const snippet = truncateText(collapsed || title, MAX_SNIPPET_LENGTH);
  const mediaType = nonEmptyString(raw.media_type);
  const metadata: Record<string, unknown> = {
    ...(code ? { shortcode: code } : {}),
    ...(mediaType ? { mediaType } : {}),
    ...(typeof raw.is_quote_post === "boolean" ? { isQuotePost: raw.is_quote_post } : {}),
    ...(typeof raw.is_reply === "boolean" ? { isReply: raw.is_reply } : {}),
  };

  const item: ResultItem = {
    source: SOURCE,
    id: fallbackId,
    url,
    title,
    snippet,
    publishedAt,
    metadata,
  };
  if (handle) {
    item.author = { handle };
  }
  return { item, key: postKey(id, code, url), hasCounts: false };
}

async function searchSc(queries: string[], ctx: SearchContext): Promise<PathOutcome> {
  const apiKey = nonEmptyString(ctx.config.SCRAPECREATORS_API_KEY);
  if (!apiKey) {
    return { ok: false, state: "auth-failed", detail: "missing SCRAPECREATORS_API_KEY" };
  }
  const headers = { ...REQUEST_HEADERS, "x-api-key": apiKey };
  for (const query of queries) {
    const url = new URL(SC_SEARCH_URL);
    url.searchParams.set("query", query);
    const outcome = await requestJson(url.toString(), ctx, headers);
    if (!outcome.ok) {
      return outcome;
    }
    const rawList = extractRawList(outcome.data);
    if (!rawList) {
      return { ok: false, state: "schema-drift", detail: "missing result array" };
    }
    const rows: ThreadsRow[] = [];
    rawList.forEach((raw, index) => {
      const row = mapScRow(raw, index, ctx);
      if (row) {
        rows.push(row);
      }
    });
    if (rows.length > 0) {
      return { ok: true, rows };
    }
  }
  return { ok: true, rows: [] };
}

async function searchApi(ctx: SearchContext): Promise<PathOutcome> {
  const token = nonEmptyString(ctx.config.THREADS_ACCESS_TOKEN);
  if (!token) {
    return { ok: false, state: "auth-failed", detail: "missing THREADS_ACCESS_TOKEN" };
  }
  const query = cleanQuery(ctx.query);
  if (!query) {
    return { ok: true, rows: [] };
  }
  const limit = Math.min(100, Math.max(20, ctx.limit * 2));
  const headers = { ...REQUEST_HEADERS, Authorization: `Bearer ${token}` };
  const searchTypes = ctx.depth === "quick" ? ["RECENT"] : ["RECENT", "TOP"];
  const rows: ThreadsRow[] = [];
  let failure: Failure | undefined;

  for (const searchType of searchTypes) {
    const url = new URL(GRAPH_SEARCH_URL);
    url.searchParams.set("q", query);
    url.searchParams.set("search_type", searchType);
    url.searchParams.set("fields", FIELDS);
    url.searchParams.set("limit", String(limit));
    const sinceEpoch = Math.max(MIN_SINCE_EPOCH, Math.floor(Date.parse(`${ctx.since}T00:00:00Z`) / 1000));
    let untilEpoch = Math.floor(Date.parse(`${ctx.until}T00:00:00Z`) / 1000) + 86_400;
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (untilEpoch > nowSeconds) {
      untilEpoch = nowSeconds;
    }
    if (Number.isFinite(sinceEpoch) && Number.isFinite(untilEpoch) && sinceEpoch < untilEpoch) {
      url.searchParams.set("since", String(sinceEpoch));
      url.searchParams.set("until", String(untilEpoch));
    }

    const outcome = await requestJson(url.toString(), ctx, headers);
    if (!outcome.ok) {
      failure = failure ?? outcome;
      continue;
    }
    if (!isRecord(outcome.data) || !Array.isArray(outcome.data.data)) {
      failure = failure ?? { ok: false, state: "schema-drift", detail: "missing or non-array data" };
      continue;
    }
    outcome.data.data.forEach((raw, index) => {
      if (!isRecord(raw)) {
        return;
      }
      const row = mapApiRow(raw, index, ctx);
      if (row) {
        rows.push(row);
      }
    });
  }

  if (rows.length > 0) {
    return { ok: true, rows };
  }
  if (failure) {
    return failure;
  }
  return { ok: true, rows: [] };
}

function mergeRows(paths: ThreadsRow[][]): ThreadsRow[] {
  const byKey = new Map<string, ThreadsRow>();
  const merged: ThreadsRow[] = [];
  for (const rows of paths) {
    for (const row of rows) {
      const existing = byKey.get(row.key);
      if (!existing) {
        byKey.set(row.key, row);
        merged.push(row);
        continue;
      }
      if (!existing.hasCounts && row.hasCounts) {
        const index = merged.indexOf(existing);
        if (index >= 0) {
          merged[index] = row;
        }
        byKey.set(row.key, row);
      }
    }
  }
  return merged;
}

function sortRows(rows: ThreadsRow[]): ThreadsRow[] {
  return [...rows].sort((a, b) => {
    const likesA = a.item.engagement?.likes ?? -1;
    const likesB = b.item.engagement?.likes ?? -1;
    if (likesB !== likesA) {
      return likesB - likesA;
    }
    const timeA = a.item.publishedAt ? Date.parse(a.item.publishedAt) : Number.NEGATIVE_INFINITY;
    const timeB = b.item.publishedAt ? Date.parse(b.item.publishedAt) : Number.NEGATIVE_INFINITY;
    if (timeB !== timeA) {
      return timeB - timeA;
    }
    return a.item.id.localeCompare(b.item.id);
  });
}

function rowsToResult(rows: ThreadsRow[], ctx: SearchContext): { items: ResultItem[]; status: SourceStatus } {
  const items = sortRows(rows)
    .slice(0, ctx.limit)
    .map((row) => row.item);
  return {
    items,
    status: {
      source: SOURCE,
      state: items.length > 0 ? "ok" : "no-results",
      attempted: true,
      itemCount: items.length,
    },
  };
}

export const threadsAdapter: Adapter = {
  name: SOURCE,
  displayName: "Threads",
  description: "Threads posts via ScrapeCreators or the official Graph API",
  aliases: ["th"],
  tier: 2,
  runtime: "any",
  requirements: {
    anyOf: [{ env: ["SCRAPECREATORS_API_KEY"] }, { env: ["THREADS_ACCESS_TOKEN"] }],
  },

  async search(ctx) {
    const hasSc = Boolean(nonEmptyString(ctx.config.SCRAPECREATORS_API_KEY));
    const hasApi = Boolean(nonEmptyString(ctx.config.THREADS_ACCESS_TOKEN));
    if (!hasSc && !hasApi) {
      return {
        items: [],
        status: {
          source: SOURCE,
          state: "skipped-unconfigured",
          attempted: false,
          detail: "missing env: SCRAPECREATORS_API_KEY or THREADS_ACCESS_TOKEN",
        },
      };
    }

    const scQueries = queryLadder(ctx.query);
    const scTask = hasSc ? searchSc(scQueries, ctx) : undefined;
    const apiTask = hasApi ? searchApi(ctx) : undefined;

    if (scTask && apiTask) {
      const [sc, api] = await Promise.all([scTask, apiTask]);
      if (!sc.ok && !api.ok) {
        return {
          items: [],
          status: {
            source: SOURCE,
            state: sc.state === api.state ? sc.state : "error",
            attempted: true,
            detail: `${sc.detail}; ${api.detail}`,
          },
        };
      }
      if (sc.ok) {
        if (api.ok) {
          return rowsToResult(mergeRows([sc.rows, api.rows]), ctx);
        }
        const rows = mergeRows([sc.rows]);
        const items = sortRows(rows)
          .slice(0, ctx.limit)
          .map((row) => row.item);
        return {
          items,
          status: {
            source: SOURCE,
            state: "partial",
            attempted: true,
            detail: items.length > 0 ? api.detail : `scrapecreators: 0 items; ${api.detail}`,
            itemCount: items.length,
          },
        };
      }
      if (api.ok) {
        const rows = mergeRows([api.rows]);
        const items = sortRows(rows)
          .slice(0, ctx.limit)
          .map((row) => row.item);
        return {
          items,
          status: {
            source: SOURCE,
            state: "partial",
            attempted: true,
            detail: items.length > 0 ? sc.detail : `graph: 0 items; ${sc.detail}`,
            itemCount: items.length,
          },
        };
      }
      return {
        items: [],
        status: { source: SOURCE, state: "error", attempted: true, detail: "all paths failed" },
      };
    }

    const outcome = await (scTask ?? apiTask);
    if (!outcome || !outcome.ok) {
      return {
        items: [],
        status: outcome ? failureStatus(outcome) : { source: SOURCE, state: "error", attempted: true },
      };
    }
    return rowsToResult(outcome.rows, ctx);
  },
};
