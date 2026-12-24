import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { link, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { isFileMode, isRepoPath, isSha, neededBlobs, parseDiff, splitLines } from "./diff.ts";
import type { ValidPlan } from "./plan.ts";
import type { Diff, Entry, FileMode, RepoPath, Sha, TextFile, TreeChange } from "./types.ts";

export class GitError extends Error {
  override readonly name = "GitError";
  readonly args: readonly string[];
  /** git's exit status, or null when it did not run or was killed. */
  readonly status: number | null;
  constructor(args: readonly string[], stderr: string, status: number | null = null) {
    super(`git ${args.join(" ")}: ${stderr}`);
    this.args = args;
    this.status = status;
  }
}

type RunOptions = {
  readonly input?: Buffer | string;
  readonly env?: Record<string, string>;
  /** Milliseconds after which git is killed; without it, it may run as long as it likes. */
  readonly timeout?: number;
};

function git(repo: string, args: readonly string[], opts: RunOptions = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      args,
      {
        cwd: repo,
        encoding: "buffer",
        maxBuffer: 1 << 30,
        env: { ...process.env, ...opts.env },
        ...(opts.timeout === undefined ? {} : { timeout: opts.timeout, killSignal: "SIGKILL" }),
      },
      (error, stdout, stderr) => {
        if (error) {
          const status = typeof error.code === "number" ? error.code : null;
          reject(new GitError(args, stderr.toString("utf8").trim() || error.message, status));
        } else resolve(stdout);
      },
    );
    // git can exit before reading its input (a bad ref, a missing repo). On Linux the
    // pending write then fails with EPIPE; the callback above already carries git's
    // real error, so that write failure is noise.
    child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.stdin?.end(opts.input ?? "");
  });
}

/** A pipe where git expects a file would leave it waiting for ever. */
const LOOK_TIMEOUT_MS = 10_000;

/**
 * A question about a repository whose working tree is being watched. None of these runs a filter or
 * a hook; fsmonitor, which names a program, is off, and no lock is taken on the index.
 */
function look(repo: string, args: readonly string[], opts: RunOptions = {}): Promise<Buffer> {
  return git(repo, ["-c", "core.fsmonitor=false", ...args], {
    ...opts,
    env: { GIT_OPTIONAL_LOCKS: "0", ...opts.env },
    timeout: LOOK_TIMEOUT_MS,
  });
}

async function gitText(repo: string, args: readonly string[], opts?: RunOptions): Promise<string> {
  return (await git(repo, args, opts)).toString("utf8").trim();
}

function toSha(s: string, what: string): Sha {
  if (!isSha(s)) throw new Error(`expected an object id for ${what}, got "${s}"`);
  return s;
}

/**
 * The commit `ref` names. git reads a bare name as a tag before it reads it as a branch, and a
 * fetch brings tags along, so a tag called "main" would become the base and hide files. A name is
 * a branch here, else a remote's branch, else whatever git makes of it. A full object id is
 * itself, whatever branch carries the same name.
 */
export async function resolveCommit(repo: string, ref: string): Promise<Sha> {
  if (!isSha(ref)) {
    for (const branch of [`refs/heads/${ref}`, `refs/remotes/${ref}`]) {
      const found = await resolveOptional(repo, `${branch}^{commit}`);
      if (found !== null) return found;
    }
  }
  return toSha(
    await gitText(repo, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]),
    ref,
  );
}

