/**
 * Keeps each hosted review's draft view current while a page is open on it: watches the working
 * tree, has a worker thread work out what changed, and hands the change to the pages. The server's
 * thread never reads the tree, so a save never holds up a request, and a worker that hangs or dies
 * costs the draft and nothing else.
 */
import { dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { CloseRequest, Copy, ScanReply, ScanRequest } from "./live-worker.ts";
import type {
  DraftChange,
  DraftFile,
  DraftFrame,
  DraftSnapshot,
  DraftState,
  PlanVersion,
  RepoPath,
  SessionId,
} from "./types.ts";
import { type TreeWatch, watchTree } from "./worktree.ts";

/** How long the tree must be quiet before it is read, and at most how long after a change. */
const SETTLE_MS = 60;
const CEILING_MS = 250;
/** Where fs.watch follows a whole tree the sweep only catches what it missed; elsewhere it finds all. */
const RECURSIVE = process.platform === "darwin" || process.platform === "win32";
const SWEEP_MS = RECURSIVE ? 30_000 : 3_000;
/** A page that reloads is back within this, so the watch is not torn down under it. */
const LINGER_MS = 5_000;
/** A job past this is given up on with its worker. git's own calls are bounded well below it. */
const JOB_MS = 30_000;
/** How soon a file that was changing as it was read is read again. */
const RETRY_MS = 300;

const WORKER = new URL(`./live-worker${extname(fileURLToPath(import.meta.url))}`, import.meta.url);

export type DraftSession = {
  readonly id: SessionId;
  readonly dir: string;
  readonly version: PlanVersion;
};

export type Drafts = {
  /** Follows the session's working tree for a page until the returned stop. */
  watch(session: DraftSession, send: (frame: DraftFrame) => void): () => void;
  /** The draft as last worked out, or null before there has been one. */
  view(id: SessionId): DraftState | null;
  /** Sends the pages a frame although no file changed, for what is worked out per frame. */
  nudge(id: SessionId): void;
  /** The session now shows another plan version, so its draft starts over. */
  move(id: SessionId, version: PlanVersion): void;
  /**
   * Reads the whole tree again and answers with a copy of the draft as that read found it, or null
   * when there is none or a file was still being written.
   */
  settle(id: SessionId): Promise<DraftSnapshot | null>;
  drop(id: SessionId): void;
  close(): Promise<void>;
};

type Settling = (snapshot: DraftSnapshot | null) => void;

type Live = {
  readonly dir: string;
  version: PlanVersion;
  readonly pages: Set<(frame: DraftFrame) => void>;
  watch: TreeWatch | null;
  gitDir: string | null;
  /** Paths waiting to be looked at; "all" for the whole tree, null for nothing. */
  pending: Set<RepoPath> | "all" | null;
  readonly files: Map<RepoPath, DraftFile>;
  state: DraftState | null;
  rev: number;
  /** As DraftState.content; it outlasts a move to another plan. */
  content: number;
  /** Who waits for the next whole read of the tree. */
  settling: Settling[];
  linger: NodeJS.Timeout | undefined;
  /** Set while there is something to look at again, which `again` holds. */
  retry: NodeJS.Timeout | undefined;
  again: Set<RepoPath> | "all" | null;
};

type Running = {
  readonly id: SessionId;
  readonly job: number;
  readonly deadline: NodeJS.Timeout;
  readonly settling: readonly Settling[];
};

export function liveDrafts(options: { readonly jobMs?: number } = {}): Drafts {
  const sessions = new Map<SessionId, Live>();
  let worker: Worker | null = null;
  let running: Running | null = null;
  let jobs = 0;
  let closed = false;

  const tell = (live: Live, change: DraftChange, news = true): void => {
    for (const file of change.files) live.files.set(file.path, file);
    for (const path of change.gone) live.files.delete(path);
    const files = [...live.files.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
    live.rev += 1;
    if (news) live.content += 1;
    const { gone: _gone, ...view } = change;
    const { rev, content } = live;
    live.state = { ...view, files, rev, content };
    const frame = { ...change, rev, content, prevRev: rev - 1 };
    for (const send of live.pages) send(frame);
  };

  /**
   * A change from a worker that knows nothing of what pages were told: while live it is the whole
   * draft, so what it lacks is gone. A tree that matches its plan is not worth saying at first.
   */
  const startOver = (live: Live, change: DraftChange): void => {
    const now = new Set(change.files.map((f) => f.path));
    const whole = change.state === "live";
    const gone = whole ? [...live.files.keys()].filter((path) => !now.has(path)) : [];
    const silent = whole && now.size === 0 && change.names.length === 0;
    if (live.state !== null || !silent) tell(live, { ...change, gone });
  };

  /** Says the draft stopped, keeping the files last seen; once, until it says otherwise. */
  const pause = (live: Live, reason: string): void => {
    if (live.state?.state === "paused" && live.state.reason === reason) return;
    const { commits = [], names = [], more = 0 } = live.state ?? {};
    tell(live, { state: "paused", reason, commits, names, more, files: [], gone: [] });
  };

  const discard = (): void => {
    const old = worker;
    worker = null;
    void old?.terminate();
  };

  const joined = (
    waiting: Set<RepoPath> | "all" | null,
    paths: readonly RepoPath[] | null,
  ): Set<RepoPath> | "all" =>
    paths === null || waiting === "all" ? "all" : new Set([...(waiting ?? []), ...paths]);

  const listed = (waiting: Set<RepoPath> | "all"): RepoPath[] | null =>
    waiting === "all" ? null : [...waiting];

  /** Keeps what a read could not settle, adding to what already waits, and asks again shortly. */
  const lookAgain = (id: SessionId, live: Live, paths: readonly RepoPath[] | null): void => {
    live.again = joined(live.again, paths);
    live.retry ??= setTimeout(() => {
      const waiting = live.again;
      live.again = null;
      live.retry = undefined;
      if (waiting !== null) enqueue(id, listed(waiting));
    }, RETRY_MS);
  };

  const finish = (reply: ScanReply | null, why: string): void => {
    const done = running;
    if (done === null) return;
    running = null;
    clearTimeout(done.deadline);
    const live = sessions.get(done.id);
    if (live !== undefined) {
      if (reply === null || !reply.ok) {
        console.error(`draft of ${live.dir}: ${reply === null ? why : reply.message}`);
        pause(live, "follow-me could not read the working tree");
      } else {
        if (live.gitDir === null) {
          live.gitDir = reply.gitDir;
          live.watch?.addGitDir(reply.gitDir);
        }
        if (reply.change !== null) {
          if (reply.fresh) startOver(live, reply.change);
          else tell(live, reply.change);
        }
        if (reply.retry !== null) lookAgain(done.id, live, reply.retry.paths);
      }
    }
    if (done.settling.length > 0) {
      const copy = reply?.ok === true && reply.retry === null ? reply.snapshot : undefined;
      const snapshot = live === undefined || copy === undefined ? null : snapshotOf(live, copy);
      for (const resolve of done.settling) resolve(snapshot);
    }
    dispatch();
  };

  const start = (): Worker => {
    const made = new Worker(WORKER);
    made.on("message", (reply: ScanReply) => {
      if (worker === made && reply.job === running?.job) finish(reply, "");
    });
    const lost = (why: string): void => {
      if (worker !== made) return;
      discard();
      finish(null, why);
    };
    made.on("error", (error) => lost(error instanceof Error ? error.message : String(error)));
    made.on("exit", () => lost("the worker stopped"));
    // Drafts never keep the server alive on their own.
    made.unref();
    return made;
  };

  /** One job at a time, so a deadline times the job and not the queue before it. */
  const dispatch = (): void => {
    if (running !== null || closed) return;
    for (const [id, live] of sessions) {
      const { pending } = live;
      if (pending === null) continue;
      live.pending = null;
      jobs += 1;
      const deadline = setTimeout(() => {
        discard();
        finish(null, "the worker took too long");
      }, options.jobMs ?? JOB_MS);
      running = { id, job: jobs, deadline, settling: live.settling.splice(0) };
      const request: ScanRequest = {
        type: "scan",
        job: jobs,
        key: id,
        dir: live.dir,
        version: live.version,
        paths: listed(pending),
        snapshot: running.settling.length > 0,
      };
      worker ??= start();
      worker.postMessage(request);
      // Next time this session waits behind the others.
      sessions.delete(id);
      sessions.set(id, live);
      return;
    }
  };

  const enqueue = (id: SessionId, paths: readonly RepoPath[] | null): void => {
    const live = sessions.get(id);
    if (live === undefined) return;
    live.pending = joined(live.pending, paths);
    dispatch();
  };

  const giveUp = (waiting: readonly Settling[]): void => {
    for (const resolve of waiting) resolve(null);
  };

  /** The worker's copy under the numbers the pages were told it by. */
  const snapshotOf = (live: Live, copied: Copy): DraftSnapshot | null => {
    const { view, ...copy } = copied;
    if (view === null) return null;
    const { rev, content } = live;
    return { ...copy, draft: { ...view, rev, content } };
  };

  const unfollow = (live: Live): void => {
    live.watch?.close();
    live.watch = null;
    clearTimeout(live.retry);
    live.retry = undefined;
    live.again = null;
  };

  /** Watches the tree; the git folder is added once a read has found it. */
  const follow = (id: SessionId, live: Live): void => {
    // The session folder is <root>/.follow-me/<branch>.
    live.watch = watchTree(dirname(dirname(live.dir)), live.gitDir, (paths) => enqueue(id, paths), {
      settleMs: SETTLE_MS,
      ceilingMs: CEILING_MS,
      sweepMs: SWEEP_MS,
      recursive: RECURSIVE,
    });
  };

  return {
    watch: (session, send) => {
      const live = sessions.get(session.id) ?? {
        dir: session.dir,
        version: session.version,
        pages: new Set(),
        watch: null,
        gitDir: null,
        pending: null,
        files: new Map(),
        state: null,
        rev: 0,
        // Never a number an earlier server used for another draft.
        content: Date.now(),
        settling: [],
        linger: undefined,
        retry: undefined,
        again: null,
      };
      sessions.set(session.id, live);
      clearTimeout(live.linger);
      live.pages.add(send);
      // The page may have read the state before this stream opened; give it what there is.
      if (live.state !== null) send({ ...live.state, gone: [], prevRev: 0 });
      if (live.watch === null) follow(session.id, live);
      enqueue(session.id, null);
      return () => {
        live.pages.delete(send);
        if (live.pages.size > 0) return;
        live.linger = setTimeout(() => unfollow(live), LINGER_MS);
        live.linger.unref();
      };
    },
    view: (id) => sessions.get(id)?.state ?? null,
    nudge: (id) => {
      const live = sessions.get(id);
      if (live?.state === null || live === undefined) return;
      const { rev: _rev, content: _content, places: _places, files: _files, ...view } = live.state;
      tell(live, { ...view, files: [], gone: [] }, false);
    },
    move: (id, version) => {
      const live = sessions.get(id);
      if (live === undefined) return;
      live.version = version;
      live.files.clear();
      live.state = null;
      if (live.pages.size > 0) enqueue(id, null);
    },
    settle: (id) =>
      new Promise((resolve) => {
        const live = sessions.get(id);
        if (live === undefined || closed) return resolve(null);
        live.settling.push(resolve);
        enqueue(id, null);
      }),
    drop: (id) => {
      const live = sessions.get(id);
      if (live === undefined) return;
      clearTimeout(live.linger);
      unfollow(live);
      giveUp(live.settling.splice(0));
      sessions.delete(id);
      const request: CloseRequest = { type: "close", key: id };
      worker?.postMessage(request);
    },
    close: async () => {
      closed = true;
      for (const live of sessions.values()) {
        clearTimeout(live.linger);
        unfollow(live);
        giveUp(live.settling.splice(0));
      }
      sessions.clear();
      if (running !== null) {
        clearTimeout(running.deadline);
        giveUp(running.settling);
      }
      running = null;
      const old = worker;
      worker = null;
      await old?.terminate();
    },
  };
}
