/**
 * The plan of a working draft: the planned commits with their content taken from the drafted rows,
 * over git's diff of the same base and the draft's tip. Messages, notes, concerns and offers stay
 * with the lines they are about. Pure.
 */
import { createHash } from "node:crypto";
import { splitLines, storedHunks } from "./diff.ts";
import {
  EVERY_COMMIT,
  linesAt,
  plainRows,
  planRows,
  rowHunks,
  stepRows,
  unreadable,
  withIdentity,
} from "./draft.ts";
import {
  DERIVED_SCHEMA,
  isCommitId,
  MAX_STORED_FILES,
  MAX_STORED_LINES,
  type ValidPlan,
} from "./plan.ts";
import type {
  CommitId,
  Concern,
  Diff,
  FileRows,
  Offer,
  PlacedConcern,
  PlanFile,
  PlannedCommit,
  ProjectedCommit,
  RepoPath,
  Row,
  RowId,
  StoredFile,
  TextFile,
  TextHunk,
  Unit,
  UnitId,
  UnitRef,
} from "./types.ts";

export type Drafted = {
  /** The plan the draft started from, and the diff it was validated against. */
  readonly plan: ValidPlan;
  readonly diff: Diff;
  /** git's diff of the same base and the draft's tip. */
  readonly next: Diff;
  /** The rows of the drafted files as last shown; a file not here is placed from the plan. */
  readonly rows: ReadonlyMap<RepoPath, FileRows>;
};

export type DraftPlanOptions = {
  /** The message of the last commit, which takes the lines no commit has. */
  readonly unplaced: string;
  /** The plan's commit that takes those lines instead. */
  readonly into?: number;
  /** Leave out commits the draft emptied, as writing them would make empty commits. */
  readonly dropEmpty: boolean;
};

export type DraftPlan = {
  readonly file: PlanFile;
  /** Commits left out for being empty, with what was said on them. */
  readonly dropped: readonly PlannedCommit[];
  /** Which commit of the drafted view each commit of the file is. */
  readonly pages: readonly number[];
};

const planOwners = new WeakMap<ValidPlan, ReadonlyMap<string, number>>();

/** Which commit of the plan takes each change line of its diff, worked out once per plan. */
function ownersOf(plan: ValidPlan): ReadonlyMap<string, number> {
  const known = planOwners.get(plan);
  if (known !== undefined) return known;
  const owners = new Map<string, number>();
  for (const commit of plan.commits) {
    for (const ref of commit.refs) {
      if (ref.select.kind === "rest") owners.set(ref.unit, commit.index);
      else for (const n of ref.select.changes) owners.set(`${ref.unit}:${n}`, commit.index);
    }
  }
  planOwners.set(plan, owners);
  return owners;
}

/** The rows of a file as the plan has it: its own stored ids where it keeps them. */
export function plannedRows(plan: ValidPlan, diff: Diff, file: TextFile): FileRows {
  const owners = ownersOf(plan);
  const stored = diff.stored?.find((s) => s.path === file.path);
  const rows = planRows(
    file,
    (hunk, change) => owners.get(`${hunk}:${change}`) ?? null,
    stored?.hunks.flatMap((h) => h.ids),
  );
  const before = diff.lineage?.get(file.path);
  return before === undefined ? rows : withIdentity(rows, before);
}

/** One change the next plan must give a commit. key names it across the two plans. */
type Change = {
  readonly unit: UnitId;
  readonly change: number | null;
  readonly key: string;
  readonly commit: number | null;
};

const rowKey = (path: RepoPath, row: Row): string => `${path}\0${row.op}${row.id}`;
const wholeKey = (unit: Unit): string => `${unit.path}\0${unit.kind}`;

/** The change rows of a file's hunks, in the order the hunks number them. */
function changeRows(rows: readonly Row[]): Exclude<Row, { op: " " }>[] {
  return rows.flatMap((row) => (row.op === " " ? [] : [row]));
}

/** What placing a plan's own files gives, which no save changes: worked out once per plan. */
type Unsaved = {
  readonly keys: ReadonlyMap<string, string>;
  /** Files the draft holds no rows for, as git's diff of the plan has them. */
  readonly placed: Map<RepoPath, Placed>;
};

const planUnsaved = new WeakMap<ValidPlan, Unsaved>();

