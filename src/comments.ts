import { parseLoc } from "./coverage.ts";
import { isRepoPath, isRowId, isSha, isUnitId } from "./diff.ts";
import { isRequestId } from "./message-text.ts";
import {
  diagramProblem,
  isArray,
  isCommentId,
  isConcernId,
  isFields,
  isOfferId,
  isPlanVersion,
  isSeverity,
  parsePlacedConcern,
} from "./plan.ts";
import { parseRefText } from "./refs.ts";
import type {
  AgentRequest,
  Anchor,
  CarriedComment,
  CarriedConcern,
  CarriedRef,
  CheckResult,
  Checks,
  CodeRef,
  Comment,
  CommentId,
  ConcernDecision,
  ConcernId,
  EarlierReplies,
  Excluded,
  LineSpan,
  Loc,
  Placement,
  PlanVersion,
  Reply,
  ReplyAuthor,
  ReplyId,
  Review,
  ReviewDraft,
  ServerEvent,
  StateMap,
  StateTransition,
  Suggestion,
  SuggestionKey,
  SyntaxIssue,
} from "./types.ts";

/**
 * The wire formats of review state, parsed once at the boundary: comments, replies, concern
 * decisions, the review file, its autosaved draft and the events a hosted session logs. Every
 * parser returns the domain value or the reason it is not one, so a caller decides whether a bad
 * item rejects a request or is skipped when reading a file.
 */

const REPLY_ID = /^r_[a-z2-7]{6}$/;

export function isReplyId(value: unknown): value is ReplyId {
  return typeof value === "string" && REPLY_ID.test(value);
}

/** More rows than a comment picks or remembers around it. */
const MAX_ANCHOR_ROWS = 5_000;

