import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isReplyId,
  parseComment,
  parseDraft,
  parseNewDecision,
  parseNewReply,
} from "./comments.ts";
import { type CoverageJson, serializeCoverage, staleFiles } from "./coverage.ts";
import { type DefinitionIndex, definitionIndex, isIdentifier } from "./definition.ts";
import { isRepoPath } from "./diff.ts";
import { carryConcerns, carrySession, tipLineAt } from "./evolve.ts";
import { FinishRefusedError, finishDraft, finishSplit } from "./finish.ts";
import { refuseStateLinks } from "./links.ts";
import { liveDrafts } from "./live.ts";
import { cutText, lostTrailers, reworded, SHOWN_TRAILER } from "./message-text.ts";
import { MessageRefusedError, messageBook } from "./messages.ts";
import { isConcernId, isOfferId, isPlanVersion } from "./plan.ts";
import { type Earlier, type ReportItem, renderReport, reportItems } from "./prompt.ts";
import {
  coverageAt,
  isLockToken,
  readChecksIn,
  readCoverageIn,
  SessionFileError,
} from "./session.ts";
import { idsOfUnit, placeAnchor, rowsAround, shownUnits } from "./shown.ts";
import type {
  AgentPresence,
  Anchor,
  Candidate,
  CarriedComment,
  CarriedConcern,
  CarriedRef,
  CheckResult,
  CodeRef,
  Comment,
  CommentId,
  CommentPlace,
  ConcernDecision,
  ConcernId,
  DraftCommit,
  DraftState,
  Excluded,
  FinishRequest,
  FinishStatus,
  HostedSummary,
  LockToken,
  LostTrailer,
  MessageCommit,
  Messages,
  OfferId,
  Original,
  PlacedOffer,
  PlanVersion,
  PreviousVersion,
  ProjectedCommit,
  Reply,
  ReplyId,
  RepoPath,
  RequestId,
  Review,
  ReviewDraft,
  ReviewMode,
  RowId,
  ServerEvent,
  SessionAnchor,
  SessionComment,
  SessionId,
  Unit,
  UnitId,
} from "./types.ts";

export type ReviewState = {
  readonly mode: ReviewMode;
  readonly anchor: SessionAnchor;
  readonly version: PlanVersion;
  readonly planHash: string;
  readonly commits: readonly ProjectedCommit[];
  readonly units: readonly Unit[];
  /** An autosaved draft from an earlier unfinished session of the same version. */
  readonly comments: readonly Comment[];
};

/** Body of POST /api/sessions: which session to host and the lock its sender hands over. */
export type Registration = {
  readonly dir: string;
  readonly mode: ReviewMode;
  readonly version: PlanVersion;
  readonly hash: string;
  /** The lock the registering process holds, or null to take the session's lock while free. */
  readonly lockToken: LockToken | null;
};

/** A session ready to host: what the page shows, where its reviews go, and the lock it owns. */
export type Loaded = {
  readonly repo: string;
  readonly reviewsDir: string;
  readonly state: ReviewState;
  readonly release: () => void;
  /** The row ids of the plan's own hunks, by which a comment follows its lines in a draft. */
  readonly rows?: ReadonlyMap<UnitId, readonly RowId[]>;
  /** The review before this version and what this plan answered in it; null at the first. */
  readonly previous: PreviousVersion | null;
  /** Each comment of `previous` placed on this version's diff, in the same order. */
  readonly carried: readonly CarriedComment[];
  /**
   * What earlier versions of this open review said, read back from the draft after a restart;
   * null when the review began on this version. A swap passes its own instead.
   */
  readonly earlier: Earlier | null;
  /** The branch's commits as written, which the plan's commits replace. */
  readonly originals?: readonly Original[];
  /** A later plan of the same commits, which a restored session moves on to; null if there is none. */
  readonly newer?: { readonly version: PlanVersion; readonly hash: string } | null;
};

/**
 * Turns a registration into a hosted session. Throws RegistrationError to refuse it. When the
 * server already owns the session's lock, as in a version swap, it passes that lock's release in
 * `held` and the loader takes no lock of its own.
 */
export type Loader = (
  registration: Registration,
  held: Loaded["release"] | null,
) => Promise<Loaded>;

export type Registered = {
  readonly summary: HostedSummary;
  /** The review once the session ends, or null if the server stops first. */
  readonly done: Promise<Review | null>;
};

export type Host = {
  readonly port: number;
  readonly url: string;
  register(registration: Registration): Promise<Registered>;
  sessions(): readonly HostedSummary[];
  /** Loads the sessions given to restore; call it once this process is the user's server. */
  restore(): void;
  /** Releases every hosted lock without writing reviews; drafts stay autosaved. */
  close(): Promise<void>;
  /** Resolves when the server stopped, by close() or after idleMs without a session. */
  readonly closed: Promise<void>;
};

export type HostOptions = {
  /** 0 picks a free port. */
  readonly port: number;
  /** follow-me's version, so a newer CLI knows to replace this server. */
  readonly version?: string;
  /** How long the server waits for a new session after its last one ended. */
  readonly idleMs: number;
  readonly load: Loader;
  /** Where the built page lives; tests point it at a stand-in. */
  readonly uiDir?: URL;
  /** How long reading the working tree may take before it is given up on. */
  readonly draftJobMs?: number;
  /** Sessions a server that died was hosting. Until restore() has loaded one, it answers 503. */
  readonly restore?: readonly Registration[];
  /** Told the sessions that are open whenever they change, so a later server can restore them. */
  readonly keep?: (open: readonly Registration[]) => void;
  /** How long an agent counts as listening after its last poll ends; tests shorten it. */
  readonly agentGraceMs?: number;
  /** How long it counts after handing over to its next listener; tests shorten it. */
  readonly handoffMs?: number;
};

/** The requested port is taken; host.ts decides whether that is our server or a stranger. */
export class PortInUseError extends Error {
  override readonly name = "PortInUseError";
  readonly port: number;
  constructor(port: number) {
    super(`port ${port} is in use`);
    this.port = port;
  }
}

/** A session the server cannot host, with the reason the CLI shows. */
export class RegistrationError extends Error {
  override readonly name = "RegistrationError";
}

/** GET /api/health answers with this, so a CLI can tell our server from another program. */
export const HEALTH_APP = "follow-me";

/** The page Vite builds from ui/ into ui/dist; `npm run build` makes it. */
const UI_DIR = new URL("../ui/dist/", import.meta.url);
/** Hashed bundles under /assets/ and the few flat files of ui/public at the root. */
const STATIC_FILE = /^\/((?:assets\/)?[\w-]+(?:\.[\w-]+)*\.(js|css|woff2|svg))$/;
const STATIC_TYPES = new Map([
  ["js", "text/javascript; charset=utf-8"],
  ["css", "text/css; charset=utf-8"],
  ["woff2", "font/woff2"],
  ["svg", "image/svg+xml"],
]);
const MAX_BODY_BYTES = 1_000_000;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

const COMMENT_ID = /^c_[a-z2-7]{6}$/;
const SESSION_ID = /^[0-9a-f]{12}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCommentId(value: unknown): value is CommentId {
  return typeof value === "string" && COMMENT_ID.test(value);
}

export function isSessionId(value: unknown): value is SessionId {
  return typeof value === "string" && SESSION_ID.test(value);
}

/** Derived from the session directory, so registering one session twice yields one id. */
export function sessionIdOf(dir: string): SessionId {
  const id = createHash("sha256").update(dir).digest("hex").slice(0, 12);
  if (!isSessionId(id)) throw new Error(`sha256 produced ${id}`);
  return id;
}

export function sessionPath(id: SessionId): string {
  return `/s/${id}/`;
}

/** The one place untrusted JSON becomes a Registration. */
export function parseRegistration(raw: unknown): Registration | null {
  if (!isRecord(raw)) return null;
  const { dir, mode, version, hash, lockToken } = raw;
  if (typeof dir !== "string" || !isAbsolute(dir)) return null;
  if (mode !== "split" && mode !== "walk") return null;
  if (!isPlanVersion(version) || typeof hash !== "string" || hash === "") return null;
  if (lockToken !== null && !isLockToken(lockToken)) return null;
  return { dir, mode, version, hash, lockToken };
}

/** Past these a request to finish is not one a page made. */
const MAX_ANSWERED = 1_000;
const MAX_MESSAGE = 10_000;

function parsePaths(value: unknown): readonly RepoPath[] | null {
  if (!Array.isArray(value) || value.length > MAX_ANSWERED) return null;
  const paths = value.filter((p): p is RepoPath => typeof p === "string" && isRepoPath(p));
  return paths.length === value.length ? paths : null;
}

/** The commit or new message for loose lines, null for no answer, undefined for neither. */
function parseLoose(value: unknown): FinishRequest["loose"] | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const { into, message } = value;
  if (typeof into === "number" && Number.isInteger(into) && into >= 0) return { into };
  if (typeof message === "string" && message.length <= MAX_MESSAGE) return { message };
  return undefined;
}

function parseFinishRequest(raw: unknown): FinishRequest | null {
  if (!isRecord(raw)) return null;
  const { content } = raw;
  const include = parsePaths(raw["include"]);
  const leaveOut = parsePaths(raw["leaveOut"]);
  const loose = parseLoose(raw["loose"]);
  // A page from before messages could be changed sends none, and has seen none.
  const { messages = 0 } = raw;
  if (typeof content !== "number" || include === null || leaveOut === null) return null;
  if (typeof messages !== "number") return null;
  return loose === undefined ? null : { content, messages, include, leaveOut, loose };
}

function draftPath(reviewsDir: string, version: PlanVersion): string {
  return join(reviewsDir, `v${version}.draft.json`);
}

/** What an unfinished review of this version autosaved, or nothing. */
export async function loadDraft(reviewsDir: string, version: PlanVersion): Promise<ReviewDraft> {
  refuseStateLinks(draftPath(reviewsDir, version));
  let text: string;
  try {
    text = await readFile(draftPath(reviewsDir, version), "utf8");
  } catch (error) {
    if (isRecord(error) && error["code"] === "ENOENT") {
      return {
        comments: [],
        concerns: [],
        resolved: [],
        excluded: { comments: [], concerns: [] },
        earlierReplies: [],
        carried: null,
        carriedConcerns: [],
        dismissedOffers: [],
      };
    }
    throw error;
  }
  const draft = parseDraft(JSON.parse(text));
  if (typeof draft === "string") throw new Error(`malformed review draft for v${version}`);
  return draft;
}

/** Comments autosaved by an unfinished review of this version, or none. */
export async function loadDraftComments(
  reviewsDir: string,
  version: PlanVersion,
): Promise<readonly Comment[]> {
  return (await loadDraft(reviewsDir, version)).comments;
}