function unsavedOf(drafted: Drafted): Unsaved {
  const known = planUnsaved.get(drafted.plan);
  if (known !== undefined) return known;
  const made = { keys: oldKeys(drafted), placed: new Map<RepoPath, Placed>() };
  planUnsaved.set(drafted.plan, made);
  return made;
}

/** The keys of the old plan's changes, by "unit:change" or a whole unit's id. */
function oldKeys(drafted: Drafted): Map<string, string> {
  const keys = new Map<string, string>();
  for (const file of drafted.diff.textFiles.values()) {
    const rows = changeRows(plannedRows(drafted.plan, drafted.diff, file).rows);
    let at = 0;
    for (const hunk of file.hunks) {
      for (let n = 0; n < hunk.changeCount; n++) {
        const row = rows[at++];
        if (row !== undefined) keys.set(`${hunk.id}:${n}`, rowKey(file.path, row));
      }
    }
  }
  for (const unit of drafted.diff.units.values()) {
    if (unit.kind !== "hunk") keys.set(unit.id, wholeKey(unit));
  }
  return keys;
}

function sameHunks(a: readonly TextHunk[], b: readonly TextHunk[]): boolean {
  return (
    a.length === b.length && a.every((h, i) => h.id === b[i]?.id && h.oldStart === b[i]?.oldStart)
  );
}

/** Whether the ids of a file's added lines are the ones git's diff would give it again. */
function numberedAfresh(ids: readonly RowId[]): boolean {
  return ids.every((id, i) => id === `a${i}`);
}

/** The last commit that took anything of the path, or null. */
function lastOn(drafted: Drafted, path: RepoPath): number | null {
  let last: number | null = null;
  for (const commit of drafted.plan.commits) {
    if (commit.refs.some((r) => drafted.diff.units.get(r.unit)?.path === path)) last = commit.index;
  }
  return last;
}

type Placed = {
  readonly changes: readonly Change[];
  /** A file whose lines the next plan must carry itself; needed says git's hunks cannot do. */
  readonly stored: { readonly file: StoredFile; readonly needed: boolean } | null;
};

/**
 * A file too large to search for where its lines went. A hunk the plan already has keeps its
 * commits and what was said on it; the rest goes where the file's last change went.
 */
function placeLarge(drafted: Drafted, now: TextFile, keys: ReadonlyMap<string, string>): Placed {
  const owners = ownersOf(drafted.plan);
  const last = lastOn(drafted, now.path);
  const changes = now.hunks.flatMap((hunk) =>
    Array.from({ length: hunk.changeCount }, (_, change) => ({
      unit: hunk.id,
      change,
      key: keys.get(`${hunk.id}:${change}`) ?? `${now.path}\0large ${hunk.id} ${change}`,
      commit: owners.get(`${hunk.id}:${change}`) ?? last,
    })),
  );
  return { changes, stored: null };
}

/** The text changes of one path on the next plan, from its rows. */
function placeText(drafted: Drafted, path: RepoPath, keys: ReadonlyMap<string, string>): Placed {
  const old = drafted.diff.textFiles.get(path);
  const now = drafted.next.textFiles.get(path);
  // Absent from git's diff, a file is as base has it: gone if base had none.
  const bytes = now === undefined ? (old?.base?.lines.join("") ?? "") : (now.tip?.bytes ?? "");
  const base = old?.base?.lines ?? now?.base?.lines ?? [];
  const planned =
    old === undefined ? plainRows(path, base) : plannedRows(drafted.plan, drafted.diff, old);
  const edited = linesAt(planned.rows, EVERY_COMMIT).join("") !== bytes;
  if (now !== undefined && edited && unreadable(bytes) !== null) {
    return placeLarge(drafted, now, keys);
  }
  const lines = splitLines(bytes);
  const shown = drafted.rows.get(path) ?? (edited ? stepRows(planned, planned, lines) : planned);
  if (linesAt(shown.rows, EVERY_COMMIT).join("") !== bytes) {
    throw new Error(`the rows shown for ${path} are not what the next tip holds`);
  }
  const file: StoredFile = { path, hunks: rowHunks(shown.rows) };
  const hunks = storedHunks(file, base);
  if (typeof hunks === "string") throw new Error(`${path}: ${hunks}`);
  const rows = changeRows(shown.rows);
  let at = 0;
  const changes = hunks.flatMap((hunk) =>
    Array.from({ length: hunk.changeCount }, (_, change) => {
      const row = rows[at++];
      if (row === undefined) throw new Error(`${path}: a hunk has more changes than its rows`);
      return { unit: hunk.id, change, key: rowKey(path, row), commit: row.commit };
    }),
  );
  const needed = !sameHunks(hunks, now?.hunks ?? []);
  const kept = !numberedAfresh(file.hunks.flatMap((h) => h.ids));
  return { changes, stored: hunks.length > 0 && (needed || kept) ? { file, needed } : null };
}

