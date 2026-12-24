import { type CheerioAPI, load } from "cheerio/slim";
import { ResponseTooLargeError, fetchWithRetry, readTextCapped } from "../../core/http.js";
import type { Adapter, ResultItem, SearchContext, SourceStatus } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const ARXIV_API_URL = "https://export.arxiv.org/api/query";
const MAX_SNIPPET_LENGTH = 500;
const MS_PER_DAY = 86_400_000;
const ARXIV_ABS_PREFIX_RE = /^https?:\/\/arxiv\.org\/abs\//i;
const ARXIV_HTTP_PREFIX_RE = /^http:\/\/arxiv\.org\//i;
const ALPHANUM_RE = /[\p{L}\p{N}]/u;

type ArxivFeed = { ok: true; $: CheerioAPI; rawEntries: number } | { ok: false; status: SourceStatus };

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function collapseWhitespace(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function truncateText(text: string): string {
  if (text.length <= MAX_SNIPPET_LENGTH) {
    return text;
  }
  return `${text.slice(0, MAX_SNIPPET_LENGTH - 1)}…`;
}

function normalizeArxivUrl(url: string): string {
  return url.replace(ARXIV_HTTP_PREFIX_RE, "https://arxiv.org/");
}

function extractArxivId(rawId: string): string {
  return rawId.trim().replace(ARXIV_ABS_PREFIX_RE, "");
}

function cleanPhrase(query: string): string {
  return collapseWhitespace(query.replace(/"/g, " "));
}

function phraseClause(phrase: string): string {
  return `all:"${phrase}"`;
}

function andFallbackClause(phrase: string): string | undefined {
  const tokens = phrase.split(/\s+/).filter((token) => ALPHANUM_RE.test(token));
  if (tokens.length < 2) {
    return undefined;
  }
  return tokens.map((token) => `all:"${token}"`).join(" AND ");
}

function compactDay(date: string): string {
  return date.replace(/-/g, "");
}

function dateClause(since: string, until: string): string {
  const nextDayIso = new Date(Date.parse(`${until}T00:00:00Z`) + MS_PER_DAY).toISOString().slice(0, 10);
  return `submittedDate:[${compactDay(since)}0000 TO ${compactDay(nextDayIso)}0000]`;
}

function buildSearchQuery(clause: string, since: string, until: string): string {
  return `${clause} AND ${dateClause(since, until)}`;
}

async function fetchArxivFeed(
  searchQuery: string,
  overfetch: number,
  ctx: SearchContext,
): Promise<ArxivFeed> {
  const url = new URL(ARXIV_API_URL);
  url.searchParams.set("search_query", searchQuery);
  url.searchParams.set("sortBy", "relevance");
  url.searchParams.set("sortOrder", "descending");
  url.searchParams.set("max_results", String(overfetch));

  let res: Response;
  try {
    res = await fetchWithRetry(ctx.fetch, url, {
      headers: {
        Accept: "application/atom+xml, application/xml",
        "User-Agent": "panseek",
      },
      signal: ctx.signal,
    });
  } catch (err) {
    if (ctx.signal.aborted || isAbortError(err)) {
      return {
        ok: false,
        status: { source: "arxiv", state: "timeout", attempted: true, detail: "aborted" },
      };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: { source: "arxiv", state: "unreachable", attempted: true, detail: msg },
    };
  }

  if (res.status === 429) {
    return {
      ok: false,
      status: { source: "arxiv", state: "rate-limited", attempted: true, detail: "HTTP 429" },
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      status: { source: "arxiv", state: "error", attempted: true, detail: `HTTP ${res.status}` },
    };
  }

  let body: string;
  try {
    body = await readTextCapped(res);
  } catch (err) {
    if (err instanceof ResponseTooLargeError) {
      return {
        ok: false,
        status: { source: "arxiv", state: "error", attempted: true, detail: err.message },
      };
    }
    if (ctx.signal.aborted || isAbortError(err)) {
      return {
        ok: false,
        status: { source: "arxiv", state: "timeout", attempted: true, detail: "aborted" },
      };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: { source: "arxiv", state: "unreachable", attempted: true, detail: msg },
    };
  }
  const $ = load(body, { xmlMode: true });

  if ($("feed").length === 0) {
    return {
      ok: false,
      status: {
        source: "arxiv",
        state: "schema-drift",
        attempted: true,
        detail: "missing <feed> element",
      },
    };
  }

  return { ok: true, $, rawEntries: $("feed > entry").length };
}

export const arxivAdapter: Adapter = {
  name: "arxiv",
  displayName: "arXiv",
  description: "arXiv preprints via Atom API",
  tier: 0,
  defaultLookbackDays: 365,
  runtime: "any",
  requirements: {},

  async search(ctx) {
    const phrase = cleanPhrase(ctx.query);
    if (!phrase) {
      return {
        items: [],
        status: {
          source: "arxiv",
          state: "no-results",
          attempted: true,
          itemCount: 0,
        },
      };
    }

    const overfetch = Math.min(50, Math.max(20, ctx.limit * 2));
    const primary = await fetchArxivFeed(
      buildSearchQuery(phraseClause(phrase), ctx.since, ctx.until),
      overfetch,
      ctx,
    );
    if (!primary.ok) {
      return { items: [], status: primary.status };
    }

    let $ = primary.$;
    const fallbackClause = primary.rawEntries === 0 ? andFallbackClause(phrase) : undefined;
    if (fallbackClause) {
      ctx.log("arxiv: phrase query returned 0; retrying per-term AND");
      const fallback = await fetchArxivFeed(
        buildSearchQuery(fallbackClause, ctx.since, ctx.until),
        overfetch,
        ctx,
      );
      if (!fallback.ok) {
        return {
          items: [],
          status: {
            ...fallback.status,
            detail: `fallback query failed: ${fallback.status.detail ?? fallback.status.state}`,
          },
        };
      }
      $ = fallback.$;
    }

    const window = { since: ctx.since, until: ctx.until };
    const items: ResultItem[] = [];

    $("feed > entry").each((_, el) => {
      if (items.length >= ctx.limit) {
        return;
      }

      const entry = $(el);
      const rawId = entry.children("id").first().text().trim();
      const id = extractArxivId(rawId);
      const title = collapseWhitespace(entry.children("title").first().text());
      if (!id || !title) {
        return;
      }

      const publishedAt = entry.children("published").first().text().trim();
      if (!isInWindow(publishedAt, window)) {
        return;
      }

      const alternateHref = entry.children('link[rel="alternate"]').first().attr("href")?.trim();
      const rawUrl = alternateHref || rawId || `https://arxiv.org/abs/${id}`;
      const normalizedUrl = normalizeArxivUrl(rawUrl);

      const summary = truncateText(collapseWhitespace(entry.children("summary").first().text()));

      const authors: string[] = [];
      entry.children("author").each((__, authorEl) => {
        const name = collapseWhitespace($(authorEl).children("name").first().text());
        if (name) {
          authors.push(name);
        }
      });

      const categories: string[] = [];
      entry.children("category").each((__, catEl) => {
        const term = $(catEl).attr("term")?.trim();
        if (term) {
          categories.push(term);
        }
      });

      const rawPdfUrl = entry.children('link[title="pdf"]').first().attr("href")?.trim();
      const pdfUrl = rawPdfUrl ? normalizeArxivUrl(rawPdfUrl) : undefined;

      const metadata: Record<string, unknown> = {};
      if (authors.length > 0) {
        metadata.authors = authors;
      }
      if (categories.length > 0) {
        metadata.categories = categories;
      }
      if (pdfUrl) {
        metadata.pdfUrl = pdfUrl;
      }

      const item: ResultItem = {
        source: "arxiv",
        id,
        url: normalizedUrl,
        title,
        snippet: summary,
        publishedAt,
      };

      const firstAuthor = authors[0];
      if (firstAuthor) {
        item.author = { displayName: firstAuthor };
      }
      if (Object.keys(metadata).length > 0) {
        item.metadata = metadata;
      }

      items.push(item);
    });

    return {
      items,
      status: {
        source: "arxiv",
        state: items.length === 0 ? "no-results" : "ok",
        attempted: true,
        itemCount: items.length,
      },
    };
  },
};