async function writeAtomic(path: string, text: string): Promise<void> {
  refuseStateLinks(path);
  // The pid lets `follow-me clean` tell an abandoned temp file from one being written.
  const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(temp, text);
  await rename(temp, path);
}

function mintCommentId(taken: ReadonlySet<string>): CommentId {
  for (;;) {
    let id = "c_";
    for (const byte of randomBytes(6)) id += BASE32.charAt(byte % 32);
    if (isCommentId(id) && !taken.has(id)) return id;
  }
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "body too large");
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "body is not valid JSON");
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function sendMarkdown(res: ServerResponse, markdown: string): void {
  res.writeHead(200, { "content-type": "text/markdown; charset=utf-8" });
  res.end(markdown);
}

/** An integer query parameter within [min, max], else the default when absent; bad is a 400. */
function queryInt(url: URL, name: string, min: number, max: number, fallback: number): number {
  const raw = url.searchParams.get(name);
  if (raw === null) return fallback;
  const n = Number(raw);
  if (raw === "" || !Number.isInteger(n) || n < min) {
    throw new HttpError(400, `${name} must be an integer of at least ${min}`);
  }
  return Math.min(n, max);
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(html);
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** "just now", "5 min ago", "2 h ago" or "3 days ago". */
export function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

function tildePath(path: string): string {
  const home = homedir();
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

type IndexRow = {
  readonly summary: HostedSummary;
  readonly openedAt: number;
  /** When anything last happened in the session: a comment, a reply, a decision, a swap. */
  readonly activeAt: number;
  /** Threads of the review not resolved. */
  readonly open: number;
  /** Whether an agent is listening to it now. */
  readonly listening: boolean;
};

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** The review page's own stylesheet, so the server's pages share its fonts and colour tokens. */
async function pageStyles(uiDir: URL): Promise<string> {
  const html = (await readUi(uiDir, "index.html"))?.toString() ?? "";
  const href = /<link rel="stylesheet"[^>]*href="(\/assets\/[\w.-]+\.css)"/.exec(html)?.[1];
  return href === undefined ? "" : `\n    <link rel="stylesheet" href="${href}" />`;
}

/**
 * The frame of the server's own pages: the page's stylesheet when built, then style.css, and the
 * page's dark class set before the first paint as ui/index.html sets it, from the theme picked in a
 * review or else the reader's colour scheme.
 */
function serverPage(title: string, styles: string, main: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <title>${escapeHtml(title)}</title>${styles}
    <link rel="stylesheet" href="/style.css" />
    <script>
      (() => {
        let saved = null;
        try {
          saved = localStorage.getItem("follow-me:theme");
        } catch {}
        const dark =
          saved === "dark" || (saved !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
        document.documentElement.classList.toggle("dark", dark);
        document.documentElement.style.colorScheme = dark ? "dark" : "light";
      })();
    </script>
  </head>
  <body class="fm-server">
    <header class="fm-top"><a class="fm-mark" href="/">follow-me</a></header>
    <main class="fm-main">
${main}
    </main>
  </body>
</html>
`;
}

/** A centred card: an icon, a title, one sentence and one way on. */
function messageCard(
  icon: string,
  title: string,
  sentence: string,
  action: string,
  tone = "",
): string {
  return `      <section class="fm-card">
        <span class="fm-icon${tone}" aria-hidden="true">${icon}</span>
        <h1>${title}</h1>
        <p>${sentence}</p>
        ${action}
      </section>`;
}

const ICON_INBOX =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>';
const ICON_ENDED =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>';

/** The page of a session this server is still bringing back; it asks again by itself. */
async function startingPage(uiDir: URL, why: string | undefined): Promise<string> {
  const card = messageCard(
    ICON_INBOX,
    "This review is starting again",
    why === undefined
      ? "The review server restarted. This page comes back by itself."
      : `The review server restarted and could not reopen this review yet: ${escapeHtml(why)}`,
    "",
  );
  const page = serverPage("Starting · follow-me", await pageStyles(uiDir), card);
  return page.replace("<head>", '<head><meta http-equiv="refresh" content="2" />');
}

/** The page a link to a session that is not hosted gets. */
async function endedPage(uiDir: URL): Promise<string> {
  return serverPage(
    "This review has ended · follow-me",
    await pageStyles(uiDir),
    messageCard(
      ICON_ENDED,
      "This review has ended",
      "It was handed back to your agent, or the link is from a session that no longer runs.",
      '<a class="fm-button" href="/">All sessions</a>',
      // The finish card's own green tick.
      " fm-done",
    ),
  );
}

/** Every hosted session, the most recently active first; each whole row opens its review. */
async function indexPage(rows: readonly IndexRow[], now: number, uiDir: URL): Promise<string> {
  const sorted = [...rows].sort((a, b) => b.activeAt - a.activeAt);
  const items = sorted.map(({ summary: s, openedAt, activeAt, open, listening }) => {
    const mode = s.mode === "walk" ? "code review" : `plan v${s.version}`;
    const active = ago(now - activeAt);
    const opened = ago(now - openedAt);
    // Only what there is to say: no zeros, and no second time that reads like the first.
    const meta = [
      ...(open === 0 ? [] : [plural(open, "open thread")]),
      ...(s.comments === 0 ? [] : [plural(s.comments, "comment")]),
      ...(opened === active ? [] : [`opened ${opened}`]),
    ].join(" · ");
    const agent = listening
      ? '<span class="fm-agent"><span class="fm-dot" aria-hidden="true"></span>Agent listening</span>'
      : "";
    return `        <li>
          <a class="fm-row" href="${s.url}">
            <span class="fm-name"><span class="fm-repo">${escapeHtml(basename(s.repo))}</span> <span class="fm-chip">${mode}</span></span>
            <span class="fm-when">active ${active}</span>
            <span class="fm-branch">${escapeHtml(s.branch)}</span>
            <span class="fm-meta">${meta}${agent}</span>
            <span class="fm-path"><bdi>${escapeHtml(tildePath(s.repo))}</bdi></span>
          </a>
        </li>`;
  });
  const main =
    items.length === 0
      ? messageCard(
          ICON_INBOX,
          "No sessions yet",
          "Ask your coding agent to review a branch with follow-me. Each review opens here.",
          '<a class="fm-button" href="https://github.com/phanshiyu/follow-me#readme">How follow-me works</a>',
        )
      : `      <h1 class="fm-title">All sessions</h1>
      <p class="fm-sub">${plural(items.length, "session")} on this computer, the most recently active first.</p>
      <ul class="fm-list">
${items.join("\n")}
      </ul>`;
  return serverPage("follow-me sessions", await pageStyles(uiDir), main);
}

async function readUi(dir: URL, name: string): Promise<Buffer | null> {
  try {
    return await readFile(fileURLToPath(new URL(name, dir)));
  } catch (error) {
    if (isRecord(error) && error["code"] === "ENOENT") return null;
    throw error;
  }
}

const NOT_BUILT = `<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="color-scheme" content="light dark" /><title>follow-me</title></head><body style="font-family: system-ui; max-width: 40rem; margin: 4rem auto; padding: 0 1rem"><h1>The review page is not built</h1><p>This follow-me runs from a checkout without <code>ui/dist</code>. Run <code>npm run build</code> (or <code>npm run ui:build</code>) in the checkout, then reload.</p></body></html>
`;

/** What a hosted session shows right now. A version swap replaces it whole. */
type View = {
  readonly registration: Registration;
  readonly loaded: Loaded;
  readonly comments: Map<string, Comment>;
  readonly decisions: Map<ConcernId, ConcernDecision>;
  readonly resolved: Set<CommentId>;
  readonly excludedComments: Set<CommentId>;
  readonly excludedConcerns: Set<ConcernId>;
  /** Replies posted during this version to comments of `previous` or of `earlier`. */
  readonly earlierReplies: Map<CommentId, readonly Reply[]>;
  /**
   * Every comment said on an earlier version of this open review, with its replies up to this
   * version, placed on this version's diff; null when the review began here.
   */
  readonly earlier: readonly SessionComment[] | null;
  /** Concerns kept on an earlier version that this plan no longer has. */
  readonly earlierConcerns: readonly CarriedConcern[];
  readonly unitIds: ReadonlySet<string>;
  /** Body length of each hunk, the bound for an anchor's row offsets. */
  readonly hunkRows: ReadonlyMap<string, number>;
  readonly concernIds: ReadonlySet<string>;
  /** This plan's offers by id, with the 0-based commit that carries each. */
  readonly offers: ReadonlyMap<string, { readonly offer: PlacedOffer; readonly commit: number }>;
  /** Offers dismissed during this review, on any of its versions. */
  readonly dismissedOffers: Set<OfferId>;
  /** Where names are defined at this version's tip; replaced with the view, so a swap clears it. */
  readonly definitions: DefinitionIndex;
  readonly draftFile: string;
  readonly reviewFile: string;
};

function viewOf(
  registration: Registration,
  loaded: Loaded,
  draft: ReviewDraft,
  earlier: Earlier | null = loaded.earlier,
): View {
  const { state, reviewsDir } = loaded;
  return {
    registration,
    loaded,
    comments: new Map(state.comments.map((c): [string, Comment] => [c.id, c])),
    decisions: new Map(draft.concerns.map((d): [ConcernId, ConcernDecision] => [d.concern, d])),
    resolved: new Set(draft.resolved),
    excludedComments: new Set(draft.excluded.comments),
    excludedConcerns: new Set(draft.excluded.concerns),
    earlierReplies: new Map(draft.earlierReplies.map((e) => [e.comment, e.replies])),
    earlier: earlier === null ? null : earlier.comments,
    earlierConcerns: earlier === null ? [] : earlier.concerns,
    unitIds: new Set(state.units.map((u) => u.id)),
    hunkRows: new Map(
      state.units.flatMap((u): [string, number][] =>
        u.kind === "hunk" ? [[u.id, u.body.length]] : [],
      ),
    ),
    concernIds: new Set(state.commits.flatMap((c) => (c.concerns ?? []).map((k) => k.id))),
    offers: new Map(
      state.commits.flatMap((c) =>
        (c.offers ?? []).map((offer) => [offer.id, { offer, commit: c.index }]),
      ),
    ),
    dismissedOffers: new Set(draft.dismissedOffers),
    definitions: definitionIndex(
      loaded.repo,
      state.anchor.tip,
      new Map(state.units.map((u): [UnitId, Unit] => [u.id, u])),
      state.commits,
    ),
    draftFile: draftPath(reviewsDir, state.version),
    reviewFile: join(reviewsDir, `v${state.version}.json`),
  };
}

function withReplies(comment: Comment, replies: readonly Reply[] | undefined): Comment {
  const { replies: _dropped, ...rest } = comment;
  return replies === undefined || replies.length === 0 ? rest : { ...rest, replies };
}

/** A comment of an earlier version with the replies it got during this one. */
function withEarlier(view: View, comment: Comment): Comment {
  const later = view.earlierReplies.get(comment.id) ?? [];
  return later.length === 0
    ? comment
    : withReplies(comment, [...(comment.replies ?? []), ...later]);
}

function previousOf(view: View): PreviousVersion | null {
  const { previous } = view.loaded;
  if (previous === null) return null;
  return { ...previous, comments: previous.comments.map((c) => withEarlier(view, c)) };
}

/** The session's earlier comments with this version's replies, or null outside a session. */
function sessionOf(view: View): SessionComment[] | null {
  return view.earlier === null
    ? null
    : view.earlier.map((c) => ({ ...c, comment: withEarlier(view, c.comment) }));
}

/**
 * What the page shows carried: the session's earlier comments, then those of the review before
 * this version that the session does not hold (a review that ended before this one began).
 */
function carriedOf(view: View): CarriedComment[] {
  const session = sessionOf(view) ?? [];
  const held = new Set(session.map((c) => c.comment.id));
  const before = view.loaded.carried
    .filter((c) => !held.has(c.comment.id))
    .map((c) => ({ ...c, comment: withEarlier(view, c.comment) }));
  return [...session, ...before];
}

/** The session as stored beside this version: comments by id, concerns whole. */
function carriedRefs(view: View): { carried?: CarriedRef[]; carriedConcerns?: CarriedConcern[] } {
  if (view.earlier === null) return {};
  const carried = view.earlier.map(({ comment, ...at }) => ({ ...at, comment: comment.id }));
  const concerns = view.earlierConcerns;
  return { carried, ...(concerns.length === 0 ? {} : { carriedConcerns: [...concerns] }) };
}

/** A comment said on this version or carried into it, which replies and decisions may name. */
function findSaid(view: View, id: unknown): Comment | undefined {
  if (typeof id !== "string") return undefined;
  return (
    view.comments.get(id) ??
    view.loaded.previous?.comments.find((c) => c.id === id) ??
    view.earlier?.find((c) => c.comment.id === id)?.comment
  );
}

/** The comment of this review, on this version or an earlier one, that accepted the offer. */
function acceptedBy(view: View, offer: OfferId): Comment | undefined {
  const said = [...view.comments.values(), ...(view.earlier ?? []).map((c) => c.comment)];
  return said.find((c) => c.offer === offer);
}

/**
 * The drawing request of this version on the same place that still waits on the agent, so a
 * second press of Draw asks nothing new.
 */
function waitingDrawing(view: View, anchor: Anchor): Comment | undefined {
  const place = JSON.stringify(anchor);
  return [...view.comments.values()].find(
    (c) =>
      c.draw === true &&
      JSON.stringify(c.anchor) === place &&
      (c.replies ?? []).at(-1)?.author !== "agent",
  );
}

/** Why a comment may not accept this offer, or null when it may. */
function offerProblem(view: View, offer: OfferId): string | null {
  if (!view.offers.has(offer)) {
    return `offer ${offer} is not in plan v${view.loaded.state.version}`;
  }
  const by = acceptedBy(view, offer);
  if (by !== undefined) return `offer ${offer} is already accepted by ${by.id}`;
  return view.dismissedOffers.has(offer) ? `offer ${offer} was dismissed` : null;
}

function earlierOf(view: View) {
  return [...view.earlierReplies].map(([comment, replies]) => ({ comment, replies }));
}

/**
 * What a restarted server's log begins with: each saved comment and each reply as the event that
 * first carried it, oldest first, so a client that reads from 0 sees the whole conversation.
 */
function replayOf(view: View): EventBody[] {
  const said: { readonly at: string; readonly event: EventBody }[] = [];
  for (const comment of view.comments.values()) {
    said.push({
      at: comment.createdAt,
      event: { type: "comment", comment: withReplies(comment, undefined) },
    });
    for (const reply of comment.replies ?? []) {
      said.push({ at: reply.createdAt, event: { type: "reply", commentId: comment.id, reply } });
    }
  }
  for (const [commentId, replies] of view.earlierReplies) {
    for (const reply of replies) {
      said.push({ at: reply.createdAt, event: { type: "reply", commentId, reply } });
    }
  }
  return said.sort((a, b) => a.at.localeCompare(b.at)).map((s) => s.event);
}

function mintReplyId(taken: ReadonlySet<string>): ReplyId {
  for (;;) {
    let id = "r_";
    for (const byte of randomBytes(6)) id += BASE32.charAt(byte % 32);
    if (isReplyId(id) && !taken.has(id)) return id;
  }
}

/** Distributes over the union, so each event type keeps its own fields. */
type EventBody = ServerEvent extends infer E ? (E extends unknown ? Omit<E, "seq"> : never) : never;

const DEFAULT_POLL_MS = 25_000;
const KEEP_ALIVE_MS = 65_000;
const MAX_POLL_MS = 60_000;
const STREAM_PING_MS = 15_000;
/** How long an agent counts as listening after its last poll ends, to bridge its next poll. */
const AGENT_GRACE_MS = 3_000;
/** The same for a listener that ended with news: the agent is waking up to start the next one. */
const HANDOFF_MS = 30_000;

/** How many lost trailers the page is sent; a branch can carry any number of them. */
const MOST_LOST = 50;

const listedLost = (lost: readonly LostTrailer[]): NonNullable<Messages["lost"]> => ({
  trailers: lost
    .slice(0, MOST_LOST)
    .map((l) => ({ ...l, trailer: cutText(l.trailer, SHOWN_TRAILER) })),
  more: Math.max(0, lost.length - MOST_LOST),
});

/** One hosted review: its comments, its event log, its autosave chain, and how it ends. */
function hostSession(
  id: SessionId,
  registration: Registration,
  loaded: Loaded,
  draft: ReviewDraft,
  load: Loader,
  graceMs: number,
  handoffMs: number,
  draftNow: () => DraftState | null,
  draftMoved: (version: PlanVersion) => void,
) {
  const openedAt = Date.now();
  let view = viewOf(registration, loaded, draft);
  let finish: (review: Review | null) => void = () => {};
  const done = new Promise<Review | null>((resolve) => {
    finish = resolve;
  });

  // The append-only log a watcher long-polls. seq is the position, counted from 1.
  const events: ServerEvent[] = [];
  const waiters = new Set<() => void>();
  const listeners = new Set<() => void>();
  let activeAt = openedAt;
  const emit = (body: EventBody): void => {
    events.push({ ...body, seq: events.length + 1 });
    activeAt = Date.now();
    for (const wake of [...waiters]) wake();
    for (const listener of [...listeners]) listener();
  };
  for (const event of replayOf(view)) emit(event);

  // Who is listening: each long poll and each agent stream holds one. Presence is not an event of
  // the log, so an agent reading the log never sees it; only pages that ask for it hear it.
  let agents = 0;
  let presence: AgentPresence = { listening: false, since: new Date(openedAt).toISOString() };
  let away: NodeJS.Timeout | undefined;
  const watchers = new Set<(presence: AgentPresence) => void>();
  // A handoff keeps the agent present at least until this time.
  let heldUntil = 0;
  // The last listener said it gave up, which only a new one takes back.
  let resting = false;
  const setListening = (listening: boolean): void => {
    const rested = resting && !listening;
    if (presence.listening === listening && (presence.rested ?? false) === rested) return;
    presence = { listening, since: new Date().toISOString(), ...(rested ? { rested } : {}) };
    for (const watcher of [...watchers]) watcher(presence);
  };
  /** Holds the agent present until the returned release is called, once. */
  const attend = (): (() => void) => {
    agents += 1;
    resting = false;
    clearTimeout(away);
    setListening(true);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      agents -= 1;
      if (agents > 0) return;
      clearTimeout(away);
      away = setTimeout(
        () => {
          if (agents === 0) setListening(false);
        },
        Math.max(graceMs, heldUntil - Date.now()),
      );
      // The grace timer alone must not keep the process alive once the review ends.
      away.unref();
    };
  };
  const rest = (): void => {
    resting = true;
    heldUntil = 0;
    clearTimeout(away);
    // Its own stream is still open for a moment; it is leaving all the same.
    setListening(false);
  };
  // Threads an agent has been handed and not answered. Like presence, only pages hear of them.
  const picked = new Set<CommentId>();
  const pickWatchers = new Set<(ids: readonly CommentId[]) => void>();
  const tellPicked = (): void => {
    for (const watcher of [...pickWatchers]) watcher([...picked]);
  };
  const unpick = (id: CommentId): void => {
    if (picked.delete(id)) tellPicked();
  };
  const handoff = (): void => {
    heldUntil = Date.now() + handoffMs;
    attend()();
  };

  const waitForEvents = (since: number, timeoutMs: number, signal: AbortSignal) =>
    new Promise<{ readonly seq: number; readonly events: readonly ServerEvent[] }>((resolve) => {
      const news = () => events.filter((e) => e.seq > since);
      const reply = () => resolve({ seq: events.length, events: news() });
      // A read that returns at once is not waiting, so only a poll that waits counts as listening.
      if (news().length > 0 || timeoutMs === 0 || signal.aborted) return reply();
      const leave = attend();
      const answer = () => {
        leave();
        reply();
      };
      const wake = () => {
        if (news().length === 0 && !signal.aborted) return;
        clearTimeout(timer);
        waiters.delete(wake);
        signal.removeEventListener("abort", wake);
        answer();
      };
      const timer = setTimeout(() => {
        waiters.delete(wake);
        signal.removeEventListener("abort", wake);
        answer();
      }, timeoutMs);
      waiters.add(wake);
      signal.addEventListener("abort", wake);
    });

  // The finish under way, and how the last one stood; pages hear of it, the event log does not.
  let finishing = false;
  let finished: FinishStatus | null = null;
  const finishWatchers = new Set<(status: FinishStatus) => void>();
  const tellFinish = (status: FinishStatus): void => {
    finished = status;
    activeAt = Date.now();
    for (const watcher of [...finishWatchers]) watcher(status);
  };

  let ending = false;
  let swapping = false;
  const open = (): void => {
    if (ending) throw new HttpError(409, "this review is already ending");
    if (swapping) throw new HttpError(409, "the session is switching plan versions; try again");
  };
  /** The exclusions as stored, or null when nothing is excluded. */
  const excludedOf = (): Excluded | null =>
    view.excludedComments.size + view.excludedConcerns.size === 0
      ? null
      : { comments: [...view.excludedComments], concerns: [...view.excludedConcerns] };
  // Writes are chained so two rapid edits never race on the same file.
  let writes: Promise<void> = Promise.resolve();
  const saveDraft = (): Promise<void> => {
    const { state } = view.loaded;
    const file = view.draftFile;
    const concerns = [...view.decisions.values()];
    const resolved = [...view.resolved];
    const excluded = excludedOf();
    const earlierReplies = earlierOf(view);
    const dismissedOffers = [...view.dismissedOffers];
    const snapshot = JSON.stringify(
      {
        schema: "follow-me/review-draft@1",
        planVersion: state.version,
        comments: [...view.comments.values()],
        ...(concerns.length === 0 ? {} : { concerns }),
        ...(resolved.length === 0 ? {} : { resolved }),
        ...(excluded === null ? {} : { excluded }),
        ...(earlierReplies.length === 0 ? {} : { earlierReplies }),
        ...carriedRefs(view),
        ...(dismissedOffers.length === 0 ? {} : { dismissedOffers }),
      },
      null,
      2,
    );
    const dir = view.loaded.reviewsDir;
    writes = writes.then(async () => {
      refuseStateLinks(dir);
      await mkdir(dir, { recursive: true });
      await writeAtomic(file, `${snapshot}\n`);
    });
    return writes;
  };

  const messageWatchers = new Set<(messages: Messages) => void>();
  const tellMessages = (): void => {
    activeAt = Date.now();
    for (const watcher of [...messageWatchers]) watcher(messagesNow());
  };
  /** The planned commits, each with the message the plan has, which edits are held against. */
  const planned = (): MessageCommit[] => {
    const commits: readonly DraftCommit[] = draftNow()?.commits ?? view.loaded.state.commits;
    const paths = new Map<UnitId, string>(view.loaded.state.units.map((u) => [u.id, u.path]));
    for (const file of draftNow()?.files ?? []) {
      for (const unit of file.units) paths.set(unit.id, file.path);
    }
    // A draft's extra commit, for lines in none yet, has no message of its own to change.
    return commits.slice(0, view.loaded.state.commits.length).map(({ message, refs }) => ({
      message,
      units: refs.flatMap((ref) =>
        ref.select.kind === "lines"
          ? ref.select.changes.map((n) => `${ref.unit}:${n}`)
          : [ref.unit],
      ),
      files: [...new Set(refs.flatMap((ref) => paths.get(ref.unit) ?? []))],
    }));
  };
  const book = messageBook(registration.dir, loaded.state.version, planned(), tellMessages);
  /** The messages as Commit would write them, against the trailers of the commits they replace. */
  const messagesNow = (): Messages => {
    const said = planned();
    const messages = book.view(said);
    const written = reworded(said, messages.edits).map((c) => c.message);
    return { ...messages, lost: listedLost(lostTrailers(view.loaded.originals ?? [], written)) };
  };
  /** Refused on someone else's branch, where there is nothing of the reader's to reword. */
  const ownBranch = (): void => {
    open();
    if (view.registration.mode !== "split") {
      throw new HttpError(409, "only a review of your own branch has messages to change");
    }
    if (finishing) throw new HttpError(409, "the draft is being committed; try again shortly");
  };

  /** The plan as the page shows it now: the draft's units and commits over the plan's. */
  const shown = () => {
    const draft = draftNow();
    const units = shownUnits(
      new Map(view.loaded.state.units.map((u): [UnitId, Unit] => [u.id, u])),
      draft?.files ?? [],
    );
    const drafted = new Map(
      (draft?.files ?? []).flatMap((f) =>
        f.units.map((u): [UnitId, readonly RowId[]] => [u.id, u.rows]),
      ),
    );
    const idsOf = (unit: UnitId) => drafted.get(unit) ?? view.loaded.rows?.get(unit);
    const said: readonly DraftCommit[] = draft?.commits ?? view.loaded.state.commits;
    const commits = reworded(said, book.view(planned()).edits);
    return { draft, units, idsOf, commits };
  };

  /**
   * Where the comments whose lines a draft moved are now, by id: those said on this version, and
   * those carried into it.
   */
  const places = (): Record<string, CommentPlace> => {
    const now = shown();
    if (now.draft === null) return {};
    const plan = view.loaded.rows ?? new Map();
    const carried = (view.earlier ?? []).flatMap(({ comment, unit, offsets }) =>
      unit === null || offsets === null
        ? []
        : [{ id: comment.id, anchor: onRows(comment, unit, offsets), context: comment.context }],
    );
    return Object.fromEntries(
      [...view.comments.values(), ...carried].flatMap((c): [string, CommentPlace][] => {
        const place = placeAnchor(c, plan, now);
        return place === null ? [] : [[c.id, place]];
      }),
    );
  };

  /** A comment's anchor as it sits on a hunk of this version. */
  const onRows = (comment: Comment, unit: UnitId, offsets: readonly number[]): Anchor => {
    const commit = "commit" in comment.anchor ? comment.anchor.commit : 0;
    return { kind: "hunk", unit, commit, changes: [], offsets };
  };

  /**
   * What is carried into the next plan, placed by the names its rows had where they were shown.
   * Line numbers and hunk ids say less: a new plan has its own, and lines that read the same are
   * told apart by their names alone.
   */
  const followed = (earlier: Earlier, was: ReturnType<typeof shown>, next: Loaded): Earlier => {
    const units = new Map(next.state.units.map((u): [UnitId, Unit] => [u.id, u]));
    const there = { units, idsOf: (u: UnitId) => next.rows?.get(u), commits: next.state.commits };
    const sources = new Map(
      [
        ...(view.earlier ?? []).map((c) => ({ ...c, id: c.comment.id })),
        ...[...view.comments.values()].map((c) => ({
          id: c.id,
          unit: c.anchor.kind === "hunk" ? c.anchor.unit : null,
          offsets: c.anchor.kind === "hunk" ? (c.anchor.offsets ?? null) : null,
          since: null,
          comment: c,
        })),
      ].map((source) => [source.id, source]),
    );
    const comments = earlier.comments.map((carried) => {
      const source = sources.get(carried.comment.id);
      const unit = source?.unit ?? null;
      const offsets = source?.offsets ?? null;
      if (source === undefined || unit === null || offsets === null) return carried;
      const ids = offsets.flatMap((o) => was.idsOf(unit)?.[o] ?? []);
      if (ids.length !== offsets.length || ids.length === 0) return carried;
      const anchor = { ...onRows(carried.comment, unit, offsets), rows: ids, near: [] };
      const { context } = carried.comment;
      const place = placeAnchor({ anchor, context }, new Map(), there);
      if (place === null) return carried;
      const hunk = units.get(place.unit);
      const first = place.offsets[0];
      const newLine =
        hunk?.kind === "hunk" && first !== undefined ? tipLineAt(hunk, units, first) : null;
      const since = source.since ?? (place.changed ? view.loaded.state.version : null);
      const { changed } = place;
      return { ...carried, unit: place.unit, offsets: place.offsets, changed, newLine, since };
    });
    return { ...earlier, comments };
  };

  /** A comment on a draft hunk keeps its rows' ids even when its sender gave none. */
  const named = (comment: Comment): Comment => {
    const { anchor } = comment;
    if (anchor.kind !== "hunk" || anchor.rows !== undefined) return comment;
    const ids = idsOfUnit(shown().units.get(anchor.unit));
    if (ids === undefined) return comment;
    const rows = anchor.offsets === undefined ? { rows: ids } : rowsAround(ids, anchor.offsets);
    return { ...comment, anchor: { ...anchor, ...rows } };
  };

  /** Refs with the row ids of the lines they name, as those are shown now. */
  const tracked = <T extends { readonly refs?: readonly CodeRef[] }>(said: T): T => {
    if (said.refs === undefined) return said;
    const now = shown();
    const hunks = [...now.units.values()].flatMap((u) => (u.kind === "hunk" ? [u] : []));
    const refs = said.refs.map((ref) => {
      const { lines, path } = ref;
      if (lines === null) return ref;
      const rows = hunks
        .filter((hunk) => hunk.path === path)
        .flatMap((hunk) =>
          hunk.body.flatMap((line, i): [number, RowId][] => {
            const at = tipLineAt(hunk, now.units, i);
            const id = now.idsOf(hunk.id)?.[i];
            const named = line.op !== "-" && at !== null && id !== undefined;
            return named && at >= lines.start && at <= lines.end ? [[at, id]] : [];
          }),
        )
        .sort(([a], [b]) => a - b)
        .map(([, id]) => id);
      // Lines the page does not hold are left to their numbers and quote.
      return rows.length === lines.end - lines.start + 1 ? { ...ref, rows } : ref;
    });
    return { ...said, refs };
  };

  const accept = (parsed: Comment | string): Comment => {
    if (typeof parsed === "string") throw new HttpError(400, `malformed comment: ${parsed}`);
    if (!COMMENT_ID.test(parsed.id)) throw new HttpError(400, "malformed comment: bad id");
    const { anchor } = parsed;
    const now = shown();
    // A draft may add a commit, for lines that are in none yet.
    if (anchor.kind !== "plan" && anchor.commit >= now.commits.length) {
      throw new HttpError(400, "anchor commit out of range");
    }
    // Rows say where the lines are even when a save has since replaced the unit they were in.
    const known = anchor.kind !== "hunk" || now.units.has(anchor.unit);
    if (!known && !(now.draft !== null && anchor.kind === "hunk" && anchor.rows !== undefined)) {
      throw new HttpError(400, "anchor names an unknown unit");
    }
    if (known && anchor.kind === "hunk" && anchor.offsets !== undefined) {
      const unit = now.units.get(anchor.unit);
      const rows = unit?.kind === "hunk" ? unit.body.length : undefined;
      if (rows === undefined) throw new HttpError(400, "anchor.offsets names a unit without rows");
      if (anchor.offsets.some((o) => o >= rows)) {
        throw new HttpError(400, `anchor.offsets is out of range, the unit has ${rows} rows`);
      }
    }
    return parsed;
  };

  const review = (): Review => {
    const concerns = [...view.decisions.values()];
    const resolved = [...view.resolved];
    const excluded = excludedOf();
    const earlierReplies = earlierOf(view);
    const dismissedOffers = [...view.dismissedOffers];
    return {
      schema: "follow-me/review@1",
      mode: view.loaded.state.mode,
      planVersion: view.loaded.state.version,
      planHash: view.loaded.state.planHash,
      endedAt: new Date().toISOString(),
      comments: [...view.comments.values()],
      ...(concerns.length === 0 ? {} : { concerns }),
      ...(resolved.length === 0 ? {} : { resolved }),
      ...(excluded === null ? {} : { excluded }),
      ...(earlierReplies.length === 0 ? {} : { earlierReplies }),
      ...carriedRefs(view),
      ...(dismissedOffers.length === 0 ? {} : { dismissedOffers }),
    };
  };

  const reportOptions = async () => {
    const comments = sessionOf(view);
    const { repo, state } = view.loaded;
    const coverage = await coverageAt(repo, view.registration.dir, state.anchor.tip);
    return {
      branch: state.anchor.branch,
      responses: [],
      ...(comments === null ? {} : { earlier: { comments, concerns: view.earlierConcerns } }),
      ...(coverage === null ? {} : { coverage }),
    };
  };
  /** A review with its comments where their lines are now, for what is told about it. */
  const placed = (finished: Review): Review => {
    const at = places();
    return {
      ...finished,
      comments: finished.comments.map((c) => {
        const place = at[c.id];
        if (place === undefined) return c;
        const { changed: _changed, ...to } = place;
        return { ...c, anchor: { kind: "hunk" as const, ...to } };
      }),
    };
  };
  const report = async (finished: Review): Promise<string> => {
    const now = shown();
    return renderReport(placed(finished), now.commits, now.units, await reportOptions());
  };

  /** Writes reviews/vN.json and its report once, and removes the autosave. */
  const writeReview = async (finished: Review): Promise<string> => {
    await writes;
    refuseStateLinks(view.loaded.reviewsDir);
    await mkdir(view.loaded.reviewsDir, { recursive: true });
    await writeAtomic(view.reviewFile, `${JSON.stringify(finished, null, 2)}\n`);
    await writeAtomic(view.reviewFile.replace(/\.json$/, ".md"), await report(finished));
    await rm(view.draftFile, { force: true });
    return view.reviewFile;
  };

  /** coverage.json as the agent last wrote it, or a 404 before its first run. */
  const coverageFile = () => {
    let coverage: ReturnType<typeof readCoverageIn>;
    try {
      coverage = readCoverageIn(view.registration.dir);
    } catch (error) {
      if (error instanceof SessionFileError) throw new HttpError(500, error.message);
      throw error;
    }
    if (coverage === null) {
      throw new HttpError(404, "no coverage yet; the agent records it with follow-me coverage");
    }
    return coverage;
  };

  /** What became of the open version's checks, as the CLI last recorded them. */
  const checksOf = (): CheckResult | null => {
    let checks: ReturnType<typeof readChecksIn>;
    try {
      checks = readChecksIn(view.registration.dir, view.loaded.state.version);
    } catch (error) {
      // A damaged record must not take the page down with it.
      if (error instanceof SessionFileError) return null;
      throw error;
    }
    if (checks?.state !== "done" || checks.hash !== view.loaded.state.planHash) return null;
    const { issues, blocked, failure } = checks;
    return { issues, blocked, failure };
  };

  const hasWork = (): boolean =>
    view.comments.size > 0 ||
    view.decisions.size > 0 ||
    view.earlierReplies.size > 0 ||
    view.dismissedOffers.size > 0;

  return {
    id,
    done,
    openedAt,
    get registration() {
      return view.registration;
    },
    summary: (): HostedSummary => ({
      id,
      url: sessionPath(id),
      repo: view.loaded.repo,
      branch: view.loaded.state.anchor.branch,
      mode: view.loaded.state.mode,
      version: view.loaded.state.version,
      comments: view.comments.size,
      openedAt: new Date(openedAt).toISOString(),
    }),
    snapshot: () => ({
      ...view.loaded.state,
      rows: Object.fromEntries(view.loaded.rows ?? []),
      comments: [...view.comments.values()],
      concerns: [...view.decisions.values()],
      resolved: [...view.resolved],
      excluded: { comments: [...view.excludedComments], concerns: [...view.excludedConcerns] },
      dismissedOffers: [...view.dismissedOffers],
      seq: events.length,
      previous: previousOf(view),
      carried: carriedOf(view),
      checks: checksOf(),
      agent: presence,
      pickedUp: [...picked],
      messages: messagesNow(),
    }),
    agent: (): AgentPresence => presence,
    messages: messagesNow,
    /** Calls `watcher` with the messages now and on every change, until the returned stop. */
    watchMessages: (watcher: (messages: Messages) => void): (() => void) => {
      messageWatchers.add(watcher);
      watcher(messagesNow());
      return () => messageWatchers.delete(watcher);
    },
    editMessage: (raw: unknown): Messages => {
      ownBranch();
      book.edit(planned(), raw);
      return messagesNow();
    },
    /** The reader asks the agent to try something: today, three versions of one message. */
    ask: (raw: unknown): RequestId => {
      ownBranch();
      const body = isRecord(raw) ? raw : {};
      if (body["kind"] !== "rewrite") throw new HttpError(400, 'expected { kind: "rewrite" }');
      const { request, fresh } = book.ask(planned(), body["commit"], body["version"]);
      if (fresh) emit({ type: "request", request });
      return request.id;
    },
    dropRequest: (id: string): void => {
      ownBranch();
      book.drop(id);
    },
    suggest: (id: string, raw: unknown) => {
      ownBranch();
      return book.suggest(id, raw);
    },
    /** What Commit writes: the kept message of each commit that has one, by its place. */
    keptMessages: (): { rev: number; messages: ReadonlyMap<number, string> } => ({
      rev: book.rev(),
      messages: new Map(
        messagesNow().edits.flatMap((e) => (e.commit === null ? [] : [[e.commit, e.now] as const])),
      ),
    }),
    finishing: (): boolean => finishing,
    finishStatus: (): FinishStatus | null => finished,
    /** Calls `watcher` with how the finish stands and on every change, until the returned stop. */
    watchFinish: (watcher: (status: FinishStatus) => void): (() => void) => {
      finishWatchers.add(watcher);
      if (finished !== null) watcher(finished);
      return () => finishWatchers.delete(watcher);
    },
    /** Runs one finish in the background, telling the pages each step and how it ended. */
    startFinish: (work: (say: (step: string) => void) => Promise<FinishStatus>): void => {
      open();
      if (view.registration.mode !== "split") {
        throw new HttpError(409, "only a review of your own branch can be committed");
      }
      if (finishing) throw new HttpError(409, "the draft is already being committed");
      finishing = true;
      tellFinish({ state: "working", step: "Reading the working tree" });
      const ended = (status: FinishStatus): void => {
        finishing = false;
        tellFinish(status);
      };
      void work((step) => tellFinish({ state: "working", step })).then(ended, (error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        if (!(error instanceof FinishRefusedError)) console.error("finish:", error);
        const split = error instanceof FinishRefusedError && error.split;
        ended({ state: "failed", reason, ...(split ? { split: true } : {}) });
      });
    },
    /** What the session index shows beside the summary. */
    activity: () => {
      const said = [...view.comments.values(), ...(view.earlier ?? []).map((c) => c.comment)];
      return {
        activeAt,
        open: said.filter((c) => !view.resolved.has(c.id)).length,
        listening: presence.listening,
      };
    },
    /** Calls `watcher` with the presence now and on every change, until the returned stop. */
    watchAgent: (watcher: (presence: AgentPresence) => void): (() => void) => {
      watchers.add(watcher);
      watcher(presence);
      return () => watchers.delete(watcher);
    },
    attend,
    handoff,
    rest,
    /** Calls `watcher` with the picked up threads now and on every change, until the stop. */
    watchPickup: (watcher: (ids: readonly CommentId[]) => void): (() => void) => {
      pickWatchers.add(watcher);
      watcher([...picked]);
      return () => pickWatchers.delete(watcher);
    },
    /** Marks threads as handed to an agent. One the agent spoke last on is already answered. */
    pickUp: (raw: unknown): { readonly pickedUp: readonly CommentId[] } => {
      const ids = isRecord(raw) ? raw["ids"] : undefined;
      if (!Array.isArray(ids)) throw new HttpError(400, "expected { ids }");
      const before = picked.size;
      for (const id of ids) {
        const said = typeof id === "string" ? findSaid(view, id) : undefined;
        if (said === undefined || (said.replies ?? []).at(-1)?.author === "agent") continue;
        picked.add(said.id);
      }
      if (picked.size !== before) tellPicked();
      book.pickUp(ids);
      return { pickedUp: [...picked] };
    },
    /** Events after `since`, now and as they happen, until unfollowed or the review ends. */
    latest: () => events.length,
    follow: (since: number, send: (event: ServerEvent) => void, stop: () => void) => {
      if (since > events.length) {
        throw new HttpError(
          409,
          `since ${since} is ahead of this session's log (${events.length})`,
        );
      }
      let last = since;
      const flush = () => {
        for (const event of events.filter((e) => e.seq > last)) {
          send(event);
          last = event.seq;
          if (event.type === "ended") {
            listeners.delete(flush);
            stop();
            return;
          }
        }
      };
      listeners.add(flush);
      flush();
      return () => listeners.delete(flush);
    },
    poll: (since: number, timeoutMs: number, signal: AbortSignal) => {
      if (since > events.length) {
        throw new HttpError(
          409,
          `since ${since} is ahead of this session's log (${events.length})`,
        );
      }
      return waitForEvents(since, timeoutMs, signal);
    },
    report: () => report(review()),
    /**
     * The agent's last test run, read from disk so a restarted server serves it too, with the
     * covered files whose content changed since its tip. A new plan for the same tip stales nothing.
     */
    coverage: async (): Promise<CoverageJson & { readonly stale: readonly string[] }> => {
      const coverage = coverageFile();
      const stale = await staleFiles(view.loaded.repo, coverage, view.loaded.state.anchor.tip);
      return { ...serializeCoverage(coverage), stale };
    },
    /** The CLI finished the open version's checks; the page hears what they found. */
    checksDone: (): CheckResult => {
      open();
      const result = checksOf();
      if (result === null) throw new HttpError(404, "no finished checks for the open version");
      emit({ type: "checks", version: view.loaded.state.version, ...result });
      return result;
    },
    /** The agent wrote coverage.json; the page hears it as one event and reloads its marks. */
    coverageTaken: (): { readonly tip: string; readonly takenAt: string } => {
      open();
      const { tip, takenAt } = coverageFile();
      emit({ type: "coverage", tip, takenAt });
      return { tip, takenAt };
    },
    /** The page reads a definition the plan shows from its hunk, so only others carry a preview. */
    define: async (name: string, from: string | null): Promise<readonly Candidate[]> => {
      const found = await view.definitions.lookup(
        name,
        from !== null && isRepoPath(from) ? from : null,
      );
      return found.map((c) => (c.unit === null ? c : { ...c, preview: [] }));
    },
    reportItems: async () => {
      const now = shown();
      return reportItems(placed(review()), now.commits, now.units, await reportOptions());
    },
    places,
    /** Whether a comment was made on lines that are no longer as it saw them. */
    stale: (id: CommentId): boolean => places()[id] !== undefined,
    add: async (raw: unknown): Promise<CommentId> => {
      open();
      if (!isRecord(raw)) throw new HttpError(400, "malformed comment");
      const commentId = mintCommentId(
        new Set([...view.comments.keys(), ...(view.earlier ?? []).map((c) => c.comment.id)]),
      );
      const comment = tracked(
        named(
          withReplies(
            accept(parseComment({ ...raw, id: commentId, createdAt: new Date().toISOString() })),
            undefined,
          ),
        ),
      );
      const problem = comment.offer === undefined ? null : offerProblem(view, comment.offer);
      if (problem !== null) throw new HttpError(400, problem);
      const asked = comment.draw === true ? waitingDrawing(view, comment.anchor) : undefined;
      if (asked !== undefined) return asked.id;
      view.comments.set(commentId, comment);
      emit({ type: "comment", comment });
      await saveDraft();
      return commentId;
    },
    put: async (target: string, raw: unknown): Promise<Comment> => {
      open();
      const parsed = withReplies(accept(parseComment(raw)), undefined);
      if (parsed.id !== target) throw new HttpError(400, "comment id does not match the URL");
      const before = view.comments.get(target);
      if (parsed.offer !== before?.offer) {
        const problem =
          before !== undefined || parsed.offer === undefined
            ? "a comment keeps the offer it accepted"
            : offerProblem(view, parsed.offer);
        if (problem !== null) throw new HttpError(400, problem);
      }
      if (before !== undefined && parsed.draw !== before.draw) {
        throw new HttpError(400, "a comment keeps whether it asks for a drawing");
      }
      // The server stamps an edit of the words; a client's own editedAt is ignored.
      const { editedAt: _claimed, ...words } = parsed;
      const editedAt =
        before !== undefined && before.body !== parsed.body
          ? new Date().toISOString()
          : before?.editedAt;
      const stamped: Comment = editedAt === undefined ? words : { ...words, editedAt };
      // Replies belong to the conversation, not to the page's copy of the comment.
      const comment = withReplies(stamped, view.comments.get(target)?.replies);
      view.comments.set(comment.id, comment);
      emit({ type: "comment-updated", comment });
      await saveDraft();
      return comment;
    },
    remove: async (target: string): Promise<void> => {
      open();
      const gone = view.comments.get(target);
      if (gone === undefined) throw new HttpError(404, "no such comment");
      view.comments.delete(target);
      view.excludedComments.delete(gone.id);
      view.resolved.delete(gone.id);
      unpick(gone.id);
      emit({ type: "comment-deleted", id: gone.id });
      await saveDraft();
    },
    /** Replies under a comment of this version, or of an earlier one, as after a swap. */
    reply: async (target: string, raw: unknown): Promise<ReplyId> => {
      open();
      const comment = view.comments.get(target);
      const owner = findSaid(view, target);
      const earlier = comment === undefined ? owner : undefined;
      if (owner === undefined) throw new HttpError(404, "no such comment");
      const parsed = parseNewReply(raw);
      if (typeof parsed === "string") throw new HttpError(400, `malformed reply: ${parsed}`);
      const taken = new Set(
        [
          ...view.comments.values(),
          ...(previousOf(view)?.comments ?? []),
          ...carriedOf(view).map((c) => c.comment),
        ]
          .flatMap((c) => c.replies ?? [])
          .map((r) => r.id),
      );
      const reply: Reply = tracked({
        id: mintReplyId(taken),
        ...parsed,
        createdAt: new Date().toISOString(),
      });
      if (comment !== undefined) {
        view.comments.set(comment.id, { ...comment, replies: [...(comment.replies ?? []), reply] });
      } else if (earlier !== undefined) {
        const later = view.earlierReplies.get(earlier.id) ?? [];
        view.earlierReplies.set(earlier.id, [...later, reply]);
      }
      if (reply.author === "agent") unpick(owner.id);
      emit({ type: "reply", commentId: owner.id, reply });
      await saveDraft();
      return reply.id;
    },
    decide: async (target: string, raw: unknown): Promise<ConcernDecision> => {
      open();
      if (!isConcernId(target) || !view.concernIds.has(target)) {
        throw new HttpError(404, "no such concern in this plan");
      }
      const parsed = parseNewDecision(target, raw);
      if (typeof parsed === "string") throw new HttpError(400, `malformed decision: ${parsed}`);
      const decision: ConcernDecision = { ...parsed, decidedAt: new Date().toISOString() };
      view.decisions.set(target, decision);
      const { concern: concernId, ...rest } = decision;
      emit({ type: "concern", concernId, ...rest });
      await saveDraft();
      return decision;
    },
    /**
     * Waves an offer of this plan away. It stays dismissed for the rest of the review, across
     * versions; dismissing it again changes nothing, and an accepted offer cannot be dismissed.
     */
    dismissOffer: async (target: string): Promise<readonly OfferId[]> => {
      open();
      if (!isOfferId(target) || !view.offers.has(target)) {
        throw new HttpError(404, "no such offer in this plan");
      }
      const by = acceptedBy(view, target);
      if (by !== undefined)
        throw new HttpError(400, `offer ${target} is already accepted by ${by.id}`);
      if (!view.dismissedOffers.has(target)) {
        view.dismissedOffers.add(target);
        emit({ type: "offer-dismissed", offer: target });
        await saveDraft();
      }
      return [...view.dismissedOffers];
    },
    /** Leaves a comment or an agent concern out of the hand-off, or puts it back. */
    exclude: async (raw: unknown): Promise<Excluded> => {
      open();
      const body = isRecord(raw) ? raw : {};
      const { comment, concern, excluded } = body;
      if (typeof excluded !== "boolean" || (comment === undefined) === (concern === undefined)) {
        throw new HttpError(400, "expected { comment } or { concern }, and { excluded: boolean }");
      }
      if (comment !== undefined) {
        const said = (id: CommentId) =>
          view.comments.has(id) || (view.earlier ?? []).some((c) => c.comment.id === id);
        if (!isCommentId(comment) || !said(comment)) throw new HttpError(404, "no such comment");
        if (excluded) view.excludedComments.add(comment);
        else view.excludedComments.delete(comment);
      } else {
        const carried = view.earlierConcerns.some((c) => c.concern.id === concern);
        if (!isConcernId(concern) || !(view.concernIds.has(concern) || carried)) {
          throw new HttpError(404, "no such concern in this plan");
        }
        if (excluded) view.excludedConcerns.add(concern);
        else view.excludedConcerns.delete(concern);
      }
      await saveDraft();
      return { comments: [...view.excludedComments], concerns: [...view.excludedConcerns] };
    },
    /**
     * The reviewer pressed Submit. Every comment already reached the agent, so this only tells it
     * the reviewer is done; `released` stays for pages that still read it.
     */
    submit: (): { released: number } => {
      open();
      emit({ type: "submitted" });
      return { released: 0 };
    },
    /** Marks a thread of this review resolved or open again, on this version or an earlier one. */
    resolve: async (raw: unknown): Promise<readonly CommentId[]> => {
      open();
      const body = isRecord(raw) ? raw : {};
      const target = body["comment"];
      if (!isCommentId(target) || typeof body["resolved"] !== "boolean") {
        throw new HttpError(
          400,
          "expected { comment: <id of a comment of this review>, resolved }",
        );
      }
      const asked = findSaid(view, target);
      if (asked === undefined) throw new HttpError(404, "no such comment");
      // Resolving what is already resolved changes nothing, so it wakes no agent.
      if (view.resolved.has(asked.id) === body["resolved"]) return [...view.resolved];
      if (body["resolved"]) view.resolved.add(asked.id);
      else view.resolved.delete(asked.id);
      emit({ type: "resolved", commentId: asked.id, resolved: body["resolved"] });
      await saveDraft();
      return [...view.resolved];
    },
    /**
     * Moves the session to a newer frozen plan under the same id and URL. The new version loads
     * first, so a plan that no longer fits leaves the old one untouched; then the old version's
     * review is finalized if anything was said, and the comment set starts fresh. Everything
     * said so far is carried onto the new diff and saved with the new draft at once, so a restart
     * keeps it; decisions, resolutions and exclusions go on applying to what they named.
     */
    swap: async (version: PlanVersion, hash: string, pages?: readonly number[]): Promise<void> => {
      open();
      const { state } = view.loaded;
      if (version === state.version) {
        if (hash === state.planHash) return;
        throw new HttpError(409, `plan v${version} is already open with another hash`);
      }
      if (version < state.version) {
        throw new HttpError(409, `plan v${version} is older than the open v${state.version}`);
      }
      swapping = true;
      try {
        await writes;
        const next = await load(
          { ...view.registration, version, hash, lockToken: null },
          view.loaded.release,
        );
        // Only now that the next plan stands is anything moved, so a failed swap changes nothing.
        // The next plan holds what the draft did, so each comment goes to it from where its
        // lines are now, not from where it was first made.
        const at = places();
        for (const [id, { changed: _changed, ...to }] of Object.entries(at)) {
          const comment = view.comments.get(id);
          if (comment === undefined) continue;
          view.comments.set(id, { ...comment, anchor: { kind: "hunk", ...to } });
        }
        const was = shown();
        const said = planned();
        const earlier = followed(continued(view, next, was.units), was, next);
        if (hasWork()) await writeReview(review());
        else {
          refuseStateLinks(view.draftFile);
          await rm(view.draftFile, { force: true });
        }
        const nextIds = new Set<string>(
          next.state.commits.flatMap((c) => (c.concerns ?? []).map((k) => k.id)),
        );
        const stillNamed = (id: string) =>
          nextIds.has(id) || earlier.concerns.some((c) => c.concern.id === id);
        const draft = await loadDraft(next.reviewsDir, version);
        view = viewOf(
          { ...view.registration, version, hash },
          next,
          {
            ...draft,
            concerns: [...view.decisions.values()].filter((d) => nextIds.has(d.concern)),
            resolved: [...view.resolved],
            excluded: {
              comments: [...view.excludedComments],
              concerns: [...view.excludedConcerns].filter(stillNamed),
            },
            dismissedOffers: [...view.dismissedOffers],
          },
          earlier,
        );
        // The draft was of the old plan, so it goes before anything is read against the new one.
        draftMoved(version);
        book.move(version, said, planned(), pages);
        const carrying =
          earlier.comments.length +
          earlier.concerns.length +
          view.decisions.size +
          view.resolved.size +
          view.excludedComments.size +
          view.excludedConcerns.size +
          view.dismissedOffers.size;
        if (carrying > 0) await saveDraft();
        emit({ type: "version", version, hash, carried: carriedOf(view) });
      } finally {
        swapping = false;
      }
    },
    /** Writes reviews/vN.json and vN.md exactly once and releases the session's lock. */
    end: async (): Promise<{ review: Review; file: string; report: FinishedReport }> => {
      open();
      if (finishing) throw new HttpError(409, "the draft is being committed; try again shortly");
      ending = true;
      const finished = review();
      const file = await writeReview(finished);
      const now = shown();
      const handedOver = {
        items: reportItems(placed(finished), now.commits, now.units, await reportOptions()),
        markdown: await report(finished),
      };
      view.loaded.release();
      emit({ type: "ended", review: file });
      return { review: finished, file, report: handedOver };
    },
    finish: (finished: Review | null) => {
      clearTimeout(away);
      finish(finished);
    },
    abandon: () => {
      clearTimeout(away);
      view.loaded.release();
      finish(null);
    },
  };
}