function isIndex(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

function parseAnchor(v: unknown): Anchor | string {
  if (!isFields<"kind" | "unit" | "commit" | "changes" | "offsets" | "rows" | "near">(v)) {
    return "anchor is not an object";
  }
  if (v.kind === "plan") return { kind: "plan" };
  if (!isIndex(v.commit)) return "anchor.commit is not a commit index";
  const commit = v.commit;
  if (v.kind === "message" || v.kind === "position") return { kind: v.kind, commit };
  if (v.kind !== "hunk") return "anchor.kind is unknown";
  if (typeof v.unit !== "string" || !isUnitId(v.unit)) return "anchor.unit is not a unit id";
  const ids = (value: unknown) =>
    isArray(value) && value.length <= MAX_ANCHOR_ROWS && value.every(isRowId) ? value : null;
  const rows = v.rows === undefined ? undefined : ids(v.rows);
  const near = v.near === undefined ? undefined : ids(v.near);
  if (rows === null || near === null) return "anchor.rows and anchor.near are lists of row ids";
  const named = {
    ...(rows === undefined ? {} : { rows: rows.filter(isRowId) }),
    ...(near === undefined ? {} : { near: near.filter(isRowId) }),
  };
  if (v.changes === null) {
    if (v.offsets !== undefined) return "anchor.offsets needs anchor.changes to be a list";
    return { kind: "hunk", unit: v.unit, commit, changes: null, ...named };
  }
  if (!isArray(v.changes) || !v.changes.every(isIndex)) {
    return "anchor.changes is not null or a list of change indices";
  }
  const changes = v.changes.filter(isIndex);
  if (v.offsets === undefined) return { kind: "hunk", unit: v.unit, commit, changes };
  if (!isArray(v.offsets) || v.offsets.length === 0 || !v.offsets.every(isIndex)) {
    return "anchor.offsets is not a non-empty list of row indices";
  }
  const offsets = v.offsets.filter(isIndex);
  if (!offsets.every((o, i) => i === 0 || o > (offsets[i - 1] ?? 0))) {
    return "anchor.offsets is not strictly ascending";
  }
  return { kind: "hunk", unit: v.unit, commit, changes, offsets, ...named };
}

/** A place written as a ref string (`path:a-b`, tip lines) or as { path, start, end }. */
function parsePlace(raw: unknown): Loc | string | null {
  if (typeof raw !== "string") return parseLoc(raw);
  const spec = parseRefText(raw);
  if (spec === null) return null;
  if (spec.at !== null) return `${JSON.stringify(raw)}: a map is in tip lines; drop the @`;
  return parseLoc({ path: spec.path, start: spec.start, end: spec.end });
}

function parseLocs(v: unknown, at: string, needed: boolean): Loc[] | string {
  const what = `${at}: expected a list of "path:a-b" or { path, start, end }${needed ? " with at least one place" : ""}`;
  if (!isArray(v) || (needed && v.length === 0)) return what;
  const out: Loc[] = [];
  for (const [i, raw] of v.entries()) {
    const loc = parsePlace(raw);
    if (loc === null)
      return `${at}[${i}]: expected "path:a-b" or { path, start, end } with 1 <= start <= end`;
    if (typeof loc === "string") return `${at}[${i}]: ${loc}`;
    out.push(loc);
  }
  return out;
}

const TRANSITION_ENDS: readonly ("from" | "to")[] = ["from", "to"];

/** A stateDiagram's start and end marker. */
const START_END = "[*]";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Boundary parse of a reply's state map. Every state has at least one place, every transition
 * names states of the map, and with a stateDiagram every state name appears in it. A transition
 * to or from `[*]` is dropped: the diagram marks the start and end. The reason
 * names the bad entry, as map.states.<name>[i] or map.transitions[i].<field>.
 */
export function parseStateMap(v: unknown, diagram: string | undefined): StateMap | string {
  if (!isFields<"states" | "transitions">(v)) return "map: expected { states, transitions }";
  if (!isFields(v.states) || Object.keys(v.states).length === 0) {
    return "map.states: expected an object of state name to places";
  }
  const states: [string, Loc[]][] = [];
  for (const [name, raw] of Object.entries(v.states)) {
    if (name.trim() === "") return "map.states: a state has an empty name";
    const locs = parseLocs(raw, `map.states.${name}`, true);
    if (typeof locs === "string") return locs;
    states.push([name, locs]);
  }
  const named = new Set(states.map(([name]) => name));
  const transitions: StateTransition[] = [];
  const rawTransitions = v.transitions ?? [];
  if (!isArray(rawTransitions)) return "map.transitions: expected a list";
  for (const [i, raw] of rawTransitions.entries()) {
    const at = `map.transitions[${i}]`;
    if (!isFields<"from" | "to" | "event" | "at">(raw))
      return `${at}: expected { from, to, event, at }`;
    // The diagram's [*] already marks where the machine starts and ends; a move to or from it
    // has no code of its own, so it is dropped rather than refused.
    if (raw.from === START_END || raw.to === START_END) continue;
    for (const end of TRANSITION_ENDS) {
      const state = raw[end];
      if (typeof state !== "string" || !named.has(state)) {
        return `${at}.${end}: ${JSON.stringify(state)} is not a state in map.states`;
      }
    }
    const { from, to, event } = raw;
    if (typeof from !== "string" || typeof to !== "string") return `${at}: expected from and to`;
    if (event !== undefined && typeof event !== "string") return `${at}.event: expected a string`;
    const locs = parseLocs(raw.at, `${at}.at`, false);
    if (typeof locs === "string") return locs;
    transitions.push({ from, to, ...(event === undefined ? {} : { event }), at: locs });
  }
  const first =
    (diagram ?? "")
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? "";
  if (first.startsWith("stateDiagram")) {
    for (const name of named) {
      if (!new RegExp(`(^|[^\\w])${escapeRegExp(name)}([^\\w]|$)`, "m").test(diagram ?? "")) {
        return `map.states.${name}: not a state of the stateDiagram`;
      }
    }
  }
  return {
    states: Object.fromEntries(states),
    ...(transitions.length === 0 ? {} : { transitions }),
  };
}

/**
 * Where a map points past the tip: a path the tip has no file at, or lines beyond its end. lines
 * holds the line count of every tip file the map names that exists; show prints a path.
 */
export function mapOffTip(
  map: StateMap,
  lines: ReadonlyMap<string, number>,
  show: (path: string) => string = (path) => path,
): string[] {
  const check = (loc: Loc, at: string): string[] => {
    const count = lines.get(loc.path);
    if (count === undefined) return [`${at}: ${show(loc.path)} is not a file at the tip`];
    if (loc.end > count) {
      return [
        `${at}: lines ${loc.start}-${loc.end} are past the end of ${show(loc.path)}, which has ${count} lines at the tip`,
      ];
    }
    return [];
  };
  return [
    ...Object.entries(map.states).flatMap(([name, locs]) =>
      locs.flatMap((loc, i) => check(loc, `map.states.${name}[${i}]`)),
    ),
    ...(map.transitions ?? []).flatMap((t, i) =>
      t.at.flatMap((loc, j) => check(loc, `map.transitions[${i}].at[${j}]`)),
    ),
  ];
}

function parseSpan(v: unknown): LineSpan | null | string {
  if (v === null) return null;
  if (!isFields<"start" | "end">(v) || !isLine(v.start) || !isLine(v.end) || v.end < v.start) {
    return "expected null or { start, end } with 1 <= start <= end";
  }
  return { start: v.start, end: v.end };
}

type RefFields = "n" | "path" | "start" | "end" | "at" | "quote" | "tip" | "lines" | "old" | "rows";

function parseCodeRef(v: unknown): CodeRef | string {
  if (!isFields<RefFields>(v)) return "expected an object";
  const { n, path, start, end, at, quote, tip } = v;
  if (!isLine(n)) return "n is not a number from 1";
  if (typeof path !== "string" || !isRepoPath(path)) return "path is not a repo path";
  if (!isLine(start) || !isLine(end) || end < start) return "expected 1 <= start <= end";
  if (at !== null && at !== "base" && !isLine(at)) return 'at is not a commit, "base" or null';
  if (!isArray(quote) || !quote.every(isString)) return "quote is not a list of strings";
  if (typeof tip !== "string" || !isSha(tip)) return "tip is not a commit sha";
  const lines = parseSpan(v.lines);
  const old = parseSpan(v.old);
  if (typeof lines === "string") return `lines: ${lines}`;
  if (typeof old === "string") return `old: ${old}`;
  const { rows } = v;
  if (rows !== undefined && !(isArray(rows) && rows.every(isRowId))) {
    return "rows is not a list of row ids";
  }
  return {
    n,
    path,
    start,
    end,
    at,
    quote: quote.filter(isString),
    tip,
    lines,
    old,
    ...(rows === undefined ? {} : { rows: rows.filter(isRowId) }),
  };
}

/** refs as stored beside an agent's words: absent, or a list numbered 1, 2, 3 in order. */
function parseCodeRefs(v: unknown): CodeRef[] | string {
  if (v === undefined) return [];
  if (!isArray(v)) return "refs is not a list";
  const refs: CodeRef[] = [];
  for (const [i, raw] of v.entries()) {
    const ref = parseCodeRef(raw);
    if (typeof ref === "string") return `refs[${i}]: ${ref}`;
    if (ref.n !== i + 1) return `refs[${i}]: n is not ${i + 1}`;
    refs.push(ref);
  }
  return refs;
}

/** A stored reply. Replies a client posts go through parseNewReply, which mints id and time. */
export function parseReply(v: unknown): Reply | string {
  if (!isFields<"id" | "author" | "body" | "diagram" | "map" | "refs" | "createdAt">(v)) {
    return "not an object";
  }
  if (!isReplyId(v.id)) return "id is not a reply id";
  if (v.author !== "agent" && v.author !== "reviewer") return 'author is not "agent" or "reviewer"';
  if (typeof v.body !== "string" || typeof v.createdAt !== "string") {
    return "body and createdAt must be strings";
  }
  if (v.diagram !== undefined && typeof v.diagram !== "string") return "diagram is not a string";
  const map = v.map === undefined ? undefined : parseStateMap(v.map, v.diagram);
  if (typeof map === "string") return map;
  const refs = parseCodeRefs(v.refs);
  if (typeof refs === "string") return refs;
  return {
    id: v.id,
    author: v.author,
    body: v.body,
    ...(v.diagram === undefined ? {} : { diagram: v.diagram }),
    ...(map === undefined ? {} : { map }),
    ...(refs.length === 0 ? {} : { refs }),
    createdAt: v.createdAt,
  };
}

export type NewReply = {
  readonly author: ReplyAuthor;
  readonly body: string;
  readonly diagram?: string;
  readonly map?: StateMap;
  readonly refs?: readonly CodeRef[];
};

/**
 * The body of POST .../replies: who speaks, what, and an optional Mermaid diagram. The body may be
 * empty only when the diagram is the answer. Only the agent's words carry refs.
 */
export function parseNewReply(v: unknown): NewReply | string {
  if (!isFields<"author" | "body" | "diagram" | "map" | "refs">(v)) {
    return "the reply is not an object";
  }
  if (v.author !== "agent" && v.author !== "reviewer") return 'author is not "agent" or "reviewer"';
  if (typeof v.body !== "string") return "body is not a string";
  const refs = parseCodeRefs(v.refs);
  if (typeof refs === "string") return refs;
  if (refs.length > 0 && v.author !== "agent") return "refs are only for the agent's words";
  const withRefs = refs.length === 0 ? {} : { refs };
  if (v.diagram === undefined) {
    if (v.map !== undefined) return "map needs the diagram it ties to code";
    if (v.body.trim() === "") return "body is empty; a reply needs words or a diagram";
    return { author: v.author, body: v.body, ...withRefs };
  }
  if (typeof v.diagram !== "string") return "diagram is not a string";
  const problem = diagramProblem(v.diagram);
  if (problem !== null) return `diagram: ${problem}`;
  const map = v.map === undefined ? undefined : parseStateMap(v.map, v.diagram);
  if (typeof map === "string") return map;
  return {
    author: v.author,
    body: v.body,
    diagram: v.diagram,
    ...(map === undefined ? {} : { map }),
    ...withRefs,
  };
}

function isString(v: unknown): v is string {
  return typeof v === "string";
}

type CommentFields =
  | "id"
  | "anchor"
  | "context"
  | "body"
  | "createdAt"
  | "kind"
  | "follows"
  | "severity"
  | "replies"
  | "author"
  | "diagram"
  | "refs"
  | "offer"
  | "draw"
  | "editedAt";

/** Boundary parse of a comment, from a file or a request. Returns the reason when it is not one. */
export function parseComment(v: unknown): Comment | string {
  if (!isFields<CommentFields>(v)) return "not an object";
  if (typeof v.id !== "string" || !isCommentId(v.id)) return "id is not a comment id";
  const anchor = parseAnchor(v.anchor);
  if (typeof anchor === "string") return anchor;
  const ctx = v.context;
  if (!isFields<"commitMessage" | "path" | "lines">(ctx) || typeof ctx.commitMessage !== "string") {
    return "context.commitMessage is not a string";
  }
  const path = ctx.path;
  if (path !== null && (typeof path !== "string" || !isRepoPath(path))) {
    return "context.path is not null or a path";
  }
  const lines = ctx.lines;
  if (lines !== undefined && !(isArray(lines) && lines.every(isString))) {
    return "context.lines is not a list of strings";
  }
  if (typeof v.body !== "string" || typeof v.createdAt !== "string") {
    return "body and createdAt must be strings";
  }
  if (v.kind !== undefined && v.kind !== "question") return 'kind is not "question"';
  if (v.author !== undefined && v.author !== "agent") return 'author is not "agent"';
  if (v.diagram !== undefined) {
    if (typeof v.diagram !== "string") return "diagram is not a string";
    if (v.author !== "agent") return "diagram is only for an agent's comment";
    const problem = diagramProblem(v.diagram);
    if (problem !== null) return `diagram: ${problem}`;
  }
  const follows = v.follows;
  if (follows !== undefined && !(typeof follows === "string" && isCommentId(follows))) {
    return "follows is not a comment id";
  }
  const severity = v.severity;
  if (severity !== undefined && !isSeverity(severity)) return "severity is unknown";
  const offer = v.offer;
  if (offer !== undefined) {
    if (!isOfferId(offer)) return "offer is not an offer id";
    if (v.kind !== "question" || v.author !== undefined) {
      return "offer is only for a reviewer's question";
    }
  }
  if (v.draw !== undefined && v.draw !== true) return "draw is not true";
  // Accepting an offer asks for a drawing, also in review files written before draw existed.
  const draw = v.draw === true || offer !== undefined;
  if (draw && (v.kind !== "question" || v.author !== undefined)) {
    return "draw is only for a reviewer's question";
  }
  if (draw && anchor.kind !== "hunk" && anchor.kind !== "message") {
    return "draw is only for a hunk or a commit message";
  }
  const refs = parseCodeRefs(v.refs);
  if (typeof refs === "string") return refs;
  if (refs.length > 0 && v.author !== "agent") return "refs are only for an agent's comment";
  const replies = parseList(v.replies, parseReply, "replies");
  if (typeof replies === "string") return replies;
  const editedAt = v.editedAt;
  if (editedAt !== undefined && typeof editedAt !== "string") return "editedAt is not a string";
  return {
    id: v.id,
    anchor,
    context: {
      commitMessage: ctx.commitMessage,
      path,
      ...(lines === undefined ? {} : { lines: lines.filter(isString) }),
    },
    body: v.body,
    createdAt: v.createdAt,
    ...(v.kind === "question" ? { kind: "question" } : {}),
    ...(follows === undefined ? {} : { follows }),
    ...(severity === undefined ? {} : { severity }),
    ...(replies.length === 0 ? {} : { replies }),
    ...(v.author === "agent" ? { author: "agent" } : {}),
    ...(v.diagram === undefined ? {} : { diagram: v.diagram }),
    ...(refs.length === 0 ? {} : { refs }),
    ...(offer === undefined ? {} : { offer }),
    ...(draw ? { draw: true } : {}),
    ...(editedAt === undefined ? {} : { editedAt }),
  };
}

type DecisionFields = "concern" | "decision" | "severity" | "note" | "decidedAt";

function withDecision(
  concern: ConcernId,
  v: { readonly [K in DecisionFields]?: unknown },
): ConcernDecision | string {
  if (v.decision !== "kept" && v.decision !== "dismissed") {
    return 'decision is not "kept" or "dismissed"';
  }
  if (v.severity !== undefined && !isSeverity(v.severity)) return "severity is unknown";
  if (v.note !== undefined && typeof v.note !== "string") return "note is not a string";
  if (v.decidedAt !== undefined && typeof v.decidedAt !== "string") {
    return "decidedAt is not a string";
  }
  return {
    concern,
    decision: v.decision,
    ...(v.severity === undefined ? {} : { severity: v.severity }),
    ...(v.note === undefined || v.note.trim() === "" ? {} : { note: v.note }),
    ...(v.decidedAt === undefined ? {} : { decidedAt: v.decidedAt }),
  };
}

/** A stored decision. */
export function parseDecision(v: unknown): ConcernDecision | string {
  if (!isFields<DecisionFields>(v)) return "not an object";
  if (!isConcernId(v.concern)) return "concern is not a concern id";
  return withDecision(v.concern, v);
}

/** The body of POST .../concerns/<id>; the id comes from the URL and the time is the server's. */
export function parseNewDecision(concern: ConcernId, v: unknown): ConcernDecision | string {
  if (!isFields<DecisionFields>(v)) return "the decision is not an object";
  return withDecision(concern, { ...v, decidedAt: undefined });
}

/**
 * Absent reads as none. The first item that does not parse names its index and reason. Items
 * are objects so a string result can only mean a failure; string values go through parseIds.
 */
function parseList<T extends object>(
  raw: unknown,
  parse: (item: unknown) => T | string,
  what: string,
): T[] | string {
  if (raw === undefined) return [];
  if (!isArray(raw)) return `${what} is not an array`;
  const out: T[] = [];
  for (const [i, item] of raw.entries()) {
    const parsed = parse(item);
    if (typeof parsed === "string") return `${what}[${i}]: ${parsed}`;
    out.push(parsed);
  }
  return out;
}

/** Absent reads as none. The first item that is not an id of the kind names its index. */
function parseIds<T extends string>(
  raw: unknown,
  is: (item: unknown) => item is T,
  what: string,
  kind: string,
): T[] | string {
  if (raw === undefined) return [];
  if (!isArray(raw)) return `${what} is not an array`;
  const out: T[] = [];
  for (const [i, item] of raw.entries()) {
    if (!is(item)) return `${what}[${i}]: not a ${kind} id`;
    out.push(item);
  }
  return out;
}

/** Keeps only the items that are ids of the kind. */
function lenientIds<T extends string>(raw: unknown, is: (item: unknown) => item is T): T[] {
  return isArray(raw) ? raw.filter(is) : [];
}

function isCommentIdValue(item: unknown): item is CommentId {
  return typeof item === "string" && isCommentId(item);
}

/** Absent reads as nothing excluded. */
export function parseExcluded(v: unknown): Excluded | string {
  if (v === undefined) return { comments: [], concerns: [] };
  if (!isFields<"comments" | "concerns">(v)) return "excluded is not an object";
  const comments = parseIds(v.comments, isCommentIdValue, "excluded.comments", "comment");
  if (typeof comments === "string") return comments;
  const concerns = parseIds(v.concerns, isConcernId, "excluded.concerns", "concern");
  return typeof concerns === "string" ? concerns : { comments, concerns };
}

function asCommentId(item: unknown): CommentId | null {
  return isCommentIdValue(item) ? item : null;
}

function parseEarlierReplies(v: unknown): EarlierReplies | string {
  if (!isFields<"comment" | "replies">(v)) return "not an object";
  const comment = asCommentId(v.comment);
  if (comment === null) return "comment is not a comment id";
  const replies = parseList(v.replies, parseReply, "replies");
  return typeof replies === "string" ? replies : { comment, replies };
}

function isLine(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 1;
}

type PlacementFields = "unit" | "offsets" | "changed" | "path" | "newLine";

function parsePlacement(v: { readonly [K in PlacementFields]?: unknown }): Placement | string {
  const { unit, offsets, changed, path, newLine } = v;
  if (unit !== null && !(typeof unit === "string" && isUnitId(unit)))
    return "unit is not a unit id";
  if (offsets !== null && !(isArray(offsets) && offsets.every(isIndex))) {
    return "offsets is not null or a list of rows";
  }
  if (typeof changed !== "boolean") return "changed is not a boolean";
  if (path !== null && !(typeof path === "string" && isRepoPath(path))) return "path is not a path";
  if (newLine !== null && !isLine(newLine)) return "newLine is not null or a line";
  return {
    unit,
    offsets: offsets === null ? null : offsets.filter(isIndex),
    changed,
    path,
    newLine,
  };
}

export function parseCarried(v: unknown): CarriedComment | string {
  if (!isFields<"comment" | PlacementFields>(v)) return "not an object";
  const comment = parseComment(v.comment);
  if (typeof comment === "string") return comment;
  const placement = parsePlacement(v);
  return typeof placement === "string" ? placement : { comment, ...placement };
}

function parseSince(v: unknown): PlanVersion | null | string {
  if (v === null) return null;
  return isPlanVersion(v) ? v : "since is not null or a plan version";
}

function parseCarriedRef(v: unknown): CarriedRef | string {
  if (!isFields<"comment" | "version" | "since" | PlacementFields>(v)) return "not an object";
  const comment = asCommentId(v.comment);
  if (comment === null) return "comment is not a comment id";
  if (!isPlanVersion(v.version)) return "version is not a plan version";
  const since = parseSince(v.since);
  if (typeof since === "string") return since;
  const placement = parsePlacement(v);
  if (typeof placement === "string") return placement;
  return { ...placement, comment, version: v.version, since };
}

function parseCarriedConcern(v: unknown): CarriedConcern | string {
  if (!isFields<"concern" | "commit" | "decision" | "since" | PlacementFields>(v)) {
    return "not an object";
  }
  const concern = parsePlacedConcern(v.concern);
  if (typeof concern === "string") return `concern: ${concern}`;
  if (!isIndex(v.commit)) return "commit is not a commit index";
  const decision = parseDecision(v.decision);
  if (typeof decision === "string") return `decision: ${decision}`;
  const since = parseSince(v.since);
  if (typeof since === "string") return since;
  const placement = parsePlacement(v);
  if (typeof placement === "string") return placement;
  return { ...placement, concern, commit: v.commit, decision, since };
}

/** Boundary parse of reviews/vN.json. Files written before walk mode existed have no mode. */
export function parseReview(v: unknown): Review | string {
  if (
    !isFields<
      | "schema"
      | "mode"
      | "planVersion"
      | "planHash"
      | "endedAt"
      | "comments"
      | "concerns"
      | "resolved"
      | "excluded"
      | "earlierReplies"
      | "carried"
      | "carriedConcerns"
      | "dismissedOffers"
    >(v)
  ) {
    return "not an object";
  }
  if (v.schema !== "follow-me/review@1") return 'schema is not "follow-me/review@1"';
  const mode = v.mode ?? "split";
  if (mode !== "split" && mode !== "walk") return 'mode is not "split" or "walk"';
  if (!isPlanVersion(v.planVersion)) return "planVersion is not a positive integer";
  if (typeof v.planHash !== "string" || typeof v.endedAt !== "string") {
    return "planHash and endedAt must be strings";
  }
  if (!isArray(v.comments)) return "comments is not an array";
  const comments = parseList(v.comments, parseComment, "comments");
  if (typeof comments === "string") return comments;
  const concerns = parseList(v.concerns, parseDecision, "concerns");
  if (typeof concerns === "string") return concerns;
  const resolved = parseIds(v.resolved, isCommentIdValue, "resolved", "comment");
  if (typeof resolved === "string") return resolved;
  const excluded = parseExcluded(v.excluded);
  if (typeof excluded === "string") return excluded;
  const anyExcluded = excluded.comments.length + excluded.concerns.length > 0;
  const earlier = parseList(v.earlierReplies, parseEarlierReplies, "earlierReplies");
  if (typeof earlier === "string") return earlier;
  const carried = v.carried === undefined ? null : parseList(v.carried, parseCarriedRef, "carried");
  if (typeof carried === "string") return carried;
  const concernsCarried = parseList(v.carriedConcerns, parseCarriedConcern, "carriedConcerns");
  if (typeof concernsCarried === "string") return concernsCarried;
  const dismissed = parseIds(v.dismissedOffers, isOfferId, "dismissedOffers", "offer");
  if (typeof dismissed === "string") return dismissed;
  return {
    schema: v.schema,
    mode,
    planVersion: v.planVersion,
    planHash: v.planHash,
    endedAt: v.endedAt,
    comments,
    ...(concerns.length === 0 ? {} : { concerns }),
    ...(resolved.length === 0 ? {} : { resolved }),
    ...(anyExcluded ? { excluded } : {}),
    ...(earlier.length === 0 ? {} : { earlierReplies: earlier }),
    ...(carried === null ? {} : { carried }),
    ...(concernsCarried.length === 0 ? {} : { carriedConcerns: concernsCarried }),
    ...(dismissed.length === 0 ? {} : { dismissedOffers: dismissed }),
  };
}

function lenient<T extends object>(items: unknown, parse: (item: unknown) => T | string): T[] {
  if (!isArray(items)) return [];
  return items.flatMap((item) => {
    const parsed = parse(item);
    return typeof parsed === "string" ? [] : [parsed];
  });
}

/**
 * Boundary parse of reviews/vN.draft.json. Unlike a finished review it is read leniently: an
 * item that does not parse is dropped, so one bad entry never loses the rest of an autosave.
 */
export function parseDraft(v: unknown): ReviewDraft | string {
  type Fields =
    | "comments"
    | "concerns"
    | "resolved"
    | "excluded"
    | "earlierReplies"
    | "carried"
    | "carriedConcerns"
    | "dismissedOffers";
  if (!isFields<Fields>(v) || !isArray(v.comments)) {
    return "not a review draft";
  }
  const excluded = parseExcluded(v.excluded);
  return {
    comments: lenient(v.comments, parseComment),
    concerns: lenient(v.concerns, parseDecision),
    resolved: lenientIds(v.resolved, isCommentIdValue),
    excluded: typeof excluded === "string" ? { comments: [], concerns: [] } : excluded,
    earlierReplies: lenient(v.earlierReplies, parseEarlierReplies),
    carried: v.carried === undefined ? null : lenient(v.carried, parseCarriedRef),
    carriedConcerns: lenient(v.carriedConcerns, parseCarriedConcern),
    dismissedOffers: lenientIds(v.dismissedOffers, isOfferId),
  };
}

function parseSyntaxIssue(v: unknown): SyntaxIssue | string {
  if (!isFields<"commit" | "path" | "message">(v)) return "not an object";
  const { commit, path, message } = v;
  if (typeof commit !== "number" || !Number.isInteger(commit) || commit < 0) {
    return "commit is not an index";
  }
  if (typeof path !== "string" || !isRepoPath(path)) return "path is not a repo path";
  return typeof message === "string" ? { commit, path, message } : "message is not a string";
}

function parseCheckResult(v: unknown): CheckResult | string {
  if (!isFields<"issues" | "blocked" | "failure">(v)) return "not an object";
  const { blocked, failure } = v;
  if (typeof blocked !== "boolean") return "blocked is not a boolean";
  if (failure !== null && typeof failure !== "string") return "failure is not a string";
  const issues = parseList(v.issues, parseSyntaxIssue, "issues");
  return typeof issues === "string" ? issues : { issues, blocked, failure };
}

/** What checks/v<version>.json holds. */
export function parseChecks(v: unknown): Checks | string {
  if (!isFields<"schema" | "version" | "hash" | "mode" | "state" | "pid" | "started">(v))
    return "not an object";
  const { schema, version, hash, mode, state, pid, started = null } = v;
  if (schema !== "follow-me/checks@1") return "not follow-me/checks@1";
  if (!isPlanVersion(version) || typeof hash !== "string") return "no plan version and hash";
  if (mode !== "split" && mode !== "walk") return "no mode";
  const head = { schema, version, hash, mode } as const;
  if (state === "running") {
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
      return "pid is not a process id";
    }
    if (started !== null && typeof started !== "string") return "started is not a time";
    return { ...head, state, pid, started };
  }
  if (state !== "done") return "unknown state";
  const result = parseCheckResult(v);
  return typeof result === "string" ? result : { ...head, state, ...result };
}

