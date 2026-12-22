import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseDotenv } from "dotenv";
import { afterEach, describe, expect, it } from "vitest";
import { upsertEnvFile } from "../../src/platform/env-file.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "panseek-env-file-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("upsertEnvFile", () => {
  it("creates parent dir (0700) and new .env file (0600)", () => {
    const base = makeTempDir();
    const envDir = join(base, "nested", "config");
    const envPath = join(envDir, ".env");

    upsertEnvFile(envPath, {
      BSKY_HANDLE: "alice.bsky.social",
      BRAVE_API_KEY: "abc123",
    });

    expect(statSync(envDir).mode & 0o777).toBe(0o700);
    expect(statSync(envPath).mode & 0o777).toBe(0o600);
    const parsed = parseDotenv(readFileSync(envPath, "utf8"));
    expect(parsed).toEqual({
      BSKY_HANDLE: "alice.bsky.social",
      BRAVE_API_KEY: "abc123",
    });
  });

  it("preserves comments, blank lines, and unrelated keys while updating existing keys in place", () => {
    const dir = makeTempDir();
    const envPath = join(dir, ".env");
    writeFileSync(
      envPath,
      [
        "# panseek secrets",
        "UNRELATED=keep-me",
        "",
        "export X_BEARER_TOKEN=old-token",
        "BSKY_HANDLE=old.bsky.social",
        "",
      ].join("\n"),
      "utf8",
    );

    upsertEnvFile(envPath, {
      X_BEARER_TOKEN: "new-token",
      BSKY_HANDLE: "new.bsky.social",
      EXA_API_KEY: "added-key",
    });

    const raw = readFileSync(envPath, "utf8");
    expect(raw).toContain("# panseek secrets\n");
    expect(raw).toContain("UNRELATED=keep-me\n");
    expect(raw).toContain("\n\nexport X_BEARER_TOKEN=new-token\n");
    expect(raw).toContain("BSKY_HANDLE=new.bsky.social\n");
    expect(raw).toContain("EXA_API_KEY=added-key\n");
    expect(statSync(envPath).mode & 0o777).toBe(0o600);
    expect(parseDotenv(raw)).toEqual({
      UNRELATED: "keep-me",
      X_BEARER_TOKEN: "new-token",
      BSKY_HANDLE: "new.bsky.social",
      EXA_API_KEY: "added-key",
    });
  });

  it("safely quotes values containing spaces, =, #, quotes, and newlines", () => {
    const dir = makeTempDir();
    const envPath = join(dir, ".env");
    const updates = {
      WITH_SPACES: "hello world",
      WITH_EQUALS: "a=b=c==",
      WITH_HASH: "abc # not a comment",
      WITH_QUOTES: 'say "hi" \\ bye',
      WITH_NEWLINE: "line1\nline2",
    };

    upsertEnvFile(envPath, updates);
    const raw = readFileSync(envPath, "utf8");
    expect(parseDotenv(raw)).toEqual(updates);
  });
});
