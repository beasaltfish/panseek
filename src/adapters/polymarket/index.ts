import { fetchWithRetry } from "../../core/http.js";
import type { Adapter, ResultItem, SearchContext } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

const GAMMA_SEARCH_URL = "https://gamma-api.polymarket.com/public-search";
const EVENT_BASE_URL = "https://polymarket.com/event";
const MAX_SNIPPET_LENGTH = 500;
const REQUEST_HEADERS = {
  Accept: "application/json",
  "User-Agent": "panseek",
};

interface OutcomeEntry {
  outcome: string;
  price: number;
}

interface GammaMarket {
  outcomes?: unknown;
  outcomePrices?: unknown;
}

interface GammaEvent {
  id?: unknown;
  slug?: unknown;
  title?: unknown;
  description?: unknown;
  updatedAt?: unknown;
  createdAt?: unknown;
  volume?: unknown;
  liquidity?: unknown;
  markets?: unknown;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function truncateText(text: string): string {
  if (text.length <= MAX_SNIPPET_LENGTH) {
    return text;
  }
  return `${text.slice(0, MAX_SNIPPET_LENGTH - 1)}…`;
}

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) {
      return undefined;
    }
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return undefined;
}

function parseArrayField(value: unknown): string[] {
  let raw: unknown = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string" || typeof entry === "number") {
      out.push(String(entry));
    }
  }
  return out;
}

function parseOutcomes(markets: unknown): OutcomeEntry[] {
  if (!Array.isArray(markets)) {
    return [];
  }
  for (const rawMarket of markets) {
    if (!rawMarket || typeof rawMarket !== "object") {
      continue;
    }
    const market = rawMarket as GammaMarket;
    const labels = parseArrayField(market.outcomes);
    const prices = parseArrayField(market.outcomePrices);
    const count = Math.min(labels.length, prices.length);
    const entries: OutcomeEntry[] = [];
    for (let i = 0; i < count; i += 1) {
      const label = labels[i]?.trim();
      const price = toFiniteNumber(prices[i]);
      if (label && price !== undefined) {
        entries.push({ outcome: label, price });
      }
    }
    if (entries.length > 0) {
      return entries;
    }
  }
  return [];
}

function formatVolume(value: number): string {
  if (value >= 1_000_000) {
    return `$${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (value >= 1_000) {
    return `$${Math.round(value / 1_000)}k`;
  }
  return `$${Math.round(value)}`;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  return undefined;
}

function mapEvent(event: GammaEvent, ctx: SearchContext): ResultItem | undefined {
  const id =
    typeof event.id === "number" && Number.isFinite(event.id) ? String(event.id) : nonEmptyString(event.id);
  const slug = nonEmptyString(event.slug);
  const title = nonEmptyString(event.title);
  if (!id || !slug || !title) {
    return undefined;
  }

  const publishedAt = nonEmptyString(event.updatedAt) ?? nonEmptyString(event.createdAt);
  if (!isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
    return undefined;
  }

  const outcomes = parseOutcomes(event.markets);
  const volume = toFiniteNumber(event.volume);
  const liquidity = toFiniteNumber(event.liquidity);

  const oddsSummary = outcomes.map((o) => `${o.outcome}: ${Math.round(o.price * 100)}%`).join(", ");
  const parts: string[] = [];
  if (oddsSummary) {
    parts.push(oddsSummary);
  }
  if (volume !== undefined) {
    parts.push(`Vol: ${formatVolume(volume)}`);
  }
  const description = nonEmptyString(event.description);
  const snippet = truncateText(parts.length > 0 ? parts.join(" · ") : (description ?? title));

  const item: ResultItem = {
    source: "polymarket",
    id,
    url: `${EVENT_BASE_URL}/${slug}`,
    title,
    snippet,
  };

  if (publishedAt) {
    item.publishedAt = publishedAt;
  }

  const raw: Record<string, number> = {};
  if (volume !== undefined) {
    raw.volume = volume;
  }
  if (liquidity !== undefined) {
    raw.liquidity = liquidity;
  }
  if (Object.keys(raw).length > 0) {
    item.engagement = {
      ...(volume !== undefined ? { score: volume } : {}),
      raw,
    };
  }

  if (outcomes.length > 0) {
    item.metadata = { outcomes };
  }

  return item;
}

export const polymarketAdapter: Adapter = {
  name: "polymarket",
  displayName: "Polymarket",
  description: "Polymarket prediction markets and odds via Gamma API",
  aliases: ["pm"],
  tier: 0,
  runtime: "any",
  requirements: {},

  async search(ctx) {
    const url = new URL(GAMMA_SEARCH_URL);
    url.searchParams.set("q", ctx.query);
    url.searchParams.set("limit_per_type", String(ctx.limit));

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
          status: { source: "polymarket", state: "timeout", attempted: true, detail: "aborted" },
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return {
        items: [],
        status: { source: "polymarket", state: "unreachable", attempted: true, detail: msg },
      };
    }

    if (res.status === 429) {
      return {
        items: [],
        status: { source: "polymarket", state: "rate-limited", attempted: true, detail: "HTTP 429" },
      };
    }

    if (!res.ok) {
      return {
        items: [],
        status: { source: "polymarket", state: "error", attempted: true, detail: `HTTP ${res.status}` },
      };
    }

    let data: unknown;
    try {
      data = await res.json();
    } catch {
      return {
        items: [],
        status: { source: "polymarket", state: "schema-drift", attempted: true, detail: "invalid JSON" },
      };
    }

    if (!data || typeof data !== "object" || !Array.isArray((data as { events?: unknown }).events)) {
      return {
        items: [],
        status: {
          source: "polymarket",
          state: "schema-drift",
          attempted: true,
          detail: "missing or non-array events",
        },
      };
    }

    const events = (data as { events: unknown[] }).events;
    const items: ResultItem[] = [];
    for (const rawEvent of events) {
      if (!rawEvent || typeof rawEvent !== "object") {
        continue;
      }
      const mapped = mapEvent(rawEvent as GammaEvent, ctx);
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
        source: "polymarket",
        state: items.length === 0 ? "no-results" : "ok",
        attempted: true,
        itemCount: items.length,
      },
    };
  },
};
