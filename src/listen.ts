/**
 * How an agent hears the reviewer. `follow-me wait` only looks: it exits when the session's log
 * holds news the cursor has not passed, so killing it, or running two, loses nothing. Only
 * `takeNews` moves the cursor, after the news is written out, one process at a time.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  findServer,
  followEvents,
  listSessions,
  pollEvents,
  postHandoff,
  postPickup,
  postRest,
  stateDir,
} from "./host.ts";
import { refuseStateLinks } from "./links.ts";
import { plainNumber, plainText } from "./plain.ts";
import { isFields } from "./plan.ts";
import { RegistrationError, sessionIdOf } from "./server.ts";
import { isAlive } from "./session.ts";
import type { HostedSummary, ServerEvent } from "./types.ts";

export type Open = { readonly port: number; readonly summary: HostedSummary };

/** One long poll of a foreground call. */
export const POLL_MS = 25_000;
/** News already waiting when a listener starts gets this long to be read before it reports it. */
const SETTLE_MS = 10_000;
/** How often, and how many times, a listener looks for a review that stopped answering. */
const RETRY_MS = 500;
const RETRIES = 20;
/**
 * A live holder touches the cursor lock this often, so one left untouched for LOCK_STALE_MS was
 * left by a process that died, whoever has its pid now.
 */
const LOCK_BEAT_MS = 1_000;
const LOCK_STALE_MS = 10_000;
/** Quiet listeners in a row after which a forgotten page stops waking its agent. */
const QUIET_ROUNDS = 3;

type Env = Readonly<Record<string, string | undefined>>;

/** A file's text, or null. Never through a link a branch committed under .follow-me/. */
function readText(path: string): string | null {
  refuseStateLinks(path);
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readText(path) ?? "null");
  } catch {
    return null;
  }
}

/** Writes beside the file and renames over it, so a reader never sees half of it. */
function writeWhole(path: string, text: string): void {
  const temp = `${path}.${process.pid}.tmp`;
  refuseStateLinks(path);
  refuseStateLinks(temp);
  writeFileSync(temp, text);
  renameSync(temp, path);
}

// The commands an agent is told to run.

