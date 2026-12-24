import assert from "node:assert/strict";
import { test } from "node:test";
import {
  documentUrl,
  type Lookup,
  type Release,
  releaseOf,
  report,
} from "../scripts/deps-report.ts";

type Pkg = {
  version: string;
  dependencies?: Record<string, string>;
  name?: string;
  resolved?: string;
  integrity?: string;
};
const lockOf = (packages: Record<string, Pkg>) =>
  JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "x" }, ...packages } });
const app = (version: string, leaf = "1.0.0"): Record<string, Pkg> => ({
  "node_modules/app": { version, dependencies: { leaf: "^1" } },
  "node_modules/leaf": { version: leaf },
  "node_modules/tool": { version },
});

const plain: Release = {
  publisher: "ana",
  maintainers: ["ana"],
  provenance: true,
  trusted: true,
  installScript: false,
};
/** A registry that knows what differs from `plain` for the versions named. */
const registry =
  (versions: Record<string, Partial<Release>> = {}): Lookup =>
  async (name, version) => ({ ...plain, ...versions[`${name}@${version}`] });

const run = (before: Record<string, Pkg>, after: Record<string, Pkg>, lookup = registry()) =>
  report(lockOf(before), lockOf(after), lookup, ["app"]);

test("tooling alone changes nothing users install", async () => {
  const after = { ...app("1.0.0"), "node_modules/tool": { version: "2.0.0" } };
  assert.deepEqual(await run(app("1.0.0"), after), { markdown: "", blocked: [] });
});

test("an update lists bundled and transitive packages, added and removed ones too", async () => {
  const after = {
    "node_modules/app": { version: "1.1.0", dependencies: { other: "^1" } },
    "node_modules/other": { version: "3.0.0" },
  };
  const { markdown, blocked } = await run(app("1.0.0"), after);
  assert.deepEqual(blocked, []);
  assert.match(markdown, /\| `app` \| 1\.0\.0 → 1\.1\.0 \| `ana` \| {2}\|/);
  assert.match(markdown, /\| `leaf` \| removed 1\.0\.0 \|/);
  assert.match(
    markdown,
    /\| `other` \| added 3\.0\.0 \| `ana` \| new package, maintained by `ana` \|/,
  );
  assert.match(markdown, /No new install script, and no lost provenance\./);
});

test("a new install script stops the change, from an update or a new package", async () => {
  const update = await run(
    app("1.0.0"),
    app("1.0.0", "1.0.1"),
    registry({ "leaf@1.0.1": { installScript: true } }),
  );
  assert.deepEqual(update.blocked, ["`leaf` 1.0.1 has a new install script"]);
  assert.match(update.markdown, /Needs a person before it merges/);
  const added = await run(
    { "node_modules/app": { version: "1.0.0" } },
    app("1.0.0"),
    registry({ "leaf@1.0.0": { installScript: true } }),
  );
  assert.deepEqual(added.blocked, ["`leaf` 1.0.0 has a new install script"]);
  // One it already had is not new.
  const kept = await run(
    app("1.0.0"),
    app("1.0.0", "1.0.1"),
    registry({ "leaf@1.0.0": { installScript: true }, "leaf@1.0.1": { installScript: true } }),
  );
  assert.deepEqual(kept.blocked, []);
});

test("lost provenance stops the change, and a change of hands is shown", async () => {
  const { markdown, blocked } = await run(
    app("1.0.0"),
    app("1.0.0", "1.0.1"),
    registry({
      "leaf@1.0.1": {
        provenance: false,
        trusted: false,
        publisher: "mallory",
        maintainers: ["ana", "mallory"],
      },
    }),
  );
  assert.deepEqual(blocked, ["`leaf` 1.0.1 has no provenance, which 1.0.0 had"]);
  assert.match(markdown, /new maintainers `mallory`/);
  assert.match(markdown, /1\.0\.0 was published by `ana`/);
  assert.match(markdown, /no longer uses trusted publishing/);
});

const copy = { version: "1.0.0", resolved: "https://r/leaf.tgz", integrity: "sha512-a" };
const holding = (leaf: Pkg): Record<string, Pkg> => ({
  ...app("1.0.0"),
  "node_modules/leaf": leaf,
});

