import { redact } from "./config.js";
import { type AdapterRegistry, type ReadinessProbe, checkReadiness, describeMissing } from "./registry.js";
import type { Adapter } from "./types.js";

const DEFAULT_BSKY_SERVICE = "https://bsky.social";
const DEFAULT_XIAOHONGSHU_BASE = "http://localhost:18060";
const SECRET_KEY_RE = /KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|^CT0$/i;

export interface WizardIO {
  isTTY: boolean;
  prompt(question: string): Promise<string>;
  promptSecret(question: string): Promise<string>;
  confirm(question: string, defaultYes?: boolean): Promise<boolean>;
  writeOut(msg: string): void;
  writeErr(msg: string): void;
}

export interface WizardDeps {
  io: WizardIO;
  config: Record<string, string | undefined>;
  fetch: typeof fetch;
  envFilePath: string;
  saveEnv: (updates: Record<string, string>) => void;
  registry: AdapterRegistry;
  probe: ReadinessProbe;
}

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeHttpBase(raw: string | undefined, fallback: string): string | undefined {
  const candidate = nonEmpty(raw) ?? fallback;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }
  return candidate.replace(/\/+$/, "");
}

function safeDetail(err: unknown, context: Record<string, string | undefined>): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redact(raw, context);
}

export async function probeCredential(
  source: string,
  updates: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; detail?: string }> {
  const normalized = source.trim().toLowerCase();

  try {
    if (normalized === "bluesky") {
      const handle = nonEmpty(updates.BSKY_HANDLE);
      const password = nonEmpty(updates.BSKY_APP_PASSWORD);
      if (!handle || !password) {
        return { ok: false, detail: "BSKY_HANDLE and BSKY_APP_PASSWORD are required" };
      }
      const base = normalizeHttpBase(updates.BSKY_SERVICE, DEFAULT_BSKY_SERVICE);
      if (!base) {
        return { ok: false, detail: "Invalid BSKY_SERVICE URL" };
      }
      const res = await fetchImpl(`${base}/xrpc/com.atproto.server.createSession`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ identifier: handle, password }),
      });
      if (!res.ok) {
        return { ok: false, detail: `HTTP ${res.status}` };
      }
      let data: unknown;
      try {
        data = await res.json();
      } catch {
        return { ok: false, detail: "Invalid JSON response from Bluesky" };
      }
      const jwt = data && typeof data === "object" ? (data as { accessJwt?: unknown }).accessJwt : undefined;
      if (typeof jwt === "string" && jwt.trim().length > 0) {
        return { ok: true };
      }
      return { ok: false, detail: "Bluesky response missing accessJwt" };
    }

    if (normalized === "x") {
      const bearer = nonEmpty(updates.X_BEARER_TOKEN);
      if (bearer) {
        const res = await fetchImpl("https://api.x.com/2/tweets/search/recent?query=panseek&max_results=10", {
          method: "GET",
          headers: {
            Authorization: `Bearer ${bearer}`,
            Accept: "application/json",
          },
        });
        return res.ok ? { ok: true } : { ok: false, detail: `HTTP ${res.status}` };
      }

      const xaiKey = nonEmpty(updates.XAI_API_KEY);
      if (xaiKey) {
        const res = await fetchImpl("https://api.x.ai/v1/models", {
          method: "GET",
          headers: {
            Authorization: `Bearer ${xaiKey}`,
            Accept: "application/json",
          },
        });
        return res.ok ? { ok: true } : { ok: false, detail: `HTTP ${res.status}` };
      }

      const authToken = nonEmpty(updates.AUTH_TOKEN);
      const ct0 = nonEmpty(updates.CT0);
      if (authToken && ct0) {
        const res = await fetchImpl("https://x.com/i/api/2/search/adaptive.json?q=test&count=1", {
          method: "GET",
          headers: {
            Cookie: `auth_token=${authToken}; ct0=${ct0}`,
            "x-csrf-token": ct0,
            "x-twitter-auth-type": "OAuth2Session",
            Accept: "application/json",
          },
        });
        return res.ok ? { ok: true } : { ok: false, detail: `HTTP ${res.status}` };
      }

      const consent = updates.PANSEEK_BROWSER_CONSENT?.trim().toLowerCase() === "true";
      const browser = nonEmpty(updates.PANSEEK_FROM_BROWSER);
      if (consent && browser) {
        return {
          ok: true,
          detail: "Browser cookie consent recorded (read in memory at search time)",
        };
      }

      return { ok: false, detail: "No X credential provided" };
    }

    if (normalized === "tiktok") {
      const apiKey = nonEmpty(updates.SCRAPECREATORS_API_KEY);
      if (!apiKey) {
        return { ok: false, detail: "SCRAPECREATORS_API_KEY is required" };
      }
      const res = await fetchImpl("https://api.scrapecreators.com/v1/tiktok/search/keyword?query=test", {
        method: "GET",
        headers: {
          "x-api-key": apiKey,
          Accept: "application/json",
        },
      });
      return res.ok ? { ok: true } : { ok: false, detail: `HTTP ${res.status}` };
    }

    if (normalized === "xiaohongshu") {
      const base = normalizeHttpBase(updates.XIAOHONGSHU_API_BASE, DEFAULT_XIAOHONGSHU_BASE);
      if (!base) {
        return { ok: false, detail: "Invalid XIAOHONGSHU_API_BASE URL" };
      }
      const res = await fetchImpl(`${base}/health`, { method: "GET" });
      return res.status < 500 ? { ok: true } : { ok: false, detail: `HTTP ${res.status}` };
    }

    if (normalized === "web") {
      const braveKey = nonEmpty(updates.BRAVE_API_KEY);
      if (braveKey) {
        const res = await fetchImpl("https://api.search.brave.com/res/v1/web/search?q=test&count=1", {
          method: "GET",
          headers: {
            "X-Subscription-Token": braveKey,
            Accept: "application/json",
          },
        });
        return res.ok ? { ok: true } : { ok: false, detail: `HTTP ${res.status}` };
      }

      const exaKey = nonEmpty(updates.EXA_API_KEY);
      if (exaKey) {
        const res = await fetchImpl("https://api.exa.ai/search", {
          method: "POST",
          headers: {
            "x-api-key": exaKey,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ query: "test", numResults: 1 }),
        });
        return res.ok ? { ok: true } : { ok: false, detail: `HTTP ${res.status}` };
      }

      const serperKey = nonEmpty(updates.SERPER_API_KEY);
      if (serperKey) {
        const res = await fetchImpl("https://google.serper.dev/search", {
          method: "POST",
          headers: {
            "X-API-KEY": serperKey,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ q: "test", num: 1 }),
        });
        return res.ok ? { ok: true } : { ok: false, detail: `HTTP ${res.status}` };
      }

      const parallelKey = nonEmpty(updates.PARALLEL_API_KEY);
      if (parallelKey) {
        const res = await fetchImpl("https://api.parallel.ai/v1beta/search", {
          method: "POST",
          headers: {
            "x-api-key": parallelKey,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ objective: "test", max_results: 1 }),
        });
        return res.ok ? { ok: true } : { ok: false, detail: `HTTP ${res.status}` };
      }

      return { ok: false, detail: "No web API key provided" };
    }

    return { ok: true };
  } catch (err) {
    return { ok: false, detail: safeDetail(err, updates) };
  }
}

