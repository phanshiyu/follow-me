/**
 * Finishing a review of the author's own branch: the working draft becomes commits as the page
 * shows it. The branch takes one more commit and the split takes the page's commits. Every check
 * comes before the first ref moves, so a refusal leaves the repository as it was.
 */
import { markDone, markRunning, writeSplit } from "./checks.ts";
import { EVERY_COMMIT, linesAt } from "./draft.ts";
import { type DraftPlan, differsFromPage, draftPlan } from "./draft-plan.ts";
import {
  blobsAt,
  branchHead,
  checkedOutBranches,
  checkStill,
  commitDraft,
  gitDirOf,
  gitVersion,
  isPlainDescendant,
  loadDiff,
  moveBranch,
  otherAuthors,
  pathsChanged,
  type SignMode,
  signing,
  treeFiles,
  treeState,
} from "./git.ts";
import { serializePlanFile, type ValidPlan, validatePlan } from "./plan.ts";
import {
  diffWithStored,
  extractSession,
  type FrozenPlan,
  frozenPlan,
  openSessionAt,
  type Session,
} from "./session.ts";
import { checkSyntax, type SyntaxIssue } from "./syntax.ts";
import { asText } from "./text.ts";
import type {
  DraftName,
  DraftSnapshot,
  FinishRequest,
  FinishStatus,
  PlanFile,
  PlanVersion,
  RepoPath,
  Sha,
} from "./types.ts";
import { lookAt } from "./worktree.ts";

/** What stops a finish, said to the reader as it is. */
export class FinishRefusedError extends Error {
  override readonly name = "FinishRefusedError";
  /** The branch has its commit and only the split is left. */
  readonly split: boolean;
  constructor(message: string, split = false) {
    super(message);
    this.split = split;
  }
}

export type Finishing = {
  /** The session folder, .follow-me/<branch>. */
  readonly dir: string;
  readonly version: PlanVersion;
  /** The draft as one read of the tree found it, after the press. */
  readonly snapshot: DraftSnapshot;
  readonly request: FinishRequest;
  /** The messages the reader changed on the page, by the commit's place in the plan. */
  readonly messages: ReadonlyMap<number, string>;
};

export type FinishSteps = {
  say(step: string): void;
  /**
   * Puts the plan of the new commits on the page; pages says which commit of the old one each of
   * its commits is.
   */
  show(version: PlanVersion, hash: string, pages?: readonly number[]): Promise<void>;
};

export type Finished = Extract<FinishStatus, { state: "done" }>;

/** The message of the commit the branch gets; the split holds the fixes where they belong. */
const MESSAGE = "Apply review fixes";

/** Hooks are run by `git hook run`, which came with this version. */
const OLDEST_GIT = [2, 36] as const;

const PAUSED = {
  busy: "git is busy in this repository; try again",
  "other-branch": "another branch is checked out",
  operation: "a merge, rebase or cherry-pick is in progress",
  rewritten: "the branch was rewritten under this review",
} as const;

const listed = (paths: readonly RepoPath[]): string => paths.map(asText).join(", ");

async function ableGit(root: string): Promise<void> {
  const version = await gitVersion(root);
  const [major = 0, minor = 0] = version.split(".").map(Number);
  const [wantedMajor, wantedMinor] = OLDEST_GIT;
  if (major > wantedMajor || (major === wantedMajor && minor >= wantedMinor)) return;
  throw new FinishRefusedError(
    `committing from the page needs git ${wantedMajor}.${wantedMinor} or newer, and this is git ${version}`,
  );
}

/** The branch's head, when the tree still shows it as the reader's own commits on the plan's tip. */
async function headOf(frozen: FrozenPlan): Promise<Sha> {
  const { root, branch, diff } = frozen;
  const state = await treeState(root, await gitDirOf(root), branch, diff.tip, true);
  if (state !== "ok") throw new FinishRefusedError(PAUSED[state]);
  const head = await branchHead(root, branch);
  if (head === null || !(await isPlainDescendant(root, diff.tip, head))) {
    throw new FinishRefusedError(PAUSED.rewritten);
  }
  const others = await otherAuthors(root, diff.tip, head);
  if (others.length > 0) {
    throw new FinishRefusedError(
      `${branch} has commits by ${others.join(", ")} since the review began, which the split would ` +
        'put under one name; ask your agent to run "follow-me extract" and plan it again',
    );
  }
  return head;
}