test("another tarball under the same version stops the change", async () => {
  for (const other of [
    { ...copy, resolved: "https://elsewhere/leaf.tgz" },
    { ...copy, integrity: "sha512-b" },
  ]) {
    const { markdown, blocked } = await run(holding(copy), holding(other));
    assert.deepEqual(blocked, ["`leaf` 1.0.0 has another address or hash than before"]);
    assert.match(markdown, /\| `leaf` \| 1\.0\.0 \(another tarball\) \|/);
  }
  assert.deepEqual(await run(holding(copy), holding(copy)), { markdown: "", blocked: [] });
});

test("a package installed under another name is looked up and listed as itself", async () => {
  const asked: string[] = [];
  const lookup: Lookup = async (name, version) => {
    asked.push(`${name}@${version}`);
    return plain;
  };
  const { markdown } = await run(holding(copy), holding({ ...copy, name: "other" }), lookup);
  assert.deepEqual(asked, ["other@1.0.0"]);
  assert.match(markdown, /\| `leaf` \| removed 1\.0\.0 \|/);
  assert.match(markdown, /\| `other` \| added 1\.0\.0 \|.*installed as `leaf`/);
});

test("names from the registry and the lock file cannot break out of their cell or mention", async () => {
  const hostile = "eve`|\r\n@everyone";
  const lookup = registry({
    "leaf@1.0.1": { publisher: hostile, maintainers: ["ana", hostile] },
  });
  const after = {
    ...app("1.0.0", "1.0.1"),
    "node_modules/app": { version: "1.0.0", dependencies: { leaf: "^1", x: "^1" } },
    "node_modules/x": { version: "1.0.0", name: hostile },
  };
  const { markdown } = await run(app("1.0.0"), after, lookup);
  assert.match(markdown, /\| `leaf` \| 1\.0\.0 → 1\.0\.1 \| `eve@everyone` \|/);
  assert.match(markdown, /new maintainers `eve@everyone`/);
  assert.match(markdown, /\| `eve@everyone` \| added 1\.0\.0 \|/);
  // Only the two header lines and one line per changed package start a row.
  assert.equal(markdown.split("\n").filter((line) => line.startsWith("|")).length, 4);
});

test("only a plain name and version are asked of the registry", () => {
  assert.equal(
    documentUrl("@scope/leaf", "1.0.0-rc.1"),
    "https://registry.npmjs.org/@scope/leaf/1.0.0-rc.1",
  );
  for (const [name, version] of [
    ["..", "1.0.0"],
    ["leaf/../../-/v1/search", "1.0.0"],
    ["leaf?x", "1.0.0"],
    ["leaf", ".."],
    ["leaf", "latest"],
    ["leaf", "1.0.0/../2.0.0"],
  ] as const) {
    assert.throws(() => documentUrl(name, version), /not a package version/, `${name} ${version}`);
  }
});

test("a registry that cannot answer fails the report rather than passing it", async () => {
  const down: Lookup = async () => {
    throw new Error("the registry answered 503");
  };
  await assert.rejects(run(app("1.0.0"), app("1.1.0"), down), /503/);
});

test("the registry's document is read for publisher, provenance and install scripts", () => {
  const doc = {
    version: "2.3.3",
    _npmUser: { name: "GitHub Actions", trustedPublisher: { id: "github" } },
    maintainers: [{ name: "a" }, { name: "b" }],
    dist: { attestations: { provenance: { predicateType: "https://slsa.dev/provenance/v1" } } },
    scripts: { install: "node-gyp rebuild", test: "node test.js" },
  };
  assert.deepEqual(releaseOf(doc, "2.3.3"), {
    publisher: "GitHub Actions",
    maintainers: ["a", "b"],
    provenance: true,
    trusted: true,
    installScript: true,
  });
  for (const script of ["preinstall", "install", "postinstall"]) {
    const one = { ...doc, scripts: { [script]: "x" } };
    assert.equal(releaseOf(one, "2.3.3").installScript, true, script);
  }
  const flagged = { ...doc, scripts: {}, hasInstallScript: true };
  assert.equal(releaseOf(flagged, "2.3.3").installScript, true);
  assert.equal(releaseOf({ ...doc, scripts: {}, gypfile: true }, "2.3.3").installScript, true);
  // A good document for another version.
  assert.throws(() => releaseOf({ ...doc, version: "2.3.4" }, "2.3.3"), /not version 2\.3\.3/);
  assert.equal(releaseOf({ ...doc, scripts: { test: "x" } }, "2.3.3").installScript, false);
  assert.throws(() => releaseOf({ error: "Not found" }, "2.3.3"), /not version 2\.3\.3/);
});
