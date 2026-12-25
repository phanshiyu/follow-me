// The working draft laid over the plan, as one state the whole page reads. A save replaces only
// what it touched: every other commit, unit and comment stays the same object, so what shows it
// does not render again. Pure.

import { commitKey, titleOf } from "./commit.ts";
import { ownership, ownersOf } from "./rows.ts";
import type {
  CommentPlace,
  DraftCommit,
  DraftFile,
  DraftFrame,
  DraftName,
  DraftState,
  ProjectedCommit,
  RowId,
  State,
  Unit,
  UnitId,
  WireComment,
} from "./wire.ts";

/** The draft as the server last told it. */
export type PageDraft = {
  readonly state: "live" | "paused";
  readonly reason?: string | undefined;
  readonly commits: readonly DraftCommit[];
  readonly files: ReadonlyMap<string, DraftFile>;
  readonly names: readonly DraftName[];
  readonly more: number;
  readonly rev: number;
  readonly content: number;
  readonly places: Readonly<Record<string, CommentPlace>>;
};

export function draftOf(draft: DraftState): PageDraft {
  const { files, places = {}, ...rest } = draft;
  return { ...rest, places, files: new Map(files.map((file) => [file.path, file])) };
}

/** The draft after one frame, or null when a frame was missed and it has to be read again. */
export function applyFrame(draft: PageDraft | null, frame: DraftFrame): PageDraft | null {
  // A frame after nothing carries the whole draft.
  if (frame.prevRev !== 0 && frame.prevRev !== draft?.rev) return null;
  const files = new Map(frame.prevRev === 0 ? [] : draft?.files);
  for (const file of frame.files) files.set(file.path, file);
  for (const path of frame.gone) files.delete(path);
  const { gone: _gone, prevRev: _prevRev, files: _files, places = {}, ...rest } = frame;
  return { ...rest, places, files };
}

export type Shown = {
  /** The plan as the server gave it, which this was made from. */
  readonly base: State;
  /** The plan with the draft in it: what every part of the page reads. */
  readonly state: State;
  readonly draft: PageDraft | null;
  /** A name for each row of a hunk that stays with its line through saves. */
  readonly rows: ReadonlyMap<UnitId, readonly RowId[]>;
  /** A name for each hunk that stays while its lines change. */
  readonly keys: ReadonlyMap<UnitId, string>;
  /** Body indices of the rows that are not as the plan has them. */
  readonly drafted: ReadonlyMap<UnitId, ReadonlySet<number>>;
  /** Drafted paths: how many lines differ, and when that last changed here. */
  readonly files: ReadonlyMap<string, { readonly lines: number; readonly at: number }>;
  readonly total: number;
  /** Body indices of the rows the latest save changed. */
  readonly fresh: ReadonlyMap<UnitId, ReadonlySet<number>>;
  /** Commits of the plan the draft left with nothing. */
  readonly emptied: ReadonlySet<number>;
  /** The index of the commit holding lines that are in none yet, or null. */
  readonly unplaced: number | null;
  /** Lines the reader had seen in one commit that are now in another, by where they went. */
  readonly moved: readonly Move[];
};

