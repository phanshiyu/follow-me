/**
 * The draft view of one review, computed off the server's thread. It reads the changed files of the
 * working tree, places their lines in the plan's commits, checks the result and answers with what
 * changed. A file is compared with the tip by hashing it here, so no git command reads the tree.
 */
import { parentPort } from "node:worker_threads";
import { projectFile, splitLines, storedHunks, withStoredFiles } from "./diff.ts";
import {
  EVERY_COMMIT,
  linesAt,
  MAX_FILE_BYTES,
  plainRows,
  rowHunks,
  stepRows,
  storedText,
  unreadable,
} from "./draft.ts";
import { draftPlan, plannedRows } from "./draft-plan.ts";
import {
  type Attributes,
  attributesOf,
  blobsAt,
  convertsLineEndings,
  gitDirOf,
  type IndexEntry,
  indexEntries,
  indexWritten,
  submoduleHead,
  type TreeFile,
  type TreeState,
  tracksModes,
  treeFiles,
  treeState,
  untrackedPaths,
} from "./git.ts";
import { serializePlanFile, validatePlan } from "./plan.ts";
import { type FrozenPlan, frozenPlan, readSavedDraft, writeSavedDraft } from "./session.ts";
import { changedLines, draftHunks, placeholder } from "./shown.ts";
import type {
  Diff,
  DraftChange,
  DraftCommit,
  DraftFile,
  DraftName,
  DraftSnapshot,
  DraftView,
  FileRows,
  NameOnly,
  PlanVersion,
  ProjectedCommit,
  RepoPath,
  Sha,
  TextFile,
  TextHunk,
  Unit,
  UnitId,
} from "./types.ts";
import {
  blobId,
  type Folders,
  hashTreeFile,
  linkTarget,
  lookAt,
  readTreeFile,
  type Seen,
} from "./worktree.ts";

/** Forget a review that ended. */
export type CloseRequest = { readonly type: "close"; readonly key: string };
export type ScanRequest = {
  readonly type: "scan";
  readonly job: number;
  readonly key: string;
  readonly dir: string;
  readonly version: PlanVersion;
  /** The paths that may have changed, or null when anything may have. */
  readonly paths: readonly RepoPath[] | null;
  /** Answer with a copy of the draft too, for a finish to work from. */
  readonly snapshot: boolean;
};
/** null paths is the whole tree. */
export type Retry = { readonly paths: readonly RepoPath[] | null };
/** A DraftSnapshot as the worker knows it, without the numbers pages are told a view by. */
export type Copy = Omit<DraftSnapshot, "draft"> & { readonly view: DraftView | null };
export type ScanReply =
  | {
      readonly job: number;
      readonly ok: true;
      readonly gitDir: string;
      /** Null when nothing changed. */
      readonly change: DraftChange | null;
      /** The first change of a new state, which knows nothing of what was sent before. */
      readonly fresh: boolean;
      /** What to look at again shortly, something having been in the middle of a write. */
      readonly retry: Retry | null;
      readonly snapshot?: Copy;
    }
  | { readonly job: number; readonly ok: false; readonly message: string };

/** Past this many paths in one batch, reading the whole tree again is the cheaper way. */
const STORM = 200;
/** How many names the page is sent; the rest are only counted. */
const MAX_NAMES = 300;

