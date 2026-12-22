import type { Adapter } from "../core/types.js";
import { arxivAdapter } from "./arxiv/index.js";
import { devtoAdapter } from "./devto/index.js";
import { githubAdapter } from "./github/index.js";
import { hackernewsAdapter } from "./hackernews/index.js";
import { newsRssAdapter } from "./news_rss/index.js";
import { podcastsAdapter } from "./podcasts/index.js";
import { polymarketAdapter } from "./polymarket/index.js";
import { redditAdapter } from "./reddit/index.js";
import { webAdapter } from "./web/index.js";
import { youtubeAdapter } from "./youtube/index.js";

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
];
