import { redact } from "../../core/config.js";
import { ResponseTooLargeError, fetchWithRetry, readJsonCapped, readTextCapped } from "../../core/http.js";
import type {
  Adapter,
  ResultItem,
  SearchContext,
  SourceState,
  SourceStatus,
  WebResult,
} from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const SOURCE = "instagram";
const SC_SEARCH_URL = "https://api.scrapecreators.com/v2/instagram/reels/search";
const MAX_TITLE_LENGTH = 120;
const MAX_SNIPPET_LENGTH = 500;
const MAX_FALLBACK_CANDIDATES = 8;
const REQUEST_HEADERS = { Accept: "application/json", "User-Agent": "panseek" };
const HASHTAG_RE = /#([\p{L}\p{N}_]+)/gu;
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

type Failure = { ok: false; state: SourceState; detail: string; httpStatus?: number };
type ScOutcome = { ok: true; rows: InstanceRow[]; cleanNoResults?: boolean } | Failure;
type JsonOutcome = { ok: true; data: unknown; status: number; cleanNoResults?: boolean } | Failure;

interface InstanceRow {
  item: ResultItem;
  key: string;
  views: number;
  likes: number;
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
  if (/^\d+$/.test(raw)) {
    const numeric = Number(raw);
    const ms = numeric > 1e11 ? numeric : numeric * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function cleanQuery(query: string): string {
  const words = query
    .replace(/["()]/g, " ")
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => word.length > 0 && !NOISE_WORDS.has(word.toLowerCase()));
  return words.slice(0, 3).join(" ");
}

function hashtagForm(query: string): string {
  return query.replace(/\s+/g, "").toLowerCase();
}

function failureStatus(failure: Failure, includeStatus = false): SourceStatus {
  const detail =
    includeStatus && failure.httpStatus !== undefined && !failure.detail.includes(String(failure.httpStatus))
      ? `${failure.detail} (HTTP ${failure.httpStatus})`
      : failure.detail;
  return { source: SOURCE, state: failure.state, attempted: true, detail };
}

async function requestScJson(url: string, ctx: SearchContext, apiKey: string): Promise<JsonOutcome> {
  let res: Response;
  try {
    res = await fetchWithRetry(ctx.fetch, url, {
      headers: { ...REQUEST_HEADERS, "x-api-key": apiKey },
      signal: ctx.signal,
    });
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

  if (res.status === 404) {
    let bodyText = "";
    try {
      bodyText = await readTextCapped(res);
    } catch {
      bodyText = "";
    }
    let payload: unknown;
    try {
      payload = bodyText ? JSON.parse(bodyText) : undefined;
    } catch {
      payload = undefined;
    }
    if (
      isRecord(payload) &&
      payload.error === "not_found" &&
      typeof payload.message === "string" &&
      payload.message.trim().toLowerCase().startsWith("no reels found for that query")
    ) {
      return { ok: true, data: { reels: [] }, status: 404, cleanNoResults: true };
    }
    return { ok: false, state: "error", detail: "HTTP 404", httpStatus: 404 };
  }
  if (res.status === 402) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, state: "error", detail: "HTTP 402 (credits exhausted)", httpStatus: 402 };
  }
  if (res.status === 429) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, state: "rate-limited", detail: "HTTP 429", httpStatus: 429 };
  }
  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, state: "auth-failed", detail: `HTTP ${res.status}`, httpStatus: res.status };
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, state: "error", detail: `HTTP ${res.status}`, httpStatus: res.status };
  }

  try {
    return { ok: true, data: await readJsonCapped(res), status: res.status };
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

function extractRawList(data: unknown): Record<string, unknown>[] | undefined {
  if (!isRecord(data)) {
    return undefined;
  }
  for (const key of ["reels", "items", "data"]) {
    const value = data[key];
    if (Array.isArray(value)) {
      return value.filter((row): row is Record<string, unknown> => isRecord(row));
    }
  }
  return undefined;
}

function extractHashtags(text: string): string[] {
  const tags: string[] = [];
  for (const match of text.matchAll(HASHTAG_RE)) {
    const tag = match[1];
    if (tag && !tags.includes(tag)) {
      tags.push(tag);
    }
  }
  return tags;
}

function captionText(raw: Record<string, unknown>): string {
  const caption = raw.caption;
  if (isRecord(caption)) {
    return nonEmptyString(caption.text) ?? "";
  }
  return nonEmptyString(caption) ?? nonEmptyString(raw.desc) ?? nonEmptyString(raw.text) ?? "";
}

function makeInstagramRow(params: {
  id: string;
  shortcode: string;
  text: string;
  url: string;
  author: string;
  publishedAt: string;
  views?: number;
  likes?: number;
  comments?: number;
  duration?: string;
  source: "scrapecreators" | "yt-dlp";
}): InstanceRow {
  const collapsed = collapseWhitespace(params.text);
  const firstLine =
    params.text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  const title = truncateText(
    firstLine || (params.author ? `@${params.author}` : "Instagram reel"),
    MAX_TITLE_LENGTH,
  );
  const snippet = truncateText(collapsed || title, MAX_SNIPPET_LENGTH);
  const hashtags = extractHashtags(params.text);

  const engagement: NonNullable<ResultItem["engagement"]> = {};
  if (params.views !== undefined) {
    engagement.views = params.views;
  }
  if (params.likes !== undefined) {
    engagement.likes = params.likes;
  }
  if (params.comments !== undefined) {
    engagement.comments = params.comments;
  }

  const metadata: Record<string, unknown> = {
    ...(params.shortcode ? { shortcode: params.shortcode } : {}),
    ...(params.duration ? { duration: params.duration } : {}),
    ...(hashtags.length > 0 ? { hashtags } : {}),
    source: params.source,
  };

  const item: ResultItem = {
    source: SOURCE,
    id: params.id,
    url: params.url,
    title,
    snippet,
    publishedAt: params.publishedAt,
    metadata,
  };
  if (params.author) {
    item.author = { handle: params.author };
  }
  if (Object.keys(engagement).length > 0) {
    item.engagement = engagement;
  }
  return {
    item,
    key: params.shortcode || params.id || params.url,
    views: params.views ?? 0,
    likes: params.likes ?? 0,
  };
}

function mapScRow(raw: Record<string, unknown>, index: number, ctx: SearchContext): InstanceRow | undefined {
  const id = idString(raw.id) ?? idString(raw.pk) ?? "";
  const shortcode = nonEmptyString(raw.shortcode) ?? nonEmptyString(raw.code) ?? "";
  const text = captionText(raw);
  const ownerRaw = raw.owner ?? raw.user;
  const owner = isRecord(ownerRaw) ? ownerRaw : undefined;
  const author = nonEmptyString(owner?.username) ?? (typeof ownerRaw === "string" ? ownerRaw.trim() : "");
  const rawUrl = nonEmptyString(raw.url);
  const url =
    rawUrl && /^https?:\/\//i.test(rawUrl)
      ? rawUrl
      : shortcode
        ? `https://www.instagram.com/reel/${encodeURIComponent(shortcode)}`
        : undefined;
  if (!url) {
    return undefined;
  }
  const publishedAt = parseTimestamp(raw.taken_at ?? raw.timestamp);
  if (!publishedAt || !isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
    return undefined;
  }
  const views =
    finiteNumber(raw.video_play_count) ?? finiteNumber(raw.video_view_count) ?? finiteNumber(raw.play_count);
  const likes = finiteNumber(raw.like_count);
  const comments = finiteNumber(raw.comment_count);
  const duration = idString(raw.video_duration);
  const fallbackId = id || shortcode || `IG${index + 1}`;
  return makeInstagramRow({
    id: fallbackId,
    shortcode,
    text,
    url,
    author,
    publishedAt,
    views,
    likes,
    comments,
    duration,
    source: "scrapecreators",
  });
}

function parseScRows(data: unknown, ctx: SearchContext): InstanceRow[] | undefined {
  const rawList = extractRawList(data);
  if (!rawList) {
    return undefined;
  }
  const rows: InstanceRow[] = [];
  rawList.forEach((raw, index) => {
    const row = mapScRow(raw, index, ctx);
    if (row) {
      rows.push(row);
    }
  });
  return rows;
}

async function searchSc(query: string, ctx: SearchContext, apiKey: string): Promise<ScOutcome> {
  const url = new URL(SC_SEARCH_URL);
  url.searchParams.set("query", query);
  const outcome = await requestScJson(url.toString(), ctx, apiKey);
  if (!outcome.ok) {
    return outcome;
  }
  if (outcome.cleanNoResults) {
    return { ok: true, rows: [], cleanNoResults: true };
  }
  const rows = parseScRows(outcome.data, ctx);
  if (rows === undefined) {
    return { ok: false, state: "schema-drift", detail: "missing result array" };
  }
  return { ok: true, rows };
}

function validInstagramUrl(raw: string): string | undefined {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== "instagram.com" && !host.endsWith(".instagram.com")) {
      return undefined;
    }
    if (!/^\/(?:reel|reels|p)\//i.test(parsed.pathname)) {
      return undefined;
    }
    return raw;
  } catch {
    return undefined;
  }
}