/** Names that hold secrets by habit; a changed one is named and its lines are never shown. */
const SECRET =
  /(^|\/)(\.env(\.[^/]*)?|[^/]*\.(pem|key|p12)|id_(rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*credentials[^/]*)$/i;

/** How long a locked index is waited for before the tree is read all the same. */
const BUSY_MS = 6_000;

const PAUSED: Readonly<Record<Exclude<TreeState, "ok" | "busy">, string>> = {
  "other-branch": "another branch is checked out",
  operation: "a merge, rebase or cherry-pick is in progress",
  rewritten: "the branch was rewritten under this plan",
};

type Sent = {
  state: string;
  readonly files: Map<RepoPath, string>;
  names: string;
  commits: string;
};

type State = {
  readonly dir: string;
  readonly version: PlanVersion;
  readonly frozen: FrozenPlan;
  readonly gitDir: string;
  readonly converts: boolean;
  readonly tree: ReadonlyMap<RepoPath, TreeFile>;
  /** Files the plan's diff holds whole: empty, binary, or a link on one side. */
  readonly whole: ReadonlySet<RepoPath>;
  /** Whether git minds the executable bit here. */
  readonly filemode: boolean;
  index: ReadonlyMap<RepoPath, IndexEntry>;
  /** What the index file looked like when `index` was read, and when it was written. */
  indexStamp: string;
  indexNs: bigint;
  folders: ReadonlySet<string>;
  untracked: readonly RepoPath[];
  /** Whether the whole tree has been read since this state was made. */
  swept: boolean;
  /** What each file looked like when last read, so an untouched one is not read again. */
  readonly stamps: Map<RepoPath, string>;
  readonly tipBytes: Map<RepoPath, string>;
  readonly rows: Map<RepoPath, FileRows>;
  readonly gone: Set<RepoPath>;
  readonly names: Map<RepoPath, NameOnly>;
  /** Files whose executable bit differs from the tip's. */
  readonly modes: Set<RepoPath>;
  /** Files the tip has that were taken out of git and are still on disk. */
  readonly removed: Set<RepoPath>;
  /** Submodules checked out at another commit than the tip's, by that commit. */
  readonly links: Map<RepoPath, Sha>;
  /** What holding() said when the view was last placed. */
  placed: string;
  /** .gitattributes as last asked; a full read asks again. */
  readonly attributes: Map<RepoPath, Attributes>;
  /** When the reads that found git writing began, or null. */
  busySince: number | null;
  /** Whether a live view has been sent. */
  told: boolean;
  /** Files seen empty once, which an editor saving them may be about to fill. */
  readonly emptied: Set<RepoPath>;
  readonly sent: Sent;
  view: DraftView | null;
};

async function open(dir: string, version: PlanVersion): Promise<State> {
  const frozen = await frozenPlan(dir, version);
  const { root, diff } = frozen;
  const [tree, gitDir, converts, filemode] = await Promise.all([
    treeFiles(root, diff.tip),
    gitDirOf(root),
    convertsLineEndings(root),
    tracksModes(root),
  ]);
  const saved = readSavedDraft(dir, version);
  return {
    dir,
    version,
    frozen,
    gitDir,
    converts,
    tree,
    whole: new Set([...diff.units.values()].flatMap((u) => (u.kind === "file" ? [u.path] : []))),
    filemode,
    index: new Map(),
    indexStamp: "",
    indexNs: 0n,
    folders: new Set(),
    untracked: [],
    swept: false,
    stamps: new Map(),
    tipBytes: new Map(),
    rows: new Map(saved?.files),
    gone: new Set(),
    names: new Map(),
    modes: new Set(),
    removed: new Set(),
    links: new Map(),
    placed: "",
    attributes: new Map(),
    busySince: null,
    told: false,
    emptied: new Set(),
    sent: { state: "", files: new Map(), names: "", commits: "" },
    view: null,
  };
}

function forget(state: State, path: RepoPath): void {
  state.rows.delete(path);
  state.gone.delete(path);
  state.names.delete(path);
}

function name(state: State, path: RepoPath, why: NameOnly): void {
  forget(state, path);
  state.names.set(path, why);
}

/** Drops a path the draft has no business with. */
function unsee(state: State, path: RepoPath): void {
  forget(state, path);
  state.modes.delete(path);
  state.removed.delete(path);
  state.stamps.delete(path);
}

/** One path that cannot be looked at is named, and the rest are still read. */
function guarded<T>(state: State, path: RepoPath, look: () => T): T | null {
  try {
    return look();
  } catch {
    name(state, path, "unreadable");
    state.stamps.delete(path);
    return null;
  }
}

function foldersOf(paths: Iterable<RepoPath>): Set<string> {
  const folders = new Set<string>();
  for (const path of paths) {
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
      folders.add(path.slice(0, at));
    }
  }
  return folders;
}

