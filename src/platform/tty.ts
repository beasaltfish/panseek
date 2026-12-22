import { createInterface } from "node:readline";
import type { WizardIO } from "../core/wizard.js";

export interface NodeWizardIOOptions {
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  stderr?: NodeJS.WriteStream;
}

export function makeNodeWizardIO(opts?: NodeWizardIOOptions): WizardIO {
  const stdin = opts?.stdin ?? process.stdin;
  const stdout = opts?.stdout ?? process.stdout;
  const stderr = opts?.stderr ?? process.stderr;
  const isTTY = Boolean(stdin.isTTY && stdout.isTTY);

  const prompt = (question: string): Promise<string> =>
    new Promise((resolve) => {
      const rl = createInterface({ input: stdin, output: stdout });
      rl.question(question, (answer) => {
        rl.close();
        resolve(answer);
      });
    });

  const promptSecret = (question: string): Promise<string> => {
    if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
      return new Promise((resolve) => {
        const rl = createInterface({ input: stdin, output: stdout, terminal: false });
        stdout.write(question);
        rl.question("", (answer) => {
          stdout.write("\n");
          rl.close();
          resolve(answer);
        });
      });
    }

    return new Promise((resolve, reject) => {
      stdout.write(question);
      const wasRaw = Boolean(stdin.isRaw);
      const chars: string[] = [];
      let settled = false;

      const cleanup = () => {
        stdin.off("data", onData);
        try {
          stdin.setRawMode(wasRaw);
        } catch {
          // Ignore errors if stream closed before raw mode could be restored.
        }
        stdin.pause();
      };

      const finish = (value: string) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        stdout.write("\n");
        resolve(value);
      };

      const onData = (chunk: Buffer | string) => {
        const str = typeof chunk === "string" ? chunk : chunk.toString("utf8");
        if (str.startsWith("\u001b") && str.length > 1) {
          return;
        }
        for (const ch of str) {
          if (ch === "\r" || ch === "\n") {
            finish(chars.join(""));
            return;
          }
          if (ch === "\u0003") {
            if (!settled) {
              settled = true;
              cleanup();
              stdout.write("\n");
              reject(new Error("Aborted by user"));
            }
            return;
          }
          if (ch === "\u0004") {
            if (chars.length === 0) {
              finish("");
              return;
            }
            continue;
          }
          if (ch === "\u007f" || ch === "\b") {
            if (chars.length > 0) {
              chars.pop();
              stdout.write("\b \b");
            }
            continue;
          }
          const code = ch.charCodeAt(0);
          if (code >= 32) {
            chars.push(ch);
            stdout.write("*");
          }
        }
      };

      try {
        stdin.setRawMode(true);
        stdin.resume();
        stdin.on("data", onData);
      } catch (err) {
        cleanup();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  const confirm = async (question: string, defaultYes = false): Promise<boolean> => {
    const suffix = defaultYes ? " [Y/n] " : " [y/N] ";
    const answer = (await prompt(`${question}${suffix}`)).trim().toLowerCase();
    if (answer === "") {
      return defaultYes;
    }
    if (answer === "y" || answer === "yes") {
      return true;
    }
    if (answer === "n" || answer === "no") {
      return false;
    }
    return defaultYes;
  };

  return {
    isTTY,
    prompt,
    promptSecret,
    confirm,
    writeOut: (msg) => {
      stdout.write(msg);
    },
    writeErr: (msg) => {
      stderr.write(msg);
    },
  };
}