async function discoverFallbackCandidates(
  query: string,
  ctx: SearchContext,
): Promise<{ urls: string[]; failure?: Failure }> {
  if (!ctx.webSearch) {
    return { urls: [], failure: { ok: false, state: "unreachable", detail: "webSearch unavailable" } };
  }
  const terms = cleanQuery(query) || query.trim();
  const queries = [`${terms} site:instagram.com/reel`, `${terms} site:instagram.com/p`];
  const results = await Promise.all(
    queries.map(async (q) => {
      try {
        return await ctx.webSearch(q, { count: Math.min(20, Math.max(10, ctx.limit * 2)) });
      } catch (err) {
        return {
          items: [] as WebResult[],
          state: "unreachable" as const,
          detail: err instanceof Error ? err.message : String(err),
        };
      }
    }),
  );
  const urls: string[] = [];
  for (const result of results) {
    for (const item of result.items) {
      const valid = validInstagramUrl(item.url);
      if (valid && !urls.includes(valid)) {
        urls.push(valid);
      }
    }
  }
  if (urls.length > 0) {
    return { urls };
  }
  const failed = results.find((result) => result.state !== "no-results");
  return {
    urls: [],
    failure: failed
      ? {
          ok: false,
          state: failed.state,
          detail: failed.detail ?? "web discovery failed",
        }
      : undefined,
  };
}