/** A removal the page draws line by line needs no word from the reader. */
function asks(name: DraftName, snapshot: DraftSnapshot): boolean {
  return !(name.why === "removed" && snapshot.rows.has(name.path));
}

const WHY: Partial<Record<DraftName["why"], string>> = {
  untracked: "not in git",
  removed: "removed from git, kept on disk",
};

/** Every file named only needs an answer, since the page does not show what would be committed. */
function answered(snapshot: DraftSnapshot, request: FinishRequest): void {
  const { names } = snapshot.draft;
  const include = new Set(request.include);
  const leaveOut = new Set(request.leaveOut);
  const open = names.filter(
    (n) => asks(n, snapshot) && !include.has(n.path) && !leaveOut.has(n.path),
  );
  if (open.length > 0) {
    const each = open.map((n) => `${asText(n.path)} (${WHY[n.why] ?? n.why})`);
    throw new FinishRefusedError(
      `say whether these go in, since the page does not show their lines: ${each.join(", ")}`,
    );
  }
  // The page's own names are all that may be asked for, or a request could bring in any file.
  const named = new Set(names.map((n) => n.path));
  const unnamed = request.include.filter((p) => !named.has(p));
  if (unnamed.length > 0) {
    throw new FinishRefusedError(`the page does not name ${listed(unnamed)}; look again`);
  }
  const unknown = names.filter((n) => n.why === "untracked" && include.has(n.path));
  if (unknown.length > 0) {
    const paths = listed(unknown.map((n) => n.path));
    throw new FinishRefusedError(`git does not have ${paths}; run git add, or leave it out`);
  }
}

type Choice = {
  /** The files to take from the working tree. */
  readonly paths: readonly RepoPath[];
  /** The files to take out of git. */
  readonly removed: readonly RepoPath[];
  /** Drafted files whose executable bit the reader left as it was. */
  readonly modes: ReadonlyMap<RepoPath, "100644" | "100755">;
  readonly include: ReadonlySet<RepoPath>;
  readonly snapshot: DraftSnapshot;
};

function checked(request: FinishRequest, snapshot: DraftSnapshot, planned: number): void {
  const { draft } = snapshot;
  if (draft.state === "paused") throw new FinishRefusedError(draft.reason ?? "the draft paused");
  if (draft.more > 0) {
    throw new FinishRefusedError("too many files are not shown; add or ignore them first");
  }
  answered(snapshot, request);
  const { loose } = request;
  if (loose !== null && "into" in loose && (loose.into < 0 || loose.into >= planned)) {
    throw new FinishRefusedError(`there is no commit ${loose.into + 1}`);
  }
  if (loose !== null && "message" in loose && loose.message.trim() === "") {
    throw new FinishRefusedError("the new commit needs a message");
  }
  if (loose === null && draft.commits.length > planned) {
    const waiting = draft.files.filter((f) => f.refs.some((r) => r.commit === planned));
    const paths = listed(waiting.map((f) => f.path));
    throw new FinishRefusedError(`${paths} holds lines in no commit yet: choose where they go`);
  }
}

async function chosen(
  input: Finishing,
  frozen: FrozenPlan,
  head: Sha,
  planned: number,
): Promise<Choice> {
  const { snapshot, request } = input;
  checked(request, snapshot, planned);
  const { rows, gone } = snapshot;
  const committed = await pathsChanged(frozen.root, frozen.diff.tip, head);
  const include = new Set(request.include);
  const why = new Map(snapshot.draft.names.map((n) => [n.path, n.why]));
  // Leaving out only the executable bit of a drafted file still takes its lines.
  const kept = request.leaveOut.filter((p) => why.get(p) === "mode" && rows.has(p));
  const left = new Set(request.leaveOut.filter((p) => !kept.includes(p)));
  const already = [...left].filter((p) => committed.has(p));
  if (already.length > 0) {
    throw new FinishRefusedError(`${listed(already)} is already committed on the branch`);
  }
  const before = await treeFiles(frozen.root, head);
  const modes = new Map(
    kept.flatMap((path): [RepoPath, "100644" | "100755"][] => {
      const mode = before.get(path)?.mode;
      return mode === "100644" || mode === "100755" ? [[path, mode]] : [];
    }),
  );
  const all = [...new Set([...rows.keys(), ...include, ...committed])].filter((p) => !left.has(p));
  const takenOut = new Set([...gone, ...[...include].filter((p) => why.get(p) === "removed")]);
  return {
    paths: all.filter((p) => !takenOut.has(p)),
    removed: all.filter((p) => takenOut.has(p)),
    modes,
    include,
    snapshot,
  };
}

