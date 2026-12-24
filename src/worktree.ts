/**
 * The working tree of a repository under review, read and watched. A branch can commit anything, so
 * nothing here follows a link, opens a pipe or device for more than a look, or runs anything. A
 * path is git's bytes held as latin1, and reaches the file system as those bytes.
 */
import { createHash } from "node:crypto";
import {
  type BigIntStats,
  closeSync,
  constants,
  type FSWatcher,
  fstatSync,
  lstatSync,
  openSync,
  readlinkSync,
  readSync,
  realpathSync,
  type Stats,
  watch,
} from "node:fs";
import { isPlanPath } from "./diff.ts";
import type { RepoPath, Sha } from "./types.ts";

/** A file larger than this is compared by size alone, never read. */
const MAX_HASHED_BYTES = 32_000_000;
const CHUNK = 1 << 16;

export type Seen =
  | {
      readonly kind: "file";
      /** Changes whenever the file's content can have: size, times and inode. */
      readonly stamp: string;
      readonly size: number;
      readonly executable: boolean;
      /** As the index keeps them: "seconds:nanoseconds", and the low 32 bits of the other two. */
      readonly indexed: {
        readonly mtime: string;
        readonly ctime: string;
        readonly ino: number;
        readonly size: number;
      };
      /** The same modification time in nanoseconds. */
      readonly mtimeNs: bigint;
    }
  | { readonly kind: "link"; readonly stamp: string }
  /** A pipe, socket, device or folder where a file is expected. */
  | { readonly kind: "special"; readonly stamp: string }
  | { readonly kind: "absent" };

/** The path's bytes under the root, whose own name is the user's and may be any string. */
function under(root: string, path: string): Buffer {
  return Buffer.concat([Buffer.from(`${root}/`), Buffer.from(path, "latin1")]);
}

function entryAt(path: Buffer): BigIntStats | null {
  try {
    return lstatSync(path, { bigint: true });
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    }
    throw error;
  }
}

/** "link" when a folder on the way is a link, "absent" when one is missing or is no folder. */
type Way = "ok" | "link" | "absent";

/** Folders already looked at, to be trusted only for the length of one read of the tree. */
export type Folders = Map<string, Way>;

function parents(root: string, path: RepoPath, known?: Folders): Way {
  for (let at = path.indexOf("/"); at !== -1; at = path.indexOf("/", at + 1)) {
    const folder = path.slice(0, at);
    let way = known?.get(folder);
    if (way === undefined) {
      const entry = entryAt(under(root, folder));
      way = entry === null ? "absent" : entry.isSymbolicLink() ? "link" : "ok";
      if (way === "ok" && entry?.isDirectory() === false) way = "absent";
      known?.set(folder, way);
    }
    if (way !== "ok") return way;
  }
  return "ok";
}

const seconds = (ns: bigint): string => `${ns / 1_000_000_000n}:${ns % 1_000_000_000n}`;
const low = (n: bigint): number => Number(BigInt.asUintN(32, n));

/** What is at the path itself, without opening anything. */
export function lookAt(root: string, path: RepoPath, known?: Folders): Seen {
  const way = parents(root, path, known);
  if (way === "absent") return { kind: "absent" };
  if (way === "link") return { kind: "link", stamp: "through a link" };
  const entry = entryAt(under(root, path));
  if (entry === null) return { kind: "absent" };
  const stamp = `${entry.size}:${entry.mtimeNs}:${entry.ctimeNs}:${entry.ino}:${entry.mode}`;
  if (entry.isSymbolicLink()) return { kind: "link", stamp };
  if (!entry.isFile()) return { kind: "special", stamp };
  return {
    kind: "file",
    stamp,
    size: Number(entry.size),
    executable: (entry.mode & 0o100n) !== 0n,
    indexed: {
      mtime: seconds(entry.mtimeNs),
      ctime: seconds(entry.ctimeNs),
      ino: low(entry.ino),
      size: low(entry.size),
    },
    mtimeNs: entry.mtimeNs,
  };
}

