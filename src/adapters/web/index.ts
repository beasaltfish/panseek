import { canonicalizeUrl } from "../../core/rank.js";
import type { Adapter, ResultItem } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

export const webAdapter: Adapter = {
  name: "web",
  displayName: "Web",
  description: "Keyless web search across search engines",
  tier: 0,
  runtime: "any",
  requirements: {},
  async search(ctx) {
    const outcome = await ctx.webSearch(ctx.query, { count: ctx.limit });
    const includeUndated = ctx.since <= ctx.today && ctx.today <= ctx.until;
    const window = { since: ctx.since, until: ctx.until };

    const items: ResultItem[] = [];
    for (const row of outcome.items) {
      if (row.publishedAt) {
        if (!isInWindow(row.publishedAt, window)) {
          continue;
        }
      } else if (!includeUndated) {
        continue;
      }

      const metadata: Record<string, unknown> = {};
      if (row.domain) {
        metadata.domain = row.domain;
      }
      if (!row.publishedAt) {
        metadata.dateUnknown = true;
      }

      items.push({
        source: "web",
        id: canonicalizeUrl(row.url),
        url: row.url,
        title: row.title,
        snippet: row.snippet,
        ...(row.publishedAt ? { publishedAt: row.publishedAt } : {}),
        ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
      });
    }

    const state = outcome.state === "ok" && items.length === 0 ? "no-results" : outcome.state;
    return {
      items,
      status: {
        source: "web",
        state,
        ...(outcome.detail ? { detail: outcome.detail } : {}),
        attempted: true,
      },
    };
  },
};
