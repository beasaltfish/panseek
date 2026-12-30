import { load } from "cheerio/slim";
import { redact } from "./config.js";
import { fetchWithRetry } from "./http.js";
import { type HostPacer, createHostPacer } from "./pacing.js";
import type { WebResult, WebSearchOutcome } from "./types.js";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const CAPTCHA_RE = /captcha|anomaly-modal|bots use duckduckgo|you have been blocked|anubis_challenge/i;
const TRUTHY_FLAG_RE = /^(1|true|yes|on)$/i;

type RungId = "ddg" | "startpage" | "brave-html" | "searxng";
type PaidBackendId = "brave" | "exa" | "serper" | "parallel";

const PAID_BACKENDS: ReadonlyArray<{ id: PaidBackendId; envVar: string }> = [
  { id: "brave", envVar: "BRAVE_API_KEY" },
  { id: "exa", envVar: "EXA_API_KEY" },
  { id: "serper", envVar: "SERPER_API_KEY" },
  { id: "parallel", envVar: "PARALLEL_API_KEY" },
];

type RungResult =
  | { kind: "empty" }
  | { kind: "rate-limited"; detail: string }
  | { kind: "skipped-blocked"; detail: string }
  | { kind: "error"; detail: string }
  | { kind: "unreachable"; detail: string };

export interface WebSearchDeps {
  config: Record<string, string | undefined>;
  fetch: typeof fetch;
  webBackend?: string;
  log?: (msg: string) => void;
  pacer?: HostPacer;
  maxConcurrent?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface WebSearchOptions {
  count?: number;
  site?: string;
  signal?: AbortSignal;
}

function cleanText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function parseHttpUrl(raw: string): URL | undefined {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function extractDomain(rawUrl: string): string | undefined {
  const parsed = parseHttpUrl(rawUrl);
  return parsed?.hostname || undefined;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return true;
  }
  return err instanceof Error && err.name === "AbortError";
}

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  return new Error("aborted");
}

function unwrapDuckDuckGoUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, "https://duckduckgo.com");
  } catch {
    return undefined;
  }

  const host = parsed.hostname.toLowerCase();
  const isDdgHost = host === "duckduckgo.com" || host.endsWith(".duckduckgo.com");

  if (isDdgHost && parsed.pathname.startsWith("/y.js")) {
    return undefined;
  }

  if (isDdgHost && (parsed.pathname === "/l/" || parsed.pathname === "/l")) {
    const uddg = parsed.searchParams.get("uddg");
    if (!uddg) {
      return undefined;
    }
    return parseHttpUrl(uddg) ? uddg : undefined;
  }

  return parseHttpUrl(trimmed) ? trimmed : undefined;
}

function toWebResult(title: string, url: string, snippet: string, publishedAt?: string): WebResult {
  const domain = extractDomain(url);
  return {
    title,
    url,
    snippet,
    ...(publishedAt ? { publishedAt } : {}),
    ...(domain ? { domain } : {}),
  };
}

export function parseDuckDuckGoHtml(html: string): WebResult[] {
  const $ = load(html);
  const results: WebResult[] = [];

  $(".result").each((_idx, el) => {
    const node = $(el);
    if (node.hasClass("result--ad")) {
      return;
    }
    const anchor = node.find("a.result__a").first();
    const rawHref = anchor.attr("href") ?? "";
    const url = unwrapDuckDuckGoUrl(rawHref);
    if (!url) {
      return;
    }
    const title = cleanText(anchor.text());
    if (!title) {
      return;
    }
    const snippet = cleanText(node.find(".result__snippet").first().text());
    results.push(toWebResult(title, url, snippet));
  });

  return results;
}

export function parseStartpageHtml(html: string): WebResult[] {
  const $ = load(html);
  const results: WebResult[] = [];

  $(".w-gl__result").each((_idx, el) => {
    const node = $(el);
    const anchor = node.find("a.w-gl__result-title, .w-gl__result-title a, .w-gl__result-title").first();
    const url = (anchor.attr("href") ?? "").trim();
    if (!parseHttpUrl(url)) {
      return;
    }
    const title = cleanText(anchor.text());
    if (!title) {
      return;
    }
    const snippet = cleanText(node.find(".w-gl__description").first().text());
    results.push(toWebResult(title, url, snippet));
  });

  return results;
}

