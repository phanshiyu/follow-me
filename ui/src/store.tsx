import {
  createContext,
  type ReactNode,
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
import { stableKeys, titleOf } from "./lib/commit.ts";
import { type Coverage, type PageCoverage, pageCoverage } from "./lib/coverage.ts";
import { createStore, memoBy, type Store, useSelect } from "./lib/external.ts";
import { applyEvent } from "./lib/live.ts";
import { type LineNumber, lineNumbers, ownership } from "./lib/rows.ts";
import { scrollSettled } from "./lib/scroll.ts";
import { type Notice, noticeOf, unreadOf } from "./lib/unread.ts";
import type { AgentPresence, ServerEvent, State, Unit, UnitId } from "./lib/wire.ts";

/** A write that failed where no one claimed it: shown as an error toast with Retry. */
export type Failure = {
  readonly id: number;
  readonly message: string;
  /** Runs the same write again; the failure goes away when it is retried or dismissed. */
  readonly retry: () => Promise<boolean>;
};

/** What the page holds about the review, replaced piece by piece as events arrive. */
type Data = {
  readonly state: State;
  readonly ended: boolean;
  readonly failures: readonly Failure[];
  readonly reconnecting: boolean;
  readonly arrived: string | null;
  readonly events: readonly ServerEvent[];
  readonly seen: ReadonlySet<string>;
  readonly coverage: Coverage | null;
  readonly agent: AgentPresence | null;
  readonly pickedUp: ReadonlySet<string>;
};

/** The review as components read it. */
export type ReviewView = {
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
  /** Failed writes no one claimed, oldest first, until retried or dismissed. */
  readonly failures: readonly Failure[];
  /** The one-line notice that a new plan version arrived, until the reviewer dismisses it. */
  readonly arrived: string | null;
  /** Every event so far that told the reviewer something, for toasts and the unread badge. */
  readonly events: readonly ServerEvent[];
  /** What the agent said that the reviewer has not looked at yet. */
  readonly unread: readonly Notice[];
  /** The last test run handed over, null until one arrives. */
  readonly coverage: Coverage | null;
  /** Whether an agent is listening, or null when the server does not say. */
  readonly agent: AgentPresence | null;
  /** Threads an agent has been handed and not answered. */
  readonly pickedUp: ReadonlySet<string>;
};

/** What components do to the review. The same object for as long as the page lives. */
export type ReviewActions = {
  /**
   * Runs one API call and says whether it went through. A failure goes to whoever claimed it with
   * `reportingTo` while the call started, such as the comment box that sent it, else to
   * `failures`.
   */
  run(action: () => Promise<unknown>): Promise<boolean>;
  dismissFailure(id: number): void;
  /** Reads the state afresh; `arrived` names a new plan version to announce along with it. */
  refresh(arrived?: string): Promise<void>;
  dismissArrived(): void;
  markSeen(keys: readonly string[]): void;
};

type Review = { readonly store: Store<Data>; readonly actions: ReviewActions };

const ReviewContext = createContext<Review | null>(null);

function useReviewStore(): Review {
  const review = useContext(ReviewContext);
  if (review === null) throw new Error("useReview outside ReviewProvider");
  return review;
}

const unreadFor = memoBy(
  (data: Data) => [data.seen, data.events],
  (data) => unreadOf(data.seen, data.events),
);

const viewOf = memoBy(
  (data: Data) => [data],
  (data): ReviewView => ({
    state: data.state,
    ended: data.ended,
    error: null,
    reconnecting: data.reconnecting,
    failures: data.failures,
    arrived: data.arrived === null ? null : arrival(data.state.version, data.state.carried ?? []),
    events: data.events,
    unread: unreadFor(data),
    coverage: data.coverage,
    // A server that is down or done has no one listening; the page says it does not know.
    agent: data.ended || data.reconnecting ? null : data.agent,
    pickedUp: data.pickedUp,
  }),
);

/**
 * The whole review. The component renders again on every change, so this is for the few that
 * show many parts of it; a hunk, a commit or a card takes its slice with `useReviewSelect`.
 */
export function useReview(): ReviewView & ReviewActions {
  const { store, actions } = useReviewStore();
  const view = useSelect(store, viewOf);
  return useMemo(() => ({ ...view, ...actions }), [view, actions]);
}

/** One slice of the review; the component renders again only when the slice changes. */
export function useReviewSelect<S>(
  select: (view: ReviewView) => S,
  same?: (a: S, b: S) => boolean,
): S {
  const { store } = useReviewStore();
  return useSelect(store, (data) => select(viewOf(data)), same);
}

/** The review's actions, without reading it. */
export function useActions(): ReviewActions {
  return useReviewStore().actions;
}

/** Reads the review when called, for handlers that must not render when it changes. */
export function useReviewNow(): () => ReviewView {
  const { store } = useReviewStore();
  return useMemo(() => () => viewOf(store.get()), [store]);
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

/** A pickup frame off the stream, or null when it is not one this page understands. */
function pickupOf(data: string): ReadonlySet<string> | null {
  try {
    const raw: unknown = JSON.parse(data);
    if (typeof raw !== "object" || raw === null || !("ids" in raw)) return null;
    return Array.isArray(raw.ids) ? new Set(raw.ids.filter((id) => typeof id === "string")) : null;
  } catch {
    return null;
  }
}

/** A presence frame off the stream, or null when it is not one this page understands. */
export function presenceOf(data: string): AgentPresence | null {
  try {
    const raw: unknown = JSON.parse(data);
    if (typeof raw !== "object" || raw === null) return null;
    const listening = "listening" in raw ? raw.listening : undefined;
    const since = "since" in raw ? raw.since : undefined;
    const rested = "rested" in raw && raw.rested === true;
    return typeof listening === "boolean" && typeof since === "string"
      ? { listening, since, ...(rested ? { rested } : {}) }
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
  scrollSettled(section, () => section.getBoundingClientRect().top - HEADER_PX - at.offset);
}

/**
 * Holds the session state and keeps it live over the event stream. Writes go through `run` and
 * come back as events, so the page never patches its own copy after a write. The state sits in a
 * store outside React: the provider renders again only for a new plan version or the end.
 */
export function ReviewProvider({ initial, children }: { initial: State; children: ReactNode }) {
  const [review] = useState((): Review => createReview(initial));
  const { store, actions } = review;
  const version = useSelect(store, (data) => data.state.version);
  const ended = useSelect(store, (data) => data.ended);
  const keep = useRef<{ title: string; offset: number } | null>(null);

  const loadCoverage = useMemo(
    () => () => {
      // Without coverage the page reads as before, so a failed fetch only leaves the marks off.
      api
        .coverage()
        .then((coverage) => store.set((data) => ({ ...data, coverage })))
        .catch(() => undefined);
    },
    [store],
  );
  useEffect(loadCoverage, [loadCoverage]);

  useEffect(() => {
    if (ended) return;
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const set = (patch: Partial<Data>) => store.set((data) => ({ ...data, ...patch }));
    const connect = () => {
      // presence=1 asks for `agent` frames, which also tells the server this follower is a page.
      source = new EventSource(
        `${sessionPrefix}/api/events/stream?since=${store.get().state.seq}&presence=1`,
      );
      source.addEventListener("agent", (message) => {
        if (!(message instanceof MessageEvent) || typeof message.data !== "string") return;
        const presence = presenceOf(message.data);
        if (presence !== null) set({ agent: presence });
      });
      source.addEventListener("pickup", (message) => {
        if (!(message instanceof MessageEvent) || typeof message.data !== "string") return;
        const ids = pickupOf(message.data);
        if (ids !== null) set({ pickedUp: ids });
      });
      source.onmessage = (message: MessageEvent<string>) => {
        const event: ServerEvent = JSON.parse(message.data);
        store.set((data) => ({
          ...data,
          state: applyEvent(data.state, event),
          events: noticeOf(event) === null ? data.events : [...data.events, event],
        }));
        const shown = store.get().state;
        if (event.type === "version") {
          keep.current = topCommit(shown);
          void actions.refresh(`v${event.version}`);
        }
        // The new version's checks can finish before the page has read that version.
        if (event.type === "checks" && event.version > shown.version) void actions.refresh();
        // A new version can move the tip, which changes which files are stale.
        if (event.type === "coverage" || event.type === "version") loadCoverage();
        if (event.type === "ended") set({ ended: true });
      };
      source.onopen = () => set({ reconnecting: false });
      source.onerror = () => {
        if (stopped) return;
        set({ reconnecting: true });
        // The browser retries a dropped stream itself; a closed one needs us. Either way the
        // server may have restarted, so read state afresh once it answers on this URL again.
        if (source?.readyState !== EventSource.CLOSED) return;
        const attempt = () => {
          actions
            .refresh()
            .then(() => {
              // A restarted server does not replay coverage events, so read it afresh too.
              loadCoverage();
              set({ reconnecting: false });
              connect();
            })
            .catch((failure: unknown) => {
              // The session is gone for good; a server that is merely down is waited for.
              if (failure instanceof ApiError && failure.status === 404) set({ ended: true });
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
  }, [ended, store, actions, loadCoverage]);

  // The page shows the swapped plan in the same place: the commit that was at the top stays there.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the plan version changes
  useLayoutEffect(() => {
    const at = keep.current;
    keep.current = null;
    if (at !== null) restoreTop(store.get().state, at);
  }, [version]);

  return <ReviewContext value={review}>{children}</ReviewContext>;
}

function createReview(initial: State): Review {
  const store = createStore<Data>({
    state: initial,
    ended: false,
    failures: [],
    reconnecting: false,
    arrived: null,
    events: [],
    seen: new Set(),
    coverage: null,
    agent: initial.agent ?? null,
    pickedUp: new Set(initial.pickedUp),
  });
  const set = (next: (data: Data) => Partial<Data>) =>
    store.set((data) => ({ ...data, ...next(data) }));
  let failed = 0;
  const dismissFailure = (id: number) =>
    set((data) => ({ failures: data.failures.filter((f) => f.id !== id) }));
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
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
      failed += 1;
      const id = failed;
      const retry = () => {
        dismissFailure(id);
        return run(action);
      };
      set((data) => ({ failures: [...data.failures, { id, message, retry }] }));
      return false;
    }
  };
  const actions: ReviewActions = {
    run,
    dismissFailure,
    // One change for the state and its banner, so what keeps the reader's place sees both.
    refresh: async (arrived) => {
      const fresh = await api.state();
      set(() => ({
        state: fresh,
        agent: fresh.agent ?? null,
        pickedUp: new Set(fresh.pickedUp),
        ...(arrived === undefined ? {} : { arrived }),
      }));
    },
    dismissArrived: () => set(() => ({ arrived: null })),
    markSeen: (keys) =>
      store.set((data) =>
        keys.every((k) => data.seen.has(k))
          ? data
          : { ...data, seen: new Set([...data.seen, ...keys]) },
      ),
  };
  return { store, actions };
}

export type Derived = {
  readonly units: ReadonlyMap<UnitId, Unit>;
  readonly owners: ReadonlyMap<UnitId, ReadonlyMap<number, number>>;
  readonly numbers: ReadonlyMap<UnitId, readonly LineNumber[]>;
};

export const derivedOf = memoBy(
  (state: State) => [state.units, state.commits],
  (state): Derived => ({
    units: new Map(state.units.map((u) => [u.id, u])),
    owners: ownership(state.commits),
    numbers: lineNumbers(state.units),
  }),
);

/**
 * Whether an agent is listening to this review right now, or null when the server does not say
 * (an older server) or the review ended. The header pill and the waiting line read it.
 */
export function useAgent(): AgentPresence | null {
  return useReviewSelect((view) => view.agent);
}

/** The key that stays with the commit at this index across plan versions; see stableKeys. */
export function useCommitKey(index: number): string {
  return useReviewSelect((view) => stableKeys(view.state.commits)[index] ?? "");
}

/** Lookups that change only with the plan, not with every comment. */
export function useDerived(): Derived {
  return useReviewSelect((view) => derivedOf(view.state));
}

const coverageDataOf = memoBy(
  (view: ReviewView) => [view.coverage, view.state.commits, view.state.units],
  ({ coverage, state }): PageCoverage | null => {
    if (coverage === null) return null;
    const { units, owners, numbers } = derivedOf(state);
    return pageCoverage(coverage, state.commits, units, owners, numbers);
  },
);

/** The run laid over the page, or null when there is none. */
export function useCoverageData(): PageCoverage | null {
  return useReviewSelect(coverageDataOf);
}

export const answersOf = memoBy(
  (state: State) => [state.previous, state.resolved, state.commits, state.carried],
  (state) =>
    answerCards(
      state.previous,
      state.resolved,
      state.commits,
      new Set((state.carried ?? []).map((c) => c.comment.id)),
    ),
);

/** The previous version's questions, each placed where its answer now lives. */
export function useAnswers(): readonly AnswerCard[] {
  return useReviewSelect((view) => answersOf(view.state));
}

export const placementsOf = memoBy(
  (state: State) => [state.previous, state.carried, state.commits, state.units],
  placeCarried,
);

/** The previous version's threads, each placed in the current plan. */
export function usePlacements(): readonly Placement[] {
  return useReviewSelect((view) => placementsOf(view.state));
}
