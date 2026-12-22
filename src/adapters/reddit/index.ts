import { fetchWithRetry } from "../../core/http.js";
import type { Adapter, ResultItem, SearchContext, WebResult } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const ARCTIC_SHIFT_BASE = "https://arctic-shift.photon-reddit.com/api";
const THREAD_URL_RE = /^https?:\/\/(?:www\.|old\.)?reddit\.com\/r\/([^/]+)\/comments\/([a-z0-9]+)/i;
const MAX_TEXT_LENGTH = 500;
const TOP_COMMENT_POSTS = 3;
const TOP_COMMENTS_LIMIT = 3;
const ARCTIC_HEADERS: Record<string, string> = {
  Accept: "application/json",
  "User-Agent": "panseek",
};

interface DiscoveredThread {
  id: string;
  subreddit: string;
  row: WebResult;
}

interface ArcticPost {
  id?: unknown;
  subreddit?: unknown;
  title?: unknown;
  selftext?: unknown;
  author?: unknown;
  created_utc?: unknown;
  score?: unknown;
  num_comments?: unknown;
  permalink?: unknown;
}

interface ArcticComment {
  body?: unknown;
}

type EnrichmentResult =
  | { ok: true; posts: Map<string, ArcticPost> }
  | { ok: false; aborted: true }
  | { ok: false; aborted: false; detail: string };

