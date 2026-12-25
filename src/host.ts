import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type NewReply,
  parseCarried,
  parseComment,
  parseEvent,
  parseEventBatch,
  parseRequest,
} from "./comments.ts";
import { plannedRows } from "./draft-plan.ts";
import { carryComments } from "./evolve.ts";
import { LinkedPathError } from "./links.ts";
import { isSuggestionKey, SUGGESTION_KEYS } from "./message-text.ts";
import { plainNumber, plainText } from "./plain.ts";
import { isPlanVersion, serializePlanFile, validatePlan } from "./plan.ts";
import {
  HEALTH_APP,
  type Host,
  isSessionId,
  type Loaded,
  loadDraft,
  PortInUseError,
  parseRegistration,
  type Registration,
  RegistrationError,
  startServer,
} from "./server.ts";
import {
  BranchMovedError,
  diffOfPlan,
  isAlive,
  keepLineage,
  openSessionAt,
  type Session,
  SessionFileError,
  SessionLockedError,
  type StoredPlan,
  sessionComments,
  slugOf,
  withLineage,
} from "./session.ts";
import { planHunkRows } from "./shown.ts";
import type {
  AgentRequest,
  CarriedComment,
  Comment,
  CommentId,
  HostedSummary,
  PlanVersion,
  ServerEvent,
  ServerRecord,
  Suggested,
  SuggestionKey,
} from "./types.ts";

const RECORD = "server.json";
/** The sessions the server is hosting, so one started after a crash can host them again. */
const SESSIONS = "sessions.json";
const MAX_RESTORED = 100;
const PATH_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/._~-?=&";
const DEFAULT_IDLE_MS = 30_000;
const START_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 5_000;

type Env = Readonly<Record<string, string | undefined>>;

/** `FOLLOW_ME_HOME`, else `$XDG_STATE_HOME/follow-me`, else `~/.local/state/follow-me`. */
export function stateDir(env: Env = process.env, home: string = homedir()): string {
  const own = env["FOLLOW_ME_HOME"];
  if (own) return own;
  const xdg = env["XDG_STATE_HOME"];
  return join(xdg ? xdg : join(home, ".local", "state"), "follow-me");
}

/** How long a server waits for a new session after its last one ended. */
export function idleMs(env: Env = process.env): number {
  const raw = Number(env["FOLLOW_ME_IDLE_MS"]);
  return Number.isInteger(raw) && raw >= 0 ? raw : DEFAULT_IDLE_MS;
}

function isPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 65535;
}

/** Every request this client makes goes to the loopback server, on a port and a path that are plain. */
function loopbackUrl(port: number, path: string): string {
  if (!isPort(port) || !/^\/[\w./~-]*(\?[\w=&.-]*)?$/.test(path)) {
    throw new RegistrationError("refusing a request to an unexpected address");
  }
  return `http://127.0.0.1:${plainNumber(port)}${plainText(path, PATH_CHARS)}`;
}

function isFields(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The record as written; a missing or unreadable one reads as no server. */
export function readServerRecord(dir: string): ServerRecord | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dir, RECORD), "utf8"));
  } catch {
    return null;
  }
  if (!isFields(raw)) return null;
  const { pid, port, startedAt } = raw;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
  if (!isPort(port) || typeof startedAt !== "string") return null;
  return { pid, port, startedAt };
}

/**
 * The version in the package.json above this module, which sits one directory up from src/ and
 * two up from dist/src/.
 */
export function packageVersion(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 3; depth++) {
    dir = dirname(dir);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    } catch {
      continue;
    }
    if (!isFields(raw)) continue;
    const { name, version } = raw;
    if (name === "@shiyuphan/follow-me" && typeof version === "string") return version;
  }
  throw new Error("cannot find the package.json of follow-me");
}

/**
 * Asks the server on this port over a connection of its own. One kept from an earlier call may be
 * closing under it, as after a sleep or a long synchronous step, and the request would be lost: a
 * reply cannot safely be sent twice, and a new loopback connection costs next to nothing.
 */
function ask(port: number, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("connection", "close");
  return fetch(loopbackUrl(port, path), { ...init, headers });
}

