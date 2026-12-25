// Commit messages changed on the page: the kept ones laid over the commits, what is open over
// them, and the words and undo steps this browser holds, so that nothing typed is lost to a closed
// tab, a reload or a new plan. Pure but for localStorage and the tab's lock.

import { sessionPrefix } from "./api.ts";
import type { Shown } from "./draft.ts";
import { sameList } from "./external.ts";
import type { Messages, PlacedEdit, PlanVersion, ProjectedCommit, SuggestionKey } from "./wire.ts";

export const noMessages = (version: PlanVersion): Messages => ({
  rev: 0,
  version,
  moved: {},
  edits: [],
  requests: [],
});

export const VERSIONS: readonly { readonly key: SuggestionKey; readonly label: string }[] = [
  { key: "shorter", label: "Shorter" },
  { key: "plainer", label: "Plainer" },
  { key: "why", label: "Why first" },
];

const reworded = new WeakMap<ProjectedCommit, Map<string, ProjectedCommit>>();

/** The commit saying `message`, the same object each time it is asked for. */
function saying(commit: ProjectedCommit, message: string): ProjectedCommit {
  const known = reworded.get(commit) ?? new Map<string, ProjectedCommit>();
  reworded.set(commit, known);
  const made = known.get(message) ?? { ...commit, message, planned: commit.message };
  known.set(message, made);
  return made;
}

const laid = new WeakMap<Shown, WeakMap<readonly PlacedEdit[], Shown>>();

/** What the page shows with the kept messages in place; untouched commits stay the same object. */
export function withMessages(shown: Shown, edits: readonly PlacedEdit[]): Shown {
  if (edits.length === 0) return shown;
  const byEdits = laid.get(shown) ?? new WeakMap<readonly PlacedEdit[], Shown>();
  laid.set(shown, byEdits);
  const known = byEdits.get(edits);
  if (known !== undefined) return known;
  const now = new Map(
    edits.flatMap((e) => (e.commit === null ? [] : [[e.commit, e.now] as const])),
  );
  const commits = shown.state.commits.map((commit) => {
    const message = now.get(commit.index);
    return message === undefined ? commit : saying(commit, message);
  });
  const made = { ...shown, state: { ...shown.state, commits } };
  byEdits.set(edits, made);
  return made;
}

/** A message as the title line and what follows it. */
export function partsOf(message: string): { readonly title: string; readonly body: string } {
  const [title = "", ...rest] = message.split("\n");
  return { title, body: rest.join("\n").replace(/^\n+/, "") };
}

export function joined(title: string, body: string): string {
  return body.trim() === "" ? title.trim() : `${title.trim()}\n\n${body.replace(/^\n+/, "")}`;
}

/** A commit by its place in one version of the plan. */
export type Place = { readonly version: number; readonly commit: number };

/** Where a place of any earlier version is on this one, or null when that is not known. */
export function placeNow(
  place: Place,
  messages: Pick<Messages, "version" | "moved">,
  count: number,
): number | null {
  const commit =
    place.version === messages.version
      ? place.commit
      : (messages.moved[String(place.version)]?.[place.commit]?.to ?? null);
  return commit !== null && commit < count ? commit : null;
}

/** What an open editor holds, and the commit and message it was opened on. */
export type Wording = Place & {
  readonly title: string;
  readonly body: string;
  readonly was: string;
};

/** An editor's words as stored, and the tab that has them in hand. */
export type Stored = { readonly id: string; readonly tab: string; readonly wording: Wording };

/** A place in a message's title or body, as far as the reader's click told. */
export type Caret = { readonly field: "title" | "body"; readonly at: number };

/**
 * An editor or a sheet of versions open over a commit. It is drawn once, under its key, and moved
 * to wherever a new plan takes its commit, so what is typed and focused in it stays.
 */
export type Layer = { readonly key: string; readonly at: Place } & (
  | {
      readonly mode: "edit";
      readonly wording: Wording;
      readonly caret: Caret | null;
      /** Opened by the reader, who is to type in it, not found again after a reload. */
      readonly asked: boolean;
    }
  | {
      readonly mode: "rewrite";
      /** Down to its tab row, so what it covers can be read. */
      readonly folded: boolean;
      readonly asked: boolean;
      /** The request it shows, once the server has said so. */
      readonly request: string | null;
    }
);

const PREFIX = () => `follow-me:${sessionPrefix}:words:`;

function read(key: string): unknown {
  try {
    const text = localStorage.getItem(key);
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the editor still holds the words while it is open.
  }
}

const fieldsOf = (raw: unknown): ReadonlyMap<string, unknown> =>
  new Map(typeof raw === "object" && raw !== null ? Object.entries(raw) : []);

function parseWording(raw: unknown): Wording | null {
  const fields = fieldsOf(raw);
  const [version, commit] = [fields.get("version"), fields.get("commit")];
  const [title, body, was] = [fields.get("title"), fields.get("body"), fields.get("was")];
  if (typeof version !== "number" || typeof commit !== "number") return null;
  if (typeof title !== "string" || typeof body !== "string" || typeof was !== "string") return null;
  return { version, commit, title, body, was };
}

/** This tab, by a name no other has, a duplicate of it included. */
export const TAB = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const HELD = "follow-me-tab:";

// Held until the page goes, which is how others know its words are in hand.
void navigator.locks?.request(HELD + TAB, () => new Promise<never>(() => {}));

export const saveWording = (id: string, wording: Wording): void =>
  write(PREFIX() + id, { ...wording, tab: TAB });