function isAbortError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "name" in err && err.name === "AbortError";
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isDeletedOrRemoved(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized === "[deleted]" || normalized === "[removed]";
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function cleanText(raw: string): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_TEXT_LENGTH) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_TEXT_LENGTH - 1)}…`;
}

function extractArray(payload: unknown): Record<string, unknown>[] | null {
  let raw: unknown[] | null = null;
  if (Array.isArray(payload)) {
    raw = payload;
  } else if (payload && typeof payload === "object" && Array.isArray((payload as { data?: unknown }).data)) {
    raw = (payload as { data: unknown[] }).data;
  }
  if (!raw) {
    return null;
  }
  return raw.filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === "object"));
}

function discoverThreads(items: WebResult[], maxCount: number): DiscoveredThread[] {
  const seen = new Set<string>();
  const threads: DiscoveredThread[] = [];

  for (const row of items) {
    const match = THREAD_URL_RE.exec(row.url);
    const subreddit = match?.[1];
    const rawId = match?.[2];
    if (!subreddit || !rawId) {
      continue;
    }
    const id = rawId.toLowerCase();
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    threads.push({ id, subreddit, row });
    if (threads.length >= maxCount) {
      break;
    }
  }

  return threads;
}

async function fetchArcticPosts(ids: string[], ctx: SearchContext): Promise<EnrichmentResult> {
  const url = `${ARCTIC_SHIFT_BASE}/posts/ids?ids=${ids.join(",")}`;
  let res: Response;
  try {
    res = await fetchWithRetry(ctx.fetch, url, {
      headers: ARCTIC_HEADERS,
      signal: ctx.signal,
    });
  } catch (err) {
    if (ctx.signal.aborted || isAbortError(err)) {
      return { ok: false, aborted: true };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, aborted: false, detail: `Arctic Shift enrichment failed: ${msg}` };
  }

  if (ctx.signal.aborted) {
    return { ok: false, aborted: true };
  }

  if (!res.ok) {
    return {
      ok: false,
      aborted: false,
      detail: `Arctic Shift enrichment failed: HTTP ${res.status}`,
    };
  }

  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    return {
      ok: false,
      aborted: false,
      detail: "Arctic Shift enrichment failed: invalid JSON",
    };
  }

  const rows = extractArray(payload);
  if (!rows) {
    return {
      ok: false,
      aborted: false,
      detail: "Arctic Shift enrichment failed: invalid payload",
    };
  }

  const posts = new Map<string, ArcticPost>();
  for (const row of rows as ArcticPost[]) {
    const id = nonEmptyString(row.id)?.toLowerCase();
    if (id) {
      posts.set(id, row);
    }
  }

  return { ok: true, posts };
}

async function fetchTopComments(postId: string, ctx: SearchContext): Promise<string[]> {
  const url = `${ARCTIC_SHIFT_BASE}/comments/search?link_id=t3_${postId}&limit=${TOP_COMMENTS_LIMIT}&sort=desc`;
  let res: Response;
  try {
    res = await fetchWithRetry(ctx.fetch, url, {
      headers: ARCTIC_HEADERS,
      signal: ctx.signal,
    });
  } catch {
    return [];
  }

  if (!res.ok) {
    return [];
  }

  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    return [];
  }

  const rows = extractArray(payload);
  if (!rows) {
    return [];
  }

  const comments: string[] = [];
  for (const row of rows as ArcticComment[]) {
    const body = nonEmptyString(row.body);
    if (!body || isDeletedOrRemoved(body)) {
      continue;
    }
    const cleaned = cleanText(body);
    if (cleaned) {
      comments.push(cleaned);
    }
  }

  return comments;
}

function mapEnrichedPost(
  entry: DiscoveredThread,
  post: ArcticPost,
  ctx: SearchContext,
): ResultItem | undefined {
  const createdUtc = finiteNumber(post.created_utc);
  const publishedAt = createdUtc !== undefined ? new Date(createdUtc * 1000).toISOString() : undefined;
  if (!isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
    return undefined;
  }

  const subreddit = nonEmptyString(post.subreddit) ?? entry.subreddit;
  const permalink = nonEmptyString(post.permalink);
  const url = permalink
    ? `https://www.reddit.com${permalink.startsWith("/") ? permalink : `/${permalink}`}`
    : entry.row.url;
  const title = nonEmptyString(post.title) ?? nonEmptyString(entry.row.title) ?? `r/${subreddit}`;

  const score = finiteNumber(post.score);
  const comments = finiteNumber(post.num_comments);

  const rawSelftext = nonEmptyString(post.selftext);
  const cleanedSelftext = rawSelftext && !isDeletedOrRemoved(rawSelftext) ? cleanText(rawSelftext) : "";
  const cleanedRowSnippet = cleanText(entry.row.snippet);
  const snippet =
    cleanedSelftext || cleanedRowSnippet || `r/${subreddit} · ${score ?? 0} score, ${comments ?? 0} comments`;

  const metadata: Record<string, unknown> = { subreddit };
  if (permalink) {
    metadata.permalink = permalink;
  }

  const item: ResultItem = {
    source: "reddit",
    id: entry.id,
    url,
    title,
    snippet,
    metadata,
  };

  const rawAuthor = nonEmptyString(post.author);
  if (rawAuthor && !isDeletedOrRemoved(rawAuthor)) {
    item.author = { handle: rawAuthor };
  }

  if (publishedAt) {
    item.publishedAt = publishedAt;
  }

  const engagement: ResultItem["engagement"] = {};
  if (score !== undefined) {
    engagement.score = score;
  }
  if (comments !== undefined) {
    engagement.comments = comments;
  }
  if (Object.keys(engagement).length > 0) {
    item.engagement = engagement;
  }

  return item;
}

function mapFallbackRow(
  entry: DiscoveredThread,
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

  const metadata: Record<string, unknown> = { subreddit: entry.subreddit };
  if (dateUnknown) {
    metadata.dateUnknown = true;
  }

  const cleanedSnippet = cleanText(entry.row.snippet);
  const item: ResultItem = {
    source: "reddit",
    id: entry.id,
    url: entry.row.url,
    title: nonEmptyString(entry.row.title) ?? `r/${entry.subreddit}`,
    snippet: cleanedSnippet || `r/${entry.subreddit} · 0 score, 0 comments`,
    metadata,
  };

  if (publishedAt) {
    item.publishedAt = publishedAt;
  }

  return item;
}

