/**
 * Loaded before every test file by `npm test`. The suite gets a HOME laid out like a user's, with
 * every harness installed, so nothing reaches the real one: follow-me writes its skill into each
 * harness it finds. A test that runs follow-me must give it a HOME of the test's own, and a write
 * to this one fails the run.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { HARNESSES } from "../src/harness.ts";

const home = mkdtempSync(join(tmpdir(), "follow-me-no-home-"));
for (const harness of HARNESSES) {
  for (const probe of harness.probes) mkdirSync(join(home, probe), { recursive: true });
}
process.env["HOME"] = home;
// Each of these would point follow-me, or a test, somewhere outside that HOME.
for (const name of ["XDG_STATE_HOME", "XDG_CONFIG_HOME", "FOLLOW_ME_HOME", "CLAUDECODE"]) {
  delete process.env[name];
}
// That HOME has no git config, and on Linux git then refuses to commit. The file sits beside the
// home, and reaches the CLI runs that have a HOME of their own.
const gitConfig = `${home}.gitconfig`;
writeFileSync(gitConfig, "[user]\n\tname = suite\n\temail = suite@example.com\n");
process.env["GIT_CONFIG_GLOBAL"] = gitConfig;

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

process.on("exit", () => {
  const written = filesUnder(home).map((path) => relative(home, path));
  rmSync(home, { recursive: true, force: true });
  rmSync(gitConfig, { force: true });
  if (written.length === 0) return;
  process.stderr.write(`a test wrote into a home it was not given: ${written.join(", ")}\n`);
  process.exitCode = 1;
});