function formatRequirementHints(adapter: Adapter): string[] {
  const hints: string[] = [];
  for (const opt of adapter.requirements.anyOf ?? []) {
    const parts: string[] = [];
    for (const [key, value] of Object.entries(opt.envEquals ?? {})) {
      parts.push(`${key}=${value}`);
    }
    for (const key of opt.env ?? []) {
      parts.push(key);
    }
    for (const bin of opt.binaries ?? []) {
      parts.push(`binary:${bin}`);
    }
    if (opt.service) {
      const envHint = opt.service.envUrlVar ? `, ${opt.service.envUrlVar}` : "";
      parts.push(`service:${opt.service.name} (${opt.service.defaultUrl}${envHint})`);
    }
    if (parts.length > 0) {
      hints.push(parts.join(" + "));
    }
  }
  if (adapter.requirements.optionalEnv && adapter.requirements.optionalEnv.length > 0) {
    hints.push(`optional: ${adapter.requirements.optionalEnv.join(", ")}`);
  }
  return hints;
}

function printNonInteractiveHints(targetSources: Adapter[], deps: WizardDeps): void {
  const lines: string[] = [
    "panseek setup requires an interactive TTY.",
    `Set environment variables directly or add them to ${deps.envFilePath} (mode 0600):`,
    "",
  ];

  if (targetSources.length === 0) {
    lines.push("  (no credential-tier sources registered)");
  } else {
    for (const adapter of targetSources) {
      const hints = formatRequirementHints(adapter);
      if (hints.length === 0) {
        lines.push(`  ${adapter.name} (tier ${adapter.tier}): no credentials required`);
      } else {
        lines.push(`  ${adapter.name} (tier ${adapter.tier}):`);
        for (const hint of hints) {
          lines.push(`    - ${hint}`);
        }
      }
    }
  }

  deps.io.writeOut(`${lines.join("\n")}\n`);
}

