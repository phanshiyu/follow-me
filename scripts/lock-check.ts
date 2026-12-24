#!/usr/bin/env node
/**
 * Says whether every package in package-lock.json comes from the npm registry, from the address its
 * own name and version give, with a sha512 hash (SECURITY.md, "Against a bad release upstream").
 * It runs before `npm ci`, so it needs nothing but node.
 *
 * usage: node scripts/lock-check.ts [<package-lock.json>]
 *   Reads the package.json beside the lock file, the one place that may declare an alias.
 *   Exits 0 when they all do, 1 with one line for each entry that does not, 2 when it cannot read
 *   the file.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REGISTRY = "https://registry.npmjs.org/";
const DEPENDENCY_TABLES = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];
// Strict, so that nothing in the address built from them is read as anything else: no "..", "%",
// "\\", "?" or "#".
export const NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i;
export const VERSION =
  /^\d+\.\d+\.\d+(?:-[0-9a-z-]+(?:\.[0-9a-z-]+)*)?(?:\+[0-9a-z-]+(?:\.[0-9a-z-]+)*)?$/i;

type Fields = Record<string, unknown>;

const isRecord = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The `"alias": "npm:name@range"` entries of package.json, as "alias=name". */
function declaredAliases(manifest: Fields): Set<string> {
  const aliases = new Set<string>();
  for (const field of DEPENDENCY_TABLES) {
    const table = manifest[field];
    if (!isRecord(table)) continue;
    for (const [alias, spec] of Object.entries(table)) {
      const target = typeof spec === "string" ? /^npm:((?:@[^@]+|[^@]+))@/.exec(spec)?.[1] : "";
      if (target) aliases.add(`${alias}=${target}`);
    }
  }
  return aliases;
}

/** Whether a package above this one says it ships it inside its own tarball. */
function bundledAbove(packages: Fields, path: string, name: string): boolean {
  for (let at = path.lastIndexOf("/node_modules/"); at > 0; ) {
    const above = path.slice(0, at);
    const entry = packages[above];
    if (isRecord(entry)) {
      const bundles = entry["bundleDependencies"] ?? entry["bundledDependencies"];
      if (Array.isArray(bundles) && bundles.includes(name)) return true;
    }
    at = above.lastIndexOf("/node_modules/");
  }
  return false;
}

/** The names along "node_modules/a/node_modules/@b/c", or null when the path is anything else. */
function namesAlong(path: string): string[] | null {
  if (!path.startsWith("node_modules/")) return null;
  const names = path.slice("node_modules/".length).split("/node_modules/");
  return names.every((name) => NAME.test(name)) ? names : null;
}

function problemOf(
  packages: Fields,
  aliases: ReadonlySet<string>,
  path: string,
  entry: unknown,
): string | null {
  const installed = namesAlong(path)?.at(-1);
  if (!isRecord(entry) || installed === undefined) return "not a registry package";
  if (entry["link"] === true) return "a link, not a registry package";
  const { inBundle, resolved, integrity, version } = entry;
  if (inBundle === true) {
    // The hash of the package that bundles it covers its files.
    return resolved === undefined && bundledAbove(packages, path, installed)
      ? null
      : "marked as bundled, but not inside a package that bundles it";
  }
  const name = typeof entry["name"] === "string" ? entry["name"] : installed;
  // package.json's alias names the top-level copy, not one another package has for itself.
  const asked = path === `node_modules/${installed}` && aliases.has(`${installed}=${name}`);
  if (name !== installed && !asked) return `holds ${name}, and package.json asks for no such alias`;
  if (!NAME.test(name) || typeof version !== "string" || !VERSION.test(version)) {
    return `${name} ${String(version)} is not a package name and version`;
  }
  const file = `${name.slice(name.lastIndexOf("/") + 1)}-${version}.tgz`;
  // Normalised as npm's fetch normalises it, so what is compared is what would be asked for.
  const expected = new URL(`${name}/-/${file}`, REGISTRY).href;
  if (resolved !== expected) return `resolves to ${String(resolved)}, not ${expected}`;
  if (typeof integrity !== "string" || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(integrity)) {
    return "has no sha512 integrity hash";
  }
  return null;
}

/** One line per entry of the lock file that is not a hashed package from the npm registry. */
export function lockProblems(lock: string, manifest: string): string[] {
  const root: unknown = JSON.parse(lock);
  const packages = isRecord(root) ? root["packages"] : undefined;
  if (!isRecord(packages)) throw new Error("package-lock.json has no packages table");
  const declared: unknown = JSON.parse(manifest);
  if (!isRecord(declared)) throw new Error("package.json is not an object");
  const aliases = declaredAliases(declared);
  return Object.entries(packages).flatMap(([path, entry]) => {
    const problem = path === "" ? null : problemOf(packages, aliases, path, entry);
    return problem === null ? [] : [`${path}: ${problem}`];
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const path = process.argv[2] ?? "package-lock.json";
    const problems = lockProblems(
      readFileSync(path, "utf8"),
      readFileSync(join(dirname(path), "package.json"), "utf8"),
    );
    for (const problem of problems) process.stdout.write(`${problem}\n`);
    process.exitCode = problems.length > 0 ? 1 : 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
