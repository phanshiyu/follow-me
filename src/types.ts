/**
 * Domain types shared by every module. This file holds no logic.
 *
 * Module map (any flow traces through at most three files):
 *   diff.ts     git diff semantics: parse raw git output into a Diff, project file content
 *               for any subset of applied change lines. Pure.
 *   plan.ts     plan semantics: parse plan JSON, resolve selections, check coverage,
 *               project every commit, prove the last one equals the tip. Pure.
 *   git.ts      the only module that spawns git: load a Diff, write a branch from a ValidPlan.
 *   session.ts  the .follow-me/<slug>/ layout: session anchor, plans, reviews, draft.
 *   comments.ts the wire formats of review state: comments, replies, concern decisions, the
 *               review file, the autosaved draft and the server's events. Pure parsers.
 *   definition.ts where an identifier is defined at the branch tip, and where that lands in the
 *               plan: per-language patterns, ranking, placement and a per-tip cache.
 *   coverage.ts lcov from the agent's test run: parse, place at the tip, merge runs, count the
 *               changed lines covered, and which files went stale since.
 *   prompt.ts   the planner prompt for an agent, the feedback and the consolidated report.
 *   server.ts   the review server: a registry of hosted sessions, their JSON API, and ui/.
 *   host.ts     the one server per user: its record in the state dir, attach, start, stop.
 *   cli.ts      argv -> one call into the modules above.
 */

declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };

/** "h_" + 12 hex of sha256(path, hunk body without line numbers), "~n" for the n-th duplicate. */
export type HunkId = Brand<string, "HunkId">;
/** "f_" whole-file unit (binary, symlink, gitlink, empty file, type change). */
export type FileUnitId = Brand<string, "FileUnitId">;
/** "m_" mode flip of a text file present on both sides. */
export type ModeUnitId = Brand<string, "ModeUnitId">;
export type UnitId = HunkId | FileUnitId | ModeUnitId;
export type Sha = Brand<string, "Sha">;
export type CommentId = Brand<string, "CommentId">;
/** "r_" + 6 base32. */
export type ReplyId = Brand<string, "ReplyId">;
/** "k_" + 8 hex of sha256 over the unit, the lines and the text, so re-planning keeps it. */
export type ConcernId = Brand<string, "ConcernId">;
/** "o_" + 8 hex of sha256 over the unit (none for a commit offer) and the label. */
export type OfferId = Brand<string, "OfferId">;
export type PlanVersion = Brand<number, "PlanVersion">;
/** Repo-relative path exactly as git prints it. */
export type RepoPath = Brand<string, "RepoPath">;

export type FileMode = "100644" | "100755" | "120000" | "160000";
export type Entry = { readonly mode: FileMode; readonly blob: Sha };

/** One line including its terminator, so lines.join("") is byte-identical to the blob. */
export type Line = string;

export type HunkLine =
  | { readonly op: " "; readonly text: Line }
  | { readonly op: "-"; readonly text: Line; readonly change: number }
  | { readonly op: "+"; readonly text: Line; readonly change: number };

export type TextHunk = {
  readonly kind: "hunk";
  readonly id: HunkId;
  readonly path: RepoPath;
  /** 0-based index into the base file's lines where body[0] sits. */
  readonly oldStart: number;
  readonly body: readonly HunkLine[];
  /** Number of +/- lines. Valid change indices are [0, changeCount). */
  readonly changeCount: number;
};

export type FileUnit = {
  readonly kind: "file";
  readonly id: FileUnitId;
  readonly path: RepoPath;
  readonly before: Entry | null;
  readonly after: Entry | null;
  readonly reason: "binary" | "symlink" | "gitlink" | "empty" | "typechange";
};

export type ModeUnit = {
  readonly kind: "mode";
  readonly id: ModeUnitId;
  readonly path: RepoPath;
  readonly from: FileMode;
  readonly to: FileMode;
};

export type Unit = TextHunk | FileUnit | ModeUnit;

/**
 * A text file touched by at least one hunk or a mode flip (then hunks is empty and the mode
 * unit writes the base bytes under the new mode). Existence per commit is derived:
 * present on both sides: always present. base null: present once any change line is
 * applied. tip null: present until every change line is applied.
 */
export type TextFile = {
  readonly path: RepoPath;
  readonly base: { readonly entry: Entry; readonly lines: readonly Line[] } | null;
  readonly tip: { readonly entry: Entry; readonly bytes: string } | null;
  /** Sorted by oldStart and disjoint in base coordinates, which git guarantees. */
  readonly hunks: readonly TextHunk[];
};

/** One commit of the branch as it was written, which a split replaces. Its message is untrusted. */
export type Original = {
  readonly commit: Sha;
  readonly message: string;
  /**
   * The paths of the diff that hold its code, under the names they have now, the one it changed
   * most first. A merge's are those it changed against its first parent.
   */
  readonly files: readonly RepoPath[];
};

/** Lines one place of a commit's patch removed and added, as it wrote them but for their spacing. */
export type PatchHunk = {
  readonly path: RepoPath;
  readonly removed: readonly string[];
  readonly added: readonly string[];
};

