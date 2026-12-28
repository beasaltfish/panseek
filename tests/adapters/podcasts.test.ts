import { describe, expect, it, vi } from "vitest";
import { podcastsAdapter } from "../../src/adapters/podcasts/index.js";
import { YTDLP_PRINT_TEMPLATE } from "../../src/adapters/youtube/ytdlp.js";
import type { SearchContext } from "../../src/core/types.js";

function makeCtx(overrides: Partial<SearchContext> = {}): SearchContext {
  return {
    query: "ai agents",
    since: "2026-11-21",
    until: "2026-12-21",
    today: "2026-12-21",
    limit: 5,
    depth: "default",
    signal: new AbortController().signal,
    config: {},
    fetch: async () => new Response("", { status: 404 }),
    log: () => {},
    webSearch: async () => ({ items: [], state: "no-results" }),
    ...overrides,
  };
}

const episodeVtt = `WEBVTT

00:00:05.000 --> 00:00:10.000
Welcome back everyone to the show

00:05:10.000 --> 00:05:15.000
Let's talk about tool calling patterns

00:15:20.000 --> 00:15:25.000
Evaluation loops matter more than prompts

00:32:00.000 --> 00:32:05.000
Latency budgets force simpler architectures

00:48:12.000 --> 00:48:18.000
Local models are catching up quickly

01:02:45.000 --> 01:02:50.000
Final thoughts and recommendations
`;

const longEpisode = {
  id: "pod1",
  title: "Building Reliable Agents #42",
  webpage_url: "https://www.youtube.com/watch?v=pod1",
  description: "Full conversation about agent evaluation.",
  channel: "Deep Engineering",
  upload_date: "20261212",
  duration: 3600,
  view_count: 8000,
  like_count: 300,
  subtitles: {
    en: [{ ext: "vtt", url: "https://captions.example/pod1.en.vtt" }],
  },
};

const titledPodcast = {
  id: "pod2",
  title: "Agent News Podcast - Mini",
  webpage_url: "https://www.youtube.com/watch?v=pod2",
  description: "Short weekly roundup.",
  channel: "Weekly Feed",
  upload_date: "20261214",
  duration: 600,
  subtitles: {
    en: [{ ext: "vtt", url: "https://captions.example/pod2.en.vtt" }],
  },
};

const shortClip = {
  id: "clip1",
  title: "Quick tip",
  webpage_url: "https://www.youtube.com/watch?v=clip1",
  description: "Short tip.",
  channel: "Shorts Channel",
  upload_date: "20261215",
  duration: 180,
};

const oldEpisode = {
  id: "pod-old",
  title: "Old Podcast Episode",
  webpage_url: "https://www.youtube.com/watch?v=pod-old",
  upload_date: "20250110",
  duration: 3600,
};

describe("podcastsAdapter", () => {
  it("appends podcast to search query without duplicating, filters episodes, and attaches highlights", async () => {
    const execMock = vi.fn(async () => ({
      stdout: [
        JSON.stringify(longEpisode),
        JSON.stringify(titledPodcast),
        JSON.stringify(shortClip),
        JSON.stringify(oldEpisode),
      ].join("\n"),
      stderr: "",
      code: 0,
    }));
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      if (String(url) === "https://captions.example/pod1.en.vtt") {
        return new Response(episodeVtt);
      }
      return new Response("", { status: 404 });
    });

    const res = await podcastsAdapter.search(makeCtx({ exec: execMock, fetch: fetchMock }));

    expect(execMock).toHaveBeenCalledWith(
      "yt-dlp",
      [
        "ytsearch10:ai agents podcast",
        "--print",
        YTDLP_PRINT_TEMPLATE,
        "--skip-download",
        "--no-warnings",
        "--ignore-errors",
      ],
      { signal: expect.any(AbortSignal) },
    );

    expect(res.status.state).toBe("ok");
    expect(res.items.map((item) => item.id)).toEqual(["pod1", "pod2"]);
    expect(res.items[0]?.source).toBe("podcasts");

    const highlights = res.items[0]?.metadata?.highlights as Array<{ timestamp: string; text: string }>;
    expect(Array.isArray(highlights)).toBe(true);
    expect(highlights.length).toBeGreaterThan(0);
    expect(highlights.length).toBeLessThanOrEqual(5);
    expect(highlights[0]).toMatchObject({
      timestamp: expect.stringMatching(/^(\d{2}:)?\d{2}:\d{2}$/),
      text: expect.any(String),
    });
    expect(highlights.some((h) => h.timestamp === "01:02:45")).toBe(true);
    expect(res.items[1]?.metadata?.highlights).toBeUndefined();
  });

  it("does not duplicate 'podcast' when query already includes it", async () => {
    const execMock = vi.fn(async () => ({ stdout: "", stderr: "", code: 0 }));
    await podcastsAdapter.search(makeCtx({ query: "AI Podcast interviews", exec: execMock }));
    expect(execMock).toHaveBeenCalledWith(
      "yt-dlp",
      [
        "ytsearch10:AI Podcast interviews",
        "--print",
        YTDLP_PRINT_TEMPLATE,
        "--skip-download",
        "--no-warnings",
        "--ignore-errors",
      ],
      { signal: expect.any(AbortSignal) },
    );
  });

  it("drops short non-podcast clips and returns no-results", async () => {
    const execMock = vi.fn(async () => ({
      stdout: JSON.stringify(shortClip),
      stderr: "",
      code: 0,
    }));
    const res = await podcastsAdapter.search(makeCtx({ exec: execMock }));
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("no-results");
    expect(res.status.itemCount).toBe(0);
  });

  it("skips caption fetches when depth is quick", async () => {
    const fetchMock = vi.fn(async () => new Response(episodeVtt));
    const execMock = vi.fn(async () => ({
      stdout: JSON.stringify(longEpisode),
      stderr: "",
      code: 0,
    }));
    const res = await podcastsAdapter.search(makeCtx({ depth: "quick", exec: execMock, fetch: fetchMock }));
    expect(res.status.state).toBe("ok");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.items[0]?.metadata?.highlights).toBeUndefined();
  });

  it("returns error cleanly when ctx.exec is absent", async () => {
    const res = await podcastsAdapter.search(makeCtx({ exec: undefined }));
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("error");
    expect(res.status.attempted).toBe(true);
  });

  it("propagates schema-drift, timeout, and partial from runYtdlpSearch", async () => {
    const driftRes = await podcastsAdapter.search(
      makeCtx({ exec: vi.fn(async () => ({ stdout: "{invalid json", stderr: "", code: 0 })) }),
    );
    expect(driftRes.status.state).toBe("schema-drift");

    const controller = new AbortController();
    const timeoutRes = await podcastsAdapter.search(
      makeCtx({
        signal: controller.signal,
        exec: vi.fn(async () => {
          controller.abort();
          const err = new Error("aborted");
          err.name = "AbortError";
          throw err;
        }),
      }),
    );
    expect(timeoutRes.status.state).toBe("timeout");

    const partialRes = await podcastsAdapter.search(
      makeCtx({
        depth: "quick",
        exec: vi.fn(async () => ({
          stdout: JSON.stringify(longEpisode),
          stderr: "partial failure",
          code: 1,
        })),
      }),
    );
    expect(partialRes.status.state).toBe("partial");
    expect(partialRes.items).toHaveLength(1);
  });
});
