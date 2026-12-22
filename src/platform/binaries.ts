import { constants, accessSync, statSync } from "node:fs";
import { join } from "node:path";

const WIN_EXT_RE = /\.(exe|cmd|bat)$/i;

export function makeHasBinary(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): (name: string) => boolean {
  const rawPath = env.PATH ?? env.Path ?? "";
  const sep = platform === "win32" ? ";" : ":";
  const dirs = rawPath.split(sep).filter((dir) => dir.length > 0);

  return (name: string): boolean => {
    if (!name) {
      return false;
    }
    const candidates =
      platform === "win32" && !WIN_EXT_RE.test(name)
        ? [name, `${name}.exe`, `${name}.cmd`, `${name}.bat`]
        : [name];

    for (const dir of dirs) {
      for (const candidate of candidates) {
        const candidatePath = join(dir, candidate);
        try {
          if (!statSync(candidatePath).isFile()) {
            continue;
          }
          if (platform !== "win32") {
            accessSync(candidatePath, constants.X_OK);
          }
          return true;
        } catch {
          // ENOENT / EACCES / unreadable entry — continue scanning PATH.
        }
      }
    }
    return false;
  };
}
