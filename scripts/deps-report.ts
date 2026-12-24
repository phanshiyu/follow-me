#!/usr/bin/env node
/**
 * Says what a change does to the code users install: the libraries the web page bundles and all
 * they pull in (scripts/bundled-changed.ts). For each version that is new it asks the registry who
 * published it, and whether it carries provenance or an install script.
 *
 * usage: node scripts/deps-report.ts <base package-lock.json> [<head package-lock.json>]
 *   Prints markdown for the pull request, or nothing when the bundled libraries did not change.
 *   Exits 0 when nothing needs a person, 1 when a version brings a new install script or has lost
 *   its provenance, 2 when it cannot tell (an unreadable lock file, a registry error).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BUNDLED, bundledVersions, parseLock } from "./bundled-changed.ts";
import { NAME, VERSION } from "./lock-check.ts";

/** What the registry says about one published version. */
export type Release = {
  readonly publisher: string;
  readonly maintainers: readonly string[];
  /** A provenance attestation: the registry can tie the tarball to the build that made it. */
  readonly provenance: boolean;
  /** Published by trusted publishing rather than with a person's token. */
  readonly trusted: boolean;
  readonly installScript: boolean;
};
export type Lookup = (name: string, version: string) => Promise<Release>;

export type Report = {
  /** Empty when nothing changed. */
  readonly markdown: string;
  /** Why a person has to look before this merges. */
  readonly blocked: readonly string[];
};

type Fields = Record<string, unknown>;

const isRecord = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const nameOf = (v: unknown): string | null =>
  isRecord(v) && typeof v["name"] === "string" ? v["name"] : null;

/** Reads the registry's document for one version. */
export function releaseOf(doc: unknown, version: string): Release {
  if (!isRecord(doc) || doc["version"] !== version || !isRecord(doc["dist"])) {
    throw new Error(`the registry's answer is not version ${version}`);
  }
  const user = isRecord(doc["_npmUser"]) ? doc["_npmUser"] : {};
  const scripts = isRecord(doc["scripts"]) ? doc["scripts"] : {};
  const attestations = doc["dist"]["attestations"];
  const maintainers = Array.isArray(doc["maintainers"]) ? doc["maintainers"] : [];
  return {
    publisher: nameOf(user) ?? "unknown",
    maintainers: maintainers.flatMap((m) => nameOf(m) ?? []),
    provenance: isRecord(attestations) && isRecord(attestations["provenance"]),
    trusted: isRecord(user["trustedPublisher"]),
    // A package with a binding.gyp gets an install script from npm whether it names one or not.
    installScript:
      doc["gypfile"] === true ||
      doc["hasInstallScript"] === true ||
      ["preinstall", "install", "postinstall"].some((s) => s in scripts),
  };
}

/** One package as a lock file installs it: its copies may be many, under any folder names. */
type Installed = {
  /** Version to the addresses and hashes its copies have; a bundled copy has neither. */
  readonly versions: Map<string, Set<string>>;
  /** Folder names other than its own that hold it. */
  readonly aliases: Set<string>;
};

/** The bundled libraries by their real package name, however many copies the tree holds. */
function byName(lock: string, roots: readonly string[]): Map<string, Installed> {
  const found = new Map<string, Installed>();
  for (const [path, copy] of bundledVersions(parseLock(lock), roots)) {
    const folder = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    const installed = found.get(copy.name) ?? { versions: new Map(), aliases: new Set() };
    const sources = installed.versions.get(copy.version) ?? new Set<string>();
    if (copy.resolved !== "" || copy.integrity !== "") {
      sources.add(`${copy.resolved} ${copy.integrity}`);
    }
    installed.versions.set(copy.version, sources);
    if (folder !== copy.name) installed.aliases.add(folder);
    found.set(copy.name, installed);
  }
  return found;
}

const ABSENT: Installed = { versions: new Map(), aliases: new Set() };

/** Versions both have, where a new copy names an address or hash the old ones did not. */
function rewritten(old: Installed, now: Installed): string[] {
  return [...now.versions]
    .filter(([version, sources]) => {
      const had = old.versions.get(version);
      return had !== undefined && had.size > 0 && [...sources].some((s) => !had.has(s));
    })
    .map(([version]) => version);
}

function sameCopies(old: Installed, now: Installed): boolean {
  return (
    old.versions.size === now.versions.size &&
    [...now.versions.keys()].every((v) => old.versions.has(v)) &&
    rewritten(old, now).length === 0
  );
}

function compare(a: string, b: string): number {
  const parts = (v: string) => v.split(/[.+-]/, 3).map(Number);
  const [x, y] = [parts(a), parts(b)];
  return [0, 1, 2].map((i) => (x[i] ?? 0) - (y[i] ?? 0)).find((d) => d !== 0) ?? 0;
}

/** The version a new one takes over from: the closest below it, else the highest there was. */
function predecessor(old: ReadonlySet<string>, version: string): string | null {
  const sorted = [...old].sort(compare);
  return sorted.filter((v) => compare(v, version) <= 0).at(-1) ?? sorted.at(-1) ?? null;
}

