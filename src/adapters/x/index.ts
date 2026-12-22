import { redact } from "../../core/config.js";
import { fetchWithRetry } from "../../core/http.js";
import type { Adapter, ResultItem, SearchContext, SourceStatus } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const SOURCE = "x";
const X_RECENT_SEARCH_URL = "https://api.x.com/2/tweets/search/recent";
const XAI_RESPONSES_URL = "https://api.x.ai/v1/responses";
const X_ADAPTIVE_SEARCH_URL = "https://x.com/i/api/2/search/adaptive.json";
const MAX_TITLE_LENGTH = 120;
const MAX_SNIPPET_LENGTH = 500;
const ISO_PREFIX_RE = /^\d{4}-\d{2}-\d{2}(?:$|[T ])/;
const FENCED_JSON_RE = /```(?:json)?\s*([\s\S]*?)```/i;
const STATUS_ID_RE = /\/status\/(\d+)/;

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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
  const title = truncateText(firstLine || cleaned || "X post", MAX_TITLE_LENGTH);
  const snippet = truncateText(cleaned, MAX_SNIPPET_LENGTH);
  return { title, snippet };
}

function normalizeDateToIso(raw: unknown): string | undefined {
  const str = nonEmptyString(raw);
  if (!str) {
    return undefined;
  }
  const parsed = new Date(str);
  if (Number.isNaN(parsed.getTime())) {
    return undefined;
  }
  if (ISO_PREFIX_RE.test(str)) {
    return str;
  }
  return parsed.toISOString();
}

function buildStatusUrl(handle: string | undefined, id: string): string {
  if (handle) {
    return `https://x.com/${encodeURIComponent(handle)}/status/${encodeURIComponent(id)}`;
  }
  return `https://x.com/i/web/status/${encodeURIComponent(id)}`;
}

function normalizePostUrl(
  rawUrl: unknown,
  handle: string | undefined,
  id: string | undefined,
): string | undefined {
  const candidate = nonEmptyString(rawUrl);
  if (candidate) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        if (parsed.hostname === "twitter.com" || parsed.hostname === "www.twitter.com") {
          parsed.hostname = "x.com";
        }
        return parsed.toString();
      }
    } catch {
      // fall through to id-based URL
    }
  }
  if (id) {
    return buildStatusUrl(handle, id);
  }
  return undefined;
}

function safeErrorDetail(
  err: unknown,
  config: Record<string, string | undefined>,
  extraSecrets: Array<string | undefined> = [],
): string {
  const raw = err instanceof Error ? err.message : String(err);
  let out = redact(raw, config);
  const secrets = extraSecrets
    .filter((s): s is string => typeof s === "string" && s.length > 0)
    .sort((a, b) => b.length - a.length);
  for (const secret of secrets) {
    out = out.replaceAll(secret, "[redacted]");
  }
  return out;
}

function fail(status: Omit<SourceStatus, "source">): { items: ResultItem[]; status: SourceStatus } {
  return { items: [], status: { source: SOURCE, ...status } };
}

function extractPostsArrayFromJson(parsed: unknown): unknown[] | undefined {
  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (isPlainObject(parsed)) {
    if (Array.isArray(parsed.posts)) {
      return parsed.posts;
    }
    if (Array.isArray(parsed.items)) {
      return parsed.items;
    }
  }
  return undefined;
}

function parseJsonFromText(text: string): unknown[] | undefined {
  const trimmed = text.trim();
  if (!trimmed) {
    return undefined;
  }

  const candidates = [trimmed];
  const fencedMatch = FENCED_JSON_RE.exec(trimmed);
  if (fencedMatch?.[1]) {
    candidates.unshift(fencedMatch[1].trim());
  }

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      const arr = extractPostsArrayFromJson(parsed);
      if (arr !== undefined) {
        return arr;
      }
    } catch {
      // try next candidate
    }
  }
  return undefined;
}

function extractXaiPosts(payload: unknown): unknown[] | undefined {
  if (!isPlainObject(payload)) {
    return Array.isArray(payload) ? payload : undefined;
  }

  const direct = extractPostsArrayFromJson(payload);
  if (direct !== undefined) {
    return direct;
  }

  const outputText = nonEmptyString(payload.output_text);
  if (outputText) {
    const parsed = parseJsonFromText(outputText);
    if (parsed !== undefined) {
      return parsed;
    }
  }

  if (Array.isArray(payload.output)) {
    for (const entry of payload.output) {
      if (!isPlainObject(entry) || !Array.isArray(entry.content)) {
        continue;
      }
      for (const part of entry.content) {
        if (!isPlainObject(part)) {
          continue;
        }
        const text = nonEmptyString(part.text);
        if (!text) {
          continue;
        }
        const parsed = parseJsonFromText(text);
        if (parsed !== undefined) {
          return parsed;
        }
      }
    }
  }

  return undefined;
}