/**
 * What the session carries from the open view into the next version: what it carried already and
 * what was said on this version, and the kept concerns the next plan lost, all on the next diff.
 */
function continued(view: View, next: Loaded, oldUnits: ReadonlyMap<UnitId, Unit>): Earlier {
  const { state } = view.loaded;
  const newUnits = new Map(next.state.units.map((u): [UnitId, Unit] => [u.id, u]));
  const comments = carrySession(
    sessionOf(view) ?? [],
    [...view.comments.values()],
    state.version,
    oldUnits,
    newUnits,
  );
  const kept = state.commits.flatMap((commit, k) =>
    (commit.concerns ?? []).flatMap((concern) => {
      const decision = view.decisions.get(concern.id);
      return decision?.decision === "kept" ? [{ concern, commit: k, decision }] : [];
    }),
  );
  const inNext = new Set(next.state.commits.flatMap((c) => (c.concerns ?? []).map((k) => k.id)));
  const concerns = carryConcerns(
    view.earlierConcerns,
    kept,
    inNext,
    state.version,
    oldUnits,
    newUnits,
  );
  return { comments, concerns };
}

type HostedSession = ReturnType<typeof hostSession>;

/** What an ended session's hand-off page still reads, kept until the server stops. */
type FinishedReport = { readonly items: readonly ReportItem[]; readonly markdown: string };

