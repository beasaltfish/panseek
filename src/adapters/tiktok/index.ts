import { redact } from "../../core/config.js";
import { fetchWithRetry } from "../../core/http.js";
import type { Adapter, ResultItem, SearchContext, SourceStatus, WebResult } from "../../core/types.js";
import { isInWindow, parseIsoDate } from "../../core/window.js";

const SOURCE = "tiktok";
const SCRAPECREATORS_SEARCH_URL = "https://api.scrapecreators.com/v1/tiktok/search/keyword";
const TIKTOK_VIDEO_URL_RE = /https?:\/\/(?:www\.|m\.)?tiktok\.com\/@([^/]+)\/video\/(\d+)/i;
const UPLOAD_DATE_RE = /^(\d{4})(\d{2})(\d{2})$/;
const MAX_TITLE_LENGTH = 120;
const MAX_SNIPPET_LENGTH = 500;

interface DiscoveredVideo {
  id: string;
  handle: string;
  url: string;
  row: WebResult;
}

function isAbortError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "name" in err && err.name === "AbortError";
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

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

function extractTitleAndSnippet(rawText: string, fallbackTitle: string): { title: string; snippet: string } {
  const firstLine =
    rawText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  const cleaned = rawText.replace(/\s+/g, " ").trim();
  const title = truncateText(firstLine || cleaned || fallbackTitle, MAX_TITLE_LENGTH);
  const snippet = truncateText(cleaned || fallbackTitle, MAX_SNIPPET_LENGTH);
  return { title, snippet };
}

function validateHttpUrl(raw: unknown): string | undefined {
  const candidate = nonEmptyString(raw);
  if (!candidate) {
    return undefined;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return candidate;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function parseTimestamp(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value > 1e11 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  const str = nonEmptyString(value);
  if (!str) {
    return undefined;
  }
  if (!parseIsoDate(str)) {
    return undefined;
  }
  return str;
}

function parseUploadDateIso(value: unknown): string | undefined {
  const str = nonEmptyString(value);
  if (!str) {
    return undefined;
  }
  const match = UPLOAD_DATE_RE.exec(str);
  if (!match) {
    return undefined;
  }
  const yearStr = match[1];
  const monthStr = match[2];
  const dayStr = match[3];
  if (!yearStr || !monthStr || !dayStr) {
    return undefined;
  }
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return undefined;
  }
  return `${yearStr}-${monthStr}-${dayStr}T00:00:00.000Z`;
}

function safeErrorDetail(err: unknown, config: Record<string, string | undefined>): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redact(raw, config);
}

function fail(status: Omit<SourceStatus, "source">): { items: ResultItem[]; status: SourceStatus } {
  return { items: [], status: { source: SOURCE, ...status } };
}

function extractScrapeCreatorsList(payload: unknown): Record<string, unknown>[] | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const obj = payload as Record<string, unknown>;
  let rawList: unknown;
  if (Array.isArray(obj.search_item_list)) {
    rawList = obj.search_item_list;
  } else if (Array.isArray(obj.data)) {
    rawList = obj.data;
  } else if (Array.isArray(obj.videos)) {
    rawList = obj.videos;
  } else {
    return null;
  }

  const out: Record<string, unknown>[] = [];
  for (const entry of rawList as unknown[]) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const aweme = record.aweme_info;
    if (aweme && typeof aweme === "object" && !Array.isArray(aweme)) {
      out.push(aweme as Record<string, unknown>);
    } else {
      out.push(record);
    }
  }
  return out;
}