/** The files to look at: the batch's own, or all of them. */
async function candidates(
  state: State,
  paths: readonly RepoPath[] | null,
): Promise<Iterable<RepoPath>> {
  const { root, diff } = state.frozen;
  const known = (p: RepoPath): boolean => state.index.has(p) || state.tree.has(p);
  const written = indexWritten(state.gitDir);
  // A written index may have let go of a file, which must be known before the file is read.
  const stale = !state.swept || (written?.stamp ?? "") !== state.indexStamp;
  // A folder that moved is heard of by its own name, and its files are not.
  const everything =
    stale || paths === null || paths.length > STORM || paths.some((p) => state.folders.has(p));
  if (!everything) {
    if (paths.some((p) => p.endsWith(".gitattributes"))) state.attributes.clear();
    if (!paths.every(known) || paths.some((p) => p.endsWith(".gitignore"))) {
      state.untracked = await untrackedPaths(root);
    }
    return paths.filter(known);
  }
  if (stale) {
    // Noted before the index is read, so a write during the read is seen at the next look.
    state.indexStamp = written?.stamp ?? "";
    state.indexNs = written?.ns ?? 0n;
    state.index = await indexEntries(root);
    state.folders = foldersOf([...state.index.keys(), ...state.tree.keys()]);
  }
  state.untracked = await untrackedPaths(root);
  // Asked for the plan's files at once, so saving one of them asks git nothing.
  state.attributes.clear();
  for (const [path, found] of await attributesOf(root, [...diff.textFiles.keys()])) {
    state.attributes.set(path, found);
  }
  state.swept = true;
  return new Set([
    ...state.index.keys(),
    ...state.tree.keys(),
    ...state.rows.keys(),
    ...state.names.keys(),
    ...state.modes,
  ]);
}

type Differs = {
  readonly path: RepoPath;
  readonly seen: Extract<Seen, { kind: "file" }>;
  readonly first: boolean;
};

type File = Extract<Seen, { kind: "file" }>;

/** Whether a file of the tip still holds the tip's bytes, reading it only when git cannot say. */
function unchanged(state: State, path: RepoPath, seen: File, first: boolean): boolean {
  const tree = state.tree.get(path);
  const entry = state.index.get(path);
  if (tree === undefined || entry === undefined) return false;
  const staged = entry.blob === tree.blob;
  const { mtime, ctime, ino, size } = seen.indexed;
  const { stat } = entry;
  const same = mtime === stat.mtime && ctime === stat.ctime && ino === stat.ino;
  // A file written in the same tick as the index can differ and still look the same.
  if (staged && same && size === stat.size && seen.mtimeNs < state.indexNs) return true;
  const id = hashTreeFile(state.frozen.root, path, tree.blob);
  // One too large to hash is taken as unchanged until its size says otherwise.
  return id === tree.blob || (id === null && first && staged && size === stat.size);
}

/** A changed executable bit, which no line shows. */
function markMode(state: State, path: RepoPath, seen: Seen): void {
  const mode = state.tree.get(path)?.mode;
  const flipped =
    state.filemode &&
    seen.kind === "file" &&
    mode !== "120000" &&
    seen.executable !== (mode === "100755");
  if (flipped) state.modes.add(path);
  else state.modes.delete(path);
}

/**
 * Looks at one path without reading it into memory, and says whether its lines have to be read:
 * it is a tracked plain file that differs from the tip, or one the tip lacks.
 */
function inspect(
  state: State,
  path: RepoPath,
  deleted: RepoPath[],
  folders: Folders,
): Differs | null {
  const { root, diff } = state.frozen;
  const tree = state.tree.get(path);
  const entry = state.index.get(path);
  // A submodule is a folder here and a commit id in the tree; its own repository reviews it. git
  // is told not to look at a skipped file, so the draft does not either.
  const unknown = tree === undefined && entry === undefined;
  if (unknown || tree?.mode === "160000" || entry?.skip === true) {
    unsee(state, path);
    return null;
  }
  const seen = lookAt(root, path, folders);
  const stamp = `${entry === undefined} ${seen.kind === "absent" ? "absent" : seen.stamp}`;
  const before = state.stamps.get(path);
  if (before === stamp) return null;
  state.stamps.set(path, stamp);
  state.removed.delete(path);
  if (seen.kind === "absent") {
    state.modes.delete(path);
    if (tree === undefined) forget(state, path);
    else if (SECRET.test(path)) name(state, path, "secret");
    else deleted.push(path);
    return null;
  }
  // Out of the index, what is there is the user's own, whatever the tip once had: its contents are
  // never read. What the tip had is drafted as removed, from the tip's own lines.
  if (entry === undefined) {
    state.modes.delete(path);
    if (tree === undefined) name(state, path, "untracked");
    else {
      state.removed.add(path);
      if (SECRET.test(path)) forget(state, path);
      else deleted.push(path);
    }
    return null;
  }
  markMode(state, path, seen);
  if (tree?.mode === "120000") {
    const target = seen.kind === "link" ? linkTarget(root, path) : null;
    if (target !== null && blobId(target, diff.tip) === tree.blob) forget(state, path);
    else name(state, path, "link");
    return null;
  }
  if (seen.kind !== "file") {
    name(state, path, seen.kind);
    return null;
  }
  if (unchanged(state, path, seen, before === undefined)) {
    forget(state, path);
    return null;
  }
  if (SECRET.test(path)) {
    name(state, path, "secret");
    return null;
  }
  return { path, seen, first: before === undefined };
}

