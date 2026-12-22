import type { Adapter } from "../core/types.js";
import { arxivAdapter } from "./arxiv/index.js";
import { blueskyAdapter } from "./bluesky/index.js";
import { devtoAdapter } from "./devto/index.js";
import { githubAdapter } from "./github/index.js";
import { hackernewsAdapter } from "./hackernews/index.js";
import { newsRssAdapter } from "./news_rss/index.js";
import { podcastsAdapter } from "./podcasts/index.js";
import { polymarketAdapter } from "./polymarket/index.js";
import { redditAdapter } from "./reddit/index.js";
import { tiktokAdapter } from "./tiktok/index.js";
import { webAdapter } from "./web/index.js";
import { xAdapter } from "./x/index.js";
import { xiaohongshuAdapter } from "./xiaohongshu/index.js";
import { youtubeAdapter } from "./youtube/index.js";

export {
  arxivAdapter,
  blueskyAdapter,
  devtoAdapter,
  githubAdapter,
  hackernewsAdapter,
  newsRssAdapter,
  podcastsAdapter,
  polymarketAdapter,
  redditAdapter,
  tiktokAdapter,
  webAdapter,
  xAdapter,
  xiaohongshuAdapter,
  youtubeAdapter,
};

export const builtInAdapters: Adapter[] = [
  webAdapter,
  hackernewsAdapter,
  redditAdapter,
  githubAdapter,
  arxivAdapter,
  polymarketAdapter,
  newsRssAdapter,
  devtoAdapter,
  youtubeAdapter,
  podcastsAdapter,
  blueskyAdapter,
  xAdapter,
  tiktokAdapter,
  xiaohongshuAdapter,
];