export function parseBraveHtml(html: string): WebResult[] {
  const $ = load(html);
  const results: WebResult[] = [];

  $('.snippet[data-type="web"]').each((_idx, el) => {
    const node = $(el);
    const anchor = node.find("a[href]").first();
    const url = (anchor.attr("href") ?? "").trim();
    if (!parseHttpUrl(url)) {
      return;
    }
    const title = cleanText(node.find(".title").first().text() || anchor.text());
    if (!title) {
      return;
    }
    const snippet = cleanText(node.find(".snippet-description").first().text());
    results.push(toWebResult(title, url, snippet));
  });

  return results;
}

export function parseSearxngJson(json: unknown): WebResult[] {
  if (!json || typeof json !== "object") {
    return [];
  }
  const rawResults = (json as { results?: unknown }).results;
  if (!Array.isArray(rawResults)) {
    return [];
  }

  const results: WebResult[] = [];
  for (const entry of rawResults) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const row = entry as Record<string, unknown>;
    const rawUrl = typeof row.url === "string" ? row.url.trim() : "";
    if (!parseHttpUrl(rawUrl)) {
      continue;
    }
    const title = typeof row.title === "string" ? cleanText(row.title) : "";
    if (!title) {
      continue;
    }
    const snippet = typeof row.content === "string" ? cleanText(row.content) : "";
    const publishedAt =
      typeof row.publishedDate === "string" && row.publishedDate.trim()
        ? row.publishedDate.trim()
        : undefined;
    results.push(toWebResult(title, rawUrl, snippet, publishedAt));
  }

  return results;
}

function buildEffectiveQuery(query: string, site: string | undefined): string {
  const trimmedSite = site?.trim();
  if (!trimmedSite) {
    return query;
  }
  const siteRe = new RegExp(`(?:^|\\s)site:${escapeRegExp(trimmedSite)}(?=\\s|$)`, "i");
  if (siteRe.test(query)) {
    return query;
  }
  return `site:${trimmedSite} ${query}`;
}

function resolveSearxngBase(raw: string | undefined): URL | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return undefined;
  }
  const parsed = parseHttpUrl(trimmed);
  if (!parsed) {
    return undefined;
  }
  const basePath = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = `${basePath}/search`;
  parsed.search = "";
  parsed.hash = "";
  return parsed;
}

function buildRungUrl(rung: RungId, query: string, searxngBase?: URL): URL {
  if (rung === "ddg") {
    const url = new URL("https://html.duckduckgo.com/html/");
    url.searchParams.set("q", query);
    return url;
  }
  if (rung === "startpage") {
    const url = new URL("https://www.startpage.com/sp/search");
    url.searchParams.set("query", query);
    return url;
  }
  if (rung === "brave-html") {
    const url = new URL("https://search.brave.com/search");
    url.searchParams.set("q", query);
    return url;
  }
  const url = new URL((searxngBase ?? new URL("http://localhost/search")).toString());
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  return url;
}

function parseRungBody(rung: RungId, body: string): { items: WebResult[]; invalidJson?: boolean } {
  if (rung === "ddg") {
    return { items: parseDuckDuckGoHtml(body) };
  }
  if (rung === "startpage") {
    return { items: parseStartpageHtml(body) };
  }
  if (rung === "brave-html") {
    return { items: parseBraveHtml(body) };
  }
  try {
    return { items: parseSearxngJson(JSON.parse(body)) };
  } catch {
    return { items: [], invalidJson: true };
  }
}

function pickOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function joinStringList(value: unknown): string {
  if (!Array.isArray(value)) {
    return "";
  }
  return value
    .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    .map((entry) => cleanText(entry))
    .join(" ... ");
}

