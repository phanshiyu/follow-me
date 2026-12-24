// Drawings: the agent's "I can draw this" chips, the reviewer's requests for a diagram, and where a
// thread with a diagram, or with wide words such as a table, sits. Neither is squeezed into the
// margin. Pure.

import type { Placement } from "./carried.ts";
import { hasFigure, isWide } from "./markdown.ts";
import { anchorFor, rowsOfAnchor, snapshotRows } from "./selection.ts";
import type {
  NewComment,
  Offer,
  OfferId,
  ProjectedCommit,
  State,
  TextHunk,
  Unit,
  UnitId,
  WireComment,
} from "./wire.ts";

/**
 * An offer's label as the line the reviewer presses: "Draw UploadButton as a state machine". An
 * article or question word the label opens with is set small, since it no longer opens the line.
 */
export function chipText(label: string): string {
  const thing = label
    .trim()
    .replace(/^draw\s+/i, "")
    .replace(/^(The|A|An|How|What|Why|Where)\b/, (word) => word.toLowerCase());
  return `Draw ${thing}`;
}

/**
 * The offers of a commit still open as chips at one place: `unit` for those above a hunk, null for
 * those under the message. One accepted, on this version or an earlier one, or dismissed, or in
 * `gone` (the page is accepting or dismissing it), shows no chip.
 */
export function openOffers(
  commit: ProjectedCommit,
  unit: UnitId | null,
  state: Pick<State, "comments" | "carried" | "dismissedOffers">,
  gone: ReadonlySet<OfferId>,
): Offer[] {
  const done = new Set<string>([...(state.dismissedOffers ?? []), ...gone]);
  for (const c of [...state.comments, ...(state.carried ?? []).map((x) => x.comment)]) {
    if (c.offer !== undefined) done.add(c.offer);
  }
  return (commit.offers ?? []).filter(
    (offer) => (offer.unit ?? null) === unit && !done.has(offer.id),
  );
}

/** The thread opens with a diagram or one of its replies carries one. */
export function hasDiagram(comment: WireComment): boolean {
  return (
    comment.diagram !== undefined || (comment.replies ?? []).some((r) => r.diagram !== undefined)
  );
}

/**
 * The turn of a thread shown whole, outside the capped conversation: the newest with a drawing or
 * a table. Turn 0 is the opening words, turn i the i-th reply; null when there is none.
 */
export function figureTurn(comment: WireComment): number | null {
  const turns = [comment, ...(comment.replies ?? [])];
  const at = turns.findLastIndex((turn) => turn.diagram !== undefined || hasFigure(turn.body));
  return at < 0 ? null : at;
}

/** The agent's latest words in a thread: its last reply, else the opening of a thread it started. */
function agentsLatest(comment: WireComment): string | null {
  const reply = (comment.replies ?? []).findLast((r) => r.author === "agent");
  if (reply !== undefined) return reply.body;
  return comment.author === "agent" ? comment.body : null;
}

/**
 * The agent's latest words hold something wider than a margin note: a table, or a long code
 * line. Earlier words scroll in place; only what the agent says last moves the thread.
 */
export function hasWideWords(comment: WireComment): boolean {
  const words = agentsLatest(comment);
  return words !== null && isWide(words);
}

/**
 * Whether a thread sits full width in the text column rather than in the margin: once it has a
 * diagram, while the agent's latest words are wider than the margin, and while it is a drawing
 * request with no rows of its own, which waits where its drawing will land.
 */
export function fullWidth(comment: WireComment, onRows: boolean): boolean {
  return hasDiagram(comment) || hasWideWords(comment) || (comment.draw === true && !onRows);
}

/** What sits full width at a place with no row of its own: threads of this version and carried ones. */
export type Wide = {
  readonly comments: readonly WireComment[];
  readonly placed: readonly Placement[];
};

/**
 * The full-width threads at one place that no row holds: on the whole hunk `unit`, or for `unit`
 * null on the commit's message or position.
 */
export function wideAt(
  commit: ProjectedCommit,
  unit: UnitId | null,
  state: Pick<State, "comments">,
  placements: readonly Placement[],
  units: ReadonlyMap<UnitId, Unit>,
): Wide {
  const comments = state.comments.filter((c) => {
    const { anchor } = c;
    if (anchor.kind === "plan" || anchor.commit !== commit.index) return false;
    if (unit === null) return anchor.kind !== "hunk" && fullWidth(c, false);
    if (anchor.kind !== "hunk" || anchor.unit !== unit) return false;
    const hunk = units.get(unit);
    const rows = hunk?.kind === "hunk" ? rowsOfAnchor(anchor, hunk.body) : [];
    return rows.length === 0 && fullWidth(c, false);
  });
  const placed = placements.filter(
    (p) =>
      p.commit === commit.index && p.unit === unit && p.row === null && fullWidth(p.comment, false),
  );
  return { comments, placed };
}

/** The card's name: an offer by its label, a request as one, else the thread's own default. */
export function drawingLabel(comment: WireComment, commit: ProjectedCommit): string | undefined {
  const offer = (commit.offers ?? []).find((o) => o.id === comment.offer);
  if (offer !== undefined) return `Offer: ${offer.label}`;
  return comment.draw === true ? "Diagram request" : undefined;
}

/**
 * The question that accepts an offer: on the hunk for a unit offer, on the message for a commit
 * offer, with the label as its words, so `watch` and the report read it like any request.
 */
export function acceptance(
  offer: Offer,
  commit: ProjectedCommit,
  units: ReadonlyMap<UnitId, Unit>,
): NewComment {
  const unit = offer.unit === undefined ? undefined : units.get(offer.unit);
  return {
    kind: "question",
    draw: true,
    offer: offer.id,
    body: offer.label,
    anchor:
      offer.unit === undefined
        ? { kind: "message", commit: commit.index }
        : { kind: "hunk", unit: offer.unit, commit: commit.index, changes: null },
    context: { commitMessage: commit.message, path: unit?.path ?? null },
  };
}

/**
 * A request for a diagram of picked rows. Its words are empty: the agent reads the place from the
 * anchor, and the reviewer may add what to draw by editing it.
 */
export function drawRows(
  hunk: TextHunk,
  commit: ProjectedCommit,
  owners: readonly (number | undefined)[],
  lines: readonly number[],
): NewComment {
  return {
    kind: "question",
    draw: true,
    body: "",
    anchor: anchorFor({ id: hunk.id, commit: commit.index, body: hunk.body, owners }, lines),
    context: {
      commitMessage: commit.message,
      path: hunk.path,
      lines: snapshotRows(hunk.body, lines),
    },
  };
}

/** A request for a diagram of a whole commit, on its message. */
export function drawCommit(commit: ProjectedCommit): NewComment {
  return {
    kind: "question",
    draw: true,
    body: "",
    anchor: { kind: "message", commit: commit.index },
    context: { commitMessage: commit.message, path: null },
  };
}
