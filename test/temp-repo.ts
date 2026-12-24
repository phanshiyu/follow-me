import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export type TempRepo = {
  readonly dir: string;
  git(...args: string[]): string;
  /** Writes files (null removes one) and commits everything. */
  commit(message: string, files: Readonly<Record<string, string | Uint8Array | null>>): void;
  write(path: string, content: string | Uint8Array): void;
  cleanup(): void;
};

/** An empty repo on main with one committer, for a test that shapes its own history. */
export function makeTempRepo(): TempRepo {
  const dir = mkdtempSync(join(tmpdir(), "follow-me-repo-"));
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  const write = (path: string, content: string | Uint8Array): void => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.email", "temp@example.com");
  git("config", "user.name", "temp");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  return {
    dir,
    git,
    write,
    commit: (message, files) => {
      for (const [path, content] of Object.entries(files)) {
        if (content === null) rmSync(join(dir, path));
        else write(path, content);
      }
      git("add", "--all");
      git("commit", "--quiet", "--allow-empty", "--message", message);
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