/** placeText, kept for a file that is still the plan's own. */
function placeOnce(drafted: Drafted, path: RepoPath): Placed {
  const { keys, placed } = unsavedOf(drafted);
  const now = drafted.next.textFiles.get(path);
  if (drafted.rows.has(path) || now === undefined || now !== drafted.diff.textFiles.get(path)) {
    return placeText(drafted, path, keys);
  }
  const known = placed.get(path) ?? placeText(drafted, path, keys);
  placed.set(path, known);
  return known;
}

/** Binary files, links and mode flips go where the path's last one went. */
function placeWhole(drafted: Drafted, unit: Unit): Change {
  const key = wholeKey(unit);
  const before = drafted.plan.commits.find((commit) =>
    commit.refs.some((ref) => {
      const old = drafted.diff.units.get(ref.unit);
      return old !== undefined && wholeKey(old) === key;
    }),
  );
  const commit = before?.index ?? lastOn(drafted, unit.path);
  return { unit: unit.id, change: null, key, commit };
}

/** Every change of the next diff with its commit, and the files to store, within the limits. */
function placeAll(drafted: Drafted): { changes: Change[]; files: StoredFile[] } {
  const { diff, next } = drafted;
  const whole = new Set(
    [...next.units.values()].flatMap((u) => (u.kind === "file" ? [u.path] : [])),
  );
  const paths = new Set([...diff.textFiles.keys(), ...next.textFiles.keys()]);
  const changes: Change[] = [];
  const stored: NonNullable<Placed["stored"]>[] = [];
  for (const path of [...paths].sort()) {
    if (whole.has(path)) continue;
    const placed = placeOnce(drafted, path);
    for (const change of placed.changes) changes.push(change);
    if (placed.stored !== null) stored.push(placed.stored);
  }
  for (const unit of next.units.values()) {
    if (unit.kind !== "hunk") changes.push(placeWhole(drafted, unit));
  }
  // Files git cannot express must be stored; the rest are stored to keep their ids, while room lasts.
  const files: StoredFile[] = [];
  let lines = 0;
  for (const { file, needed } of stored.sort((a, b) => Number(b.needed) - Number(a.needed))) {
    const size = file.hunks.reduce((n, h) => n + h.lines.length, 0);
    if (files.length < MAX_STORED_FILES && lines + size <= MAX_STORED_LINES) {
      files.push(file);
      lines += size;
    } else if (needed) throw new Error("the draft moves more lines than a plan can store");
  }
  return { changes, files: files.sort((a, b) => (a.path < b.path ? -1 : 1)) };
}

/** "g_" + 8 hex of a commit's title and which of its namesakes it is. */
function commitId(message: string, nth: number): CommitId {
  const title = message.split("\n")[0] ?? "";
  const id = `g_${createHash("sha256").update(`${nth}\0${title}`).digest("hex").slice(0, 8)}`;
  if (!isCommitId(id)) throw new Error(`sha256 produced ${id}`);
  return id;
}

type Ref = {
  readonly unit: UnitId;
  readonly lines: number[] | null;
  narration?: string;
  diagram?: string;
  readonly concerns: Concern[];
  readonly offers: Offer[];
};

function newRef(unit: UnitId, lines: number[] | null): Ref {
  return { unit, lines, concerns: [], offers: [] };
}

function unitRef(ref: Ref): UnitRef {
  const select =
    ref.lines === null
      ? ({ kind: "rest" } as const)
      : ({ kind: "lines", changes: [...ref.lines].sort((a, b) => a - b) } as const);
  return {
    unit: ref.unit,
    select,
    ...(ref.narration === undefined ? {} : { narration: ref.narration }),
    ...(ref.diagram === undefined ? {} : { diagram: ref.diagram }),
    ...(ref.concerns.length === 0 ? {} : { concerns: ref.concerns }),
    ...(ref.offers.length === 0 ? {} : { offers: ref.offers }),
  };
}