const saved = (paths: readonly RepoPath[]): FinishRefusedError =>
  new FinishRefusedError(`${listed(paths)} was saved while committing; look again, then finish`);

/** Refuses a commit that holds anything the page did not show when Commit was pressed. */
async function asShown(frozen: FrozenPlan, head: Sha, commit: Sha, choice: Choice): Promise<void> {
  const { root, diff } = frozen;
  const { rows, gone, stamps, links } = choice.snapshot;
  const changed = [...(await pathsChanged(root, diff.tip, commit))];
  const stray = changed.filter((p) => !rows.has(p) && !choice.include.has(p));
  if (stray.length > 0) {
    throw new FinishRefusedError(
      `the page does not show the changes to ${listed(stray)}; look again, then finish`,
    );
  }
  // Files taken by name have no lines to compare, so what they looked like is.
  const touched = choice.paths.filter((path) => {
    if (!choice.include.has(path) || links.has(path)) return false;
    const seen = lookAt(root, path);
    return seen.kind === "absent" || seen.stamp !== stamps.get(path);
  });
  if (touched.length > 0) throw saved(touched);
  const [before, after] = await Promise.all([treeFiles(root, head), treeFiles(root, commit)]);
  const drafted = [...rows.keys()];
  const removed = new Set(gone);
  const present = drafted.filter((p) => after.has(p));
  const bytes = await blobsAt(root, commit, present);
  const differs = drafted.filter((path) => {
    if (removed.has(path)) return after.has(path);
    const file = rows.get(path)?.rows ?? [];
    // An executable bit the reader was not asked about stays as it was.
    const was = before.get(path)?.mode;
    const flipped = !choice.include.has(path) && was !== undefined && was !== after.get(path)?.mode;
    return !after.has(path) || bytes.get(path) !== linesAt(file, EVERY_COMMIT).join("") || flipped;
  });
  if (differs.length > 0) throw saved(differs);
  const named = [...links].filter(([path]) => choice.include.has(path));
  const off = named.filter(([path, at]) => after.get(path)?.blob !== at);
  if (off.length > 0) throw saved(off.map(([path]) => path));
}

type Next = { readonly made: DraftPlan; readonly plan: ValidPlan };

/** The plan file with the reader's messages; pages says which shown commit each of its own is. */
function said(
  file: PlanFile,
  pages: readonly number[],
  messages: ReadonlyMap<number, string>,
): PlanFile {
  const commits = file.commits.map((commit, i) => {
    const message = messages.get(pages[i] ?? i);
    return message === undefined ? commit : { ...commit, message };
  });
  return { ...file, commits };
}

/** The plan of the new commit, refused unless each of its commits holds what the page shows. */
async function nextPlan(
  frozen: FrozenPlan,
  baseRef: string,
  commit: Sha,
  choice: Choice,
  { request: { loose }, messages }: Finishing,
): Promise<Next> {
  const { root, plan, diff } = frozen;
  const next = await loadDiff(root, baseRef, commit);
  if (next.base !== diff.base) {
    throw new FinishRefusedError("the branch this is based on moved; ask your agent to re-plan");
  }
  const drafted = { plan, diff, next, rows: choice.snapshot.rows };
  const into = loose !== null && "into" in loose ? loose.into : undefined;
  const message = loose !== null && "message" in loose ? loose.message.trim() : null;
  const laid = draftPlan(drafted, {
    unplaced: message ?? "Not in a commit yet",
    dropEmpty: true,
    ...(into === undefined ? {} : { into }),
  });
  const made = { ...laid, file: said(laid.file, laid.pages, messages) };
  if (message === null && made.pages.includes(plan.commits.length)) {
    throw new FinishRefusedError("some changes are in no commit yet: choose where they go");
  }
  if (made.file.commits.length === 0) {
    throw new FinishRefusedError("the draft takes back every change of the branch");
  }
  const overlaid = await diffWithStored(root, next, made.file.files ?? []);
  const verdict = validatePlan(overlaid, serializePlanFile(made.file), { frozen: true });
  if (!verdict.ok) {
    throw new FinishRefusedError(`the commits could not be made: ${verdict.issues[0]?.kind}`);
  }
  const [wrong] = differsFromPage(drafted, made, verdict.plan, into, choice.include);
  if (wrong !== undefined) {
    throw new FinishRefusedError(
      `commit ${wrong.commit + 1} would not hold ${asText(wrong.path)} as the page shows it`,
    );
  }
  return { made, plan: verdict.plan };
}

