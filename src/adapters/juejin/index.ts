import { load } from "cheerio/slim";
import { redact } from "../../core/config.js";
import { ResponseTooLargeError, fetchWithRetry, readJsonCapped } from "../../core/http.js";
import { rankByRelevanceAndEngagement } from "../../core/rank.js";
import type { Adapter, ResultItem, SearchContext, SourceState, SourceStatus } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const SOURCE = "juejin";
const SEARCH_URL = "https://api.juejin.cn/search_api/v1/search?aid=2608&spider=0";
const COMMENTS_URL = "https://api.juejin.cn/interact_api/v1/comment/list?aid=2608";
const ARTICLE_URL = "https://juejin.cn/post/";
const MAX_TITLE_LENGTH = 120;
const MAX_SNIPPET_LENGTH = 500;
const PAGE_SIZE = 20;
const TOP_COMMENT_ARTICLES = 3;
const TOP_COMMENTS = 5;
const SEARCH_HEADERS = {
  Accept: "application/json",
  "Content-Type": "application/json",
  "User-Agent": "panseek",
};
const ENGAGEMENT_WEIGHTS = [
  ["likes", 0.4],
  ["comments", 0.3],
  ["views", 0.2],
  ["saves", 0.1],
] as const;

type Failure = { ok: false; state: SourceState; detail: string };
type JsonOutcome = { ok: true; data: unknown } | Failure;