/** One commit of the branch as logged, before any of its files are compared. */
export type Logged = {
  readonly commit: Sha;
  readonly message: string;
  /** Each path it changed, the name it had before if renamed, and the bytes of both versions. */
  readonly changed: readonly {
    readonly path: RepoPath;
    readonly was: RepoPath | null;
    readonly bytes: number;
  }[];
};

/** One commit of the branch as git tells it, before it is known what is left of its code. */
export type Committed = {
  readonly commit: Sha;
  readonly message: string;
  /** Each path it changed with its changed lines, estimated where its hunks were not read. */
  readonly changed: readonly {
    readonly path: RepoPath;
    readonly was: RepoPath | null;
    readonly lines: number;
  }[];
  /** None where nothing was asked of it, which counts as code still there. */
  readonly hunks: readonly PatchHunk[];
};

/** A trailer of the original commits that no new message holds, and the commits it was on. */
export type LostTrailer = {
  readonly trailer: string;
  /** How many commits had it; `from` names the first of them. */
  readonly count: number;
  readonly from: readonly { readonly commit: Sha; readonly title: string }[];
};

export type Diff = {
  /** The branch's own commits, oldest first; absent where nothing is to be carried from them. */
  readonly originals?: readonly Original[];
  /** The files whose hunks are a plan's own lines in place of git's; see StoredFile. */
  readonly stored?: readonly StoredFile[];
  /** Each file as last shown before this plan, whose rows its own take their names from. */
  readonly lineage?: ReadonlyMap<RepoPath, FileRows>;
  readonly base: Sha;
  readonly tip: Sha;
  readonly baseTree: Sha;
  readonly tipTree: Sha;
  /** Insertion order is git diff order, which keeps the prompt stable. */
  readonly units: ReadonlyMap<UnitId, Unit>;
  readonly textFiles: ReadonlyMap<RepoPath, TextFile>;
};

/** Which change lines of a unit a commit takes. "rest" means every line no other commit claimed. */
export type Selection =
  { readonly kind: "rest" } | { readonly kind: "lines"; readonly changes: readonly number[] };
/**
 * narration is the agent's note on why this unit is written the way it is.
 * diagram is Mermaid source the page draws under this unit's lines.
 */
export type UnitRef = {
  readonly unit: UnitId;
  readonly select: Selection;
  readonly narration?: string;
  readonly diagram?: string;
  readonly concerns?: readonly Concern[];
  readonly offers?: readonly Offer[];
};

export type Severity = "blocker" | "major" | "minor";
export type ConcernKind = "bug" | "missing-test" | "naming" | "risk";

/**
 * Something the planning agent would raise in a pull request, in its voice as a reviewer. Written
 * without an id; validation derives one. lines are change indices of the unit, allowed only on a
 * unit ref.
 */
export type Concern = {
  readonly severity: Severity;
  readonly kind: ConcernKind;
  readonly text: string;
  readonly lines?: readonly number[];
  /** Kept by a plan follow-me derived, so the concern keeps its decision when its hunk changes. */
  readonly id?: ConcernId;
};

/** A concern as validation carries it into a projected commit: with its id and its unit. */
export type PlacedConcern = Concern & {
  readonly id: ConcernId;
  /** Absent for a concern on the commit as a whole. */
  readonly unit?: UnitId;
};

export type OfferKind = "state-machine" | "sequence" | "diagram";

/**
 * The agent saying "I can draw this for you", written in the plan on a commit or a unit ref. It
 * is neither a concern nor a question; the reviewer accepts it with a question or dismisses it.
 */
export type Offer = {
  readonly kind: OfferKind;
  readonly label: string;
  /** Kept by a plan follow-me derived, as a concern's is. */
  readonly id?: OfferId;
};

/** An offer as validation carries it into a projected commit: with its id and its unit. */
export type PlacedOffer = Offer & {
  readonly id: OfferId;
  /** Absent for an offer on the commit as a whole. */
  readonly unit?: UnitId;
};

/**
 * Where a commit sits in the top-down order: story is renames plus the entry point and main flow,
 * steps is what that calls in call order, details is helpers and edge cases, wiring is config,
 * registration and lockfiles.
 */
export type CommitSection = "story" | "steps" | "details" | "wiring";

/**
 * narration is the agent's note on why this commit exists, shown beside its message.
 * diagram is Mermaid source for the shape the commit builds, drawn under its header.
 */
export type PlannedCommit = {
  /** Stays with the commit while a draft changes its code and message. */
  readonly id?: CommitId;
  readonly message: string;
  readonly section?: CommitSection;
  readonly narration?: string;
  readonly diagram?: string;
  readonly concerns?: readonly Concern[];
  readonly offers?: readonly Offer[];
  readonly units: readonly UnitRef[];
};
/** "answered" is valid only for a question. */
export type ResponseStatus = "addressed" | "declined" | "deferred" | "answered";
export type CommentResponse = {
  readonly comment: CommentId;
  readonly status: ResponseStatus;
  readonly note: string;
  /** Where in this plan the explanation lives. commit is 1-based, as the prompt numbers commits. */
  readonly at?: { readonly commit: number; readonly unit?: UnitId };
};

