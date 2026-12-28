import { type CheerioAPI, load } from "cheerio/slim";
import { ResponseTooLargeError, fetchWithRetry, readTextCapped } from "../../core/http.js";
import { canonicalizeUrl } from "../../core/rank.js";
import type { Adapter, ResultItem, SearchContext, SourceState } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";
import {
  cleanPublisherTitle,
  collapseWhitespace,
  googleDescriptionSnippet,
  isBingHost,
  isGoogleNewsRedirect,
  normalizeDomain,
  normalizeTitleKey,
  truncateSnippet,
  unwrapBingUrl,
} from "./parse.js";

const GOOGLE_NEWS_RSS_URL = "https://news.google.com/rss/search";
const BING_NEWS_RSS_URL = "https://www.bing.com/news/search";

type FeedName = "google" | "bing";

interface ParsedNewsItem {
  item: ResultItem;
  titleKey: string;
  urlKey: string; // canonical URL for dedupe; "" for Google redirects
  feed: FeedName;
  isGoogleRedirect: boolean;
}

type FeedOutcome =
  | { ok: true; feed: FeedName; parsed: ParsedNewsItem[] }
  | { ok: false; feed: FeedName; state: SourceState; detail: string };

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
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

function extractPublisher(
  $: CheerioAPI,
  node: ReturnType<CheerioAPI>,
): { publisher: string | undefined; sourceUrl: string | undefined } {
  const sourceEl = node.children("source").first();
  if (sourceEl.length > 0) {
    const text = collapseWhitespace(sourceEl.text());
    const url = sourceEl.attr("url")?.trim();
    return {
      publisher: text || undefined,
      sourceUrl: url || undefined,
    };
  }

  let newsSourceText: string | undefined;
  node.children().each((_, child) => {
    if (newsSourceText !== undefined) {
      return;
    }
    if (child.type === "tag" && child.name.toLowerCase() === "news:source") {
      const text = collapseWhitespace($(child).text());
      if (text) {
        newsSourceText = text;
      }
    }
  });

  return { publisher: newsSourceText, sourceUrl: undefined };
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

  let xml: string;
  try {
    xml = await readTextCapped(res);
  } catch (err) {
    if (err instanceof ResponseTooLargeError) {
      return { ok: false, feed: feedName, state: "error", detail: `${feedName}: ${err.message}` };
    }
    if (ctx.signal.aborted || isAbortError(err)) {
      return { ok: false, feed: feedName, state: "timeout", detail: `${feedName}: aborted` };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, feed: feedName, state: "unreachable", detail: `${feedName}: ${msg}` };
  }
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
  const maxParsed = ctx.limit * 2;
  const parsed: ParsedNewsItem[] = [];

  $("rss > channel > item").each((_, el) => {
    if (parsed.length >= maxParsed) {
      return;
    }

    const node = $(el);
    const rawTitle = node.children("title").first().text();
    const link = node.children("link").first().text().trim();
    const guid = node.children("guid").first().text().trim();
    const description = node.children("description").first().text();
    const publishedAt = parsePubDateToIso(node.children("pubDate").first().text());
    if (!publishedAt || !isInWindow(publishedAt, window)) {
      return;
    }

    const extracted = extractPublisher($, node);
    let publisher = extracted.publisher;

    if (feedName === "google") {
      const title = cleanPublisherTitle(rawTitle, publisher);
      if (!title || !link) {
        return;
      }

      const isGoogleRedirect = isGoogleNewsRedirect(link);
      const publisherDomain =
        normalizeDomain(extracted.sourceUrl) ?? (isGoogleRedirect ? undefined : normalizeDomain(link));
      const titleKey = normalizeTitleKey(title);
      const id = guid || `${titleKey}|${publishedAt.slice(0, 10)}`;
      const snippet = googleDescriptionSnippet(description, rawTitle, title, publisher);

      const metadata: Record<string, unknown> = {
        feed: "google",
        ...(publisher ? { publisher } : {}),
        ...(publisherDomain ? { publisherDomain } : {}),
        ...(isGoogleRedirect ? { aggregatorRedirect: true } : {}),
      };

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

      parsed.push({
        item,
        titleKey,
        urlKey: !isGoogleRedirect ? canonicalizeUrl(link) : "",
        feed: "google",
        isGoogleRedirect,
      });
      return;
    }

    const canonicalUrl = unwrapBingUrl(link);
    const title = collapseWhitespace(rawTitle);
    if (!title || !canonicalUrl) {
      return;
    }

    const directUrl = !isBingHost(canonicalUrl) ? canonicalUrl : undefined;
    const publisherDomain = directUrl ? normalizeDomain(directUrl) : undefined;
    if (!publisher && publisherDomain) {
      publisher = publisherDomain;
    }

    const titleKey = normalizeTitleKey(title);
    const safeGuid = guid && !isBingHost(guid) ? guid : undefined;
    const id = directUrl || safeGuid || canonicalUrl || `${titleKey}|${publishedAt.slice(0, 10)}`;
    const snippet = description ? truncateSnippet(collapseWhitespace(load(description).text())) : "";

    const metadata: Record<string, unknown> = {
      feed: "bing",
      ...(publisher ? { publisher } : {}),
      ...(publisherDomain ? { publisherDomain } : {}),
    };

    const item: ResultItem = {
      source: "news_rss",
      id,
      url: canonicalUrl,
      title,
      snippet,
      publishedAt,
      metadata,
    };
    if (publisher) {
      item.author = { displayName: publisher };
    }

    parsed.push({
      item,
      titleKey,
      urlKey: directUrl ? canonicalizeUrl(directUrl) : "",
      feed: "bing",
      isGoogleRedirect: false,
    });
  });

  return { ok: true, feed: feedName, parsed };
}