/** One commit of the next plan: its changes as refs, and what was said put back on its lines. */
function commitOf(
  old: ProjectedCommit,
  id: CommitId,
  mine: readonly Change[],
  keys: ReadonlyMap<string, string>,
): PlannedCommit {
  const byKey = new Map(mine.map((c) => [c.key, c]));
  const taken = new Set<Change>();
  const refs: Ref[] = [];
  /** The new refs holding what an old unit held, by that unit. */
  const heirs = new Map<UnitId, Ref[]>();
  const lost: { narration: string[]; diagrams: string[] } = { narration: [], diagrams: [] };

  for (const ref of old.refs) {
    const names =
      ref.select.kind === "rest" ? [ref.unit] : ref.select.changes.map((n) => `${ref.unit}:${n}`);
    const groups = new Map<UnitId, Change[]>();
    for (const name of names) {
      const change = byKey.get(keys.get(name) ?? "");
      if (change === undefined || taken.has(change)) continue;
      taken.add(change);
      groups.set(change.unit, [...(groups.get(change.unit) ?? []), change]);
    }
    const made = [...groups].map(([unit, changes]) => {
      const lines = changes.flatMap((c) => (c.change === null ? [] : [c.change]));
      return newRef(unit, lines.length === 0 ? null : lines);
    });
    const [first] = made;
    if (first === undefined) {
      if (ref.narration !== undefined) lost.narration.push(ref.narration);
      if (ref.diagram !== undefined) lost.diagrams.push(ref.diagram);
    } else {
      if (ref.narration !== undefined) first.narration = ref.narration;
      if (ref.diagram !== undefined) first.diagram = ref.diagram;
    }
    for (const next of made) refs.push(next);
    heirs.set(ref.unit, [...(heirs.get(ref.unit) ?? []), ...made]);
  }
  for (const change of mine) {
    if (taken.has(change)) continue;
    const into = refs.find((r) => r.unit === change.unit);
    if (into === undefined) {
      refs.push(newRef(change.unit, change.change === null ? null : [change.change]));
    } else if (change.change !== null) into.lines?.push(change.change);
  }

  const concerns: Concern[] = [];
  const offers: Offer[] = [];
  /** The ref that now holds most of the lines, else the first heir of the unit. */
  const holder = (unit: UnitId, lines: readonly number[]): { ref: Ref; lines: number[] } | null => {
    const found = lines.flatMap((n) => {
      const change = byKey.get(keys.get(`${unit}:${n}`) ?? "");
      return change === undefined ? [] : [change];
    });
    let best: { ref: Ref; lines: number[] } | null = null;
    for (const ref of refs) {
      const held = found.flatMap((c) =>
        c.unit === ref.unit && c.change !== null && ref.lines?.includes(c.change) ? [c.change] : [],
      );
      if (held.length > (best?.lines.length ?? 0)) best = { ref, lines: held };
    }
    const heir = heirs.get(unit)?.[0];
    return best ?? (heir === undefined ? null : { ref: heir, lines: [] });
  };
  for (const concern of old.concerns ?? []) {
    const { unit, lines, id: own, severity, kind, text }: PlacedConcern = concern;
    const said = { id: own, severity, kind, text };
    const at = unit === undefined ? null : holder(unit, lines ?? []);
    if (at === null) concerns.push(said);
    else {
      at.ref.concerns.push(at.lines.length === 0 ? said : { ...said, lines: at.lines });
    }
  }
  for (const { unit, ...offer } of old.offers ?? []) {
    const at = unit === undefined ? null : heirs.get(unit)?.[0];
    if (at === null || at === undefined) offers.push(offer);
    else at.offers.push(offer);
  }

  const [diagram = undefined, ...more] = [
    ...(old.diagram === undefined ? [] : [old.diagram]),
    ...lost.diagrams,
  ];
  // Nothing said is dropped: what lost its lines is read on the commit.
  const notes = [
    ...(old.narration === undefined ? [] : [old.narration]),
    ...lost.narration,
    ...more,
  ];
  return {
    id,
    message: old.message,
    ...(old.section === undefined ? {} : { section: old.section }),
    ...(notes.length === 0 ? {} : { narration: notes.join("\n\n") }),
    ...(diagram === undefined ? {} : { diagram }),
    ...(concerns.length === 0 ? {} : { concerns }),
    ...(offers.length === 0 ? {} : { offers }),
    units: refs.map(unitRef),
  };
}