export type Move = {
  readonly commit: number;
  readonly title: string;
  readonly lines: readonly { readonly path: string; readonly id: RowId }[];
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The row names of a hunk as the server gave them; none from a server that gives none. */
function idsOf(base: State, unit: Unit, draft: DraftFile["units"][number] | undefined) {
  return draft?.rows ?? base.rows?.[unit.id] ?? [];
}

/** What a commit changes, as text: equal for two readings of the same change. */
function contentOf(
  commit: ProjectedCommit,
  units: ReadonlyMap<UnitId, Unit>,
  owners: ReturnType<typeof ownership>,
): string {
  const lines = commit.refs.flatMap((ref) => {
    const unit = units.get(ref.unit);
    if (unit === undefined) return [];
    if (unit.kind !== "hunk") return [`${unit.path}\0${unit.id}`];
    const own = ownersOf(unit, owners);
    return unit.body.flatMap((line) =>
      line.op === " " || own[line.change] !== commit.index
        ? []
        : [`${unit.path}\0${line.op}${line.text}`],
    );
  });
  return JSON.stringify(lines.sort());
}

/** A short, stable digest, so a mark kept in the browser stays small. */
function digest(text: string): string {
  let a = 5381;
  let b = 52711;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = (a * 33) ^ c;
    b = (b * 31) ^ c;
  }
  return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}-${text.length}`;
}

type Planned = {
  readonly content: readonly string[];
  readonly keys: readonly string[];
};

const planned = new WeakMap<readonly ProjectedCommit[], Planned>();

/** What each commit of the plan changes, read once for a plan and not for every save. */
function plannedOf(base: State): Planned {
  const known = planned.get(base.commits);
  if (known !== undefined) return known;
  const units = new Map(base.units.map((u): [UnitId, Unit] => [u.id, u]));
  const owners = ownership(base.commits);
  const read = {
    content: base.commits.map((c) => contentOf(c, units, owners)),
    keys: base.commits.map(commitKey),
  };
  planned.set(base.commits, read);
  return read;
}

/** The plan's commits with the draft's over them, each the same object while nothing of it moved. */
function commitsOf(
  base: State,
  draft: PageDraft,
  units: ReadonlyMap<UnitId, Unit>,
  before: Shown | null,
): ProjectedCommit[] {
  const plan = plannedOf(base);
  const made = draft.commits.map(
    (commit): ProjectedCommit => ({
      ...commit,
      changes: base.commits[commit.index]?.changes ?? [],
    }),
  );
  const owners = ownership(made);
  return made.map((commit, i) => {
    const held = before?.state.commits[i];
    // Unchanged since it was last read, its lines are what they were.
    if (held !== undefined && same({ ...held, viewKey: undefined }, commit)) return held;
    // A commit whose own lines are the plan's keeps the plan's Viewed mark, whatever the hunks
    // around them are called now.
    const content = contentOf(commit, units, owners);
    const viewKey =
      content === plan.content[i]
        ? plan.keys[i]
        : `draft|${titleOf(commit.message)}|${digest(content)}`;
    return { ...commit, ...(viewKey === undefined ? {} : { viewKey }) };
  });
}

/** The draft's hunks in place of the plan's, each the same object while it reads the same. */
function unitsOf(base: State, draft: PageDraft, before: Shown | null): Unit[] {
  const held = new Map((before?.state.units ?? []).map((u): [UnitId, Unit] => [u.id, u]));
  const keep = (unit: DraftFile["units"][number]): Unit => {
    const was = held.get(unit.id);
    const unchanged =
      was?.kind === "hunk" &&
      was.oldStart === unit.oldStart &&
      same(before?.rows.get(unit.id), unit.rows) &&
      same([...(before?.drafted.get(unit.id) ?? [])], unit.drafted);
    return unchanged ? was : unit;
  };
  const placed = new Set<string>();
  const units = base.units.flatMap((unit): Unit[] => {
    const file = unit.kind === "hunk" ? draft.files.get(unit.path) : undefined;
    if (file === undefined) return [unit];
    if (placed.has(file.path)) return [];
    placed.add(file.path);
    return file.units.map(keep);
  });
  for (const file of draft.files.values()) {
    if (!placed.has(file.path)) units.push(...file.units.map(keep));
  }
  return units;
}

/** Each new hunk takes the name of the old one of its file that it shares most rows with. */
function keysOf(
  units: readonly Unit[],
  rows: ReadonlyMap<UnitId, readonly RowId[]>,
  before: Shown | null,
): Map<UnitId, string> {
  const old = new Map<string, { key: string; rows: ReadonlySet<string> }[]>();
  for (const unit of before?.state.units ?? []) {
    const key = before?.keys.get(unit.id);
    if (key === undefined) continue;
    const list = old.get(unit.path) ?? [];
    list.push({ key, rows: new Set(before?.rows.get(unit.id)) });
    old.set(unit.path, list);
  }
  const taken = new Set<string>();
  const keys = new Map<UnitId, string>();
  for (const unit of units) {
    if (unit.kind !== "hunk") continue;
    const ids = rows.get(unit.id) ?? [];
    let best: string | null = null;
    let shared = 0;
    for (const held of old.get(unit.path) ?? []) {
      const n = ids.filter((id) => held.rows.has(id)).length;
      if (n > shared && !taken.has(`${unit.path}#${held.key}`)) {
        best = held.key;
        shared = n;
      }
    }
    let key = best ?? ids[0] ?? `${unit.oldStart}`;
    while (taken.has(`${unit.path}#${key}`)) key += "~";
    taken.add(`${unit.path}#${key}`);
    keys.set(unit.id, key);
  }
  return keys;
}