/** One word of a command line, quoted unless the shell would read it as it is. */
export function shellWord(word: string): string {
  return /^[\w./@-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

export type Place = { readonly root: string; readonly branch: string };

/** A follow-me command for the review of a branch, for a shell that is already in its repository. */
export function commandOn(place: Place, args: string): string {
  return `follow-me ${args === "" ? "" : `${args} `}--branch ${shellWord(place.branch)}`;
}

/**
 * The same from anywhere: it names the repository and the branch, so it reaches that review
 * whatever is checked out and wherever the shell is, and starts no other.
 */
export function commandFor(place: Place, args: string): string {
  return `cd ${shellWord(place.root)} && ${commandOn(place, args)}`;
}

export function startListener(place: Place): string {
  return `start \`${commandFor(place, "wait")}\` in the background, timeout 7200000`;
}

// The cursor: what of one review's log has been written out to the agent.

/**
 * seq is a position in one server's log, so it only counts while the log is the same (id and
 * openedAt); seen holds every comment and reply id already read, which survives a restarted server
 * that numbers its replay afresh.
 */
export type Cursor = {
  readonly session: string;
  readonly seq: number;
  readonly seen: ReadonlySet<string>;
};

const ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789_";
const LOG_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-@.:+";
const CURSOR_ID = /^[a-z]_[a-z0-9]+$/;
const CURSOR_LOG = /^[\w-]+@[\w.:+-]+$/;

function logOf(summary: HostedSummary): string {
  return `${summary.id}@${summary.openedAt}`;
}

export function readCursor(dir: string, summary: HostedSummary): Cursor {
  const raw = readJson(join(dir, "cursor.json"));
  const { session: log, seq, seen: ids } = isFields<"session" | "seq" | "seen">(raw) ? raw : {};
  const seen = new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : []);
  const counts =
    log === logOf(summary) && typeof seq === "number" && Number.isInteger(seq) && seq >= 0;
  return { session: logOf(summary), seq: counts ? seq : 0, seen };
}

/** The cursor holds data the server sent, so only ids and a log name of the expected shape are written. */
function writeCursor(dir: string, cursor: Cursor): void {
  const { session: log, seq, seen } = cursor;
  if (!CURSOR_LOG.test(log) || !Number.isInteger(seq))
    throw new Error(`refusing to save the cursor for ${log}`);
  const ids = [...seen].filter((id) => CURSOR_ID.test(id)).map((id) => plainText(id, ID_CHARS));
  const saved = { session: plainText(log, LOG_CHARS), seq: plainNumber(seq), seen: ids };
  writeWhole(join(dir, "cursor.json"), `${JSON.stringify(saved)}\n`);
}

/** The comment or reply id an event first carries, or null for events without one. */
function saidId(event: ServerEvent): string | null {
  if (event.type === "comment") return event.comment.id;
  if (event.type === "request") return event.request.id;
  return event.type === "reply" ? event.reply.id : null;
}

/**
 * Events the reviewer caused; the agent's own replies, explanations, version swaps, checks and
 * coverage are not news, and neither is a dismissed offer, which asks nothing of the agent.
 */
export function isNews(event: ServerEvent): boolean {
  if (event.type === "version" || event.type === "coverage") return false;
  if (event.type === "checks") return false;
  if (event.type === "offer-dismissed") return false;
  if (event.type === "comment" || event.type === "comment-updated") {
    return event.comment.author !== "agent";
  }
  return !(event.type === "reply" && event.reply.author === "agent");
}

/** Checks that ran beside the agent and did not pass: the one thing not the reviewer's it must hear. */
function failedChecks(event: ServerEvent): boolean {
  return event.type === "checks" && (event.blocked || event.failure !== null);
}

/** The thread an event of the reviewer's belongs to, or null for one about no thread. */
function threadOf(event: ServerEvent): string | null {
  if (event.type === "comment" || event.type === "comment-updated") return event.comment.id;
  if (event.type === "request") return event.request.id;
  return event.type === "reply" ? event.commentId : null;
}

/** The threads among these events, which is what the page is told the agent has been handed. */
export function threadsOf(events: readonly ServerEvent[]): string[] {
  return [...new Set(events.map(threadOf).filter((id) => id !== null))];
}

function unread(events: readonly ServerEvent[], cursor: Cursor): ServerEvent[] {
  return events.filter((e) => {
    const id = saidId(e);
    return isNews(e) && (id === null || !cursor.seen.has(id));
  });
}

/** The log after `since`, or from its start when a new server numbers it afresh. */
export async function readLog(open: Open, since: number, timeoutMs: number) {
  try {
    return await pollEvents(open.port, open.summary, since, timeoutMs);
  } catch (error) {
    if (!(error instanceof RegistrationError) || since === 0) throw error;
    return pollEvents(open.port, open.summary, 0, timeoutMs);
  }
}

/** One process at a time reads and moves the cursor, so two never write out the same comment. */
async function withCursorLock<T>(dir: string, run: () => Promise<T>): Promise<T> {
  const path = join(dir, "cursor.lock");
  refuseStateLinks(path);
  const began = Date.now();
  let told = false;
  for (;;) {
    try {
      writeFileSync(path, `${process.pid}\n`, { flag: "wx" });
      break;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      const holder = Number(readText(path));
      const age = Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if ((holder > 0 && !isAlive(holder)) || age > LOCK_STALE_MS) rmSync(path, { force: true });
      else {
        if (!told && Date.now() - began > LOCK_BEAT_MS) {
          told = true;
          process.stderr.write(
            `follow-me: waiting for another follow-me (pid ${holder}) to finish reading; a lock left untouched is cleared after ${LOCK_STALE_MS / 1000}s\n`,
          );
        }
        await sleep(50);
      }
    }
  }
  const beating = setInterval(() => touch(path), LOCK_BEAT_MS);
  try {
    return await run();
  } finally {
    clearInterval(beating);
    rmSync(path, { force: true });
  }
}

function touch(path: string): void {
  try {
    utimesSync(path, new Date(), new Date());
  } catch {
    // Cleared as stale by another process; the cursor can then repeat news, never skip it.
    return;
  }
}

/** Resolves once everything written to stdout has left this process, and rejects if it cannot. */
function flushed(): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write("", (error) => (error ? reject(error) : resolve()));
  });
}

/**
 * Hands `show` the events after the cursor and the unread ones among them, and moves the cursor
 * only once what `show` wrote has left the process. A kill in between repeats news, never drops it.
 */
