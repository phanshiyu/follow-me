/**
 * Which of the branch's commits still have code in the diff, and under which names. A commit's
 * files are followed through later renames, and its code is gone only where the diff no longer
 * has its path, or a later commit took exactly its lines back out. Lines rewritten in any other
 * way, as by a formatter, still count, so that no credit is dropped on a guess. Only a commit with
 * trailers can lose a credit, and reading hunks costs by the bytes compared, so hunks are asked
 * only where they could tell and only up to a ceiling; past it a commit counts as having code. Pure.
 */
import { trailersOf } from "./message-text.ts";
import type { Committed, Logged, Original, PatchHunk, RepoPath, Sha, Unit } from "./types.ts";

/**
 * The most git is asked to compare to tell which code was taken back out, in bytes of the files a
 * commit changes, before and after. A commit over the first, as one regenerating a lockfile or
 * data, is not read; nor is any once the second is spent. git compares about 100 MB a second when
 * files are rewritten whole, so reading stays well under a second.
 */
export const MOST_BYTES_A_COMMIT = 2_000_000;
export const MOST_BYTES_A_BRANCH = 48_000_000;
/** Line comparisons spent looking for a removed block inside a longer removal, past which none is. */
const MOST_COMPARED = 2_000_000;

/**
 * The commits whose hunks could show code taken back out: those with trailers, and those after them
 * that change a path they hold, within the ceilings. Without a trailer anywhere there is none.
 */
export function patchesWanted(commits: readonly Logged[]): Set<Sha> {
  const wanted = new Set<Sha>();
  const watched = new Set<RepoPath>();
  let spent = 0;
  for (const { commit, message, changed } of commits) {
    const bears = trailersOf(message).length > 0;
    let touches = false;
    for (const { path, was } of changed) {
      const from = was !== null && watched.has(was);
      touches ||= from || watched.has(path);
      if (bears || from) watched.add(path);
    }
    if (!bears && !touches) continue;
    const bytes = changed.reduce((sum, c) => sum + c.bytes, 0);
    if (bytes > MOST_BYTES_A_COMMIT || spent + bytes > MOST_BYTES_A_BRANCH) continue;
    spent += bytes;
    wanted.add(commit);
  }
  return wanted;
}

/** A hunk of a commit with trailers, and whether a later one reversed it. */
type Written = {
  readonly removed: readonly string[];
  readonly added: readonly string[];
  /** Which of `added` it is looked up by when it only added: the longest, so the rarest. */
  readonly anchor: number;
  undone: boolean;
};

/** One path's hunks, each found by its text rather than by going through them. */
type Place = {
  readonly owners: Map<number, number>;
  readonly byOwner: Map<number, Written[]>;
  /** By what it removed and added. */
  readonly reversible: Map<string, Written[]>;
  /** Those that only added, by their anchor line. */
  readonly pure: Map<string, Written[]>;
};

const emptyPlace = (): Place => ({
  owners: new Map(),
  byOwner: new Map(),
  reversible: new Map(),
  pure: new Map(),
});

function push<K, V>(map: Map<K, V[]>, key: K, ...values: readonly V[]): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [...values]);
  else for (const value of values) list.push(value);
}

const textKey = (removed: readonly string[], added: readonly string[]): string =>
  `${removed.join("\n")}\0${added.join("\n")}`;

export const unspaced = (line: string): string => line.replace(/\s+/g, "");

function record(place: Place, owner: number, { removed, added }: PatchHunk): void {
  const longest = added.reduce(
    (best, line, i) => (line.length > (added[best]?.length ?? -1) ? i : best),
    0,
  );
  const written = { removed, added, anchor: longest, undone: false };
  push(place.byOwner, owner, written);
  push(place.reversible, textKey(removed, added), written);
  if (removed.length === 0) push(place.pure, added[longest] ?? "", written);
}

/** Marks what `later` takes back out: the exact reverse of a hunk, or a block it only added. */
function undo(place: Place, later: PatchHunk, budget: { left: number }): void {
  const { removed, added } = later;
  const reverse = textKey(added, removed);
  for (const written of place.reversible.get(reverse) ?? []) written.undone = true;
  // Gone once marked, so no later hunk goes through them again.
  place.reversible.delete(reverse);
  if (added.length > 0) return;
  removed.forEach((line, at) => {
    const held = place.pure.get(line);
    if (held === undefined || budget.left <= 0) return;
    for (const written of held) {
      const from = at - written.anchor;
      budget.left -= 1;
      const within = written.added.every((added, i) => {
        budget.left -= 1;
        return removed[from + i] === added;
      });
      if (within) written.undone = true;
    }
    const still = held.filter((w) => !w.undone);
    if (still.length === 0) place.pure.delete(line);
    else if (still.length < held.length) place.pure.set(line, still);
  });
}

