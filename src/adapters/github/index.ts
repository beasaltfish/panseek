import { fetchWithRetry } from "../../core/http.js";
import type { Adapter, ResultItem, SearchContext, SourceState } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const GITHUB_API_BASE = "https://api.github.com";
const MAX_SNIPPET_LENGTH = 500;
const REPOS_PREFIX = "https://api.github.com/repos/";
const GH_TOKEN_TIMEOUT_MS = 2_000;

type EndpointKind = "repositories" | "issues";

interface GitHubRepo {
  id?: unknown;
  full_name?: unknown;
  html_url?: unknown;
  description?: unknown;
  owner?: { login?: unknown } | null;
  pushed_at?: unknown;
  updated_at?: unknown;
  created_at?: unknown;
  stargazers_count?: unknown;
  forks_count?: unknown;
  open_issues_count?: unknown;
  language?: unknown;
  topics?: unknown;
}

interface GitHubIssue {
  id?: unknown;
  html_url?: unknown;
  title?: unknown;
  body?: unknown;
  user?: { login?: unknown } | null;
  created_at?: unknown;
  updated_at?: unknown;
  comments?: unknown;
  state?: unknown;
  repository_url?: unknown;
  pull_request?: unknown;
}

type EndpointResult<T> =
  | { ok: true; items: T[] }
  | { ok: false; endpoint: EndpointKind; state: SourceState; detail: string };

const FAILURE_PRIORITY: SourceState[] = [
  "auth-failed",
  "rate-limited",
  "unreachable",
  "schema-drift",
  "error",
];

function sanitize(text: string, token?: string): string {
  if (!token) {
    return text;
  }
  return text.split(token).join("[REDACTED]");
}

