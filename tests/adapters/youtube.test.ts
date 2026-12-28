import { describe, expect, it, vi } from "vitest";
import { youtubeAdapter } from "../../src/adapters/youtube/index.js";
import {
  YTDLP_PRINT_TEMPLATE,
  parseUploadDate,
  parseVtt,
  parseYtdlpJsonLines,
  pickVttCaptionUrl,
  vttToTranscript,
} from "../../src/adapters/youtube/ytdlp.js";
import type { SearchContext } from "../../src/core/types.js";

function makeCtx(overrides: Partial<SearchContext> = {}): SearchContext {
  return {
    query: "typescript runtime",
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

const sampleVtt = `WEBVTT
Kind: captions
Language: en

NOTE Auto-generated transcript

00:00:01.000 --> 00:00:04.000 align:start position:0%
Hello <00:00:01.500><c>world &amp; friends</c>

00:00:04.000 --> 00:00:07.000
Hello world &amp; friends
We&#39;re testing VTT parsing

00:00:07.000 --> 00:00:10.000
We&#39;re testing VTT parsing

01:02:03.456 --> 01:02:06.000
Final segment here
`;

const inWindowVideo = {
  id: "vid1",
  title: "Deep Dive into TS",
  webpage_url: "https://www.youtube.com/watch?v=vid1",
  description: "A thorough guide to TypeScript runtimes in 2026. ".repeat(15),
  channel: "TS Channel",
  uploader: "ts-uploader",
  upload_date: "20261210",
  duration: 900,
  view_count: 12000,
  like_count: 450,
  comment_count: 32,
  subtitles: {
    "en-US": [
      { ext: "json3", url: "https://captions.example/vid1.json3" },
      { ext: "vtt", url: "https://captions.example/vid1.en-US.vtt" },
    ],
  },
};

const fallbackUrlVideo = {
  id: "vid2",
  title: "Quick TS Notes",
  description: "",
  uploader: "Solo Dev",
  upload_date: "20261215",
  duration: 300,
  view_count: 500,
  automatic_captions: {
    "en-orig": [{ ext: "vtt", url: "https://captions.example/vid2.en-orig.vtt" }],
  },
};

const outOfWindowVideo = {
  id: "vid-old",
  title: "Old TS Video",
  webpage_url: "https://www.youtube.com/watch?v=vid-old",
  upload_date: "20250101",
  duration: 600,
};

describe("ytdlp helpers", () => {
  it("parseUploadDate converts valid YYYYMMDD and rejects invalid calendar dates", () => {
    expect(parseUploadDate("20261210")).toBe("2026-12-10");
    expect(parseUploadDate("20240229")).toBe("2024-02-29");
    expect(parseUploadDate("20260229")).toBeUndefined();
    expect(parseUploadDate("20261301")).toBeUndefined();
    expect(parseUploadDate("2026-12-10")).toBeUndefined();
    expect(parseUploadDate(undefined)).toBeUndefined();
  });

  it("parseYtdlpJsonLines skips blanks, counts invalid lines, and fills fallback webpageUrl", () => {
    const stdout = [JSON.stringify(inWindowVideo), "", "not-json", JSON.stringify(fallbackUrlVideo)].join(
      "\n",
    );
    const parsed = parseYtdlpJsonLines(stdout);
    expect(parsed.invalidLines).toBe(1);
    expect(parsed.videos).toHaveLength(2);
    expect(parsed.videos[0]?.uploadDate).toBe("2026-12-10");
    expect(parsed.videos[1]?.webpageUrl).toBe("https://www.youtube.com/watch?v=vid2");
  });

  it("parseYtdlpJsonLines parses projected --print JSON shape including null language entries and meta: null", () => {
    const projected = {
      meta: {
        id: "proj1",
        title: "Projected Video",
        webpage_url: "https://www.youtube.com/watch?v=proj1",
        description: "Compact output",
        uploader: "proj-uploader",
        channel: "Proj Channel",
        upload_date: "20261218",
        duration: 420,
        view_count: 1000,
        like_count: 50,
        comment_count: 5,
      },
      subtitles: {
        en: [{ ext: "vtt", url: "https://captions.example/proj1.en.vtt" }],
        "en-US": null,
        "en-GB": null,
        "en-orig": null,
      },
      automatic_captions: {
        en: null,
        "en-US": null,
        "en-GB": null,
        "en-orig": [{ ext: "vtt", url: "https://captions.example/proj1.auto.vtt" }],
      },
    };
    const nullMeta = {
      meta: null,
      subtitles: { en: null, "en-US": null, "en-GB": null, "en-orig": null },
      automatic_captions: { en: null, "en-US": null, "en-GB": null, "en-orig": null },
    };

    const parsed = parseYtdlpJsonLines([JSON.stringify(projected), JSON.stringify(nullMeta)].join("\n"));
    expect(parsed.invalidLines).toBe(1);
    expect(parsed.videos).toHaveLength(1);
    expect(parsed.videos[0]).toEqual({
      id: "proj1",
      title: "Projected Video",
      webpageUrl: "https://www.youtube.com/watch?v=proj1",
      description: "Compact output",
      uploader: "proj-uploader",
      channel: "Proj Channel",
      uploadDate: "2026-12-18",
      duration: 420,
      viewCount: 1000,
      likeCount: 50,
      commentCount: 5,
      subtitles: {
        en: [{ ext: "vtt", url: "https://captions.example/proj1.en.vtt" }],
      },
      automaticCaptions: {
        "en-orig": [{ ext: "vtt", url: "https://captions.example/proj1.auto.vtt" }],
      },
    });
  });

  it("parseVtt strips WEBVTT header, NOTE, inline tags, decodes entities, and deduplicates rolling lines", () => {
    const cues = parseVtt(sampleVtt);
    expect(cues).toEqual([
      { start: "00:01", text: "Hello world & friends" },
      { start: "00:04", text: "We're testing VTT parsing" },
      { start: "01:02:03", text: "Final segment here" },
    ]);
    expect(vttToTranscript(cues, 30).length).toBeLessThanOrEqual(30);
    expect(vttToTranscript(cues)).toBe("Hello world & friends We're testing VTT parsing Final segment here");
  });

  it("pickVttCaptionUrl prefers subtitles over automaticCaptions and en/en-US/en-orig vtt entries", () => {
    expect(
      pickVttCaptionUrl({
        id: "a",
        title: "A",
        webpageUrl: "https://youtube.com/watch?v=a",
        subtitles: { en: [{ ext: "vtt", url: "https://example/sub-en.vtt" }] },
        automaticCaptions: { en: [{ ext: "vtt", url: "https://example/auto-en.vtt" }] },
      }),
    ).toBe("https://example/sub-en.vtt");

    expect(
      pickVttCaptionUrl({
        id: "b",
        title: "B",
        webpageUrl: "https://youtube.com/watch?v=b",
        subtitles: { fr: [{ ext: "vtt", url: "https://example/fr.vtt" }] },
        automaticCaptions: { "en-orig": [{ ext: "vtt", url: "https://example/en-orig.vtt" }] },
      }),
    ).toBe("https://example/en-orig.vtt");
  });
});

describe("youtubeAdapter", () => {
  it("invokes yt-dlp with expected args, filters window, maps fields, and attaches VTT transcript", async () => {
    const execMock = vi.fn(async () => ({
      stdout: [
        JSON.stringify(inWindowVideo),
        JSON.stringify(fallbackUrlVideo),
        JSON.stringify(outOfWindowVideo),
      ].join("\n"),
      stderr: "",
      code: 0,
    }));
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target === "https://captions.example/vid1.en-US.vtt") {
        return new Response(sampleVtt);
      }
      if (target === "https://captions.example/vid2.en-orig.vtt") {
        return new Response("network boom", { status: 500 });
      }
      return new Response("", { status: 404 });
    });

    const res = await youtubeAdapter.search(makeCtx({ exec: execMock, fetch: fetchMock }));

    expect(execMock).toHaveBeenCalledTimes(1);
    expect(execMock).toHaveBeenCalledWith(
      "yt-dlp",
      [
        "ytsearch10:typescript runtime",
        "--print",
        YTDLP_PRINT_TEMPLATE,
        "--skip-download",
        "--no-warnings",
        "--ignore-errors",
      ],
      { signal: expect.any(AbortSignal) },
    );

    expect(res.status.state).toBe("ok");
    expect(res.status.itemCount).toBe(2);
    expect(res.items).toHaveLength(2);

    const first = res.items[0];
    expect(first).toMatchObject({
      source: "youtube",
      id: "vid1",
      url: "https://www.youtube.com/watch?v=vid1",
      title: "Deep Dive into TS",
      author: { displayName: "TS Channel" },
      publishedAt: "2026-12-10",
      engagement: { views: 12000, likes: 450, comments: 32 },
      metadata: {
        durationSeconds: 900,
        transcript: "Hello world & friends We're testing VTT parsing Final segment here",
      },
    });
    expect((first?.snippet ?? "").length).toBeLessThanOrEqual(500);

    const second = res.items[1];
    expect(second).toMatchObject({
      source: "youtube",
      id: "vid2",
      url: "https://www.youtube.com/watch?v=vid2",
      author: { displayName: "Solo Dev" },
      publishedAt: "2026-12-15",
      engagement: { views: 500 },
      metadata: { durationSeconds: 300 },
    });
    expect(second?.metadata?.transcript).toBeUndefined();
    expect(second?.snippet.length).toBeGreaterThan(0);
  });

  it("skips caption fetches when depth is quick", async () => {
    const fetchMock = vi.fn(async () => new Response(sampleVtt));
    const execMock = vi.fn(async () => ({
      stdout: JSON.stringify(inWindowVideo),
      stderr: "",
      code: 0,
    }));

    const res = await youtubeAdapter.search(makeCtx({ depth: "quick", exec: execMock, fetch: fetchMock }));
    expect(res.status.state).toBe("ok");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.items[0]?.metadata?.transcript).toBeUndefined();
  });

  it("caps transcript length around 1500 chars", async () => {
    const longVtt = `WEBVTT\n\n00:00:01.000 --> 00:00:05.000\n${"word ".repeat(500)}\n`;
    const execMock = vi.fn(async () => ({
      stdout: JSON.stringify(inWindowVideo),
      stderr: "",
      code: 0,
    }));
    const fetchMock = vi.fn(async () => new Response(longVtt));

    const res = await youtubeAdapter.search(makeCtx({ exec: execMock, fetch: fetchMock }));
    const transcript = res.items[0]?.metadata?.transcript;
    expect(typeof transcript).toBe("string");
    expect((transcript as string).length).toBeLessThanOrEqual(1500);
  });

  it("returns error cleanly when ctx.exec is absent", async () => {
    const res = await youtubeAdapter.search(makeCtx({ exec: undefined }));
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("error");
    expect(res.status.attempted).toBe(true);
  });

  it("returns error on non-zero exit with zero valid videos", async () => {
    const execMock = vi.fn(async () => ({ stdout: "", stderr: "yt-dlp failed", code: 1 }));
    const res = await youtubeAdapter.search(makeCtx({ exec: execMock }));
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("error");
    expect(res.status.detail).toContain("yt-dlp failed");
  });

  it("returns partial on non-zero exit with valid videos emitted on stdout", async () => {
    const execMock = vi.fn(async () => ({
      stdout: JSON.stringify(inWindowVideo),
      stderr: "one video unavailable",
      code: 1,
    }));
    const res = await youtubeAdapter.search(makeCtx({ exec: execMock, depth: "quick" }));
    expect(res.status.state).toBe("partial");
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.id).toBe("vid1");
    expect(res.status.detail).toContain("one video unavailable");
  });

  it("returns schema-drift when stdout contains only unparseable JSON", async () => {
    const execMock = vi.fn(async () => ({
      stdout: "<html>not json</html>\n{broken",
      stderr: "",
      code: 0,
    }));
    const res = await youtubeAdapter.search(makeCtx({ exec: execMock }));
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("schema-drift");
  });

  it("returns timeout on AbortError or aborted signal", async () => {
    const controller = new AbortController();
    const execMock = vi.fn(async () => {
      controller.abort();
      const err = new Error("aborted");
      err.name = "AbortError";
      throw err;
    });
    const res = await youtubeAdapter.search(makeCtx({ exec: execMock, signal: controller.signal }));
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("timeout");
  });

  it("returns no-results when all valid videos are out of window", async () => {
    const execMock = vi.fn(async () => ({
      stdout: JSON.stringify(outOfWindowVideo),
      stderr: "",
      code: 0,
    }));
    const res = await youtubeAdapter.search(makeCtx({ exec: execMock }));
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("no-results");
    expect(res.status.itemCount).toBe(0);
  });
});