type EventFields =
  | "seq"
  | "type"
  | "comment"
  | "request"
  | "id"
  | "commentId"
  | "reply"
  | "concernId"
  | "decision"
  | "severity"
  | "note"
  | "decidedAt"
  | "resolved"
  | "version"
  | "hash"
  | "carried"
  | "tip"
  | "takenAt"
  | "offer"
  | "review"
  | "issues"
  | "blocked"
  | "failure";

/** A request as the server names it; the versions it already has are only counted, not read. */
export function parseRequest(v: unknown): AgentRequest | null {
  if (!isFields<"id" | "kind" | "target" | "message" | "picked" | "options">(v)) return null;
  const { id, kind, target, message, picked, options } = v;
  if (!isRequestId(id) || kind !== "rewrite" || typeof message !== "string") return null;
  if (!isFields<"commit">(target) || typeof target.commit !== "number") return null;
  const have: { [K in SuggestionKey]?: Suggestion } = {};
  if (isFields<SuggestionKey>(options)) {
    for (const key of ["shorter", "plainer", "why"] as const) {
      const option = options[key];
      if (!isFields<"message" | "failed">(option)) continue;
      if (typeof option.message === "string") have[key] = { message: option.message };
      else if (typeof option.failed === "string") have[key] = { failed: option.failed };
    }
  }
  return {
    id,
    kind,
    target: { commit: target.commit },
    message,
    picked: picked === true,
    options: have,
  };
}

