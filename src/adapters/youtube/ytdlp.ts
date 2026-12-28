import { load } from "cheerio/slim";
import type { SearchContext } from "../../core/types.js";

const UPLOAD_DATE_RE = /^(\d{4})(\d{2})(\d{2})$/;
const TIMESTAMP_LINE_RE = /^(?:(\d{2}):)?(\d{2}):(\d{2})\.\d{3}\s*-->/;
const BLOCK_HEADER_RE = /^(?:WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/;
const INLINE_TAG_RE = /<[^>]+>/g;
const BRACKET_NOISE_RE = /^\[[^\]]*\]$/;
const PAREN_NOISE_RE = /^\([^)]*\)$/;
const PREFERRED_LANGS = ["en", "en-US", "en-GB", "en-orig"];

export const YTDLP_PRINT_TEMPLATE =
  '{"meta":%(.{id,title,webpage_url,description,uploader,channel,upload_date,duration,view_count,like_count,comment_count}|null)j,"subtitles":{"en":%(subtitles.en|null)j,"en-US":%(subtitles.en-US|null)j,"en-GB":%(subtitles.en-GB|null)j,"en-orig":%(subtitles.en-orig|null)j},"automatic_captions":{"en":%(automatic_captions.en|null)j,"en-US":%(automatic_captions.en-US|null)j,"en-GB":%(automatic_captions.en-GB|null)j,"en-orig":%(automatic_captions.en-orig|null)j}}';

export interface CaptionTrack {
  ext?: string;
  url?: string;
}

export interface YtdlpVideo {
  id: string;
  title: string;
  webpageUrl: string;
  description?: string;
  uploader?: string;
  channel?: string;
  uploadDate?: string;
  duration?: number;
  viewCount?: number;
  likeCount?: number;
  commentCount?: number;
  subtitles?: Record<string, CaptionTrack[]>;
  automaticCaptions?: Record<string, CaptionTrack[]>;
}

export interface VttCue {
  start: string;
  text: string;
}

export type YtdlpSearchResult =
  | { ok: true; videos: YtdlpVideo[]; partial?: string }
  | { ok: false; state: "timeout" | "schema-drift" | "error"; detail: string };

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function normalizeCaptionMap(raw: unknown): Record<string, CaptionTrack[]> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const out: Record<string, CaptionTrack[]> = {};
  for (const [lang, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(value)) {
      continue;
    }
    const tracks: CaptionTrack[] = [];
    for (const entry of value) {
      if (!entry || typeof entry !== "object") {
        continue;
      }
      const record = entry as Record<string, unknown>;
      const ext = asNonEmptyString(record.ext);
      const url = asNonEmptyString(record.url);
      tracks.push({
        ...(ext ? { ext } : {}),
        ...(url ? { url } : {}),
      });
    }
    if (tracks.length > 0) {
      out[lang] = tracks;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function parseUploadDate(yyyymmdd: string | undefined): string | undefined {
  if (!yyyymmdd) {
    return undefined;
  }
  const match = UPLOAD_DATE_RE.exec(yyyymmdd.trim());
  if (!match) {
    return undefined;
  }
  const yearStr = match[1];
  const monthStr = match[2];
  const dayStr = match[3];
  if (!yearStr || !monthStr || !dayStr) {
    return undefined;
  }
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return undefined;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return undefined;
  }
  return `${yearStr}-${monthStr}-${dayStr}`;
}

export function parseYtdlpJsonLines(stdout: string): { videos: YtdlpVideo[]; invalidLines: number } {
  const videos: YtdlpVideo[] = [];
  let invalidLines = 0;

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      invalidLines += 1;
      continue;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      invalidLines += 1;
      continue;
    }

    const row = parsed as Record<string, unknown>;
    const hasProjectedMeta =
      row.meta !== undefined && row.meta !== null && typeof row.meta === "object" && !Array.isArray(row.meta);
    const meta = hasProjectedMeta ? (row.meta as Record<string, unknown>) : row;

    const id = asNonEmptyString(meta.id);
    const title = asNonEmptyString(meta.title);
    if (!id || !title) {
      invalidLines += 1;
      continue;
    }

    const webpageUrl = asNonEmptyString(meta.webpage_url) ?? `https://www.youtube.com/watch?v=${id}`;
    const description = asNonEmptyString(meta.description);
    const uploader = asNonEmptyString(meta.uploader);
    const channel = asNonEmptyString(meta.channel);
    const uploadDate = parseUploadDate(typeof meta.upload_date === "string" ? meta.upload_date : undefined);
    const duration = asFiniteNumber(meta.duration);
    const viewCount = asFiniteNumber(meta.view_count);
    const likeCount = asFiniteNumber(meta.like_count);
    const commentCount = asFiniteNumber(meta.comment_count);
    const subtitles = normalizeCaptionMap(row.subtitles ?? meta.subtitles);
    const automaticCaptions = normalizeCaptionMap(row.automatic_captions ?? meta.automatic_captions);

    videos.push({
      id,
      title,
      webpageUrl,
      ...(description ? { description } : {}),
      ...(uploader ? { uploader } : {}),
      ...(channel ? { channel } : {}),
      ...(uploadDate ? { uploadDate } : {}),
      ...(duration !== undefined ? { duration } : {}),
      ...(viewCount !== undefined ? { viewCount } : {}),
      ...(likeCount !== undefined ? { likeCount } : {}),
      ...(commentCount !== undefined ? { commentCount } : {}),
      ...(subtitles ? { subtitles } : {}),
      ...(automaticCaptions ? { automaticCaptions } : {}),
    });
  }

  return { videos, invalidLines };
}

