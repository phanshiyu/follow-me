// Where the code an agent's words point at sits on this page: which rows of which commit show it,
// or why none do. Pure.

import { asLossyText, asText } from "./bytes.ts";
import { type LineNumber, ownersOf, rowsOf } from "./rows.ts";
import type { CodeRef, ProjectedCommit, Unit, UnitId } from "./wire.ts";

/** One hunk row a ref covers, in the commit that shows it. */
export type RefTarget = { readonly commit: number; readonly unit: UnitId; readonly row: number };

/**
 * "on": the page shows the lines; commit is where the whole range reads, and the jump lands on
 * its first target there. "off": the branch leaves the lines alone, so only the quote shows them.
 * "stale": the tip moved since the agent wrote it, or a save changed what its lines say.
 */
export type PlacedRef =
  | {
      readonly kind: "on";
      readonly ref: CodeRef;
      readonly commit: number;
      readonly targets: readonly RefTarget[];
    }
  | { readonly kind: "off"; readonly ref: CodeRef }
  | { readonly kind: "stale"; readonly ref: CodeRef };

const GRAMMAR = /^(.+):(\d+)(?:-(\d+))?(?:@(\d+|base))?$/;

function keyOf(path: string, start: number, end: number, at: CodeRef["at"]): string {
  return `${path}:${start}-${end}@${at ?? "tip"}`;
}

/** The number of the ref an inline code span writes, or null when it writes none of them. */
export function refNumberOf(text: string, refs: readonly CodeRef[]): number | null {
  const m = GRAMMAR.exec(text);
  const [, path, startRaw, endRaw, atRaw] = m ?? [];
  if (path === undefined || startRaw === undefined) return null;
  const start = Number(startRaw);
  const end = endRaw === undefined ? start : Number(endRaw);
  const at = atRaw === undefined ? null : atRaw === "base" ? "base" : Number(atRaw);
  const key = keyOf(path, start, end, at);
  // The agent typed text; a stored path is the bytes git prints.
  return refs.find((r) => keyOf(asText(r.path), r.start, r.end, r.at) === key)?.n ?? null;
}

const within = (n: number | null | undefined, span: CodeRef["lines"]) =>
  n !== null && n !== undefined && span !== null && n >= span.start && n <= span.end;

type Line = { readonly text: string; readonly tip: number | null };

/** Row text as a quote has it: without its line ending, and read as UTF-8 where it is bytes. */
function reads(text: string, quote: string): boolean {
  const line = text.replace(/\r?\n$/, "");
  // The quote was stored as text, by this server or by one before it.
  return asText(line) === quote || asLossyText(line) === quote;
}

/** Each hunk of a path as the commit a ref was written against reads it. */
function readings(
  ref: CodeRef,
  commits: readonly ProjectedCommit[],
  units: ReadonlyMap<UnitId, Unit>,
  owners: ReadonlyMap<UnitId, ReadonlyMap<number, number>>,
  numbers: ReadonlyMap<UnitId, readonly LineNumber[]>,
): Line[][] {
  const k = typeof ref.at === "number" ? ref.at - 1 : commits.length - 1;
  return [...units.values()].flatMap((unit) => {
    if (unit.kind !== "hunk" || unit.path !== ref.path) return [];
    const own = ownersOf(unit, owners);
    const at = numbers.get(unit.id) ?? [];
    const lines = unit.body.flatMap((line, row): Line[] => {
      const written = line.op === " " ? undefined : (own[line.change] ?? commits.length);
      const there = written === undefined || (line.op === "+" ? written <= k : written > k);
      return there ? [{ text: line.text, tip: at[row]?.new ?? null }] : [];
    });
    return [lines];
  });
}

/** The row names of each shown hunk, where the server gives them. */
type Names = ReadonlyMap<UnitId, readonly string[]>;

/** The ref where its named rows now are, "stale" when one is gone or reads otherwise, or null. */
function byName(
  ref: CodeRef,
  units: ReadonlyMap<UnitId, Unit>,
  numbers: ReadonlyMap<UnitId, readonly LineNumber[]>,
  names: Names,
): CodeRef | "stale" | null {
  const { rows } = ref;
  if (rows === undefined || names.size === 0) return null;
  const found = new Map<string, { text: string; tip: number | null }>();
  for (const unit of units.values()) {
    if (unit.kind !== "hunk" || unit.path !== ref.path) continue;
    const ids = names.get(unit.id) ?? [];
    unit.body.forEach((line, i) => {
      const id = ids[i];
      if (id === undefined || line.op === "-") return;
      found.set(id, { text: line.text, tip: numbers.get(unit.id)?.[i]?.new ?? null });
    });
  }
  const now = rows.map((id) => found.get(id));
  const first = now[0]?.tip;
  if (first === undefined || first === null) return "stale";
  const same = now.every((line, i) => {
    const words = ref.quote[i];
    return line !== undefined && (words === undefined || reads(line.text, words));
  });
  return same ? { ...ref, lines: { start: first, end: first + rows.length - 1 } } : "stale";
}