function interleaveFeedRows(googleRows: ParsedNewsItem[], bingRows: ParsedNewsItem[]): ParsedNewsItem[] {
  const rows: ParsedNewsItem[] = [];
  const count = Math.max(googleRows.length, bingRows.length);
  for (let i = 0; i < count; i += 1) {
    const googleRow = googleRows[i];
    if (googleRow) {
      rows.push(googleRow);
    }
    const bingRow = bingRows[i];
    if (bingRow) {
      rows.push(bingRow);
    }
  }
  return rows;
}

function dedupeNewsItems(rows: ParsedNewsItem[], limit: number): ParsedNewsItem[] {
  const out: ParsedNewsItem[] = [];
  const byUrl = new Map<string, number>();
  const byTitle = new Map<string, number>();

  for (const incoming of rows) {
    let idx: number | undefined;
    if (incoming.urlKey) {
      idx = byUrl.get(incoming.urlKey);
    }
    if (idx === undefined && incoming.titleKey) {
      idx = byTitle.get(incoming.titleKey);
    }

    if (idx === undefined) {
      const nextIdx = out.length;
      out.push(incoming);
      if (incoming.urlKey) {
        byUrl.set(incoming.urlKey, nextIdx);
      }
      if (incoming.titleKey) {
        byTitle.set(incoming.titleKey, nextIdx);
      }
      continue;
    }

    const existing = out[idx];
    if (!existing) {
      continue;
    }

    const replacingRedirect =
      existing.isGoogleRedirect && !incoming.isGoogleRedirect && incoming.urlKey !== "";
    const existingMeta: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(existing.item.metadata ?? {})) {
      if (!(replacingRedirect && key === "aggregatorRedirect")) {
        existingMeta[key] = value;
      }
    }
    const incomingMeta: Record<string, unknown> = incoming.item.metadata ?? {};

    if (replacingRedirect) {
      existing.item.url = incoming.item.url;
      existing.item.id = incoming.item.id;
      existing.urlKey = incoming.urlKey;
      existing.isGoogleRedirect = false;
      if (incomingMeta.publisherDomain !== undefined) {
        existingMeta.publisherDomain = incomingMeta.publisherDomain;
      }
    }

    if (incoming.item.snippet.length > existing.item.snippet.length) {
      existing.item.snippet = incoming.item.snippet;
    }

    if (existing.feed !== incoming.feed) {
      existingMeta.feed = "google+bing";
    }

    if (existingMeta.publisher === undefined && incomingMeta.publisher !== undefined) {
      existingMeta.publisher = incomingMeta.publisher;
    }
    if (existingMeta.publisherDomain === undefined && incomingMeta.publisherDomain !== undefined) {
      existingMeta.publisherDomain = incomingMeta.publisherDomain;
    }
    if (existing.item.author === undefined && incoming.item.author !== undefined) {
      existing.item.author = { ...incoming.item.author };
    }

    existing.item.metadata = existingMeta;

    if (incoming.urlKey && !byUrl.has(incoming.urlKey)) {
      byUrl.set(incoming.urlKey, idx);
    }
    if (incoming.titleKey && !byTitle.has(incoming.titleKey)) {
      byTitle.set(incoming.titleKey, idx);
    }
  }

  return out.slice(0, limit);
}

function resolveBingLocale(query: string): { mkt: string; setlang: string } {
  if (/[\u3040-\u30FF]/.test(query)) {
    return { mkt: "ja-JP", setlang: "ja" };
  }
  if (/\p{Script=Han}/u.test(query)) {
    return { mkt: "zh-CN", setlang: "zh-Hans" };
  }
  return { mkt: "en-US", setlang: "en" };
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
  description: "News articles via Google News RSS and Bing News RSS (concurrent merge)",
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

    const bingLocale = resolveBingLocale(ctx.query);
    const bingUrl = new URL(BING_NEWS_RSS_URL);
    bingUrl.searchParams.set("q", ctx.query);
    bingUrl.searchParams.set("format", "rss");
    bingUrl.searchParams.set("mkt", bingLocale.mkt);
    bingUrl.searchParams.set("setlang", bingLocale.setlang);

    const [google, bing] = await Promise.all([
      fetchRssFeed("google", googleUrl, ctx),
      fetchRssFeed("bing", bingUrl, ctx),
    ]);

    if (ctx.signal.aborted) {
      return {
        items: [],
        status: { source: "news_rss", state: "timeout", attempted: true, detail: "aborted" },
      };
    }

    const rows = interleaveFeedRows(google.ok ? google.parsed : [], bing.ok ? bing.parsed : []);
    const items = dedupeNewsItems(rows, ctx.limit).map((row) => row.item);

    if (google.ok && bing.ok) {
      return {
        items,
        status: {
          source: "news_rss",
          state: items.length > 0 ? "ok" : "no-results",
          attempted: true,
          itemCount: items.length,
        },
      };
    }

    if (google.ok !== bing.ok) {
      const okFeed = google.ok ? google : bing;
      const failedFeed = google.ok ? bing : google;
      const failedDetail = !failedFeed.ok ? failedFeed.detail : "failed";
      const detail = items.length > 0 ? failedDetail : `${okFeed.feed}: 0 items; ${failedDetail}`;
      return {
        items,
        status: {
          source: "news_rss",
          state: "partial",
          attempted: true,
          itemCount: items.length,
          detail,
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