/** The tip's bytes for paths it has, read once; the plan's diff holds those of its own files. */
async function tipBytes(state: State, paths: readonly RepoPath[]): Promise<void> {
  const { root, diff } = state.frozen;
  const wanted: RepoPath[] = [];
  for (const path of paths) {
    if (!state.tree.has(path) || state.tipBytes.has(path)) continue;
    const planned = diff.textFiles.get(path)?.tip?.bytes;
    if (planned === undefined) wanted.push(path);
    else state.tipBytes.set(path, planned);
  }
  const ask = async (some: readonly RepoPath[]): Promise<void> => {
    for (const [path, bytes] of await blobsAt(root, diff.tip, some)) {
      state.tipBytes.set(path, bytes);
    }
  };
  // One name git's batch cannot take or give fails all of it, so then they are asked for singly.
  await ask(wanted).catch(async () => {
    for (const path of wanted) await ask([path]).catch(() => name(state, path, "unreadable"));
  });
}

/** Whether the tip's side of a path is at hand, or there is none to have. */
function hasTip(state: State, path: RepoPath): boolean {
  return !state.tree.has(path) || state.tipBytes.has(path);
}

/** The rows the plan has for a file: its own, or the tip's lines when no commit touches it. */
function plannedOf(state: State, path: RepoPath): FileRows {
  const { plan, diff } = state.frozen;
  const file = diff.textFiles.get(path);
  if (file !== undefined) return plannedRows(plan, diff, file);
  return plainRows(path, splitLines(state.tipBytes.get(path) ?? ""));
}

/**
 * What was on the page before this plan, for lines it shows that the plan lacks to keep their
 * names. It carries names only, not the commits of the version before.
 */
function shownBefore(state: State, path: RepoPath): FileRows | null {
  const before = state.frozen.diff.lineage?.get(path);
  if (before === undefined) return null;
  const rows = before.rows.flatMap((row) =>
    row.op === "-" ? [] : [{ op: " " as const, id: row.id, text: row.text }],
  );
  return { path, nextId: before.nextId, rows };
}

/** Folds the text now on disk, or a deletion, into the file's rows. */
function place(state: State, path: RepoPath, text: string | null): void {
  const tip = state.tipBytes.get(path);
  if (tip !== undefined && unreadable(tip) !== null) {
    name(state, path, "binary");
    return;
  }
  if (state.whole.has(path)) {
    name(state, path, "not-shown");
    return;
  }
  const planned = plannedOf(state, path);
  const lines = text === null ? [] : splitLines(text);
  const next = stepRows(
    planned,
    state.rows.get(path) ?? shownBefore(state, path) ?? planned,
    lines,
  );
  const same =
    text !== null && linesAt(planned.rows, EVERY_COMMIT).join("") === text && state.tree.has(path);
  forget(state, path);
  if (same) return;
  state.rows.set(path, next);
  if (text === null) state.gone.add(path);
}

/** Reads one file that differs and places it; "again" when it was in the middle of a write. */
function readOne(state: State, { path, seen }: Differs): "again" | null {
  const { root } = state.frozen;
  const attr = state.attributes.get(path);
  if (attr?.filtered === true) {
    // Its bytes never match what git stores, so a file git has not seen change since is only told
    // apart by its stat: one that differs there is named.
    name(state, path, "filtered");
    return null;
  }
  if (seen.size > MAX_FILE_BYTES) {
    name(state, path, "too-big");
    return null;
  }
  const found = readTreeFile(root, path, MAX_FILE_BYTES);
  if (found.kind === "changing") return "again";
  if (found.kind === "absent") {
    if (state.tree.has(path)) place(state, path, null);
    else forget(state, path);
    return null;
  }
  if (found.kind !== "bytes") {
    name(state, path, found.kind);
    return null;
  }
  const tip = state.tipBytes.get(path);
  if (found.bytes.length === 0 && (tip?.length ?? 0) > 0 && !state.emptied.has(path)) {
    state.emptied.add(path);
    return "again";
  }
  state.emptied.delete(path);
  const converts = attr?.text !== false && (state.converts || attr?.eol === "crlf");
  let disk = found.bytes.toString("latin1");
  // Checkout writes the blob's id into "$Id$", and git takes it out again.
  if (attr?.ident === true) disk = disk.replaceAll(/\$Id:[^$\n]*\$/g, "$$Id$$");
  const text = storedText(disk, tip ?? "", converts);
  const why = unreadable(text);
  if (why !== null) name(state, path, why === "binary" ? "binary" : "too-big");
  else if (text === tip) forget(state, path);
  else place(state, path, text);
  return null;
}