function cleanCueLine(raw: string): string {
  const withoutTags = raw.replace(INLINE_TAG_RE, "");
  return load(withoutTags).text().replace(/\s+/g, " ").trim();
}

function formatCueStart(hours: string | undefined, minutes: string, seconds: string): string {
  if (hours && hours !== "00") {
    return `${hours}:${minutes}:${seconds}`;
  }
  return `${minutes}:${seconds}`;
}

export function parseVtt(vtt: string): VttCue[] {
  const cues: VttCue[] = [];
  let skipBlock = false;
  let currentStart: string | undefined;
  let currentLines: string[] = [];
  let lastLine = "";

  const flushCue = () => {
    if (currentStart === undefined) {
      return;
    }
    const keptLines: string[] = [];
    for (const raw of currentLines) {
      const cleaned = cleanCueLine(raw);
      if (!cleaned || cleaned === lastLine) {
        continue;
      }
      keptLines.push(cleaned);
      lastLine = cleaned;
    }
    const text = keptLines.join(" ").replace(/\s+/g, " ").trim();
    if (text) {
      cues.push({ start: currentStart, text });
    }
    currentStart = undefined;
    currentLines = [];
  };

  for (const line of vtt.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushCue();
      skipBlock = false;
      continue;
    }

    const tsMatch = TIMESTAMP_LINE_RE.exec(trimmed);
    if (tsMatch) {
      flushCue();
      skipBlock = false;
      const minutes = tsMatch[2];
      const seconds = tsMatch[3];
      if (minutes && seconds) {
        currentStart = formatCueStart(tsMatch[1], minutes, seconds);
      }
      continue;
    }

    if (currentStart !== undefined) {
      currentLines.push(trimmed);
      continue;
    }

    if (skipBlock) {
      continue;
    }

    if (BLOCK_HEADER_RE.test(trimmed)) {
      skipBlock = true;
    }
  }

  flushCue();
  return cues;
}