export function takeNews<T>(
  dir: string,
  open: Open,
  show: (events: readonly ServerEvent[], news: readonly ServerEvent[]) => Promise<T>,
): Promise<T> {
  return withCursorLock(dir, async () => {
    const cursor = readCursor(dir, open.summary);
    const batch = await readLog(open, cursor.seq, 0);
    const result = await show(batch.events, unread(batch.events, cursor));
    await flushed();
    const ids = batch.events.map(saidId).filter((id) => id !== null);
    writeCursor(dir, { ...cursor, seq: batch.seq, seen: new Set([...cursor.seen, ...ids]) });
    return result;
  });
}

/** Whether the log after `since` holds news nobody has read. */
export function hasNews(dir: string, open: Open, events: readonly ServerEvent[]): boolean {
  return unread(events, readCursor(dir, open.summary)).length > 0;
}

// Which agent listens to which review.

const AGENT_ID = /^[A-Za-z0-9-]{8,64}$/;
const AGENT_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-";

/**
 * The id of the agent session running this command, when it can be woken by a background command
 * ending: Claude Code with background tasks on. Null for every other caller.
 */
export function wakingAgent(env: Env = process.env): string | null {
  if (env["CLAUDECODE"] !== "1" || env["CLAUDE_CODE_DISABLE_BACKGROUND_TASKS"]) return null;
  const id = env["CLAUDE_CODE_SESSION_ID"] ?? "";
  return AGENT_ID.test(id) ? id : null;
}

function agentFile(agent: string, suffix: string): string {
  if (!AGENT_ID.test(agent)) throw new Error("not an agent session id");
  return join(stateDir(), "agents", `${plainText(agent, AGENT_CHARS)}${suffix}`);
}

/** What an agent session has to do with one review. */
export type Watched = {
  readonly dir: string;
  readonly branch: string;
  /** The Stop hook has held a turn for this lapse, so it holds no other. */
  readonly held: boolean;
  /** Listeners in a row that heard nothing. */
  readonly quiet: number;
  /** It stopped listening after too many of them. */
  readonly rested: boolean;
};

function watchedIn(path: string): Watched | null {
  const raw = readJson(path);
  if (!isFields<"dir" | "branch" | "held" | "quiet" | "rested">(raw)) return null;
  const { dir, branch, held, quiet, rested } = raw;
  if (typeof dir !== "string" || typeof branch !== "string") return null;
  return {
    dir,
    branch,
    held: held === true,
    quiet: typeof quiet === "number" ? quiet : 0,
    rested: rested === true,
  };
}

/** One file for each agent session and review, so two starting together never overwrite. */
function watchFile(agent: string, dir: string): string {
  return agentFile(agent, `.${sessionIdOf(dir)}.json`);
}

/** The reviews this agent session opened or listened to. */
export function reviewsOfAgent(agent: string): readonly Watched[] {
  const folder = join(stateDir(), "agents");
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.startsWith(`${agent}.`) && name.endsWith(".json"))
    .map((name) => watchedIn(join(folder, name)))
    .filter((w) => w !== null && existsSync(w.dir))
    .filter((w) => w !== null);
}

export function rememberReview(
  agent: string,
  dir: string,
  branch: string,
  change: Partial<Pick<Watched, "held" | "quiet" | "rested">> = {},
): void {
  const path = watchFile(agent, dir);
  mkdirSync(join(stateDir(), "agents"), { recursive: true });
  const now = { held: false, quiet: 0, rested: false, ...watchedIn(path), ...change };
  writeWhole(path, `${JSON.stringify({ ...now, dir, branch })}\n`);
}

export function forgetAgent(agent: string): void {
  for (const { dir } of reviewsOfAgent(agent)) rmSync(watchFile(agent, dir), { force: true });
}

function watches(agent: string, dir: string): boolean {
  return existsSync(watchFile(agent, dir));
}

/**
 * Counts a listener that heard nothing. After QUIET_ROUNDS of them the agent is left alone and the
 * page is told, until a `follow-me` call brings it back.
 */
export async function countQuiet(agent: string, dir: string, branch: string): Promise<boolean> {
  const quiet = (watchedIn(watchFile(agent, dir))?.quiet ?? 0) + 1;
  const rested = quiet >= QUIET_ROUNDS;
  rememberReview(agent, dir, branch, { quiet, rested });
  if (rested) {
    const open = await hostedReview(dir);
    if (open !== null) await postRest(open.port, open.summary);
  }
  return rested;
}