/** Reads the files that differ and places them. Answers with those to look at again. */
async function read(state: State, differs: readonly Differs[], deleted: readonly RepoPath[]) {
  const { root } = state.frozen;
  const unasked = differs.map((d) => d.path).filter((p) => !state.attributes.has(p));
  for (const [path, found] of await attributesOf(root, unasked)) state.attributes.set(path, found);
  await tipBytes(state, [...differs.map((d) => d.path), ...deleted]);
  const retry: RepoPath[] = [];
  for (const differ of differs) {
    const { path } = differ;
    if (!hasTip(state, path)) continue;
    if (guarded(state, path, () => readOne(state, differ)) === "again") {
      state.stamps.delete(path);
      retry.push(path);
    }
  }
  for (const path of deleted) {
    if (hasTip(state, path)) guarded(state, path, () => place(state, path, null));
  }
  return retry;
}

/** A drafted file as git would have it, with the plan's commits as base; null if on neither side. */
function draftedFile(state: State, path: RepoPath, file: FileRows): TextFile | null {
  const { diff } = state.frozen;
  const old = diff.textFiles.get(path);
  const tree = state.tree.get(path);
  const base =
    old !== undefined
      ? old.base
      : tree === undefined || tree.mode === "120000" || tree.mode === "160000"
        ? null
        : {
            entry: { mode: tree.mode, blob: tree.blob },
            lines: splitLines(state.tipBytes.get(path) ?? ""),
          };
  const bytes = linesAt(file.rows, EVERY_COMMIT).join("");
  const entry = old?.tip?.entry ?? { mode: "100644" as const, blob: placeholder(diff.tip) };
  const tip = state.gone.has(path) ? null : { entry, bytes };
  if (base === null && tip === null) return null;
  const hunks = storedHunks({ path, hunks: rowHunks(file.rows) }, base?.lines ?? []);
  if (typeof hunks === "string") throw new Error(`${path}: ${hunks}`);
  return { path, base, tip, hunks };
}

/** git's diff as it would be were the drafted files committed, with the plan's commits as base. */
function draftedDiff(state: State, rows: ReadonlyMap<RepoPath, FileRows>): Diff {
  const { diff } = state.frozen;
  const { stored: _stored, ...rest } = diff;
  const textFiles = new Map(diff.textFiles);
  const units = new Map<UnitId, Unit>(
    [...diff.units].filter(([, unit]) => unit.kind !== "hunk" || !rows.has(unit.path)),
  );
  for (const [path, file] of rows) {
    const next = draftedFile(state, path, file);
    if (next === null) {
      textFiles.delete(path);
      continue;
    }
    textFiles.set(path, next);
    for (const hunk of next.hunks) units.set(hunk.id, hunk);
  }
  // The draft is no commit, so its tip is a name no object has.
  return { ...rest, tip: placeholder(diff.tip), textFiles, units };
}

/** Some drafted files as units of a checked plan, with what each commit now says. */
function placing(
  state: State,
  rows: ReadonlyMap<RepoPath, FileRows>,
): Pick<DraftView, "files" | "commits"> {
  const { plan, diff } = state.frozen;
  const next = draftedDiff(state, rows);
  const made = draftPlan(
    { plan, diff, next, rows },
    { unplaced: "Not in a commit yet", dropEmpty: false },
  );
  const overlaid = withStoredFiles(next, made.file.files ?? []);
  if (typeof overlaid === "string") throw new Error(overlaid);
  const verdict = validatePlan(overlaid, serializePlanFile(made.file), {
    draft: true,
    frozen: true,
  });
  if (!verdict.ok) throw new Error(`the draft does not check: ${verdict.issues[0]?.kind}`);
  const byPath = new Map<RepoPath, { hunks: TextHunk[]; refs: DraftFile["refs"][number][] }>(
    [...rows.keys()].map((path) => [path, { hunks: [], refs: [] }]),
  );
  for (const unit of overlaid.units.values()) {
    if (unit.kind === "hunk") byPath.get(unit.path)?.hunks.push(unit);
  }
  for (const commit of verdict.plan.commits) {
    for (const ref of commit.refs) {
      const path = overlaid.units.get(ref.unit)?.path;
      if (path !== undefined) byPath.get(path)?.refs.push({ commit: commit.index, ref });
    }
  }
  const files = [...rows]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([path, file]): DraftFile => {
      const { hunks = [], refs = [] } = byPath.get(path) ?? {};
      const planned = plannedOf(state, path);
      const units = draftHunks(
        planned,
        file,
        hunks.sort((a, b) => a.oldStart - b.oldStart),
      );
      return { path, units, changed: changedLines(planned, file), refs };
    });
  return { files, commits: verdict.plan.commits.map(said) };
}