/** The change lines the diff holds for one path, spacing left out. */
type Net = { readonly added: Set<string>; readonly removed: Set<string> };

/** Whether the diff still shows what a hunk did; a brace or a blank line tells nothing. */
function shown(hunk: Written, net: Net): boolean {
  const [lines, held] =
    hunk.added.length > 0 ? [hunk.added, net.added] : [hunk.removed, net.removed];
  const telling = lines.filter((line) => line.length > 2);
  return telling.length > 0 && telling.every((line) => held.has(line));
}

/**
 * Each path of the diff, with its change lines, worked out only when a hunk was taken back out: a
 * diff can hold hundreds of thousands of them, and most never need looking at.
 */
function netOf(units: Iterable<Unit>): Map<RepoPath, () => Net> {
  const byPath = new Map<RepoPath, Unit[]>();
  for (const unit of units) push(byPath, unit.path, unit);
  return new Map(
    [...byPath].map(([path, own]) => {
      let net: Net | undefined;
      return [path, () => (net ??= linesOfUnits(own))];
    }),
  );
}

function linesOfUnits(units: readonly Unit[]): Net {
  const net: Net = { added: new Set(), removed: new Set() };
  for (const unit of units) {
    if (unit.kind !== "hunk") continue;
    for (const { op, text } of unit.body) {
      if (op === "+") net.added.add(unspaced(text));
      else if (op === "-") net.removed.add(unspaced(text));
    }
  }
  return net;
}

/** Moves what a renamed path held to its new name, the smaller side into the larger. */
function renamed(places: Map<RepoPath, Place>, was: RepoPath, path: RepoPath): void {
  const before = places.get(was);
  if (before === undefined) return;
  places.delete(was);
  const after = places.get(path);
  if (after === undefined) {
    places.set(path, before);
    return;
  }
  for (const [owner, lines] of before.owners) {
    after.owners.set(owner, (after.owners.get(owner) ?? 0) + lines);
  }
  for (const [owner, hunks] of before.byOwner) push(after.byOwner, owner, ...hunks);
  for (const [key, hunks] of before.reversible) push(after.reversible, key, ...hunks);
  for (const [line, hunks] of before.pure) push(after.pure, line, ...hunks);
}

/** Where each commit's code is, by the names the paths have after the last commit. */
function placesOf(commits: readonly Committed[]): Map<RepoPath, Place> {
  const places = new Map<RepoPath, Place>();
  const at = (path: RepoPath): Place => {
    const place = places.get(path) ?? emptyPlace();
    places.set(path, place);
    return place;
  };
  const budget = { left: MOST_COMPARED };
  commits.forEach(({ message, changed, hunks }, owner) => {
    for (const { path, was } of changed) if (was !== null) renamed(places, was, path);
    // Before this commit's own hunks join, so that it is held against earlier ones only.
    for (const later of hunks) {
      const place = places.get(later.path);
      if (place !== undefined) undo(place, later, budget);
    }
    for (const { path, lines } of changed) {
      at(path).owners.set(owner, (at(path).owners.get(owner) ?? 0) + lines);
    }
    // Only a commit with trailers has a credit to lose, so only its hunks are looked for later.
    if (hunks.length === 0 || trailersOf(message).length === 0) return;
    for (const hunk of hunks) record(at(hunk.path), owner, hunk);
  });
  return places;
}

/** The commits with code left in the diff, each with the paths that hold it, most lines first. */
export function heldOriginals(commits: readonly Committed[], units: Iterable<Unit>): Original[] {
  const places = placesOf(commits);
  const held = new Map<number, [RepoPath, number][]>();
  for (const [path, net] of netOf(units)) {
    const place = places.get(path);
    if (place === undefined) continue;
    for (const [owner, lines] of place.owners) {
      const own = place.byOwner.get(owner);
      // A binary file, a mode or a commit not read has no hunk to take back, and stays.
      if (own?.every((w) => w.undone && !shown(w, net()))) continue;
      push(held, owner, [path, lines]);
    }
  }
  return commits.flatMap(({ commit, message }, i) => {
    const files = held.get(i);
    if (files === undefined) return [];
    const most = files.toSorted(([, a], [, b]) => b - a).map(([path]) => path);
    return [{ commit, message, files: most }];
  });
}