/**
 * Wire format of plans/vN.json and draft.json. Unit refs serialize as "h_x" or "h_x:0-3,7", or as
 * { "unit": "h_x:0-3", "narration": "...", "diagram": "..." } when they carry either.
 */
export type PlanFile = {
  /** plan@2 when the plan carries ids or lines of its own; plan@1 is what a planner writes. */
  readonly schema: "follow-me/plan@1" | "follow-me/plan@2";
  readonly files?: readonly StoredFile[];
  readonly base: Sha;
  readonly tip: Sha;
  readonly commits: readonly PlannedCommit[];
  readonly responses: readonly CommentResponse[];
};

export type TreeChange =
  | {
      readonly path: RepoPath;
      readonly op: "write";
      readonly mode: FileMode;
      readonly bytes: string;
    }
  | { readonly path: RepoPath; readonly op: "link"; readonly entry: Entry }
  | { readonly path: RepoPath; readonly op: "delete" };

export type ProjectedCommit = {
  readonly index: number;
  readonly message: string;
  readonly section?: CommitSection;
  readonly narration?: string;
  readonly diagram?: string;
  /** Every concern of the commit: its own first, then those of its unit refs in order. */
  readonly concerns?: readonly PlacedConcern[];
  /** Every offer of the commit: its own first, then those of its unit refs in order. */
  readonly offers?: readonly PlacedOffer[];
  /** Hunk selections resolved to explicit lines; whole-file and mode units stay "rest". */
  readonly refs: readonly UnitRef[];
  readonly changes: readonly TreeChange[];
};

export type PlanIssue =
  | { readonly kind: "malformed"; readonly at: string; readonly reason: string }
  | { readonly kind: "stale"; readonly planTip: string; readonly sessionTip: Sha }
  | { readonly kind: "empty-message"; readonly commit: number }
  | { readonly kind: "empty-commit"; readonly commit: number }
  | { readonly kind: "unknown-unit"; readonly commit: number; readonly ref: string }
  | {
      readonly kind: "bad-selection";
      readonly commit: number;
      readonly unit: UnitId;
      readonly reason: string;
    }
  | {
      readonly kind: "duplicate";
      readonly unit: UnitId;
      readonly changes: readonly number[];
      readonly commits: readonly [number, number];
    }
  | {
      readonly kind: "unassigned";
      readonly unit: UnitId;
      readonly path: RepoPath;
      readonly changes: readonly number[];
    }
  | {
      readonly kind: "path-conflict";
      readonly commit: number;
      readonly file: RepoPath;
      readonly under: RepoPath;
    }
  | { readonly kind: "unknown-response"; readonly comment: string }
  | { readonly kind: "bad-answer"; readonly comment: CommentId; readonly reason: string }
  | { readonly kind: "bad-concern"; readonly commit: number; readonly reason: string }
  | {
      readonly kind: "too-many-concerns";
      readonly unit: UnitId;
      /** The commit, 0-based, whose entries of `unit` carry `count` concerns. */
      readonly commit: number;
      readonly count: number;
    }
  | { readonly kind: "bad-offer"; readonly commit: number; readonly reason: string }
  /** More than one offer in a commit, or with commit null more than three in the plan. */
  | { readonly kind: "too-many-offers"; readonly commit: number | null; readonly count: number }
  /**
   * A commit whose section comes before an earlier commit's in top-down order; `before` is the
   * first commit with a later section, which this one must move ahead of.
   */
  | {
      readonly kind: "section-order";
      readonly commit: number;
      readonly section: CommitSection;
      readonly before: number;
      readonly beforeSection: CommitSection;
    }
  | {
      readonly kind: "final-mismatch";
      readonly path: RepoPath;
      readonly expected: Entry | null;
      readonly got: string;
    };

/** Non-blocking findings the planner should still see. */
export type PlanWarning =
  | { readonly kind: "unanswered"; readonly comment: CommentId; readonly review: PlanVersion }
  /** A title over LONG_TITLE characters; the page clamps titles, so long ones lose their end. */
  | { readonly kind: "long-title"; readonly commit: number; readonly length: number }
  | { readonly kind: "question-addressed"; readonly comment: CommentId }
  | ({ readonly kind: "lost-trailer" } & LostTrailer)
  /** One Change-Id on several commits, which Gerrit would take for one change. */
  | {
      readonly kind: "shared-change-id";
      readonly trailer: string;
      readonly commits: readonly number[];
    }
  /** A message with more than one Change-Id. */
  | { readonly kind: "doubled-change-id"; readonly commit: number };

