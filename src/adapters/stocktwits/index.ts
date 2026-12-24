import { redact } from "../../core/config.js";
import { ResponseTooLargeError, fetchWithRetry, readJsonCapped } from "../../core/http.js";
import type { Adapter, ResultItem, SearchContext, SourceState, SourceStatus } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const SOURCE = "stocktwits";
const SYMBOL_SEARCH_URL = "https://api.stocktwits.com/api/2/search/symbols.json";
const STREAM_URL = "https://api.stocktwits.com/api/2/streams/symbol";
const MAX_STREAM_PAGES = 5;
const MAX_TITLE_LENGTH = 120;
const MAX_SNIPPET_LENGTH = 500;
const CHECK_HEADERS = { Accept: "application/json", "User-Agent": "panseek" };

const CASHTAG_RE = /\$([A-Za-z]{1,5}(?:\.[A-Za-z])?)\b/g;
const FINANCE_HINTS_RE =
  /(?:\b(?:stock|stocks|ticker|cashtag|equit(?:y|ies)|price target|earnings|premarket|pre-?market|after\s?hours|dividend|valuation|crypto|altcoin|defi|market cap|bullish|bearish|bitcoin|btc|ethereum|solana|dogecoin|cardano|xrp)\b|\$[A-Za-z]{1,5}(?:\.[A-Za-z])?)/i;
const CRYPTO_ALIASES: Record<string, string> = {
  bitcoin: "BTC.X",
  btc: "BTC.X",
  ethereum: "ETH.X",
  eth: "ETH.X",
  solana: "SOL.X",
  sol: "SOL.X",
  dogecoin: "DOGE.X",
  doge: "DOGE.X",
  ripple: "XRP.X",
  xrp: "XRP.X",
  cardano: "ADA.X",
  ada: "ADA.X",
};
const GENERIC_FINANCE_WORDS = new Set([
  "token",
  "tokens",
  "coin",
  "coins",
  "dividend",
  "dividends",
  "valuation",
  "valuations",
  "market",
  "markets",
  "cap",
  "equity",
  "equities",
  "premarket",
  "pre-market",
  "after",
  "hours",
  "afterhours",
  "trading",
  "trade",
  "trades",
  "option",
  "options",
  "bond",
  "bonds",
  "fund",
  "funds",
  "index",
  "indexes",
  "indices",
  "forex",
  "futures",
  "altcoins",
  "stocks",
  "stock",
  "share",
  "shares",
  "price",
  "target",
  "ticker",
  "tickers",
  "cashtag",
  "cashtags",
  "earnings",
  "forecast",
  "sentiment",
  "crypto",
  "defi",
  "bullish",
  "bearish",
  "etf",
  "etfs",
  "watchlist",
  "news",
  "today",
  "now",
]);
const FINANCE_NOISE_RE =
  /\b(stock|stocks|shares?|price(?:\s+target)?|tickers?|cashtags?|earnings|forecast|sentiment|crypto|altcoin|defi|bullish|bearish|etfs?|watchlist|news|today|now)\b/gi;