/** What the follow-me server on this port says of itself, or null for anything else. */
async function health(port: number): Promise<{ pid: number; version: string | null } | null> {
  try {
    const res = await ask(port, "/api/health", {
      signal: AbortSignal.timeout(1_000),
    });
    const body: unknown = await res.json();
    if (!isFields(body) || body["app"] !== HEALTH_APP) return null;
    const { pid, version } = body;
    if (typeof pid !== "number" || !Number.isInteger(pid)) return null;
    return { pid, version: typeof version === "string" ? version : null };
  } catch {
    return null;
  }
}

/** The pid of the follow-me server answering on this port, or null for anything else. */
export async function probeHealth(port: number): Promise<number | null> {
  return (await health(port))?.pid ?? null;
}

/** The user's server if its record names a live process that answers as ours. */
export async function findServer(dir: string): Promise<ServerRecord | null> {
  const record = readServerRecord(dir);
  if (record === null || !isAlive(record.pid)) return null;
  return (await probeHealth(record.port)) === record.pid ? record : null;
}

/**
 * Writes server.json unless a live server already owns it, and returns the record that holds.
 * Linking a complete temp file fails when the record exists, so two servers starting at once
 * cannot both claim it; a record left by a dead server is replaced.
 */
async function claimRecord(dir: string, mine: ServerRecord): Promise<ServerRecord> {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, RECORD);
  for (let attempt = 0; attempt < 3; attempt++) {
    const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(temp, `${JSON.stringify(mine, null, 2)}\n`);
    try {
      linkSync(temp, path);
      return mine;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    } finally {
      rmSync(temp, { force: true });
    }
    const live = await findServer(dir);
    if (live !== null) return live;
    rmSync(path, { force: true });
  }
  throw new Error(`could not claim ${path}`);
}

/** What a server that died was hosting; empty when there is nothing to read. */
export function readOpenSessions(dir: string): Registration[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dir, SESSIONS), "utf8"));
  } catch {
    return [];
  }
  if (!isFields(raw) || raw["schema"] !== "follow-me/sessions@1") return [];
  const listed: unknown[] = Array.isArray(raw["sessions"]) ? raw["sessions"] : [];
  return listed.slice(0, MAX_RESTORED).flatMap((item) => {
    const registration = parseRegistration(item);
    return registration === null ? [] : [registration];
  });
}

