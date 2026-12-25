/**
 * One review's commit messages in hand: the edits the reader kept, saved as they change and moved
 * once onto each new plan, and the rewrites asked of the agent, which live only as long as the
 * server does.
 */
import { randomInt } from "node:crypto";
import {
  bounded,
  carried,
  handEdit,
  isRequestId,
  rewriteOf,
  SUGGESTION_KEYS,
  tidy,
  unseen,
} from "./message-text.ts";
import { readMessages, writeMessages } from "./session.ts";
import type {
  AgentRequest,
  MessageCommit,
  MessageEdit,
  Messages,
  Move,
  Moves,
  PlacedEdit,
  PlanVersion,
  RequestId,
  Suggested,
  SuggestionKey,
} from "./types.ts";

/** Rewrites one review may have open at once. */
const MAX_REQUESTS = 5;
const MAX_REASON = 200;
/** Plan versions back that words still in an open editor can be followed from. */
const MAX_MOVES = 50;

/** What the server answers with its status, in words the reader or the agent can act on. */
export class MessageRefusedError extends Error {
  override readonly name = "MessageRefusedError";
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function mint(taken: ReadonlyMap<RequestId, unknown>): RequestId {
  for (;;) {
    let id = "q_";
    for (let i = 0; i < 6; i++) id += "abcdefghijklmnopqrstuvwxyz234567"[randomInt(32)] ?? "a";
    if (isRequestId(id) && !taken.has(id)) return id;
  }
}

const sameText = (a: string, b: string): boolean => tidy(a) === tidy(b);

/** Each commit's place in the plan a finish made; pages says which old one each new one is. */
const placesFrom = (pages: readonly number[], count: number): (number | null)[] =>
  Array.from({ length: count }, (_, i) => {
    const to = pages.indexOf(i);
    return to < 0 ? null : to;
  });

/**
 * Edits moved onto the next plan; one the plan now says is written, and done. Where a finish says
 * which commit is which, that stands even if the commit's files were renamed.
 */
function movedOnto(
  edits: readonly MessageEdit[],
  places: readonly (number | null)[],
  next: readonly MessageCommit[],
  exact: boolean,
): MessageEdit[] {
  return edits.flatMap((edit) => {
    const place = edit.commit === null ? null : (places[edit.commit] ?? null);
    const commit = exact ? place : bounded(place, edit.files, next);
    const there = commit === null ? undefined : next[commit];
    if (there !== undefined && sameText(there.message, edit.now)) return [];
    return [{ ...edit, commit, files: exact && there !== undefined ? there.files : edit.files }];
  });
}

/**
 * Where every commit of each earlier version is now, after the plan `old` of version `from` moved
 * onto `next`. Each place is held to the files its commit had, or after a finish now has.
 */
function followed(
  moved: Moves,
  from: PlanVersion,
  places: readonly (number | null)[],
  old: readonly MessageCommit[],
  next: readonly MessageCommit[],
  exact: boolean,
): Moves {
  const onto = (place: number | null, files: readonly string[]): Move => {
    const to = exact ? place : bounded(place, files, next);
    return { to, files: exact && to !== null ? (next[to]?.files ?? files) : files };
  };
  const table: Record<string, readonly Move[]> = {
    [from]: old.map((commit, i) => onto(places[i] ?? null, commit.files)),
  };
  for (const version of Object.keys(moved).slice(1 - MAX_MOVES)) {
    table[version] = (moved[version] ?? []).map((move) =>
      onto(move.to === null ? null : (places[move.to] ?? null), move.files),
    );
  }
  return table;
}

/**
 * commits are those of the plan version shown, or of its draft, each with the message the plan
 * itself has, never a kept edit. Every method takes them afresh, since a save changes them.
 */
export function messageBook(
  dir: string,
  opened: PlanVersion,
  commitsNow: readonly MessageCommit[],
  changed: () => void,
) {
  const stored = readMessages(dir);
  let version = opened;
  let edits: readonly MessageEdit[] = stored?.edits ?? [];
  let moved: Moves = stored?.moved ?? {};
  // 0 says no edit was ever seen, so a book that opens with some does not start there.
  let rev = edits.length > 0 ? 1 : 0;
  const requests = new Map<RequestId, AgentRequest>();
  /** Nothing to keep until there has been an edit or a move. */
  let used = stored !== null;

  const save = (next: readonly MessageEdit[], commits: readonly MessageCommit[]): void => {
    used = true;
    writeMessages(dir, { version, commits, edits: next, moved });
    edits = next;
    rev += 1;
  };

  // The server can start on a later plan than the edits were saved on, after a crash mid-finish.
  if (stored !== null && stored.version !== opened) {
    const places = carried(stored.commits, commitsNow);
    moved = followed(moved, stored.version, places, stored.commits, commitsNow, false);
    // That finish may have written them: words new to the plan are done, wherever they are.
    const says = (commits: readonly MessageCommit[], words: string) =>
      commits.some((c) => sameText(c.message, words));
    const unwritten = edits.filter((e) => says(stored.commits, e.now) || !says(commitsNow, e.now));
    save(movedOnto(unwritten, places, commitsNow, false), commitsNow);
  }

  /** The edits still to be written, each with what its commit says now. */
  const waiting = (commits: readonly MessageCommit[]): PlacedEdit[] =>
    edits.flatMap((edit): PlacedEdit[] => {
      const there = edit.commit === null ? undefined : commits[edit.commit];
      if (there === undefined) return [{ ...edit, commit: null, planned: null }];
      return sameText(there.message, edit.now) ? [] : [{ ...edit, planned: there.message }];
    });
  const nowAt = (commits: readonly MessageCommit[], index: number): string =>
    waiting(commits).find((e) => e.commit === index)?.now ?? commits[index]?.message ?? "";
  const bare = ({ planned: _, ...edit }: PlacedEdit): MessageEdit => edit;

  const view = (commits: readonly MessageCommit[]): Messages => ({
    rev,
    version,
    moved,
    edits: waiting(commits),
    requests: [...requests.values()],
  });

  /** A commit by its place, which only means something in the plan version the reader saw. */
  const commitAt = (commits: readonly MessageCommit[], index: unknown, seen: unknown): number => {
    if (seen !== version) {
      throw new MessageRefusedError(409, "the plan changed while you were writing; look again");
    }
    if (typeof index === "number" && commits[index] !== undefined) return index;
    throw new MessageRefusedError(400, "there is no such commit");
  };

  return {
    view,
    rev: (): number => rev,
    /**
     * The page moved to `next`. A finish says in `pages` exactly which commit each new one is;
     * any other plan is followed by what the commits hold and say.
     */
    move: (
      to: PlanVersion,
      old: readonly MessageCommit[],
      next: readonly MessageCommit[],
      pages?: readonly number[],
    ): void => {
      const exact = pages !== undefined;
      const places = exact ? placesFrom(pages, old.length) : carried(old, next);
      moved = followed(moved, version, places, old, next, exact);
      version = to;
      const kept = movedOnto(edits, places, next, exact);
      if (used || kept.length > 0) save(kept, next);
      for (const [id, request] of requests) {
        const commit = places[request.target.commit] ?? null;
        if (commit === null || nowAt(next, commit) !== request.message) requests.delete(id);
        else requests.set(id, { ...request, target: { commit } });
      }
      changed();
    },
    /**
     * Keeps `message` for a commit, or with null takes the reader's edit back. `was` is what the
     * reader was looking at, so words changed elsewhere since are never written over unseen.
     * With no commit, null drops an edit that no commit can take, named by its words.
     */
    edit: (commits: readonly MessageCommit[], raw: unknown): Messages => {
      const body = typeof raw === "object" && raw !== null ? raw : {};
      const fields = { commit: null, was: null, message: null, version: null, ...body };
      const { commit: index, was, message } = fields;
      if (typeof was !== "string" || (message !== null && typeof message !== "string")) {
        throw new MessageRefusedError(400, "expected { commit, was, message }");
      }
      const placed = waiting(commits);
      if (index === null) {
        const orphan = placed.find((e) => e.commit === null && e.now === was);
        if (orphan === undefined || message !== null) {
          throw new MessageRefusedError(404, "no such edit");
        }
        save(placed.filter((e) => e !== orphan).map(bare), commits);
        changed();
        return view(commits);
      }
      const commit = commitAt(commits, index, fields.version);
      if (!sameText(nowAt(commits, commit), was)) {
        throw new MessageRefusedError(409, "this message changed while you were writing");
      }
      const others = placed.filter((e) => e.commit !== commit).map(bare);
      if (message === null) save(others, commits);
      else {
        const checked = handEdit(message);
        if ("problem" in checked) throw new MessageRefusedError(400, checked.problem);
        const planned = commits[commit]?.message ?? "";
        const files = commits[commit]?.files ?? [];
        const edit = { commit, files, was: planned, now: checked.message };
        save(sameText(checked.message, planned) ? others : [...others, edit], commits);
      }
      for (const [id, request] of requests) {
        if (
          request.target.commit === commit &&
          !sameText(request.message, nowAt(commits, commit))
        ) {
          requests.delete(id);
        }
      }
      changed();
      return view(commits);
    },
    /** Asks for a rewrite of one commit's message; asking again returns the one that is open. */
    ask: (
      commits: readonly MessageCommit[],
      index: unknown,
      seen: unknown,
    ): { request: AgentRequest; fresh: boolean } => {
      const commit = commitAt(commits, index, seen);
      const open = [...requests.values()].find((r) => r.target.commit === commit);
      if (open !== undefined) return { request: open, fresh: false };
      if (requests.size >= MAX_REQUESTS) {
        throw new MessageRefusedError(429, "keep or drop an open rewrite first");
      }
      const request: AgentRequest = {
        id: mint(requests),
        kind: "rewrite",
        target: { commit },
        message: nowAt(commits, commit),
        picked: false,
        options: {},
      };
      requests.set(request.id, request);
      changed();
      return { request, fresh: true };
    },
    drop: (id: string): void => {
      if (isRequestId(id) && requests.delete(id)) changed();
    },
    pickUp: (ids: readonly unknown[]): void => {
      let news = false;
      for (const id of ids) {
        const request = isRequestId(id) ? requests.get(id) : undefined;
        if (request === undefined || request.picked) continue;
        requests.set(request.id, { ...request, picked: true });
        news = true;
      }
      if (news) changed();
    },
    /** The agent's versions, each checked on its own, so one bad one costs only itself. */
    suggest: (id: string, raw: unknown): Suggested => {
      const request = isRequestId(id) ? requests.get(id) : undefined;
      if (request === undefined) {
        throw new MessageRefusedError(404, "that rewrite was cancelled or is already decided");
      }
      const given = new Map<string, unknown>(Object.entries(Object(raw)));
      const unknown = [...given.keys()].filter((k) => !SUGGESTION_KEYS.some((key) => key === k));
      if (unknown.length > 0 || given.size === 0) {
        throw new MessageRefusedError(400, "expected { shorter?, plainer?, why? }");
      }
      const options = { ...request.options };
      const accepted: SuggestionKey[] = [];
      const refused: Partial<Record<SuggestionKey, string>> = {};
      for (const key of SUGGESTION_KEYS) {
        if (!given.has(key)) continue;
        const value = given.get(key);
        if (typeof value === "object" && value !== null && "failed" in value) {
          const reason = tidy(String(value.failed)).replace(/\s+/g, " ").slice(0, MAX_REASON);
          if (unseen(reason)) refused[key] = "the reason has control or invisible characters";
          else {
            options[key] = { failed: reason || "no version" };
            accepted.push(key);
          }
          continue;
        }
        const checked = rewriteOf(value, request.message);
        const twin = Object.entries(options).some(
          ([other, o]) =>
            other !== key &&
            "message" in checked &&
            "message" in o &&
            o.message === checked.message,
        );
        if ("problem" in checked) refused[key] = checked.problem;
        else if (twin) refused[key] = "it repeats another version";
        else {
          options[key] = checked;
          accepted.push(key);
        }
      }
      requests.set(request.id, { ...request, options });
      changed();
      const missing = SUGGESTION_KEYS.filter((key) => options[key] === undefined);
      return { accepted, refused, missing };
    },
  };
}
