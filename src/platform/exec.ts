import { type ExecFileException, execFile } from "node:child_process";
import type { SearchContext } from "../core/types.js";

const MAX_BUFFER_BYTES = 10 * 1024 * 1024;

export function makeExec(defaultTimeoutMs?: number): NonNullable<SearchContext["exec"]> {
  return (cmd, args, opts) =>
    new Promise((resolve, reject) => {
      execFile(
        cmd,
        args,
        {
          encoding: "utf8",
          windowsHide: true,
          maxBuffer: MAX_BUFFER_BYTES,
          timeout: opts?.timeoutMs ?? defaultTimeoutMs,
          signal: opts?.signal,
        },
        (err, stdout, stderr) => {
          if (!err) {
            resolve({
              stdout: String(stdout ?? ""),
              stderr: String(stderr ?? ""),
              code: 0,
            });
            return;
          }

          if (opts?.signal?.aborted) {
            reject(new Error(`Command "${cmd}" aborted`, { cause: err }));
            return;
          }

          const execErr = err as ExecFileException;
          if (execErr.killed || execErr.signal) {
            reject(new Error(`Command "${cmd}" terminated (${execErr.signal ?? "killed"})`, { cause: err }));
            return;
          }

          if (typeof execErr.code === "number") {
            resolve({
              stdout: String(stdout ?? ""),
              stderr: String(stderr ?? ""),
              code: execErr.code,
            });
            return;
          }

          reject(err);
        },
      );
    });
}