/** Written whole and renamed into place; with none open the file goes. */
function writeOpenSessions(dir: string, sessions: readonly Registration[]): void {
  const path = join(dir, SESSIONS);
  if (sessions.length === 0) {
    rmSync(path, { force: true });
    return;
  }
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ schema: "follow-me/sessions@1", sessions })}\n`);
  renameSync(temp, path);
}

function removeRecord(dir: string, pid: number): void {
  if (readServerRecord(dir)?.pid === pid) rmSync(join(dir, RECORD), { force: true });
}

/**
 * The plan a session is to show when asked for `asked`: the newest one when `asked` is for commits
 * the session has left, as after a finish that was cut off before its page moved.
 */
function current(session: Session, asked: StoredPlan): StoredPlan {
  const latest = session.plans().at(-1);
  const left = asked.file.tip !== session.anchor.tip;
  return left && latest?.file.tip === session.anchor.tip ? latest : asked;
}

async function loadHosted(
  registration: Registration,
  held: Loaded["release"] | null,
): Promise<Loaded> {
  const { dir, mode, version: wanted, hash, lockToken } = registration;
  try {
    const session = await openSessionAt(dir);
    const branch = session.anchor.branch;
    const asked = session.plans().find((p) => p.version === wanted);
    if (asked === undefined || asked.hash !== hash) {
      throw new RegistrationError(`${branch} has no plan v${wanted} with hash ${hash}`);
    }
    const stored = current(session, asked);
    const { version } = stored;
    // A finish that changed only messages, or an `apply` with no server, leaves one of these.
    const latest = session.plans().at(-1);
    const newer =
      latest !== undefined && latest.version > version && latest.file.tip === stored.file.tip
        ? { version: latest.version, hash: latest.hash }
        : null;
    // Each mode has its own slot, so a walk can follow the author's review of the same plan.
    const reviewed = mode === "walk" ? session.walkReviews() : session.reviews();
    if (reviewed.some((r) => r.version === version)) {
      const what = mode === "walk" ? "code review" : "review";
      throw new RegistrationError(`plan v${version} of ${branch} already has a ${what}`);
    }
    const verdict = validatePlan(session.diff, serializePlanFile(stored.file), {
      lastReview: session.lastReview(),
      frozen: true,
    });
    if (!verdict.ok) {
      throw new RegistrationError(`plan v${version} no longer fits ${branch}; check it again`);
    }
    const reviewsDir = session.reviewsDir();
    await keepLineage(session, version);
    const named = withLineage(dir, version, session.diff);
    const draft = await loadDraft(reviewsDir, version);
    const { comments } = draft;
    // A restart in the middle of a review that swapped: the draft names what was said before.
    const earlier =
      draft.carried === null
        ? null
        : {
            comments: sessionComments(
              draft.carried,
              reviewed.filter((r) => r.version < version).map((r) => r.review),
            ),
            concerns: draft.carriedConcerns,
          };
    const prior = session.priorReview(mode, version);
    const previous =
      prior === null || prior.comments.length === 0
        ? null
        : {
            version: prior.planVersion,
            comments: prior.comments,
            responses: stored.file.responses,
          };
    const priorPlan = session.plans().find((p) => p.version === previous?.version);
    const before = priorPlan === undefined ? null : await diffOfPlan(session, priorPlan);
    const carried =
      previous === null
        ? []
        : carryComments(previous.comments, before?.units ?? new Map(), session.diff.units);
    const command = "review";
    // A version swap runs inside the server that already owns this session's lock.
    const release =
      held ??
      (lockToken === null ? session.lock(command) : session.adoptLock(lockToken, command)).release;
    return {
      newer,
      originals: session.diff.originals ?? [],
      repo: session.root,
      reviewsDir,
      release,
      rows: planHunkRows(
        [...session.diff.textFiles.values()].map((file) => ({
          hunks: file.hunks,
          rows: plannedRows(verdict.plan, named, file),
        })),
      ),
      previous,
      carried,
      earlier,
      state: {
        mode,
        anchor: session.anchor,
        version,
        planHash: verdict.plan.hash,
        commits: verdict.plan.commits,
        units: [...session.diff.units.values()],
        comments,
      },
    };
  } catch (error) {
    const refusal =
      error instanceof SessionLockedError ||
      error instanceof BranchMovedError ||
      error instanceof SessionFileError ||
      error instanceof LinkedPathError;
    if (refusal) throw new RegistrationError(error.message);
    throw error;
  }
}

export type Started =
  | { readonly kind: "started"; readonly host: Host }
  | { readonly kind: "attached"; readonly port: number };

export function portFallbackMessage(requested: number, used: number): string {
  return `port ${requested} is in use by another program, using ${used}`;
}

/**
 * Starts this process as the user's server, or finds that one is already up. A requested port
 * held by our own server means attach; held by anything else, the server takes a free port.
 */
export async function startOrAttach(
  dir: string,
  port: number | undefined,
  say: (line: string) => void,
): Promise<Started> {
  const requested = port ?? 0;
  const jobMs = Number(process.env["FOLLOW_ME_DRAFT_JOB_MS"]);
  // Only the server on record keeps the list: a loser of the race for it must not wipe it.
  const mineNow = (): boolean => readServerRecord(dir)?.pid === process.pid;
  const options = {
    version: packageVersion(),
    idleMs: idleMs(),
    load: loadHosted,
    restore: readOpenSessions(dir),
    keep: (open: readonly Registration[]) => {
      if (mineNow()) writeOpenSessions(dir, open);
    },
    ...(Number.isInteger(jobMs) && jobMs > 0 ? { draftJobMs: jobMs } : {}),
  };
  let host: Host;
  try {
    host = await startServer({ ...options, port: requested });
  } catch (error) {
    if (!(error instanceof PortInUseError)) throw error;
    if ((await probeHealth(requested)) !== null) return { kind: "attached", port: requested };
    host = await startServer({ ...options, port: 0 });
    say(portFallbackMessage(requested, host.port));
  }
  const mine = { pid: process.pid, port: host.port, startedAt: new Date().toISOString() };
  const owner = await claimRecord(dir, mine);
  if (owner.pid !== process.pid) {
    await host.close();
    return { kind: "attached", port: owner.port };
  }
  host.restore();
  // Stopping is deliberate, so what was open is forgotten; a crash leaves the list behind.
  const stop = () => {
    if (mineNow()) writeOpenSessions(dir, []);
    void host.close();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  void host.closed.then(() => {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    removeRecord(dir, process.pid);
  });
  return { kind: "started", host };
}

/**
 * Starts the server as a detached `follow-me server run` and waits until it answers. Its output
 * goes to server.log in the state dir.
 */
export async function spawnDetached(dir: string, port: number | undefined): Promise<ServerRecord> {
  mkdirSync(dir, { recursive: true });
  const logPath = join(dir, "server.log");
  const log = openSync(logPath, "a");
  const script = process.argv[1];
  if (script === undefined) throw new Error("cannot tell which script runs follow-me");
  const args = [...process.execArgv, script, "server", "run"];
  if (port !== undefined) args.push("--port", String(port));
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ["ignore", log, log],
    env: process.env,
  });
  closeSync(log);
  child.unref();
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const live = await findServer(dir);
    if (live !== null) return live;
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`the review server did not start; see ${logPath}`);
}

async function call(port: number, method: string, path: string, body?: unknown): Promise<unknown> {
  const res = await ask(port, path, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload: unknown = await res.json();
  if (!res.ok) {
    const reason = isFields(payload) ? payload["error"] : undefined;
    throw new RegistrationError(
      typeof reason === "string" ? reason : `${method} ${path} failed with ${res.status}`,
    );
  }
  return payload;
}

function parseSummary(raw: unknown): HostedSummary | null {
  if (!isFields(raw)) return null;
  const { id, url, repo, branch, mode, version, comments, openedAt } = raw;
  if (typeof url !== "string" || typeof repo !== "string") return null;
  if (typeof branch !== "string" || (mode !== "split" && mode !== "walk")) return null;
  if (!isSessionId(id) || !isPlanVersion(version) || typeof comments !== "number") return null;
  if (typeof openedAt !== "string") return null;
  return { id, url, repo, branch, mode, version, comments, openedAt };
}

/** Registers a session with the server on this port; the same session yields the same URL. */
export async function registerWith(
  port: number,
  registration: Registration,
): Promise<HostedSummary> {
  const summary = parseSummary(await call(port, "POST", "/api/sessions", registration));
  if (summary === null) throw new RegistrationError("the server answered with a malformed session");
  return summary;
}

/** Moves the hosted session to a newer frozen plan; its id and URL stay. */
export async function swapVersion(
  port: number,
  summary: HostedSummary,
  version: PlanVersion,
  hash: string,
): Promise<HostedSummary> {
  const swapped = parseSummary(
    await call(port, "POST", `${summary.url}api/version`, { version, hash }),
  );
  if (swapped === null) throw new RegistrationError("the server answered with a malformed session");
  return swapped;
}

/** The previous version's comments as the open page places them on its plan. */
export async function fetchCarried(
  port: number,
  summary: HostedSummary,
): Promise<readonly CarriedComment[]> {
  const state = await call(port, "GET", `${summary.url}api/state`);
  const raw = isFields(state) ? state["carried"] : undefined;
  if (!Array.isArray(raw)) throw new RegistrationError("the server sent no carried comments");
  return raw.flatMap((item: unknown) => {
    const carried = parseCarried(item);
    if (typeof carried === "string") throw new RegistrationError(`carried: ${carried}`);
    return [carried];
  });
}

/** The comments of the hosted review, and of the version before a swap, with their versions. */
export async function fetchComments(
  port: number,
  summary: HostedSummary,
): Promise<readonly { readonly version: PlanVersion; readonly comments: readonly Comment[] }[]> {
  const state = await call(port, "GET", `${summary.url}api/state`);
  const parse = (raw: unknown): Comment[] =>
    (Array.isArray(raw) ? raw : []).flatMap((item: unknown) => {
      const comment = parseComment(item);
      return typeof comment === "string" ? [] : [comment];
    });
  if (!isFields(state)) throw new RegistrationError("the server sent no state");
  const previous = state["previous"];
  const out = [{ version: summary.version, comments: parse(state["comments"]) }];
  if (isFields(previous) && isPlanVersion(previous["version"])) {
    out.push({ version: previous["version"], comments: parse(previous["comments"]) });
  }
  return out;
}

/**
 * Threads of the hosted review, on this version or a carried one, that wait on the agent: the
 * reviewer spoke last on them. Oldest first.
 */
async function fetchWaiting(
  port: number,
  summary: HostedSummary,
  owed: ReadonlySet<string> = new Set(),
) {
  const state = await call(port, "GET", `${summary.url}api/state`);
  if (!isFields(state)) throw new RegistrationError("the server sent no state");
  const comments = Array.isArray(state["comments"]) ? state["comments"] : [];
  const carried = Array.isArray(state["carried"]) ? state["carried"] : [];
  const resolved: unknown[] = Array.isArray(state["resolved"]) ? state["resolved"] : [];
  const said = [
    ...comments.map((raw: unknown) => parseComment(raw)),
    ...carried.map((raw: unknown) => {
      const c = parseCarried(raw);
      return typeof c === "string" ? c : c.comment;
    }),
  ];
  return said
    .flatMap((c) => (typeof c === "string" ? [] : [c]))
    .filter((c) => {
      const last = (c.replies ?? []).at(-1);
      if (owed.has(c.id)) return true;
      return last === undefined ? c.author !== "agent" : last.author !== "agent";
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((c) => ({ id: c.id, draw: c.draw === true, resolved: resolved.includes(c.id) }));
}

/** Waiting drawing requests, accepted offers included. */
export async function fetchWaitingDrawings(
  port: number,
  summary: HostedSummary,
): Promise<readonly CommentId[]> {
  return (await fetchWaiting(port, summary)).filter((c) => c.draw).map((c) => c.id);
}

/**
 * Waiting threads the reviewer has not resolved, with those in `owed`, which the agent answered
 * only with an interim reply.
 */
export async function fetchUnanswered(
  port: number,
  summary: HostedSummary,
  owed: ReadonlySet<string> = new Set(),
): Promise<readonly CommentId[]> {
  return (await fetchWaiting(port, summary, owed)).filter((c) => !c.resolved).map((c) => c.id);
}

/**
 * Asks the page to go on showing the agent as listening while it is between two listeners. A
 * server from an older build does not know the request, which costs only that.
 */
export async function postHandoff(port: number, summary: HostedSummary): Promise<void> {
  try {
    await call(port, "POST", `${summary.url}api/handoff`);
  } catch {
    return;
  }
}

/** Tells the page the agent stopped listening after a long quiet spell. Older servers ignore it. */
export async function postRest(port: number, summary: HostedSummary): Promise<void> {
  try {
    await call(port, "POST", `${summary.url}api/rest`);
  } catch {
    return;
  }
}

/**
 * Tells the page which threads an agent has just been handed. A server from an older build
 * answers 404, which costs only the mark.
 */
export async function postPickup(
  port: number,
  summary: HostedSummary,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  try {
    await call(port, "POST", `${summary.url}api/pickup`, { ids });
  } catch {
    return;
  }
}

/** One long poll of the session's event log: what happened after `since`, or nothing at timeout. */
export async function pollEvents(
  port: number,
  summary: HostedSummary,
  since: number,
  timeoutMs: number,
) {
  const path = `${summary.url}api/events?since=${since}&timeout=${timeoutMs}`;
  const batch = parseEventBatch(await call(port, "GET", path));
  if (typeof batch === "string")
    throw new RegistrationError(`the server sent bad events: ${batch}`);
  return batch;
}

/**
 * Follows the session's event stream from `since`, calling `onEvent` for each event. Resolves when
 * the server closes the stream, which it does after the `ended` event.
 */
export async function followEvents(
  port: number,
  summary: HostedSummary,
  since: number,
  onEvent: (event: ServerEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await ask(
    port,
    `${summary.url}api/events/stream?since=${Number(since)}&agent=1`,
    signal === undefined ? {} : { signal },
  );
  if (!res.ok || res.body === null) {
    throw new RegistrationError(`GET api/events/stream failed with ${res.status}`);
  }
  const decoder = new TextDecoder();
  const gap = "\n\n";
  let buffer = "";
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let end = buffer.indexOf(gap); end !== -1; end = buffer.indexOf(gap)) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = frame.split("\n").find((l) => l.startsWith("data: "));
      if (data === undefined) continue;
      const event = parseEvent(JSON.parse(data.slice(6)));
      if (typeof event === "string")
        throw new RegistrationError(`bad event on the stream: ${event}`);
      onEvent(event);
    }
  }
}

/** Posts the agent's reply under a comment and returns the new reply's id. */
export async function postReply(
  port: number,
  summary: HostedSummary,
  commentId: string,
  reply: NewReply,
): Promise<string> {
  const path = `${summary.url}api/comments/${encodeURIComponent(commentId)}/replies`;
  const body = await call(port, "POST", path, reply);
  const id = isFields(body) ? body["id"] : undefined;
  if (typeof id !== "string") throw new RegistrationError("the server answered without a reply id");
  return id;
}

/** The agent's versions of a rewrite; the server answers which it took and which it refused. */
export async function postSuggestion(
  port: number,
  summary: HostedSummary,
  requestId: string,
  options: unknown,
): Promise<Suggested> {
  const path = `${summary.url}api/requests/${encodeURIComponent(requestId)}/options`;
  const body = await call(port, "POST", path, options);
  if (!isFields(body)) {
    throw new RegistrationError("the server answered a suggestion with no result");
  }
  const keys = (v: unknown): SuggestionKey[] => (Array.isArray(v) ? v.filter(isSuggestionKey) : []);
  const refused: Partial<Record<SuggestionKey, string>> = {};
  const said = body["refused"];
  if (isFields(said)) {
    for (const key of SUGGESTION_KEYS) {
      const reason = said[key];
      if (typeof reason === "string") refused[key] = reason;
    }
  }
  return { accepted: keys(body["accepted"]), refused, missing: keys(body["missing"]) };
}

/** Rewrites asked for and not yet answered in full, oldest first. */
export async function fetchRequests(
  port: number,
  summary: HostedSummary,
): Promise<readonly AgentRequest[]> {
  const body = await call(port, "GET", `${summary.url}api/requests`);
  const found = isFields(body) ? body["requests"] : [];
  return Array.isArray(found) ? found.flatMap((v: unknown) => parseRequest(v) ?? []) : [];
}

/** Posts a comment the agent starts and returns its id; the server mints id and time. */
export async function postComment(
  port: number,
  summary: HostedSummary,
  comment: Omit<Comment, "id" | "createdAt">,
): Promise<string> {
  const body = await call(port, "POST", `${summary.url}api/comments`, comment);
  const id = isFields(body) ? body["id"] : undefined;
  if (typeof id !== "string") {
    throw new RegistrationError("the server answered without a comment id");
  }
  return id;
}

/** Tells the hosted page that the open version's checks record changed. */
export async function postChecks(port: number, summary: HostedSummary): Promise<void> {
  await call(port, "POST", `${summary.url}api/checks`);
}

/** Tells the hosted page that coverage.json changed, so it reloads its marks. */
export async function postCoverage(port: number, summary: HostedSummary): Promise<void> {
  await call(port, "POST", `${summary.url}api/coverage`);
}

/** The consolidated report of the hosted session as it stands. */
export async function fetchReport(
  port: number,
  summary: HostedSummary,
  format: "markdown" | "json" = "markdown",
): Promise<string> {
  const res = await ask(port, `${summary.url}api/report?format=${format}`);
  if (!res.ok) throw new RegistrationError(`GET api/report failed with ${res.status}`);
  return res.text();
}

/** Whether the page shows work of the tree that no commit of the review holds. */
export async function draftShown(port: number, summary: HostedSummary): Promise<boolean> {
  const state = await call(port, "GET", `${summary.url}api/state`);
  const draft = isFields(state) ? state["draft"] : undefined;
  if (!isFields(draft)) return false;
  const { files, names } = draft;
  return [files, names].some((some) => Array.isArray(some) && some.length > 0);
}

export async function listSessions(port: number): Promise<readonly HostedSummary[]> {
  const raw = await call(port, "GET", "/api/sessions");
  if (!Array.isArray(raw)) throw new RegistrationError("the server listed malformed sessions");
  return raw.flatMap((item: unknown) => {
    const summary = parseSummary(item);
    return summary === null ? [] : [summary];
  });
}

export function sessionUrl(port: number, summary: HostedSummary): string {
  return `http://127.0.0.1:${port}${summary.url}`;
}