/** Parse errors the fixes bring; those the review already had were seen on the page. */
async function parsed(
  plan: ValidPlan,
  known: readonly SyntaxIssue[],
): Promise<readonly SyntaxIssue[]> {
  const { issues } = await checkSyntax(plan, {});
  const had = new Set(known.map((i) => i.path));
  const fresh = issues.find((i) => !had.has(i.path));
  if (fresh !== undefined) {
    throw new FinishRefusedError(
      `commit ${fresh.commit + 1} would not parse: ${asText(fresh.path)}: ${fresh.message}`,
    );
  }
  return issues;
}

type Target = { readonly name: string; readonly sign: SignMode; readonly force: boolean };

/** The split follow-me writes, refused early when something would stop its write. */
async function splitTarget(session: Session): Promise<Target> {
  const applied = session.applied();
  const name = applied?.branch ?? `${session.anchor.branch}-split`;
  const worktree = (await checkedOutBranches(session.root)).get(name);
  if (worktree !== undefined) {
    throw new FinishRefusedError(
      `${name} is checked out in ${worktree}; switch that worktree to another branch first`,
    );
  }
  const at = await branchHead(session.root, name);
  const ours = applied?.branch === name && (at === applied.head || at === applied.before);
  if (at !== null && !ours) {
    throw new FinishRefusedError(
      `${name} holds commits follow-me did not write; delete or rename it, then finish again`,
    );
  }
  const signed = applied?.signed ?? null;
  return { name, sign: signed === null ? "config" : signed ? "on" : "off", force: false };
}

type Writing = {
  readonly session: Session;
  readonly plan: ValidPlan;
  readonly version: PlanVersion;
  readonly target: Target;
  readonly issues: readonly SyntaxIssue[];
};