function parsePaidResults(
  backend: PaidBackendId,
  payload: unknown,
): { ok: true; items: WebResult[] } | { ok: false; detail: string } {
  if (!payload || typeof payload !== "object") {
    return { ok: false, detail: `${backend}: invalid response object` };
  }
  const obj = payload as Record<string, unknown>;
  let rawResults: unknown;
  if (backend === "brave") {
    const web = obj.web;
    rawResults = web && typeof web === "object" ? (web as Record<string, unknown>).results : undefined;
  } else if (backend === "serper") {
    rawResults = obj.organic;
  } else {
    rawResults = obj.results;
  }

  if (!Array.isArray(rawResults)) {
    return { ok: false, detail: `${backend}: missing results array` };
  }

  const items: WebResult[] = [];
  for (const entry of rawResults) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const row = entry as Record<string, unknown>;
    const rawUrl =
      backend === "serper"
        ? typeof row.link === "string"
          ? row.link.trim()
          : ""
        : typeof row.url === "string"
          ? row.url.trim()
          : "";
    if (!parseHttpUrl(rawUrl)) {
      continue;
    }
    const title = typeof row.title === "string" ? cleanText(row.title) : "";
    if (!title) {
      continue;
    }

    let snippet = "";
    let publishedAt: string | undefined;
    if (backend === "brave") {
      snippet = typeof row.description === "string" ? cleanText(row.description) : "";
      publishedAt = pickOptionalString(row.page_age) ?? pickOptionalString(row.age);
    } else if (backend === "exa") {
      snippet =
        typeof row.text === "string" && row.text.trim()
          ? cleanText(row.text)
          : joinStringList(row.highlights);
      publishedAt = pickOptionalString(row.publishedDate);
    } else if (backend === "serper") {
      snippet = typeof row.snippet === "string" ? cleanText(row.snippet) : "";
      publishedAt = pickOptionalString(row.date);
    } else {
      snippet =
        joinStringList(row.excerpts) || (typeof row.snippet === "string" ? cleanText(row.snippet) : "");
      publishedAt = pickOptionalString(row.publish_date);
    }

    items.push(toWebResult(title, rawUrl, snippet, publishedAt));
  }

  if (rawResults.length > 0 && items.length === 0) {
    return { ok: false, detail: `${backend}: unrecognized result item shape` };
  }

  return { ok: true, items };
}

function buildPaidRequest(
  backend: PaidBackendId,
  apiKey: string,
  query: string,
  count: number,
  site: string | undefined,
  signal: AbortSignal | undefined,
): { url: string; init: RequestInit } {
  const effectiveQuery = buildEffectiveQuery(query, site);
  const trimmedSite = site?.trim();

  if (backend === "brave") {
    const url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.searchParams.set("q", effectiveQuery);
    url.searchParams.set("count", String(Math.max(1, Math.min(20, count))));
    return {
      url: url.toString(),
      init: {
        method: "GET",
        headers: {
          "X-Subscription-Token": apiKey,
          Accept: "application/json",
        },
        signal,
      },
    };
  }

  if (backend === "exa") {
    return {
      url: "https://api.exa.ai/search",
      init: {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          query,
          numResults: count,
          ...(trimmedSite ? { includeDomains: [trimmedSite] } : {}),
        }),
        signal,
      },
    };
  }

  if (backend === "serper") {
    return {
      url: "https://google.serper.dev/search",
      init: {
        method: "POST",
        headers: {
          "X-API-KEY": apiKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          q: effectiveQuery,
          num: Math.max(1, Math.min(10, count)),
        }),
        signal,
      },
    };
  }

  return {
    url: "https://api.parallel.ai/v1beta/search",
    init: {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        objective: effectiveQuery,
        max_results: count,
      }),
      signal,
    },
  };
}

