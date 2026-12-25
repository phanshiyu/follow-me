// The server's JSON as the page reads it. The domain types are the contract; this file only adds
// the fields the server owner is landing beside this page (exclusions, the report).

import type {
  AgentPresence,
  CarriedComment,
  CheckResult,
  Comment,
  CommentId,
  ConcernDecision,
  ConcernId,
  DraftState,
  FinishStatus,
  Messages,
  OfferId,
  ProjectedCommit as PlanCommit,
  PlanVersion,
  PreviousVersion,
  ReviewMode,
  RowId,
  SessionAnchor,
  Severity,
  Unit,
} from "../../../src/types.ts";

export type {
  AgentPresence,
  AgentRequest,
  Anchor,
  Candidate,
  CarriedComment as Carried,
  CodeRef,
  Comment,
  CommentId,
  CommentPlace,
  CommentResponse,
  CommitSection as Section,
  ConcernDecision,
  ConcernId,
  DraftCommit,
  DraftFile,
  DraftFrame,
  DraftName,
  DraftState,
  FinishRequest,
  FinishStatus,
  HunkLine,
  Messages,
  OfferId,
  PlacedConcern,
  PlacedEdit,
  PlacedOffer as Offer,
  PlanVersion,
  PreviousVersion,
  Reply,
  RepoPath,
  RowId,
  ServerEvent,
  Severity,
  StateMap,
  Suggestion,
  SuggestionKey,
  TextHunk,
  Unit,
  UnitId,
  UnitRef,
} from "../../../src/types.ts";

/**
 * A commit as shown. viewKey names what it changes, when a draft lies over the plan; planned is
 * what the plan says, when the reader has changed the message, so its place on the page holds.
 */
export type ProjectedCommit = PlanCommit & {
  readonly viewKey?: string;
  readonly planned?: string;
};

/**
 * Every comment reaches the agent as it is saved, so the page ignores any `pending` mark. shifted
 * marks one whose lines a draft has since edited or removed.
 */
export type WireComment = Omit<Comment, "pending"> & { readonly shifted?: boolean };

/** GET api/state. */
export type State = {
  readonly mode: ReviewMode;
  readonly anchor: SessionAnchor;
  readonly version: PlanVersion;
  readonly planHash: string;
  readonly commits: readonly ProjectedCommit[];
  readonly units: readonly Unit[];
  /** A row id per body line of each hunk of the plan; absent from an older server. */
  readonly rows?: Readonly<Record<string, readonly RowId[]>>;
  /** The server's follow-me version, and the working draft; absent from an older server. */
  readonly app?: string;
  readonly draft?: DraftState | null;
  /** How the last commit of the draft stands; absent from an older server. */
  readonly finish?: FinishStatus | null;
  readonly comments: readonly WireComment[];
  readonly concerns: readonly ConcernDecision[];
  readonly resolved: readonly CommentId[];
  readonly seq: number;
  readonly previous: PreviousVersion | null;
  /**
   * The threads of earlier versions placed on this one: every version of the open review, then
   * `previous`. Absent from a server that does not carry threads.
   */
  readonly carried?: readonly CarriedComment[];
  /** Hand-off items the reviewer left out of the merge request. */
  /** What the checks behind the page found; null while they run, absent from an older server. */
  readonly checks?: CheckResult | null;
  /** Offers the reviewer waved away; they never show again. */
  readonly dismissedOffers?: readonly OfferId[];
  /** Whether an agent is listening right now; absent from a server that does not say. */
  readonly agent?: AgentPresence;
  /** Commit messages changed on the page, and the rewrites asked for. */
  readonly messages?: Messages;
  /** Threads an agent has been handed and not answered; absent from a server that does not say. */
  readonly pickedUp?: readonly CommentId[];
  readonly excluded?: {
    readonly comments: readonly CommentId[];
    readonly concerns: readonly ConcernId[];
  };
};

/** What the page posts to api/comments; the server mints id and createdAt. */
export type NewComment = Omit<WireComment, "id" | "createdAt" | "replies">;

/** One item of GET api/report?format=json. Line numbers are the original branch's. */
export type ReportItem = {
  /** Not sent by every server yet; the page then finds the item by its words. */
  readonly id?: string;
  readonly path: string | null;
  readonly oldPath: string | null;
  readonly newLine: number | null;
  readonly oldLine: number | null;
  readonly startNewLine: number | null;
  readonly startOldLine: number | null;
  readonly severity: Severity | null;
  readonly kind: "flag" | "question" | "concern";
  /** Markdown, ready to post. */
  readonly body: string;
  readonly thread: readonly { readonly author: "reviewer" | "agent"; readonly body: string }[];
  readonly resolved: boolean;
  readonly excluded: boolean;
  /** Said on an earlier version: the code changed after v<since>, or is gone. */
  readonly changed?: { readonly since: number; readonly gone: boolean };
};
