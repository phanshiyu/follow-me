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
import {
  applyFrame,
  compose,
  draftOf,
  nextSlice,
  type PageDraft,
  type Shown,
} from "./lib/draft.ts";
import { createStore, memoBy, type Store, useSelect } from "./lib/external.ts";
import { filesOnScreen, holdPlace } from "./lib/hold.ts";
import { applyEvent } from "./lib/live.ts";
import { noMessages, withMessages } from "./lib/messages.ts";
import { type LineNumber, lineNumbers, ownership, widestNumbers } from "./lib/rows.ts";
import { scrollSettled } from "./lib/scroll.ts";
import { type Notice, noticeOf, unreadOf } from "./lib/unread.ts";
import type {
  AgentPresence,
  DraftFrame,
  FinishStatus,
  Messages,
  ServerEvent,
  State,
  Unit,
  UnitId,
} from "./lib/wire.ts";

/** A write that failed where no one claimed it: shown as an error toast with Retry. */
export type Failure = {
  readonly id: number;
  readonly message: string;
  /** Runs the same write again; the failure goes away when it is retried or dismissed. */
  readonly retry: () => Promise<boolean>;
};

/** What the page holds about the review, replaced piece by piece as events arrive. */
type Data = {
  /** The plan with the draft in it; the plan alone is shown.base. */
  readonly shown: Shown;
  /** follow-me was updated under this tab, so its script is older than the server. */
  readonly upgraded: boolean;
  readonly ended: boolean;
  readonly failures: readonly Failure[];
  readonly reconnecting: boolean;
  readonly arrived: string | null;
  /** How the last commit of the draft stands. */
  readonly finish: FinishStatus | null;
  readonly events: readonly ServerEvent[];
  readonly seen: ReadonlySet<string>;
  readonly coverage: Coverage | null;
  readonly agent: AgentPresence | null;
  readonly pickedUp: ReadonlySet<string>;
  readonly messages: Messages;
};

/** The review as components read it. */
export type ReviewView = {
  readonly state: State;
  readonly shown: Shown;
  readonly upgraded: boolean;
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
  /** How the last commit of the draft stands, or null when none was asked for. */
  readonly finish: FinishStatus | null;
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
  /** Messages changed on the page and the rewrites asked for; `state` already says the changes. */
  readonly messages: Messages;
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
  /** Takes what the server answered or streamed about messages. */
  heard(messages: Messages): void;
  /** Takes one draft frame off the stream, reading everything again when one was missed. */
  draft(frame: DraftFrame): void;
  /** Hears each change of what is shown before the page draws it, to carry a pick across. */
  onShown(listener: (before: Shown, after: Shown) => void): () => void;
};

/** The same words, so nothing that reads them is drawn again. */
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

type Review = {
  readonly store: Store<Data>;
  readonly actions: ReviewActions;
  /** Puts the reader back where they were, once the page has drawn what is now shown. */
  readonly drawn: (shown: Shown) => void;
};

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
    state: withMessages(data.shown, data.messages.edits).state,
    shown: withMessages(data.shown, data.messages.edits),
    messages: data.messages,
    upgraded: data.upgraded,
    ended: data.ended,
    error: null,
    reconnecting: data.reconnecting,
    failures: data.failures,
    arrived:
      data.arrived === null
        ? null
        : arrival(data.shown.state.version, data.shown.state.carried ?? []),
    finish: data.finish,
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
  const { store, actions, drawn } = review;
  // Its children are the same element whatever it reads, so only the effect below runs.
  const shown = useSelect(store, (data) => data.shown);
  useLayoutEffect(() => drawn(shown), [shown, drawn]);
  const version = useSelect(store, (data) => data.shown.state.version);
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
        `${sessionPrefix}/api/events/stream?since=${store.get().shown.base.seq}&presence=1`,
      );
      source.addEventListener("draft", (message) => {
        if (!(message instanceof MessageEvent) || typeof message.data !== "string") return;
        const frame: DraftFrame = JSON.parse(message.data);
        actions.draft(frame);
      });
      source.addEventListener("finish", (message) => {
        if (!(message instanceof MessageEvent) || typeof message.data !== "string") return;
        const finish: FinishStatus = JSON.parse(message.data);
        set({ finish });
      });
      source.addEventListener("agent", (message) => {
        if (!(message instanceof MessageEvent) || typeof message.data !== "string") return;
        const presence = presenceOf(message.data);
        if (presence !== null) set({ agent: presence });
      });
      source.addEventListener("messages", (message) => {
        if (!(message instanceof MessageEvent) || typeof message.data !== "string") return;
        actions.heard(JSON.parse(message.data));
      });
      source.addEventListener("pickup", (message) => {
        if (!(message instanceof MessageEvent) || typeof message.data !== "string") return;
        const ids = pickupOf(message.data);
        if (ids !== null) set({ pickedUp: ids });
      });
      source.onmessage = (message: MessageEvent<string>) => {
        const event: ServerEvent = JSON.parse(message.data);
        // A request the reader made shows through the messages frame.
        if (event.type === "request") return;
        store.set((data) => ({
          ...data,
          shown: compose(applyEvent(data.shown.base, event), data.shown.draft, data.shown),
          events: noticeOf(event) === null ? data.events : [...data.events, event],
        }));
        const shown = store.get().shown.state;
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
      source.onopen = () => {
        // A server that came back may be another follow-me's, and its draft starts over. It knows
        // of no commit under way, and says so again if it does.
        if (store.get().reconnecting) {
          set({ finish: null });
          void actions.refresh().catch(() => undefined);
        }
        set({ reconnecting: false });
      };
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
    if (at !== null) restoreTop(store.get().shown.state, at);
  }, [version]);

  return <ReviewContext value={review}>{children}</ReviewContext>;
}