/** Text from the registry or the lock file, unable to break out of its table cell or mention. */
const plainly = (text: string) => text.replace(/[`|\r\n]/g, "");
const code = (text: string) => `\`${plainly(text)}\``;
const list = (items: readonly string[]) => items.map(code).join(", ");

type Row = {
  readonly name: string;
  readonly change: string;
  readonly publisher: string;
  readonly notes: readonly string[];
  readonly blocked: readonly string[];
};

function changeOf(old: Installed, now: Installed, fresh: string[], gone: string[]): string {
  const shown = (versions: string[]) => plainly(versions.join(", "));
  if (old.versions.size === 0) return `added ${shown(fresh)}`;
  if (now.versions.size === 0) return `removed ${shown(gone)}`;
  if (fresh.length + gone.length === 0) return `${shown(rewritten(old, now))} (another tarball)`;
  return `${shown(gone) || "(kept)"} → ${shown(fresh) || "(one copy fewer)"}`;
}

async function rowOf(name: string, old: Installed, now: Installed, lookup: Lookup): Promise<Row> {
  const had = new Set(old.versions.keys());
  const fresh = [...now.versions.keys()].filter((v) => !had.has(v)).sort(compare);
  const gone = [...had].filter((v) => !now.versions.has(v)).sort(compare);
  const publishers = new Set<string>();
  const notes = new Set<string>();
  // The registry never replaces a published tarball, so this is the lock file's doing.
  const blocked = rewritten(old, now).map(
    (v) => `${code(name)} ${plainly(v)} has another address or hash than before`,
  );
  if (now.aliases.size > 0) notes.add(`installed as ${list([...now.aliases])}`);
  for (const version of fresh) {
    const release = await lookup(name, version);
    const from = predecessor(had, version);
    const before = from === null ? null : await lookup(name, from);
    publishers.add(release.publisher);
    const which = `${code(name)} ${version}`;
    if (release.installScript && before?.installScript !== true) {
      blocked.push(`${which} has a new install script`);
    }
    if (before?.provenance === true && !release.provenance) {
      blocked.push(`${which} has no provenance, which ${from} had`);
    }
    if (before === null) {
      notes.add(`new package, maintained by ${list(release.maintainers)}`);
      if (!release.provenance) notes.add("no provenance");
      continue;
    }
    const joined = release.maintainers.filter((m) => !before.maintainers.includes(m));
    if (joined.length > 0) notes.add(`new maintainers ${list(joined)}`);
    if (release.publisher !== before.publisher) {
      notes.add(`${from} was published by ${code(before.publisher)}`);
    }
    if (before.trusted && !release.trusted) notes.add("no longer uses trusted publishing");
  }
  return {
    name,
    change: changeOf(old, now, fresh, gone),
    publisher: list([...publishers]),
    notes: [...notes],
    blocked,
  };
}

export async function report(
  before: string,
  after: string,
  lookup: Lookup,
  roots: readonly string[] = BUNDLED,
): Promise<Report> {
  const a = byName(before, roots);
  const b = byName(after, roots);
  const changed = [...new Set([...a.keys(), ...b.keys()])]
    .sort()
    .filter((name) => !sameCopies(a.get(name) ?? ABSENT, b.get(name) ?? ABSENT));
  if (changed.length === 0) return { markdown: "", blocked: [] };
  const rows: Row[] = [];
  // A few at a time: a large update would otherwise open hundreds of requests at once.
  for (let at = 0; at < changed.length; at += 6) {
    rows.push(
      ...(await Promise.all(
        changed
          .slice(at, at + 6)
          .map((name) => rowOf(name, a.get(name) ?? ABSENT, b.get(name) ?? ABSENT, lookup)),
      )),
    );
  }
  const blocked = rows.flatMap((r) => r.blocked);
  const lines = [
    "### Changes to what users install",
    "",
    "The libraries the review page bundles, and what they pull in.",
    "",
    "| Package | Change | Published by | Worth a look |",
    "|---|---|---|---|",
    ...rows.map(
      (r) => `| ${code(r.name)} | ${r.change} | ${r.publisher} | ${r.notes.join("; ")} |`,
    ),
    "",
    ...(blocked.length === 0
      ? ["No new install script, and no lost provenance."]
      : ["**Needs a person before it merges:**", "", ...blocked.map((b) => `- ${b}`)]),
  ];
  return { markdown: `${lines.join("\n")}\n`, blocked };
}

/** The registry's address for one version's document, from a plain name and version only. */
export function documentUrl(name: string, version: string): string {
  if (!NAME.test(name) || !VERSION.test(version)) {
    throw new Error(`not a package version: ${name}@${version}`);
  }
  return `https://registry.npmjs.org/${name}/${version}`;
}

/** The registry's own answer, tried three times; anything else is an error, not a pass. */
const fromRegistry: Lookup = async (name, version) => {
  const url = documentUrl(name, version);
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`the registry answered ${res.status}`);
      return releaseOf(await res.json(), version);
    } catch (error) {
      if (attempt === 3) throw new Error(`${name}@${version}: ${error}`);
    }
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [base, head = "package-lock.json"] = process.argv.slice(2);
  if (!base) {
    console.error("usage: node scripts/deps-report.ts <base package-lock.json> [<head lock>]");
    process.exit(2);
  }
  try {
    const { markdown, blocked } = await report(
      readFileSync(base, "utf8"),
      readFileSync(head, "utf8"),
      fromRegistry,
    );
    process.stdout.write(markdown);
    for (const reason of blocked) console.error(`::error::${reason.replaceAll("`", "")}`);
    process.exitCode = blocked.length > 0 ? 1 : 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
