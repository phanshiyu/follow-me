import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseChecks, parseDraft, parseReview } from "./comments.ts";
import { freshFiles, parseCoverage, serializeCoverage, staleFiles } from "./coverage.ts";
import { isPlanPath, isRowId, isSha, withStoredFiles } from "./diff.ts";
import { linesAt } from "./draft.ts";
import { plannedRows } from "./draft-plan.ts";
import { type Evolution, evolvePlan } from "./evolve.ts";
import {
  branchExists,
  currentBranch,
  defaultBaseRef,
  GitError,
  isPlainDescendant,
  loadDiff,
  objectsDir,
  QUARANTINE_PREFIX,
  recoverFinish,
  repoRoot,
  resolveCommit,
  trackedUnder,
  unchangedFile,
} from "./git.ts";
import { refuseLinksWithin, refuseStateLinks } from "./links.ts";
import { lostTrailers, trailerKey } from "./message-text.ts";
import {
  isArray,
  isFields,
  isPlanVersion,
  parsePlanFile,
  planHash,
  serializePlanFile,
  type ValidPlan,
  validatePlan,
} from "./plan.ts";
import { draftedFrom, idsOfUnit, placeAnchor, planHunkRows } from "./shown.ts";
import type {
  Applied,
  CarriedRef,
  Checks,
  Comment,
  Coverage,
  Diff,
  FileCoverage,
  FileRows,
  LockToken,
  MessageCommit,
  MessageEdit,
  Move,
  Moves,
  PlanFile,
  PlanVersion,
  ProjectedCommit,
  RepoPath,
  Review,
  ReviewMode,
  Row,
  SavedDraft,
  SessionAnchor,
  SessionComment,
  Sha,
  StoredFile,
  UnitId,
} from "./types.ts";

export class BranchMovedError extends Error {
  override readonly name = "BranchMovedError";
}

/** A file under .follow-me/ that exists but cannot be read as what it claims to be. */
export class SessionFileError extends Error {
  override readonly name = "SessionFileError";
}

/** The repository itself, or one inside it, put files where follow-me keeps its state. */
export class ForeignStateError extends SessionFileError {
  constructor(path: string, why: string) {
    super(
      `${path} ${why}. follow-me keeps its own state in .follow-me/ and takes nothing a branch put there: it could forge a review or hide changes from one. Check out a branch without it, delete the .follow-me folder from disk, and pass --branch <name>. git rm --cached or a mixed reset is not enough, since they leave the files there, untracked`,
    );
  }
}

/** draft.json has not been written yet. */
export class MissingDraftError extends SessionFileError {
  readonly path: string;
  constructor(path: string) {
    super(`${path} does not exist yet`);
    this.path = path;
  }
}

/** The command ran outside any git work tree. */
export class NotARepositoryError extends Error {
  override readonly name = "NotARepositoryError";
  constructor() {
    super("not a git repository (run it inside the repo you want to split)");
  }
}

/** Another live follow-me process holds the session's lock. */
export class SessionLockedError extends Error {
  override readonly name = "SessionLockedError";
}

/** Who holds <session>/lock. "stale" means the holder's pid is gone. */
export type LockState =
  | { readonly kind: "free" }
  | { readonly kind: "held" | "stale"; readonly pid: number; readonly command: string };

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/**
 * When ps says a process started, or null where it cannot say. The system reuses ids, so the id
 * alone does not name a process. ps is named whole and run from the root, so nothing in the repo
 * under review can stand in for it.
 */
function startOf(pid: number): string | null {
  try {
    const out = execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
      cwd: "/",
      encoding: "utf8",
      env: { LC_ALL: "C", TZ: "UTC" },
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out === "" ? null : out;
  } catch {
    return null;
  }
}

let started: string | null | undefined;

/** startOf this process. */
export function ownStart(): string | null {
  if (started === undefined) started = startOf(process.pid);
  return started;
}

/** Whether the process that wrote down this id and start is the one still running under the id. */
export function stillRunning(pid: number, start: string | null): boolean {
  if (!isAlive(pid)) return false;
  if (start === null) return true;
  const now = startOf(pid);
  return now === null || now === start;
}

export function readLock(path: string): LockState {
  const raw = readJson(path);
  if (raw === undefined) return { kind: "free" };
  if (!isFields<"pid" | "command">(raw)) throw new SessionFileError(`${path} is not a lock`);
  const { pid, command } = raw;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
    throw new SessionFileError(`${path} is not a lock`);
  }
  if (typeof command !== "string") throw new SessionFileError(`${path} is not a lock`);
  return { kind: isAlive(pid) ? "held" : "stale", pid, command };
}

/** A lock this process holds. release() removes it only while it still carries this token. */
export type HeldLock = { readonly token: LockToken; release(): void };

const LOCK_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isLockToken(value: unknown): value is LockToken {
  return typeof value === "string" && LOCK_TOKEN.test(value);
}

function newToken(): LockToken {
  const token = randomUUID();
  if (!isLockToken(token)) throw new Error(`randomUUID returned ${token}`);
  return token;
}

function lockContent(command: string, token: LockToken): string {
  return `${JSON.stringify({ pid: process.pid, command, token })}\n`;
}

function holding(path: string, token: LockToken): HeldLock {
  return {
    token,
    release: () => {
      // readJson refuses a linked parent, so the removal below stays inside the session.
      const raw = readJson(path);
      if (isFields<"token">(raw) && raw.token === token) rmSync(path, { force: true });
    },
  };
}

function isCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

/**
 * Writes a lock whole to a temp file and links it into place, which fails like open(wx) when the
 * lock exists, so a reader never sees a half-written lock. False when it exists.
 */
function linkLock(path: string, token: LockToken, content: string): boolean {
  const temp = `${path}.${process.pid}.${token}.tmp`;
  writeFileSync(temp, content);
  try {
    linkSync(temp, path);
    return true;
  } catch (error) {
    if (!isCode(error, "EEXIST")) throw error;
    return false;
  } finally {
    rmSync(temp, { force: true });
  }
}

