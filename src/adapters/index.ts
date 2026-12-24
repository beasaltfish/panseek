import type { Adapter } from "../core/types.js";
import { arxivAdapter } from "./arxiv/index.js";
import { bilibiliAdapter } from "./bilibili/index.js";
import { blueskyAdapter } from "./bluesky/index.js";
import { devtoAdapter } from "./devto/index.js";
import { githubAdapter } from "./github/index.js";
import { hackernewsAdapter } from "./hackernews/index.js";
import { instagramAdapter } from "./instagram/index.js";
import { juejinAdapter } from "./juejin/index.js";
import { newsRssAdapter } from "./news_rss/index.js";
import { podcastsAdapter } from "./podcasts/index.js";
import { polymarketAdapter } from "./polymarket/index.js";
import { redditAdapter } from "./reddit/index.js";
import { stockTwitsAdapter } from "./stocktwits/index.js";
import { threadsAdapter } from "./threads/index.js";
import { tiktokAdapter } from "./tiktok/index.js";
import { v2exAdapter } from "./v2ex/index.js";
import { webAdapter } from "./web/index.js";
import { xAdapter } from "./x/index.js";
import { xiaohongshuAdapter } from "./xiaohongshu/index.js";
import { youtubeAdapter } from "./youtube/index.js";

export {
  arxivAdapter,
  bilibiliAdapter,
  blueskyAdapter,
  devtoAdapter,
  githubAdapter,
  hackernewsAdapter,
  instagramAdapter,
  juejinAdapter,
  newsRssAdapter,
  podcastsAdapter,
  polymarketAdapter,
  redditAdapter,
  stockTwitsAdapter,
  threadsAdapter,
  tiktokAdapter,
  v2exAdapter,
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
  stockTwitsAdapter,
  v2exAdapter,
  juejinAdapter,
  bilibiliAdapter,
  threadsAdapter,
  instagramAdapter,
];