export type Anchor =
  | {
      readonly kind: "hunk";
      readonly unit: UnitId;
      readonly commit: number;
      readonly changes: readonly number[] | null;
      /**
       * Rows of the unit's body the reviewer picked, 0-based and strictly ascending, context rows
       * included. changes then holds the change indices among them and may be empty.
       */
      readonly offsets?: readonly number[];
      /**
       * The ids of the picked rows, and of rows around them nearest first: a comment on a draft
       * follows its lines by these while the unit under them changes.
       */
      readonly rows?: readonly RowId[];
      readonly near?: readonly RowId[];
    }
  | { readonly kind: "message"; readonly commit: number }
  | { readonly kind: "position"; readonly commit: number }
  | { readonly kind: "plan" };

export type ReplyAuthor = "agent" | "reviewer";

/** One turn of the conversation under a comment. diagram is Mermaid source. */
export type Reply = {
  readonly id: ReplyId;
  readonly author: ReplyAuthor;
  readonly body: string;
  readonly diagram?: string;
  /** Ties the states of a stateDiagram-v2 in `diagram` to code at the tip. */
  readonly map?: StateMap;
  /** The code the body points at, resolved when the agent posted it. */
  readonly refs?: readonly CodeRef[];
  readonly createdAt: string;
};

/** Lines of a file, 1-based and inclusive. */
export type LineSpan = { readonly start: number; readonly end: number };

/**
 * A place in the code an agent's words point at, written as an inline code span
 * `path:start-end[@<commit>|@base]`. n numbers places in order of first appearance. at is the
 * 1-based commit of the plan whose lines were written, "base", or null for the tip; quote holds up
 * to eight of those lines. tip is the branch tip it was resolved on, where lines are the tip lines
 * it covers and old the base lines it covers that the branch removes; either is null when none.
 */
export type CodeRef = {
  readonly n: number;
  readonly path: RepoPath;
  readonly start: number;
  readonly end: number;
  readonly at: number | "base" | null;
  readonly quote: readonly string[];
  readonly tip: Sha;
  readonly lines: LineSpan | null;
  readonly old: LineSpan | null;
  /** The row ids of those tip lines, which follow them when saves move them; from the server. */
  readonly rows?: readonly RowId[];
};

/**
 * Where each state of a state diagram, and each transition the agent could place, lives in the
 * tip's code. The page derives coverage over these lines; the agent never states it.
 */
export type StateMap = {
  readonly states: { readonly [name: string]: readonly Loc[] };
  readonly transitions?: readonly StateTransition[];
};

/** from and to name states of the map; event is the trigger as the diagram labels it. */
export type StateTransition = {
  readonly from: string;
  readonly to: string;
  readonly event?: string;
  readonly at: readonly Loc[];
};

/**
 * Comments snapshot what they pointed at, so a later reader need not load the old plan. Absent
 * kind is a change request; "question" asks for an explanation. context.lines holds the selected
 * rows as text, for when the unit no longer exists.
 */
export type Comment = {
  readonly id: CommentId;
  readonly anchor: Anchor;
  readonly context: {
    readonly commitMessage: string;
    readonly path: RepoPath | null;
    readonly lines?: readonly string[];
  };
  readonly body: string;
  readonly createdAt: string;
  readonly kind?: "question";
  /** The question this one asks again. */
  readonly follows?: CommentId;
  readonly severity?: Severity;
  readonly replies?: readonly Reply[];
  /** Absent means the reviewer. "agent" is a thread the agent started, for example an explanation. */
  readonly author?: "agent";
  /** Mermaid source, only on an agent's comment (a reviewer's comment has none). */
  readonly diagram?: string;
  /** The code an agent's comment points at, as on a Reply. */
  readonly refs?: readonly CodeRef[];
  /** The offer of the plan this reviewer's question accepts; only one comment accepts an offer. */
  readonly offer?: OfferId;
  /**
   * A reviewer's question that asks the agent for a diagram of its place, a drawing request. Set on
   * every comment that accepts an offer, so a reader asks this one field.
   */
  readonly draw?: true;
  /** When the reviewer last changed the words; the server sets it on a PUT that changes the body. */
  readonly editedAt?: string;
};

/** The reviewer's verdict on one of the agent's concerns; severity overrides the agent's. */
export type ConcernDecision = {
  readonly concern: ConcernId;
  readonly decision: "kept" | "dismissed";
  readonly severity?: Severity;
  readonly note?: string;
  /** ISO time the server recorded the decision, so the timeline can be rebuilt after a restart. */
  readonly decidedAt?: string;
};

/**
 * "split" reviews the plan for the author's next draft. "walk" is a reviewer's code review of the
 * branch itself; the plan only orders the playback.
 */
export type ReviewMode = "split" | "walk";

