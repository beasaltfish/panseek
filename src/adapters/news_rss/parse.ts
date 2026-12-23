import { load } from "cheerio/slim";

const MAX_SNIPPET_LENGTH = 500;
const NON_ALPHANUM_RE = /[^\p{L}\p{N}]+/gu;
const APOSTROPHE_RE = /['’]/g;

export function collapseWhitespace(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export function truncateSnippet(text: string): string {
  if (text.length <= MAX_SNIPPET_LENGTH) {
    return text;
  }
  return `${text.slice(0, MAX_SNIPPET_LENGTH - 1)}…`;
}

export function normalizeDomain(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  let host = raw.trim().toLowerCase();
  if (!host) {
    return undefined;
  }
  if (host.includes("://")) {
    try {
      host = new URL(host).hostname.toLowerCase();
    } catch {
      return undefined;
    }
  }
  host = host
    .replace(/^www\./, "")
    .replace(/^m\./, "")
    .replace(/\.+$/, "");
  return host || undefined;
}

export function isGoogleNewsRedirect(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (
      parsed.hostname.toLowerCase() === "news.google.com" && parsed.pathname.startsWith("/rss/articles/")
    );
  } catch {
    return false;
  }
}

export function isBingHost(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host === "bing.com" || host.endsWith(".bing.com");
  } catch {
    return false;
  }
}

function isValidHttpUrl(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

export function unwrapBingUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed;
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== "bing.com" && !host.endsWith(".bing.com")) {
    return trimmed;
  }

  const target = parsed.searchParams.get("url")?.trim();
  if (!target) {
    return trimmed;
  }

  if (isValidHttpUrl(target)) {
    return target;
  }

  if (target.includes("%")) {
    try {
      const decoded = decodeURIComponent(target).trim();
      if (isValidHttpUrl(decoded)) {
        return decoded;
      }
    } catch {
      return trimmed;
    }
  }

  return trimmed;
}

export function cleanPublisherTitle(rawTitle: string, publisher: string | undefined): string {
  const cleaned = collapseWhitespace(rawTitle);
  if (!cleaned || !publisher) {
    return cleaned;
  }
  const cleanPub = collapseWhitespace(publisher);
  if (!cleanPub) {
    return cleaned;
  }
  const suffix = ` - ${cleanPub.toLowerCase()}`;
  if (cleaned.toLowerCase().endsWith(suffix)) {
    const stripped = cleaned.slice(0, cleaned.length - suffix.length).trim();
    if (stripped.length > 0) {
      return stripped;
    }
  }
  return cleaned;
}

export function normalizeTitleKey(title: string): string {
  return title
    .normalize("NFKC")
    .toLowerCase()
    .replace(APOSTROPHE_RE, "")
    .replace(NON_ALPHANUM_RE, " ")
    .trim();
}

export function googleDescriptionSnippet(
  html: string,
  rawTitle: string,
  cleanTitle: string,
  publisher: string | undefined,
): string {
  if (!html.trim()) {
    return "";
  }
  const matches = new Set<string>();
  const addMatch = (value: string | undefined) => {
    const normalized = value ? collapseWhitespace(value).toLowerCase() : "";
    if (normalized) {
      matches.add(normalized);
    }
  };
  addMatch(rawTitle);
  addMatch(cleanTitle);
  addMatch(publisher);

  const $ = load(html);
  $("font").remove();
  $("a").each((_, el) => {
    const linkText = collapseWhitespace($(el).text()).toLowerCase();
    if (matches.has(linkText)) {
      $(el).remove();
    }
  });

  const text = collapseWhitespace($.root().text());
  if (!text || matches.has(text.toLowerCase())) {
    return "";
  }
  return truncateSnippet(text);
}
