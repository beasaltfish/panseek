import { load } from "cheerio/slim";
import { redact } from "../../core/config.js";
import { ResponseTooLargeError, fetchWithRetry, readJsonCapped } from "../../core/http.js";
import { rankByRelevanceAndEngagement } from "../../core/rank.js";
import type { Adapter, ResultItem, SearchContext, SourceState, SourceStatus } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const SOURCE = "bilibili";
const SEARCH_URL = "https://api.bilibili.com/x/web-interface/search/type";
const REPLIES_URL = "https://api.bilibili.com/x/v2/reply/main";
const VIDEO_URL = "https://www.bilibili.com/video/";
const BVID_RE = /^BV[a-zA-Z0-9]+$/;
const MAX_TITLE_LENGTH = 120;
const MAX_SNIPPET_LENGTH = 500;
const TOP_COMMENT_VIDEOS = 3;
const TOP_COMMENTS = 5;
const REQUEST_HEADERS = {
  Accept: "application/json",
  "User-Agent": "Mozilla/5.0 (compatible; panseek)",
  Referer: "https://www.bilibili.com/",
};
const ENGAGEMENT_WEIGHTS = [
  ["likes", 0.4],
  ["comments", 0.3],
  ["views", 0.2],
  ["favorites", 0.1],
] as const;

type Failure = { ok: false; state: SourceState; detail: string };
type JsonOutcome = { ok: true; data: unknown } | Failure;

interface BilibiliRow {
  item: ResultItem;
  score: number;
  aid: string | undefined;
  authorId: string | undefined;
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

function numericValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number(value);
  }
  return undefined;
}

function rawNumber(value: unknown): string | undefined {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : nonEmptyString(value);
}