/** Wire format of reviews/vN.json, written once when the review session ends. */
export type Review = {
  readonly schema: "follow-me/review@1";
  readonly mode: ReviewMode;
  readonly planVersion: PlanVersion;
  readonly planHash: string;
  readonly endedAt: string;
  readonly comments: readonly Comment[];
  readonly concerns?: readonly ConcernDecision[];
  /** Threads the reviewer marked resolved during this review, of this version or an earlier one. */
  readonly resolved?: readonly CommentId[];
  /** Items the reviewer left out of the hand-off to the merge request. */
  readonly excluded?: Excluded;
  /** Replies to comments of earlier versions, which keep their own review file as written. */
  readonly earlierReplies?: readonly EarlierReplies[];
  /**
   * Present when this version was swapped into an open review: every comment said on its earlier
   * versions, by id, and where it points on this one. Absent means the review began here.
   */
  readonly carried?: readonly CarriedRef[];
  /** Concerns kept on an earlier version of the same open review that this plan no longer has. */
  readonly carriedConcerns?: readonly CarriedConcern[];
  /** Offers the reviewer waved away during this review, on this version or an earlier one. */
  readonly dismissedOffers?: readonly OfferId[];
};

/** Comments and agent concerns kept out of the report's main list and of `report --json`. */
export type Excluded = {
  readonly comments: readonly CommentId[];
  readonly concerns: readonly ConcernId[];
};

/** The autosave of an unfinished review, in the same shape its Review will have. */
export type ReviewDraft = {
  readonly comments: readonly Comment[];
  readonly concerns: readonly ConcernDecision[];
  readonly resolved: readonly CommentId[];
  readonly excluded: Excluded;
  readonly earlierReplies: readonly EarlierReplies[];
  /** Null when the review began on this version; see Review.carried. */
  readonly carried: readonly CarriedRef[] | null;
  readonly carriedConcerns: readonly CarriedConcern[];
  readonly dismissedOffers: readonly OfferId[];
};

/** The version before a swap or a fresh open: its comments and what the new plan answered. */
export type PreviousVersion = {
  readonly version: PlanVersion;
  readonly comments: readonly Comment[];
  readonly responses: readonly CommentResponse[];
};

/**
 * Where something said on an earlier version points on this version's diff. A unit whose hunk is
 * unchanged keeps its id and the picked rows. When the hunk changed, unit is the hunk of the same
 * path whose tip lines cover or come closest to where it pointed, changed is true and offsets is
 * null. unit is null when nothing on that path is left, and for comments not on a hunk. newLine
 * is the 1-based line of the branch tip it now points at, or null when there is none. Once
 * changed, always changed: a later swap moves it again but never marks it unchanged.
 */
export type Placement = {
  readonly unit: UnitId | null;
  readonly offsets: readonly number[] | null;
  readonly changed: boolean;
  readonly path: RepoPath | null;
  readonly newLine: number | null;
};

/** A comment of an earlier version placed on this version's diff. */
export type CarriedComment = Placement & { readonly comment: Comment };

/**
 * A comment said on an earlier version of the open review, as the session keeps it: the version
 * whose review file holds it and since, the last version whose code it still matched (null while
 * its code is unchanged).
 */
export type SessionComment = CarriedComment & {
  readonly version: PlanVersion;
  readonly since: PlanVersion | null;
};

/** SessionComment on disk: the comment by id, since reviews/v<version>.json holds it. */
export type CarriedRef = Placement & {
  readonly version: PlanVersion;
  readonly comment: CommentId;
  readonly since: PlanVersion | null;
};

/**
 * A concern the reviewer kept on an earlier version that the open plan no longer has, with its
 * decision. commit is its 0-based commit in the last plan that had it.
 */
export type CarriedConcern = Placement & {
  readonly concern: PlacedConcern;
  readonly commit: number;
  readonly decision: ConcernDecision;
  readonly since: PlanVersion | null;
};

/** Replies posted during this review to a comment of an earlier version. */
export type EarlierReplies = { readonly comment: CommentId; readonly replies: readonly Reply[] };

/** A range of lines at the branch tip, 1-based and inclusive. */
export type Loc = { readonly path: RepoPath; readonly start: number; readonly end: number };

/** lcov's branch hits on one line: how many of its branches ran, of how many. */
export type BranchHits = readonly [taken: number, total: number];

/** One file of a test run at the tip. A line without an entry is not executable. */
export type FileCoverage = {
  /** Tip line to hit count. */
  readonly lines: ReadonlyMap<number, number>;
  readonly branches: ReadonlyMap<number, BranchHits>;
  /** lcov's FN records, in file order, so decisions can be grouped by the function they sit in. */
  readonly functions?: readonly FunctionSpan[];
};

/** One FN record: the function's first line, its last when the tool gives it, and its name. */
export type FunctionSpan = { readonly name: string; readonly start: number; readonly end?: number };

/** Per branch line, one count per BRDA branch in lcov's order; a branch not evaluated counts 0. */
export type BranchCounts = ReadonlyMap<number, readonly number[]>;

/**
 * What one test ran: its tip lines with at least one hit, per file. at is where the test is, and
 * when the branch does not change that file, preview holds up to 8 of its tip lines from at.start.
 */
export type TestCoverage = {
  readonly at?: Loc;
  readonly preview?: readonly string[];
  readonly lines: ReadonlyMap<RepoPath, readonly number[]>;
  /** What this test's run took at each decision, per file; absent when lcov had no BRDA. */
  readonly branches?: ReadonlyMap<RepoPath, BranchCounts>;
};

