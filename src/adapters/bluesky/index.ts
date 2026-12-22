import { redact } from "../../core/config.js";
import { fetchWithRetry } from "../../core/http.js";
import type { Adapter, ResultItem, SearchContext, SourceStatus } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const DEFAULT_SERVICE_URL = "https://bsky.social";
const MAX_TITLE_LENGTH = 120;
const MAX_SNIPPET_LENGTH = 500;
const SOURCE = "bluesky";

interface BlueskyAuthor {
  handle?: unknown;
  displayName?: unknown;
}

interface BlueskyRecord {
  text?: unknown;
  createdAt?: unknown;
}

interface BlueskyPost {
  uri?: unknown;
  cid?: unknown;
  author?: unknown;
  record?: unknown;
  likeCount?: unknown;
  repostCount?: unknown;
  replyCount?: unknown;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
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

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength - 1)}…`;
}

function extractTitleAndSnippet(rawText: string): { title: string; snippet: string } {
  const firstLine =
    rawText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  const cleaned = rawText.replace(/\s+/g, " ").trim();
  const title = truncateText(firstLine || cleaned || "Bluesky post", MAX_TITLE_LENGTH);
  const snippet = truncateText(cleaned, MAX_SNIPPET_LENGTH);
  return { title, snippet };
}

function extractRkey(uri: string): string | undefined {
  if (!uri.startsWith("at://")) {
    return undefined;
  }
  const rest = uri.slice("at://".length);
  const parts = rest.split("/");
  if (parts.length < 3) {
    return undefined;
  }
  const rkey = parts[parts.length - 1]?.trim();
  return rkey ? rkey : undefined;
}

function resolveBaseUrl(raw: string | undefined): string | undefined {
  const candidate = raw?.trim() || DEFAULT_SERVICE_URL;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }
  return candidate.replace(/\/+$/, "");
}

function safeErrorDetail(
  err: unknown,
  config: Record<string, string | undefined>,
  accessJwt?: string,
): string {
  const raw = err instanceof Error ? err.message : String(err);
  const redacted = redact(raw, config);
  if (accessJwt && accessJwt.length > 0) {
    return redacted.replaceAll(accessJwt, "[redacted]");
  }
  return redacted;
}

function mapPost(post: BlueskyPost, ctx: SearchContext): ResultItem | undefined {
  const uri = nonEmptyString(post.uri);
  if (!uri) {
    return undefined;
  }
  const rkey = extractRkey(uri);
  if (!rkey) {
    return undefined;
  }

  const authorObj =
    post.author && typeof post.author === "object" ? (post.author as BlueskyAuthor) : undefined;
  const handle = nonEmptyString(authorObj?.handle);
  if (!handle) {
    return undefined;
  }
  const displayName = nonEmptyString(authorObj?.displayName);

  const recordObj =
    post.record && typeof post.record === "object" ? (post.record as BlueskyRecord) : undefined;
  const publishedAt = nonEmptyString(recordObj?.createdAt);
  if (!isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
    return undefined;
  }

  const rawText = typeof recordObj?.text === "string" ? recordObj.text : "";
  const { title, snippet } = extractTitleAndSnippet(rawText);

  const likes = toFiniteNumber(post.likeCount);
  const reposts = toFiniteNumber(post.repostCount);
  const comments = toFiniteNumber(post.replyCount);
  const engagement: NonNullable<ResultItem["engagement"]> = {};
  if (likes !== undefined) {
    engagement.likes = likes;
  }
  if (reposts !== undefined) {
    engagement.reposts = reposts;
  }
  if (comments !== undefined) {
    engagement.comments = comments;
  }

  const cid = nonEmptyString(post.cid);
  const metadata: Record<string, unknown> = { uri };
  if (cid) {
    metadata.cid = cid;
  }

  const item: ResultItem = {
    source: SOURCE,
    id: uri,
    url: `https://bsky.app/profile/${encodeURIComponent(handle)}/post/${encodeURIComponent(rkey)}`,
    title,
    snippet,
    author: {
      handle,
      ...(displayName ? { displayName } : {}),
    },
    metadata,
  };

  if (publishedAt) {
    item.publishedAt = publishedAt;
  }
  if (Object.keys(engagement).length > 0) {
    item.engagement = engagement;
  }

  return item;
}

function fail(status: Omit<SourceStatus, "source">): { items: ResultItem[]; status: SourceStatus } {
  return { items: [], status: { source: SOURCE, ...status } };
}