export function parseEvent(v: unknown): ServerEvent | string {
  if (!isFields<EventFields>(v)) return "not an object";
  const { seq } = v;
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 1) return "seq is not a number";
  switch (v.type) {
    case "comment":
    case "comment-updated": {
      const comment = parseComment(v.comment);
      return typeof comment === "string" ? comment : { seq, type: v.type, comment };
    }
    case "comment-deleted": {
      const id = asCommentId(v.id);
      return id === null ? "id is not a comment id" : { seq, type: v.type, id };
    }
    case "reply": {
      const id = asCommentId(v.commentId);
      const reply = parseReply(v.reply);
      if (id === null) return "commentId is not a comment id";
      return typeof reply === "string" ? reply : { seq, type: v.type, commentId: id, reply };
    }
    case "concern": {
      if (!isConcernId(v.concernId)) return "concernId is not a concern id";
      const decision = withDecision(v.concernId, v);
      if (typeof decision === "string") return decision;
      const { concern: concernId, ...rest } = decision;
      return { seq, type: v.type, concernId, ...rest };
    }
    case "resolved": {
      const id = asCommentId(v.commentId);
      if (id === null || typeof v.resolved !== "boolean") {
        return "malformed resolved event";
      }
      return { seq, type: v.type, commentId: id, resolved: v.resolved };
    }
    case "offer-dismissed":
      return isOfferId(v.offer)
        ? { seq, type: v.type, offer: v.offer }
        : "offer is not an offer id";
    case "version": {
      if (!isPlanVersion(v.version) || typeof v.hash !== "string") return "malformed version event";
      const carried = parseList(v.carried, parseCarried, "carried");
      if (typeof carried === "string") return carried;
      return { seq, type: v.type, version: v.version, hash: v.hash, carried };
    }
    case "checks": {
      if (!isPlanVersion(v.version)) return "malformed checks event";
      const result = parseCheckResult(v);
      return typeof result === "string"
        ? result
        : { seq, type: v.type, version: v.version, ...result };
    }
    case "coverage":
      if (typeof v.tip !== "string" || !isSha(v.tip) || typeof v.takenAt !== "string") {
        return "malformed coverage event";
      }
      return { seq, type: v.type, tip: v.tip, takenAt: v.takenAt };
    case "request": {
      const request = parseRequest(v.request);
      return request === null ? "malformed request event" : { seq, type: v.type, request };
    }
    case "submitted":
      return { seq, type: v.type };
    case "ended":
      return typeof v.review === "string"
        ? { seq, type: v.type, review: v.review }
        : "review is not a path";
    default:
      return "unknown event type";
  }
}

/** The body of GET .../events: the latest seq and the events after the asked-for one. */
export function parseEventBatch(
  v: unknown,
): { readonly seq: number; readonly events: readonly ServerEvent[] } | string {
  if (!isFields<"seq" | "events">(v)) return "not an object";
  if (typeof v.seq !== "number" || !Number.isInteger(v.seq) || v.seq < 0) {
    return "seq is not a number";
  }
  const events = parseList(v.events, parseEvent, "events");
  return typeof events === "string" ? events : { seq: v.seq, events };
}