/**
 * <session>/coverage.json: a test run the agent made at `tip` and handed over as lcov. Only files
 * present at the tip are kept. tests is empty without per-test detail.
 */
export type Coverage = {
  readonly tip: Sha;
  readonly takenAt: string;
  readonly files: ReadonlyMap<RepoPath, FileCoverage>;
  readonly tests: ReadonlyMap<string, TestCoverage>;
};

/** One entry of the hosted session's append-only log. seq starts at 1 and never repeats. */
export type ServerEvent = { readonly seq: number } & (
  | { readonly type: "comment" | "comment-updated"; readonly comment: Comment }
  | { readonly type: "comment-deleted"; readonly id: CommentId }
  | { readonly type: "reply"; readonly commentId: CommentId; readonly reply: Reply }
  | {
      readonly type: "concern";
      readonly concernId: ConcernId;
      readonly decision: "kept" | "dismissed";
      readonly severity?: Severity;
      readonly note?: string;
      readonly decidedAt?: string;
    }
  | { readonly type: "resolved"; readonly commentId: CommentId; readonly resolved: boolean }
  /** The reviewer dismissed an offer; it never shows again in this review. */
  | { readonly type: "offer-dismissed"; readonly offer: OfferId }
  | {
      readonly type: "version";
      readonly version: PlanVersion;
      readonly hash: string;
      readonly carried: readonly CarriedComment[];
    }
  /** The checks of the open plan finished and found something to show, or cleared it. */
  | ({ readonly type: "checks"; readonly version: PlanVersion } & CheckResult)
  /** The agent recorded a test run; the page reads it from api/coverage. */
  | { readonly type: "coverage"; readonly tip: Sha; readonly takenAt: string }
  /** The reviewer pressed Submit: the review is done, though the page stays open. */
  | { readonly type: "submitted" }
  | { readonly type: "ended"; readonly review: string }
  /** The reader asked the agent to try something; only its arrival is in the log. */
  | { readonly type: "request"; readonly request: AgentRequest }
);

/** A file that does not parse in a commit of the plan. */
export type SyntaxIssue = {
  /** 0-based. */
  readonly commit: number;
  readonly path: RepoPath;
  readonly message: string;
};

/** What follow-me finds once the page of a plan is up: the syntax checks and the -split branch. */
export type CheckResult = {
  /** Files that do not parse in a commit before the last. */
  readonly issues: readonly SyntaxIssue[];
  /** The agent has to fix the plan: files do not parse and it did not allow that. */
  readonly blocked: boolean;
  /** Why the split branch was not written though nothing blocked it; else null. */
  readonly failure: string | null;
};

/**
 * Wire format of checks/v<version>.json. "running" names the process doing the work, by its id and
 * when it started, so the next follow-me can finish it when that process is gone.
 */
export type Checks = {
  readonly schema: "follow-me/checks@1";
  readonly version: PlanVersion;
  readonly hash: string;
  /** The mode the plan was opened in; before the split is written nothing else says it. */
  readonly mode: ReviewMode;
} & (
  | { readonly state: "running"; readonly pid: number; readonly started: string | null }
  | ({ readonly state: "done" } & CheckResult)
);

/** "q_" + 6 base32. */
export type RequestId = Brand<string, "RequestId">;

/** The versions a rewrite gives, in the order the page shows them. */
export type SuggestionKey = "shorter" | "plainer" | "why";

export type Suggestion = { readonly message: string } | { readonly failed: string };

/** What became of the versions an agent sent. */
export type Suggested = {
  readonly accepted: readonly SuggestionKey[];
  readonly refused: Readonly<Partial<Record<SuggestionKey, string>>>;
  /** The versions still to come. */
  readonly missing: readonly SuggestionKey[];
};

/**
 * Something the reader asked the agent to try, by kind and target. A rewrite of one commit's
 * message is the only kind; code actions will be further kinds with targets of their own.
 */
export type AgentRequest = {
  readonly id: RequestId;
  readonly kind: "rewrite";
  readonly target: { readonly commit: number };
  /** The message asked about, as it read when the reader asked. */
  readonly message: string;
  /** An agent has been handed it. */
  readonly picked: boolean;
  readonly options: { readonly [K in SuggestionKey]?: Suggestion };
};

/**
 * A commit message the reader changed on the page, kept until Commit writes it. commit is its
 * place in the plan version the page shows, or null when no commit of that plan can take it; files
 * are those the commit held when it was written, one of which it never leaves.
 */
export type MessageEdit = {
  readonly commit: number | null;
  readonly files: readonly string[];
  /** What the commit said when the reader changed it. */
  readonly was: string;
  readonly now: string;
};

/** An edit with what its commit says in the plan itself. */
export type PlacedEdit = MessageEdit & { readonly planned: string | null };

/** A commit as it is followed into a new plan: its words and the change lines it holds. */
export type MessageCommit = {
  readonly message: string;
  readonly units: readonly string[];
  readonly files: readonly string[];
};

/** Where a commit of an earlier plan version is now, and the files it must still hold one of. */
export type Move = { readonly to: number | null; readonly files: readonly string[] };