type YtdlpOutcome = { kind: "row"; row: InstanceRow } | { kind: "filtered" } | { kind: "invalid" };

function parseYtdlpJson(stdout: string, sourceUrl: string, ctx: SearchContext): YtdlpOutcome {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { kind: "invalid" };
  }
  if (!isRecord(parsed)) {
    return { kind: "invalid" };
  }
  const shortcode = nonEmptyString(parsed.id) ?? "";
  const id = shortcode || idString(parsed.id) || sourceUrl;
  const text = nonEmptyString(parsed.description) ?? nonEmptyString(parsed.title) ?? "";
  const publishedAt = parseTimestamp(parsed.timestamp);
  if (!publishedAt || !isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
    return { kind: "filtered" };
  }
  const rawUrl = nonEmptyString(parsed.webpage_url);
  const url =
    (rawUrl ? validInstagramUrl(rawUrl) : undefined) ??
    (shortcode ? `https://www.instagram.com/reel/${encodeURIComponent(shortcode)}` : sourceUrl);
  const author = nonEmptyString(parsed.uploader) ?? nonEmptyString(parsed.channel) ?? "";
  const durationSeconds = finiteNumber(parsed.duration);
  const row = makeInstagramRow({
    id,
    shortcode,
    text,
    url,
    author,
    publishedAt,
    views: finiteNumber(parsed.view_count),
    likes: finiteNumber(parsed.like_count),
    comments: finiteNumber(parsed.comment_count),
    duration: durationSeconds !== undefined ? formatDuration(durationSeconds) : undefined,
    source: "yt-dlp",
  });
  return { kind: "row", row };
}

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