/**
 * The ref's tip lines where its quoted words now are: itself while they are where it says, moved
 * when they are found in one other place, "stale" when its lines read something else. Saves move
 * lines without moving the tip a ref was written on.
 */
function follow(
  ref: CodeRef,
  commits: readonly ProjectedCommit[],
  units: ReadonlyMap<UnitId, Unit>,
  owners: ReadonlyMap<UnitId, ReadonlyMap<number, number>>,
  numbers: ReadonlyMap<UnitId, readonly LineNumber[]>,
  names: Names,
): CodeRef | "stale" {
  const { lines: span, quote } = ref;
  if (span === null || quote.length === 0 || ref.at === "base") return ref;
  const read = readings(ref, commits, units, owners, numbers);
  // The server's names of the rows tell lines that read the same apart; the quote cannot.
  const known = byName(ref, units, numbers, names);
  if (known !== null) return known;
  const found = read.flatMap((hunk) =>
    hunk.flatMap((_, from) =>
      quote.every((words, i) => reads(hunk[from + i]?.text ?? "\0", words))
        ? [hunk.slice(from, from + quote.length).find((l) => l.tip !== null)?.tip ?? null]
        : [],
    ),
  );
  if (found.includes(span.start)) return ref;
  const [only] = found;
  if (found.length === 1 && only !== undefined && only !== null) {
    return { ...ref, lines: { start: only, end: only + (span.end - span.start) } };
  }
  // Nowhere to be seen is no news when the page does not hold the ref's lines at all.
  const held = read.some((hunk) => hunk.some((l) => l.tip !== null && within(l.tip, span)));
  return found.length > 0 || held ? "stale" : ref;
}

/** Where a ref's lines show on the page for this plan and tip. */
export function placeRef(
  ref: CodeRef,
  tip: string,
  commits: readonly ProjectedCommit[],
  units: ReadonlyMap<UnitId, Unit>,
  owners: ReadonlyMap<UnitId, ReadonlyMap<number, number>>,
  numbers: ReadonlyMap<UnitId, readonly LineNumber[]>,
  names: Names = new Map(),
): PlacedRef {
  if (ref.tip !== tip) return { kind: "stale", ref };
  const followed = follow(ref, commits, units, owners, numbers, names);
  if (followed === "stale") return { kind: "stale", ref };
  const found: { unit: UnitId; row: number; owner: number; shownIn: (c: number) => boolean }[] = [];
  for (const unit of units.values()) {
    if (unit.kind !== "hunk" || unit.path !== ref.path) continue;
    const at = numbers.get(unit.id) ?? [];
    const own = ownersOf(unit, owners);
    const first = commits.find((c) => c.refs.some((r) => r.unit === unit.id))?.index;
    const shownIn = (row: number) => (c: number) =>
      commits[c]?.refs.some((r) => r.unit === unit.id) === true &&
      rowsOf(unit.body, own, c).some((r) => r.kind === "line" && r.line === row);
    unit.body.forEach((line, row) => {
      const n = at[row];
      const hit =
        (line.op !== "-" && within(n?.new, followed.lines)) ||
        (line.op !== "+" && within(n?.old, followed.old));
      const owner = line.op === " " ? first : own[line.change];
      if (hit && owner !== undefined)
        found.push({ unit: unit.id, row, owner, shownIn: shownIn(row) });
    });
  }
  if (found.length === 0) return { kind: "off", ref };
  // Lines an earlier commit wrote read as context in a later one, so the last owner shows them all.
  const commit = Math.max(...found.map((f) => f.owner));
  const targets = found.map((f) => ({
    commit: f.shownIn(commit) ? commit : f.owner,
    unit: f.unit,
    row: f.row,
  }));
  return { kind: "on", ref, commit, targets };
}

/** The first row a jump to the ref lands on. */
export function landing(placed: PlacedRef): RefTarget | null {
  return placed.kind === "on"
    ? (placed.targets.find((t) => t.commit === placed.commit) ?? null)
    : null;
}

function lines(ref: CodeRef): string {
  return ref.end > ref.start ? `${ref.start}-${ref.end}` : `${ref.start}`;
}

/** "checkout.ts:42-48", the chip's words; the full path is its title. */
export function refLabel(ref: CodeRef): string {
  return `${asText(ref.path.split("/").at(-1) ?? ref.path)}:${lines(ref)}`;
}

/** "src/checkout.ts:42-48@5", as the agent wrote it. */
export function refPlace(ref: CodeRef): string {
  return `${asText(ref.path)}:${lines(ref)}${ref.at === null ? "" : `@${ref.at}`}`;
}

/**
 * What the chip says after the place: the commit that shows it when that is not the reply's own,
 * the tip it was written on when it went stale, nothing otherwise.
 */
export function refWhere(placed: PlacedRef, own: number | null): string | null {
  if (placed.kind === "stale") return `from ${placed.ref.tip.slice(0, 7)}`;
  if (placed.kind === "off" || placed.commit === own) return null;
  return `commit ${placed.commit + 1}`;
}
