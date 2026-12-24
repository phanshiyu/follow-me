import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type AnswerCard, answerCards } from "./lib/answers.ts";
import { ApiError, api, sessionPrefix } from "./lib/api.ts";
import { arrival, type Placement, placeCarried } from "./lib/carried.ts";
import { titleOf } from "./lib/commit.ts";
import { type Coverage, type PageCoverage, pageCoverage } from "./lib/coverage.ts";
import { applyEvent } from "./lib/live.ts";
import { type LineNumber, lineNumbers, ownership } from "./lib/rows.ts";
import { type Notice, noticeOf, unreadOf } from "./lib/unread.ts";
import type { AgentPresence, ServerEvent, State, Unit, UnitId } from "./lib/wire.ts";

/** A write that failed where no one claimed it: shown as an error toast with Retry. */
export type Failure = {
  readonly id: number;
  readonly message: string;
  /** Runs the same write again; the failure goes away when it is retried or dismissed. */
  readonly retry: () => Promise<boolean>;
};

type Store = {
  readonly state: State;
  readonly ended: boolean;
  /**
   * A failure that belongs to the page rather than to one action. Writes report where they
   * happened instead (see `reportingTo` and `failures`), so this stays null today; the header's
   * strip shows it, or that the review ended.
   */
  readonly error: string | null;
  /** The server stopped answering; the page keeps its drafts and retries the same URL. */
  readonly reconnecting: boolean;
  /**
   * Runs one API call and says whether it went through. A failure goes to whoever claimed it with
   * `reportingTo` while the call started, such as the comment box that sent it, else to
   * `failures`.
   */
  run(action: () => Promise<unknown>): Promise<boolean>;
  /** Failed writes no one claimed, oldest first, until retried or dismissed. */
  readonly failures: readonly Failure[];
  dismissFailure(id: number): void;
  refresh(): Promise<void>;
  /** The one-line notice that a new plan version arrived, until the reviewer dismisses it. */
  readonly arrived: string | null;
  dismissArrived(): void;
  /** Every event so far that told the reviewer something, for toasts and the unread badge. */
  readonly events: readonly ServerEvent[];
  /** What the agent said that the reviewer has not looked at yet. */
  readonly unread: readonly Notice[];
  markSeen(keys: readonly string[]): void;
  /** The last test run handed over, null until one arrives. */
  readonly coverage: Coverage | null;
  /** Whether an agent is listening, or null when the server does not say. */
  readonly agent: AgentPresence | null;
};

const ReviewContext = createContext<Store | null>(null);

export function useReview(): Store {
  const store = useContext(ReviewContext);
  if (store === null) throw new Error("useReview outside ReviewProvider");
  return store;
}

const RECONNECT_MS = 2000;

/** Hears the failure of a write, with the server's words. */
export type Reporter = (message: string) => void;

let claimed: Reporter | null = null;

/**
 * Runs `start` so that every `run` it begins before its first await reports a failure to
 * `report` instead of the page's error toast. The comment box sends this way, so a failed send
 * shows in the box, beside the words it kept.
 */
export function reportingTo<T>(report: Reporter, start: () => T): T {
  const before = claimed;
  claimed = report;
  try {
    return start();
  } finally {
    claimed = before;
  }
}

function messageOf(failure: unknown): string {
  if (failure instanceof ApiError) return failure.message;
  // fetch rejects with a TypeError when nothing answers.
  if (failure instanceof TypeError) return "the review server did not answer";
  return failure instanceof Error ? failure.message : String(failure);
}

/** A presence frame off the stream, or null when it is not one this page understands. */
export function presenceOf(data: string): AgentPresence | null {
  try {
    const raw: unknown = JSON.parse(data);
    if (typeof raw !== "object" || raw === null) return null;
    const listening = "listening" in raw ? raw.listening : undefined;
    const since = "since" in raw ? raw.since : undefined;
    return typeof listening === "boolean" && typeof since === "string"
      ? { listening, since }
      : null;
  } catch {
    return null;
  }
}
const HEADER_PX = 52;