/** The commits of each earlier plan version, by their places there. */
export type Moves = Readonly<Record<string, readonly Move[]>>;

/** The page's whole view of edited messages and open requests; rev counts changes of edits. */
export type Messages = {
  readonly rev: number;
  readonly version: PlanVersion;
  readonly moved: Moves;
  readonly edits: readonly PlacedEdit[];
  readonly requests: readonly AgentRequest[];
  /** The original commits' trailers that no message on the page holds. */
  readonly lost?: { readonly trailers: readonly LostTrailer[]; readonly more: number };
};

/** Wire format of session.json. */
export type SessionAnchor = {
  readonly schema: "follow-me/session@1";
  readonly branch: string;
  readonly baseRef: string;
  readonly base: Sha;
  readonly tip: Sha;
  readonly tipTree: Sha;
};

/** Wire format of applied.json. */
export type Applied = {
  readonly schema: "follow-me/applied@1";
  readonly version: PlanVersion;
  readonly branch: string;
  readonly head: Sha;
  /** planHash of the applied plan; null in records written before it was stored. */
  readonly hash: string | null;
  /** Whether the commits were signed; null in records written before it was stored. */
  readonly signed: boolean | null;
  /** What the branch held when this was recorded, which it may still hold if the write was cut off. */
  readonly before?: Sha;
};

/** Comment status is derived: the response in a later plan, else open. */
export type CommentStatus =
  | { readonly kind: "open" }
  | { readonly kind: "answered"; readonly in: PlanVersion; readonly response: CommentResponse };

/** Proves which process holds a session's lock; a handoff names the token it takes over. */
export type LockToken = Brand<string, "LockToken">;

/** 12 hex of sha256 over the session directory, so one session always gets one URL. */
export type SessionId = Brand<string, "SessionId">;

/** Wire format of <state dir>/server.json, present while the user's review server runs. */
export type ServerRecord = {
  readonly pid: number;
  readonly port: number;
  readonly startedAt: string;
};

/** One row of GET /api/sessions and of the index page. */
/**
 * Whether an agent is listening to a hosted session right now: it holds a long poll of api/events
 * or a stream it opened without `presence=1`, or did so within the last few seconds. `since` is the
 * ISO time this last changed. The page reads it from api/state and from `agent` frames on its own
 * stream, which only a stream opened with `presence=1` receives, so an agent's stream never does.
 */
export type AgentPresence = {
  readonly listening: boolean;
  readonly since: string;
  /** It gave up after a long quiet spell, and listens again only once the user talks to it. */
  readonly rested?: boolean;
};

export type HostedSummary = {
  readonly id: SessionId;
  readonly url: string;
  readonly repo: string;
  readonly branch: string;
  readonly mode: ReviewMode;
  readonly version: PlanVersion;
  readonly comments: number;
  /** ISO time this session was registered; with the id it names one event log. */
  readonly openedAt: string;
};

export type DefinitionKind = "function" | "class" | "type" | "const" | "method" | "other";

/**
 * One place an identifier is defined at the branch tip; GET api/definition answers a list. newLine
 * is 1-based. unit and row are the hunk and its body row holding the line, and commit (0-based) the
 * commit that writes the row, or for a context row the first commit showing the unit; all three
 * are null outside the plan's hunks, and then preview holds up to 8 tip lines from the definition.
 */
export type Candidate = {
  readonly path: RepoPath;
  readonly newLine: number;
  readonly kind: DefinitionKind;
  readonly unit: UnitId | null;
  readonly row: number | null;
  readonly commit: number | null;
  readonly preview: readonly string[];
};

/** "o<n>" is base line n. An added line has "a<n>" from its plan or "d<n>" from a draft. */
export type RowId = Brand<string, "RowId">;
/**
 * One line of a file across base and every commit: kept from base, or removed or added by a
 * commit. commit is 0-based, and null for a change no commit has taken yet. A removed base line
 * and the lines on disk are separate sides, so one id may appear once on each.
 */
export type Row =
  | { readonly op: " "; readonly id: RowId; readonly text: Line }
  | {
      readonly op: "-" | "+";
      readonly id: RowId;
      readonly text: Line;
      readonly commit: number | null;
    };
/** A file as rows. nextId numbers the next added line a draft brings. */
export type FileRows = {
  readonly path: RepoPath;
  readonly rows: readonly Row[];
  readonly nextId: number;
};

/** "g_" + 8 hex: a commit of a plan, whatever its place or title becomes. */
export type CommitId = Brand<string, "CommitId">;
/**
 * A hunk a plan carries itself, because git's diff of base and tip cannot say what it says. lines
 * are the body, each its op and then its text; ids name the + lines, in order.
 */
export type StoredHunk = {
  readonly oldStart: number;
  readonly lines: readonly string[];
  readonly ids: readonly RowId[];
};
export type StoredFile = { readonly path: RepoPath; readonly hunks: readonly StoredHunk[] };