function resolveTargetSources(
  opts: { sources?: string[]; singleSource?: string },
  registry: AdapterRegistry,
): { ok: true; sources: Adapter[] } | { ok: false; error: string } {
  const known = registry
    .list()
    .map((adapter) => adapter.name)
    .join(", ");
  const list = known.length > 0 ? known : "none";

  if (opts.singleSource !== undefined) {
    const resolvedName = registry.resolveName(opts.singleSource);
    const adapter = registry.get(resolvedName);
    if (!adapter) {
      return { ok: false, error: `Unknown source "${opts.singleSource}". Known sources: ${list}` };
    }
    return { ok: true, sources: [adapter] };
  }

  if (opts.sources !== undefined) {
    if (opts.sources.length === 0) {
      return { ok: false, error: "Option --sources must list at least one source" };
    }
    const seen = new Set<string>();
    const selected: Adapter[] = [];
    for (const raw of opts.sources) {
      const resolvedName = registry.resolveName(raw);
      const adapter = registry.get(resolvedName);
      if (!adapter) {
        return { ok: false, error: `Unknown source "${raw}". Known sources: ${list}` };
      }
      if (!seen.has(adapter.name)) {
        seen.add(adapter.name);
        selected.push(adapter);
      }
    }
    return { ok: true, sources: selected };
  }

  return { ok: true, sources: registry.list().filter((adapter) => adapter.tier > 0) };
}

type PromptOutcome =
  | { kind: "skip" }
  | { kind: "invalid"; message: string }
  | { kind: "updates"; probeUpdates: Record<string, string>; saveUpdates: Record<string, string> };