/** The rows that were not there before, or read differently. */
function freshOf(
  units: readonly Unit[],
  rows: ReadonlyMap<UnitId, readonly RowId[]>,
  before: Shown | null,
): Map<UnitId, ReadonlySet<number>> {
  const fresh = new Map<UnitId, ReadonlySet<number>>();
  if (before === null) return fresh;
  const was = new Map<string, string>();
  for (const unit of before.state.units) {
    if (unit.kind !== "hunk") continue;
    before.rows.get(unit.id)?.forEach((id, i) => {
      const line = unit.body[i];
      if (line !== undefined) was.set(`${unit.path}\0${id}`, `${line.op}${line.text}`);
    });
  }
  for (const unit of units) {
    if (unit.kind !== "hunk") continue;
    const changed = new Set(
      (rows.get(unit.id) ?? []).flatMap((id, i) => {
        const line = unit.body[i];
        const old = was.get(`${unit.path}\0${id}`);
        // A row of context that only came into view with its hunk is no change.
        if (line === undefined || (old === undefined && line.op === " ")) return [];
        return old === `${line.op}${line.text}` ? [] : [i];
      }),
    );
    if (changed.size > 0) fresh.set(unit.id, changed);
  }
  return fresh;
}

const moved = new WeakMap<WireComment, { readonly place: string; readonly shown: WireComment }>();
const originals = new WeakMap<WireComment, WireComment>();

/** A comment as the server holds it, for writing it back: a shown one may sit elsewhere. */
export function storedComment(comment: WireComment): WireComment {
  return originals.get(comment) ?? comment;
}

/** A comment where its lines are now, the same object while that does not change. */
function placedComment(comment: WireComment, place: CommentPlace | undefined): WireComment {
  if (place === undefined) return comment;
  const key = JSON.stringify(place);
  const held = moved.get(comment);
  if (held?.place === key) return held.shown;
  const { changed, ...to } = place;
  const shown = {
    ...comment,
    anchor: { kind: "hunk" as const, ...to },
    ...(changed ? { shifted: true } : {}),
  };
  moved.set(comment, { place: key, shown });
  originals.set(shown, comment);
  return shown;
}

function commentsOf(
  comments: readonly WireComment[],
  draft: PageDraft | null,
  before: Shown | null,
): readonly WireComment[] {
  if (draft === null) return comments;
  const next = comments.map((c) => placedComment(c, draft.places[c.id]));
  const held = before?.state.comments;
  return held !== undefined && held.length === next.length && next.every((c, i) => c === held[i])
    ? held
    : next;
}

const NONE: ReadonlySet<number> = new Set();

/** The commit, by title, that each saved line was in, named by path and row. */
function ownersByRow(shown: Shown, only: (unit: UnitId, row: number) => boolean) {
  const owners = ownership(shown.state.commits);
  const found = new Map<string, { commit: number; path: string; id: RowId }>();
  for (const unit of shown.state.units) {
    if (unit.kind !== "hunk") continue;
    const own = ownersOf(unit, owners);
    const ids = shown.rows.get(unit.id);
    unit.body.forEach((line, i) => {
      const id = ids?.[i];
      const commit = line.op === " " ? undefined : own[line.change];
      if (id === undefined || commit === undefined || !only(unit.id, i)) return;
      found.set(`${unit.path}\0${id}`, { commit, path: unit.path, id });
    });
  }
  return found;
}

/** The saved lines a draft or a new plan has put in another commit than the page showed. */
function movesOf(before: Shown, after: Shown): Move[] {
  if (before.drafted.size === 0) return [];
  const was = ownersByRow(before, (unit, i) => before.drafted.get(unit)?.has(i) === true);
  if (was.size === 0) return [];
  const now = ownersByRow(after, () => true);
  const titles = after.state.commits.map((c) => titleOf(c.message));
  const moves = new Map<number, Move["lines"][number][]>();
  for (const [name, from] of was) {
    const to = now.get(name);
    if (to === undefined) continue;
    const old = titleOf(before.state.commits[from.commit]?.message ?? "");
    const title = titles[to.commit] ?? "";
    // A commit that was only retitled where it stood has not moved anything.
    const retitled =
      from.commit === to.commit && from.commit !== before.unplaced && !titles.includes(old);
    if (title === old || retitled) continue;
    moves.set(to.commit, [...(moves.get(to.commit) ?? []), { path: from.path, id: from.id }]);
  }
  return [...moves].map(([commit, lines]) => ({ commit, title: titles[commit] ?? "", lines }));
}

