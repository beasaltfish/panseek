import { load } from "cheerio/slim";
import { redact } from "../../core/config.js";
import { ResponseTooLargeError, fetchWithRetry, readJsonCapped } from "../../core/http.js";
import { rankByRelevanceAndEngagement } from "../../core/rank.js";
import type { Adapter, ResultItem, SearchContext, SourceState, SourceStatus } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const SOURCE = "v2ex";
const SEARCH_URL = "https://www.sov2ex.com/api/search";
const REPLIES_URL = "https://www.v2ex.com/api/replies/show.json";
const TOPIC_URL = "https://www.v2ex.com/t/";
const MAX_SNIPPET_LENGTH = 500;
const MAX_TITLE_LENGTH = 120;
const TOP_COMMENT_TOPICS = 3;
const TOP_COMMENTS = 5;
const REQUEST_HEADERS = { Accept: "application/json", "User-Agent": "panseek" };
const LEADING_MENTIONS_RE = /^(?:@\S+\s*)+/u;

type Failure = { ok: false; state: SourceState; detail: string };
type JsonOutcome = { ok: true; data: unknown } | Failure;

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

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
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

function utcEpoch(day: string, endOfDay = false): string | undefined {
  const ms = Date.parse(`${day}T${endOfDay ? "23:59:59" : "00:00:00"}Z`);
  return Number.isNaN(ms) ? undefined : String(Math.floor(ms / 1000));
}

function timestampToIso(value: unknown): string | undefined {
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

async function fetchReplies(
  topicId: string,
  author: string | undefined,
  ctx: SearchContext,
): Promise<{
  count?: number;
  comments: string[];
}> {
  const url = new URL(REPLIES_URL);
  url.searchParams.set("topic_id", topicId);
  const outcome = await requestJson(url.toString(), ctx);
  if (!outcome.ok || !Array.isArray(outcome.data)) {
    return { comments: [] };
  }

  const direct: string[] = [];
  const mentions: string[] = [];
  for (const row of outcome.data) {
    if (!isRecord(row)) {
      continue;
    }
    const member = isRecord(row.member) ? row.member : undefined;
    const replyAuthor = nonEmptyString(member?.username);
    const rawText = cleanText(row.content);
    const text = rawText.replace(LEADING_MENTIONS_RE, "").trim();
    if (!text || (author && replyAuthor === author)) {
      continue;
    }
    const truncated = truncateText(text, MAX_SNIPPET_LENGTH);
    if (text !== rawText) {
      mentions.push(truncated);
    } else {
      direct.push(truncated);
    }
  }
  return {
    count: outcome.data.length,
    comments: [...direct, ...mentions].slice(0, TOP_COMMENTS),
  };
}

export const v2exAdapter: Adapter = {
  name: SOURCE,
  displayName: "V2EX",
  description: "V2EX Chinese developer forum topics and replies via SOV2EX",
  aliases: ["v2"],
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

    const url = new URL(SEARCH_URL);
    url.searchParams.set("q", query);
    url.searchParams.set("size", String(Math.min(50, Math.max(10, ctx.limit * 2))));
    url.searchParams.set("sort", "sumup");
    url.searchParams.set("operator", "and");
    const gte = utcEpoch(ctx.since);
    const lte = utcEpoch(ctx.until, true);
    if (gte !== undefined) {
      url.searchParams.set("gte", gte);
    }
    if (lte !== undefined) {
      url.searchParams.set("lte", lte);
    }

    const outcome = await requestJson(url.toString(), ctx);
    if (!outcome.ok) {
      return { items: [], status: failureStatus(outcome) };
    }
    if (!isRecord(outcome.data) || !Array.isArray(outcome.data.hits)) {
      const message = isRecord(outcome.data) ? nonEmptyString(outcome.data.message) : undefined;
      return {
        items: [],
        status: {
          source: SOURCE,
          state: message ? "error" : "schema-drift",
          attempted: true,
          detail: message ?? "missing or non-array hits",
        },
      };
    }

    const seen = new Set<string>();
    const rows: Array<{ item: ResultItem; replies: number }> = [];
    for (const hit of outcome.data.hits) {
      if (!isRecord(hit) || !isRecord(hit._source)) {
        continue;
      }
      const source = hit._source;
      const idNumber = finiteNumber(source.id);
      const id = idNumber !== undefined ? String(idNumber) : nonEmptyString(source.id);
      if (!id || seen.has(id)) {
        continue;
      }
      const publishedAt = timestampToIso(source.created);
      if (!publishedAt || !isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
        continue;
      }
      const rawTitle = cleanText(source.title);
      const content = cleanText(source.content);
      if (!rawTitle && !content) {
        continue;
      }
      const title = truncateText(rawTitle || content, MAX_TITLE_LENGTH);
      const snippet = truncateText(content || title, MAX_SNIPPET_LENGTH);
      const member = nonEmptyString(source.member);
      const replies = finiteNumber(source.replies) ?? 0;
      const metadata: Record<string, unknown> = {};
      const node = finiteNumber(source.node) ?? nonEmptyString(source.node);
      if (node !== undefined) {
        metadata.node = node;
      }

      seen.add(id);
      const item: ResultItem = {
        source: SOURCE,
        id,
        url: `${TOPIC_URL}${encodeURIComponent(id)}`,
        title,
        snippet,
        publishedAt,
        metadata,
      };
      if (member) {
        item.author = { handle: member };
      }
      if (finiteNumber(source.replies) !== undefined) {
        item.engagement = { comments: replies };
      }
      rows.push({ item, replies });
    }

    const ranked = rankByRelevanceAndEngagement(
      rows,
      (row) => row.replies,
      (row) => row.item.id,
    );
    const items = ranked.slice(0, ctx.limit).map((row) => row.item);

    if (ctx.depth !== "quick" && !ctx.signal.aborted && items.length > 0) {
      const candidates = items.slice(0, TOP_COMMENT_TOPICS);
      await Promise.all(
        candidates.map(async (item) => {
          const result = await fetchReplies(item.id, item.author?.handle, ctx);
          if (typeof result.count === "number" && Number.isFinite(result.count)) {
            const current = item.engagement?.comments ?? 0;
            item.engagement = { ...item.engagement, comments: Math.max(result.count, current) };
          }
          if (result.comments.length > 0) {
            item.metadata = { ...item.metadata, topComments: result.comments };
          }
        }),
      );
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
