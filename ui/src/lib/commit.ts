// What a commit section shows: title, body, the agent's note, and its units grouped by file. Pure.

import type { ProjectedCommit, Section, Unit, UnitId, UnitRef } from "./wire.ts";

export function titleOf(message: string): string {
  return message.split("\n")[0] ?? "";
}

export function bodyOf(message: string): string {
  return message.split("\n").slice(1).join("\n").trim();
}

const squash = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

/** The agent's note, unless it only repeats the message body. */
export function noteOf(commit: ProjectedCommit): string | null {
  const note = commit.narration?.trim() ?? "";
  if (note === "") return null;
  const body = bodyOf(commit.message);
  return body !== "" && squash(body) === squash(note) ? null : note;
}

export type FileGroup = {
  readonly path: string;
  readonly parts: readonly { readonly ref: UnitRef; readonly unit: Unit }[];
};

type Grouped = { readonly units: ReadonlyMap<UnitId, Unit>; readonly files: FileGroup[] };
const grouped = new WeakMap<ProjectedCommit, Grouped>();

/** The commit's units grouped by file, files in the order the commit first touches them. */
export function filesOf(commit: ProjectedCommit, units: ReadonlyMap<UnitId, Unit>): FileGroup[] {
  const known = grouped.get(commit);
  if (known?.units === units) return known.files;
  const files = groupByFile(commit, units);
  grouped.set(commit, { units, files });
  return files;
}

function groupByFile(commit: ProjectedCommit, units: ReadonlyMap<UnitId, Unit>): FileGroup[] {
  const groups = new Map<string, { ref: UnitRef; unit: Unit }[]>();
  for (const ref of commit.refs) {
    const unit = units.get(ref.unit);
    if (unit === undefined) continue;
    const parts = groups.get(unit.path) ?? [];
    parts.push({ ref, unit });
    groups.set(unit.path, parts);
  }
  return [...groups].map(([path, parts]) => ({
    path,
    parts: parts.sort((a, b) => oldStartOf(a.unit) - oldStartOf(b.unit)),
  }));
}

function oldStartOf(unit: Unit): number {
  return unit.kind === "hunk" ? unit.oldStart : -1;
}

const keys = new WeakMap<ProjectedCommit, string>();

/** A key that changes whenever the commit's units or line selections change. */
export function commitKey(commit: ProjectedCommit): string {
  if (commit.viewKey !== undefined) return commit.viewKey;
  const known = keys.get(commit);
  if (known !== undefined) return known;
  const key = JSON.stringify(commit.refs.map((r) => [r.unit, r.select]));
  keys.set(commit, key);
  return key;
}

const stable = new WeakMap<readonly ProjectedCommit[], readonly string[]>();

/**
 * Keys that stay with a commit while its code changes, so a new plan version patches its section
 * in place: its title, numbered when two commits share one.
 */
export function stableKeys(commits: readonly ProjectedCommit[]): readonly string[] {
  const known = stable.get(commits);
  if (known !== undefined) return known;
  const seen = new Map<string, number>();
  const keys = commits.map((commit) => {
    const title = titleOf(commit.planned ?? commit.message);
    const n = seen.get(title) ?? 0;
    seen.set(title, n + 1);
    return `${n}:${title}`;
  });
  stable.set(commits, keys);
  return keys;
}

/** "@@ -1,5 +1,7 @@" from the file numbers of a hunk's rows. */
export function hunkHeader(
  numbers: readonly { readonly old: number | null; readonly new: number | null }[],
): string {
  const olds = numbers.flatMap((n) => (n.old === null ? [] : [n.old]));
  const news = numbers.flatMap((n) => (n.new === null ? [] : [n.new]));
  const span = (ns: number[]) => `${ns[0] ?? 0},${ns.length}`;
  return `@@ -${span(olds)} +${span(news)} @@`;
}

const SECTIONS: Readonly<Record<Section, string>> = {
  story: "The story",
  steps: "The steps",
  details: "The details",
  wiring: "Wiring",
};

/** The commit's section; a plan written before sections has none. */
export function sectionOf(commit: ProjectedCommit): Section | null {
  return commit.section ?? null;
}

/** "The story", "The steps", "The details", "Wiring". */
export function sectionLabel(section: Section): string {
  return SECTIONS[section];
}
