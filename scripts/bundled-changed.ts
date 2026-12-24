#!/usr/bin/env node
/**
 * Says whether the code inside the published web UI changed between two lockfiles.
 *
 * The UI build (ui/ to dist/ui/dist) bundles a few devDependencies and everything they pull in,
 * so a new version of any of them only reaches users with a new publish. Tooling (biome,
 * typescript, vite, vitest, playwright, @types/*) never ships and is ignored here.
 *
 * usage: node scripts/bundled-changed.ts <git-ref>
 *   compares package-lock.json at <git-ref> with the working tree; prints one line per change
 *   and exits 0 when something changed, 1 when nothing did, 2 on a usage or parse error.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Packages ui/src imports at runtime. Keep in step with renovate.json's "bundled UI deps". */
export const BUNDLED = [
  "@fontsource-variable/geist",
  "@fontsource-variable/geist-mono",
  "@fontsource-variable/newsreader",
  "class-variance-authority",
  "cn",
  "dompurify",
  "lucide-react",
  "marked",
  "mermaid",
  "prismjs",
  "radix-ui",
  "react",
  "react-dom",
  "tailwindcss",
  "tw-animate-css",
];

/** What an installed folder holds: an alias puts a package under another one's folder name. */
export type Copy = { name: string; version: string; resolved: string; integrity: string };
type Entry = Copy & { deps: string[] };
type Lock = Map<string, Entry>;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The name of the folder an entry is installed in. */
const folderName = (path: string) =>
  path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);

/** Reads the `packages` table of a package-lock.json (lockfileVersion 2 or 3). */
export function parseLock(text: string): Lock {
  const root: unknown = JSON.parse(text);
  const packages = isRecord(root) ? root["packages"] : undefined;
  if (!isRecord(packages)) throw new Error("package-lock.json has no packages table");
  const lock: Lock = new Map();
  for (const [path, entry] of Object.entries(packages)) {
    if (path === "" || !isRecord(entry)) continue;
    const text = (key: string, fallback: string) => {
      const value = entry[key];
      return typeof value === "string" ? value : fallback;
    };
    const deps: string[] = [];
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      const table = entry[field];
      if (isRecord(table)) deps.push(...Object.keys(table));
    }
    lock.set(path, {
      name: text("name", folderName(path)),
      version: text("version", "?"),
      resolved: text("resolved", ""),
      integrity: text("integrity", ""),
      deps,
    });
  }
  return lock;
}

/** Finds `dep` the way node does: nearest node_modules above `from`, up to the top level. */
function resolveDep(lock: Lock, from: string, dep: string): string | undefined {
  let base = from;
  for (;;) {
    const candidate = `${base ? `${base}/` : ""}node_modules/${dep}`;
    if (lock.has(candidate)) return candidate;
    const cut = base.lastIndexOf("/node_modules/");
    if (cut >= 0) base = base.slice(0, cut);
    else if (base.startsWith("node_modules/")) base = "";
    else return undefined;
  }
}

/** Every installed copy reachable from the bundled packages, by its path. */
export function bundledVersions(lock: Lock, roots: readonly string[] = BUNDLED): Map<string, Copy> {
  const seen = new Map<string, Copy>();
  const queue: string[] = [];
  for (const name of roots) {
    const path = resolveDep(lock, "", name);
    if (path) queue.push(path);
  }
  while (queue.length > 0) {
    const path = queue.pop();
    const entry = path === undefined ? undefined : lock.get(path);
    if (path === undefined || entry === undefined || seen.has(path)) continue;
    const { deps: _, ...copy } = entry;
    seen.set(path, copy);
    for (const dep of entry.deps) {
      const next = resolveDep(lock, path, dep);
      if (next) queue.push(next);
    }
  }
  return seen;
}

/** One line per bundled copy that was added, removed or moved between the two lockfiles. */
export function bundledChanges(
  before: string,
  after: string,
  roots: readonly string[] = BUNDLED,
): string[] {
  const a = bundledVersions(parseLock(before), roots);
  const b = bundledVersions(parseLock(after), roots);
  const what = (path: string, { name, version }: Copy) =>
    name === folderName(path) ? version : `${name}@${version}`;
  const lines: string[] = [];
  for (const [path, copy] of b) {
    const old = a.get(path);
    const now = what(path, copy);
    const was = old === undefined ? "(new)" : what(path, old);
    if (was !== now) lines.push(`${folderName(path)} ${was} -> ${now}`);
    else if (old?.resolved !== copy.resolved || old.integrity !== copy.integrity) {
      lines.push(`${folderName(path)} ${was} -> ${now} (another tarball)`);
    }
  }
  for (const [path, copy] of a) {
    if (!b.has(path)) lines.push(`${folderName(path)} ${what(path, copy)} -> (removed)`);
  }
  return lines.sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const ref = process.argv[2];
  if (!ref) {
    console.error("usage: node scripts/bundled-changed.ts <git-ref>");
    process.exit(2);
  }
  try {
    const before = execFileSync("git", ["show", `${ref}:package-lock.json`], {
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    const after = readFileSync("package-lock.json", "utf8");
    const lines = bundledChanges(before, after);
    for (const line of lines) process.stdout.write(`${line}\n`);
    process.exit(lines.length > 0 ? 0 : 1);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