/** Threads answered only with an interim reply: still owed the final one. */
export function owedIn(dir: string): ReadonlySet<string> {
  const raw = readJson(join(dir, "interim.json"));
  return new Set(Array.isArray(raw) ? raw.filter((id) => typeof id === "string") : []);
}

export function markOwed(dir: string, id: string, owed: boolean): void {
  const ids = new Set(owedIn(dir));
  if (owed === ids.has(id)) return;
  if (owed) ids.add(id);
  else ids.delete(id);
  const saved = [...ids].filter((i) => CURSOR_ID.test(i)).map((i) => plainText(i, ID_CHARS));
  writeWhole(join(dir, "interim.json"), `${JSON.stringify(saved)}\n`);
}

function pidFile(agent: string, dir: string): string {
  return agentFile(agent, `.${sessionIdOf(dir)}.pid`);
}

export function isListening(agent: string, dir: string): boolean {
  const pid = Number(readText(pidFile(agent, dir)));
  return Number.isInteger(pid) && pid > 0 && isAlive(pid);
}

/** Records this process as the agent's listener for the review until the returned release. */
export function markListening(agent: string, dir: string): () => void {
  const path = pidFile(agent, dir);
  writeWhole(path, `${process.pid}\n`);
  return () => {
    if (Number(readText(path)) === process.pid) rmSync(path, { force: true });
  };
}

/** The review on the user's server, when one hosts it. Reads only. */
async function hostedReview(dir: string): Promise<Open | null> {
  const live = await findServer(stateDir());
  if (live === null) return null;
  const id = sessionIdOf(dir);
  const summary = (await listSessions(live.port)).find((s) => s.id === id);
  return summary === undefined ? null : { port: live.port, summary };
}

// The listener.

/**
 * "news": the reviewer did something nobody has read. "ended": they ended the review. "checks": the
 * plan on the page did not pass its checks. "quiet": the
 * time ran out. "gone": no server hosts the review any more. "off": nobody is left to tell.
 */
export type Heard = "news" | "ended" | "checks" | "quiet" | "gone" | "off";

export type WaitOptions = {
  readonly timeoutMs: number;
  /** Stops when this agent session forgot the review, as `wait --off` does. */
  readonly agent: string | null;
  /** Stops when the harness process that would be woken is gone. */
  readonly hostPid: number | null;
  /** Starts the review server again after it died. */
  readonly restart: () => Promise<void>;
  readonly settleMs?: number;
};

/** A request to a server that is down, restarting or numbering its log afresh. */
function isPassing(error: unknown): boolean {
  return (
    error instanceof RegistrationError || error instanceof TypeError || error instanceof SyntaxError
  );
}

/** How often a listener checks whether it should stop. */
const TICK_MS = 500;

/**
 * Waits for unread news on the review without reading it. It holds the agent's event stream for as
 * long as it runs, so the page shows the agent listening, tells the page which threads it saw the
 * moment they arrive, and starts the server again if it died.
 */