async function promptForAdapter(adapter: Adapter, io: WizardIO): Promise<PromptOutcome> {
  if (adapter.name === "bluesky") {
    const handle = (await io.prompt("Bluesky handle (e.g. alice.bsky.social): ")).trim();
    const password = (await io.promptSecret("Bluesky app password: ")).trim();
    if (!handle || !password) {
      return { kind: "invalid", message: "Both BSKY_HANDLE and BSKY_APP_PASSWORD are required." };
    }
    const updates = { BSKY_HANDLE: handle, BSKY_APP_PASSWORD: password };
    return { kind: "updates", probeUpdates: updates, saveUpdates: updates };
  }

  if (adapter.name === "x") {
    io.writeOut(
      `${[
        "Choose X auth method:",
        "  1) X_BEARER_TOKEN (X API v2)",
        "  2) XAI_API_KEY (xAI search)",
        "  3) AUTH_TOKEN + CT0 (explicit cookie jar)",
        "  4) Browser cookies (explicit consent, read in memory only)",
        "  s) Skip",
      ].join("\n")}\n`,
    );
    const choice = (await io.prompt("Method [1-4, s]: ")).trim().toLowerCase();
    if (choice === "" || choice === "s" || choice === "skip") {
      return { kind: "skip" };
    }
    if (choice === "1") {
      const token = (await io.promptSecret("X_BEARER_TOKEN: ")).trim();
      if (!token) {
        return { kind: "invalid", message: "X_BEARER_TOKEN cannot be empty." };
      }
      const updates = { X_BEARER_TOKEN: token };
      return { kind: "updates", probeUpdates: updates, saveUpdates: updates };
    }
    if (choice === "2") {
      const key = (await io.promptSecret("XAI_API_KEY: ")).trim();
      if (!key) {
        return { kind: "invalid", message: "XAI_API_KEY cannot be empty." };
      }
      const updates = { XAI_API_KEY: key };
      return { kind: "updates", probeUpdates: updates, saveUpdates: updates };
    }
    if (choice === "3") {
      const authToken = (await io.promptSecret("AUTH_TOKEN: ")).trim();
      const ct0 = (await io.promptSecret("CT0: ")).trim();
      if (!authToken || !ct0) {
        return { kind: "invalid", message: "Both AUTH_TOKEN and CT0 are required." };
      }
      const updates = { AUTH_TOKEN: authToken, CT0: ct0 };
      return { kind: "updates", probeUpdates: updates, saveUpdates: updates };
    }
    if (choice === "4") {
      io.writeOut(
        "Browser cookies are read in memory only at search time and are never written to disk or logs.\n",
      );
      const consent = await io.confirm(
        "Allow panseek to read x.com session cookies from your browser in memory?",
        false,
      );
      if (!consent) {
        io.writeOut("Skipped X browser cookie configuration (no changes written).\n");
        return { kind: "skip" };
      }
      const rawBrowser = (
        await io.prompt("Browser (firefox, chrome, brave, chromium, edge) [firefox]: ")
      ).trim();
      const browser = rawBrowser || "firefox";
      const updates = {
        PANSEEK_BROWSER_CONSENT: "true",
        PANSEEK_FROM_BROWSER: browser,
      };
      return { kind: "updates", probeUpdates: updates, saveUpdates: updates };
    }
    return { kind: "invalid", message: `Invalid choice "${choice}".` };
  }

  if (adapter.name === "tiktok") {
    const apiKey = (await io.promptSecret("SCRAPECREATORS_API_KEY: ")).trim();
    if (!apiKey) {
      return { kind: "invalid", message: "SCRAPECREATORS_API_KEY cannot be empty." };
    }
    const updates = { SCRAPECREATORS_API_KEY: apiKey };
    return { kind: "updates", probeUpdates: updates, saveUpdates: updates };
  }

  if (adapter.name === "xiaohongshu") {
    const rawBase = (await io.prompt(`Xiaohongshu MCP URL [${DEFAULT_XIAOHONGSHU_BASE}]: `)).trim();
    const probeUpdates: Record<string, string> = rawBase ? { XIAOHONGSHU_API_BASE: rawBase } : {};
    const saveUpdates: Record<string, string> =
      rawBase && rawBase.replace(/\/+$/, "") !== DEFAULT_XIAOHONGSHU_BASE
        ? { XIAOHONGSHU_API_BASE: rawBase }
        : {};
    return { kind: "updates", probeUpdates, saveUpdates };
  }

  if (adapter.name === "web") {
    io.writeOut(
      `${[
        "Choose paid web search key (optional):",
        "  1) BRAVE_API_KEY",
        "  2) EXA_API_KEY",
        "  3) SERPER_API_KEY",
        "  4) PARALLEL_API_KEY",
        "  s) Skip",
      ].join("\n")}\n`,
    );
    const choice = (await io.prompt("Provider [1-4, s]: ")).trim().toLowerCase();
    const keyMap: Record<string, string> = {
      "1": "BRAVE_API_KEY",
      "2": "EXA_API_KEY",
      "3": "SERPER_API_KEY",
      "4": "PARALLEL_API_KEY",
    };
    if (choice === "" || choice === "s" || choice === "skip") {
      return { kind: "skip" };
    }
    const envVar = keyMap[choice];
    if (!envVar) {
      return { kind: "invalid", message: `Invalid choice "${choice}".` };
    }
    const value = (await io.promptSecret(`${envVar}: `)).trim();
    if (!value) {
      return { kind: "invalid", message: `${envVar} cannot be empty.` };
    }
    const updates = { [envVar]: value };
    return { kind: "updates", probeUpdates: updates, saveUpdates: updates };
  }

  const firstEnvOption = adapter.requirements.anyOf?.find((opt) => (opt.env?.length ?? 0) > 0);
  if (!firstEnvOption?.env || firstEnvOption.env.length === 0) {
    io.writeOut(`${adapter.displayName} (${adapter.name}) requires no credentials.\n`);
    return { kind: "skip" };
  }

  const updates: Record<string, string> = {};
  for (const key of firstEnvOption.env) {
    const value = SECRET_KEY_RE.test(key)
      ? (await io.promptSecret(`${key}: `)).trim()
      : (await io.prompt(`${key}: `)).trim();
    if (!value) {
      return { kind: "invalid", message: `${key} cannot be empty.` };
    }
    updates[key] = value;
  }
  return { kind: "updates", probeUpdates: updates, saveUpdates: updates };
}

