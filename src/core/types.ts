export type Depth = "quick" | "default" | "deep";

export type SourceState =
  | "ok"
  | "no-results"
  | "partial"
  | "rate-limited"
  | "auth-failed"
  | "unreachable"
  | "timeout"
  | "schema-drift"
  | "skipped-unconfigured"
  | "error";

export interface SourceStatus {
  source: string;
  state: SourceState;
  detail?: string;
  attempted: boolean;
  itemCount?: number;
}

export interface ResultItem {
  source: string;
  id: string;
  url: string;
  title: string;
  snippet: string;
  author?: { handle?: string; displayName?: string };
  publishedAt?: string;
  engagement?: {
    score?: number;
    likes?: number;
    comments?: number;
    views?: number;
    reposts?: number;
    raw?: Record<string, number>;
  };
  alsoSeenIn?: string[];
  metadata?: Record<string, unknown>;
}

export interface WebResult {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string;
  domain?: string;
}

export interface WebSearchOutcome {
  items: WebResult[];
  state: SourceState;
  detail?: string;
}

export interface SearchContext {
  query: string;
  since: string;
  until: string;
  today: string;
  limit: number;
  depth: Depth;
  signal: AbortSignal;
  config: Record<string, string | undefined>;
  fetch: typeof fetch;
  log: (msg: string) => void;
  webSearch: (query: string, opts?: { count?: number; site?: string }) => Promise<WebSearchOutcome>;
  exec?: (
    cmd: string,
    args: string[],
    opts?: { timeoutMs?: number; signal?: AbortSignal },
  ) => Promise<{ stdout: string; stderr: string; code: number }>;
  readBrowserCookies?: (domain: string, browsers: string[]) => Promise<Record<string, string> | undefined>;
}

export interface ServiceRequirement {
  name: string;
  defaultUrl: string;
  envUrlVar?: string;
}

export interface RequirementOption {
  env?: string[];
  envEquals?: Record<string, string>;
  binaries?: string[];
  service?: ServiceRequirement;
}

export interface Adapter {
  name: string;
  displayName: string;
  description: string;
  tier: 0 | 1 | 2;
  aliases?: string[];
  defaultTimeoutMs?: number;
  /** Default lookback window in days; applies only when the caller passes no date flags (--days/--from/--to). */
  defaultLookbackDays?: number;
  runtime?: "any" | "node";
  requirements: {
    anyOf?: RequirementOption[];
    optionalEnv?: string[];
  };
  search(ctx: SearchContext): Promise<{ items: ResultItem[]; status: SourceStatus }>;
}

export interface Window {
  since: string;
  until: string;
}

export interface AppConfig {
  defaultSources?: string[];
  webBackend?: string;
  timeouts?: Record<string, number>;
  plugins?: string[];
}

export interface SearchReport {
  query: string;
  window: Window;
  results: ResultItem[];
  sources: Record<string, SourceStatus>;
  meta: {
    durationMs: number;
    version: string;
  };
}
