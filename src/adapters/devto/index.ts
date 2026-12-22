import { load } from "cheerio/slim";
import { fetchWithRetry } from "../../core/http.js";
import type { Adapter, ResultItem, SearchContext } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const ARTICLES_URL = "https://dev.to/api/articles";
const COMMENTS_URL = "https://dev.to/api/comments";
const MS_PER_DAY = 86_400_000;
const MAX_TEXT_LENGTH = 500;
const TOP_COMMENT_ARTICLES = 3;
const TOP_COMMENTS_PER_ARTICLE = 2;
const REQUEST_HEADERS = {
  Accept: "application/json",
  "User-Agent": "panseek",
};

interface DevtoUser {
  username?: unknown;
  name?: unknown;
}

interface DevtoArticle {
  id?: unknown;
  url?: unknown;
  title?: unknown;
  description?: unknown;
  published_at?: unknown;
  public_reactions_count?: unknown;
  comments_count?: unknown;
  tag_list?: unknown;
  tags?: unknown;
  user?: unknown;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function truncateText(text: string): string {
  if (text.length <= MAX_TEXT_LENGTH) {
    return text;
  }
  return `${text.slice(0, MAX_TEXT_LENGTH - 1)}…`;
}

function cleanHtml(html: string): string {
  const text = load(html).text().replace(/\s+/g, " ").trim();
  return truncateText(text);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  return undefined;
}

function toFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function extractTags(article: DevtoArticle): string[] {
  const raw = article.tag_list ?? article.tags;
  if (Array.isArray(raw)) {
    return raw
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
  if (typeof raw === "string") {
    return raw
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
  return [];
}

function tokenizeQuery(query: string): string[] {
  const tokens = query
    .toLowerCase()
    .split(/[\s\p{P}]+/u)
    .filter((token) => token.length >= 2);
  if (tokens.length > 0) {
    return tokens;
  }
  const fallback = query.trim().toLowerCase();
  return fallback ? [fallback] : [];
}

function mapArticle(article: DevtoArticle, ctx: SearchContext, tokens: string[]): ResultItem | undefined {
  const id =
    typeof article.id === "number" && Number.isFinite(article.id)
      ? String(article.id)
      : nonEmptyString(article.id);
  const url = nonEmptyString(article.url);
  const title = nonEmptyString(article.title);
  if (!id || !url || !title) {
    return undefined;
  }

  const publishedAt = nonEmptyString(article.published_at);
  if (!isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
    return undefined;
  }

  const description = nonEmptyString(article.description) ?? "";
  const tags = extractTags(article);
  const haystack = `${title} ${description} ${tags.join(" ")}`.toLowerCase();
  if (!tokens.every((token) => haystack.includes(token))) {
    return undefined;
  }

  const likes = toFiniteNumber(article.public_reactions_count);
  const comments = toFiniteNumber(article.comments_count);
  const engagement: ResultItem["engagement"] = {};
  if (likes !== undefined) {
    engagement.likes = likes;
  }
  if (comments !== undefined) {
    engagement.comments = comments;
  }

  const snippet = truncateText(description || `${likes ?? 0} reactions, ${comments ?? 0} comments on Dev.to`);

  const item: ResultItem = {
    source: "devto",
    id,
    url,
    title,
    snippet,
    metadata: { tags },
  };

  if (publishedAt) {
    item.publishedAt = publishedAt;
  }

  if (article.user && typeof article.user === "object") {
    const user = article.user as DevtoUser;
    const handle = nonEmptyString(user.username);
    const displayName = nonEmptyString(user.name);
    if (handle || displayName) {
      item.author = {
        ...(handle ? { handle } : {}),
        ...(displayName ? { displayName } : {}),
      };
    }
  }

  if (Object.keys(engagement).length > 0) {
    item.engagement = engagement;
  }

  return item;
}

async function fetchTopComments(articleId: string, ctx: SearchContext): Promise<string[]> {
  let res: Response;
  try {
    res = await ctx.fetch(`${COMMENTS_URL}?a_id=${encodeURIComponent(articleId)}`, {
      headers: REQUEST_HEADERS,
      signal: ctx.signal,
    });
  } catch {
    return [];
  }
  if (!res.ok) {
    return [];
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return [];
  }
  if (!Array.isArray(data)) {
    return [];
  }

  const comments: string[] = [];
  for (const rawComment of data) {
    if (comments.length >= TOP_COMMENTS_PER_ARTICLE) {
      break;
    }
    if (!rawComment || typeof rawComment !== "object") {
      continue;
    }
    const bodyHtml = (rawComment as { body_html?: unknown }).body_html;
    if (typeof bodyHtml !== "string") {
      continue;
    }
    const cleaned = cleanHtml(bodyHtml);
    if (cleaned) {
      comments.push(cleaned);
    }
  }
  return comments;
}

export const devtoAdapter: Adapter = {
  name: "devto",
  displayName: "Dev.to",
  description: "Dev.to (Forem) developer articles and comments",
  aliases: ["dev"],
  tier: 0,
  runtime: "any",
  requirements: {},

  async search(ctx) {
    const windowDays = Math.max(
      1,
      Math.ceil((Date.parse(`${ctx.until}T23:59:59Z`) - Date.parse(`${ctx.since}T00:00:00Z`)) / MS_PER_DAY),
    );
    const perPage = String(Math.min(100, Math.max(30, ctx.limit * 3)));

    const url = new URL(ARTICLES_URL);
    url.searchParams.set("per_page", perPage);
    url.searchParams.set("top", String(windowDays));

    let res: Response;
    try {
      res = await fetchWithRetry(ctx.fetch, url.toString(), {
        headers: REQUEST_HEADERS,
        signal: ctx.signal,
      });
    } catch (err) {
      if (ctx.signal.aborted || isAbortError(err)) {
        return {
          items: [],
          status: { source: "devto", state: "timeout", attempted: true, detail: "aborted" },
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return {
        items: [],
        status: { source: "devto", state: "unreachable", attempted: true, detail: msg },
      };
    }

    if (res.status === 429) {
      return {
        items: [],
        status: { source: "devto", state: "rate-limited", attempted: true, detail: "HTTP 429" },
      };
    }

    if (!res.ok) {
      return {
        items: [],
        status: { source: "devto", state: "error", attempted: true, detail: `HTTP ${res.status}` },
      };
    }

    let data: unknown;
    try {
      data = await res.json();
    } catch {
      return {
        items: [],
        status: { source: "devto", state: "schema-drift", attempted: true, detail: "invalid JSON" },
      };
    }

    if (!Array.isArray(data)) {
      return {
        items: [],
        status: {
          source: "devto",
          state: "schema-drift",
          attempted: true,
          detail: "expected array response",
        },
      };
    }

    const tokens = tokenizeQuery(ctx.query);
    const items: ResultItem[] = [];
    for (const rawArticle of data) {
      if (!rawArticle || typeof rawArticle !== "object") {
        continue;
      }
      const mapped = mapArticle(rawArticle as DevtoArticle, ctx, tokens);
      if (mapped) {
        items.push(mapped);
        if (items.length >= ctx.limit) {
          break;
        }
      }
    }

    if (ctx.depth !== "quick" && !ctx.signal.aborted && items.length > 0) {
      const candidates = items.slice(0, TOP_COMMENT_ARTICLES);
      await Promise.all(
        candidates.map(async (item) => {
          const topComments = await fetchTopComments(item.id, ctx);
          if (topComments.length > 0) {
            item.metadata = { ...item.metadata, topComments };
          }
        }),
      );
    }

    return {
      items,
      status: {
        source: "devto",
        state: items.length === 0 ? "no-results" : "ok",
        attempted: true,
        itemCount: items.length,
      },
    };
  },
};