/** The plan of a state, with the draft it carried laid over it. */
function shownOf(state: State, draft: PageDraft | null, before: Shown | null): Shown {
  const { draft: _draft, ...base } = state;
  return compose(base, draft, before);
}

function createReview(initial: State): Review {
  const store = createStore<Data>({
    shown: shownOf(initial, initial.draft ? draftOf(initial.draft) : null, null),
    upgraded: false,
    ended: false,
    failures: [],
    reconnecting: false,
    arrived: null,
    finish: initial.finish ?? null,
    events: [],
    seen: new Set(),
    coverage: null,
    agent: initial.agent ?? null,
    pickedUp: new Set(initial.pickedUp),
    messages: initial.messages ?? noMessages(initial.version),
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
  const listeners = new Set<(before: Shown, after: Shown) => void>();
  let held: (() => void) | null = null;
  /** The draft as the server last told it, while some of it is still to be drawn. */
  let target: PageDraft | null = null;
  /** Whether a draw is on its way. */
  let drawing = false;
  /**
   * Draws towards the latest draft, a slice at a time. Working out what changed and drawing it
   * are each a task of their own, so a press gets in between and neither holds the page long.
   */
  const step = () => {
    const goal = target;
    if (goal === null) {
      drawing = false;
      return;
    }
    const from = store.get().shown;
    const slice = nextSlice(from, goal, filesOnScreen);
    const next = compose(from.base, slice, from);
    setTimeout(() => {
      // A newer plan may have been drawn since, which leaves nothing of this to do.
      if (target !== null) {
        const now = store.get().shown;
        show(from === now ? next : compose(now.base, slice, now));
        if (target === goal && slice === goal) target = null;
      }
      setTimeout(step, 0);
    }, 0);
  };
  /** Puts a new plan or draft on the page without moving the reader. */
  const show = (next: Shown, patch: Partial<Data> = {}) => {
    const before = store.get().shown;
    held ??= holdPlace();
    for (const listener of listeners) listener(before, next);
    store.set((data) => ({ ...data, ...patch, shown: next }));
  };
  // In the next frame's callback: before it is painted, and in a task of its own, since
  // measuring lays the page out.
  const drawn = (shown: Shown) => {
    // The first draw of a page, and one already overtaken, have no place to put back.
    if (held === null || shown !== store.get().shown) return;
    requestAnimationFrame(() => {
      held?.();
      held = null;
    });
  };
  const actions: ReviewActions = {
    run,
    dismissFailure,
    onShown: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    draft: (frame) => {
      const draft = applyFrame(target ?? store.get().shown.draft, frame);
      if (draft === null) {
        void actions.refresh().catch(() => undefined);
        return;
      }
      target = draft;
      if (drawing) return;
      drawing = true;
      setTimeout(step, 0);
    },
    // One change for the state and its banner, so what keeps the reader's place sees both.
    refresh: async (arrived) => {
      const fresh = await api.state();
      // What was read is newer than a draft still being drawn.
      target = null;
      const { shown } = store.get();
      // A server just back has no draft yet; what was last seen stays until it says.
      const samePlan = fresh.planHash === shown.base.planHash;
      const draft = fresh.draft ? draftOf(fresh.draft) : samePlan ? shown.draft : null;
      const next = shownOf(fresh, draft, shown);
      // A plan made by the reader's own commit moved their lines only where they said.
      const { finish } = store.get();
      const theirs =
        fresh.version !== shown.base.version &&
        (finish?.state === "working" ||
          (finish?.state === "done" && finish.version === fresh.version));
      show(theirs ? { ...next, moved: [] } : next, {
        upgraded: store.get().upgraded || (initial.app !== undefined && fresh.app !== initial.app),
        agent: fresh.agent ?? null,
        pickedUp: new Set(fresh.pickedUp),
        messages: fresh.messages ?? noMessages(fresh.version),
        ...(arrived === undefined ? {} : { arrived }),
      });
    },
    dismissArrived: () => set(() => ({ arrived: null })),
    heard: (messages) =>
      set((data) => {
        // Numbered by another plan than the one shown: the read of that plan brings its own.
        if (messages.version !== data.shown.state.version) return {};
        if (same(data.messages, messages)) return {};
        // The same edits stay the same object, so only what a request shows is drawn again.
        const unchanged = same(data.messages.edits, messages.edits);
        return { messages: unchanged ? { ...messages, edits: data.messages.edits } : messages };
      }),
    markSeen: (keys) =>
      store.set((data) =>
        keys.every((k) => data.seen.has(k))
          ? data
          : { ...data, seen: new Set([...data.seen, ...keys]) },
      ),
  };
  return { store, actions, drawn };
}

export type Derived = {
  readonly units: ReadonlyMap<UnitId, Unit>;
  readonly owners: ReadonlyMap<UnitId, ReadonlyMap<number, number>>;
  readonly numbers: ReadonlyMap<UnitId, readonly LineNumber[]>;
  /** The largest line number in each file, by path. */
  readonly widest: ReadonlyMap<string, number>;
};

export const derivedOf = memoBy(
  (state: State) => [state.units, state.commits],
  (state): Derived => {
    const numbers = lineNumbers(state.units);
    return {
      units: new Map(state.units.map((u) => [u.id, u])),
      owners: ownership(state.commits),
      numbers,
      widest: widestNumbers(state.units, numbers),
    };
  },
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

export const coverageDataOf = memoBy(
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
