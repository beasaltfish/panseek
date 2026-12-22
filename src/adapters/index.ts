import type { Adapter } from "../core/types.js";
import { hackernewsAdapter } from "./hackernews/index.js";
import { webAdapter } from "./web/index.js";

export const builtInAdapters: Adapter[] = [webAdapter, hackernewsAdapter];