export const dropWording = (id: string): void => write(PREFIX() + id, null);

/** Every editor's unsent words, newest first. */
export function storedWordings(): Stored[] {
  try {
    const mine = PREFIX();
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(mine))
      .sort()
      .reverse()
      .flatMap((key) => {
        const raw = read(key);
        const wording = parseWording(raw);
        const tab = String(fieldsOf(raw).get("tab") ?? "");
        return wording === null ? [] : [{ id: key.slice(mine.length), tab, wording }];
      });
  } catch {
    return [];
  }
}

/** The other tabs open now. A browser without locks has this one alone. */
export async function otherTabs(): Promise<ReadonlySet<string>> {
  const held = (await navigator.locks?.query())?.held ?? [];
  const names = held.flatMap((lock) => (lock.name?.startsWith(HELD) ? [lock.name] : []));
  return new Set(names.map((name) => name.slice(HELD.length)).filter((tab) => tab !== TAB));
}

/** The words no open tab has in hand, newest first, which this one now takes over. */
export async function claimWordings(): Promise<Stored[]> {
  const claim = async () => {
    const elsewhere = await otherTabs();
    const free = storedWordings().filter((s) => !elsewhere.has(s.tab));
    for (const { id, wording } of free) saveWording(id, wording);
    return free;
  };
  // One tab at a time, so two opened together do not both take the same words.
  return navigator.locks ? navigator.locks.request("follow-me-claim", claim) : claim();
}

let opened = 0;
/** A name for a new editor's words, later than any before it and no other tab's. */
export const newWordingId = (): string => `${Date.now()}-${opened++}-${TAB}`;

/**
 * The open layers as this plan and these requests have them. A layer goes to its commit's new place
 * and is never reordered, since drawing it elsewhere in the list would take the focus from it. An
 * editor whose commit is gone stays where it was. A sheet goes with its request, and a request from
 * before this page was loaded, or from another tab, gets one.
 */
export function settled(
  layers: readonly Layer[],
  messages: Messages,
  count: number,
  dropped: ReadonlySet<string>,
  folded: boolean,
): readonly Layer[] {
  const next: Layer[] = [];
  const at = (commit: number): Place => ({ version: messages.version, commit });
  const taken = (commit: number) => next.some((l) => l.at.commit === commit);
  for (const layer of layers) {
    const home = placeNow(layer.at, messages, count);
    const moved = home === null || layer.at.version === messages.version ? layer.at : at(home);
    if (layer.mode === "edit") {
      next.push(moved === layer.at ? layer : { ...layer, at: moved });
      continue;
    }
    if (home === null) continue;
    const request = messages.requests.find((r) => r.target.commit === home && !dropped.has(r.id));
    // Heard of once and now gone. One just asked for has not been heard of yet.
    if (request === undefined && layer.request !== null) continue;
    const id = request?.id ?? null;
    const same = moved === layer.at && id === layer.request;
    next.push(same ? layer : { ...layer, at: moved, request: id });
  }
  for (const { id, target } of messages.requests) {
    if (dropped.has(id) || taken(target.commit)) continue;
    const where = at(target.commit);
    next.push({ key: id, mode: "rewrite", at: where, folded, asked: false, request: id });
  }
  return sameList(next, layers) ? layers : next;
}

/** One change of a message the reader made: what it said before and after. */
export type Step = Place & { readonly from: string; readonly to: string };

type Steps = { readonly undo: readonly Step[]; readonly redo: readonly Step[] };

const MOST_STEPS = 100;
const STEPS = () => `follow-me:${sessionPrefix}:words-steps`;

function parseSteps(raw: unknown): readonly Step[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): Step[] => {
    const fields = fieldsOf(item);
    const [version, commit] = [fields.get("version"), fields.get("commit")];
    const [from, to] = [fields.get("from"), fields.get("to")];
    if (typeof version !== "number" || typeof commit !== "number") return [];
    return typeof from === "string" && typeof to === "string"
      ? [{ version, commit, from, to }]
      : [];
  });
}

function steps(): Steps {
  const fields = fieldsOf(read(STEPS()));
  return { undo: parseSteps(fields.get("undo")), redo: parseSteps(fields.get("redo")) };
}

/** A change just made, which the reader can take back. */
export function remember(step: Step): void {
  write(STEPS(), { undo: [...steps().undo, step].slice(-MOST_STEPS), redo: [] });
}

/**
 * The newest step still true of its commit: taking back reads `to` and writes `from`, doing again
 * the other way round. `done` moves it to the other stack, once the server has taken the write.
 */
export function takeStep(
  way: "undo" | "redo",
  messages: Pick<Messages, "version" | "moved">,
  commits: readonly ProjectedCommit[],
): {
  readonly commit: ProjectedCommit;
  readonly write: string;
  readonly done: () => void;
} | null {
  const held = steps();
  const from = [...held[way]];
  const other = way === "undo" ? "redo" : "undo";
  for (let step = from.pop(); step !== undefined; step = from.pop()) {
    const home = placeNow(step, messages, commits.length);
    const commit = home === null ? undefined : commits[home];
    const reads = way === "undo" ? step.to : step.from;
    if (commit === undefined || commit.message !== reads) continue;
    const taken = { ...step, version: messages.version, commit: commit.index };
    return {
      commit,
      write: way === "undo" ? step.from : step.to,
      done: () => write(STEPS(), { ...held, [way]: from, [other]: [...held[other], taken] }),
    };
  }
  return null;
}
