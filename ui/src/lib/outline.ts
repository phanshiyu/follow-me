// What the index beside the document shows: commits grouped by section, the marks on each, and the
// progress line under them. Pure.

import { sectionOf, titleOf } from "./commit.ts";
import { percentOf, type Tally } from "./coverage.ts";
import type { Notice } from "./unread.ts";
import type { PreviousVersion, ProjectedCommit, Section } from "./wire.ts";

export type Group = {
  /** null for commits of a plan without sections, or for a run of commits that has none. */
  readonly section: Section | null;
  readonly commits: readonly ProjectedCommit[];
};

/**
 * Commits in document order, cut wherever the section changes. A plan with no sections at all is
 * one group, so the index shows a flat list without headings.
 */
export function groupsOf(commits: readonly ProjectedCommit[]): Group[] {
  const groups: { section: Section | null; commits: ProjectedCommit[] }[] = [];
  for (const commit of commits) {
    const section = sectionOf(commit);
    const last = groups.at(-1);
    if (last !== undefined && last.section === section) last.commits.push(commit);
    else groups.push({ section, commits: [commit] });
  }
  return groups;
}

export type Marks = {
  readonly viewed: boolean;
  /** Threads on the commit that are not resolved. */
  readonly open: number;
  /** Of those, the ones where the agent spoke last. */
  readonly waiting: number;
  /** Agent replies and explanations on the commit the reviewer has not opened. */
  readonly unread: number;
  /** Agent concerns not yet kept or dismissed. */
  readonly undecided: number;
  /** Of those, the blockers. */
  readonly blockers: number;
  /** The commit's executable added lines and how many the last test run ran. */
  readonly coverage?: Tally;
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * "4 · Guard add · read · 2 open threads · 1 agent concern · 67% of new lines covered": a row's
 * name and its tooltip.
 */
export function describeEntry(commit: ProjectedCommit, marks: Marks): string {
  const parts = [`${commit.index + 1}`, titleOf(commit.message)];
  if (marks.viewed) parts.push("read");
  if (marks.open > 0) parts.push(count(marks.open, "open thread", "open threads"));
  if (marks.unread > 0)
    parts.push(count(marks.unread, "unread agent reply", "unread agent replies"));
  if (marks.undecided > 0)
    parts.push(count(marks.undecided, "concern to decide", "concerns to decide"));
  if (marks.blockers > 0) parts.push(count(marks.blockers, "blocker", "blockers"));
  if (marks.coverage !== undefined && marks.coverage.total > 0)
    parts.push(`${percentOf(marks.coverage)}% of new lines covered`);
  return parts.join(" · ");
}

/** "3 of 8 read", or "All 8 read" once nothing is left. */
export function viewedOf(marks: readonly Marks[]): string {
  const viewed = marks.filter((m) => m.viewed).length;
  return viewed === marks.length && viewed > 0
    ? `All ${viewed} read`
    : `${viewed} of ${marks.length} read`;
}

/**
 * "5 of 7 read · 2 open threads · 1 concern to decide", each later part only when there are any:
 * where the review stands at its end.
 */
export function standingOf(marks: readonly Marks[], open: number): string {
  return [viewedOf(marks), ...stillOpen(marks, open)].join(" · ");
}

/** "2 open threads · 1 concern to decide", or what to say when nothing is: once all is viewed. */
export function leftOf(marks: readonly Marks[], open: number): string {
  const left = stillOpen(marks, open);
  return left.length === 0 ? "Nothing left open. Submit when you're ready." : left.join(" · ");
}

/**
 * Every unresolved thread of the review, the one count the title page and the submit dialog give:
 * those on commits, and those about the branch or left without a place. Concerns are counted apart.
 */
export function openThreadsOf(
  marks: readonly Marks[],
  onBranch: readonly { readonly id: string }[],
  resolved: ReadonlySet<string>,
): number {
  const branch = onBranch.filter((thread) => !resolved.has(thread.id)).length;
  return marks.reduce((sum, m) => sum + m.open, branch);
}

function stillOpen(marks: readonly Marks[], open: number): string[] {
  const undecided = marks.reduce((sum, m) => sum + m.undecided, 0);
  const parts: string[] = [];
  if (open > 0) parts.push(count(open, "open thread", "open threads"));
  if (undecided > 0) parts.push(count(undecided, "concern to decide", "concerns to decide"));
  return parts;
}

/** Unread agent words per commit index, from the notices and where each thread sits. */
export function unreadByCommit(
  unread: readonly Notice[],
  commitOf: ReadonlyMap<string, number>,
): Map<number, number> {
  const out = new Map<number, number>();
  for (const notice of unread) {
    if (notice.kind === "version" || notice.thread === null) continue;
    const commit = commitOf.get(notice.thread);
    if (commit !== undefined) out.set(commit, (out.get(commit) ?? 0) + 1);
  }
  return out;
}

/** The width from which the index opens by itself, so a laptop keeps the code wide. */
export const INDEX_OPEN_FROM_PX = 1280;

/** Open or not on load: the reviewer's last choice for this session, else by viewport width. */
export function indexOpenAtStart(saved: ReadonlySet<string>, width: number): boolean {
  if (saved.has("open")) return true;
  if (saved.has("closed")) return false;
  return width >= INDEX_OPEN_FROM_PX;
}

/**
 * What the agent's new plan version says to the reviewer's earlier questions, or null when it
 * answered none: "v2 answers your question", "v3 answers 1 of your 2 questions".
 */
export function answersLine(version: number, answered: number, asked: number): string | null {
  if (answered === 0) return null;
  if (asked === 1) return answered === 1 ? `v${version} answers your question` : null;
  return `v${version} answers ${answered} of your ${asked} questions`;
}

/** The first earlier question the new version answered, in the order they were asked. */
export function firstAnswered(previous: PreviousVersion | null): string | null {
  if (previous === null) return null;
  const answered = new Set(
    previous.responses.filter((r) => r.status === "answered").map((r) => r.comment),
  );
  return previous.comments.find((c) => c.kind === "question" && answered.has(c.id))?.id ?? null;
}

/** The commit to read next: the first one not marked Viewed, or null when all are. */
export function continueAt(marks: readonly Marks[]): number | null {
  const at = marks.findIndex((m) => !m.viewed);
  return at < 0 ? null : at;
}