/** Whether the server on this port still serves the session's state; a gone server serves none. */
export async function stillHosted(port: number, summary: HostedSummary): Promise<boolean> {
  try {
    const res = await ask(port, `${summary.url}api/state`, {
      signal: AbortSignal.timeout(2_000),
    });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Stops the recorded server and waits for it to exit. Only a pid that answers as our server on
 * the recorded port is signalled, so a reused pid is never killed. A stale record is removed.
 */
export async function stopServer(dir: string): Promise<ServerRecord | null> {
  const live = await findServer(dir);
  if (live === null) {
    const record = readServerRecord(dir);
    if (record !== null) removeRecord(dir, record.pid);
    return null;
  }
  process.kill(live.pid, "SIGTERM");
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (isAlive(live.pid)) {
    if (Date.now() > deadline) throw new Error(`server pid ${live.pid} did not stop`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  removeRecord(dir, live.pid);
  return live;
}

export function openBrowser(url: string): void {
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [url], { stdio: "ignore", detached: true });
  child.on("error", (error) => console.error(`could not open a browser: ${error.message}`));
  child.unref();
}

/** Whether a server of `theirs` is behind `mine`. One that says no version predates saying it. */
export function isOlder(theirs: string | null, mine: string): boolean {
  if (theirs === null) return true;
  const parts = (version: string) => version.split(/[.+-]/).slice(0, 3).map(Number);
  const [a, b] = [parts(theirs), parts(mine)];
  const at = b.findIndex((n, i) => n !== a[i]);
  return at !== -1 && (a[at] ?? 0) < (b[at] ?? 0);
}

/** Held, naming its process, while a server is being replaced. */
const UPGRADE = "upgrade.lock";
const UPGRADE_TIMEOUT_MS = 30_000;

/** The process replacing the server, or 0. */
function replacing(lock: string): number {
  try {
    const pid = Number(readFileSync(lock, "utf8"));
    return Number.isInteger(pid) && pid > 0 && pid !== process.pid && isAlive(pid) ? pid : 0;
  } catch {
    return 0;
  }
}

/** Takes the lock, whole or not at all; one left by a dead process is cleared for the next try. */
function claimUpgrade(lock: string): boolean {
  const temp = `${lock}.${process.pid}.tmp`;
  writeFileSync(temp, `${process.pid}\n`);
  try {
    linkSync(temp, lock);
    return true;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    if (replacing(lock) === 0) rmSync(lock, { force: true });
    return false;
  } finally {
    rmSync(temp, { force: true });
  }
}

/** A session of the old server as the new one is to be given it; null when it cannot be read. */
async function registrationOf(summary: HostedSummary): Promise<Registration | null> {
  try {
    const session = await openSessionAt(join(summary.repo, ".follow-me", slugOf(summary.branch)));
    const { mode, version } = summary;
    const plan = session.plans().find((p) => p.version === version);
    if (plan === undefined) return null;
    return { dir: session.dir, mode, version, hash: plan.hash, lockToken: null };
  } catch {
    return null;
  }
}

/** Stops the old server and starts this version's on its port, with the sessions it had. */
async function replaceServer(dir: string, old: ServerRecord): Promise<ServerRecord> {
  const open = await Promise.all((await listSessions(old.port)).map(registrationOf));
  await stopServer(dir);
  // Written once the old one has gone, as stopping a server makes it forget what it had.
  writeOpenSessions(
    dir,
    open.flatMap((registration) => registration ?? []),
  );
  return spawnDetached(dir, old.port);
}

/**
 * The user's server, replaced first when it is older than this follow-me; a newer one is left
 * alone. While another process replaces it this waits, so that none starts a server which would
 * answer for the old one's sessions before it has them.
 */
export async function currentServer(dir: string): Promise<ServerRecord | null> {
  const lock = join(dir, UPGRADE);
  const deadline = Date.now() + UPGRADE_TIMEOUT_MS;
  const stale = async (): Promise<ServerRecord | null> => {
    const live = await findServer(dir);
    if (live === null) return null;
    return isOlder((await health(live.port))?.version ?? null, packageVersion()) ? live : null;
  };
  while (Date.now() < deadline) {
    if (replacing(lock) !== 0) await new Promise((resolve) => setTimeout(resolve, 50));
    else if ((await stale()) === null) break;
    else if (claimUpgrade(lock)) {
      try {
        const old = await stale();
        if (old !== null) return await replaceServer(dir, old);
      } finally {
        rmSync(lock, { force: true });
      }
    }
  }
  return findServer(dir);
}
