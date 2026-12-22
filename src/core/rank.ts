import type { ResultItem } from "./types.js";

const RRF_K = 60;
const TRACKING_PARAMS = new Set(["fbclid", "gclid"]);

function isTrackingParam(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.startsWith("utm_") || TRACKING_PARAMS.has(lower);
}

export function canonicalizeUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }

  url.hash = "";

  const kept: Array<[string, string]> = [];
  for (const [key, value] of url.searchParams.entries()) {
    if (!isTrackingParam(key)) {
      kept.push([key, value]);
    }
  }
  kept.sort(([ka, va], [kb, vb]) => {
    if (ka < kb) return -1;
    if (ka > kb) return 1;
    if (va < vb) return -1;
    if (va > vb) return 1;
    return 0;
  });

  const sortedParams = new URLSearchParams();
  for (const [key, value] of kept) {
    sortedParams.append(key, value);
  }
  url.search = sortedParams.toString();

  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.replace(/\/+$/, "");
  }

  return url.toString();
}

function groupKeyFor(source: string, item: ResultItem): string {
  try {
    const parsed = new URL(item.url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return canonicalizeUrl(item.url);
    }
  } catch {
    // Fall through to source:id key for non-URLs.
  }
  return `${source}:${item.id}`;
}

function cloneItem(item: ResultItem): ResultItem {
  return {
    ...item,
    ...(item.author ? { author: { ...item.author } } : {}),
    ...(item.engagement
      ? {
          engagement: {
            ...item.engagement,
            ...(item.engagement.raw ? { raw: { ...item.engagement.raw } } : {}),
          },
        }
      : {}),
    ...(item.alsoSeenIn ? { alsoSeenIn: [...item.alsoSeenIn] } : {}),
    ...(item.metadata ? { metadata: { ...item.metadata } } : {}),
  };
}

function parseTimestamp(value: string | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

interface RankEntry {
  item: ResultItem;
  score: number;
  order: number;
  alsoSeenIn: Set<string>;
}

export function mergeAndRank(
  bySource: Record<string, ResultItem[]>,
  weights: Record<string, number> = {},
): ResultItem[] {
  const groups = new Map<string, RankEntry>();
  let nextOrder = 0;

  for (const [source, sourceItems] of Object.entries(bySource)) {
    const seenInSource = new Set<string>();
    const deduped: Array<{ key: string; item: ResultItem }> = [];

    for (const item of sourceItems) {
      const key = groupKeyFor(source, item);
      if (seenInSource.has(key)) continue;
      seenInSource.add(key);
      deduped.push({ key, item });
    }

    const weight = weights[source] ?? 1;

    for (let i = 0; i < deduped.length; i += 1) {
      const current = deduped[i];
      if (!current) continue;
      const rank = i + 1;
      const contribution = weight / (RRF_K + rank);

      const existing = groups.get(current.key);
      if (!existing) {
        const cloned = cloneItem(current.item);
        const alsoSeenIn = new Set<string>();
        if (current.item.alsoSeenIn) {
          for (const s of current.item.alsoSeenIn) {
            if (s !== cloned.source) alsoSeenIn.add(s);
          }
        }
        groups.set(current.key, {
          item: cloned,
          score: contribution,
          order: nextOrder,
          alsoSeenIn,
        });
        nextOrder += 1;
        continue;
      }

      existing.score += contribution;

      if (existing.item.author === undefined && current.item.author !== undefined) {
        existing.item.author = { ...current.item.author };
      }
      if (existing.item.publishedAt === undefined && current.item.publishedAt !== undefined) {
        existing.item.publishedAt = current.item.publishedAt;
      }
      if (existing.item.engagement === undefined && current.item.engagement !== undefined) {
        existing.item.engagement = {
          ...current.item.engagement,
          ...(current.item.engagement.raw ? { raw: { ...current.item.engagement.raw } } : {}),
        };
      }
      if (current.item.metadata !== undefined) {
        existing.item.metadata = {
          ...current.item.metadata,
          ...existing.item.metadata,
        };
      }

      if (source !== existing.item.source) {
        existing.alsoSeenIn.add(source);
      }
      if (current.item.alsoSeenIn) {
        for (const s of current.item.alsoSeenIn) {
          if (s !== existing.item.source) existing.alsoSeenIn.add(s);
        }
      }
    }
  }

  const entries = [...groups.values()];
  entries.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const ta = parseTimestamp(a.item.publishedAt);
    const tb = parseTimestamp(b.item.publishedAt);
    if (tb !== ta) return tb - ta;
    return a.order - b.order;
  });

  return entries.map((entry) => {
    if (entry.alsoSeenIn.size > 0) {
      entry.item.alsoSeenIn = [...entry.alsoSeenIn];
    }
    return entry.item;
  });
}