/** How long a run waits for another to finish writing the split. */
const SPLIT_WAIT_MS = 120_000;

/**
 * Takes <dir>/split.lock, held only over "is this still the latest plan?" and the write that
 * follows, so two runs take turns. Waits for a holder, and passes over one that is gone.
 */
async function holdSplit(dir: string, branch: string): Promise<HeldLock> {
  const path = join(dir, "split.lock");
  const token = newToken();
  refuseStateLinks(path);
  mkdirSync(dir, { recursive: true });
  const content = `${JSON.stringify({ pid: process.pid, started: ownStart(), token })}\n`;
  const deadline = Date.now() + SPLIT_WAIT_MS;
  while (!linkLock(path, token, content)) {
    const held = readJson(path);
    if (held === undefined) continue;
    if (!isFields<"pid" | "started" | "token">(held) || typeof held.pid !== "number") {
      throw new SessionFileError(`${path} is not a lock`);
    }
    const since = typeof held.started === "string" ? held.started : null;
    if (!stillRunning(held.pid, since)) {
      // Only the lock just judged is removed; another waiter may have replaced it already.
      const now = readJson(path);
      if (isFields<"token">(now) && now.token === held.token) rmSync(path, { force: true });
      continue;
    }
    if (Date.now() > deadline) {
      throw new SessionLockedError(
        `the split of ${branch} is busy: pid ${held.pid} is writing it; wait for it or stop it`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return holding(path, token);
}

/**
 * Takes <dir>/lock for this process. A lock whose pid is dead is taken over.
 */
function acquireLock(dir: string, branch: string, command: string): HeldLock {
  const path = join(dir, "lock");
  const token = newToken();
  refuseStateLinks(path);
  mkdirSync(dir, { recursive: true });
  for (let attempt = 0; ; attempt++) {
    if (linkLock(path, token, lockContent(command, token))) break;
    const state = readLock(path);
    if (state.kind === "held" || attempt > 0) {
      const who = state.kind === "free" ? "another process" : `pid ${state.pid}`;
      const what = state.kind === "free" ? "follow-me" : `follow-me ${state.command}`;
      throw new SessionLockedError(
        `the session for ${branch} is busy: ${who} is running ${what}; wait for it to finish or stop it`,
      );
    }
    rmSync(path, { force: true });
  }
  return holding(path, token);
}

/**
 * Takes over a lock another live process holds and is handing over, identified by its token.
 * The holder waits for the handoff to finish, so nobody else can take the lock between the read
 * and the rename; the old holder's release then finds a foreign token and leaves the lock alone.
 */
function adoptLock(dir: string, from: LockToken, command: string): HeldLock {
  const path = join(dir, "lock");
  const raw = readJson(path);
  if (!isFields<"token">(raw) || raw.token !== from) {
    throw new SessionLockedError(`${path} is not held by the process handing it over`);
  }
  const token = newToken();
  const temp = `${path}.${process.pid}.${token}.tmp`;
  writeFileSync(temp, lockContent(command, token));
  renameSync(temp, path);
  return holding(path, token);
}

export type StoredPlan = {
  readonly version: PlanVersion;
  readonly file: PlanFile;
  readonly hash: string;
};
export type StoredReview = { readonly version: PlanVersion; readonly review: Review };

export type Session = {
  /** The branch has commits past the tip, made while the page was showing the working tree. */
  readonly ahead: boolean;
  /** Repository top level. */
  readonly root: string;
  /** <root>/.follow-me/<slug> */
  readonly dir: string;
  readonly anchor: SessionAnchor;
  readonly diff: Diff;
  readonly draftPath: string;
  /** <dir>/prompt.md, the planner prompt written for an agent to read. */
  readonly promptPath: string;
  plans(): StoredPlan[];
  /** Where every review goes, whatever its mode: reviews/. */
  reviewsDir(): string;
  /** Every reviews/vN.json. Files from before walk reviews had their own slot can be walk reviews. */
  reviews(): StoredReview[];
  /** reviews/walk/vN.json, plus older walk reviews stored as reviews/vN.json. */
  walkReviews(): StoredReview[];
  /** The split-mode review with the highest version, or null. Walk reviews never feed the planner. */
  lastReview(): Review | null;
  /**
   * The latest review of this mode below `before` (any version when null): the finished one, or
   * the autosave of an unfinished review at a higher version. During the live loop the comments
   * only exist in that autosave, and a plan answering them must still validate against them.
   */
  priorReview(mode: ReviewMode, before: PlanVersion | null): Review | null;
  readDraft(): unknown;
  writeDraft(draft: unknown): void;
  writePrompt(text: string): void;
  /** Written once per plan version and mode; a second write to the same slot throws. */
  writeReview(review: Review): void;
  /** Writes plans/vN.json unless the latest plan has the same hash. */
  freeze(plan: ValidPlan): PlanVersion;
  applied(): Applied | null;
  /** checks/vN.json: what became of that version's syntax checks and split, or null. */
  checks(version: PlanVersion): Checks | null;
  writeChecks(checks: Checks): void;
  /** coverage.json, the agent's last test run at the tip, or null before the first. */
  coverage(): Coverage | null;
  writeCoverage(coverage: Coverage): void;
  /** Removes coverage.json, so the next run, per-test ones included, starts fresh. */
  clearCoverage(): void;
  /** Serializes apply and review on this session; throws SessionLockedError when busy. */
  lock(command: string): HeldLock;
  /** Held over the check and the write of the split; waits its turn. */
  holdSplit(): Promise<HeldLock>;
  /** Takes over the lock a live process holds with this token, so exactly one process owns it. */
  adoptLock(from: LockToken, command: string): HeldLock;
  lockState(): LockState;
  recordApplied(
    plan: { readonly version: PlanVersion; readonly hash: string },
    result: {
      readonly branch: string;
      readonly head: Sha;
      readonly signed: boolean;
      readonly before?: Sha;
    },
  ): void;
};

export function slugOf(branch: string): string {
  return branch.replaceAll("/", "-");
}

function writeText(path: string, text: string): void {
  refuseStateLinks(path);
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, path);
}

function writeJson(path: string, value: unknown): void {
  writeText(path, `${JSON.stringify(value, null, 2)}\n`);
}

function readJson(path: string): unknown {
  refuseStateLinks(path);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new SessionFileError(`${path}: ${error instanceof Error ? error.message : error}`);
  }
}

function versions(dir: string): { version: PlanVersion; path: string }[] {
  refuseStateLinks(dir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .flatMap((name) => {
      const n = Number(/^v([1-9][0-9]*)\.json$/.exec(name)?.[1]);
      return isPlanVersion(n) ? [{ version: n, path: join(dir, name) }] : [];
    })
    .sort((a, b) => a.version - b.version);
}

function parseAnchor(v: unknown): SessionAnchor | null {
  if (!isFields<"schema" | "branch" | "baseRef" | "base" | "tip" | "tipTree">(v)) return null;
  const { schema, branch, baseRef, base, tip, tipTree } = v;
  if (schema !== "follow-me/session@1" || typeof branch !== "string") return null;
  if (typeof baseRef !== "string") return null;
  if (typeof base !== "string" || typeof tip !== "string" || typeof tipTree !== "string") {
    return null;
  }
  if (!isSha(base) || !isSha(tip) || !isSha(tipTree)) return null;
  return { schema, branch, baseRef, base, tip, tipTree };
}

function parseApplied(v: unknown): Applied | null {
  if (!isFields<"schema" | "version" | "branch" | "head" | "hash" | "signed" | "before">(v))
    return null;
  const { schema, version, branch, head, hash = null, signed = null, before } = v;
  if (schema !== "follow-me/applied@1" || !isPlanVersion(version)) return null;
  if (typeof branch !== "string" || typeof head !== "string" || !isSha(head)) return null;
  if (hash !== null && typeof hash !== "string") return null;
  if (signed !== null && typeof signed !== "boolean") return null;
  if (before !== undefined && (typeof before !== "string" || !isSha(before))) return null;
  return {
    schema,
    version,
    branch,
    head,
    hash,
    signed,
    ...(before === undefined ? {} : { before }),
  };
}

function checksPath(dir: string, version: PlanVersion): string {
  return join(dir, "checks", `v${version}.json`);
}

/** The checks record of one plan version of the session in `dir`, or null when there is none. */
export function readChecksIn(dir: string, version: PlanVersion): Checks | null {
  const path = checksPath(dir, version);
  const raw = readJson(path);
  if (raw === undefined) return null;
  const checks = parseChecks(raw);
  if (typeof checks === "string") throw new SessionFileError(`${path}: ${checks}`);
  return checks;
}

function coveragePath(dir: string): string {
  return join(dir, "coverage.json");
}

/** The coverage.json of the session in `dir`, or null when there is none. */
export function readCoverageIn(dir: string): Coverage | null {
  const path = coveragePath(dir);
  const raw = readJson(path);
  if (raw === undefined) return null;
  const coverage = parseCoverage(raw);
  if (typeof coverage === "string") throw new SessionFileError(`${path}: ${coverage}`);
  return coverage;
}

/**
 * What the report counts: the files of the session's test run that still describe `tip`. Null
 * without a run, and when coverage.json cannot be read, so a report never fails on it.
 */
export async function coverageAt(
  repo: string,
  dir: string,
  tip: Sha,
): Promise<ReadonlyMap<RepoPath, FileCoverage> | null> {
  let coverage: Coverage | null;
  try {
    coverage = readCoverageIn(dir);
  } catch (error) {
    if (error instanceof SessionFileError) return null;
    throw error;
  }
  return coverage === null ? null : freshFiles(coverage, await staleFiles(repo, coverage, tip));
}

function makeSession(
  root: string,
  dir: string,
  anchor: SessionAnchor,
  diff: Diff,
  ahead = false,
): Session {
  const plansDir = join(dir, "plans");
  const splitReviews = join(dir, "reviews");
  // Older builds wrote reviewer reviews to reviews/walk/; they stay readable, nothing new goes there.
  const legacyWalkDir = join(splitReviews, "walk");
  const reviewsDir = (): string => splitReviews;
  const draftPath = join(dir, "draft.json");
  const promptPath = join(dir, "prompt.md");
  const appliedPath = join(dir, "applied.json");

  const plans = (): StoredPlan[] =>
    versions(plansDir).map(({ version, path }) => {
      const file = parsePlanFile(readJson(path));
      if (Array.isArray(file)) {
        const first = file[0];
        const reason = first?.kind === "malformed" ? `${first.at} ${first.reason}` : first?.kind;
        throw new SessionFileError(`${path}: ${reason}`);
      }
      return { version, file, hash: planHash(file) };
    });

  const reviewsIn = (dir: string): StoredReview[] =>
    versions(dir).map(({ version, path }) => {
      const review = parseReview(readJson(path));
      if (typeof review === "string") throw new SessionFileError(`${path}: ${review}`);
      return { version, review };
    });
  const reviews = (): StoredReview[] => reviewsIn(splitReviews);
  const walkReviews = (): StoredReview[] =>
    [...reviews().filter((r) => r.review.mode === "walk"), ...reviewsIn(legacyWalkDir)].sort(
      (a, b) => a.version - b.version,
    );

  const draftVersions = (): PlanVersion[] => {
    const dir = reviewsDir();
    refuseStateLinks(dir);
    if (!existsSync(dir)) return [];
    return readdirSync(dir).flatMap((name) => {
      const n = Number(/^v([1-9][0-9]*)\.draft\.json$/.exec(name)?.[1]);
      return isPlanVersion(n) ? [n] : [];
    });
  };
  const draftReview = (mode: ReviewMode, version: PlanVersion): Review => {
    const path = join(reviewsDir(), `v${version}.draft.json`);
    const draft = parseDraft(readJson(path));
    if (typeof draft === "string") throw new SessionFileError(`${path}: ${draft}`);
    const { comments, concerns, resolved, excluded } = draft;
    return {
      schema: "follow-me/review@1",
      mode,
      planVersion: version,
      planHash: plans().find((p) => p.version === version)?.hash ?? "",
      endedAt: statSync(path).mtime.toISOString(),
      comments,
      ...(concerns.length === 0 ? {} : { concerns }),
      ...(resolved.length === 0 ? {} : { resolved }),
      ...(excluded.comments.length + excluded.concerns.length === 0 ? {} : { excluded }),
    };
  };
  const priorReview = (mode: ReviewMode, before: PlanVersion | null): Review | null => {
    const below = (v: PlanVersion) => before === null || v < before;
    const done = (mode === "walk" ? walkReviews() : reviews().filter((r) => r.review.mode === mode))
      .filter((r) => below(r.version))
      .at(-1);
    const unfinished = draftVersions()
      .filter((v) => below(v) && v > (done?.version ?? 0))
      .sort((a, b) => a - b)
      .at(-1);
    if (unfinished === undefined) return done?.review ?? null;
    // A draft answers comments from every earlier version, so the finished review's
    // comments stay visible beside the newer autosave's.
    const current = draftReview(mode, unfinished);
    if (done === undefined) return current;
    const seen = new Set(current.comments.map((c) => c.id));
    const earlier = done.review.comments.filter((c) => !seen.has(c.id));
    return { ...current, comments: [...earlier, ...current.comments] };
  };

  return {
    ahead,
    root,
    dir,
    anchor,
    diff,
    draftPath,
    promptPath,
    plans,
    reviewsDir,
    reviews,
    walkReviews,
    lastReview: () => priorReview("split", null),
    priorReview,
    readDraft: () => {
      const draft = readJson(draftPath);
      if (draft === undefined) throw new MissingDraftError(draftPath);
      return draft;
    },
    writeDraft: (draft) => writeJson(draftPath, draft),
    writePrompt: (text) => writeText(promptPath, text),
    writeReview: (review) => {
      const path = join(reviewsDir(), `v${review.planVersion}.json`);
      if (existsSync(path)) throw new SessionFileError(`${path} is already written`);
      writeJson(path, review);
    },
    freeze: (plan) => {
      const latest = plans().at(-1);
      if (latest?.hash === plan.hash) return latest.version;
      const version = (latest?.version ?? 0) + 1;
      if (!isPlanVersion(version)) throw new Error(`invalid next version ${version}`);
      writeJson(join(plansDir, `v${version}.json`), serializePlanFile(plan.file));
      return version;
    },
    checks: (version) => readChecksIn(dir, version),
    writeChecks: (checks) => writeJson(checksPath(dir, checks.version), checks),
    coverage: () => readCoverageIn(dir),
    writeCoverage: (coverage) => writeJson(coveragePath(dir), serializeCoverage(coverage)),
    clearCoverage: () => {
      refuseStateLinks(coveragePath(dir));
      rmSync(coveragePath(dir), { force: true });
    },
    lock: (command) => acquireLock(dir, anchor.branch, command),
    holdSplit: () => holdSplit(dir, anchor.branch),
    adoptLock: (from, command) => adoptLock(dir, from, command),
    lockState: () => readLock(join(dir, "lock")),
    applied: () => {
      const raw = readJson(appliedPath);
      if (raw === undefined) return null;
      const applied = parseApplied(raw);
      if (applied === null) throw new SessionFileError(`${appliedPath} is not an applied record`);
      return applied;
    },
    recordApplied: (plan, result) =>
      writeJson(appliedPath, {
        schema: "follow-me/applied@1",
        version: plan.version,
        branch: result.branch,
        head: result.head,
        hash: plan.hash,
        signed: result.signed,
        ...(result.before === undefined ? {} : { before: result.before }),
      } satisfies Applied),
  };
}

/**
 * Refuses a .follow-me/ that a branch had a hand in. follow-me writes the folder ignoring itself,
 * so nothing in it is ever tracked, and it makes no links and no repository there. A submodule a
 * branch mounts there stays on disk, untracked, after another branch is checked out; its .git
 * entry is what still gives it away.
 */
async function trustState(root: string): Promise<void> {
  refuseLinksWithin(root, join(root, ".follow-me"), (name, path) => {
    if (name.toLowerCase() !== ".git") return;
    throw new ForeignStateError(
      path,
      "shows that another repository, such as a submodule, is there",
    );
  });
  const [tracked] = await trackedUnder(root, ".follow-me");
  if (tracked !== undefined) {
    const why = "is committed to the repository, or staged in it";
    throw new ForeignStateError(join(root, tracked), why);
  }
}

type Where = { readonly root: string; readonly branch: string; readonly dir: string };

/** The top level of the work tree holding cwd. */
async function rootOf(cwd: string): Promise<string> {
  try {
    return await repoRoot(cwd);
  } catch (error) {
    if (error instanceof GitError && error.message.includes("not a git repository")) {
      throw new NotARepositoryError();
    }
    throw error;
  }
}

async function locate(repo: string, branch: string | undefined): Promise<Where> {
  const root = await rootOf(repo);
  const name = branch ?? (await currentBranch(root));
  if (name === null) throw new Error("HEAD is detached; pass --branch <name>");
  const top = join(root, ".follow-me");
  await trustState(root);
  mkdirSync(top, { recursive: true });
  try {
    // "wx" creates the file only if it is not there, so no check can go stale before the write.
    writeFileSync(join(top, ".gitignore"), "*\n", { flag: "wx" });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  }
  return { root, branch: name, dir: join(top, slugOf(name)) };
}

function readAnchorIn(dir: string): SessionAnchor | null {
  const path = join(dir, "session.json");
  const raw = readJson(path);
  if (raw === undefined) return null;
  const anchor = parseAnchor(raw);
  if (anchor === null) throw new SessionFileError(`${path} is not a session anchor`);
  return anchor;
}

function readAnchor(where: Where): SessionAnchor | null {
  const anchor = readAnchorIn(where.dir);
  if (anchor === null) return null;
  if (anchor.branch !== where.branch) {
    throw new SessionFileError(
      `${where.dir} holds the session of branch ${anchor.branch}, and ${where.branch} maps to the same directory; rename one of the two branches`,
    );
  }
  return anchor;
}

/** A plan file as far as it can be read, or null; the session reports a bad one when it is used. */
function readablePlan(path: string): PlanFile | null {
  try {
    const file = parsePlanFile(readJson(path));
    return Array.isArray(file) ? null : file;
  } catch (error) {
    if (error instanceof SessionFileError) return null;
    throw error;
  }
}

/**
 * git's diff with a plan's stored lines in their place, or git's alone when they do not fit it,
 * which loading that plan then reports. A file a plan stores lines for, or `also` names, may be
 * unchanged between base and tip, so git's diff lacks it and it is read in.
 */
export async function diffWithStored(
  root: string,
  diff: Diff,
  files: readonly StoredFile[],
  also: readonly StoredFile[] = [],
): Promise<Diff> {
  const textFiles = new Map(diff.textFiles);
  for (const { path } of [...files, ...also]) {
    if (textFiles.has(path)) continue;
    const file = await unchangedFile(root, diff.base, diff.tip, path);
    if (file !== null) textFiles.set(path, file);
  }
  const whole = { ...diff, textFiles };
  if (files.length === 0) return whole;
  const placed = withStoredFiles(whole, files);
  return typeof placed === "string" ? whole : placed;
}

/**
 * The diff a session works with: the stored lines of its latest plan stand in it when that plan
 * was made on these commits, so everything that reads the diff sees the plan's own hunks. The
 * files draft.json stores are read in, so checking it can place them.
 */
async function sessionDiff(root: string, dir: string, diff: Diff): Promise<Diff> {
  const latest = versions(join(dir, "plans")).at(-1);
  const plan = latest === undefined ? null : readablePlan(latest.path);
  const stored = plan?.base === diff.base && plan.tip === diff.tip ? (plan.files ?? []) : [];
  const drafted = readablePlan(join(dir, "draft.json"))?.files ?? [];
  return diffWithStored(root, diff, stored, drafted);
}

/** Anchors the session to the branch's current tip, creating it if needed. Plans and reviews stay. */
export async function extractSession(
  repo: string,
  opts: { readonly branch?: string; readonly base?: string } = {},
): Promise<Session> {
  const where = await locate(repo, opts.branch);
  const baseRef = opts.base ?? readAnchor(where)?.baseRef ?? (await defaultBaseRef(where.root));
  const diff = await loadDiff(where.root, baseRef, where.branch);
  const anchor: SessionAnchor = {
    schema: "follow-me/session@1",
    branch: where.branch,
    baseRef,
    base: diff.base,
    tip: diff.tip,
    tipTree: diff.tipTree,
  };
  writeJson(join(where.dir, "session.json"), anchor);
  return makeSession(where.root, where.dir, anchor, await sessionDiff(where.root, where.dir, diff));
}

/**
 * Whether the open review has a working draft: a page has shown the tree over the latest plan,
 * made for this anchor, and that review has not ended. Commits on top then change nothing on the
 * page, and the reader is the one who commits it.
 */
function drafting(dir: string, anchor: SessionAnchor): boolean {
  const latest = versions(join(dir, "plans")).at(-1);
  if (latest === undefined || readablePlan(latest.path)?.tip !== anchor.tip) return false;
  const ended = versions(join(dir, "reviews")).some((r) => r.version === latest.version);
  return !ended && existsSync(draftViewPath(dir, latest.version));
}

/** Whether the newest plan is for this commit, as when a finish was cut off before the anchor. */
function plannedFor(dir: string, tip: Sha): boolean {
  const latest = versions(join(dir, "plans")).at(-1);
  return latest !== undefined && readablePlan(latest.path)?.tip === tip;
}

/**
 * Opens the session for a branch, creating it on first use. Throws if the branch moved since,
 * other than by commits on top of a working draft.
 */
/** The branch a session directory is for, or null when nothing was extracted there. */
export function branchOfSession(dir: string): string | null {
  return readAnchorIn(dir)?.branch ?? null;
}

/** Whether the newest plan of a session directory has a finished review. */
export function latestPlanReviewed(dir: string): boolean {
  const latest = versions(join(dir, "plans")).at(-1);
  return (
    latest !== undefined && versions(join(dir, "reviews")).some((r) => r.version === latest.version)
  );
}

/** The directory of a branch's session, without loading its diff, checked like any open. */
export async function sessionDirOf(repo: string, branch?: string): Promise<string> {
  return (await locate(repo, branch)).dir;
}

export async function openSession(
  repo: string,
  opts: { readonly branch?: string; readonly base?: string } = {},
): Promise<Session> {
  const where = await locate(repo, opts.branch);
  // Whichever branch this is: a finish that died holds up the whole repository's index.
  await recoverFinish(where.root);
  const anchor = readAnchor(where);
  if (anchor === null) return extractSession(where.root, { ...opts, branch: where.branch });
  const tip = await resolveCommit(where.root, where.branch);
  const ahead = tip !== anchor.tip;
  if (ahead && plannedFor(where.dir, tip)) {
    return extractSession(where.root, { branch: where.branch, base: anchor.baseRef });
  }
  const kept =
    ahead && drafting(where.dir, anchor) && (await isPlainDescendant(where.root, anchor.tip, tip));
  if (ahead && !kept) {
    throw new BranchMovedError(
      `${where.branch} moved from ${anchor.tip.slice(0, 12)} to ${tip.slice(0, 12)} since extract; run "follow-me extract" again`,
    );
  }
  const diff = await loadDiff(where.root, anchor.base, anchor.tip);
  const read = await sessionDiff(where.root, where.dir, diff);
  return makeSession(where.root, where.dir, anchor, read, ahead);
}

/**
 * Opens the session stored in a `<root>/.follow-me/<slug>` directory, as the review server does
 * when a CLI registers it. Throws like openSession when the branch moved.
 */
export async function openSessionAt(dir: string): Promise<Session> {
  const top = dirname(dir);
  if (basename(top) !== ".follow-me")
    throw new SessionFileError(`${dir} is not a session directory`);
  await trustState(dirname(top));
  const anchor = readAnchorIn(dir);
  if (anchor === null) throw new SessionFileError(`${dir} has no session.json`);
  if (slugOf(anchor.branch) !== basename(dir)) {
    throw new SessionFileError(`${dir} holds the session of branch ${anchor.branch}`);
  }
  return openSession(dirname(top), { branch: anchor.branch });
}

/** A frozen plan with the diff it was made on. */
export type FrozenPlan = {
  readonly root: string;
  readonly branch: string;
  readonly plan: ValidPlan;
  readonly diff: Diff;
};

/**
 * The plan frozen as `version` in the session directory `dir`, loaded on its own base and tip, so
 * it loads however far the branch has moved on.
 */
export async function frozenPlan(dir: string, version: PlanVersion): Promise<FrozenPlan> {
  const root = dirname(dirname(dir));
  await trustState(root);
  const anchor = readAnchorIn(dir);
  if (anchor === null) throw new SessionFileError(`${dir} has no session.json`);
  const path = join(dir, "plans", `v${version}.json`);
  const file = parsePlanFile(readJson(path));
  if (Array.isArray(file)) throw new SessionFileError(`${path} is not a plan`);
  const loaded = await loadDiff(root, file.base, file.tip);
  const diff = withLineage(dir, version, await diffWithStored(root, loaded, file.files ?? []));
  const verdict = validatePlan(diff, serializePlanFile(file), { frozen: true });
  if (!verdict.ok) throw new SessionFileError(`${path} does not fit its commits`);
  return { root, branch: anchor.branch, plan: verdict.plan, diff };
}

/** Past these a saved draft is not read back: it is a cache of the working tree. */
const MAX_SAVED_FILES = 2000;
const MAX_SAVED_ROWS = 400_000;

function draftViewPath(dir: string, version: PlanVersion): string {
  return join(dir, "reviews", `v${version}.view.json`);
}

/** The rows saved for one file, or null when they are not rows. */
function parseSavedRows(v: unknown, left: number): Row[] | null {
  if (!isArray(v) || v.length > left) return null;
  const rows: Row[] = [];
  for (const raw of v) {
    if (!isArray(raw)) return null;
    const [op, id, text, commit] = raw;
    if (!isRowId(id) || typeof text !== "string") return null;
    if (op === " ") rows.push({ op, id, text });
    else if (op !== "-" && op !== "+") return null;
    else if (commit === null) rows.push({ op, id, text, commit });
    else if (typeof commit === "number" && Number.isInteger(commit) && commit >= 0) {
      rows.push({ op, id, text, commit });
    } else return null;
  }
  return rows;
}

/** Rows of files as written here; null when there are none or they cannot be read. */
function readRows(path: string, schema: string): SavedDraft | null {
  let raw: unknown;
  try {
    raw = readJson(path);
  } catch (error) {
    if (error instanceof SessionFileError) return null;
    throw error;
  }
  if (!isFields<"schema" | "files">(raw) || raw.schema !== schema) return null;
  const { files } = raw;
  if (!isArray(files) || files.length > MAX_SAVED_FILES) return null;
  const found = new Map<RepoPath, FileRows>();
  let left = MAX_SAVED_ROWS;
  for (const file of files) {
    if (!isFields<"path" | "nextId" | "rows">(file)) return null;
    const { path, nextId } = file;
    if (typeof path !== "string" || !isPlanPath(path)) return null;
    if (typeof nextId !== "number" || !Number.isInteger(nextId) || nextId < 0) return null;
    const rows = parseSavedRows(file.rows, left);
    if (rows === null) return null;
    left -= rows.length;
    found.set(path, { path, nextId, rows });
  }
  return { files: found };
}

const MAX_EDITS = 500;
const MAX_MOVES = 200;

/** What messages.json holds: the edits, and the plan version whose commits they are numbered by. */
export type KeptMessages = {
  readonly version: PlanVersion;
  /** That version's commits, to follow the edits from should the server start on a later one. */
  readonly commits: readonly MessageCommit[];
  readonly edits: readonly MessageEdit[];
  readonly moved: Moves;
};

const messagesPath = (dir: string): string => join(dir, "messages.json");

const isPlace = (v: unknown): v is number | null =>
  v === null || (typeof v === "number" && Number.isInteger(v) && v >= 0);

const texts = (v: unknown): string[] | null =>
  isArray(v) ? v.filter((item) => typeof item === "string") : null;

function parseMessageCommit(v: unknown): MessageCommit | null {
  if (!isFields<"message" | "units" | "files">(v)) return null;
  const { message } = v;
  const [units, files] = [texts(v.units), texts(v.files)];
  if (typeof message !== "string" || units === null || files === null) return null;
  return { message, units, files };
}

function parseEdit(v: unknown): MessageEdit | null {
  if (!isFields<"commit" | "was" | "now" | "files">(v)) return null;
  const { commit, was, now } = v;
  const files = texts(v.files);
  if (!isPlace(commit) || typeof was !== "string" || typeof now !== "string") return null;
  return files === null ? null : { commit, was, now, files };
}

function parseMove(v: unknown): Move | null {
  if (!isFields<"to" | "files">(v)) return null;
  const { to } = v;
  const files = texts(v.files);
  return isPlace(to) && files !== null ? { to, files } : null;
}

function parseMoves(v: unknown): Moves | null {
  if (typeof v !== "object" || v === null) return null;
  const entries = Object.entries(v);
  if (entries.length > MAX_MOVES) return null;
  const moves: Record<string, readonly Move[]> = {};
  for (const [version, commits] of entries) {
    if (!isArray(commits)) return null;
    const read = commits.map(parseMove);
    if (read.includes(null)) return null;
    moves[version] = read.filter((m) => m !== null);
  }
  return moves;
}

/**
 * The commit messages the reader changed and has not committed, or null before there were any. The
 * review server writes this file and nothing else does, so it outlasts a plan swap, a finished
 * review and a restart.
 */
export function readMessages(dir: string): KeptMessages | null {
  const raw = readJson(messagesPath(dir));
  if (raw === undefined) return null;
  const broken = new SessionFileError(`${messagesPath(dir)} is not a list of edited messages`);
  if (!isFields<"schema" | "version" | "commits" | "edits" | "moved">(raw)) throw broken;
  const { schema, version, commits, edits, moved } = raw;
  if (schema !== "follow-me/messages@1" || !isPlanVersion(version)) throw broken;
  if (!isArray(commits) || !isArray(edits) || edits.length > MAX_EDITS) throw broken;
  const moves = parseMoves(moved);
  const read = commits.map(parseMessageCommit);
  const kept = edits.map(parseEdit);
  if (moves === null || read.includes(null) || kept.includes(null)) {
    throw broken;
  }
  return {
    version,
    commits: read.filter((c) => c !== null),
    edits: kept.filter((e) => e !== null),
    moved: moves,
  };
}

export function writeMessages(dir: string, kept: KeptMessages): void {
  writeJson(messagesPath(dir), { schema: "follow-me/messages@1", ...kept });
}

export function readSavedDraft(dir: string, version: PlanVersion): SavedDraft | null {
  return readRows(draftViewPath(dir, version), "follow-me/view@1");
}

function writeRows(path: string, schema: string, rows: ReadonlyMap<RepoPath, FileRows>): void {
  const files = [...rows.values()].map((file) => ({
    path: file.path,
    nextId: file.nextId,
    rows: file.rows.map((r) =>
      r.op === " " ? [r.op, r.id, r.text] : [r.op, r.id, r.text, r.commit],
    ),
  }));
  writeText(path, `${JSON.stringify({ schema, files })}\n`);
}

/** The lines shown before a plan version, whose names its rows take. */
function lineagePath(dir: string, version: PlanVersion): string {
  return join(dir, "reviews", `v${version}.from.json`);
}

/** A diff with the lineage its plan version was opened with. */
export function withLineage(dir: string, version: PlanVersion, diff: Diff): Diff {
  const lineage = readRows(lineagePath(dir, version), "follow-me/from@1")?.files;
  return lineage === undefined ? diff : { ...diff, lineage };
}

/**
 * Writes down, once, what was shown before this plan version: the version before it, as its draft
 * last had each file. Every reader of the new plan then names its rows alike.
 */
export async function keepLineage(session: Session, version: PlanVersion): Promise<void> {
  const path = lineagePath(session.dir, version);
  const before = session
    .plans()
    .filter((p) => p.version < version)
    .at(-1);
  if (before === undefined || existsSync(path)) return;
  const made = await diffOfPlan(session, before);
  if (made === null) return;
  const diff = withLineage(session.dir, before.version, made);
  const verdict = validatePlan(diff, serializePlanFile(before.file), { frozen: true });
  if (!verdict.ok) return;
  const shown = new Map<RepoPath, FileRows>(
    [...diff.textFiles.values()].map((file) => [file.path, plannedRows(verdict.plan, diff, file)]),
  );
  for (const [file, rows] of readSavedDraft(session.dir, before.version)?.files ?? []) {
    shown.set(file, rows);
  }
  writeRows(path, "follow-me/from@1", shown);
}

export function writeSavedDraft(dir: string, version: PlanVersion, draft: SavedDraft): void {
  writeRows(draftViewPath(dir, version), "follow-me/view@1", draft.files);
}

/**
 * The diff a stored plan was made on: the session's own when the plan is for this tip, else the
 * plan's base and tip loaded again. Null when those commits are gone from the repo.
 */
export async function diffOfPlan(session: Session, plan: StoredPlan): Promise<Diff | null> {
  const { base, tip } = plan.file;
  const files = plan.file.files ?? [];
  const mine = base === session.anchor.base && tip === session.anchor.tip;
  if (mine && files.length === 0 && session.diff.stored === undefined) return session.diff;
  try {
    return await diffWithStored(session.root, await loadDiff(session.root, base, tip), files);
  } catch (error) {
    if (error instanceof GitError) return null;
    throw error;
  }
}

/**
 * How the latest plan carries over to the branch as it is now, or null when that plan was made
 * for this tip. The old diff is loaded from the plan's own base and tip, so this gives the same
 * answer however many times it runs after the move.
 */
export async function sinceLastPlan(
  session: Session,
): Promise<
  (Evolution & { readonly since: PlanVersion; readonly settled: readonly string[] }) | null
> {
  const latest = session.plans().at(-1);
  if (latest === undefined || latest.file.tip === session.anchor.tip) return null;
  const { base, tip, files = [] } = latest.file;
  const oldDiff = await diffWithStored(
    session.root,
    await loadDiff(session.root, base, tip),
    files,
  );
  // What the last plan's messages had dropped of its own originals is not asked for again: the
  // reader may have taken it out, and the check names it either way.
  const said = latest.file.commits.map((c) => c.message);
  const settled = lostTrailers(oldDiff.originals ?? [], said).map((l) => trailerKey(l.trailer));
  return { since: latest.version, settled, ...evolvePlan(latest.file, oldDiff, session.diff) };
}

/**
 * Pure. The comments a review's `carried` names, whole, from the reviews that hold them: each
 * from the review of its version, its thread completed with the replies later versions stored
 * as earlierReplies. `reviews` are the session's reviews up to the one asking; a ref whose review
 * is missing is skipped, so a damaged session still reports the rest.
 */
export function sessionComments(
  refs: readonly CarriedRef[],
  reviews: readonly Review[],
): SessionComment[] {
  return refs.flatMap(({ comment: id, ...at }) => {
    const comment = reviews
      .find((r) => r.planVersion === at.version)
      ?.comments.find((c) => c.id === id);
    if (comment === undefined) return [];
    const later = reviews
      .filter((r) => r.planVersion > at.version)
      .sort((a, b) => a.planVersion - b.planVersion)
      .flatMap((r) => (r.earlierReplies ?? []).filter((e) => e.comment === id))
      .flatMap((e) => e.replies);
    const seen = new Set((comment.replies ?? []).map((r) => r.id));
    const replies = [...(comment.replies ?? []), ...later.filter((r) => !seen.has(r.id))];
    return [{ ...at, comment: replies.length === 0 ? comment : { ...comment, replies } }];
  });
}

/** "<name>.<pid>.<random>.tmp" as written by writeJson, the lock and the review server. */
function abandonedTemps(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => {
      const pid = Number(/\.([0-9]+)\.[0-9a-f-]+\.tmp$/.exec(name)?.[1]);
      return Number.isInteger(pid) && pid > 0 && !isAlive(pid);
    })
    .sort()
    .map((name) => join(dir, name));
}

/** Review drafts for a version at or below the latest finished review; none can be resumed. */
function deadReviewDrafts(reviewsDir: string): string[] {
  const latest = versions(reviewsDir).at(-1)?.version ?? 0;
  if (!existsSync(reviewsDir)) return [];
  return readdirSync(reviewsDir)
    .filter((name) => {
      const n = Number(/^v([1-9][0-9]*)\.draft\.json$/.exec(name)?.[1]);
      return Number.isInteger(n) && n <= latest;
    })
    .sort()
    .map((name) => join(reviewsDir, name));
}

/**
 * Finds what follow-me left behind in this worktree: sessions whose branch is gone, review drafts
 * no review can resume, locks and temp files of dead processes, and object quarantines of dead
 * applies. With all, the whole .follow-me/ directory. Removes them unless dryRun. Sessions held by
 * a live process are left alone, and all refuses while one exists.
 */
export async function cleanSessions(
  repo: string,
  opts: { readonly all: boolean; readonly dryRun: boolean },
): Promise<string[]> {
  const root = await rootOf(repo);
  const top = join(root, ".follow-me");
  await trustState(root);
  const sessions = existsSync(top)
    ? readdirSync(top, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => join(top, e.name))
        .sort()
    : [];
  const found: string[] = [];
  for (const dir of sessions) {
    const lock = readLock(join(dir, "lock"));
    if (lock.kind === "held") {
      if (!opts.all) continue;
      throw new SessionLockedError(
        `${dir} is busy: pid ${lock.pid} is running follow-me ${lock.command}; wait for it to finish or stop it`,
      );
    }
    if (opts.all) continue;
    const anchor = readAnchorIn(dir);
    if (anchor !== null && !(await branchExists(root, anchor.branch))) {
      found.push(dir);
      continue;
    }
    if (lock.kind === "stale") found.push(join(dir, "lock"));
    const reviews = join(dir, "reviews");
    found.push(
      ...abandonedTemps(dir),
      ...deadReviewDrafts(reviews),
      ...deadReviewDrafts(join(reviews, "walk")),
    );
  }
  if (opts.all && existsSync(top)) found.push(top);
  const objects = await objectsDir(root);
  for (const name of readdirSync(objects).sort()) {
    if (!name.startsWith(QUARANTINE_PREFIX)) continue;
    const pid = Number(name.slice(QUARANTINE_PREFIX.length).split("-")[0]);
    if (Number.isInteger(pid) && !isAlive(pid)) found.push(join(objects, name));
  }
  if (!opts.dryRun) for (const path of found) rmSync(path, { recursive: true, force: true });
  return found;
}

/** The plan as the page shows it: the draft saved beside the review lies over it. */
export type ShownPlan = {
  readonly diff: Diff;
  readonly commits: readonly ProjectedCommit[];
  /** A comment with its lines where they are now. */
  place(comment: Comment): Comment;
  /** A drafted file as commit `n` (1-based) leaves it; undefined for a file the draft left be. */
  textAt(path: RepoPath, n: number): string | null | undefined;
};

export function shownPlan(session: Session, version: PlanVersion): ShownPlan {
  const plain: ShownPlan = {
    diff: session.diff,
    commits: [],
    place: (comment) => comment,
    textAt: () => undefined,
  };
  const stored = session.plans().find((p) => p.version === version);
  if (stored === undefined) return plain;
  const verdict = validatePlan(session.diff, serializePlanFile(stored.file), { frozen: true });
  if (!verdict.ok) return plain;
  const { plan } = verdict;
  const named = withLineage(session.dir, version, session.diff);
  const saved = readSavedDraft(session.dir, version);
  if (saved === null || saved.files.size === 0) return { ...plain, commits: plan.commits };
  const { diff, commits } = draftedFrom(session.diff, plan.commits, saved.files);
  const planRows = planHunkRows(
    [...session.diff.textFiles.values()].map((file) => ({
      hunks: file.hunks,
      rows: plannedRows(plan, named, file),
    })),
  );
  const shown = {
    units: diff.units,
    idsOf: (unit: UnitId) => idsOfUnit(diff.units.get(unit)) ?? planRows.get(unit),
    commits,
  };
  return {
    diff,
    commits,
    place: (comment) => {
      const place = placeAnchor(comment, planRows, shown);
      if (place === null) return comment;
      const { changed: _changed, ...to } = place;
      return { ...comment, anchor: { kind: "hunk", ...to } };
    },
    textAt: (path, n) => {
      const file = saved.files.get(path);
      if (file === undefined) return undefined;
      const text = linesAt(file.rows, n - 1).join("");
      return text === "" && diff.textFiles.get(path)?.base === null ? null : text;
    },
  };
}