/** Why a changed file is named on the page but its lines are not shown. */
export type NameOnly =
  | "untracked"
  | "secret"
  | "binary"
  | "too-big"
  | "link"
  | "special"
  | "filtered"
  | "unreadable"
  /** A change no line of the plan can hold: an empty file, or one the plan has whole. */
  | "not-shown"
  /** The executable bit differs from the tip's; the file's lines may be drafted too. */
  | "mode"
  /** Taken out of git and kept on disk; its removal is drafted where its lines can be shown. */
  | "removed"
  /** A submodule checked out at another commit. */
  | "submodule";
/** A hunk of the draft's diff, with what tells its lines apart across saves. */
export type DraftHunk = TextHunk & {
  /** A row id per body line, which stays with the line while it is edited. */
  readonly rows: readonly RowId[];
  /** Body indices of the lines that are not as the plan has them: saved, in no commit yet. */
  readonly drafted: readonly number[];
};
/** A file of the working tree that differs from the planned tip, as units of the draft's diff. */
export type DraftFile = {
  readonly path: RepoPath;
  readonly units: readonly DraftHunk[];
  /** Lines of the file that differ from the planned tip; an edited line counts once. */
  readonly changed: number;
  /** Which commit takes which lines; past the plan's last commit for lines in none yet. */
  readonly refs: readonly { readonly commit: number; readonly ref: UnitRef }[];
};
export type DraftName = { readonly path: RepoPath; readonly why: NameOnly };
/**
 * A commit as the draft has it, without the files it writes. The last may be one past the plan's,
 * for lines that are in no commit yet.
 */
export type DraftCommit = Omit<ProjectedCommit, "changes">;
/** Where a comment's lines are now, when not where it was made. */
export type CommentPlace = {
  readonly unit: UnitId;
  readonly commit: number;
  readonly changes: readonly number[];
  readonly offsets: readonly number[];
  /** A line it was about has been edited or removed since. */
  readonly changed: boolean;
};
/** The working draft over the open plan. paused keeps the files last seen and says why. */
export type DraftView = {
  readonly state: "live" | "paused";
  readonly reason?: string;
  readonly commits: readonly DraftCommit[];
  readonly files: readonly DraftFile[];
  readonly names: readonly DraftName[];
  /** Names left off the end of `names`, which is capped. */
  readonly more: number;
};
/** What differs from the view before: files that are new or changed, and those no longer in it. */
export type DraftChange = DraftView & { readonly gone: readonly RepoPath[] };
/** A change as pages get it. One whose rev is not prevRev reads the whole view again. */
export type DraftFrame = DraftChange & {
  readonly rev: number;
  readonly prevRev: number;
  /** Counts the changes of files, names and commits; a frame that only places comments keeps it. */
  readonly content: number;
  readonly places?: Readonly<Record<string, CommentPlace>>;
};
/** The whole draft view, as api/state carries it. */
export type DraftState = DraftView & {
  readonly rev: number;
  readonly content: number;
  /** By comment id, those that moved. */
  readonly places?: Readonly<Record<string, CommentPlace>>;
};
/** What the reader chose before finishing: committing the draft as the page shows it. */
export type FinishRequest = {
  /** The draft content the reader looked at. */
  readonly content: number;
  /** Messages.rev as the reader saw it, so a message changed since is refused. */
  readonly messages: number;
  /** Files named only that are committed although their lines are not shown. */
  readonly include: readonly RepoPath[];
  /** Files named only that stay out of the commits. */
  readonly leaveOut: readonly RepoPath[];
  /** Where the lines no commit has go: a commit of the plan, or a new one with this message. */
  readonly loose: { readonly into: number } | { readonly message: string } | null;
};
/** How far a finish has come. A failed one has changed nothing it does not say. */
export type FinishStatus =
  | { readonly state: "working"; readonly step: string }
  | {
      readonly state: "done";
      readonly branch: string;
      /** The commit added to the branch, or null when it already held the draft. */
      readonly commit: Sha | null;
      readonly split: string;
      readonly commits: number;
      /** The plan version the page shows for them. */
      readonly version: PlanVersion;
      /** Only messages changed: the split was rewritten and the branch left alone. */
      readonly messagesOnly?: true;
    }
  | {
      readonly state: "failed";
      readonly reason: string;
      /** The branch has its commit and only the split is left to write. */
      readonly split?: true;
    };
/** The draft as one read of the tree found it, which a finish works from and nothing changes. */
export type DraftSnapshot = {
  readonly draft: DraftState;
  readonly rows: ReadonlyMap<RepoPath, FileRows>;
  /** Drafted files that are no longer to be in git. */
  readonly gone: readonly RepoPath[];
  /** What each file named only looked like, to tell a save made since. */
  readonly stamps: ReadonlyMap<RepoPath, string>;
  /** The commit each changed submodule is at. */
  readonly links: ReadonlyMap<RepoPath, Sha>;
};
/** The rows of the drafted files as last shown, kept so line ids outlast a restart. */
export type SavedDraft = { readonly files: ReadonlyMap<RepoPath, FileRows> };