export function createWebSearch(
  deps: WebSearchDeps,
): (query: string, opts?: WebSearchOptions) => Promise<WebSearchOutcome> {
  const pacer = deps.pacer ?? createHostPacer({ sleep: deps.sleep });
  const maxConcurrent = Math.max(1, deps.maxConcurrent ?? 2);
  const rawBackend = (deps.webBackend ?? "").trim().toLowerCase();
  const rawSearxngUrl = deps.config.PANSEEK_SEARXNG_URL?.trim();
  const searxngBase = resolveSearxngBase(rawSearxngUrl);
  const searxngFirst = TRUTHY_FLAG_RE.test((deps.config.PANSEEK_SEARXNG_FIRST ?? "").trim());
  const blockedRungs = new Set<RungId>();

  let inFlight = 0;
  const waiters: Array<() => void> = [];

  async function withSemaphore<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      throw createAbortError(signal);
    }
    if (inFlight < maxConcurrent) {
      inFlight += 1;
    } else {
      await new Promise<void>((resolve, reject) => {
        const onRelease = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        const onAbort = () => {
          const idx = waiters.indexOf(onRelease);
          if (idx >= 0) {
            waiters.splice(idx, 1);
          }
          reject(createAbortError(signal));
        };
        waiters.push(onRelease);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    try {
      return await fn();
    } finally {
      const next = waiters.shift();
      if (next) {
        next();
      } else {
        inFlight -= 1;
      }
    }
  }

  async function runPaidBackend(
    backend: PaidBackendId,
    envVar: string,
    query: string,
    count: number,
    opts?: WebSearchOptions,
  ): Promise<WebSearchOutcome> {
    const signal = opts?.signal;
    const apiKey = deps.config[envVar]?.trim();
    if (!apiKey) {
      return { items: [], state: "skipped-unconfigured", detail: `needs env: ${envVar}` };
    }

    const request = buildPaidRequest(backend, apiKey, query, count, opts?.site, signal);
    let response: Response;
    try {
      response = await fetchWithRetry(deps.fetch, request.url, request.init, {
        sleep: deps.sleep,
      });
    } catch (err) {
      if (isAbortError(err, signal)) {
        return { items: [], state: "timeout", detail: "aborted" };
      }
      const message = redact(err instanceof Error ? err.message : String(err), deps.config);
      deps.log?.(`websearch: ${backend} unreachable (${message})`);
      return { items: [], state: "unreachable", detail: `${backend}: ${message}` };
    }

    if (response.status === 401 || response.status === 403) {
      const detail = `${backend}: HTTP ${response.status}`;
      deps.log?.(`websearch: ${detail}`);
      return { items: [], state: "auth-failed", detail };
    }

    if (response.status === 429) {
      const detail = `${backend}: HTTP 429`;
      deps.log?.(`websearch: ${detail}`);
      return { items: [], state: "rate-limited", detail };
    }

    if (!response.ok) {
      const detail = `${backend}: HTTP ${response.status}`;
      deps.log?.(`websearch: ${detail}`);
      return {
        items: [],
        state: response.status >= 500 ? "unreachable" : "error",
        detail,
      };
    }

    let body: string;
    try {
      body = await response.text();
    } catch (err) {
      if (isAbortError(err, signal)) {
        return { items: [], state: "timeout", detail: "aborted" };
      }
      const message = redact(err instanceof Error ? err.message : String(err), deps.config);
      return { items: [], state: "unreachable", detail: `${backend}: ${message}` };
    }

    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      return { items: [], state: "schema-drift", detail: `${backend}: invalid JSON` };
    }

    const parsed = parsePaidResults(backend, payload);
    if (!parsed.ok) {
      return { items: [], state: "schema-drift", detail: parsed.detail };
    }
    if (parsed.items.length === 0) {
      return { items: [], state: "no-results" };
    }
    return { items: parsed.items.slice(0, count), state: "ok" };
  }

  return async (query: string, opts?: WebSearchOptions): Promise<WebSearchOutcome> => {
    const count = opts?.count ?? 5;
    const signal = opts?.signal;

    if (signal?.aborted) {
      return { items: [], state: "timeout", detail: "aborted" };
    }

    if (rawBackend === "" || rawBackend === "auto") {
      const configuredPaid = PAID_BACKENDS.find((entry) => {
        const val = deps.config[entry.envVar];
        return typeof val === "string" && val.trim().length > 0;
      });
      if (configuredPaid) {
        return runPaidBackend(configuredPaid.id, configuredPaid.envVar, query, count, opts);
      }
    } else if (rawBackend === "keyless") {
      // Explicit keyless mode skips paid backends and SearXNG.
    } else if (rawBackend === "searxng") {
      if (!rawSearxngUrl) {
        return { items: [], state: "skipped-unconfigured", detail: "needs env: PANSEEK_SEARXNG_URL" };
      }
      if (!searxngBase) {
        return { items: [], state: "error", detail: "invalid PANSEEK_SEARXNG_URL" };
      }
    } else {
      const explicitPaid = PAID_BACKENDS.find((entry) => entry.id === rawBackend);
      if (explicitPaid) {
        return runPaidBackend(explicitPaid.id, explicitPaid.envVar, query, count, opts);
      }
      return {
        items: [],
        state: "error",
        detail: `unknown webBackend "${deps.webBackend?.trim() ?? ""}" (expected auto, brave, exa, serper, parallel, searxng, or keyless)`,
      };
    }

    const effectiveQuery = buildEffectiveQuery(query, opts?.site);
    const isReddit =
      opts?.site?.trim().toLowerCase() === "reddit.com" ||
      /(?:^|\s)site:reddit\.com(?=\s|$)/i.test(effectiveQuery);

    let rungs: RungId[];
    if (rawBackend === "searxng") {
      rungs = ["searxng"];
    } else {
      rungs = isReddit ? ["brave-html", "ddg", "startpage"] : ["ddg", "startpage"];
      if (rawBackend !== "keyless" && searxngBase) {
        if (searxngFirst) {
          rungs.unshift("searxng");
        } else {
          rungs.push("searxng");
        }
      }
    }

    const outcomes: RungResult[] = [];

    for (const rung of rungs) {
      if (signal?.aborted) {
        return { items: [], state: "timeout", detail: "aborted" };
      }

      if (blockedRungs.has(rung)) {
        outcomes.push({ kind: "skipped-blocked", detail: `${rung}: skipped (blocked)` });
        continue;
      }

      const requestUrl = buildRungUrl(rung, effectiveQuery, searxngBase);
      let response: Response;
      try {
        await pacer.acquire(requestUrl.hostname, signal);
        response = await withSemaphore(
          () =>
            deps.fetch(requestUrl.toString(), {
              headers: {
                "User-Agent": DEFAULT_USER_AGENT,
              },
              signal,
            }),
          signal,
        );
      } catch (err) {
        if (isAbortError(err, signal)) {
          return { items: [], state: "timeout", detail: "aborted" };
        }
        const message = err instanceof Error ? err.message : String(err);
        deps.log?.(`websearch: ${rung} unreachable (${message})`);
        outcomes.push({ kind: "unreachable", detail: `${rung}: ${message}` });
        continue;
      }

      if (response.status === 403 || response.status === 429 || (rung === "ddg" && response.status === 202)) {
        blockedRungs.add(rung);
        const detail = `${rung}: HTTP ${response.status}`;
        deps.log?.(`websearch: ${detail} (skipping for rest of run)`);
        outcomes.push({ kind: "rate-limited", detail });
        continue;
      }

      if (!response.ok) {
        const detail = `${rung}: HTTP ${response.status}`;
        deps.log?.(`websearch: ${detail}`);
        outcomes.push({ kind: "error", detail });
        continue;
      }

      let body: string;
      try {
        body = await response.text();
      } catch (err) {
        if (isAbortError(err, signal)) {
          return { items: [], state: "timeout", detail: "aborted" };
        }
        const message = err instanceof Error ? err.message : String(err);
        outcomes.push({ kind: "unreachable", detail: `${rung}: ${message}` });
        continue;
      }

      const parsed = parseRungBody(rung, body);
      if (parsed.items.length > 0) {
        return { items: parsed.items.slice(0, count), state: "ok" };
      }

      if (CAPTCHA_RE.test(body)) {
        blockedRungs.add(rung);
        const detail = `${rung}: bot wall/captcha`;
        deps.log?.(`websearch: ${detail} (skipping for rest of run)`);
        outcomes.push({ kind: "rate-limited", detail });
        continue;
      }

      if (parsed.invalidJson) {
        outcomes.push({ kind: "error", detail: `${rung}: invalid JSON` });
        continue;
      }

      outcomes.push({ kind: "empty" });
    }

    const hasEmpty = outcomes.some((o) => o.kind === "empty");
    const hasBlocked = outcomes.some((o) => o.kind === "rate-limited" || o.kind === "skipped-blocked");
    const hasError = outcomes.some((o) => o.kind === "error");
    const hasUnreachable = outcomes.some((o) => o.kind === "unreachable");
    const detailParts: string[] = [];
    for (const o of outcomes) {
      if (o.kind !== "empty") {
        detailParts.push(o.detail);
      }
    }
    const detail = detailParts.length > 0 ? detailParts.join("; ") : undefined;

    if (hasEmpty && !hasBlocked && !hasError && !hasUnreachable) {
      return { items: [], state: "no-results" };
    }
    if (hasEmpty) {
      return { items: [], state: "partial", ...(detail ? { detail } : {}) };
    }
    if (hasBlocked) {
      return { items: [], state: "rate-limited", ...(detail ? { detail } : {}) };
    }
    return { items: [], state: "unreachable", ...(detail ? { detail } : {}) };
  };
}