/** A shown commit as a draft tells one. */
function saidBy({ changes: _changes, viewKey: _viewKey, ...commit }: ProjectedCommit): DraftCommit {
  return commit;
}

/** How many drafted files one draw takes in, so no draw holds the page for long. */
const SLICE = 6;

/**
 * The draft to draw next on the way to `target`: all of it when little changed, else a few files
 * more, those on screen first. Commits keep the old lines of files not taken in yet.
 */
export function nextSlice(
  before: Shown,
  target: PageDraft,
  onScreen: () => ReadonlySet<string>,
): PageDraft {
  const old = before.draft?.files ?? new Map<string, DraftFile>();
  const paths = new Set([...old.keys(), ...target.files.keys()]);
  const pending = [...paths].filter((path) => old.get(path) !== target.files.get(path));
  if (pending.length <= SLICE) return target;
  // Asked only when there is a choice to make, since it measures the page.
  const seen = onScreen();
  pending.sort((a, b) => Number(seen.has(b)) - Number(seen.has(a)));
  const waiting = new Set(pending.slice(SLICE));
  const files = new Map(target.files);
  for (const path of waiting) {
    const held = old.get(path);
    if (held === undefined) files.delete(path);
    else files.set(path, held);
  }
  const pathOf = new Map<UnitId, string>();
  for (const unit of before.state.units) pathOf.set(unit.id, unit.path);
  for (const file of target.files.values()) {
    for (const unit of file.units) pathOf.set(unit.id, file.path);
  }
  const late = (unit: UnitId) => waiting.has(pathOf.get(unit) ?? "");
  const count = Math.max(target.commits.length, before.state.commits.length);
  const commits = Array.from({ length: count }, (_, i) => i).flatMap((i): DraftCommit[] => {
    const next = target.commits[i];
    const held = before.state.commits[i];
    const refs = [
      ...(next?.refs.filter((r) => !late(r.unit)) ?? []),
      ...(held?.refs.filter((r) => late(r.unit)) ?? []),
    ];
    const said = next ?? (held === undefined ? undefined : saidBy(held));
    return said === undefined ? [] : [{ ...said, refs }];
  });
  // Not yet the draft the server counted, so a commit asked for now is refused, not guessed at.
  const content = before.draft?.content ?? -1;
  return { ...target, commits, files, content };
}

/** The plan and the draft as one, given what was shown before. */
export function compose(base: State, draft: PageDraft | null, before: Shown | null): Shown {
  // Only the draft and the plan's own shape change what is made here; comments do not.
  const settled =
    before !== null &&
    before.draft === draft &&
    before.base.commits === base.commits &&
    before.base.units === base.units;
  if (settled) {
    const comments = commentsOf(base.comments, draft, before);
    const { commits, units } = before.state;
    return { ...before, base, state: { ...base, commits, units, comments } };
  }
  const units = draft === null ? base.units : unitsOf(base, draft, before);
  const byId = new Map(units.map((u): [UnitId, Unit] => [u.id, u]));
  const drafts = new Map(
    [...(draft?.files.values() ?? [])].flatMap((file) => file.units.map((u) => [u.id, u] as const)),
  );
  const rows = new Map(
    units.flatMap((u) =>
      u.kind === "hunk" ? [[u.id, idsOf(base, u, drafts.get(u.id))] as const] : [],
    ),
  );
  const commits = draft === null ? base.commits : commitsOf(base, draft, byId, before);
  const drafted = new Map(
    [...drafts.values()].map((u) => [u.id, u.drafted.length === 0 ? NONE : new Set(u.drafted)]),
  );
  const now = Date.now();
  const files = new Map(
    [...(draft?.files.values() ?? [])].map((file) => {
      const held = before?.files.get(file.path);
      const unchanged = before?.draft?.files.get(file.path) === file;
      return [file.path, { lines: file.changed, at: unchanged && held ? held.at : now }] as const;
    }),
  );
  const plan = base.commits.length;
  const fresh = freshOf(units, rows, before);
  // The slices of one save are one change to the reader: what the earlier ones lit stays lit.
  if (draft !== null && before?.draft?.rev === draft.rev) {
    for (const [unit, lit] of before.fresh) {
      if (byId.has(unit) && !fresh.has(unit)) fresh.set(unit, lit);
    }
  }
  const carried = base.carried?.map((c) => {
    const place = draft?.places[c.comment.id];
    if (place === undefined) return c;
    const { unit, offsets } = place;
    return { ...c, unit, offsets, changed: c.changed || place.changed };
  });
  const shown: Shown = {
    base,
    state: {
      ...base,
      commits,
      units,
      comments: commentsOf(base.comments, draft, before),
      ...(carried === undefined ? {} : { carried }),
    },
    draft,
    rows,
    keys: keysOf(units, rows, before),
    drafted,
    files,
    total: [...files.values()].reduce((n, f) => n + f.lines, 0),
    // What a page opens on is not news; what arrives after is.
    fresh,
    emptied: new Set(commits.slice(0, plan).flatMap((c, i) => (c.refs.length === 0 ? [i] : []))),
    unplaced: commits.length > plan ? plan : null,
    moved: [],
  };
  if (before === null) return shown;
  const moved = movesOf(before, shown);
  return { ...shown, moved: moved.length > 0 ? moved : before.moved };
}