async function split({ session, plan, version, target, issues }: Writing): Promise<void> {
  const said: string[] = [];
  let failure: string | null = null;
  try {
    const written = await writeSplit(session, plan, version, target, (line) => said.push(line));
    if (written === "differs") failure = `the tree of ${target.name} differs from the branch`;
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  markDone(session, version, { issues, blocked: false, failure });
  if (failure !== null) throw new Error(failure);
}

/**
 * What is left once the branch holds the draft, so a failure here says that it does, and that only
 * the split is left.
 */
async function afterCommit<T>(holds: string, name: string, rest: () => Promise<T>): Promise<T> {
  try {
    return await rest();
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new FinishRefusedError(`${holds}. ${name} was not written: ${why}`, true);
  }
}

export async function finishDraft(input: Finishing, on: FinishSteps): Promise<Finished> {
  const { dir, version } = input;
  on.say("Checking the draft");
  const session = await openSessionAt(dir);
  const newest = session.plans().at(-1);
  if (newest !== undefined && newest.version !== version) {
    // A plan for this tip that never reached the page, as when a swap failed: show it now.
    if (newest.file.tip === session.anchor.tip) await on.show(newest.version, newest.hash);
    throw new FinishRefusedError("a newer plan is open; look again, then finish");
  }
  await ableGit(session.root);
  const frozen = await frozenPlan(dir, version);
  const { root, branch, diff } = frozen;
  const target = await splitTarget(session);
  const head = await headOf(frozen);
  const choice = await chosen(input, frozen, head, frozen.plan.commits.length);
  const checks = session.checks(version);
  const known = checks?.state === "done" ? checks.issues : [];
  const done = (commit: Sha | null, commits: number, shown: PlanVersion): Finished => ({
    state: "done",
    branch,
    commit,
    split: target.name,
    commits,
    version: shown,
  });

  // Nothing in the files changed and only messages did: the split is rewritten, the branch is not.
  const wording = choice.paths.length + choice.removed.length === 0 && input.messages.size > 0;
  on.say(wording ? "Rewriting the messages" : `Committing on ${branch}`);
  const sign = (await signing(root, "config")).on;
  const { paths, removed, modes } = choice;
  const commit =
    paths.length + removed.length === 0
      ? head
      : await commitDraft(root, {
          head,
          paths,
          removed,
          modes,
          message: MESSAGE,
          sign,
        });
  await asShown(frozen, head, commit, choice);
  if (commit === diff.tip && input.messages.size > 0) {
    const pages = frozen.plan.commits.map((c) => c.index);
    const file = said(frozen.plan.file, pages, input.messages);
    const verdict = validatePlan(diff, serializePlanFile(file), { frozen: true });
    if (!verdict.ok) {
      throw new FinishRefusedError(`the commits could not be made: ${verdict.issues[0]?.kind}`);
    }
    const next = verdict.plan;
    await checkStill(root, branch, head);
    on.say("Moving the page to the new messages");
    const nextVersion = session.freeze(next);
    session.writeDraft(serializePlanFile(next.file));
    markRunning(session, nextVersion, next.hash, "split");
    await on.show(nextVersion, next.hash, pages);
    on.say(`Writing ${target.name}`);
    const writing = { session, plan: next, version: nextVersion, target, issues: known };
    await afterCommit(`${branch} needed no commit`, target.name, () => split(writing));
    return { ...done(null, next.commits.length, nextVersion), messagesOnly: true };
  }
  if (commit === diff.tip) {
    // Nothing new to commit, as after a split that could not be written.
    on.say(`Writing ${target.name}`);
    await checkStill(root, branch, head);
    const writing = { session, plan: frozen.plan, version, target, issues: known };
    await afterCommit(`${branch} already has the draft`, target.name, () => split(writing));
    return done(null, frozen.plan.commits.length, version);
  }

  const { baseRef } = session.anchor;
  let next = await nextPlan(frozen, baseRef, commit, choice, input);
  const issues = await parsed(next.plan, known);
  let made = head;
  if (commit === head) await checkStill(root, branch, head);
  else made = await moveBranch(root, { branch, from: head, to: commit }, [...paths, ...removed]);

  const holds =
    commit === head ? `${branch} already has the draft` : `${branch} has the new commit`;
  return afterCommit(holds, target.name, async () => {
    // A hook may have reworded the commit, and the plan is for the one the branch has.
    const tip = commit === head ? head : made;
    if (tip !== commit) next = await nextPlan(frozen, baseRef, tip, choice, input);
    on.say("Moving the page to the new commits");
    const nextVersion = session.freeze(next.plan);
    const moved = await extractSession(root, { branch, base: baseRef });
    moved.writeDraft(serializePlanFile(next.made.file));
    markRunning(moved, nextVersion, next.plan.hash, "split");
    await on.show(nextVersion, next.plan.hash, next.made.pages);

    on.say(`Writing ${target.name}`);
    const writing = { session: moved, plan: next.plan, version: nextVersion, target, issues };
    await split(writing);
    return done(commit === head ? null : tip, next.plan.commits.length, nextVersion);
  });
}

/**
 * Writes the split of the newest plan, for a finish whose commit was made and whose split was not.
 * It commits nothing. `shown` is the plan version the page is on.
 */
export async function finishSplit(
  dir: string,
  shown: PlanVersion,
  on: FinishSteps,
): Promise<Finished> {
  const session = await openSessionAt(dir);
  const { branch, tip } = session.anchor;
  const latest = session.plans().at(-1);
  if (latest === undefined || latest.file.tip !== tip) {
    throw new FinishRefusedError(`${branch} has commits the plan does not; press Commit`);
  }
  const target = await splitTarget(session);
  const verdict = validatePlan(session.diff, serializePlanFile(latest.file), { frozen: true });
  if (!verdict.ok) throw new FinishRefusedError(`plan v${latest.version} no longer fits ${branch}`);
  const { plan } = verdict;
  await afterCommit(`${branch} already has the draft`, target.name, async () => {
    if (shown !== latest.version) await on.show(latest.version, plan.hash);
    on.say(`Writing ${target.name}`);
    const checks = session.checks(latest.version);
    const issues = checks?.state === "done" ? checks.issues : [];
    markRunning(session, latest.version, plan.hash, "split");
    await split({ session, plan, version: latest.version, target, issues });
  });
  // Two plans for one tip differ in their words alone, so this split writes messages only.
  const before = session.plans().at(-2);
  return {
    state: "done",
    branch,
    commit: null,
    split: target.name,
    commits: plan.commits.length,
    version: latest.version,
    ...(before?.file.tip === latest.file.tip ? { messagesOnly: true as const } : {}),
  };
}