/** The commit at the top of the viewport by title, and how far below the header its section starts. */
function topCommit(state: State): { title: string; offset: number } | null {
  let found: { title: string; offset: number } | null = null;
  for (const section of document.querySelectorAll<HTMLElement>("section[data-commit]")) {
    const top = section.getBoundingClientRect().top;
    const commit = state.commits[Number(section.dataset["commit"])];
    if (commit === undefined) continue;
    if (found !== null && top > HEADER_PX + 1) break;
    found = { title: titleOf(commit.message), offset: top - HEADER_PX };
  }
  return found;
}

function restoreTop(state: State, at: { title: string; offset: number }): void {
  const commit = state.commits.find((c) => titleOf(c.message) === at.title);
  if (commit === undefined) return;
  const section = document.getElementById(`commit-${commit.index + 1}`);
  if (section === null) return;
  window.scrollBy(0, section.getBoundingClientRect().top - HEADER_PX - at.offset);
}

/**
 * Holds the session state and keeps it live over the event stream. Writes go through `run` and
 * come back as events, so the page never patches its own copy after a write.
 */
export function ReviewProvider({ initial, children }: { initial: State; children: ReactNode }) {
  const [state, setState] = useState(initial);
  const [ended, setEnded] = useState(false);
  const [failures, setFailures] = useState<readonly Failure[]>([]);
  const failed = useRef(0);
  const [reconnecting, setReconnecting] = useState(false);
  const [arrived, setArrived] = useState<string | null>(null);
  const [events, setEvents] = useState<readonly ServerEvent[]>([]);
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const [agent, setAgent] = useState<AgentPresence | null>(initial.agent ?? null);
  const seq = useRef(initial.seq);
  seq.current = state.seq;
  const latest = useRef(state);
  latest.current = state;
  const keep = useRef<{ title: string; offset: number } | null>(null);

  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const loadCoverage = useCallback(() => {
    // Without coverage the page reads as before, so a failed fetch only leaves the marks off.
    api
      .coverage()
      .then(setCoverage)
      .catch(() => undefined);
  }, []);
  useEffect(loadCoverage, [loadCoverage]);

  const refresh = useCallback(async () => {
    const fresh = await api.state();
    setState(fresh);
    setAgent(fresh.agent ?? null);
  }, []);

  useEffect(() => {
    if (ended) return;
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const connect = () => {
      // presence=1 asks for `agent` frames, which also tells the server this follower is a page.
      source = new EventSource(
        `${sessionPrefix}/api/events/stream?since=${seq.current}&presence=1`,
      );
      source.addEventListener("agent", (message) => {
        if (!(message instanceof MessageEvent) || typeof message.data !== "string") return;
        const presence = presenceOf(message.data);
        if (presence !== null) setAgent(presence);
      });
      source.onmessage = (message: MessageEvent<string>) => {
        const event: ServerEvent = JSON.parse(message.data);
        setState((current) => applyEvent(current, event));
        if (noticeOf(event) !== null) setEvents((before) => [...before, event]);
        if (event.type === "version") {
          keep.current = topCommit(latest.current);
          void refresh().then(() => setArrived(`v${event.version}`));
        }
        // The new version's checks can finish before the page has read that version.
        if (event.type === "checks" && event.version > latest.current.version) void refresh();
        // A new version can move the tip, which changes which files are stale.
        if (event.type === "coverage" || event.type === "version") loadCoverage();
        if (event.type === "ended") setEnded(true);
      };
      source.onopen = () => setReconnecting(false);
      source.onerror = () => {
        if (stopped) return;
        setReconnecting(true);
        // The browser retries a dropped stream itself; a closed one needs us. Either way the
        // server may have restarted, so read state afresh once it answers on this URL again.
        if (source?.readyState !== EventSource.CLOSED) return;
        const attempt = () => {
          refresh()
            .then(() => {
              // A restarted server does not replay coverage events, so read it afresh too.
              loadCoverage();
              setReconnecting(false);
              connect();
            })
            .catch((failure: unknown) => {
              // The session is gone for good; a server that is merely down is waited for.
              if (failure instanceof ApiError && failure.status === 404) setEnded(true);
              else retry = setTimeout(attempt, RECONNECT_MS);
            });
        };
        retry = setTimeout(attempt, RECONNECT_MS);
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      source?.close();
    };
  }, [ended, refresh, loadCoverage]);

  // The page shows the swapped plan in the same place: the commit that was at the top stays there.
  const version = state.version;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the plan version changes
  useLayoutEffect(() => {
    const at = keep.current;
    keep.current = null;
    if (at !== null) restoreTop(latest.current, at);
  }, [version]);

  const run = useCallback(async (action: () => Promise<unknown>): Promise<boolean> => {
    // Read before the first await: the claim holds only while the caller starts the write.
    const report = claimed;
    try {
      await action();
      return true;
    } catch (failure) {
      const message = messageOf(failure);
      if (report !== null) {
        report(message);
        return false;
      }
      failed.current += 1;
      const id = failed.current;
      const retry = () => {
        setFailures((before) => before.filter((f) => f.id !== id));
        return run(action);
      };
      setFailures((before) => [...before, { id, message, retry }]);
      return false;
    }
  }, []);
  const dismissFailure = useCallback(
    (id: number) => setFailures((before) => before.filter((f) => f.id !== id)),
    [],
  );

  const unread = useMemo(() => unreadOf(seen, events), [seen, events]);
  const markSeen = useCallback(
    (keys: readonly string[]) => setSeen((before) => new Set([...before, ...keys])),
    [],
  );

  const store = useMemo(
    () => ({
      state,
      ended,
      error: null,
      reconnecting,
      run,
      failures,
      dismissFailure,
      refresh,
      arrived: arrived === null ? null : arrival(state.version, state.carried ?? []),
      dismissArrived: () => setArrived(null),
      events,
      unread,
      markSeen,
      coverage,
      // A server that is down or done has no one listening; the page says it does not know.
      agent: ended || reconnecting ? null : agent,
    }),
    [
      state,
      ended,
      reconnecting,
      run,
      failures,
      dismissFailure,
      refresh,
      arrived,
      events,
      unread,
      markSeen,
      coverage,
      agent,
    ],
  );
  return <ReviewContext value={store}>{children}</ReviewContext>;
}

export type Derived = {
  readonly units: ReadonlyMap<UnitId, Unit>;
  readonly owners: ReadonlyMap<UnitId, ReadonlyMap<number, number>>;
  readonly numbers: ReadonlyMap<UnitId, readonly LineNumber[]>;
};

/**
 * Whether an agent is listening to this review right now, or null when the server does not say
 * (an older server) or the review ended. The header pill and the waiting line read it.
 */
export function useAgent(): AgentPresence | null {
  return useReview().agent;
}

/** Lookups that change only with the plan, not with every comment. */
export function useDerived(): Derived {
  const { state } = useReview();
  const { units, commits } = state;
  return useMemo(
    () => ({
      units: new Map(units.map((u) => [u.id, u])),
      owners: ownership(commits),
      numbers: lineNumbers(units),
    }),
    [units, commits],
  );
}

/** The run laid over the page, or null when there is none. */
export function useCoverageData(): PageCoverage | null {
  const { state, coverage } = useReview();
  const { units, owners, numbers } = useDerived();
  return useMemo(
    () =>
      coverage === null ? null : pageCoverage(coverage, state.commits, units, owners, numbers),
    [coverage, state.commits, units, owners, numbers],
  );
}

/** The previous version's questions, each placed where its answer now lives. */
export function useAnswers(): readonly AnswerCard[] {
  const { state } = useReview();
  const { previous, resolved, commits, carried } = state;
  return useMemo(
    () =>
      answerCards(previous, resolved, commits, new Set((carried ?? []).map((c) => c.comment.id))),
    [previous, resolved, commits, carried],
  );
}

/** The previous version's threads, each placed in the current plan. */
export function usePlacements(): readonly Placement[] {
  const { state } = useReview();
  // biome-ignore lint/correctness/useExhaustiveDependencies: placement reads these parts of state
  return useMemo(
    () => placeCarried(state),
    [state.previous, state.carried, state.commits, state.units],
  );
}