function timeoutResult() {
  return {
    items: [] as ResultItem[],
    status: {
      source: "reddit",
      state: "timeout" as const,
      attempted: true,
      detail: "aborted",
    },
  };
}

export const redditAdapter: Adapter = {
  name: "reddit",
  displayName: "Reddit",
  description: "Reddit threads via keyless web discovery and Arctic Shift archive enrichment",
  tier: 0,
  runtime: "any",
  requirements: { optionalEnv: ["SCRAPECREATORS_API_KEY"] },

  async search(ctx) {
    const discoveryCount = ctx.limit * 2;
    const outcome = await ctx.webSearch(ctx.query, {
      count: discoveryCount,
      site: "reddit.com",
    });

    if (ctx.signal.aborted) {
      return timeoutResult();
    }

    if (outcome.items.length === 0) {
      if (outcome.state === "ok" || outcome.state === "no-results") {
        return {
          items: [],
          status: {
            source: "reddit",
            state: "no-results",
            attempted: true,
            itemCount: 0,
          },
        };
      }
      return {
        items: [],
        status: {
          source: "reddit",
          state: outcome.state,
          attempted: true,
          ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}),
        },
      };
    }

    const discovered = discoverThreads(outcome.items, discoveryCount);
    if (discovered.length === 0) {
      if (outcome.state === "partial") {
        return {
          items: [],
          status: {
            source: "reddit",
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
          source: "reddit",
          state: "no-results",
          attempted: true,
          itemCount: 0,
        },
      };
    }

    const enrichment = await fetchArcticPosts(
      discovered.map((thread) => thread.id),
      ctx,
    );

    if (ctx.signal.aborted || (!enrichment.ok && enrichment.aborted)) {
      return timeoutResult();
    }

    const windowIncludesToday = ctx.since <= ctx.today && ctx.today <= ctx.until;

    if (!enrichment.ok) {
      const fallbackItems: ResultItem[] = [];
      for (const entry of discovered) {
        const mapped = mapFallbackRow(entry, ctx, windowIncludesToday);
        if (mapped) {
          fallbackItems.push(mapped);
        }
      }
      const items = fallbackItems.slice(0, ctx.limit);
      const detail = outcome.detail ? `${outcome.detail}; ${enrichment.detail}` : enrichment.detail;
      return {
        items,
        status: {
          source: "reddit",
          state: "partial",
          attempted: true,
          itemCount: items.length,
          detail,
        },
      };
    }

    const mappedItems: ResultItem[] = [];
    for (const entry of discovered) {
      const post = enrichment.posts.get(entry.id);
      if (post) {
        const mapped = mapEnrichedPost(entry, post, ctx);
        if (mapped) {
          mappedItems.push(mapped);
        }
      } else if (entry.row.publishedAt && isInWindow(entry.row.publishedAt, ctx)) {
        const mapped = mapFallbackRow(entry, ctx, false);
        if (mapped) {
          mappedItems.push(mapped);
        }
      }
    }

    const items = mappedItems.slice(0, ctx.limit);

    if (ctx.depth !== "quick" && !ctx.signal.aborted && items.length > 0) {
      const topCandidates = [...items]
        .sort((a, b) => (b.engagement?.score ?? 0) - (a.engagement?.score ?? 0))
        .slice(0, TOP_COMMENT_POSTS);

      await Promise.all(
        topCandidates.map(async (item) => {
          const topComments = await fetchTopComments(item.id, ctx);
          if (topComments.length > 0) {
            item.metadata = { ...item.metadata, topComments };
          }
        }),
      );

      if (ctx.signal.aborted) {
        return timeoutResult();
      }
    }

    if (outcome.state === "partial") {
      return {
        items,
        status: {
          source: "reddit",
          state: "partial",
          attempted: true,
          itemCount: items.length,
          ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}),
        },
      };
    }

    return {
      items,
      status: {
        source: "reddit",
        state: items.length === 0 ? "no-results" : "ok",
        attempted: true,
        itemCount: items.length,
      },
    };
  },
};