function mapScrapeCreatorsVideo(video: Record<string, unknown>, ctx: SearchContext): ResultItem | undefined {
  const id = idString(video.aweme_id) ?? idString(video.id);
  if (!id) {
    return undefined;
  }

  const publishedAt = parseTimestamp(video.create_time);
  if (!isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
    return undefined;
  }

  const authorObj =
    video.author && typeof video.author === "object" && !Array.isArray(video.author)
      ? (video.author as Record<string, unknown>)
      : undefined;
  const handle = nonEmptyString(authorObj?.unique_id);
  const displayName = nonEmptyString(authorObj?.nickname);

  const validUrl = validateHttpUrl(video.share_url) ?? validateHttpUrl(video.url);
  const url =
    validUrl ?? (handle ? `https://www.tiktok.com/@${encodeURIComponent(handle)}/video/${id}` : undefined);
  if (!url) {
    return undefined;
  }

  const desc = typeof video.desc === "string" ? video.desc : "";
  const fallbackTitle = handle ? `TikTok video by @${handle}` : `TikTok video ${id}`;
  const { title, snippet } = extractTitleAndSnippet(desc, fallbackTitle);

  const stats =
    video.statistics && typeof video.statistics === "object" && !Array.isArray(video.statistics)
      ? (video.statistics as Record<string, unknown>)
      : undefined;
  const views = finiteNumber(stats?.play_count);
  const likes = finiteNumber(stats?.digg_count);
  const comments = finiteNumber(stats?.comment_count);
  const reposts = finiteNumber(stats?.share_count);

  const engagement: NonNullable<ResultItem["engagement"]> = {};
  if (views !== undefined) {
    engagement.views = views;
  }
  if (likes !== undefined) {
    engagement.likes = likes;
  }
  if (comments !== undefined) {
    engagement.comments = comments;
  }
  if (reposts !== undefined) {
    engagement.reposts = reposts;
  }

  const item: ResultItem = {
    source: SOURCE,
    id,
    url,
    title,
    snippet,
  };
  if (handle || displayName) {
    item.author = {
      ...(handle ? { handle } : {}),
      ...(displayName ? { displayName } : {}),
    };
  }
  if (publishedAt) {
    item.publishedAt = publishedAt;
  }
  if (Object.keys(engagement).length > 0) {
    item.engagement = engagement;
  }
  return item;
}