export function vttToTranscript(cues: VttCue[], maxChars = 1500): string {
  if (maxChars <= 0) {
    return "";
  }
  const joined = cues
    .map((cue) => cue.text.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (joined.length <= maxChars) {
    return joined;
  }
  return `${joined.slice(0, maxChars - 1).trimEnd()}…`;
}

export function extractHighlights(cues: VttCue[], max = 5): Array<{ timestamp: string; text: string }> {
  if (max <= 0) {
    return [];
  }
  const seen = new Set<string>();
  const candidates: Array<{ timestamp: string; text: string }> = [];

  for (const cue of cues) {
    const text = cue.text.trim();
    if (text.length < 3 || BRACKET_NOISE_RE.test(text) || PAREN_NOISE_RE.test(text)) {
      continue;
    }
    const key = text.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    candidates.push({ timestamp: cue.start, text });
  }

  if (candidates.length <= max) {
    return candidates;
  }
  if (max === 1) {
    const first = candidates[0];
    return first ? [first] : [];
  }

  const sampled: Array<{ timestamp: string; text: string }> = [];
  for (let i = 0; i < max; i += 1) {
    const idx = Math.round((i * (candidates.length - 1)) / (max - 1));
    const entry = candidates[idx];
    if (entry) {
      sampled.push(entry);
    }
  }
  return sampled;
}

function findVttInMap(map: Record<string, CaptionTrack[]> | undefined): string | undefined {
  if (!map) {
    return undefined;
  }
  const orderedKeys = [
    ...PREFERRED_LANGS,
    ...Object.keys(map).filter((key) => !PREFERRED_LANGS.includes(key) && /^en(?:-|$)/i.test(key)),
  ];
  for (const lang of orderedKeys) {
    const tracks = map[lang];
    if (!tracks) {
      continue;
    }
    for (const track of tracks) {
      if (track.ext === "vtt" && track.url) {
        return track.url;
      }
    }
  }
  return undefined;
}

export function pickVttCaptionUrl(video: YtdlpVideo): string | undefined {
  return findVttInMap(video.subtitles) ?? findVttInMap(video.automaticCaptions);
}

export async function fetchCaptionVtt(video: YtdlpVideo, ctx: SearchContext): Promise<VttCue[]> {
  if (ctx.signal.aborted) {
    return [];
  }
  const url = pickVttCaptionUrl(video);
  if (!url) {
    return [];
  }
  try {
    const res = await ctx.fetch(url, { signal: ctx.signal });
    if (!res.ok) {
      return [];
    }
    const text = await res.text();
    return parseVtt(text);
  } catch {
    return [];
  }
}

export async function runYtdlpSearch(searchSpec: string, ctx: SearchContext): Promise<YtdlpSearchResult> {
  if (!ctx.exec) {
    return {
      ok: false,
      state: "error",
      detail: "yt-dlp execution requires Node runtime (ctx.exec unavailable)",
    };
  }
  if (ctx.signal.aborted) {
    return { ok: false, state: "timeout", detail: "yt-dlp search aborted" };
  }

  let res: { stdout: string; stderr: string; code: number };
  try {
    res = await ctx.exec(
      "yt-dlp",
      [searchSpec, "--print", YTDLP_PRINT_TEMPLATE, "--skip-download", "--no-warnings", "--ignore-errors"],
      { signal: ctx.signal },
    );
  } catch (err) {
    if (ctx.signal.aborted || isAbortError(err)) {
      return { ok: false, state: "timeout", detail: "yt-dlp search aborted" };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, state: "error", detail: msg };
  }

  if (ctx.signal.aborted && res.code !== 0) {
    return { ok: false, state: "timeout", detail: "yt-dlp search aborted" };
  }

  const { videos, invalidLines } = parseYtdlpJsonLines(res.stdout);
  if (videos.length === 0 && invalidLines > 0) {
    return {
      ok: false,
      state: "schema-drift",
      detail: `yt-dlp emitted ${invalidLines} unparseable JSON line(s)`,
    };
  }

  const stderr = res.stderr.trim();
  if (res.code !== 0 && videos.length === 0) {
    return {
      ok: false,
      state: "error",
      detail: stderr
        ? `yt-dlp exited with code ${res.code}: ${stderr}`
        : `yt-dlp exited with code ${res.code}`,
    };
  }

  if (res.code !== 0 && videos.length > 0) {
    return {
      ok: true,
      videos,
      partial: stderr
        ? `yt-dlp exited with code ${res.code}: ${stderr}`
        : `yt-dlp exited with code ${res.code}`,
    };
  }

  return { ok: true, videos };
}