async function searchViaV2(
  ctx: SearchContext,
  bearerToken: string,
): Promise<{ items: ResultItem[]; status: SourceStatus }> {
  const url = new URL(X_RECENT_SEARCH_URL);
  url.searchParams.set("query", ctx.query);
  url.searchParams.set("max_results", String(Math.max(10, Math.min(100, ctx.limit))));
  url.searchParams.set("start_time", `${ctx.since}T00:00:00Z`);
  url.searchParams.set("end_time", `${ctx.until}T23:59:59Z`);
  url.searchParams.set("tweet.fields", "created_at,public_metrics,author_id");
  url.searchParams.set("expansions", "author_id");
  url.searchParams.set("user.fields", "username,name");

  let res: Response;
  try {
    res = await fetchWithRetry(ctx.fetch, url.toString(), {
      headers: {
        Authorization: `Bearer ${bearerToken}`,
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
      detail: safeErrorDetail(err, ctx.config, [bearerToken]),
    });
  }

  if (res.status === 401 || res.status === 403) {
    return fail({
      state: "auth-failed",
      attempted: true,
      detail: `x: API authentication failed (HTTP ${res.status})`,
    });
  }
  if (res.status === 429) {
    return fail({ state: "rate-limited", attempted: true, detail: "HTTP 429" });
  }
  if (!res.ok) {
    return fail({
      state: res.status >= 500 ? "unreachable" : "error",
      attempted: true,
      detail: `HTTP ${res.status}`,
    });
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return fail({ state: "schema-drift", attempted: true, detail: "invalid X API JSON" });
  }
  if (!isPlainObject(body)) {
    return fail({ state: "schema-drift", attempted: true, detail: "expected object payload" });
  }

  const data = body.data;
  const meta = isPlainObject(body.meta) ? body.meta : undefined;
  const hasValidMeta = meta !== undefined && toFiniteNumber(meta.result_count) !== undefined;
  if (!Array.isArray(data)) {
    if (data === undefined && hasValidMeta) {
      return {
        items: [],
        status: { source: SOURCE, state: "no-results", attempted: true, itemCount: 0 },
      };
    }
    return fail({ state: "schema-drift", attempted: true, detail: "expected data array or valid meta" });
  }

  const usersById = new Map<string, { handle?: string; displayName?: string }>();
  if (isPlainObject(body.includes) && Array.isArray(body.includes.users)) {
    for (const rawUser of body.includes.users) {
      if (!isPlainObject(rawUser)) {
        continue;
      }
      const id = nonEmptyString(rawUser.id);
      if (!id) {
        continue;
      }
      const handle = nonEmptyString(rawUser.username);
      const displayName = nonEmptyString(rawUser.name);
      if (handle || displayName) {
        usersById.set(id, {
          ...(handle ? { handle } : {}),
          ...(displayName ? { displayName } : {}),
        });
      }
    }
  }

  const items: ResultItem[] = [];
  for (const rawTweet of data) {
    if (!isPlainObject(rawTweet)) {
      continue;
    }
    const id = nonEmptyString(rawTweet.id);
    if (!id) {
      continue;
    }
    const publishedAt = normalizeDateToIso(rawTweet.created_at);
    if (!isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
      continue;
    }

    const authorId = nonEmptyString(rawTweet.author_id);
    const author = authorId ? usersById.get(authorId) : undefined;
    const rawText = typeof rawTweet.text === "string" ? rawTweet.text : "";
    const { title, snippet } = extractTitleAndSnippet(rawText);

    const metrics = isPlainObject(rawTweet.public_metrics) ? rawTweet.public_metrics : undefined;
    const likes = toFiniteNumber(metrics?.like_count);
    const reposts = toFiniteNumber(metrics?.retweet_count);
    const comments = toFiniteNumber(metrics?.reply_count);
    const views = toFiniteNumber(metrics?.impression_count);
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
    if (views !== undefined) {
      engagement.views = views;
    }

    const item: ResultItem = {
      source: SOURCE,
      id,
      url: buildStatusUrl(author?.handle, id),
      title,
      snippet,
      metadata: {
        id,
        ...(authorId ? { authorId } : {}),
      },
    };
    if (author) {
      item.author = author;
    }
    if (publishedAt) {
      item.publishedAt = publishedAt;
    }
    if (Object.keys(engagement).length > 0) {
      item.engagement = engagement;
    }

    items.push(item);
    if (items.length >= ctx.limit) {
      break;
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
}

async function searchViaXai(
  ctx: SearchContext,
  apiKey: string,
): Promise<{ items: ResultItem[]; status: SourceStatus }> {
  let res: Response;
  try {
    res = await fetchWithRetry(ctx.fetch, XAI_RESPONSES_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        model: "grok-3-mini",
        input: `Search X posts for: ${ctx.query}. Return up to ${ctx.limit} matching posts as JSON array of {id, url, text, author_handle, author_name, created_at, likes, reposts, replies}.`,
        tools: [{ type: "x_search", from_date: ctx.since, to_date: ctx.until }],
      }),
      signal: ctx.signal,
    });
  } catch (err) {
    if (ctx.signal.aborted || isAbortError(err)) {
      return fail({ state: "timeout", attempted: true, detail: "aborted" });
    }
    return fail({
      state: "unreachable",
      attempted: true,
      detail: safeErrorDetail(err, ctx.config, [apiKey]),
    });
  }

  if (res.status === 401 || res.status === 403) {
    return fail({
      state: "auth-failed",
      attempted: true,
      detail: `x: xAI authentication failed (HTTP ${res.status})`,
    });
  }
  if (res.status === 429) {
    return fail({ state: "rate-limited", attempted: true, detail: "HTTP 429" });
  }
  if (!res.ok) {
    return fail({
      state: res.status >= 500 ? "unreachable" : "error",
      attempted: true,
      detail: `HTTP ${res.status}`,
    });
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return fail({ state: "schema-drift", attempted: true, detail: "invalid xAI JSON" });
  }

  const posts = extractXaiPosts(body);
  if (!posts) {
    return fail({ state: "schema-drift", attempted: true, detail: "could not parse xAI posts array" });
  }

  const items: ResultItem[] = [];
  for (const rawPost of posts) {
    if (!isPlainObject(rawPost)) {
      continue;
    }
    const publishedAt = normalizeDateToIso(rawPost.created_at);
    if (!isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
      continue;
    }

    const rawHandle = nonEmptyString(rawPost.author_handle)?.replace(/^@/, "");
    const displayName = nonEmptyString(rawPost.author_name);
    const rawId = nonEmptyString(rawPost.id);
    const urlStr = nonEmptyString(rawPost.url);
    const idFromUrl = urlStr ? STATUS_ID_RE.exec(urlStr)?.[1] : undefined;
    const id = rawId ?? idFromUrl ?? urlStr;
    const url = normalizePostUrl(rawPost.url, rawHandle, rawId ?? idFromUrl);
    if (!id || !url) {
      continue;
    }

    const rawText = typeof rawPost.text === "string" ? rawPost.text : "";
    const { title, snippet } = extractTitleAndSnippet(rawText);

    const likes = toFiniteNumber(rawPost.likes);
    const reposts = toFiniteNumber(rawPost.reposts);
    const comments = toFiniteNumber(rawPost.replies);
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

    const item: ResultItem = {
      source: SOURCE,
      id,
      url,
      title,
      snippet,
      metadata: { id },
    };
    if (rawHandle || displayName) {
      item.author = {
        ...(rawHandle ? { handle: rawHandle } : {}),
        ...(displayName ? { displayName } : {}),
      };
    }
    if (publishedAt) {
      item.publishedAt = publishedAt;
    }
    if (Object.keys(engagement).length > 0) {
      item.engagement = engagement;
    }

    items.push(item);
    if (items.length >= ctx.limit) {
      break;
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
}

async function searchViaCookies(
  ctx: SearchContext,
  authToken: string,
  ct0: string,
): Promise<{ items: ResultItem[]; status: SourceStatus }> {
  const url = new URL(X_ADAPTIVE_SEARCH_URL);
  url.searchParams.set("q", ctx.query);
  url.searchParams.set("count", String(Math.max(1, ctx.limit)));
  url.searchParams.set("tweet_mode", "extended");
  url.searchParams.set("query_source", "typed_query");

  let res: Response;
  try {
    res = await fetchWithRetry(ctx.fetch, url.toString(), {
      headers: {
        Cookie: `auth_token=${authToken}; ct0=${ct0}`,
        "x-csrf-token": ct0,
        "x-twitter-auth-type": "OAuth2Session",
        "x-twitter-active-user": "yes",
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
      detail: safeErrorDetail(err, ctx.config, [authToken, ct0]),
    });
  }

  if (res.status === 401 || res.status === 403) {
    return fail({
      state: "auth-failed",
      attempted: true,
      detail: `x: cookie authentication failed (HTTP ${res.status})`,
    });
  }
  if (res.status === 429) {
    return fail({ state: "rate-limited", attempted: true, detail: "HTTP 429" });
  }
  if (!res.ok) {
    return fail({
      state: res.status >= 500 ? "unreachable" : "error",
      attempted: true,
      detail: `HTTP ${res.status}`,
    });
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return fail({ state: "schema-drift", attempted: true, detail: "invalid adaptive search JSON" });
  }
  if (
    !isPlainObject(body) ||
    !isPlainObject(body.globalObjects) ||
    !isPlainObject(body.globalObjects.tweets)
  ) {
    return fail({ state: "schema-drift", attempted: true, detail: "missing globalObjects.tweets" });
  }

  const tweetsObj = body.globalObjects.tweets;
  const usersObj = isPlainObject(body.globalObjects.users) ? body.globalObjects.users : {};

  const items: ResultItem[] = [];
  for (const [mapKey, rawTweet] of Object.entries(tweetsObj)) {
    if (!isPlainObject(rawTweet)) {
      continue;
    }
    const id = nonEmptyString(rawTweet.id_str) ?? nonEmptyString(mapKey);
    if (!id) {
      continue;
    }

    const publishedAt = normalizeDateToIso(rawTweet.created_at);
    if (!isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
      continue;
    }

    const userId = nonEmptyString(rawTweet.user_id_str);
    const rawUser = userId && isPlainObject(usersObj[userId]) ? usersObj[userId] : undefined;
    const screenName = nonEmptyString(rawUser?.screen_name);
    const displayName = nonEmptyString(rawUser?.name);

    const rawText =
      typeof rawTweet.full_text === "string"
        ? rawTweet.full_text
        : typeof rawTweet.text === "string"
          ? rawTweet.text
          : "";
    const { title, snippet } = extractTitleAndSnippet(rawText);

    const likes = toFiniteNumber(rawTweet.favorite_count);
    const reposts = toFiniteNumber(rawTweet.retweet_count);
    const comments = toFiniteNumber(rawTweet.reply_count);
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

    const item: ResultItem = {
      source: SOURCE,
      id,
      url: buildStatusUrl(screenName, id),
      title,
      snippet,
      metadata: {
        id,
        ...(userId ? { authorId: userId } : {}),
      },
    };
    if (screenName || displayName) {
      item.author = {
        ...(screenName ? { handle: screenName } : {}),
        ...(displayName ? { displayName } : {}),
      };
    }
    if (publishedAt) {
      item.publishedAt = publishedAt;
    }
    if (Object.keys(engagement).length > 0) {
      item.engagement = engagement;
    }

    items.push(item);
    if (items.length >= ctx.limit) {
      break;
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
}

export const xAdapter: Adapter = {
  name: SOURCE,
  displayName: "X",
  description: "X (Twitter) posts via X API v2, xAI search, or explicit cookie jar",
  aliases: ["twitter"],
  tier: 2,
  runtime: "any",
  requirements: {
    anyOf: [
      { env: ["X_BEARER_TOKEN"] },
      { env: ["XAI_API_KEY"] },
      { env: ["AUTH_TOKEN", "CT0"] },
      { env: ["PANSEEK_FROM_BROWSER"], envEquals: { PANSEEK_BROWSER_CONSENT: "true" } },
    ],
  },

  async search(ctx) {
    const bearerToken = nonEmptyString(ctx.config.X_BEARER_TOKEN);
    if (bearerToken) {
      return searchViaV2(ctx, bearerToken);
    }

    const xaiApiKey = nonEmptyString(ctx.config.XAI_API_KEY);
    if (xaiApiKey) {
      return searchViaXai(ctx, xaiApiKey);
    }

    const authToken = nonEmptyString(ctx.config.AUTH_TOKEN);
    const ct0 = nonEmptyString(ctx.config.CT0);
    if (authToken && ct0) {
      return searchViaCookies(ctx, authToken, ct0);
    }

    const consentGranted = ctx.config.PANSEEK_BROWSER_CONSENT?.trim().toLowerCase() === "true";
    const browserListRaw = nonEmptyString(ctx.config.PANSEEK_FROM_BROWSER);
    if (consentGranted && browserListRaw) {
      const browsers = browserListRaw
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      if (browsers.length > 0) {
        const cookies = await ctx.readBrowserCookies?.("x.com", browsers);
        const cookieAuth = nonEmptyString(cookies?.auth_token);
        const cookieCt0 = nonEmptyString(cookies?.ct0);
        if (cookieAuth && cookieCt0) {
          return searchViaCookies(ctx, cookieAuth, cookieCt0);
        }
        return fail({
          state: "auth-failed",
          attempted: true,
          itemCount: 0,
          detail: "x: could not read x.com session cookies from browser",
        });
      }
    }

    return fail({
      state: "skipped-unconfigured",
      attempted: false,
      detail:
        "missing env: X_BEARER_TOKEN or XAI_API_KEY or AUTH_TOKEN + CT0 or PANSEEK_BROWSER_CONSENT=true + PANSEEK_FROM_BROWSER",
    });
  },
};
