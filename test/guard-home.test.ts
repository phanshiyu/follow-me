import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const GUARD = fileURLToPath(new URL("./guard-home.ts", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Runs one throwaway test file under the guard, as `npm test` runs each of the suite's. */
function guarded(body: string): { code: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), "follow-me-guarded-"));
  const file = join(dir, "guarded.test.mjs");
  writeFileSync(
    file,
    `import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
test("guarded", () => { ${body} });
`,
  );
  const env: Record<string, string | undefined> = { ...process.env };
  // Without this the nested runner reports to the outer one instead of exiting for itself.
  delete env["NODE_TEST_CONTEXT"];
  const r = spawnSync(process.execPath, ["--test", "--import", GUARD, file], {
    encoding: "utf8",
    env,
    timeout: 60_000,
  });
  rmSync(dir, { recursive: true, force: true });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test("the suite runs with a home of its own, never the user's", () => {
  assert.match(homedir(), /follow-me-no-home-/);
  assert.match(
    readFileSync(join(ROOT, "package.json"), "utf8"),
    /--import \.\/test\/guard-home\.ts/,
  );
});

test("git has a name to commit with, in any home a test makes", () => {
  const env = { ...process.env, HOME: tmpdir() };
  const email = execFileSync("git", ["config", "--global", "user.email"], {
    encoding: "utf8",
    env,
  });
  assert.equal(email, "suite@example.com\n");
});

test("a test that writes into the home it was not given fails the run", () => {
  const quiet = guarded("");
  assert.equal(quiet.code, 0, quiet.out);
  for (const path of [".claude/skills/follow-me/SKILL.md", ".gemini/skills/x", ".local/state/y"]) {
    const loud = guarded(
      `const at = join(homedir(), ${JSON.stringify(path)}); mkdirSync(join(at, ".."), { recursive: true }); writeFileSync(at, "");`,
    );
    assert.equal(loud.code, 1, loud.out);
    assert.match(loud.out, /wrote into a home it was not given/);
    assert.ok(loud.out.includes(path), loud.out);
  }
});

test("the home the guard makes is removed afterwards", () => {
  const out = guarded("console.log('HOME_IS=' + homedir());").out;
  const home = /HOME_IS=(\S+)/.exec(out)?.[1];
  assert.ok(home, out);
  assert.equal(existsSync(home), false);
});