type Failure = { ok: false; state: SourceState; detail: string };
type JsonOutcome = { ok: true; data: unknown } | Failure;
type MessageEntry = { raw: Record<string, unknown>; publishedAt: string };

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  return undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function collapseWhitespace(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

function parseTimestamp(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value > 1e11 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  const raw = nonEmptyString(value);
  if (!raw) {
    return undefined;
  }
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export function isFinancialTopic(query: string): boolean {
  return FINANCE_HINTS_RE.test(query);
}

function explicitCashtags(query: string): string[] {
  const found: string[] = [];
  for (const match of query.matchAll(CASHTAG_RE)) {
    const symbol = match[1]?.toUpperCase();
    if (symbol && !found.includes(symbol)) {
      found.push(symbol);
    }
  }
  return found;
}

function cryptoAliases(query: string): string[] {
  const lowered = query.toLowerCase();
  const found: string[] = [];
  for (const [alias, symbol] of Object.entries(CRYPTO_ALIASES)) {
    if (new RegExp(`\\b${alias}\\b`).test(lowered) && !found.includes(symbol)) {
      found.push(symbol);
    }
  }
  return found;
}

function companySearchName(query: string): string | undefined {
  const cleaned = query
    .replace(/\$[A-Za-z0-9.]+/g, " ")
    .replace(FINANCE_NOISE_RE, " ")
    .replace(/[^\p{L}\p{N}\s.-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) {
    return undefined;
  }
  const words = cleaned
    .split(/\s+/)
    .map((word) => word.replace(/^[.,!?;:'"()[\]{}]+|[.,!?;:'"()[\]{}]+$/g, ""))
    .filter((word) => word.length > 0 && !GENERIC_FINANCE_WORDS.has(word.toLowerCase()));
  return words.length > 0 ? words.join(" ") : undefined;
}

function failureStatus(failure: Failure): SourceStatus {
  return {
    source: SOURCE,
    state: failure.state,
    attempted: true,
    detail: failure.detail,
  };
}

async function requestJson(url: string, ctx: SearchContext): Promise<JsonOutcome> {
  let res: Response;
  try {
    res = await fetchWithRetry(ctx.fetch, url, {
      headers: CHECK_HEADERS,
      signal: ctx.signal,
    });
  } catch (err) {
    if (ctx.signal.aborted || isAbortError(err)) {
      return { ok: false, state: "timeout", detail: "aborted" };
    }
    return {
      ok: false,
      state: "unreachable",
      detail: redact(err instanceof Error ? err.message : String(err), ctx.config),
    };
  }

  if (res.status === 429) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, state: "rate-limited", detail: "HTTP 429" };
  }
  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, state: "auth-failed", detail: `HTTP ${res.status}` };
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, state: "error", detail: `HTTP ${res.status}` };
  }

  try {
    return { ok: true, data: await readJsonCapped(res) };
  } catch (err) {
    if (err instanceof ResponseTooLargeError) {
      return { ok: false, state: "error", detail: err.message };
    }
    if (ctx.signal.aborted || isAbortError(err)) {
      return { ok: false, state: "timeout", detail: "aborted" };
    }
    if (err instanceof SyntaxError) {
      return { ok: false, state: "schema-drift", detail: "invalid JSON" };
    }
    return {
      ok: false,
      state: "unreachable",
      detail: redact(err instanceof Error ? err.message : String(err), ctx.config),
    };
  }
}

async function searchSymbols(name: string, ctx: SearchContext): Promise<{ symbols: string[] } | Failure> {
  const url = new URL(SYMBOL_SEARCH_URL);
  url.searchParams.set("q", name);
  const outcome = await requestJson(url.toString(), ctx);
  if (!outcome.ok) {
    return outcome;
  }
  if (!isRecord(outcome.data) || !Array.isArray(outcome.data.results)) {
    return { ok: false, state: "schema-drift", detail: "missing or non-array results" };
  }
  const symbols: string[] = [];
  for (const row of outcome.data.results) {
    if (!isRecord(row)) {
      continue;
    }
    const symbol = nonEmptyString(row.symbol)?.toUpperCase();
    if (symbol && !symbols.includes(symbol)) {
      symbols.push(symbol);
    }
    if (symbols.length >= 2) {
      break;
    }
  }
  return { symbols };
}

async function resolveSymbols(query: string, ctx: SearchContext): Promise<{ symbols: string[] } | Failure> {
  const found = explicitCashtags(query);
  if (isFinancialTopic(query)) {
    for (const symbol of cryptoAliases(query)) {
      if (!found.includes(symbol)) {
        found.push(symbol);
      }
    }
  }
  if (found.length > 0) {
    return { symbols: found.slice(0, 2) };
  }

  const name = companySearchName(query);
  if (!name) {
    return { symbols: [] };
  }
  return searchSymbols(name, ctx);
}

function getSentiment(message: Record<string, unknown>): "Bullish" | "Bearish" | null {
  const entities = isRecord(message.entities) ? message.entities : undefined;
  const sentiment = entities && isRecord(entities.sentiment) ? entities.sentiment : undefined;
  const basic = sentiment?.basic;
  return basic === "Bullish" || basic === "Bearish" ? basic : null;
}

function aggregateSentiment(messages: Record<string, unknown>[]): {
  bullish: number;
  bearish: number;
  untagged: number;
  pctBullish: number | null;
  sample: number;
} {
  let bullish = 0;
  let bearish = 0;
  for (const message of messages) {
    const sentiment = getSentiment(message);
    if (sentiment === "Bullish") {
      bullish += 1;
    } else if (sentiment === "Bearish") {
      bearish += 1;
    }
  }
  const tagged = bullish + bearish;
  return {
    bullish,
    bearish,
    untagged: messages.length - tagged,
    pctBullish: tagged > 0 ? Math.round((bullish * 100) / tagged) : null,
    sample: messages.length,
  };
}

function mapMessage(
  entry: MessageEntry,
  index: number,
  symbol: string,
  aggregate: ReturnType<typeof aggregateSentiment>,
  watchlist: number | undefined,
): ResultItem {
  const { raw, publishedAt } = entry;
  const id =
    finiteNumber(raw.id) !== undefined ? String(raw.id) : (nonEmptyString(raw.id) ?? `ST${index + 1}`);
  const user = isRecord(raw.user) ? raw.user : {};
  const username = nonEmptyString(user.username) ?? "unknown";
  const body = nonEmptyString(raw.body) ?? "";
  const collapsed = collapseWhitespace(body);
  const firstLine =
    body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  const title = truncateText(firstLine || `$${symbol} post`, MAX_TITLE_LENGTH);
  const snippet = truncateText(collapsed || title, MAX_SNIPPET_LENGTH);

  const item: ResultItem = {
    source: SOURCE,
    id,
    url: `https://stocktwits.com/${encodeURIComponent(username)}/message/${encodeURIComponent(id)}`,
    title,
    snippet,
    author: { handle: username },
    publishedAt,
    metadata: {
      symbol,
      sentiment: getSentiment(raw),
      sentimentAggregate: aggregate,
      ...(watchlist !== undefined ? { watchlist } : {}),
    },
  };

  const likes = isRecord(raw.likes) ? finiteNumber(raw.likes.total) : undefined;
  const reshares = isRecord(raw.reshares) ? finiteNumber(raw.reshares.reshared_count) : undefined;
  const followers = finiteNumber(user.followers);
  const engagement: NonNullable<ResultItem["engagement"]> = {};
  if (likes !== undefined) {
    engagement.likes = likes;
  }
  if (reshares !== undefined || followers !== undefined) {
    engagement.raw = {
      ...(reshares !== undefined ? { reshares } : {}),
      ...(followers !== undefined ? { followers } : {}),
    };
  }
  if (Object.keys(engagement).length > 0) {
    item.engagement = engagement;
  }

  return item;
}

async function searchSymbol(
  symbol: string,
  ctx: SearchContext,
): Promise<{ items: ResultItem[]; status: SourceStatus }> {
  const depthTarget = ctx.depth === "quick" ? 30 : ctx.depth === "deep" ? 120 : 60;
  const target = Math.min(depthTarget, Math.max(10, ctx.limit * 2));
  const collected: MessageEntry[] = [];
  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  let watchlist: number | undefined;
  let cursor: string | undefined;
  let partialDetail: string | undefined;

  for (let page = 0; page < MAX_STREAM_PAGES && collected.length < target; page += 1) {
    const url = new URL(`${STREAM_URL}/${encodeURIComponent(symbol)}.json`);
    if (cursor) {
      url.searchParams.set("max", cursor);
    }
    const outcome = await requestJson(url.toString(), ctx);
    if (!outcome.ok) {
      if (collected.length > 0) {
        partialDetail = outcome.detail;
        break;
      }
      return { items: [], status: failureStatus(outcome) };
    }

    const data = outcome.data;
    if (!isRecord(data) || !Array.isArray(data.messages)) {
      if (collected.length > 0) {
        partialDetail = "missing or non-array messages";
        break;
      }
      return {
        items: [],
        status: {
          source: SOURCE,
          state: "schema-drift",
          attempted: true,
          detail: "missing or non-array messages",
        },
      };
    }

    if (watchlist === undefined && isRecord(data.symbol)) {
      watchlist = finiteNumber(data.symbol.watchlist_count);
    }

    for (const rawMessage of data.messages) {
      if (collected.length >= target) {
        break;
      }
      if (!isRecord(rawMessage)) {
        continue;
      }
      const rawId =
        finiteNumber(rawMessage.id) !== undefined ? String(rawMessage.id) : nonEmptyString(rawMessage.id);
      if (rawId) {
        if (seenIds.has(rawId)) {
          continue;
        }
        seenIds.add(rawId);
      }
      const publishedAt = parseTimestamp(rawMessage.created_at);
      if (!publishedAt || !isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
        continue;
      }
      collected.push({ raw: rawMessage, publishedAt });
    }

    if (collected.length >= target) {
      break;
    }

    const cursorValue = isRecord(data.cursor) ? data.cursor : undefined;
    if (!cursorValue || cursorValue.more !== true) {
      break;
    }
    const max = cursorValue.max;
    if (typeof max !== "number" && typeof max !== "string") {
      partialDetail = "invalid cursor";
      break;
    }
    const nextCursor = String(max);
    if (!nextCursor || seenCursors.has(nextCursor)) {
      break;
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  const rawMessages = collected.map((entry) => entry.raw);
  const aggregate = aggregateSentiment(rawMessages);
  const items = collected
    .slice(0, ctx.limit)
    .map((entry, index) => mapMessage(entry, index, symbol, aggregate, watchlist));

  if (partialDetail !== undefined) {
    return {
      items,
      status: {
        source: SOURCE,
        state: "partial",
        attempted: true,
        detail: partialDetail,
        itemCount: items.length,
      },
    };
  }

  return {
    items,
    status: {
      source: SOURCE,
      state: items.length > 0 ? "ok" : "no-results",
      attempted: true,
      itemCount: items.length,
    },
  };
}

export const stockTwitsAdapter: Adapter = {
  name: SOURCE,
  displayName: "StockTwits",
  description: "StockTwits public symbol streams and trader sentiment",
  aliases: ["st"],
  tier: 0,
  runtime: "any",
  requirements: {},

  async search(ctx) {
    if (!isFinancialTopic(ctx.query)) {
      return {
        items: [],
        status: {
          source: SOURCE,
          state: "no-results",
          attempted: false,
          detail: "skipped: non-financial topic",
        },
      };
    }

    const resolved = await resolveSymbols(ctx.query, ctx);
    if ("ok" in resolved) {
      return { items: [], status: failureStatus(resolved) };
    }
    if (resolved.symbols.length === 0) {
      return {
        items: [],
        status: {
          source: SOURCE,
          state: "no-results",
          attempted: true,
          detail: "no symbol resolved",
        },
      };
    }

    let lastResult: { items: ResultItem[]; status: SourceStatus } | undefined;
    for (const symbol of resolved.symbols) {
      const result = await searchSymbol(symbol, ctx);
      lastResult = result;
      if (result.status.state !== "no-results") {
        return result;
      }
    }

    return (
      lastResult ?? {
        items: [],
        status: { source: SOURCE, state: "no-results", attempted: true, detail: "no symbol resolved" },
      }
    );
  },
};