/** A link's own target, as git would store it, or null when the path is no plain link. */
export function linkTarget(root: string, path: RepoPath): Buffer | null {
  if (parents(root, path) !== "ok") return null;
  try {
    return readlinkSync(under(root, path), { encoding: "buffer" });
  } catch {
    return null;
  }
}

export type Read =
  | { readonly kind: "bytes"; readonly bytes: Buffer }
  /** It changed while being read, so what was read may never have been on disk. */
  | { readonly kind: "changing" }
  | { readonly kind: "too-big"; readonly size: number }
  | { readonly kind: "link" | "special" | "absent" | "unreadable" };

/**
 * macOS refuses a path with a link anywhere in it under O_NOFOLLOW_ANY, which Node passes on but
 * does not name. It may not be combined with O_NOFOLLOW.
 */
const NO_LINKS = process.platform === "darwin" ? 0x20000000 : constants.O_NOFOLLOW;
const OPEN = constants.O_RDONLY | NO_LINKS | constants.O_NONBLOCK;

/** Why an open failed, as what is at the path. */
function refused(error: unknown, path: Buffer): Read {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  if (code === "ENOENT" || code === "ENOTDIR") return { kind: "absent" };
  if (code === "ELOOP" || code === "EMLINK") return { kind: "link" };
  // A socket or a device with nothing behind it fails with a code that differs by system.
  return entryAt(path)?.isFile() === false ? { kind: "special" } : { kind: "unreadable" };
}

/** Whether the open file is the one at the path, which only Linux can be asked. */
function isAt(fd: number, path: Buffer): boolean {
  if (process.platform !== "linux") return true;
  return readlinkSync(`/proc/self/fd/${fd}`, { encoding: "buffer" }).equals(path);
}

/**
 * Opens a plain file of the tree and hands it to `use`, without blocking and without following a
 * link. A folder swapped for a link after the check of the folders is caught by the open itself on
 * macOS, and on Linux by asking where the open file is. The root may be reached through links, so
 * it is resolved first. Elsewhere only the check before the open guards the folders.
 */
function opened<T>(root: string, path: RepoPath, use: (fd: number, at: Stats) => T): T | Read {
  const way = parents(root, path);
  if (way !== "ok") return { kind: way };
  const file = under(realpathSync(root), path);
  let fd: number;
  try {
    fd = openSync(file, OPEN);
  } catch (error) {
    return refused(error, file);
  }
  try {
    if (!isAt(fd, file)) return { kind: "link" };
    const at = fstatSync(fd);
    return at.isFile() ? use(fd, at) : { kind: "special" };
  } finally {
    closeSync(fd);
  }
}

function changedSince(fd: number, before: Stats): boolean {
  const after = fstatSync(fd);
  return after.size !== before.size || after.mtimeMs !== before.mtimeMs;
}

/** The file's bytes, when it is a plain file of at most `most` bytes that holds still. */
export function readTreeFile(root: string, path: RepoPath, most: number): Read {
  return opened<Read>(root, path, (fd, at) => {
    if (at.size > most) return { kind: "too-big", size: at.size };
    // One byte more than it has, to notice it growing.
    const bytes = Buffer.alloc(at.size + 1);
    let filled = 0;
    while (filled < bytes.length) {
      const read = readSync(fd, bytes, filled, bytes.length - filled, filled);
      if (read === 0) break;
      filled += read;
    }
    if (filled !== at.size || changedSince(fd, at)) return { kind: "changing" };
    return { kind: "bytes", bytes: bytes.subarray(0, filled) };
  });
}

