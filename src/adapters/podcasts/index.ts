import type { Adapter, ResultItem } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";
import {
  type YtdlpVideo,
  extractHighlights,
  fetchCaptionVtt,
  runYtdlpSearch,
  vttToTranscript,
} from "../youtube/ytdlp.js";

const MIN_PODCAST_DURATION_SECONDS = 1200;
const MAX_SNIPPET_LENGTH = 500;
const MAX_HIGHLIGHTS = 5;
const TOP_CAPTION_ITEMS = 3;
const PODCAST_RE = /podcast/i;

function truncate(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, maxChars - 1).trimEnd()}…`;
}

function isPodcastEpisode(video: YtdlpVideo): boolean {
  if (video.duration !== undefined && video.duration >= MIN_PODCAST_DURATION_SECONDS) {
    return true;
  }
  if (PODCAST_RE.test(video.title)) {
    return true;
  }
  const channel = video.channel ?? video.uploader ?? "";
  return PODCAST_RE.test(channel);
}

function mapEpisode(video: YtdlpVideo): ResultItem {
  const authorName = video.channel ?? video.uploader;
  const engagement: ResultItem["engagement"] = {};
  if (video.viewCount !== undefined) {
    engagement.views = video.viewCount;
  }
  if (video.likeCount !== undefined) {
    engagement.likes = video.likeCount;
  }
  if (video.commentCount !== undefined) {
    engagement.comments = video.commentCount;
  }

  const metadata: Record<string, unknown> = {};
  if (video.duration !== undefined) {
    metadata.durationSeconds = video.duration;
  }

  const fallbackSnippet = authorName ? `Podcast episode by ${authorName}` : video.title;

  return {
    source: "podcasts",
    id: video.id,
    url: video.webpageUrl,
    title: video.title,
    snippet: video.description ? truncate(video.description, MAX_SNIPPET_LENGTH) : fallbackSnippet,
    ...(authorName ? { author: { displayName: authorName } } : {}),
    ...(video.uploadDate ? { publishedAt: video.uploadDate } : {}),
    ...(Object.keys(engagement).length > 0 ? { engagement } : {}),
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
  };
}

export const podcastsAdapter: Adapter = {
  name: "podcasts",
  displayName: "Podcasts",
  description: "Long-form podcast episodes and timestamped highlights via yt-dlp",
  aliases: ["pod"],
  tier: 0,
  runtime: "node",
  defaultTimeoutMs: 120_000,
  requirements: {
    anyOf: [{ binaries: ["yt-dlp"] }],
  },

  async search(ctx) {
    const fetchCount = Math.min(25, Math.max(ctx.limit * 2, 10));
    const podcastQuery = PODCAST_RE.test(ctx.query) ? ctx.query : `${ctx.query} podcast`;
    const searchSpec = `ytsearch${fetchCount}:${podcastQuery}`;
    const result = await runYtdlpSearch(searchSpec, ctx);

    if (!result.ok) {
      return {
        items: [],
        status: {
          source: "podcasts",
          state: result.state,
          attempted: true,
          detail: result.detail,
        },
      };
    }

    const window = { since: ctx.since, until: ctx.until };
    const seen = new Set<string>();
    const selected: Array<{ video: YtdlpVideo; item: ResultItem }> = [];

    for (const video of result.videos) {
      if (seen.has(video.id) || !isInWindow(video.uploadDate, window) || !isPodcastEpisode(video)) {
        continue;
      }
      seen.add(video.id);
      selected.push({ video, item: mapEpisode(video) });
      if (selected.length >= ctx.limit) {
        break;
      }
    }

    if (ctx.depth !== "quick" && !ctx.signal.aborted && selected.length > 0) {
      await Promise.all(
        selected.slice(0, TOP_CAPTION_ITEMS).map(async ({ video, item }) => {
          const cues = await fetchCaptionVtt(video, ctx);
          if (cues.length === 0) {
            return;
          }
          const highlights = extractHighlights(cues, MAX_HIGHLIGHTS);
          if (highlights.length > 0) {
            item.metadata = { ...item.metadata, highlights };
          }
          if (!video.description) {
            const transcriptSnippet = vttToTranscript(cues, MAX_SNIPPET_LENGTH);
            if (transcriptSnippet) {
              item.snippet = transcriptSnippet;
            }
          }
        }),
      );
    }

    const items = selected.map((entry) => entry.item);

    if (result.partial) {
      return {
        items,
        status: {
          source: "podcasts",
          state: "partial",
          attempted: true,
          itemCount: items.length,
          detail: result.partial,
        },
      };
    }

    return {
      items,
      status: {
        source: "podcasts",
        state: items.length === 0 ? "no-results" : "ok",
        attempted: true,
        itemCount: items.length,
      },
    };
  },
};