async function searchViaScrapeCreators(
  apiKey: string,
  ctx: SearchContext,
): Promise<{ items: ResultItem[]; status: SourceStatus }> {
  const searchUrl = `${SCRAPECREATORS_SEARCH_URL}?query=${encodeURIComponent(ctx.query)}`;
  let res: Response;
  try {
    res = await fetchWithRetry(ctx.fetch, searchUrl, {
      headers: {
        "x-api-key": apiKey,
        Accept: "application/json",
      },
      signal: ctx.signal,
    });
  } catch (err) {
    if (ctx.signal.aborted || isAbortError(err)) {
      return fail({ state: "timeout", attempted: true, detail: "aborted" });
    }
    return fail({ state: "unreachable", attempted: true, detail: safeErrorDetail(err, ctx.config) });
  }

  if (ctx.signal.aborted) {
    return fail({ state: "timeout", attempted: true, detail: "aborted" });
  }

  if (res.status === 401 || res.status === 403) {
    return fail({
      state: "auth-failed",
      attempted: true,
      detail: `tiktok: ScrapeCreators authentication failed (HTTP ${res.status})`,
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

  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    return fail({ state: "schema-drift", attempted: true, detail: "invalid JSON response" });
  }

  const list = extractScrapeCreatorsList(payload);
  if (!list) {
    return fail({
      state: "schema-drift",
      attempted: true,
      detail: "expected search_item_list, data, or videos array",
    });
  }

  const items: ResultItem[] = [];
  for (const video of list) {
    const mapped = mapScrapeCreatorsVideo(video, ctx);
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
}

function discoverVideos(rows: WebResult[], limit: number): DiscoveredVideo[] {
  const seen = new Set<string>();
  const discovered: DiscoveredVideo[] = [];

  for (const row of rows) {
    const match = TIKTOK_VIDEO_URL_RE.exec(row.url);
    const matchedUrl = match?.[0];
    const handle = match?.[1];
    const id = match?.[2];
    if (!matchedUrl || !handle || !id) {
      continue;
    }
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    discovered.push({ id, handle, url: matchedUrl, row });
    if (discovered.length >= limit) {
      break;
    }
  }

  return discovered;
}

function mapEnrichedYtdlpVideo(
  entry: DiscoveredVideo,
  data: Record<string, unknown>,
  ctx: SearchContext,
  windowIncludesToday: boolean,
): ResultItem | undefined {
  const publishedAt = parseTimestamp(data.timestamp) ?? parseUploadDateIso(data.upload_date);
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

  const id = idString(data.id) ?? entry.id;
  const url = validateHttpUrl(data.webpage_url) ?? entry.url;
  const rawTitle = nonEmptyString(data.title);
  const rawDesc = nonEmptyString(data.description);
  const fallbackTitle = nonEmptyString(entry.row.title) ?? `TikTok video by @${entry.handle}`;
  const title = truncateText(
    rawTitle ?? rawDesc?.split(/\r?\n/)[0]?.trim() ?? fallbackTitle,
    MAX_TITLE_LENGTH,
  );
  const snippet = truncateText(
    (rawDesc ?? rawTitle ?? nonEmptyString(entry.row.snippet) ?? fallbackTitle).replace(/\s+/g, " ").trim(),
    MAX_SNIPPET_LENGTH,
  );

  const handle = nonEmptyString(data.uploader_id) ?? entry.handle;
  const displayName = nonEmptyString(data.uploader);

  const views = finiteNumber(data.view_count);
  const likes = finiteNumber(data.like_count);
  const comments = finiteNumber(data.comment_count);
  const reposts = finiteNumber(data.repost_count);

  const engagement: NonNullable<ResultItem["engagement"]> = {};
  if (views !== undefined) {
    engagement.views = views;
  }
  if (likes !== undefined) {
    engagement.likes = likes;
  }
  if (comments !== undefined) {
    engagement.comments = comments;
  }
  if (reposts !== undefined) {
    engagement.reposts = reposts;
  }

  const metadata: Record<string, unknown> = { enriched: true };
  if (dateUnknown) {
    metadata.dateUnknown = true;
  }

  const item: ResultItem = {
    source: SOURCE,
    id,
    url,
    title,
    snippet,
    author: {
      handle,
      ...(displayName ? { displayName } : {}),
    },
    metadata,
  };
  if (publishedAt) {
    item.publishedAt = publishedAt;
  }
  if (Object.keys(engagement).length > 0) {
    item.engagement = engagement;
  }
  return item;
}

function mapFallbackWebRow(
  entry: DiscoveredVideo,
  ctx: SearchContext,
  windowIncludesToday: boolean,
): ResultItem | undefined {
  const publishedAt = nonEmptyString(entry.row.publishedAt);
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

  const metadata: Record<string, unknown> = { enriched: false };
  if (dateUnknown) {
    metadata.dateUnknown = true;
  }

  const title = truncateText(
    nonEmptyString(entry.row.title) ?? `TikTok video by @${entry.handle}`,
    MAX_TITLE_LENGTH,
  );
  const snippet = truncateText(
    (nonEmptyString(entry.row.snippet) ?? title).replace(/\s+/g, " ").trim(),
    MAX_SNIPPET_LENGTH,
  );

  const item: ResultItem = {
    source: SOURCE,
    id: entry.id,
    url: entry.url,
    title,
    snippet,
    author: { handle: entry.handle },
    metadata,
  };
  if (publishedAt) {
    item.publishedAt = publishedAt;
  }
  return item;
}

async function searchViaKeylessFallback(
  ctx: SearchContext,
): Promise<{ items: ResultItem[]; status: SourceStatus }> {
  if (!ctx.exec) {
    return fail({
      state: "skipped-unconfigured",
      attempted: false,
      itemCount: 0,
      detail: "missing env: SCRAPECREATORS_API_KEY or binary: yt-dlp",
    });
  }

  if (ctx.signal.aborted) {
    return fail({ state: "timeout", attempted: true, detail: "aborted" });
  }

  const discoveryCount = Math.min(40, Math.max(10, ctx.limit * 2));
  const outcome = await ctx.webSearch(ctx.query, {
    count: discoveryCount,
    site: "tiktok.com",
  });

  if (ctx.signal.aborted) {
    return fail({ state: "timeout", attempted: true, detail: "aborted" });
  }

  if (outcome.items.length === 0) {
    if (outcome.state === "ok" || outcome.state === "no-results") {
      return {
        items: [],
        status: {
          source: SOURCE,
          state: "no-results",
          attempted: true,
          itemCount: 0,
        },
      };
    }
    return fail({
      state: outcome.state,
      attempted: true,
      ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}),
    });
  }

  const discovered = discoverVideos(outcome.items, ctx.limit);
  if (discovered.length === 0) {
    if (outcome.state === "partial") {
      return {
        items: [],
        status: {
          source: SOURCE,
          state: "partial",
          attempted: true,
          itemCount: 0,
          ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}),
        },
      };
    }
    return {
      items: [],
      status: {
        source: SOURCE,
        state: "no-results",
        attempted: true,
        itemCount: 0,
      },
    };
  }

  const windowIncludesToday = ctx.since <= ctx.today && ctx.today <= ctx.until;
  const items: ResultItem[] = [];
  let enrichmentFailed = false;
  let failedCount = 0;
  let lastErrorDetail = "";

  for (const entry of discovered) {
    if (ctx.signal.aborted) {
      return fail({ state: "timeout", attempted: true, detail: "aborted" });
    }

    let execRes: { stdout: string; stderr: string; code: number } | undefined;
    try {
      execRes = await ctx.exec("yt-dlp", [entry.url, "--dump-json", "--skip-download", "--no-warnings"], {
        signal: ctx.signal,
      });
    } catch (err) {
      if (ctx.signal.aborted || isAbortError(err)) {
        return fail({ state: "timeout", attempted: true, detail: "aborted" });
      }
      enrichmentFailed = true;
      failedCount += 1;
      lastErrorDetail = safeErrorDetail(err, ctx.config);
    }

    let parsed: Record<string, unknown> | undefined;
    if (execRes) {
      if (ctx.signal.aborted && execRes.code !== 0) {
        return fail({ state: "timeout", attempted: true, detail: "aborted" });
      }
      if (execRes.code !== 0) {
        enrichmentFailed = true;
        failedCount += 1;
        const stderr = redact(execRes.stderr.trim(), ctx.config);
        lastErrorDetail = stderr || `yt-dlp exited with code ${execRes.code}`;
      } else {
        try {
          const json: unknown = JSON.parse(execRes.stdout.trim());
          if (json && typeof json === "object" && !Array.isArray(json)) {
            parsed = json as Record<string, unknown>;
          } else {
            enrichmentFailed = true;
            failedCount += 1;
            lastErrorDetail = "yt-dlp returned non-object JSON";
          }
        } catch {
          enrichmentFailed = true;
          failedCount += 1;
          lastErrorDetail = "yt-dlp returned invalid JSON";
        }
      }
    }

    if (parsed) {
      const mapped = mapEnrichedYtdlpVideo(entry, parsed, ctx, windowIncludesToday);
      if (mapped) {
        items.push(mapped);
      }
    } else if (windowIncludesToday) {
      const fallback = mapFallbackWebRow(entry, ctx, windowIncludesToday);
      if (fallback) {
        items.push(fallback);
      }
    }
  }

  if (failedCount === discovered.length && items.length === 0) {
    return fail({
      state: "error",
      attempted: true,
      itemCount: 0,
      detail: lastErrorDetail
        ? `yt-dlp enrichment failed for all ${discovered.length} video(s): ${lastErrorDetail}`
        : `yt-dlp enrichment failed for all ${discovered.length} video(s)`,
    });
  }

  if (enrichmentFailed || outcome.state === "partial") {
    const parts: string[] = [];
    if (outcome.detail) {
      parts.push(outcome.detail);
    }
    if (enrichmentFailed) {
      parts.push(
        lastErrorDetail
          ? `yt-dlp enrichment failed for ${failedCount}/${discovered.length} video(s): ${lastErrorDetail}`
          : `yt-dlp enrichment failed for ${failedCount}/${discovered.length} video(s)`,
      );
    }
    return {
      items,
      status: {
        source: SOURCE,
        state: "partial",
        attempted: true,
        itemCount: items.length,
        ...(parts.length > 0 ? { detail: parts.join("; ") } : {}),
      },
    };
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
}

export const tiktokAdapter: Adapter = {
  name: SOURCE,
  displayName: "TikTok",
  description: "TikTok videos via ScrapeCreators API or keyless web discovery + yt-dlp",
  aliases: ["tt"],
  tier: 2,
  runtime: "any",
  defaultTimeoutMs: 120_000,
  requirements: {
    anyOf: [{ env: ["SCRAPECREATORS_API_KEY"] }, { binaries: ["yt-dlp"] }],
  },

  async search(ctx) {
    const apiKey = nonEmptyString(ctx.config.SCRAPECREATORS_API_KEY);
    if (apiKey) {
      return searchViaScrapeCreators(apiKey, ctx);
    }
    return searchViaKeylessFallback(ctx);
  },
};