/** git's id for these bytes as a blob, in the repository's hash. */
export function blobId(bytes: Buffer, like: Sha): string {
  const hash = createHash(like.length === 64 ? "sha256" : "sha1");
  return hash.update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/** git's blob id of a plain file read in pieces, or null when it cannot be had that way. */
export function hashTreeFile(root: string, path: RepoPath, like: Sha): string | null {
  const found = opened<{ readonly kind: "id"; readonly id: string } | Read>(
    root,
    path,
    (fd, at) => {
      if (at.size > MAX_HASHED_BYTES) return { kind: "too-big", size: at.size };
      const hash = createHash(like.length === 64 ? "sha256" : "sha1").update(`blob ${at.size}\0`);
      const chunk = Buffer.alloc(CHUNK);
      let filled = 0;
      for (let read = 1; read > 0 && filled <= at.size; filled += read) {
        read = readSync(fd, chunk, 0, CHUNK, filled);
        hash.update(chunk.subarray(0, read));
      }
      if (filled !== at.size || changedSince(fd, at)) return { kind: "changing" };
      return { kind: "id", id: hash.digest("hex") };
    },
  );
  return found.kind === "id" ? found.id : null;
}

/** Files of git's own whose change means the branch, the index or an operation moved. */
const GIT_STATE =
  /^(HEAD|index|ORIG_HEAD|packed-refs|logs\/HEAD|refs\/heads|MERGE_HEAD|CHERRY_PICK_HEAD|REVERT_HEAD|rebase-(merge|apply))(\/|$)/;

export type TreeWatch = {
  /**
   * Watches the git folder too, once it is known. The watch of the tree stays up: a new one takes
   * a moment to start hearing, and a save in that moment would wait for the sweep.
   */
  addGitDir(gitDir: string): void;
  close(): void;
};

export type WatchOptions = {
  /** How long the tree must be quiet before a change is reported, and at most how long after one. */
  readonly settleMs: number;
  readonly ceilingMs: number;
  /** How often to say everything may have changed, for what events miss. */
  readonly sweepMs: number;
  /** Whether fs.watch can watch a whole tree here; false leaves the sweep alone to find changes. */
  readonly recursive: boolean;
};

/**
 * Says which paths may have changed, in batches: a set of paths, or null when anything may have.
 * Events are hints only, so whoever hears this reads the files again.
 */
export function watchTree(
  root: string,
  gitDir: string | null,
  changed: (paths: readonly RepoPath[] | null) => void,
  options: WatchOptions,
): TreeWatch {
  const paths = new Set<RepoPath>();
  let all = false;
  let quiet: NodeJS.Timeout | undefined;
  let ceiling: NodeJS.Timeout | undefined;
  const flush = (): void => {
    clearTimeout(quiet);
    clearTimeout(ceiling);
    ceiling = undefined;
    const batch = all ? null : [...paths];
    all = false;
    paths.clear();
    changed(batch);
  };
  const note = (path: RepoPath | null): void => {
    if (path === null) all = true;
    else paths.add(path);
    clearTimeout(quiet);
    quiet = setTimeout(flush, options.settleMs);
    ceiling ??= setTimeout(flush, options.ceilingMs);
  };
  const heard = (name: string | null): void => {
    if (name === null || name === "") {
      note(null);
      return;
    }
    if (name === ".follow-me" || name.startsWith(".follow-me/")) return;
    if (name === ".git" || name.startsWith(".git/")) {
      if (GIT_STATE.test(name.slice(".git/".length))) note(null);
      return;
    }
    // A repository inside this one keeps its own git folder, which says nothing about ours.
    if (name.includes("/.git/") || name.endsWith("/.git")) return;
    note(isPlanPath(name) ? name : null);
  };
  const watchers: FSWatcher[] = [];
  const follow = (dir: string, recursive: boolean, on: (name: string | null) => void): void => {
    try {
      const watcher = watch(dir, { recursive, encoding: "buffer" }, (_event, name) =>
        on(name === null ? null : name.toString("latin1")),
      );
      // A watcher that fails leaves the sweep to find what it would have.
      watcher.on("error", () => watcher.close());
      watchers.push(watcher);
    } catch {
      // Out of watches, or the folder is gone: the sweep covers it.
    }
  };
  if (options.recursive) follow(root, true, heard);
  // A linked worktree keeps HEAD and its index outside the tree.
  const addGitDir = (dir: string): void =>
    follow(dir, false, (name) => {
      if (name === null || GIT_STATE.test(name)) note(null);
    });
  if (gitDir !== null) addGitDir(gitDir);
  const sweep = setInterval(() => note(null), options.sweepMs);
  return {
    addGitDir,
    close: () => {
      clearInterval(sweep);
      clearTimeout(quiet);
      clearTimeout(ceiling);
      for (const watcher of watchers) watcher.close();
    },
  };
}