function sameRegistration(a: Registration, b: Registration): boolean {
  return a.dir === b.dir && a.mode === b.mode && a.version === b.version && a.hash === b.hash;
}

/**
 * Starts the server that hosts every review of this user. Sessions live in a registry keyed by
 * SessionId; each one is served at /s/<id>/ with its API under /s/<id>/api/. The server stops
 * itself once it has had no session for idleMs.
 */
export function startServer(opts: HostOptions): Promise<Host> {
  const uiDir = opts.uiDir ?? UI_DIR;
  const registry = new Map<SessionId, HostedSession>();
  const drafts = liveDrafts(opts.draftJobMs === undefined ? {} : { jobMs: opts.draftJobMs });
  const pending = new Map<SessionId, Promise<HostedSession>>();
  const reports = new Map<SessionId, FinishedReport>();
  let boundPort = 0;
  let idleTimer: NodeJS.Timeout | undefined;
  let stopped = false;
  let markClosed: () => void = () => {};
  const closed = new Promise<void>((resolve) => {
    markClosed = resolve;
  });

  const server: Server = createServer((req, res) => {
    route(req, res).catch((error: unknown) => {
      if (error instanceof HttpError || error instanceof MessageRefusedError) {
        return sendJson(res, error.status, { error: error.message });
      }
      if (error instanceof RegistrationError) return sendJson(res, 409, { error: error.message });
      console.error(error);
      sendJson(res, 500, { error: "internal error" });
    });
  });
  // Node closes an idle connection after five seconds, which a client that was busy or asleep can
  // meet with its next request and lose it.
  server.keepAliveTimeout = KEEP_ALIVE_MS;

  const close = (): Promise<void> => {
    if (!stopped) {
      stopped = true;
      clearTimeout(idleTimer);
      for (const session of registry.values()) session.abandon();
      registry.clear();
      void drafts.close();
      server.close(() => markClosed());
      server.closeAllConnections();
    }
    return closed;
  };

  const settle = (): void => {
    clearTimeout(idleTimer);
    if (stopped || registry.size > 0 || pending.size > 0 || waiting.size > 0) return;
    idleTimer = setTimeout(() => void close(), opts.idleMs);
  };

  const sessions = (): HostedSummary[] => [...registry.values()].map((s) => s.summary());

  /** Sessions of the server before this one that are not loaded yet, and those that would not. */
  const waiting = new Map<SessionId, Registration>(
    (opts.restore ?? []).map((r) => [sessionIdOf(r.dir), r]),
  );
  const failed = new Map<SessionId, { registration: Registration; reason: string }>();
  let allRestored: () => void = () => {};
  const restored = new Promise<void>((resolve) => {
    allRestored = resolve;
  });
  if (waiting.size === 0) allRestored();

  const keep = (): void => {
    if (stopped) return;
    const open = [...registry.values()].map((s) => s.registration);
    const unopened = [...waiting.values(), ...[...failed.values()].map((f) => f.registration)];
    opts.keep?.([...open, ...unopened].map((r) => ({ ...r, lockToken: null })));
  };

  const restore = (): void => {
    const all = [...waiting].map(async ([id, registration]) => {
      try {
        await register(registration, true);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        console.error(`could not restore ${registration.dir}: ${reason}`);
        // A folder that is gone has no review to come back to.
        if (existsSync(registration.dir)) failed.set(id, { registration, reason });
      } finally {
        waiting.delete(id);
      }
    });
    void Promise.all(all).then(() => {
      keep();
      allRestored();
      settle();
    });
  };

  /**
   * Hosts a session. `restoring` is the restore of the server before this one, which moves the
   * review on to a newer plan itself and so must not wait for the restores to be over.
   */
  const register = async (registration: Registration, restoring = false): Promise<Registered> => {
    if (stopped) throw new RegistrationError("the server is stopping");
    const id = sessionIdOf(registration.dir);
    // Its restore may be on the way, or about to fail for the lock the caller is handing over.
    if (!restoring && waiting.has(id)) await restored;
    const existing = registry.get(id) ?? (await pending.get(id));
    if (existing) {
      if (!sameRegistration(existing.registration, registration)) {
        const { mode, version } = existing.registration;
        throw new RegistrationError(
          `this session is already open as a ${mode === "walk" ? "walk" : "review"} of plan v${version}; end it first`,
        );
      }
      return { summary: existing.summary(), done: existing.done };
    }
    clearTimeout(idleTimer);
    const open = async (asked: Registration) => {
      const loaded = await opts.load(asked, null);
      const session = hostSession(
        id,
        // The loader may show a newer plan than asked for, after a finish that was cut off.
        { ...asked, version: loaded.state.version, hash: loaded.state.planHash },
        loaded,
        await loadDraft(loaded.reviewsDir, loaded.state.version),
        opts.load,
        opts.agentGraceMs ?? AGENT_GRACE_MS,
        opts.handoffMs ?? HANDOFF_MS,
        () => drafts.view(id),
        (version) => drafts.move(id, version),
      );
      return { session, newer: loaded.newer };
    };
    // A review the last server showed and could not open again, as when the CLI that asks holds
    // its lock: it is opened under that lock first, so that what was decided on it goes along.
    const left = failed.get(id)?.registration;
    const older =
      left !== undefined && left.mode === registration.mode && left.version < registration.version
        ? { ...left, lockToken: registration.lockToken }
        : null;
    const loading = (async () => {
      const { session, newer } =
        older === null
          ? await open(registration)
          : await open(older).catch(() => open(registration));
      // As any swap takes it. One that fails changes nothing, and that plan stays on the page.
      const to = older === null ? (restoring ? newer : null) : registration;
      if (to && to.version > session.registration.version) {
        await session.swap(to.version, to.hash).catch((error: unknown) => {
          console.error(`could not show plan v${to.version}: ${String(error)}`);
        });
      }
      return session;
    })();
    pending.set(id, loading);
    try {
      const session = await loading;
      reports.delete(id);
      registry.set(id, session);
      failed.delete(id);
      keep();
      return { summary: session.summary(), done: session.done };
    } finally {
      pending.delete(id);
      settle();
    }
  };

  const hosted = (raw: string): HostedSession => {
    const session = isSessionId(raw) ? registry.get(raw) : undefined;
    if (!session) throw new HttpError(404, "no such session; it ended or never existed");
    return session;
  };

  /** How a finish of this session says where it is and moves its page. */
  const finishSteps = (session: HostedSession, say: (step: string) => void) => ({
    say,
    show: async (next: PlanVersion, hash: string, pages?: readonly number[]): Promise<void> => {
      await session.swap(next, hash, pages);
      keep();
    },
  });

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = req.headers.host ?? "";
    // Blocks DNS rebinding and cross-site writes: only our own origin may talk to the API.
    if (host !== `127.0.0.1:${boundPort}` && host !== `localhost:${boundPort}`) {
      throw new HttpError(403, "unexpected host");
    }
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://${host}`) throw new HttpError(403, "bad origin");

    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;

    const asset = method === "GET" ? STATIC_FILE.exec(path) : null;
    if (asset !== null) {
      const [, name = "", ext = ""] = asset;
      const bytes = await readUi(uiDir, name);
      if (bytes === null) throw new HttpError(404, "not found");
      // Vite hashes every name under assets/, so those never change under the same URL.
      const cache = name.startsWith("assets/") ? "max-age=31536000, immutable" : "no-store";
      res.writeHead(200, {
        "content-type": STATIC_TYPES.get(ext) ?? "text/plain",
        "cache-control": cache,
      });
      res.end(bytes);
      return;
    }

    if (method === "GET" && path === "/") {
      const rows = [...registry.values()].map((h) => ({
        summary: h.summary(),
        openedAt: h.openedAt,
        ...h.activity(),
      }));
      return sendHtml(res, 200, await indexPage(rows, Date.now(), uiDir));
    }
    if (method === "GET" && path === "/api/health") {
      return sendJson(res, 200, { app: HEALTH_APP, pid: process.pid, version: opts.version });
    }
    if (method === "GET" && path === "/api/sessions") {
      await restored;
      return sendJson(res, 200, sessions());
    }
    if (method === "POST" && path === "/api/sessions") {
      const registration = parseRegistration(await readJson(req));
      if (!registration) throw new HttpError(400, "malformed registration");
      const before = registry.has(sessionIdOf(registration.dir));
      const { summary } = await register(registration);
      return sendJson(res, before ? 200 : 201, summary);
    }

    const match = /^\/s\/([^/]+)(\/.*)?$/.exec(path);
    if (match === null) throw new HttpError(404, "not found");
    const [, rawId = "", rest] = match;
    if (rest === undefined && method === "GET") {
      res.writeHead(308, { location: `/s/${encodeURIComponent(rawId)}/` });
      res.end();
      return;
    }
    const id = isSessionId(rawId) ? rawId : null;
    if (id !== null && (waiting.has(id) || failed.has(id))) {
      const why = failed.get(id)?.reason;
      // The page and its stream are told to come again; anything it sends waits for the session.
      const asks = method !== "GET" || rest === "/api/events";
      if (waiting.has(id) && asks) await restored;
      else if (method === "GET" && (rest === "/" || rest === "/report")) {
        return sendHtml(res, 503, await startingPage(uiDir, why));
      } else return sendJson(res, 503, { state: "starting", error: why ?? "starting" });
      const still = failed.get(id);
      if (still !== undefined)
        return sendJson(res, 503, { state: "starting", error: still.reason });
    }
    if (method === "GET" && (rest === "/" || rest === "/report")) {
      if (!isSessionId(rawId) || !registry.has(rawId)) {
        return sendHtml(res, 404, await endedPage(uiDir));
      }
      const page = await readUi(uiDir, "index.html");
      return page === null ? sendHtml(res, 503, NOT_BUILT) : sendHtml(res, 200, page.toString());
    }

    const kept = isSessionId(rawId) && !registry.has(rawId) ? reports.get(rawId) : undefined;
    if (kept !== undefined && method === "GET" && rest === "/api/report") {
      if (url.searchParams.get("format") === "json") return sendJson(res, 200, kept.items);
      return sendMarkdown(res, kept.markdown);
    }

    const session = hosted(rawId);
    if (method === "GET" && rest === "/api/state") {
      const draft = drafts.view(session.id);
      return sendJson(res, 200, {
        ...session.snapshot(),
        app: opts.version,
        finish: session.finishStatus(),
        draft: draft === null ? null : { ...draft, places: session.places() },
      });
    }
    if (method === "GET" && rest === "/api/events/stream") {
      const header = Number(req.headers["last-event-id"]);
      const resume = Number.isInteger(header) && header > 0 ? header : 0;
      const since = Math.max(queryInt(url, "since", 0, Number.MAX_SAFE_INTEGER, 0), resume);
      if (since > session.latest())
        throw new HttpError(409, "since is ahead of this session's log");
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      res.write(": follow-me\n\n");
      const ping = setInterval(() => res.write(": ping\n\n"), STREAM_PING_MS);
      // The page asks for presence frames; the CLI says it is the agent with agent=1. Any other
      // follower, such as a page from before presence, is neither. A named frame carries no id,
      // so it never moves the reconnect cursor.
      const page = url.searchParams.get("presence") === "1";
      const agent = url.searchParams.get("agent") === "1";
      const frame = (name: string, data: unknown): void => {
        if (!res.writableEnded) res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      const stopPresence = page
        ? session.watchAgent((p) => frame("agent", p))
        : agent
          ? session.attend()
          : () => {};
      const stopPickup = page ? session.watchPickup((ids) => frame("pickup", { ids })) : () => {};
      const stopFinish = page ? session.watchFinish((status) => frame("finish", status)) : () => {};
      const stopMessages = page
        ? session.watchMessages((messages) => frame("messages", messages))
        : () => {};
      // The working draft is the page's alone, so no listener wakes on a save. Someone else's
      // branch has no draft: nothing watches or reads its working tree.
      const { dir, mode, version } = session.registration;
      const stopDraft =
        page && mode === "split"
          ? drafts.watch({ id: session.id, dir, version }, (change) => {
              frame("draft", { ...change, places: session.places() });
              // A save can move which commit a kept message belongs to.
              frame("messages", session.messages());
            })
          : () => {};
      const unfollow = session.follow(
        since,
        (event) => res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`),
        () => res.end(),
      );
      res.on("close", () => {
        clearInterval(ping);
        stopPresence();
        stopPickup();
        stopFinish();
        stopMessages();
        stopDraft();
        unfollow();
      });
      return;
    }
    if (method === "GET" && rest === "/api/events") {
      const abort = new AbortController();
      res.on("close", () => abort.abort());
      const since = queryInt(url, "since", 0, Number.MAX_SAFE_INTEGER, 0);
      const timeout = queryInt(url, "timeout", 0, MAX_POLL_MS, DEFAULT_POLL_MS);
      return sendJson(res, 200, await session.poll(since, timeout, abort.signal));
    }
    if (method === "POST" && rest === "/api/pickup") {
      return sendJson(res, 200, session.pickUp(await readJson(req)));
    }
    if (method === "POST" && rest === "/api/rest") {
      session.rest();
      return sendJson(res, 200, {});
    }
    if (method === "POST" && rest === "/api/handoff") {
      session.handoff();
      return sendJson(res, 200, {});
    }
    if (method === "GET" && rest === "/api/definition") {
      const name = url.searchParams.get("name") ?? "";
      if (!isIdentifier(name)) throw new HttpError(400, "name must be an identifier");
      const candidates = await session.define(name, url.searchParams.get("from"));
      return sendJson(res, 200, { candidates });
    }
    if (method === "GET" && rest === "/api/coverage") {
      return sendJson(res, 200, await session.coverage());
    }
    if (method === "POST" && rest === "/api/checks") {
      return sendJson(res, 200, session.checksDone());
    }
    if (method === "POST" && rest === "/api/coverage") {
      return sendJson(res, 200, session.coverageTaken());
    }
    if (method === "GET" && rest === "/api/report" && url.searchParams.get("format") === "json") {
      return sendJson(res, 200, await session.reportItems());
    }
    if (method === "GET" && rest === "/api/report") {
      return sendMarkdown(res, await session.report());
    }
    if (method === "POST" && rest === "/api/version") {
      const body = await readJson(req);
      const version = isRecord(body) ? body["version"] : undefined;
      const hash = isRecord(body) ? body["hash"] : undefined;
      if (!isPlanVersion(version) || typeof hash !== "string" || hash === "") {
        throw new HttpError(400, "expected { version, hash }");
      }
      if (session.finishing()) {
        throw new HttpError(409, "the draft is being committed; try again shortly");
      }
      await session.swap(version, hash);
      keep();
      return sendJson(res, 200, session.summary());
    }
    if (method === "POST" && rest === "/api/finish") {
      const request = parseFinishRequest(await readJson(req));
      if (request === null) {
        throw new HttpError(400, "expected { content, include, leaveOut, loose }");
      }
      session.startFinish(async (say) => {
        // Taken once, here: everything after works from this copy.
        const snapshot = await drafts.settle(session.id);
        if (snapshot === null) {
          throw new FinishRefusedError("the working tree is still being written; try again");
        }
        // A page over a clean tree holds no draft to number, and asks with 0.
        const clean = snapshot.draft.files.length + snapshot.draft.names.length === 0;
        if (snapshot.draft.content !== request.content && !(clean && request.content === 0)) {
          throw new FinishRefusedError(
            "the draft changed after you looked; look again, then finish",
          );
        }
        const kept = session.keptMessages();
        if (kept.rev !== request.messages) {
          throw new FinishRefusedError(
            "a message changed after you looked; look again, then finish",
          );
        }
        const { dir, version } = session.registration;
        return finishDraft(
          { dir, version, snapshot, request, messages: kept.messages },
          finishSteps(session, say),
        );
      });
      return sendJson(res, 202, {});
    }
    if (method === "POST" && rest === "/api/split") {
      session.startFinish((say) => {
        const { dir, version } = session.registration;
        return finishSplit(dir, version, finishSteps(session, say));
      });
      return sendJson(res, 202, {});
    }
    if (method === "POST" && rest === "/api/messages") {
      return sendJson(res, 200, session.editMessage(await readJson(req)));
    }
    if (method === "GET" && rest === "/api/requests") {
      return sendJson(res, 200, { requests: session.messages().requests });
    }
    if (method === "POST" && rest === "/api/requests") {
      return sendJson(res, 201, { id: session.ask(await readJson(req)) });
    }
    const asked = /^\/api\/requests\/([^/]+)(\/options)?$/.exec(rest ?? "");
    if (asked?.[1] !== undefined && asked[2] !== undefined && method === "POST") {
      return sendJson(res, 200, session.suggest(asked[1], await readJson(req)));
    }
    if (asked?.[1] !== undefined && asked[2] === undefined && method === "DELETE") {
      session.dropRequest(asked[1]);
      return sendJson(res, 200, { dropped: asked[1] });
    }
    if (method === "POST" && rest === "/api/submit") {
      return sendJson(res, 200, session.submit());
    }
    if (method === "POST" && rest === "/api/excluded") {
      return sendJson(res, 200, await session.exclude(await readJson(req)));
    }
    if (method === "POST" && rest === "/api/resolved") {
      return sendJson(res, 200, { resolved: await session.resolve(await readJson(req)) });
    }
    const replies = /^\/api\/comments\/([^/]+)\/replies$/.exec(rest ?? "")?.[1];
    if (replies !== undefined && method === "POST") {
      return sendJson(res, 201, { id: await session.reply(replies, await readJson(req)) });
    }
    const offer = /^\/api\/offers\/([^/]+)\/dismiss$/.exec(rest ?? "")?.[1];
    if (offer !== undefined && method === "POST") {
      return sendJson(res, 200, { dismissedOffers: await session.dismissOffer(offer) });
    }
    const concern = /^\/api\/concerns\/([^/]+)$/.exec(rest ?? "")?.[1];
    if (concern !== undefined && method === "POST") {
      return sendJson(res, 200, await session.decide(concern, await readJson(req)));
    }
    if (method === "POST" && rest === "/api/comments") {
      const id = await session.add(await readJson(req));
      // Made on lines a save has since replaced: the page is told where they are now.
      if (session.stale(id)) drafts.nudge(session.id);
      return sendJson(res, 201, { id });
    }
    const target = /^\/api\/comments\/([^/]+)$/.exec(rest ?? "")?.[1];
    if (target !== undefined && method === "PUT") {
      return sendJson(res, 200, await session.put(target, await readJson(req)));
    }
    if (target !== undefined && method === "DELETE") {
      await session.remove(target);
      return sendJson(res, 200, { deleted: target });
    }
    if (method === "POST" && rest === "/api/end") {
      const { review, file, report } = await session.end();
      reports.set(session.id, report);
      registry.delete(session.id);
      drafts.drop(session.id);
      keep();
      sendJson(res, 200, { saved: file });
      res.on("close", () => {
        session.finish(review);
        settle();
      });
      return;
    }
    throw new HttpError(404, "not found");
  }

  return new Promise<Host>((resolve, reject) => {
    server.once("error", (error) => {
      if (isRecord(error) && error["code"] === "EADDRINUSE") reject(new PortInUseError(opts.port));
      else reject(error);
    });
    server.listen(opts.port, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("server has no port"));
      boundPort = address.port;
      settle();
      resolve({
        port: boundPort,
        url: `http://127.0.0.1:${boundPort}/`,
        register,
        restore,
        sessions,
        close,
        closed,
      });
    });
  });
}