export async function awaitNews(dir: string, options: WaitOptions): Promise<Heard> {
  const { timeoutMs, agent, hostPid, restart, settleMs = SETTLE_MS } = options;
  const deadline = Date.now() + timeoutMs;
  const over = new AbortController();
  let heard: Heard = "quiet";
  const finish = (how: Heard): void => {
    if (over.signal.aborted) return;
    heard = how;
    over.abort();
  };
  const check = (): void => {
    if (hostPid !== null && !isAlive(hostPid)) finish("off");
    else if (agent !== null && !watches(agent, dir)) finish("off");
    else if (Date.now() >= deadline) finish("quiet");
  };
  check();
  const ticking = setInterval(check, TICK_MS);
  // News from before this listener started may be about to be read by the agent.
  let settleUntil: number | null = null;
  let misses = 0;

  /** Follows one server's stream until news, the end, or the server going away. */
  const follow = async (open: Open): Promise<void> => {
    const from = readCursor(dir, open.summary).seq;
    const latest = (await readLog(open, from, 0)).seq;
    // Only the first stream has a backlog the agent may still be reading.
    const backlog = settleUntil === null ? latest : 0;
    settleUntil ??= Date.now() + settleMs;
    const seen: ServerEvent[] = [];
    const reports: Promise<void>[] = [];
    const report = async (event: ServerEvent): Promise<void> => {
      const fresh = (): ServerEvent[] => {
        const cursor = readCursor(dir, open.summary);
        const later = seen.filter((e) => e.seq > cursor.seq);
        return [...unread(later, cursor), ...later.filter(failedChecks)];
      };
      if (!fresh().includes(event)) return;
      await postPickup(open.port, open.summary, threadsOf([event]));
      if (event.seq <= backlog) {
        await sleep(Math.max(0, (settleUntil ?? 0) - Date.now()), undefined, {
          signal: over.signal,
        }).catch(() => undefined);
      }
      if (over.signal.aborted || fresh().length === 0) return;
      const heard = fresh();
      await postHandoff(open.port, open.summary);
      if (heard.some((e) => e.type === "ended")) finish("ended");
      else finish(heard.every(failedChecks) ? "checks" : "news");
    };
    await followEvents(
      open.port,
      open.summary,
      Math.min(from, latest),
      (event) => {
        if (!isNews(event) && !failedChecks(event)) return;
        seen.push(event);
        reports.push(report(event));
      },
      over.signal,
    );
    await Promise.all(reports);
  };

  try {
    while (!over.signal.aborted) {
      try {
        const open = await hostedReview(dir);
        if (open !== null) {
          misses = 0;
          await follow(open);
        }
      } catch (error) {
        if (over.signal.aborted) break;
        if (!isPassing(error)) throw error;
      }
      if (over.signal.aborted) break;
      misses += 1;
      if (misses === 2) await restart();
      if (misses >= RETRIES) finish("gone");
      else await sleep(RETRY_MS);
    }
  } finally {
    clearInterval(ticking);
  }
  return heard;
}

// The guard.

/** A shell command that runs the listener, however follow-me was invoked. */
const WAITS = /\bfollow-me(?:\.ts)?["']?\s+wait\b/;

/** The listeners Claude Code says are running, or null from one that does not say. */
function waitsIn(tasks: unknown): readonly string[] | null {
  if (!Array.isArray(tasks)) return null;
  return tasks.flatMap((t: unknown) => {
    if (!isFields<"status" | "command">(t) || t.status !== "running") return [];
    return typeof t.command === "string" && WAITS.test(t.command) ? [t.command] : [];
  });
}

/**
 * The Stop hook Claude Code runs from the skill. It holds the turn open only when a review this
 * agent session watches is on the server with no listener of its own, and names the command for
 * each. It holds once: not a turn it already held, and no later one until a listener has run
 * again. Returns the hook's JSON answer, or null to let the turn end.
 */
export async function guardStop(input: unknown): Promise<string | null> {
  if (!isFields<"hook_event_name" | "agent_id" | "stop_hook_active">(input)) return null;
  if (input.hook_event_name !== "Stop" || input.agent_id !== undefined) return null;
  if (input.stop_hook_active !== false) return null;
  const { session_id: agent, background_tasks: tasks } = isFields<
    "session_id" | "background_tasks"
  >(input)
    ? input
    : {};
  if (typeof agent !== "string" || !AGENT_ID.test(agent)) return null;
  const waits = waitsIn(tasks);
  const unheard: string[] = [];
  for (const { dir, branch, held, rested } of reviewsOfAgent(agent)) {
    if (held || rested) continue;
    const open = await hostedReview(dir);
    if (open === null) continue;
    const command = commandFor({ root: open.summary.repo, branch: open.summary.branch }, "wait");
    // A listener this review's own process stands behind, and that Claude Code will hear end. One
    // just started may not have said which review is its own yet, but its command does.
    const heard =
      waits === null
        ? isListening(agent, dir)
        : waits.some((w) => w.includes(command)) || (waits.length > 0 && isListening(agent, dir));
    if (heard) continue;
    rememberReview(agent, dir, branch, { held: true });
    unheard.push(`\`${command}\``);
  }
  if (unheard.length === 0) return null;
  return JSON.stringify({
    decision: "block",
    reason: `follow-me: a review is open and nothing is listening to it. Run ${unheard.join(" and ")} with run_in_background: true and timeout: 7200000 now, even if you stopped it for something else. Only if the user said the review is over for you: \`follow-me wait --off\`.`,
  });
}
