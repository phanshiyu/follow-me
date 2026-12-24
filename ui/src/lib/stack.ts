// What the stack picker shows beside each commit. Pure.

import type { Placement } from "./carried.ts";
import type { ConcernDecision, ProjectedCommit, WireComment } from "./wire.ts";

export type Badges = {
  /** Threads on this commit that are not resolved. */
  readonly open: number;
  /** Of those, the ones where the agent spoke last, so the reviewer owes the next word. */
  readonly waiting: number;
  readonly undecided: number;
  /** Of the undecided, the blockers: the one kind of concern that may be marked in red. */
  readonly blockers: number;
};

/** The agent spoke last: it started the thread and nobody answered, or its reply is the latest. */
export function waitingOnReviewer(comment: WireComment): boolean {
  const last = comment.replies?.at(-1);
  return last === undefined ? comment.author === "agent" : last.author === "agent";
}

/**
 * One commit's badges. Threads carried from an earlier plan version count where the current plan
 * placed them, so a version swap does not make open threads vanish from the counts.
 */
export function badgesOf(
  commit: ProjectedCommit,
  comments: readonly WireComment[],
  decisions: readonly ConcernDecision[],
  resolved: ReadonlySet<string>,
  carried: readonly Placement[] = [],
): Badges {
  const here = [
    ...comments.filter((c) => c.anchor.kind !== "plan" && c.anchor.commit === commit.index),
    ...carried.filter((p) => p.commit === commit.index).map((p) => p.comment),
  ];
  const open = here.filter((c) => !resolved.has(c.id));
  const decided = new Set(decisions.map((d) => d.concern));
  const undecided = (commit.concerns ?? []).filter((k) => !decided.has(k.id));
  return {
    open: open.length,
    waiting: open.filter(waitingOnReviewer).length,
    undecided: undecided.length,
    blockers: undecided.filter((k) => k.severity === "blocker").length,
  };
}