/** Whether a plan can hold a drafted file: an empty file added or removed has no line to take. */
function holds(state: State, path: RepoPath, file: FileRows): boolean {
  const next = draftedFile(state, path, file);
  return next === null || projectFile(next, () => true) === (next.tip?.bytes ?? null);
}

/**
 * The drafted files placed in the plan's commits. A file that cannot be placed, or that keeps the
 * others from being, is named instead and the rest are placed without it.
 */
function placedFiles(state: State): Pick<DraftView, "files" | "commits"> {
  for (const [path, file] of state.rows) {
    if (!guarded(state, path, () => holds(state, path, file))) name(state, path, "not-shown");
  }
  try {
    return placing(state, state.rows);
  } catch (error) {
    console.error(`draft of ${state.dir}:`, error instanceof Error ? error.message : error);
    // Adds the files by halves, keeping all that place together.
    const good = new Map<RepoPath, FileRows>();
    let placed = placing(state, good);
    const add = (some: readonly [RepoPath, FileRows][]): void => {
      try {
        placed = placing(state, new Map([...good, ...some]));
        for (const [path, file] of some) good.set(path, file);
      } catch {
        const [only] = some;
        if (some.length === 1 && only !== undefined) name(state, only[0], "not-shown");
        else {
          add(some.slice(0, some.length >> 1));
          add(some.slice(some.length >> 1));
        }
      }
    };
    add([...state.rows]);
    return placed;
  }
}

function said({ changes: _changes, ...commit }: ProjectedCommit): DraftCommit {
  return commit;
}

/** What the view is made from besides the lines: which files are drafted, gone or only named. */
function holding(state: State): string {
  return JSON.stringify([
    [...state.rows.keys()],
    [...state.gone],
    [...state.names],
    [...state.modes],
    [...state.removed],
    [...state.links],
    state.untracked,
  ]);
}

function namesOf(state: State): Pick<DraftView, "names" | "more"> {
  const only = new Map(state.names);
  for (const path of state.untracked) if (!only.has(path)) only.set(path, "untracked");
  for (const path of state.removed) only.set(path, "removed");
  for (const path of state.links.keys()) only.set(path, "submodule");
  const all: DraftName[] = [
    ...[...only].map(([path, why]) => ({ path, why })),
    ...[...state.modes].filter((p) => !only.has(p)).map((path) => ({ path, why: "mode" as const })),
  ].sort((a, b) => (a.path < b.path ? -1 : 1));
  return { names: all.slice(0, MAX_NAMES), more: Math.max(0, all.length - MAX_NAMES) };
}

/** What changed since the change before, or null when nothing did. */
function changeOf(state: State, view: DraftView): DraftChange | null {
  const { sent } = state;
  const status = `${view.state} ${view.reason ?? ""}`;
  const files = view.files.filter((f) => sent.files.get(f.path) !== JSON.stringify(f));
  const present = new Set(view.files.map((f) => f.path));
  const gone = [...sent.files.keys()].filter((path) => !present.has(path));
  const names = JSON.stringify([view.names, view.more]);
  const commits = JSON.stringify(view.commits);
  if (status === sent.state && files.length === 0 && gone.length === 0) {
    if (names === sent.names && commits === sent.commits) return null;
  }
  for (const file of files) sent.files.set(file.path, JSON.stringify(file));
  for (const path of gone) sent.files.delete(path);
  sent.state = status;
  sent.names = names;
  sent.commits = commits;
  state.told ||= view.state === "live";
  return { ...view, files, gone };
}

