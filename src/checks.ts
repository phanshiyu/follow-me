/**
 * What follow-me does once a plan's page is up: parse every file the plan writes, then write it on
 * the split branch. checks/v<version>.json says how far that got, so a follow-me that was stopped
 * in the middle is finished by the next one.
 */

import {
  branchHead,
  type Signing,
  type SignMode,
  signing,
  treeOf,
  type WriteResult,
  writeBranch,
} from "./git.ts";
import type { ValidPlan } from "./plan.ts";
import { ownStart, type Session, stillRunning } from "./session.ts";
import { checkSyntax, type SyntaxReport } from "./syntax.ts";
import type { CheckResult, Checks, PlanVersion, ReviewMode, Sha } from "./types.ts";

export type SplitTarget = {
  readonly name: string;
  readonly sign: SignMode;
  /** Move a branch follow-me did not create. */
  readonly force: boolean;
};

export type Job = {
  readonly version: PlanVersion;
  readonly plan: ValidPlan;
  readonly mode: ReviewMode;
  /** --syntax: one command for every file in place of the built-in checkers. */
  readonly syntax: { readonly override?: string };
  /** Write the split although some files do not parse. */
  readonly allowSyntaxErrors: boolean;
  /** Where a split-mode plan is written. */
  readonly split: SplitTarget;
  /** The lines that name what does not parse. */
  report(syntax: SyntaxReport): readonly string[];
};

function short(sha: string): string {
  return sha.slice(0, 12);
}

export function describeSigning(s: Signing): string {
  return s.on ? `on (${s.format})` : "off";
}

/** "differs" when the branch's tree is not the tip's; "superseded" when a newer plan exists. */
export type Written = "written" | "differs" | "superseded";

/**
 * Writes a frozen plan as commits on the split branch, records it and says so. The split only ever
 * moves to the latest plan: a run that was still checking an older one leaves it where it is.
 */
export async function writeSplit(
  session: Session,
  plan: ValidPlan,
  version: PlanVersion,
  target: SplitTarget,
  say: (line: string) => void,
): Promise<Written> {
  const held = await session.holdSplit();
  try {
    const latest = session.plans().at(-1)?.version;
    if (latest !== version) {
      say(`${target.name} not written: plan v${latest} is newer than v${version}`);
      return "superseded";
    }
    return (await writeLatest(session, plan, version, target, say)) ? "written" : "differs";
  } finally {
    held.release();
  }
}

/** What follow-me left the split at, or null when it never wrote a branch of that name. */
async function expected(session: Session, name: string): Promise<Sha | null> {
  const last = session.applied();
  if (last?.branch !== name) return null;
  const at = await branchHead(session.root, name);
  return at !== null && at === last.before ? last.before : last.head;
}

/** The write itself. False when the branch's tree differs from the tip's, as the proof line says. */
async function writeLatest(
  session: Session,
  plan: ValidPlan,
  version: PlanVersion,
  target: SplitTarget,
  say: (line: string) => void,
): Promise<boolean> {
  const { name } = target;
  const signed = await signing(session.root, target.sign);
  const last = session.applied();
  // Signatures can differ per run, so the record, not SHA equality, decides that nothing changed.
  const recorded =
    last !== null &&
    last.branch === name &&
    last.version === version &&
    last.hash === plan.hash &&
    last.signed === signed.on &&
    (await branchHead(session.root, name)) === last.head;
  const result: Omit<WriteResult, "commits"> = recorded
    ? { kind: "unchanged", branch: name, head: last.head }
    : await writeBranch(session.root, session.diff, plan, {
        name,
        source: session.anchor.branch,
        expectedOld: await expected(session, name),
        force: target.force,
        sign: signed.on,
        // Recorded first, so a write cut off here is still known for follow-me's own.
        moving: (head, before) =>
          session.recordApplied(
            { version, hash: plan.hash },
            { branch: name, head, signed: signed.on, ...(before === null ? {} : { before }) },
          ),
      });
  session.recordApplied({ version, hash: plan.hash }, { ...result, signed: signed.on });
  const count = plan.commits.length;
  say(
    `${result.kind} ${result.branch} at ${short(result.head)} from plan v${version} (${count} commit${count === 1 ? "" : "s"})`,
  );
  say(`signing: ${describeSigning(signed)}`);
  const tree = await treeOf(session.root, result.head);
  const same = tree === session.anchor.tipTree;
  say(
    `proof: ${result.branch}^{tree} ${tree} ${same ? "equals" : "DIFFERS FROM"} ${session.anchor.branch}^{tree} ${session.anchor.tipTree}`,
  );
  return same;
}

/** Records that this process is about to check `version`, before anyone is shown it. */
export function markRunning(
  session: Session,
  version: PlanVersion,
  hash: string,
  mode: ReviewMode,
): void {
  const head = { schema: "follow-me/checks@1", version, hash, mode } as const;
  session.writeChecks({ ...head, state: "running", pid: process.pid, started: ownStart() });
}

/** Records a finished result for a version that has a record; apply's own gate made it. */
export function markDone(session: Session, version: PlanVersion, result: CheckResult): void {
  const before = session.checks(version);
  if (before === null) return;
  const { schema, hash, mode } = before;
  session.writeChecks({ schema, version, hash, mode, state: "done", ...result });
}

/** Whether a record has something the page marks. */
export function marks(checks: Checks | null): boolean {
  return checks?.state === "done" && (checks.issues.length > 0 || checks.failure !== null);
}

/** Whether another process is still at work on this record. */
export function underway(checks: Checks | null): boolean {
  return (
    checks?.state === "running" &&
    checks.pid !== process.pid &&
    stillRunning(checks.pid, checks.started)
  );
}

/** Whether the record was left by a process that stopped before it finished. */
export function interrupted(checks: Checks | null): boolean {
  return checks?.state === "running" && !stillRunning(checks.pid, checks.started);
}

/**
 * Checks a plan that is already frozen and shown, and writes its split. It never throws for what
 * the plan or the repo does wrong: the reviewer is on the page, so it records why and says so.
 */
export async function finishPlan(
  session: Session,
  job: Job,
  say: (line: string) => void,
): Promise<CheckResult> {
  const { version, plan, mode, split } = job;
  markRunning(session, version, plan.hash, mode);
  let issues: CheckResult["issues"] = [];
  let blocked = false;
  let failure: string | null = null;
  try {
    const syntax = await checkSyntax(plan, job.syntax);
    issues = syntax.issues;
    if (issues.length > 0) for (const line of job.report(syntax)) say(line);
    blocked = issues.length > 0 && !job.allowSyntaxErrors;
    if (mode === "split") {
      if (blocked) say(`${split.name} not written: fix the commits above`);
      else if ((await writeSplit(session, plan, version, split, say)) === "differs") {
        failure = `the tree of ${split.name} differs from ${session.anchor.branch}`;
      }
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    say(mode === "split" ? `${split.name} not written: ${failure}` : `checks failed: ${failure}`);
  }
  const result: CheckResult = { issues, blocked, failure };
  markDone(session, version, result);
  return result;
}