interface JuejinRow {
  item: ResultItem;
  score: number;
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

function idString(value: unknown): string | undefined {
  const str = nonEmptyString(value);
  if (str !== undefined) {
    return str;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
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

function timestampToIso(value: unknown): string | undefined {
  const numeric = numericValue(value);
  if (numeric !== undefined) {
    const ms = numeric > 1e11 ? numeric : numeric * 1000;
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

async function requestJson(url: string, ctx: SearchContext, body?: unknown): Promise<JsonOutcome> {
  let res: Response;
  try {
    res = await fetchWithRetry(ctx.fetch, url, {
      method: body === undefined ? "GET" : "POST",
      headers: SEARCH_HEADERS,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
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
            : raw?.saves;
    score += weight * Math.log1p(value ?? 0);
  }
  return score;
}

function mapArticle(resultModel: Record<string, unknown>, ctx: SearchContext): JuejinRow | undefined {
  const info = isRecord(resultModel.article_info) ? resultModel.article_info : undefined;
  if (!info) {
    return undefined;
  }
  const id = idString(resultModel.article_id) ?? idString(info.article_id);
  if (!id) {
    return undefined;
  }
  const publishedAt = timestampToIso(info.ctime ?? info.publish_time);
  if (!publishedAt || !isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
    return undefined;
  }

  const rawTitle = cleanText(info.title);
  const brief = cleanText(info.brief_content ?? info.content);
  if (!rawTitle && !brief) {
    return undefined;
  }
  const title = truncateText(rawTitle || brief, MAX_TITLE_LENGTH);
  const snippet = truncateText(brief || title, MAX_SNIPPET_LENGTH);

  const author = isRecord(resultModel.author_user_info) ? resultModel.author_user_info : undefined;
  const authorName = nonEmptyString(author?.user_name);
  const authorId = idString(author?.user_id);

  const tags: string[] = [];
  if (Array.isArray(resultModel.tags)) {
    for (const tag of resultModel.tags) {
      if (!isRecord(tag)) {
        continue;
      }
      const name = nonEmptyString(tag.tag_name);
      if (name) {
        tags.push(name);
      }
    }
  }

  const engagement: NonNullable<ResultItem["engagement"]> = {};
  const likes = numericValue(info.digg_count);
  const comments = numericValue(info.comment_count);
  const views = numericValue(info.view_count);
  const saves = numericValue(info.collect_count);
  if (likes !== undefined) {
    engagement.likes = likes;
  }
  if (comments !== undefined) {
    engagement.comments = comments;
  }
  if (views !== undefined) {
    engagement.views = views;
  }
  if (saves !== undefined) {
    engagement.raw = { saves };
  }

  const metadata: Record<string, unknown> = {
    articleId: id,
    ...(tags.length > 0 ? { tags } : {}),
    ...(brief ? { briefContent: brief } : {}),
    ...(authorId ? { authorId } : {}),
  };

  const item: ResultItem = {
    source: SOURCE,
    id,
    url: `${ARTICLE_URL}${encodeURIComponent(id)}`,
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

  return { item, score: engagementMix(engagement), authorId };
}

async function fetchTopComments(
  articleId: string,
  authorId: string | undefined,
  ctx: SearchContext,
): Promise<string[]> {
  const outcome = await requestJson(COMMENTS_URL, ctx, {
    client_type: 2608,
    cursor: "0",
    item_id: articleId,
    item_type: 2,
    limit: 20,
  });
  if (!outcome.ok || !isRecord(outcome.data) || outcome.data.err_no !== 0) {
    return [];
  }
  if (!Array.isArray(outcome.data.data)) {
    return [];
  }

  const comments: Array<{ text: string; likes: number }> = [];
  for (const row of outcome.data.data) {
    if (!isRecord(row)) {
      continue;
    }
    const info = isRecord(row.comment_info) ? row.comment_info : undefined;
    const user = isRecord(row.user_info) ? row.user_info : undefined;
    if (!info || !user) {
      continue;
    }
    if ((numericValue(info.bot_id) ?? 0) !== 0) {
      continue;
    }
    const commentUserId = idString(info.user_id) ?? idString(user.user_id);
    if (authorId && commentUserId !== undefined && commentUserId === authorId) {
      continue;
    }
    const text = cleanText(info.comment_content);
    if (!text) {
      continue;
    }
    comments.push({
      text: truncateText(text, MAX_SNIPPET_LENGTH),
      likes: numericValue(info.digg_count) ?? 0,
    });
  }
  return comments
    .sort((a, b) => b.likes - a.likes)
    .slice(0, TOP_COMMENTS)
    .map((comment) => comment.text);
}

export const juejinAdapter: Adapter = {
  name: SOURCE,
  displayName: "Juejin",
  description: "Juejin (掘金) Chinese developer articles and comments",
  aliases: ["jj"],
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
    const seen = new Set<string>();
    const byId = new Map<string, JuejinRow>();
    let cursor = "0";
    let partialDetail: string | undefined;

    for (let page = 0; page < pages; page += 1) {
      const outcome = await requestJson(SEARCH_URL, ctx, {
        key_word: query,
        id_type: 2,
        cursor,
        limit: PAGE_SIZE,
        search_type: 0,
        sort_type: 1,
        version: 1,
      });
      if (!outcome.ok) {
        if (page === 0) {
          return { items: [], status: failureStatus(outcome) };
        }
        partialDetail = outcome.detail;
        break;
      }
      if (!isRecord(outcome.data)) {
        if (page === 0) {
          return {
            items: [],
            status: { source: SOURCE, state: "schema-drift", attempted: true, detail: "non-object response" },
          };
        }
        partialDetail = "non-object response";
        break;
      }
      if (outcome.data.err_no !== 0) {
        const detail = nonEmptyString(outcome.data.err_msg) ?? `err_no ${String(outcome.data.err_no)}`;
        if (page === 0) {
          return {
            items: [],
            status: { source: SOURCE, state: "error", attempted: true, detail },
          };
        }
        partialDetail = detail;
        break;
      }
      if (!Array.isArray(outcome.data.data)) {
        if (page === 0) {
          return {
            items: [],
            status: {
              source: SOURCE,
              state: "schema-drift",
              attempted: true,
              detail: "missing or non-array data",
            },
          };
        }
        partialDetail = "missing or non-array data";
        break;
      }

      for (const entry of outcome.data.data) {
        if (!isRecord(entry) || !isRecord(entry.result_model)) {
          continue;
        }
        const mapped = mapArticle(entry.result_model, ctx);
        if (mapped && !seen.has(mapped.item.id)) {
          seen.add(mapped.item.id);
          byId.set(mapped.item.id, mapped);
        }
      }

      if (!outcome.data.has_more || !outcome.data.cursor) {
        break;
      }
      cursor = String(outcome.data.cursor);
    }

    const rows = rankByRelevanceAndEngagement(
      [...byId.values()],
      (row) => row.score,
      (row) => row.item.id,
    );
    const items = rows.slice(0, ctx.limit).map((row) => row.item);

    if (ctx.depth !== "quick" && !ctx.signal.aborted && items.length > 0) {
      const candidates = rows
        .slice(0, ctx.limit)
        .filter((row) => (row.item.engagement?.comments ?? 0) > 0)
        .slice(0, TOP_COMMENT_ARTICLES);
      await Promise.all(
        candidates.map(async (row) => {
          const comments = await fetchTopComments(row.item.id, row.authorId, ctx);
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