/** Which submodules are checked out at another commit than the tip has. */
async function submodules(state: State): Promise<void> {
  state.links.clear();
  for (const [path, { mode, blob }] of state.tree) {
    if (mode !== "160000") continue;
    const at = await submoduleHead(state.frozen.root, path);
    if (at !== null && at !== blob) state.links.set(path, at);
  }
}

/** A copy of what a finish works from, as this read left it. */
function snapshotOf(state: State): Copy {
  const named = [...(state.view?.names ?? [])];
  return {
    view: state.view,
    rows: new Map(state.rows),
    gone: [...state.gone],
    stamps: new Map(
      named.flatMap(({ path }): [RepoPath, string][] => {
        const seen = guarded(state, path, () => lookAt(state.frozen.root, path));
        return seen === null || seen.kind === "absent" ? [] : [[path, seen.stamp]];
      }),
    ),
    links: new Map(state.links),
  };
}

async function scan(state: State, paths: readonly RepoPath[] | null) {
  const { frozen } = state;
  const full = paths === null || !state.swept;
  const found = await treeState(frozen.root, state.gitDir, frozen.branch, frozen.diff.tip, full);
  state.busySince = found === "busy" ? (state.busySince ?? Date.now()) : null;
  // A lock this old is one a dead git left, so the tree is read under it.
  if (state.busySince !== null && Date.now() - state.busySince < BUSY_MS) {
    return { change: null, retry: { paths } };
  }
  const at = found === "busy" ? "ok" : found;
  if (at !== "ok") {
    // The tree shows something else for now: keep the files last seen, and look again in full later.
    state.swept = false;
    state.stamps.clear();
    // Before any read, the commits are the plan's: a view of none would take every one of them off
    // the page, and the reader's messages off their commits.
    const commits = state.frozen.plan.commits.map(said);
    const last = state.view ?? { files: [], commits, names: [], more: 0 };
    const view: DraftView = { ...last, state: "paused", reason: PAUSED[at] };
    state.view = view;
    return { change: changeOf(state, view), retry: null };
  }
  if (full) await submodules(state);
  const deleted: RepoPath[] = [];
  const differs: Differs[] = [];
  const folders: Folders = new Map();
  for (const path of await candidates(state, paths)) {
    const changed = guarded(state, path, () => inspect(state, path, deleted, folders));
    if (changed !== null) differs.push(changed);
  }
  const unsettled = await read(state, differs, deleted);
  let retry: Retry | null = unsettled.length === 0 ? null : { paths: unsettled };
  // git may have let go of a file while it was being read, and then its lines are not to be shown.
  if (differs.length > 0 && (indexWritten(state.gitDir)?.stamp ?? "") !== state.indexStamp) {
    const now = await indexEntries(frozen.root);
    for (const { path } of differs) {
      if (now.has(path)) continue;
      name(state, path, "untracked");
      state.stamps.delete(path);
    }
    retry = { paths: null };
  }
  // Placing costs far more than looking, so a sweep that found nothing new keeps what it had.
  const last = state.view;
  if (last?.state === "live" && differs.length === 0 && holding(state) === state.placed) {
    return { change: null, retry };
  }
  const view: DraftView = { state: "live", ...placedFiles(state), ...namesOf(state) };
  // Placing may name a file it cannot take.
  state.placed = holding(state);
  state.view = view;
  const change = changeOf(state, view);
  if (change !== null) writeSavedDraft(state.dir, state.version, { files: state.rows });
  return { change, retry };
}

const states = new Map<string, State>();

async function handle(request: ScanRequest): Promise<ScanReply> {
  const { job, key, dir, version, paths } = request;
  try {
    let state = states.get(key);
    if (state === undefined || state.version !== version) {
      state = await open(dir, version);
      states.set(key, state);
    }
    const fresh = !state.told;
    const scanned = await scan(state, paths);
    const snapshot = request.snapshot ? { snapshot: snapshotOf(state) } : {};
    return { job, ok: true, fresh, gitDir: state.gitDir, ...scanned, ...snapshot };
  } catch (error) {
    // Start over next time, from the saved rows.
    states.delete(key);
    return { job, ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

let queue: Promise<void> = Promise.resolve();
parentPort?.on("message", (request: ScanRequest | CloseRequest) => {
  queue = queue.then(async () => {
    if (request.type === "close") states.delete(request.key);
    else parentPort?.postMessage(await handle(request));
  });
});