async function searchFallback(
  query: string,
  ctx: SearchContext,
): Promise<{ items: ResultItem[]; status: SourceStatus }> {
  if (!ctx.exec) {
    return {
      items: [],
      status: { source: SOURCE, state: "error", attempted: true, detail: "yt-dlp unavailable" },
    };
  }
  if (ctx.signal.aborted) {
    return {
      items: [],
      status: { source: SOURCE, state: "timeout", attempted: true, detail: "aborted" },
    };
  }
  const discovery = await discoverFallbackCandidates(query, ctx);
  if (ctx.signal.aborted) {
    return {
      items: [],
      status: { source: SOURCE, state: "timeout", attempted: true, detail: "aborted" },
    };
  }
  if (discovery.urls.length === 0) {
    if (discovery.failure) {
      return { items: [], status: failureStatus(discovery.failure) };
    }
    return {
      items: [],
      status: { source: SOURCE, state: "no-results", attempted: true, itemCount: 0 },
    };
  }

  const candidates = discovery.urls.slice(0, MAX_FALLBACK_CANDIDATES);
  const rows: InstanceRow[] = [];
  let parsedAny = false;
  let lastFailure: Failure | undefined;

  for (const url of candidates) {
    if (ctx.signal.aborted) {
      lastFailure = { ok: false, state: "timeout", detail: "aborted" };
      break;
    }
    try {
      const result = await ctx.exec("yt-dlp", ["-J", "--skip-download", "--no-warnings", url], {
        timeoutMs: 15_000,
        signal: ctx.signal,
      });
      if (ctx.signal.aborted && (!result || result.code !== 0)) {
        lastFailure = { ok: false, state: "timeout", detail: "aborted" };
        break;
      }
      if (!result || result.code !== 0) {
        lastFailure = { ok: false, state: "unreachable", detail: "yt-dlp failed" };
        continue;
      }
      const parsed = parseYtdlpJson(result.stdout, url, ctx);
      if (parsed.kind === "row") {
        parsedAny = true;
        rows.push(parsed.row);
      } else if (parsed.kind === "filtered") {
        parsedAny = true;
      } else {
        lastFailure = { ok: false, state: "schema-drift", detail: "yt-dlp invalid metadata" };
      }
    } catch (err) {
      if (ctx.signal.aborted || isAbortError(err)) {
        lastFailure = { ok: false, state: "timeout", detail: "aborted" };
        break;
      }
      lastFailure = {
        ok: false,
        state: "unreachable",
        detail: redact(err instanceof Error ? err.message : String(err), ctx.config),
      };
    }
  }

  if (rows.length === 0) {
    if (ctx.signal.aborted) {
      return {
        items: [],
        status: { source: SOURCE, state: "timeout", attempted: true, detail: "aborted" },
      };
    }
    if (!parsedAny) {
      return {
        items: [],
        status: failureStatus(lastFailure ?? { ok: false, state: "unreachable", detail: "yt-dlp failed" }),
      };
    }
    return {
      items: [],
      status: { source: SOURCE, state: "no-results", attempted: true, itemCount: 0 },
    };
  }
  return rowsToResult(rows, ctx);
}

function mergeRows(rows: InstanceRow[]): InstanceRow[] {
  const byKey = new Map<string, InstanceRow>();
  const merged: InstanceRow[] = [];
  for (const row of rows) {
    if (!byKey.has(row.key)) {
      byKey.set(row.key, row);
      merged.push(row);
    }
  }
  return merged;
}

function rowsToResult(
  rows: InstanceRow[],
  ctx: SearchContext,
): { items: ResultItem[]; status: SourceStatus } {
  const sorted = [...mergeRows(rows)].sort((a, b) => {
    if (b.views !== a.views) {
      return b.views - a.views;
    }
    if (b.likes !== a.likes) {
      return b.likes - a.likes;
    }
    return a.item.id.localeCompare(b.item.id);
  });
  const items = sorted.slice(0, ctx.limit).map((row) => row.item);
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

export const instagramAdapter: Adapter = {
  name: SOURCE,
  displayName: "Instagram",
  description: "Instagram Reels via ScrapeCreators with web discovery + yt-dlp fallback",
  aliases: ["ig", "reels"],
  tier: 2,
  runtime: "any",
  defaultTimeoutMs: 120_000,
  requirements: {
    anyOf: [{ env: ["SCRAPECREATORS_API_KEY"] }, { binaries: ["yt-dlp"] }],
  },

  async search(ctx) {
    const apiKey = nonEmptyString(ctx.config.SCRAPECREATORS_API_KEY);
    if (apiKey) {
      const query = cleanQuery(ctx.query);
      if (!query) {
        return {
          items: [],
          status: { source: SOURCE, state: "no-results", attempted: true, itemCount: 0 },
        };
      }
      let outcome = await searchSc(query, ctx, apiKey);
      if (!outcome.ok && outcome.httpStatus === 500 && query.includes(" ")) {
        outcome = await searchSc(hashtagForm(query), ctx, apiKey);
      }
      if (outcome.ok) {
        if (outcome.cleanNoResults) {
          return {
            items: [],
            status: { source: SOURCE, state: "no-results", attempted: true, itemCount: 0 },
          };
        }
        return rowsToResult(outcome.rows, ctx);
      }
      if (outcome.httpStatus === 402) {
        const fallback = await searchFallback(ctx.query, ctx);
        if (fallback.items.length > 0 || fallback.status.state === "no-results") {
          return fallback;
        }
        return { items: [], status: failureStatus(outcome, true) };
      }
      return { items: [], status: failureStatus(outcome) };
    }

    return searchFallback(ctx.query, ctx);
  },
};