export const blueskyAdapter: Adapter = {
  name: SOURCE,
  displayName: "Bluesky",
  description: "Bluesky posts via AT Protocol search",
  aliases: ["bsky"],
  tier: 1,
  runtime: "any",
  requirements: {
    anyOf: [{ env: ["BSKY_HANDLE", "BSKY_APP_PASSWORD"] }],
    optionalEnv: ["BSKY_SERVICE"],
  },

  async search(ctx) {
    const missing: string[] = [];
    const handle = nonEmptyString(ctx.config.BSKY_HANDLE);
    const appPassword = nonEmptyString(ctx.config.BSKY_APP_PASSWORD);
    if (!handle) {
      missing.push("BSKY_HANDLE");
    }
    if (!appPassword) {
      missing.push("BSKY_APP_PASSWORD");
    }
    if (missing.length > 0) {
      return fail({
        state: "skipped-unconfigured",
        attempted: false,
        detail: `missing env: ${missing.join(", ")}`,
      });
    }

    const baseUrl = resolveBaseUrl(ctx.config.BSKY_SERVICE);
    if (!baseUrl) {
      return fail({
        state: "error",
        attempted: false,
        detail: "invalid BSKY_SERVICE URL",
      });
    }

    let sessionRes: Response;
    try {
      sessionRes = await ctx.fetch(`${baseUrl}/xrpc/com.atproto.server.createSession`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ identifier: handle, password: appPassword }),
        signal: ctx.signal,
      });
    } catch (err) {
      if (ctx.signal.aborted || isAbortError(err)) {
        return fail({ state: "timeout", attempted: true, detail: "aborted" });
      }
      return fail({
        state: "unreachable",
        attempted: true,
        detail: safeErrorDetail(err, ctx.config),
      });
    }

    if (sessionRes.status === 400 || sessionRes.status === 401 || sessionRes.status === 403) {
      return fail({
        state: "auth-failed",
        attempted: true,
        detail: `bluesky: session authentication failed (HTTP ${sessionRes.status})`,
      });
    }
    if (sessionRes.status === 429) {
      return fail({ state: "rate-limited", attempted: true, detail: "HTTP 429" });
    }
    if (!sessionRes.ok) {
      return fail({
        state: sessionRes.status >= 500 ? "unreachable" : "error",
        attempted: true,
        detail: `HTTP ${sessionRes.status}`,
      });
    }

    let sessionData: unknown;
    try {
      sessionData = await sessionRes.json();
    } catch {
      return fail({ state: "schema-drift", attempted: true, detail: "invalid session JSON" });
    }
    const accessJwt =
      sessionData && typeof sessionData === "object"
        ? nonEmptyString((sessionData as { accessJwt?: unknown }).accessJwt)
        : undefined;
    if (!accessJwt) {
      return fail({ state: "schema-drift", attempted: true, detail: "missing accessJwt in session" });
    }

    const searchUrl = new URL(`${baseUrl}/xrpc/app.bsky.feed.searchPosts`);
    searchUrl.searchParams.set("q", ctx.query);
    searchUrl.searchParams.set("limit", String(Math.max(1, Math.min(100, ctx.limit))));
    searchUrl.searchParams.set("since", `${ctx.since}T00:00:00.000Z`);
    searchUrl.searchParams.set("until", `${ctx.until}T23:59:59.999Z`);

    let searchRes: Response;
    try {
      searchRes = await fetchWithRetry(ctx.fetch, searchUrl.toString(), {
        headers: {
          Authorization: `Bearer ${accessJwt}`,
          Accept: "application/json",
        },
        signal: ctx.signal,
      });
    } catch (err) {
      if (ctx.signal.aborted || isAbortError(err)) {
        return fail({ state: "timeout", attempted: true, detail: "aborted" });
      }
      return fail({
        state: "unreachable",
        attempted: true,
        detail: safeErrorDetail(err, ctx.config, accessJwt),
      });
    }

    if (searchRes.status === 401 || searchRes.status === 403) {
      return fail({
        state: "auth-failed",
        attempted: true,
        detail: `bluesky: search authentication failed (HTTP ${searchRes.status})`,
      });
    }
    if (searchRes.status === 429) {
      return fail({ state: "rate-limited", attempted: true, detail: "HTTP 429" });
    }
    if (!searchRes.ok) {
      return fail({
        state: searchRes.status >= 500 ? "unreachable" : "error",
        attempted: true,
        detail: `HTTP ${searchRes.status}`,
      });
    }

    let searchData: unknown;
    try {
      searchData = await searchRes.json();
    } catch {
      return fail({ state: "schema-drift", attempted: true, detail: "invalid search JSON" });
    }
    const posts =
      searchData && typeof searchData === "object" ? (searchData as { posts?: unknown }).posts : undefined;
    if (!Array.isArray(posts)) {
      return fail({ state: "schema-drift", attempted: true, detail: "expected posts array" });
    }

    const items: ResultItem[] = [];
    for (const rawPost of posts) {
      if (!rawPost || typeof rawPost !== "object") {
        continue;
      }
      const mapped = mapPost(rawPost as BlueskyPost, ctx);
      if (mapped) {
        items.push(mapped);
        if (items.length >= ctx.limit) {
          break;
        }
      }
    }

    return {
      items,
      status: {
        source: SOURCE,
        state: items.length === 0 ? "no-results" : "ok",
        attempted: true,
        itemCount: items.length,
      },
    };
  },
};
