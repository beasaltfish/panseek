import { load } from "cheerio/slim";
import { fetchWithRetry } from "../../core/http.js";
import type { Adapter, ResultItem } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const ARXIV_API_URL = "https://export.arxiv.org/api/query";
const MAX_SNIPPET_LENGTH = 500;
const ARXIV_ABS_PREFIX_RE = /^https?:\/\/arxiv\.org\/abs\//i;
const ARXIV_HTTP_PREFIX_RE = /^http:\/\/arxiv\.org\//i;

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

export const arxivAdapter: Adapter = {
  name: "arxiv",
  displayName: "arXiv",
  description: "arXiv preprints via Atom API",
  tier: 0,
  runtime: "any",
  requirements: {},

  async search(ctx) {
    const overfetch = Math.min(50, Math.max(20, ctx.limit * 2));
    const url = new URL(ARXIV_API_URL);
    url.searchParams.set("search_query", `all:${ctx.query}`);
    url.searchParams.set("sortBy", "submittedDate");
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
          items: [],
          status: { source: "arxiv", state: "timeout", attempted: true, detail: "aborted" },
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return {
        items: [],
        status: { source: "arxiv", state: "unreachable", attempted: true, detail: msg },
      };
    }

    if (res.status === 429) {
      return {
        items: [],
        status: { source: "arxiv", state: "rate-limited", attempted: true, detail: "HTTP 429" },
      };
    }

    if (!res.ok) {
      return {
        items: [],
        status: { source: "arxiv", state: "error", attempted: true, detail: `HTTP ${res.status}` },
      };
    }

    const body = await res.text();
    const $ = load(body, { xmlMode: true });

    if ($("feed").length === 0) {
      return {
        items: [],
        status: {
          source: "arxiv",
          state: "schema-drift",
          attempted: true,
          detail: "missing <feed> element",
        },
      };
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
