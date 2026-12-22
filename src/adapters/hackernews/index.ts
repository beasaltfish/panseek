import { load } from "cheerio/slim";
import type { Adapter, ResultItem, SearchContext, SourceState } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const ALGOLIA_BASE = "https://hn.algolia.com/api/v1";
const FIREBASE_BASE = "https://hacker-news.firebaseio.com/v0";
const MAX_TEXT_LENGTH = 500;
const TOP_COMMENT_ITEMS = 3;
const TOP_COMMENTS_PER_ITEM = 2;

interface AlgoliaHit {
  objectID?: unknown;
  title?: unknown;
  url?: unknown;
  author?: unknown;
  created_at?: unknown;
  points?: unknown;
  num_comments?: unknown;
  story_text?: unknown;
}

type AlgoliaResult =
  | { ok: true; hits: AlgoliaHit[] }
  | { ok: false; endpoint: string; state: SourceState; detail: string; isRateLimit?: boolean };

function cleanHtml(html: string): string {
  const text = load(html).text().replace(/\s+/g, " ").trim();
  if (text.length <= MAX_TEXT_LENGTH) {
    return text;
  }
  return `${text.slice(0, MAX_TEXT_LENGTH - 1)}…`;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

async function fetchAlgolia(
  endpoint: "search" | "search_by_date",
  ctx: SearchContext,
  sinceEpoch: number,
  untilEpoch: number,
): Promise<AlgoliaResult> {
  const url = new URL(`${ALGOLIA_BASE}/${endpoint}`);
  url.searchParams.set("query", ctx.query);
  url.searchParams.set("tags", "story");
  url.searchParams.set("numericFilters", `created_at_i>=${sinceEpoch},created_at_i<=${untilEpoch}`);
  url.searchParams.set("hitsPerPage", String(ctx.limit));

  let res: Response;
  try {
    res = await ctx.fetch(url.toString(), { signal: ctx.signal });
  } catch (err) {
    if (ctx.signal.aborted || isAbortError(err)) {
      return { ok: false, endpoint, state: "timeout", detail: `${endpoint}: aborted` };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, endpoint, state: "unreachable", detail: `${endpoint}: ${msg}` };
  }

  if (res.status === 429) {
    return {
      ok: false,
      endpoint,
      state: "rate-limited",
      detail: `${endpoint}: HTTP 429`,
      isRateLimit: true,
    };
  }

  if (!res.ok) {
    return { ok: false, endpoint, state: "error", detail: `${endpoint}: HTTP ${res.status}` };
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return { ok: false, endpoint, state: "schema-drift", detail: `${endpoint}: invalid JSON` };
  }

  if (!data || typeof data !== "object" || !Array.isArray((data as { hits?: unknown }).hits)) {
    return {
      ok: false,
      endpoint,
      state: "schema-drift",
      detail: `${endpoint}: missing or non-array hits`,
    };
  }

  return { ok: true, hits: (data as { hits: AlgoliaHit[] }).hits };
}

function mapHit(hit: AlgoliaHit, ctx: SearchContext): ResultItem | undefined {
  const objectID = typeof hit.objectID === "string" ? hit.objectID.trim() : "";
  const title = typeof hit.title === "string" ? hit.title.trim() : "";
  if (!objectID || !title) {
    return undefined;
  }

  const createdAt = typeof hit.created_at === "string" ? hit.created_at : undefined;
  if (!isInWindow(createdAt, { since: ctx.since, until: ctx.until })) {
    return undefined;
  }

  const hnUrl = `https://news.ycombinator.com/item?id=${objectID}`;
  const rawUrl = typeof hit.url === "string" ? hit.url.trim() : "";
  const url = rawUrl || hnUrl;

  const points = typeof hit.points === "number" && Number.isFinite(hit.points) ? hit.points : undefined;
  const numComments =
    typeof hit.num_comments === "number" && Number.isFinite(hit.num_comments) ? hit.num_comments : undefined;

  const engagement: ResultItem["engagement"] = {};
  if (points !== undefined) {
    engagement.score = points;
  }
  if (numComments !== undefined) {
    engagement.comments = numComments;
  }

  const rawStoryText = typeof hit.story_text === "string" ? hit.story_text.trim() : "";
  const cleanedStoryText = rawStoryText ? cleanHtml(rawStoryText) : "";
  const snippet = cleanedStoryText || `${points ?? 0} points, ${numComments ?? 0} comments on Hacker News`;

  const item: ResultItem = {
    source: "hackernews",
    id: objectID,
    url,
    title,
    snippet,
    metadata: { discussionUrl: hnUrl },
  };

  if (typeof hit.author === "string" && hit.author.trim()) {
    item.author = { handle: hit.author };
  }
  if (createdAt) {
    item.publishedAt = createdAt;
  }
  if (Object.keys(engagement).length > 0) {
    item.engagement = engagement;
  }

  return item;
}

async function fetchTopComments(itemId: string, ctx: SearchContext): Promise<string[]> {
  let itemRes: Response;
  try {
    itemRes = await ctx.fetch(`${FIREBASE_BASE}/item/${itemId}.json`, { signal: ctx.signal });
  } catch {
    return [];
  }
  if (!itemRes.ok) {
    return [];
  }

  let itemData: unknown;
  try {
    itemData = await itemRes.json();
  } catch {
    return [];
  }

  if (!itemData || typeof itemData !== "object" || !Array.isArray((itemData as { kids?: unknown }).kids)) {
    return [];
  }

  const kids = (itemData as { kids: unknown[] }).kids
    .filter((kid): kid is number | string => typeof kid === "number" || typeof kid === "string")
    .slice(0, TOP_COMMENTS_PER_ITEM);

  const comments: string[] = [];
  for (const kidId of kids) {
    if (ctx.signal.aborted) {
      break;
    }
    try {
      const kidRes = await ctx.fetch(`${FIREBASE_BASE}/item/${kidId}.json`, {
        signal: ctx.signal,
      });
      if (!kidRes.ok) {
        continue;
      }
      const kidData: unknown = await kidRes.json();
      if (
        kidData &&
        typeof kidData === "object" &&
        typeof (kidData as { text?: unknown }).text === "string"
      ) {
        const cleaned = cleanHtml((kidData as { text: string }).text);
        if (cleaned) {
          comments.push(cleaned);
        }
      }
    } catch {
      // Ignore failed comment fetches cleanly.
    }
  }

  return comments;
}

function resolveBothFailedState(
  a: Extract<AlgoliaResult, { ok: false }>,
  b: Extract<AlgoliaResult, { ok: false }>,
): SourceState {
  if (a.isRateLimit || b.isRateLimit) {
    return "rate-limited";
  }
  if (a.state === "unreachable" && b.state === "unreachable") {
    return "unreachable";
  }
  if (a.state === "schema-drift" && b.state === "schema-drift") {
    return "schema-drift";
  }
  return "error";
}

export const hackernewsAdapter: Adapter = {
  name: "hackernews",
  displayName: "Hacker News",
  description: "Hacker News stories via Algolia search and Firebase top comments",
  aliases: ["hn"],
  tier: 0,
  runtime: "any",
  requirements: {},

  async search(ctx) {
    const sinceEpoch = Math.floor(Date.parse(`${ctx.since}T00:00:00Z`) / 1000);
    const untilEpoch = Math.floor(Date.parse(`${ctx.until}T23:59:59Z`) / 1000);

    const [relevanceRes, dateRes] = await Promise.all([
      fetchAlgolia("search", ctx, sinceEpoch, untilEpoch),
      fetchAlgolia("search_by_date", ctx, sinceEpoch, untilEpoch),
    ]);

    if (ctx.signal.aborted) {
      return {
        items: [],
        status: { source: "hackernews", state: "timeout", attempted: true, detail: "aborted" },
      };
    }

    if (!relevanceRes.ok && !dateRes.ok) {
      const state = resolveBothFailedState(relevanceRes, dateRes);
      return {
        items: [],
        status: {
          source: "hackernews",
          state,
          attempted: true,
          detail: `${relevanceRes.detail}; ${dateRes.detail}`,
        },
      };
    }

    const seen = new Set<string>();
    const merged: ResultItem[] = [];
    const hitLists: AlgoliaHit[][] = [];
    if (relevanceRes.ok) {
      hitLists.push(relevanceRes.hits);
    }
    if (dateRes.ok) {
      hitLists.push(dateRes.hits);
    }

    for (const hits of hitLists) {
      for (const hit of hits) {
        const mapped = mapHit(hit, ctx);
        if (!mapped || seen.has(mapped.id)) {
          continue;
        }
        seen.add(mapped.id);
        merged.push(mapped);
      }
    }

    const items = merged.slice(0, ctx.limit);

    if (ctx.depth !== "quick" && !ctx.signal.aborted && items.length > 0) {
      const candidates = items
        .filter((item) => (item.engagement?.comments ?? 0) > 0)
        .sort((a, b) => (b.engagement?.score ?? 0) - (a.engagement?.score ?? 0))
        .slice(0, TOP_COMMENT_ITEMS);

      await Promise.all(
        candidates.map(async (item) => {
          const topComments = await fetchTopComments(item.id, ctx);
          if (topComments.length > 0) {
            item.metadata = { ...item.metadata, topComments };
          }
        }),
      );
    }

    if (!relevanceRes.ok || !dateRes.ok) {
      const failed = relevanceRes.ok ? dateRes : relevanceRes;
      return {
        items,
        status: {
          source: "hackernews",
          state: "partial",
          attempted: true,
          itemCount: items.length,
          detail: !failed.ok ? failed.detail : undefined,
        },
      };
    }

    return {
      items,
      status: {
        source: "hackernews",
        state: items.length === 0 ? "no-results" : "ok",
        attempted: true,
        itemCount: items.length,
      },
    };
  },
};