/**
 * The next plan. Validating it against `next`, with its stored files in place, gives every commit
 * the bytes its rows show, so what is written is what was read.
 */
export function draftPlan(drafted: Drafted, options: DraftPlanOptions): DraftPlan {
  const { plan, diff, next } = drafted;
  if (next.base !== diff.base) throw new Error("a draft's plan keeps its base");
  const { keys } = unsavedOf(drafted);
  const { changes, files } = placeAll(drafted);
  const titles = new Map<string, number>();
  const nextId = (message: string): CommitId => {
    const title = message.split("\n")[0] ?? "";
    const nth = titles.get(title) ?? 0;
    titles.set(title, nth + 1);
    return commitId(message, nth);
  };
  const { into } = options;
  if (into !== undefined && plan.commits[into] === undefined) {
    throw new Error(`the plan has no commit ${into + 1}`);
  }
  const commits = plan.commits.map((old) => {
    const fresh = nextId(old.message);
    const id = plan.file.commits[old.index]?.id ?? fresh;
    const mine = (c: Change) => c.commit === old.index || (c.commit === null && into === old.index);
    return commitOf(old, id, changes.filter(mine), keys);
  });
  const loose = into === undefined ? changes.filter((c) => c.commit === null) : [];
  if (loose.length > 0) {
    const units = new Map<UnitId, number[] | null>();
    for (const { unit, change } of loose) {
      units.set(unit, change === null ? null : [...(units.get(unit) ?? []), change]);
    }
    commits.push({
      id: nextId(options.unplaced),
      message: options.unplaced,
      units: [...units].map(([unit, lines]) => unitRef(newRef(unit, lines))),
    });
  }
  const empty = (c: PlannedCommit): boolean => options.dropEmpty && c.units.length === 0;
  return {
    file: {
      schema: DERIVED_SCHEMA,
      base: next.base,
      tip: next.tip,
      commits: commits.filter((c) => !empty(c)),
      responses: [],
      ...(files.length === 0 ? {} : { files }),
    },
    dropped: commits.filter(empty),
    pages: commits.flatMap((c, i) => (empty(c) ? [] : [i])),
  };
}

export type Difference = { readonly commit: number; readonly path: RepoPath };

/**
 * Where a written commit would not hold what the page shows for it: the drafted rows, and the
 * plan's own for a file the draft left alone. commit is the page's. unshown are files the reader
 * committed by name, whose lines the page never had.
 */
export function differsFromPage(
  drafted: Drafted,
  made: DraftPlan,
  written: ValidPlan,
  into: number | undefined,
  unshown: ReadonlySet<RepoPath>,
): Difference[] {
  const { plan, diff, rows } = drafted;
  const loose = into ?? plan.commits.length;
  const paths = [...new Set([...diff.textFiles.keys(), ...rows.keys()])];
  const shown = paths
    .filter((path) => !unshown.has(path))
    .flatMap((path) => {
      const old = diff.textFiles.get(path);
      const file = rows.get(path) ?? (old === undefined ? null : plannedRows(plan, diff, old));
      if (file === null) return [];
      const placed = file.rows.map((row) =>
        row.op === " " || row.commit !== null ? row : { ...row, commit: loose },
      );
      return [{ path, rows: placed }];
    });
  /** What the written commits so far have put at each path. */
  const now = new Map<RepoPath, string>();
  return written.commits.flatMap((commit, k) => {
    for (const change of commit.changes) {
      if (change.op === "write") now.set(change.path, change.bytes);
      else if (change.op === "delete") now.set(change.path, "");
    }
    const page = made.pages[k] ?? loose;
    return shown.flatMap(({ path, rows }): Difference[] => {
      const bytes = now.get(path) ?? linesAt(rows, -1).join("");
      return bytes === linesAt(rows, page).join("") ? [] : [{ commit: page, path }];
    });
  });
}
