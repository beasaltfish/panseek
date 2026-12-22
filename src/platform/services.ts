import type { ServiceRequirement } from "../core/types.js";

const DEFAULT_SERVICE_PROBE_TIMEOUT_MS = 1500;

function buildHealthUrl(
  service: ServiceRequirement,
  config: Record<string, string | undefined>,
): string | undefined {
  const override = service.envUrlVar ? config[service.envUrlVar]?.trim() : undefined;
  const rawBase = override || service.defaultUrl;
  let parsed: URL;
  try {
    parsed = new URL(rawBase);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }
  parsed.pathname = `${parsed.pathname.replace(/\/+$/, "")}/health`;
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

export function makeHasService(
  fetchImpl: typeof fetch = globalThis.fetch,
  timeoutMs = DEFAULT_SERVICE_PROBE_TIMEOUT_MS,
): (service: ServiceRequirement, config: Record<string, string | undefined>) => Promise<boolean> {
  return async (service, config) => {
    const url = buildHealthUrl(service, config);
    if (!url) {
      return false;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: "GET",
        signal: controller.signal,
      });
      await res.body?.cancel().catch(() => {});
      return res.status < 500;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
}