async function resolveOptional(repo: string, ref: string): Promise<Sha | null> {
  try {
    return toSha(
      await gitText(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", ref]),
      ref,
    );
  } catch (error) {
    if (error instanceof GitError) return null;
    throw error;
  }
}

/** The ref refs/heads/<name> points at, or null when there is no such branch. */
export function branchHead(repo: string, name: string): Promise<Sha | null> {
  return resolveOptional(repo, `refs/heads/${name}`);
}

export async function treeOf(repo: string, rev: string): Promise<Sha> {
  return toSha(
    await gitText(repo, ["rev-parse", "--verify", "--end-of-options", `${rev}^{tree}`]),
    `${rev}^{tree}`,
  );
}

export async function repoRoot(repo: string): Promise<string> {
  return gitText(repo, ["rev-parse", "--show-toplevel"]);
}

export async function currentBranch(repo: string): Promise<string | null> {
  try {
    // Not --short, which says "heads/x" when a tag is also called x.
    const ref = await gitText(repo, ["symbolic-ref", "--quiet", "HEAD"]);
    return ref.replace(/^refs\/heads\//, "");
  } catch (error) {
    if (error instanceof GitError) return null;
    throw error;
  }
}

/** Each branch checked out in some worktree of the repo, mapped to that worktree's path. */
export async function checkedOutBranches(repo: string): Promise<Map<string, string>> {
  const out = (await git(repo, ["worktree", "list", "--porcelain", "-z"])).toString("utf8");
  const found = new Map<string, string>();
  let path = "";
  for (const field of out.split("\0")) {
    if (field.startsWith("worktree ")) path = field.slice("worktree ".length);
    if (field.startsWith("branch refs/heads/"))
      found.set(field.slice("branch refs/heads/".length), path);
  }
  return found;
}

export async function branchExists(repo: string, name: string): Promise<boolean> {
  return (await branchHead(repo, name)) !== null;
}

export async function defaultBaseRef(repo: string): Promise<string> {
  for (const name of ["main", "master"]) {
    if ((await resolveOptional(repo, `refs/heads/${name}`)) !== null) return name;
  }
  throw new Error("neither main nor master exists; pass --base <ref>");
}

/**
 * cat-file --batch reads one name per line and drops a CR before the newline, so a name holding
 * either would be answered with another object. NUL-delimited output needs git 2.41, newer than
 * follow-me otherwise needs, so such a name is refused.
 */
const BREAKS_THE_LINE = /\n|\r$/;

/** The object named by each spec, in order, as latin1; throws when one is not of that type. */
async function catBatch(
  repo: string,
  specs: readonly string[],
  type: "blob" | "tree" = "blob",
): Promise<string[]> {
  if (specs.length === 0) return [];
  const broken = specs.find((spec) => BREAKS_THE_LINE.test(spec));
  if (broken !== undefined) {
    const name = JSON.stringify(Buffer.from(broken, "latin1").toString("utf8"));
    throw new GitError(["cat-file", "--batch"], `cannot read ${name}: the name has a line break`);
  }
  const input = Buffer.from(`${specs.join("\n")}\n`, "latin1");
  const out = await git(repo, ["cat-file", "--batch"], { input });
  const blobs: string[] = [];
  let at = 0;
  for (const spec of specs) {
    const nl = out.indexOf(0x0a, at);
    const header = out.subarray(at, nl).toString("latin1");
    const m = /^([0-9a-f]+) (blob|tree) (\d+)$/.exec(header);
    if (nl === -1 || m === null || m[2] !== type || (isSha(spec) && m[1] !== spec)) {
      throw new Error(`cat-file returned "${header}" for ${spec}`);
    }
    const size = Number(m[3]);
    blobs.push(out.subarray(nl + 1, nl + 1 + size).toString("latin1"));
    at = nl + 1 + size + 1;
  }
  return blobs;
}

/** The mode and blob of a name in a raw tree object, or null when the tree lacks it. */
function entryIn(tree: string, name: string, shaBytes: number): Entry | null {
  for (let at = 0; at < tree.length; ) {
    const end = tree.indexOf("\0", at);
    if (end === -1) break;
    const header = tree.slice(at, end);
    const space = header.indexOf(" ");
    at = end + 1 + shaBytes;
    if (header.slice(space + 1) !== name) continue;
    const mode = header.slice(0, space);
    const blob = Buffer.from(tree.slice(end + 1, at), "latin1").toString("hex");
    return isFileMode(mode) ? { mode, blob: toSha(blob, name) } : null;
  }
  return null;
}

/**
 * A text file that base and tip hold alike, as a diff would show it had it changed, with no hunks.
 * Null when they differ, or it is not a plain file in both.
 */
export async function unchangedFile(
  repo: string,
  base: Sha,
  tip: Sha,
  path: RepoPath,
): Promise<TextFile | null> {
  const slash = path.lastIndexOf("/");
  const dir = slash === -1 ? "" : path.slice(0, slash);
  const name = path.slice(slash + 1);
  const entries: (Entry | null)[] = [];
  for (const commit of [base, tip]) {
    let tree: string;
    try {
      [tree = ""] = await catBatch(repo, [`${commit}:${dir}`], "tree");
    } catch {
      return null;
    }
    entries.push(entryIn(tree, name, commit.length / 2));
  }
  const [before = null, after = null] = entries;
  if (before === null || after === null) return null;
  if (before.blob !== after.blob || before.mode !== after.mode) return null;
  if (before.mode !== "100644" && before.mode !== "100755") return null;
  const [bytes = ""] = await catBatch(repo, [before.blob]);
  if (bytes.includes("\0")) return null;
  return {
    path,
    base: { entry: before, lines: splitLines(bytes) },
    tip: { entry: after, bytes },
    hunks: [],
  };
}

async function catBlobs(repo: string, shas: readonly Sha[]): Promise<Map<Sha, string>> {
  const blobs = await catBatch(repo, shas);
  return new Map(shas.map((sha, i) => [sha, blobs[i] ?? ""]));
}

/** Each path's bytes at the commit, as latin1. */
export async function blobsAt(
  repo: string,
  commit: Sha,
  paths: readonly RepoPath[],
): Promise<Map<RepoPath, string>> {
  const blobs = await catBatch(
    repo,
    paths.map((p) => `${commit}:${p}`),
  );
  return new Map(paths.map((p, i) => [p, blobs[i] ?? ""]));
}

function pathList(out: Buffer): Set<RepoPath> {
  return new Set(
    out
      .toString("latin1")
      .split("\0")
      .filter((p) => isRepoPath(p)),
  );
}

/** Every file path in the commit's tree. */
export async function pathsAt(repo: string, commit: Sha): Promise<Set<RepoPath>> {
  return pathList(await git(repo, ["ls-tree", "-r", "-z", "--name-only", commit]));
}

/**
 * Paths whose content differs between the commit and `to`: another commit, or with null the
 * working tree and index. Untracked files are not listed.
 */
export async function pathsChanged(
  repo: string,
  from: Sha,
  to: Sha | null,
): Promise<Set<RepoPath>> {
  const target = to === null ? [] : [to];
  return pathList(
    await git(repo, ["diff", "--name-only", "-z", ...DIFF_FLAGS, from, ...target, "--"]),
  );
}

/**
 * Index entries at or under `dir`, in any letter case, because a disk that ignores case reads
 * them as `dir`. GIT_LITERAL_PATHSPECS would take the magic for part of the name and match
 * nothing, so it is turned off here.
 */
export async function trackedUnder(repo: string, dir: string): Promise<string[]> {
  const out = await git(repo, ["ls-files", "-z", "--full-name", "--", `:(top,icase)${dir}`], {
    env: { GIT_LITERAL_PATHSPECS: "0" },
  });
  return out
    .toString("utf8")
    .split("\0")
    .filter((path) => path !== "");
}

export type GrepMatch = { readonly path: RepoPath; readonly line: number; readonly text: string };

/**
 * Lines of the commit's tree, not the working tree, that match any of the POSIX extended
 * patterns, in files matching the pathspecs. Binary files are skipped.
 */
export async function grepTip(
  repo: string,
  commit: Sha,
  patterns: readonly string[],
  pathspecs: readonly string[],
): Promise<GrepMatch[]> {
  const args = [
    "grep",
    "-n",
    "-E",
    "-I",
    "-z",
    "--no-color",
    "--no-column",
    ...patterns.flatMap((p) => ["-e", p]),
    commit,
    "--",
    ...pathspecs,
  ];
  let out: Buffer;
  try {
    out = await git(repo, args);
  } catch (error) {
    // grep exits 1 when nothing matched.
    if (error instanceof GitError && error.status === 1) return [];
    throw error;
  }
  const prefix = `${commit}:`;
  return out
    .toString("latin1")
    .split("\n")
    .flatMap((record) => {
      const [name = "", line = "", ...text] = record.split("\0");
      const path = name.slice(prefix.length);
      if (!name.startsWith(prefix) || !isRepoPath(path) || !/^\d+$/.test(line)) return [];
      return [{ path, line: Number(line), text: text.join("\0") }];
    });
}

const DIFF_FLAGS = ["--no-renames", "--full-index", "--no-color", "--no-ext-diff", "--no-textconv"];

export async function loadDiff(repo: string, baseRef: string, tipRef: string): Promise<Diff> {
  const [tip, baseCommit] = await Promise.all([
    resolveCommit(repo, tipRef),
    resolveCommit(repo, baseRef),
  ]);
  const base = toSha(await gitText(repo, ["merge-base", baseCommit, tip]), "merge-base");
  const [baseTree, tipTree, raw, patch] = await Promise.all([
    treeOf(repo, base),
    treeOf(repo, tip),
    git(repo, ["diff", "--raw", "-z", "--no-abbrev", ...DIFF_FLAGS, base, tip]),
    git(repo, ["diff", "-U3", ...DIFF_FLAGS, base, tip]),
  ]);
  const rawZ = raw.toString("latin1");
  const patchText = patch.toString("latin1");
  const blobs = await catBlobs(repo, neededBlobs(rawZ, patchText));
  return parseDiff({ base, tip, baseTree, tipTree, rawZ, patch: patchText, blobs });
}

/**
 * Whether the configured user wrote every commit of base..tip, which is how follow-me tells its
 * author's own branch from one it is asked to review. False when no user.email is set.
 */
export async function isOwnWork(repo: string, base: Sha, tip: Sha): Promise<boolean> {
  const me = await gitText(repo, ["config", "--default=", "user.email"]);
  if (me === "") return false;
  const authors = await gitText(repo, ["log", "--format=%ae", `${base}..${tip}`]);
  const emails = authors.split("\n").filter((line) => line !== "");
  return emails.length > 0 && emails.every((email) => email === me);
}

/** "config" leaves signing to commit.gpgsign; "on" and "off" override it. */
export type SignMode = "config" | "on" | "off";

/** Whether commits written in this mode are signed, and with which gpg.format. */
export type Signing = { readonly on: boolean; readonly format: string };

export async function signing(repo: string, mode: SignMode): Promise<Signing> {
  const configured = await gitText(repo, [
    "config",
    "--type=bool",
    "--default=false",
    "commit.gpgsign",
  ]);
  const format = await gitText(repo, ["config", "--default=openpgp", "gpg.format"]);
  const on = mode === "config" ? configured === "true" : mode === "on";
  return { on, format };
}

export type WriteResult = {
  readonly kind: "created" | "updated" | "unchanged";
  readonly branch: string;
  readonly head: Sha;
  readonly commits: readonly Sha[];
};

export class BranchRefusedError extends Error {
  override readonly name = "BranchRefusedError";
}

type Identity = {
  readonly name: string;
  readonly email: string;
  readonly time: number;
  readonly tz: string;
};

async function identities(
  repo: string,
  commit: Sha,
): Promise<{ author: Identity; committer: Identity }> {
  const text = await gitText(repo, ["cat-file", "commit", commit]);
  const find = (role: string): Identity => {
    const m = new RegExp(`^${role} (.*) <(.*)> (\\d+) ([+-]\\d{4})$`, "m").exec(text);
    if (m === null) throw new Error(`commit ${commit} has no readable ${role} line`);
    return { name: m[1] ?? "", email: m[2] ?? "", time: Number(m[3]), tz: m[4] ?? "+0000" };
  };
  return { author: find("author"), committer: find("committer") };
}

function identityEnv(who: { author: Identity; committer: Identity }, back: number) {
  const date = (i: Identity) => `@${i.time - back} ${i.tz}`;
  return {
    GIT_AUTHOR_NAME: who.author.name,
    GIT_AUTHOR_EMAIL: who.author.email,
    GIT_AUTHOR_DATE: date(who.author),
    GIT_COMMITTER_NAME: who.committer.name,
    GIT_COMMITTER_EMAIL: who.committer.email,
    GIT_COMMITTER_DATE: date(who.committer),
  };
}

async function indexLine(
  repo: string,
  change: TreeChange,
  zero: string,
  env: Record<string, string>,
): Promise<Buffer> {
  const entry = async (): Promise<string> => {
    if (change.op === "delete") return `0 ${zero}`;
    if (change.op === "link") return `${change.entry.mode} ${change.entry.blob}`;
    const blob = await gitText(repo, ["hash-object", "-w", "--stdin"], {
      input: Buffer.from(change.bytes, "latin1"),
      env,
    });
    return `${change.mode} ${toSha(blob, change.path)}`;
  };
  return Buffer.concat([
    Buffer.from(`${await entry()}\t`),
    Buffer.from(change.path, "latin1"),
    Buffer.from([0]),
  ]);
}

/** Prefix of the quarantine directories writeBranch creates inside the object store. */
export const QUARANTINE_PREFIX = "follow-me-incoming-";

export async function objectsDir(repo: string): Promise<string> {
  return gitText(repo, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]);
}

/** Hard-links the quarantined loose objects into the store; an object already there stays. */
async function adoptObjects(quarantine: string, objects: string): Promise<void> {
  for (const fanout of await readdir(quarantine)) {
    if (!/^[0-9a-f]{2}$/.test(fanout)) continue;
    await mkdir(join(objects, fanout), { recursive: true });
    for (const name of await readdir(join(quarantine, fanout))) {
      if (name.startsWith("tmp_")) continue;
      try {
        await link(join(quarantine, fanout, name), join(objects, fanout, name));
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      }
    }
  }
}

/**
 * Writes the plan as commits on top of the merge-base through a temporary index, so the
 * user's index and worktree are never touched, then moves refs/heads/<name> by compare-and-swap.
 * New objects go to a quarantine inside the object store and are adopted only right before the
 * ref moves, so a refused or failed write leaves neither refs nor objects behind.
 * With opts.sign, commit-tree signs with gpg.format and user.signingkey.
 */
export async function writeBranch(
  repo: string,
  diff: Diff,
  plan: ValidPlan,
  opts: {
    readonly name: string;
    /** The branch being split. It is never written, with or without force. */
    readonly source: string;
    readonly expectedOld: Sha | null;
    readonly force: boolean;
    /** commit-tree is plumbing and ignores commit.gpgsign, so the caller resolves it. */
    readonly sign: boolean;
  },
): Promise<WriteResult> {
  const ref = `refs/heads/${opts.name}`;
  try {
    await git(repo, ["check-ref-format", ref]);
  } catch {
    throw new BranchRefusedError(`"${opts.name}" is not a valid branch name`);
  }
  if (opts.name === opts.source) {
    throw new BranchRefusedError(
      `${opts.name} is the branch being split; the split always lands on a separate branch, so pick another --name (--force does not change this)`,
    );
  }
  const worktree = (await checkedOutBranches(repo)).get(opts.name);
  if (worktree !== undefined) {
    throw new BranchRefusedError(
      `branch ${opts.name} is checked out in ${worktree}; moving it would leave that worktree out of sync, so pick another --name (--force does not change this)`,
    );
  }
  const who = await identities(repo, diff.tip);
  const zero = "0".repeat(diff.base.length);
  const n = plan.commits.length;
  const objects = await objectsDir(repo);
  const dir = await mkdtemp(join(objects, `${QUARANTINE_PREFIX}${process.pid}-`));
  const commits: Sha[] = [];
  let head = diff.base;
  let tree = diff.baseTree;
  try {
    const env = {
      GIT_INDEX_FILE: join(dir, "index"),
      GIT_OBJECT_DIRECTORY: dir,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
    };
    await git(repo, ["read-tree", diff.baseTree], { env });
    for (const commit of plan.commits) {
      // Deletes go first so a file can give way to a directory of the same name.
      const ordered = [
        ...commit.changes.filter((c) => c.op === "delete"),
        ...commit.changes.filter((c) => c.op !== "delete"),
      ];
      const lines = await Promise.all(ordered.map((c) => indexLine(repo, c, zero, env)));
      await git(repo, ["update-index", "-z", "--index-info"], { env, input: Buffer.concat(lines) });
      tree = toSha(await gitText(repo, ["write-tree"], { env }), "write-tree");
      const message = commit.message.endsWith("\n") ? commit.message : `${commit.message}\n`;
      head = toSha(
        await gitText(
          repo,
          ["commit-tree", opts.sign ? "-S" : "--no-gpg-sign", tree, "-p", head, "-F", "-"],
          {
            input: message,
            env: { ...env, ...identityEnv(who, n - 1 - commit.index) },
          },
        ),
        "commit-tree",
      );
      commits.push(head);
    }
    if (tree !== diff.tipTree) {
      throw new Error(`the last commit's tree ${tree} differs from the tip tree ${diff.tipTree}`);
    }

    const current = await branchHead(repo, opts.name);
    // Unsigned commits, and deterministic signatures such as ssh ed25519, give the same SHAs.
    if (current === head) return { kind: "unchanged", branch: opts.name, head, commits };
    if (current !== null && !opts.force) {
      if (opts.expectedOld === null) {
        throw new BranchRefusedError(
          `branch ${opts.name} already exists and follow-me did not write it; pass --force to overwrite`,
        );
      }
      if (current !== opts.expectedOld) {
        throw new BranchRefusedError(
          `branch ${opts.name} moved since the last apply (expected ${opts.expectedOld}, found ${current}); pass --force to overwrite`,
        );
      }
    }
    await adoptObjects(dir, objects);
    await git(repo, ["update-ref", "-m", "follow-me apply", ref, head, current ?? zero]);
    return { kind: current === null ? "created" : "updated", branch: opts.name, head, commits };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A file of a commit's tree. */
export type TreeFile = { readonly mode: FileMode; readonly blob: Sha };

/** Every file in the commit's tree, by path. */
export async function treeFiles(repo: string, commit: Sha): Promise<Map<RepoPath, TreeFile>> {
  // Sizes are not asked for: a partial clone would download every blob it lacks to give them.
  const out = await look(repo, ["ls-tree", "-r", "-z", "--full-tree", commit]);
  const files = new Map<RepoPath, TreeFile>();
  for (const record of out.toString("latin1").split("\0")) {
    const tab = record.indexOf("\t");
    const [mode = "", , blob = ""] = record.slice(0, tab).split(" ");
    const path = record.slice(tab + 1);
    if (tab === -1 || !isFileMode(mode) || !isRepoPath(path)) continue;
    files.set(path, { mode, blob: toSha(blob, path) });
  }
  return files;
}

/** What a file looked like when git last found it equal to its blob. */
export type IndexStat = {
  /** "seconds:nanoseconds". */
  readonly mtime: string;
  readonly ctime: string;
  /** The low 32 bits, which is all the index keeps of these two. */
  readonly ino: number;
  readonly size: number;
};

export type IndexEntry = {
  readonly blob: Sha;
  /** git was told not to look at the file: a sparse checkout, or assume-unchanged. */
  readonly skip: boolean;
  readonly stat: IndexStat;
};

/** A record of `ls-files -s -v --debug`, after the stat lines of the record before it. */
const INDEX_ENTRY = /^([A-Za-z?]) [0-7]+ ([0-9a-f]+) [0-3]\t([\s\S]+)$/;
const INDEX_STAT =
  /^ {2}ctime: (\d+:\d+)\n {2}mtime: (\d+:\d+)\n {2}dev: \d+\tino: (\d+)\n[^\n]*\n {2}size: (\d+)\t[^\n]*\n/;

/** Every path in the index, with what git remembers of its file. */
export async function indexEntries(repo: string): Promise<Map<RepoPath, IndexEntry>> {
  const out = await look(repo, ["ls-files", "-z", "-s", "-v", "--debug"]);
  const entries = new Map<RepoPath, IndexEntry>();
  let last: { path: RepoPath; tag: string; blob: Sha } | null = null;
  for (const chunk of out.toString("latin1").split("\0")) {
    const found = INDEX_STAT.exec(chunk);
    if (last !== null) {
      const [, ctime = "", mtime = "", ino = "", size = ""] = found ?? [];
      entries.set(last.path, {
        blob: last.blob,
        // "S" is skip-worktree, and a lower case tag assume-unchanged.
        skip: last.tag === "S" || last.tag !== last.tag.toUpperCase(),
        stat: { ctime, mtime, ino: Number(ino), size: Number(size) },
      });
    }
    const [, tag = "", blob = "", path = ""] =
      INDEX_ENTRY.exec(chunk.slice(found?.[0].length ?? 0)) ?? [];
    last = isRepoPath(path) ? { path, tag, blob: toSha(blob, path) } : null;
  }
  return entries;
}

/** Changes whenever git writes the index; null where there is none. */
export function indexWritten(
  gitDir: string,
): { readonly stamp: string; readonly ns: bigint } | null {
  const at = statSync(join(gitDir, "index"), { bigint: true, throwIfNoEntry: false });
  if (at === undefined) return null;
  return { stamp: `${at.size}:${at.mtimeNs}:${at.ino}`, ns: at.mtimeNs };
}

/** Paths git neither tracks nor ignores; a folder of nothing else is one entry ending in "/". */
export async function untrackedPaths(repo: string): Promise<RepoPath[]> {
  const args = ["ls-files", "-z", "--others", "--exclude-standard"];
  const out = await look(repo, [...args, "--directory", "--no-empty-directory"]);
  return [...pathList(out)];
}

/** What .gitattributes says about a path, as far as reading it back needs. */
export type Attributes = {
  /** A clean or smudge filter applies, so the file's bytes are not what git stores. */
  readonly filtered: boolean;
  readonly eol: string | null;
  readonly text: boolean | null;
  /** "$Id$" is expanded on checkout. */
  readonly ident: boolean;
};

const ASKED = ["filter", "working-tree-encoding", "ident", "eol", "text"];

export async function attributesOf(
  repo: string,
  paths: readonly RepoPath[],
): Promise<Map<RepoPath, Attributes>> {
  const found = new Map<RepoPath, Attributes>();
  if (paths.length === 0) return found;
  const input = Buffer.from(paths.map((p) => `${p}\0`).join(""), "latin1");
  const out = await look(repo, ["check-attr", "-z", "--stdin", ...ASKED], { input });
  const fields = out.toString("latin1").split("\0");
  const given = (v: string): string | null => (v === "unspecified" || v === "unset" ? null : v);
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const path = fields[i] ?? "";
    const value = fields[i + 2] ?? "";
    if (!isRepoPath(path)) continue;
    const at = found.get(path) ?? { filtered: false, eol: null, text: null, ident: false };
    const name = fields[i + 1];
    // A filter or another encoding means the file's bytes are not what git stores.
    if (name === "filter" || name === "working-tree-encoding") {
      found.set(path, { ...at, filtered: at.filtered || given(value) !== null });
    } else if (name === "eol") found.set(path, { ...at, eol: given(value) });
    else if (name === "ident") found.set(path, { ...at, ident: value === "set" });
    else {
      found.set(path, { ...at, text: value === "unset" ? false : value === "set" ? true : null });
    }
  }
  return found;
}

/** Whether core.autocrlf has git store LF for CRLF checkouts. */
export async function convertsLineEndings(repo: string): Promise<boolean> {
  const value = await gitText(repo, ["config", "--default=false", "core.autocrlf"]);
  return value === "true" || value === "input";
}

/** Whether git minds a file's executable bit here; it does not where the file system has none. */
export async function tracksModes(repo: string): Promise<boolean> {
  const args = ["config", "--type=bool", "--default=true", "core.filemode"];
  return (await gitText(repo, args)) === "true";
}

export async function gitDirOf(repo: string): Promise<string> {
  return (await look(repo, ["rev-parse", "--absolute-git-dir"])).toString("utf8").trim();
}

/** Files git leaves in its folder while an operation waits for the user. */
const UNDER_WAY = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD"];

/**
 * Whether the working tree still shows `branch` as it stands on `tip`, and if not why. "busy" is git
 * in the middle of writing it.
 */
export type TreeState = "ok" | "busy" | "other-branch" | "operation" | "rewritten";

/** What HEAD names, read from its file; asked of git only where the refs are not kept as files. */
async function headOf(repo: string, gitDir: string): Promise<string | null> {
  const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
  if (!head.startsWith("ref: ")) return null;
  if (!head.endsWith("/.invalid")) return head.slice("ref: ".length);
  const named = await look(repo, ["symbolic-ref", "-q", "HEAD"]);
  return named.toString("utf8").trim();
}

/**
 * The state of the tree from git's own files, so a save starts no process. `ancestry` also asks
 * git whether the tip is still under HEAD, which only a change of git's own files can alter.
 */
export async function treeState(
  repo: string,
  gitDir: string,
  branch: string,
  tip: Sha,
  ancestry: boolean,
): Promise<TreeState> {
  if (UNDER_WAY.some((name) => existsSync(join(gitDir, name)))) return "operation";
  if (existsSync(join(gitDir, "index.lock"))) return "busy";
  if ((await headOf(repo, gitDir)) !== `refs/heads/${branch}`) return "other-branch";
  if (!ancestry) return "ok";
  try {
    await look(repo, ["merge-base", "--is-ancestor", tip, "HEAD"]);
  } catch (error) {
    if (error instanceof GitError && error.status === 1) return "rewritten";
    throw error;
  }
  return "ok";
}
