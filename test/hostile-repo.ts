/**
 * Repositories as a hostile branch would leave them, and the real CLI to run in them. The CLI
 * gets its own HOME and FOLLOW_ME_HOME, so nothing of the user's is read or written.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("../bin/follow-me.ts", import.meta.url));

export function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  }).trim();
}

export function put(dir: string, path: string, content: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
}

export function link(dir: string, path: string, target: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  symlinkSync(target, join(dir, path));
}

export function commit(dir: string, message: string): string {
  git(dir, "add", "-A", "-f");
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

/** A folder that is removed when the test ends, with links on the way to it resolved. */
export function scratch(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "follow-me-hostile-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A repo on `feature`, one commit ahead of `main`. */
export function repo(t: TestContext): string {
  const dir = scratch(t);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "commit.gpgsign", "false");
  put(dir, "app.js", "export const a = 1;\n");
  commit(dir, "base");
  git(dir, "checkout", "-q", "-b", "feature");
  put(dir, "app.js", "export const a = 2;\n");
  commit(dir, "work");
  return dir;
}

export function cli(t: TestContext) {
  const home = scratch(t);
  const env = {
    ...process.env,
    HOME: home,
    FOLLOW_ME_HOME: join(home, "state"),
    FOLLOW_ME_IDLE_MS: "200",
  };
  return (dir: string, ...args: string[]) => {
    const r = spawnSync(BIN, args, { cwd: dir, encoding: "utf8", env });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
}

/** Every file below `dir` with its contents, to show that nothing there changed. */
export function snapshot(dir: string): Record<string, string> {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) =>
    e.isFile(),
  );
  return Object.fromEntries(
    files.map((e) => {
      const path = join(e.parentPath, e.name);
      return [path.slice(dir.length + 1), readFileSync(path, "utf8")];
    }),
  );
}
