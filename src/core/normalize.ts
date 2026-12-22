import { z } from "zod";
import type { ResultItem } from "./types.js";

const MAX_SNIPPET_LENGTH = 500;

const resultItemSchema = z.object({
  source: z.string().min(1),
  id: z.string().min(1),
  url: z.string().min(1),
  title: z.string().min(1),
  snippet: z.string(),
  author: z
    .object({
      handle: z.string().optional(),
      displayName: z.string().optional(),
    })
    .optional(),
  publishedAt: z.string().optional(),
  engagement: z
    .object({
      score: z.number().optional(),
      likes: z.number().optional(),
      comments: z.number().optional(),
      views: z.number().optional(),
      reposts: z.number().optional(),
      raw: z.record(z.string(), z.number()).optional(),
    })
    .optional(),
  alsoSeenIn: z.array(z.string()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

function normalizeSnippet(snippet: string): string {
  const collapsed = snippet.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_SNIPPET_LENGTH) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_SNIPPET_LENGTH - 1)}…`;
}

export function parseResultItems(raw: unknown[]): { items: ResultItem[]; invalid: number } {
  const items: ResultItem[] = [];
  let invalid = 0;

  for (const row of raw) {
    const parsed = resultItemSchema.safeParse(row);
    if (!parsed.success) {
      invalid += 1;
      continue;
    }
    const item = parsed.data;
    items.push({
      ...item,
      snippet: normalizeSnippet(item.snippet),
    });
  }

  return { items, invalid };
}
