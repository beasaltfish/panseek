import { describe, expect, it } from "vitest";
import { mergeConfig, parseAppConfig, redact } from "../../src/core/config.js";

describe("mergeConfig", () => {
  it("later layers override earlier defined values; undefined does not erase", () => {
    const out = mergeConfig([
      { name: "file", values: { A: "1", B: "file" } },
      { name: "env", values: { B: "env", C: undefined } },
    ]);
    expect(out).toEqual({ A: "1", B: "env" });
  });
});

describe("parseAppConfig", () => {
  it("validates structured non-secret config.json fields", () => {
    expect(
      parseAppConfig({
        defaultSources: ["web", "hn"],
        timeouts: { default: 30, youtube: 120 },
        plugins: ["./a.js"],
        webBackend: "brave",
      }),
    ).toEqual({
      defaultSources: ["web", "hn"],
      timeouts: { default: 30, youtube: 120 },
      plugins: ["./a.js"],
      webBackend: "brave",
    });
    expect(parseAppConfig({})).toEqual({});
    expect(() => parseAppConfig({ defaultSources: "web" })).toThrow();
    expect(() => parseAppConfig({ timeouts: { default: -1 } })).toThrow();
  });
});

describe("redact", () => {
  it("replaces secret-looking values including CT0 and Bearer patterns, leaving ordinary values", () => {
    const cfg = {
      X_BEARER_TOKEN: "secret-token-123",
      CT0: "ct0-csrf-cookie-val",
      BSKY_APP_PASSWORD: "abcd-efgh-ijkl-mnop",
      BRAVE_API_KEY: "k".repeat(12),
      PANSEEK_SEARXNG_URL: "http://localhost:8080",
    };
    const text = redact(
      "auth failed for secret-token-123 / ct0-csrf-cookie-val / Bearer raw-inline-tok on http://localhost:8080",
      cfg,
    );
    expect(text).not.toContain("secret-token-123");
    expect(text).not.toContain("ct0-csrf-cookie-val");
    expect(text).not.toContain("raw-inline-tok");
    expect(text).toContain("http://localhost:8080");
  });
});
