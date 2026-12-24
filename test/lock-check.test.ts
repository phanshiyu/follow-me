import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { lockProblems } from "../scripts/lock-check.ts";

const HASH = `sha512-${"a".repeat(86)}==`;
const tarball = (name: string, version: string) =>
  `https://registry.npmjs.org/${name}/-/${name.slice(name.lastIndexOf("/") + 1)}-${version}.tgz`;
const good = { version: "1.0.0", resolved: tarball("leaf", "1.0.0"), integrity: HASH };

const problems = (packages: Record<string, object>, manifest: object = {}) =>
  lockProblems(
    JSON.stringify({ lockfileVersion: 3, packages: { "": {}, ...packages } }),
    JSON.stringify(manifest),
  );
const problemWith = (leaf: object) => problems({ "node_modules/leaf": leaf });

test("the real lock file passes", () => {
  const read = (path: string) => readFileSync(path, "utf8");
  assert.deepEqual(lockProblems(read("package-lock.json"), read("package.json")), []);
});

test("a registry package with its hash passes, scoped or nested", () => {
  assert.deepEqual(
    problems({
      "node_modules/leaf": good,
      "node_modules/app/node_modules/@scope/leaf": {
        ...good,
        resolved: tarball("@scope/leaf", "1.0.0"),
      },
    }),
    [],
  );
});

test("another source, another package's tarball or a missing hash fails", () => {
  const bad: object[] = [
    { ...good, resolved: good.resolved.replace("https:", "http:") },
    { ...good, resolved: "https://evil.example/leaf/-/leaf-1.0.0.tgz" },
    { ...good, resolved: tarball("other", "1.0.0") },
    { ...good, resolved: tarball("leaf", "1.0.1") },
    { ...good, resolved: "git+ssh://git@github.com/a/leaf.git#0123456" },
    { ...good, resolved: undefined },
    { ...good, integrity: undefined },
    { ...good, integrity: "sha1-2jmj7l5rSw0yVb/vlWAYkK/YBwk=" },
    // Everything else about it is right, so only the link can fail it.
    { ...good, link: true },
  ];
  for (const leaf of bad) assert.equal(problemWith(leaf).length, 1, JSON.stringify(leaf));
});

test("a path that is not under node_modules/ fails, however good the entry", () => {
  // The last two read as a plain name once the length of "node_modules/" is cut off their front.
  for (const path of ["packages/leaf", "../leaf", "vendor/stuff/leaf", "node_modules-x/leaf"]) {
    assert.equal(problems({ [path]: good }).length, 1, path);
  }
});

test("an entry may hold another package only when package.json asks for that alias", () => {
  const other = { ...good, name: "other", resolved: tarball("other", "1.0.0") };
  const declares = { ...good, resolved: tarball("app", "1.0.0") };
  const asks = { dependencies: { leaf: "npm:other@^1" } };
  assert.match(problemWith(other)[0] ?? "", /holds other/);
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const manifest = { [field]: { leaf: "npm:other@^1" } };
    assert.deepEqual(problems({ "node_modules/leaf": other }, manifest), [], field);
  }
  // A lock entry can claim to depend on anything, so what it declares counts for nothing.
  const app = { ...declares, ...asks };
  assert.match(
    problems({ "node_modules/app": app, "node_modules/leaf": other })[0] ?? "",
    /holds other/,
  );
  // Nor does package.json's alias reach the copy another package has for itself.
  assert.match(
    problems({ "node_modules/app/node_modules/leaf": other }, asks)[0] ?? "",
    /holds other/,
  );
});

test("a name, version or path that npm would read as another address fails", () => {
  // Each resolved URL matches what the lock says; fetched, ".." leads to another package.
  const away = "1.0.0/../../../evil/-/evil-1.0.0";
  const entry = (name: string, version: string) => ({
    version,
    resolved: tarball(name, version),
    integrity: HASH,
  });
  assert.equal(problemWith(entry("leaf", away)).length, 1);
  for (const name of ["leaf/../evil", "leaf/%2e%2e/evil", "..", "@scope/..", "leaf?x", "a\\b"]) {
    const path = `node_modules/${name}`;
    assert.equal(problems({ [path]: entry(name, "1.0.0") }).length, 1, name);
  }
  // A bad step on the way to a good name, which only the path itself shows.
  assert.equal(problems({ "node_modules/../node_modules/leaf": good }).length, 1);
  const named = { ...entry("leaf/../evil", "1.0.0"), name: "leaf/../evil" };
  assert.equal(problems({ "node_modules/leaf": named }).length, 1);
  for (const version of ["1.0", "1.0.0#x", "1.0.0?x", ""]) {
    assert.equal(problemWith(entry("leaf", version)).length, 1, version);
  }
  for (const version of ["1.0.0-rc.1", "1.0.0+build.5"]) {
    assert.deepEqual(problemWith(entry("leaf", version)), [], version);
  }
});

test("a bundled entry needs no hash only inside a package that names it as bundled", () => {
  const inside = { version: "1.0.0", inBundle: true };
  const app = (bundles: object) => ({ ...good, resolved: tarball("app", "1.0.0"), ...bundles });
  const holding = (bundles: object, leaf: object = inside) =>
    problems({ "node_modules/app": app(bundles), "node_modules/app/node_modules/leaf": leaf });
  assert.deepEqual(holding({ bundleDependencies: ["leaf"] }), []);
  assert.deepEqual(holding({ bundledDependencies: ["leaf"] }), []);
  assert.equal(problemWith(inside).length, 1);
  assert.equal(holding({ bundleDependencies: [] }).length, 1);
  assert.equal(holding({ bundleDependencies: ["other"] }).length, 1);
  // A bundled copy has no address of its own; one that does would be fetched unhashed.
  const fetched = { ...inside, resolved: tarball("leaf", "1.0.0") };
  assert.equal(holding({ bundleDependencies: ["leaf"] }, fetched).length, 1);
});