function cleanText(value: unknown): string {
  const raw = typeof value === "string" || typeof value === "number" ? String(value) : "";
  if (!raw) {
    return "";
  }
  return load(raw).text().replace(/\s+/g, " ").trim();
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

function epochSeconds(day: string, endOfDay = false): string | undefined {
  const ms = Date.parse(`${day}T${endOfDay ? "23:59:59" : "00:00:00"}Z`);
  return Number.isNaN(ms) ? undefined : String(Math.floor(ms / 1000));
}

function timestampToIso(value: unknown): string | undefined {
  const numeric = numericValue(value);
  if (numeric === undefined) {
    return undefined;
  }
  const ms = numeric > 1e11 ? numeric : numeric * 1000;
  const date = new Date(ms);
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

async function requestJson(url: string, ctx: SearchContext): Promise<JsonOutcome> {
  let res: Response;
  try {
    res = await fetchWithRetry(ctx.fetch, url, {
      headers: REQUEST_HEADERS,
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
  return query.replace(/"/g, " ").replace(/\s+/g, " ").trim();
}

function engagementMix(engagement: ResultItem["engagement"] | undefined): number {
  const raw = engagement?.raw;
  let score = 0;
  for (const [field, weight] of ENGAGEMENT_WEIGHTS) {
    const value =
      field === "likes"
        ? engagement?.likes
        : field === "comments"
          ? engagement?.comments
          : field === "views"
            ? engagement?.views
            : raw?.favorites;
    score += weight * Math.log1p(value ?? 0);
  }
  return score;
}

function mapVideo(row: Record<string, unknown>, ctx: SearchContext): BilibiliRow | undefined {
  const bvid = nonEmptyString(row.bvid);
  if (!bvid || !BVID_RE.test(bvid)) {
    return undefined;
  }
  const publishedAt = timestampToIso(row.pubdate);
  if (!publishedAt || !isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
    return undefined;
  }
  const rawTitle = cleanText(row.title);
  const description = cleanText(row.description);
  if (!rawTitle && !description) {
    return undefined;
  }
  const title = truncateText(rawTitle || description, MAX_TITLE_LENGTH);
  const snippet = truncateText(description || title, MAX_SNIPPET_LENGTH);

  const authorName = nonEmptyString(row.author);
  const authorId = rawNumber(row.mid);
  const aid = rawNumber(row.aid);

  const engagement: NonNullable<ResultItem["engagement"]> = {};
  const likes = numericValue(row.like);
  const comments = numericValue(row.reply) ?? numericValue(row.comment);
  const views = numericValue(row.play);
  const favorites = numericValue(row.favorite);
  const danmaku = numericValue(row.video_review);
  if (likes !== undefined) {
    engagement.likes = likes;
  }
  if (comments !== undefined) {
    engagement.comments = comments;
  }
  if (views !== undefined) {
    engagement.views = views;
  }
  if (favorites !== undefined || danmaku !== undefined) {
    engagement.raw = {
      ...(favorites !== undefined ? { favorites } : {}),
      ...(danmaku !== undefined ? { danmaku } : {}),
    };
  }

  const duration = rawNumber(row.duration);
  const tid = rawNumber(row.tid);
  const metadata: Record<string, unknown> = {
    bvid,
    ...(aid ? { aid } : {}),
    ...(duration ? { duration } : {}),
    ...(tid ? { tid } : {}),
    ...(authorId ? { authorId } : {}),
  };

  const item: ResultItem = {
    source: SOURCE,
    id: bvid,
    url: `${VIDEO_URL}${bvid}`,
    title,
    snippet,
    publishedAt,
    metadata,
  };
  if (authorName || authorId) {
    item.author = {
      ...(authorId ? { handle: authorId } : {}),
      ...(authorName ? { displayName: authorName } : {}),
    };
  }
  if (Object.keys(engagement).length > 0) {
    item.engagement = engagement;
  }

  return { item, score: engagementMix(engagement), aid, authorId };
}

async function fetchTopComments(
  aid: string,
  authorId: string | undefined,
  ctx: SearchContext,
): Promise<string[]> {
  const url = new URL(REPLIES_URL);
  url.searchParams.set("type", "1");
  url.searchParams.set("oid", aid);
  url.searchParams.set("mode", "3");
  url.searchParams.set("plat", "1");
  const outcome = await requestJson(url.toString(), ctx);
  if (!outcome.ok || !isRecord(outcome.data) || outcome.data.code !== 0) {
    return [];
  }
  const data = isRecord(outcome.data.data) ? outcome.data.data : undefined;
  if (!data || !Array.isArray(data.replies)) {
    return [];
  }

  const comments: Array<{ text: string; likes: number }> = [];
  for (const row of data.replies) {
    if (!isRecord(row)) {
      continue;
    }
    const member = isRecord(row.member) ? row.member : undefined;
    const mid = rawNumber(member?.mid);
    if (authorId && mid && mid === authorId) {
      continue;
    }
    const content = isRecord(row.content) ? row.content : undefined;
    const text = cleanText(content?.message);
    if (!text) {
      continue;
    }
    comments.push({
      text: truncateText(text, MAX_SNIPPET_LENGTH),
      likes: numericValue(row.like) ?? 0,
    });
  }
  return comments
    .sort((a, b) => b.likes - a.likes)
    .slice(0, TOP_COMMENTS)
    .map((comment) => comment.text);
}

export const bilibiliAdapter: Adapter = {
  name: SOURCE,
  displayName: "Bilibili",
  description: "Bilibili Chinese video search and comments",
  aliases: ["bili"],
  tier: 0,
  runtime: "any",
  requirements: {},

  async search(ctx) {
    const query = cleanQuery(ctx.query);
    if (!query) {
      return {
        items: [],
        status: { source: SOURCE, state: "no-results", attempted: true, itemCount: 0 },
      };
    }

    const pages = ctx.depth === "quick" ? 1 : ctx.depth === "deep" ? 5 : 3;
    const pubdateBegin = epochSeconds(ctx.since);
    const pubdateEnd = epochSeconds(ctx.until, true);
    const byBvid = new Map<string, BilibiliRow>();
    let partialDetail: string | undefined;

    for (let page = 1; page <= pages; page += 1) {
      const url = new URL(SEARCH_URL);
      url.searchParams.set("keyword", query);
      url.searchParams.set("page", String(page));
      url.searchParams.set("page_size", "20");
      url.searchParams.set("search_type", "video");
      url.searchParams.set("order", "totalrank");
      if (pubdateBegin !== undefined) {
        url.searchParams.set("pubdate_begin", pubdateBegin);
      }
      if (pubdateEnd !== undefined) {
        url.searchParams.set("pubdate_end", pubdateEnd);
      }

      const outcome = await requestJson(url.toString(), ctx);
      if (!outcome.ok) {
        if (page === 1) {
          return { items: [], status: failureStatus(outcome) };
        }
        partialDetail = outcome.detail;
        break;
      }
      if (!isRecord(outcome.data)) {
        if (page === 1) {
          return {
            items: [],
            status: { source: SOURCE, state: "schema-drift", attempted: true, detail: "non-object response" },
          };
        }
        partialDetail = "non-object response";
        break;
      }
      const code = numericValue(outcome.data.code);
      if (code === -412) {
        if (page === 1) {
          return {
            items: [],
            status: { source: SOURCE, state: "rate-limited", attempted: true, detail: "code -412" },
          };
        }
        partialDetail = "code -412";
        break;
      }
      if (code !== 0) {
        const message = nonEmptyString(outcome.data.message);
        const detail = `code ${String(outcome.data.code)}${message ? `: ${message}` : ""}`;
        if (page === 1) {
          return { items: [], status: { source: SOURCE, state: "error", attempted: true, detail } };
        }
        partialDetail = detail;
        break;
      }
      const payload = isRecord(outcome.data.data) ? outcome.data.data : undefined;
      if (!payload || !Array.isArray(payload.result)) {
        if (page === 1) {
          return {
            items: [],
            status: {
              source: SOURCE,
              state: "schema-drift",
              attempted: true,
              detail: "missing or non-array data.result",
            },
          };
        }
        partialDetail = "missing or non-array data.result";
        break;
      }

      for (const row of payload.result) {
        if (!isRecord(row)) {
          continue;
        }
        const mapped = mapVideo(row, ctx);
        if (mapped && !byBvid.has(mapped.item.id)) {
          byBvid.set(mapped.item.id, mapped);
        }
      }

      const numPages = numericValue(payload.numPages);
      const hasMore = payload.has_more === true || (numPages !== undefined && page < numPages);
      if (!hasMore) {
        break;
      }
    }

    const rows = rankByRelevanceAndEngagement(
      [...byBvid.values()],
      (row) => row.score,
      (row) => row.item.id,
    );
    const selected = rows.slice(0, ctx.limit);
    const items = selected.map((row) => row.item);

    if (ctx.depth !== "quick" && !ctx.signal.aborted && items.length > 0) {
      const candidates = selected.slice(0, TOP_COMMENT_VIDEOS).filter((row) => row.aid);
      await Promise.all(
        candidates.map(async (row) => {
          if (!row.aid) {
            return;
          }
          const comments = await fetchTopComments(row.aid, row.authorId, ctx);
          if (comments.length > 0) {
            row.item.metadata = { ...row.item.metadata, topComments: comments };
          }
        }),
      );
    }

    if (partialDetail !== undefined) {
      return {
        items,
        status: {
          source: SOURCE,
          state: "partial",
          attempted: true,
          detail: partialDetail,
          itemCount: items.length,
        },
      };
    }

    return {
      items,
      status: {
        source: SOURCE,
        state: items.length > 0 ? "ok" : "no-results",
        attempted: true,
        itemCount: items.length,
      },
    };
  },
};