function truncateText(value: string): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_SNIPPET_LENGTH) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_SNIPPET_LENGTH - 1)}…`;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringId(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return nonEmptyString(value);
}

function extractRepository(repositoryUrl: unknown): string | undefined {
  const url = nonEmptyString(repositoryUrl);
  if (!url) {
    return undefined;
  }
  if (url.startsWith(REPOS_PREFIX)) {
    return url.slice(REPOS_PREFIX.length) || undefined;
  }
  return undefined;
}

async function resolveToken(ctx: SearchContext): Promise<string | undefined> {
  const envToken = nonEmptyString(ctx.config.GITHUB_TOKEN);
  if (envToken) {
    return envToken;
  }
  if (!ctx.exec) {
    return undefined;
  }
  try {
    const res = await ctx.exec("gh", ["auth", "token"], { timeoutMs: GH_TOKEN_TIMEOUT_MS });
    if (res.code === 0) {
      return nonEmptyString(res.stdout);
    }
  } catch {
    // Ignore gh failures and proceed unauthenticated.
  }
  return undefined;
}

function buildHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "panseek",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function fetchEndpoint<T>(
  endpoint: EndpointKind,
  url: URL,
  headers: Record<string, string>,
  ctx: SearchContext,
  token?: string,
): Promise<EndpointResult<T>> {
  let res: Response;
  try {
    res = await fetchWithRetry(ctx.fetch, url.toString(), { headers, signal: ctx.signal });
  } catch (err) {
    if (ctx.signal.aborted || isAbortError(err)) {
      return { ok: false, endpoint, state: "timeout", detail: `${endpoint}: aborted` };
    }
    const msg = sanitize(err instanceof Error ? err.message : String(err), token);
    return { ok: false, endpoint, state: "unreachable", detail: `${endpoint}: ${msg}` };
  }

  if (res.status === 401) {
    return { ok: false, endpoint, state: "auth-failed", detail: `${endpoint}: HTTP 401` };
  }

  if (res.status === 429) {
    return { ok: false, endpoint, state: "rate-limited", detail: `${endpoint}: HTTP 429` };
  }

  if (res.status === 403) {
    const remaining = res.headers.get("x-ratelimit-remaining");
    if (remaining === "0") {
      return {
        ok: false,
        endpoint,
        state: "rate-limited",
        detail: `${endpoint}: HTTP 403 (rate limit exceeded)`,
      };
    }
    const bodyText = await res.text().catch(() => "");
    if (/rate limit/i.test(bodyText)) {
      return {
        ok: false,
        endpoint,
        state: "rate-limited",
        detail: `${endpoint}: HTTP 403 (rate limit exceeded)`,
      };
    }
    return { ok: false, endpoint, state: "error", detail: `${endpoint}: HTTP 403` };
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

  if (!data || typeof data !== "object" || !Array.isArray((data as { items?: unknown }).items)) {
    return {
      ok: false,
      endpoint,
      state: "schema-drift",
      detail: `${endpoint}: missing or non-array items`,
    };
  }

  return { ok: true, items: (data as { items: T[] }).items };
}

function mapRepo(repo: GitHubRepo, ctx: SearchContext): ResultItem | undefined {
  const rawId = stringId(repo.id);
  const fullName = nonEmptyString(repo.full_name);
  const htmlUrl = nonEmptyString(repo.html_url);
  if (!rawId || !fullName || !htmlUrl) {
    return undefined;
  }

  const publishedAt =
    nonEmptyString(repo.pushed_at) ?? nonEmptyString(repo.updated_at) ?? nonEmptyString(repo.created_at);
  if (!isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
    return undefined;
  }

  const stars = finiteNumber(repo.stargazers_count);
  const forks = finiteNumber(repo.forks_count);
  const openIssues = finiteNumber(repo.open_issues_count);

  const rawEngagement: Record<string, number> = {};
  if (stars !== undefined) {
    rawEngagement.stars = stars;
  }
  if (forks !== undefined) {
    rawEngagement.forks = forks;
  }
  if (openIssues !== undefined) {
    rawEngagement.openIssues = openIssues;
  }

  const description = nonEmptyString(repo.description);
  const snippet = description ? truncateText(description) : `${fullName} on GitHub (${stars ?? 0} stars)`;

  const topics = Array.isArray(repo.topics)
    ? repo.topics.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    : [];

  const metadata: Record<string, unknown> = {
    type: "repository",
    fullName,
    topics,
  };
  const language = nonEmptyString(repo.language);
  if (language) {
    metadata.language = language;
  }

  const item: ResultItem = {
    source: "github",
    id: `repo:${rawId}`,
    url: htmlUrl,
    title: fullName,
    snippet,
    metadata,
  };

  const ownerLogin = nonEmptyString(repo.owner?.login);
  if (ownerLogin) {
    item.author = { handle: ownerLogin };
  }
  if (publishedAt) {
    item.publishedAt = publishedAt;
  }
  if (stars !== undefined || Object.keys(rawEngagement).length > 0) {
    item.engagement = {};
    if (stars !== undefined) {
      item.engagement.score = stars;
    }
    if (Object.keys(rawEngagement).length > 0) {
      item.engagement.raw = rawEngagement;
    }
  }

  return item;
}

function mapIssue(issue: GitHubIssue, ctx: SearchContext): ResultItem | undefined {
  const rawId = stringId(issue.id);
  const htmlUrl = nonEmptyString(issue.html_url);
  const title = nonEmptyString(issue.title);
  if (!rawId || !htmlUrl || !title) {
    return undefined;
  }

  const publishedAt = nonEmptyString(issue.created_at) ?? nonEmptyString(issue.updated_at);
  if (!isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
    return undefined;
  }

  const isPr = issue.pull_request !== undefined && issue.pull_request !== null;
  const state = nonEmptyString(issue.state);
  const repository = extractRepository(issue.repository_url);
  const comments = finiteNumber(issue.comments);

  const body = nonEmptyString(issue.body);
  const kindLabel = isPr ? "pull request" : "issue";
  const snippet = body ? truncateText(body) : `GitHub ${kindLabel}${repository ? ` in ${repository}` : ""}`;

  const metadata: Record<string, unknown> = {
    type: isPr ? "pr" : "issue",
  };
  if (state) {
    metadata.state = state;
  }
  if (repository) {
    metadata.repository = repository;
  }

  const item: ResultItem = {
    source: "github",
    id: `issue:${rawId}`,
    url: htmlUrl,
    title,
    snippet,
    metadata,
  };

  const userLogin = nonEmptyString(issue.user?.login);
  if (userLogin) {
    item.author = { handle: userLogin };
  }
  if (publishedAt) {
    item.publishedAt = publishedAt;
  }
  if (comments !== undefined) {
    item.engagement = { comments };
  }

  return item;
}

function resolveBothFailedState(a: SourceState, b: SourceState): SourceState {
  for (const state of FAILURE_PRIORITY) {
    if (a === state || b === state) {
      return state;
    }
  }
  return "error";
}

export const githubAdapter: Adapter = {
  name: "github",
  displayName: "GitHub",
  description: "GitHub repositories, issues, and pull requests",
  aliases: ["gh"],
  tier: 0,
  runtime: "any",
  requirements: { optionalEnv: ["GITHUB_TOKEN"] },

  async search(ctx) {
    const token = await resolveToken(ctx);
    const headers = buildHeaders(token);

    const repoUrl = new URL(`${GITHUB_API_BASE}/search/repositories`);
    repoUrl.searchParams.set("q", `${ctx.query} pushed:>=${ctx.since}`);
    repoUrl.searchParams.set("sort", "stars");
    repoUrl.searchParams.set("order", "desc");
    repoUrl.searchParams.set("per_page", String(ctx.limit));

    const issueUrl = new URL(`${GITHUB_API_BASE}/search/issues`);
    issueUrl.searchParams.set("q", `${ctx.query} created:>=${ctx.since}`);
    issueUrl.searchParams.set("sort", "comments");
    issueUrl.searchParams.set("order", "desc");
    issueUrl.searchParams.set("per_page", String(ctx.limit));

    const [repoRes, issueRes] = await Promise.all([
      fetchEndpoint<GitHubRepo>("repositories", repoUrl, headers, ctx, token),
      fetchEndpoint<GitHubIssue>("issues", issueUrl, headers, ctx, token),
    ]);

    if (ctx.signal.aborted) {
      return {
        items: [],
        status: { source: "github", state: "timeout", attempted: true, detail: "aborted" },
      };
    }

    if (!repoRes.ok && !issueRes.ok) {
      const state = resolveBothFailedState(repoRes.state, issueRes.state);
      return {
        items: [],
        status: {
          source: "github",
          state,
          attempted: true,
          detail: sanitize(`${repoRes.detail}; ${issueRes.detail}`, token),
        },
      };
    }

    const seen = new Set<string>();
    const merged: ResultItem[] = [];

    if (repoRes.ok) {
      for (const repo of repoRes.items) {
        const mapped = mapRepo(repo, ctx);
        if (!mapped || seen.has(mapped.id)) {
          continue;
        }
        seen.add(mapped.id);
        merged.push(mapped);
      }
    }

    if (issueRes.ok) {
      for (const issue of issueRes.items) {
        const mapped = mapIssue(issue, ctx);
        if (!mapped || seen.has(mapped.id)) {
          continue;
        }
        seen.add(mapped.id);
        merged.push(mapped);
      }
    }

    const items = merged.slice(0, ctx.limit);

    if (!repoRes.ok || !issueRes.ok) {
      const failed = repoRes.ok ? issueRes : repoRes;
      return {
        items,
        status: {
          source: "github",
          state: "partial",
          attempted: true,
          itemCount: items.length,
          detail: !failed.ok ? sanitize(failed.detail, token) : undefined,
        },
      };
    }

    return {
      items,
      status: {
        source: "github",
        state: items.length === 0 ? "no-results" : "ok",
        attempted: true,
        itemCount: items.length,
      },
    };
  },
};
