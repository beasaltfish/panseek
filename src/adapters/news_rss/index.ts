import { load } from "cheerio/slim";
import { fetchWithRetry } from "../../core/http.js";
import type { Adapter, ResultItem, SearchContext, SourceState } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const GOOGLE_NEWS_RSS_URL = "https://news.google.com/rss/search";
const BING_NEWS_RSS_URL = "https://www.bing.com/news/search";
const MAX_SNIPPET_LENGTH = 500;

type FeedName = "google" | "bing";

type FeedOutcome =
  | { ok: true; feed: FeedName; items: ResultItem[] }
  | { ok: false; feed: FeedName; state: SourceState; detail: string };

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function collapseWhitespace(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function stripHtmlAndTruncate(html: string): string {
  const text = collapseWhitespace(load(html).text());
  if (text.length <= MAX_SNIPPET_LENGTH) {
    return text;
  }
  return `${text.slice(0, MAX_SNIPPET_LENGTH - 1)}…`;
}

function parsePubDateToIso(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return undefined;
  }
  return parsed.toISOString();
}

async function fetchRssFeed(feedName: FeedName, url: URL, ctx: SearchContext): Promise<FeedOutcome> {
  let res: Response;
  try {
    res = await fetchWithRetry(ctx.fetch, url, {
      headers: {
        Accept: "application/rss+xml, application/xml, text/xml",
        "User-Agent": "panseek",
      },
      signal: ctx.signal,
    });
  } catch (err) {
    if (ctx.signal.aborted || isAbortError(err)) {
      return { ok: false, feed: feedName, state: "timeout", detail: `${feedName}: aborted` };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, feed: feedName, state: "unreachable", detail: `${feedName}: ${msg}` };
  }

  if (res.status === 429) {
    return { ok: false, feed: feedName, state: "rate-limited", detail: `${feedName}: HTTP 429` };
  }

  if (!res.ok) {
    return { ok: false, feed: feedName, state: "error", detail: `${feedName}: HTTP ${res.status}` };
  }

  const xml = await res.text();
  const $ = load(xml, { xmlMode: true });

  if ($("rss").length === 0 || $("rss > channel").length === 0) {
    return {
      ok: false,
      feed: feedName,
      state: "schema-drift",
      detail: `${feedName}: missing <rss>/<channel> element`,
    };
  }

  const window = { since: ctx.since, until: ctx.until };
  const items: ResultItem[] = [];

  $("rss > channel > item").each((_, el) => {
    if (items.length >= ctx.limit) {
      return;
    }

    const node = $(el);
    const title = collapseWhitespace(node.children("title").first().text());
    const link = node.children("link").first().text().trim();
    if (!title || !link) {
      return;
    }

    const publishedAt = parsePubDateToIso(node.children("pubDate").first().text());
    if (!publishedAt || !isInWindow(publishedAt, window)) {
      return;
    }

    const rawDesc = node.children("description").first().text();
    const snippet = rawDesc ? stripHtmlAndTruncate(rawDesc) : "";
    const guid = node.children("guid").first().text().trim();
    const id = guid || link;
    const publisher = collapseWhitespace(node.children("source").first().text());

    const metadata: Record<string, unknown> = { feed: feedName };
    if (publisher) {
      metadata.publisher = publisher;
    }

    const item: ResultItem = {
      source: "news_rss",
      id,
      url: link,
      title,
      snippet,
      publishedAt,
      metadata,
    };

    if (publisher) {
      item.author = { displayName: publisher };
    }

    items.push(item);
  });

  return { ok: true, feed: feedName, items };
}

function resolveBothFailedState(
  google: Extract<FeedOutcome, { ok: false }>,
  bing: Extract<FeedOutcome, { ok: false }>,
): SourceState {
  if (google.state === "timeout" || bing.state === "timeout") {
    return "timeout";
  }
  if (google.state === bing.state) {
    return google.state;
  }
  if (google.state === "rate-limited" || bing.state === "rate-limited") {
    return "rate-limited";
  }
  return "error";
}

export const newsRssAdapter: Adapter = {
  name: "news_rss",
  displayName: "News RSS",
  description: "News articles via Google News RSS with Bing News RSS failover",
  aliases: ["news", "rss"],
  tier: 0,
  runtime: "any",
  requirements: {},

  async search(ctx) {
    const googleUrl = new URL(GOOGLE_NEWS_RSS_URL);
    googleUrl.searchParams.set("q", ctx.query);
    googleUrl.searchParams.set("hl", "en-US");
    googleUrl.searchParams.set("gl", "US");
    googleUrl.searchParams.set("ceid", "US:en");

    const google = await fetchRssFeed("google", googleUrl, ctx);
    if (google.ok && google.items.length > 0) {
      return {
        items: google.items,
        status: {
          source: "news_rss",
          state: "ok",
          attempted: true,
          itemCount: google.items.length,
        },
      };
    }

    if (ctx.signal.aborted) {
      return {
        items: [],
        status: { source: "news_rss", state: "timeout", attempted: true, detail: "aborted" },
      };
    }

    const bingUrl = new URL(BING_NEWS_RSS_URL);
    bingUrl.searchParams.set("q", ctx.query);
    bingUrl.searchParams.set("format", "rss");

    const bing = await fetchRssFeed("bing", bingUrl, ctx);
    if (bing.ok && bing.items.length > 0) {
      return {
        items: bing.items,
        status: {
          source: "news_rss",
          state: "ok",
          attempted: true,
          itemCount: bing.items.length,
        },
      };
    }

    if (google.ok && bing.ok) {
      return {
        items: [],
        status: {
          source: "news_rss",
          state: "no-results",
          attempted: true,
          itemCount: 0,
        },
      };
    }

    if (!google.ok && bing.ok) {
      return {
        items: [],
        status: {
          source: "news_rss",
          state: "partial",
          attempted: true,
          itemCount: 0,
          detail: `${google.detail}; bing: 0 items`,
        },
      };
    }

    if (google.ok && !bing.ok) {
      return {
        items: [],
        status: {
          source: "news_rss",
          state: "partial",
          attempted: true,
          itemCount: 0,
          detail: `google: 0 items; ${bing.detail}`,
        },
      };
    }

    if (!google.ok && !bing.ok) {
      return {
        items: [],
        status: {
          source: "news_rss",
          state: resolveBothFailedState(google, bing),
          attempted: true,
          detail: `${google.detail}; ${bing.detail}`,
        },
      };
    }

    return {
      items: [],
      status: { source: "news_rss", state: "error", attempted: true },
    };
  },
};
