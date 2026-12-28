import type { ResultItem } from "./types.js";

const RRF_K = 60;
const RELEVANCE_RRF_K = 20;
const RELEVANCE_RRF_WEIGHT = 0.65;
const ENGAGEMENT_RRF_WEIGHT = 0.35;
const TRACKING_PARAMS = new Set(["fbclid", "gclid"]);
const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]+$/;
const GITHUB_RESERVED_ROOTS = new Set([
  "about",
  "apps",
  "codespaces",
  "collections",
  "contact",
  "customer-stories",
  "dashboard",
  "enterprise",
  "events",
  "explore",
  "features",
  "issues",
  "join",
  "login",
  "marketplace",
  "new",
  "notifications",
  "organizations",
  "orgs",
  "pricing",
  "pulls",
  "search",
  "security",
  "settings",
  "signup",
  "sponsors",
  "team",
  "topics",
  "trending",
  "users",
  "watching",
]);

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

function cleanYoutubeId(raw: string | null | undefined): string | undefined {
  const id = raw?.trim();
  return id && YOUTUBE_ID_RE.test(id) ? id : undefined;
}

function pathSegments(pathname: string): string[] {
  return pathname.split("/").filter((segment) => segment.length > 0);
}

function youtubeVideoId(url: URL): string | undefined {
  const host = url.hostname.toLowerCase();
  const segments = pathSegments(url.pathname);
  if (host === "youtu.be") {
    return cleanYoutubeId(segments[0]);
  }
  if (host !== "youtube.com" && !host.endsWith(".youtube.com")) {
    return undefined;
  }
  const first = segments[0]?.toLowerCase();
  if (first === "watch") {
    return cleanYoutubeId(url.searchParams.get("v"));
  }
  if (first === "shorts" || first === "live" || first === "embed" || first === "v") {
    return cleanYoutubeId(segments[1]);
  }
  return undefined;
}

const GITHUB_NUMERIC_DETAIL_SECTIONS = new Set(["issues", "pull", "discussions"]);
const GITHUB_UI_PARAMS = new Set(["tab"]);

function canonicalizeGithubUrl(url: URL): string {
  url.protocol = "https:";
  url.hostname = "github.com";
  const segments = pathSegments(url.pathname);
  const owner = segments[0];
  const repo = segments[1];
  if (!owner || !repo || GITHUB_RESERVED_ROOTS.has(owner.toLowerCase())) {
    return url.toString();
  }
  url.pathname = `/${segments
    .map((segment, index) => (index < 2 ? segment.toLowerCase() : segment))
    .join("/")}`;

  const isRepoRoot = segments.length === 2;
  const section = segments[2]?.toLowerCase();
  const itemNumber = segments[3];
  const isDetailPage =
    segments.length >= 4 &&
    section !== undefined &&
    GITHUB_NUMERIC_DETAIL_SECTIONS.has(section) &&
    itemNumber !== undefined &&
    /^\d+$/.test(itemNumber);

  if (isRepoRoot || isDetailPage) {
    url.search = "";
  } else {
    for (const key of [...url.searchParams.keys()]) {
      if (GITHUB_UI_PARAMS.has(key.toLowerCase())) {
        url.searchParams.delete(key);
      }
    }
  }
  return url.toString();
}

/** URL key used only for cross-source grouping/dedupe; does not rewrite item.url. */
export function canonicalizeForGroup(raw: string): string {
  const canonical = canonicalizeUrl(raw);
  let url: URL;
  try {
    url = new URL(canonical);
  } catch {
    return canonical;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return canonical;
  }

  const videoId = youtubeVideoId(url);
  if (videoId) {
    return `https://www.youtube.com/watch?v=${videoId}`;
  }

  const host = url.hostname.toLowerCase();
  if (host === "github.com" || host === "www.github.com") {
    return canonicalizeGithubUrl(url);
  }

  return canonical;
}

function groupKeyFor(source: string, item: ResultItem): string {
  try {
    const parsed = new URL(item.url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return canonicalizeForGroup(item.url);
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

/**
 * Blend platform relevance order (1-based insertion order) with engagement rank
 * using relevance-weighted RRF so nearby viral items can get a boost without
 * letting far-down off-topic hits jump to #1.
 */
export function rankByRelevanceAndEngagement<T>(
  rows: readonly T[],
  getEngagement: (row: T) => number,
  getId: (row: T) => string,
): T[] {
  const indexed = rows.map((row, index) => ({
    row,
    relRank: index + 1,
    engagement: getEngagement(row),
    id: getId(row),
  }));

  const byEngagement = [...indexed].sort((a, b) => {
    if (b.engagement !== a.engagement) {
      return b.engagement - a.engagement;
    }
    return a.relRank - b.relRank;
  });

  const engRankByRel = new Map<number, number>();
  for (let i = 0; i < byEngagement.length; i += 1) {
    const entry = byEngagement[i];
    if (entry) {
      engRankByRel.set(entry.relRank, i + 1);
    }
  }

  return indexed
    .map((entry) => {
      const engRank = engRankByRel.get(entry.relRank) ?? entry.relRank;
      const combinedScore =
        RELEVANCE_RRF_WEIGHT / (RELEVANCE_RRF_K + entry.relRank) +
        ENGAGEMENT_RRF_WEIGHT / (RELEVANCE_RRF_K + engRank);
      return { ...entry, combinedScore };
    })
    .sort((a, b) => {
      if (b.combinedScore !== a.combinedScore) {
        return b.combinedScore - a.combinedScore;
      }
      if (a.relRank !== b.relRank) {
        return a.relRank - b.relRank;
      }
      return a.id.localeCompare(b.id);
    })
    .map((entry) => entry.row);
}