export async function runSetupWizard(
  opts: { sources?: string[]; singleSource?: string },
  deps: WizardDeps,
): Promise<number> {
  const targetResult = resolveTargetSources(opts, deps.registry);
  if (!targetResult.ok) {
    deps.io.writeErr(`${targetResult.error}\n`);
    return 2;
  }
  const targetSources = targetResult.sources;

  if (!deps.io.isTTY) {
    printNonInteractiveHints(targetSources, deps);
    return 0;
  }

  const workingConfig: Record<string, string | undefined> = { ...deps.config };
  const workingProbe: ReadinessProbe = {
    ...deps.probe,
    config: workingConfig,
  };

  deps.io.writeOut("Available sources:\n");
  for (const adapter of deps.registry.list()) {
    const readiness = await checkReadiness(adapter, workingProbe);
    const statusText = readiness.ready ? "ready" : describeMissing(readiness) || "unconfigured";
    deps.io.writeOut(`  ${adapter.name}  tier ${adapter.tier}  ${statusText}\n`);
  }
  deps.io.writeOut("\n");

  for (const adapter of targetSources) {
    if (!opts.singleSource) {
      const proceed = await deps.io.confirm(`Configure ${adapter.displayName} (${adapter.name})?`, false);
      if (!proceed) {
        continue;
      }
    }

    while (true) {
      const outcome = await promptForAdapter(adapter, deps.io);
      if (outcome.kind === "skip") {
        break;
      }
      if (outcome.kind === "invalid") {
        deps.io.writeOut(`${outcome.message}\n`);
        const retry = await deps.io.confirm("Retry?", false);
        if (!retry) {
          break;
        }
        continue;
      }

      const probeResult = await probeCredential(adapter.name, outcome.probeUpdates, deps.fetch);
      const redactContext = { ...workingConfig, ...outcome.probeUpdates };

      if (probeResult.ok) {
        const savedKeys = Object.keys(outcome.saveUpdates);
        if (savedKeys.length > 0) {
          deps.saveEnv(outcome.saveUpdates);
          Object.assign(workingConfig, outcome.saveUpdates);
          deps.io.writeOut(`Saved ${savedKeys.join(", ")} to ${deps.envFilePath}\n`);
        } else {
          deps.io.writeOut(`${adapter.displayName} (${adapter.name}) is reachable and ready.\n`);
        }
        if (probeResult.detail) {
          deps.io.writeOut(`${redact(probeResult.detail, redactContext)}\n`);
        }
        break;
      }

      const reason = probeResult.detail ? `: ${redact(probeResult.detail, redactContext)}` : "";
      deps.io.writeOut(`${adapter.displayName} verification failed${reason}\n`);
      const retry = await deps.io.confirm("Retry?", false);
      if (!retry) {
        break;
      }
    }
  }

  const allAdapters = deps.registry.list();
  let readyCount = 0;
  for (const adapter of allAdapters) {
    const readiness = await checkReadiness(adapter, workingProbe);
    if (readiness.ready) {
      readyCount += 1;
    }
  }

  deps.io.writeOut(`\nReady sources: ${readyCount}/${allAdapters.length}\n`);
  deps.io.writeOut('Try: panseek "your topic"\n');
  return 0;
}
