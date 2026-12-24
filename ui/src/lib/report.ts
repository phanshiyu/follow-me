// The hand-off: where each item sits on the original branch, whether it goes to the merge
// request, which comment or concern it came from, and the markdown the reviewer copies. Pure.

import type { ReportItem, State, WireComment } from "./wire.ts";

/** "src/lib.js:17-18 (new)", "src/lib.js:12 (old)", the path alone, or null with no lines. */
export function locationOf(item: ReportItem): string | null {
  if (item.path === null) return null;
  const side =
    item.newLine !== null
      ? { end: item.newLine, start: item.startNewLine, label: "new" }
      : item.oldLine !== null
        ? { end: item.oldLine, start: item.startOldLine, label: "old" }
        : null;
  if (side === null) return item.path;
  const span =
    side.start === null || side.start === side.end ? `${side.end}` : `${side.start}-${side.end}`;
  return `${item.path}:${span} (${side.label})`;
}

/** The reviewer's toggle wins over what the server last said. */
export function isIncluded(
  item: ReportItem,
  overrides: ReadonlyMap<string, boolean>,
  id: string | null,
): boolean {
  return (id === null ? undefined : overrides.get(id)) ?? !item.excluded;
}

const ANSWER = "\n\n<details><summary>Answer</summary>\n\n";

/** A question's body splits into what was asked and the answer folded under it. */
export function splitAnswer(body: string): { said: string; answer: string | null } {
  const at = body.indexOf(ANSWER);
  if (at === -1) return { said: body, answer: null };
  return {
    said: body.slice(0, at),
    answer: body.slice(at + ANSWER.length).replace(/\n\n<\/details>\s*$/, ""),
  };
}

/** The fenced mermaid block a drawn answer sets between a question and its words. */
const PICTURE = /\n\n(`{3,})mermaid\n[\s\S]*?\n\1$/;

/** What was asked, apart from the picture the agent answered it with, or null without one. */
export function splitPicture(said: string): { asked: string; picture: string | null } {
  const at = PICTURE.exec(said)?.index;
  if (at === undefined) return { asked: said, picture: null };
  return { asked: said.slice(0, at), picture: said.slice(at + 2) };
}

/** ":4–5", or ":12 (old)": an item's lines, under a heading that already names its file. */
export function linesOf(item: ReportItem): string | null {
  const location = locationOf(item);
  if (location === null || item.path === null || location === item.path) return null;
  return location
    .slice(item.path.length)
    .replace(/ \(new\)$/, "")
    .replace("-", "–");
}

/**
 * The comment or concern an item came from: its id when the server sends one (the comment itself
 * may be one carried from an earlier version), else the one whose words the item carries. Null
 * when nothing matches, and the item then cannot be toggled.
 */
export function sourceOf(
  item: ReportItem,
  state: State,
): { readonly id: string; readonly comment: WireComment | null } | null {
  const { id } = item;
  if (id !== undefined) {
    const comment =
      state.comments.find((c) => c.id === id) ??
      state.carried?.find((c) => c.comment.id === id)?.comment ??
      null;
    return { id, comment };
  }
  if (item.kind === "concern") {
    const concern = state.commits
      .flatMap((c) => c.concerns ?? [])
      .find((k) => item.body.includes(k.text));
    return concern === undefined ? null : { id: concern.id, comment: null };
  }
  const { said } = splitAnswer(item.body);
  const comment = state.comments.find(
    (c) =>
      c.author !== "agent" &&
      (c.kind === "question") === (item.kind === "question") &&
      (said === c.body || said.endsWith(`\n\n${c.body}`)),
  );
  return comment === undefined ? null : { id: comment.id, comment };
}

/** Every included item under its location, ready to paste into a merge request. */
export function markdownOf(items: readonly ReportItem[]): string {
  return `${items.map((item) => `**${locationOf(item) ?? "General"}**\n\n${item.body.trim()}`).join("\n\n---\n\n")}\n`;
}

/** "code changed after v1", "code gone after v2", or null for an item on its own version. */
export function changedOf(item: ReportItem): string | null {
  if (item.changed === undefined) return null;
  return `code ${item.changed.gone ? "gone" : "changed"} after v${item.changed.since}`;
}

/**
 * One quoted row of an item: where it sits in what it was quoted from (the hunk's row, or the
 * snapshot's line), its diff mark, and its text without the line end.
 */
export type QuoteRow = { readonly at: number; readonly op: "+" | "-" | " "; readonly text: string };

/**
 * What the item quotes, as the diff showed it: the picked rows of this version's hunk with their
 * marks, else the words snapshotted when it was said (an earlier version's rows), unmarked.
 */
export function quoteOf(comment: WireComment | null, state: State): QuoteRow[] {
  if (comment === null) return [];
  const { anchor } = comment;
  const current = state.comments.some((c) => c.id === comment.id);
  const unit =
    anchor.kind === "hunk" && current ? state.units.find((u) => u.id === anchor.unit) : undefined;
  if (anchor.kind === "hunk" && unit?.kind === "hunk" && anchor.offsets !== undefined) {
    const rows = anchor.offsets.flatMap((at) => {
      const line = unit.body[at];
      return line === undefined ? [] : [{ at, op: line.op, text: line.text.replace(/\r?\n$/, "") }];
    });
    if (rows.length > 0) return rows;
  }
  return (comment.context.lines ?? []).map((text, at) => ({ at, op: " ", text }));
}