/** A pick as the page keeps it, with what it needs to be carried across a save. */
export type CarriedPick = {
  readonly commit: number;
  readonly unit: UnitId;
  readonly from: number;
  readonly lines: readonly number[];
  /** Names what was picked when it was picked, so the words typed about it are found again. */
  readonly origin: string;
  /** A picked line has since been edited or removed. */
  readonly changed?: boolean;
  /** Nothing near the pick is left in its file: the box goes to the commit's head. */
  readonly orphan?: boolean;
};

type Spot = { readonly unit: Unit; readonly at: readonly number[] };

/** The hunk of a file holding most of these rows, and where in it they are. */
function holding(shown: Shown, path: string, ids: readonly RowId[]): Spot | null {
  let best: Spot | null = null;
  for (const unit of shown.state.units) {
    if (unit.kind !== "hunk" || unit.path !== path) continue;
    const at = (shown.rows.get(unit.id) ?? []).flatMap((id, i) => (ids.includes(id) ? [i] : []));
    if (at.length > (best?.at.length ?? 0)) best = { unit, at };
  }
  return best;
}

/** Row names around a pick, nearest first. */
function around(ids: readonly RowId[], lines: readonly number[]): RowId[] {
  const first = Math.min(...lines);
  const last = Math.max(...lines);
  return ids.flatMap((_, i) => [ids[last + 1 + i], ids[first - 1 - i]]).flatMap((id) => id ?? []);
}

/** The pick on what is now shown: the rows it had, or the nearest of them that is left. */
export function carryPick<P extends CarriedPick>(pick: P, before: Shown, after: Shown): P {
  if (pick.orphan === true) return pick;
  const was = before.state.units.find((u) => u.id === pick.unit);
  const ids = before.rows.get(pick.unit) ?? [];
  // With no names for the rows, from an older server, there is nothing to carry it by.
  if (was?.kind !== "hunk" || ids.length === 0) return pick;
  const picked = pick.lines.flatMap((i) => ids[i] ?? []);
  let spot = holding(after, was.path, picked);
  let lost = spot === null || spot.at.length < picked.length;
  // A save moves a pick whose line went to the nearest one. Under a new plan nothing is guessed:
  // a line it cannot name is not found.
  const swapped = before.base.planHash !== after.base.planHash;
  for (const id of spot === null && !swapped ? around(ids, pick.lines) : []) {
    spot = holding(after, was.path, [id]);
    if (spot !== null) break;
  }
  if (spot === null) return { ...pick, orphan: true, changed: true };
  const { unit, at } = spot;
  if (unit.kind !== "hunk") return pick;
  const names = after.rows.get(unit.id) ?? [];
  lost ||= at.some((i) => {
    const name = names[i];
    const old = name === undefined ? undefined : was.body[ids.indexOf(name)];
    const now = unit.body[i];
    return old !== undefined && now !== undefined && old.text !== now.text;
  });
  const takes = (c: ProjectedCommit) => c.refs.some((r) => r.unit === unit.id);
  const here = after.state.commits[pick.commit];
  const commit =
    here !== undefined && takes(here)
      ? pick.commit
      : (after.state.commits.find(takes)?.index ?? pick.commit);
  const first = ids[pick.from];
  const from = first === undefined ? -1 : names.indexOf(first);
  const next = {
    ...pick,
    unit: unit.id,
    commit,
    lines: at,
    from: from === -1 ? (at[0] ?? 0) : from,
    ...(lost || pick.changed === true ? { changed: true } : {}),
  };
  return same(next, pick) ? pick : next;
}
