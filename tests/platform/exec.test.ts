import { describe, expect, it } from "vitest";
import { makeExec } from "../../src/platform/exec.js";

describe("makeExec", () => {
  it("passes arguments directly without shell interpretation", async () => {
    const exec = makeExec();
    const payload = "; echo INJECTED $(id) `uname`";
    const result = await exec(process.execPath, ["-e", "console.log(process.argv[1])", payload]);

    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`${payload}\n`);
    expect(result.stderr).toBe("");
  });

  it("resolves with non-zero exit code and captured stderr without throwing", async () => {
    const exec = makeExec();
    const result = await exec(process.execPath, ["-e", "console.error('oops'); process.exit(7)"]);

    expect(result).toEqual({
      stdout: "",
      stderr: "oops\n",
      code: 7,
    });
  });

  it("kills a slow child on timeoutMs and rejects cleanly", async () => {
    const exec = makeExec();
    const start = Date.now();
    await expect(
      exec(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], { timeoutMs: 50 }),
    ).rejects.toThrow();
    expect(Date.now() - start).toBeLessThan(2_000);
  });

  it("kills a slow child immediately when signal is aborted", async () => {
    const exec = makeExec();
    const controller = new AbortController();
    const start = Date.now();
    const promise = exec(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], {
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(new Error("stop now")), 40);

    await expect(promise).rejects.toThrow();
    expect(Date.now() - start).toBeLessThan(2_000);
  });
});
