import type { Adapter, ResultItem } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";
import { type YtdlpVideo, fetchCaptionVtt, runYtdlpSearch, vttToTranscript } from "./ytdlp.js";

const MAX_SNIPPET_LENGTH = 500;
const MAX_TRANSCRIPT_LENGTH = 1500;
const TOP_CAPTION_ITEMS = 3;

function truncate(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, maxChars - 1).trimEnd()}…`;
}

function mapVideo(video: YtdlpVideo): ResultItem {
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

  const fallbackSnippet = authorName ? `YouTube video by ${authorName}` : video.title;

  return {
    source: "youtube",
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

export const youtubeAdapter: Adapter = {
  name: "youtube",
  displayName: "YouTube",
  description: "YouTube videos and captions via yt-dlp",
  aliases: ["yt"],
  tier: 0,
  runtime: "node",
  defaultTimeoutMs: 120_000,
  requirements: {
    anyOf: [{ binaries: ["yt-dlp"] }],
    optionalEnv: ["SCRAPECREATORS_API_KEY"],
  },

  async search(ctx) {
    const fetchCount = Math.min(25, Math.max(ctx.limit * 2, 10));
    const searchSpec = `ytsearch${fetchCount}:${ctx.query}`;
    const result = await runYtdlpSearch(searchSpec, ctx);

    if (!result.ok) {
      return {
        items: [],
        status: {
          source: "youtube",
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
      if (seen.has(video.id) || !isInWindow(video.uploadDate, window)) {
        continue;
      }
      seen.add(video.id);
      selected.push({ video, item: mapVideo(video) });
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
          const transcript = vttToTranscript(cues, MAX_TRANSCRIPT_LENGTH);
          if (!transcript) {
            return;
          }
          item.metadata = { ...item.metadata, transcript };
          if (!video.description) {
            item.snippet = truncate(transcript, MAX_SNIPPET_LENGTH);
          }
        }),
      );
    }

    const items = selected.map((entry) => entry.item);

    if (result.partial) {
      return {
        items,
        status: {
          source: "youtube",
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
        source: "youtube",
        state: items.length === 0 ? "no-results" : "ok",
        attempted: true,
        itemCount: items.length,
      },
    };
  },
};
