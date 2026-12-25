// What committing the draft would do, read off the page: which commits change, what has no commit
// yet and what is only named. And the request the reader's answers make. Pure.

import { asText } from "./bytes.ts";
import { titleOf } from "./commit.ts";
import type { PageDraft, Shown } from "./draft.ts";
import { noMessages } from "./messages.ts";
import { ownership } from "./rows.ts";
import type { DraftName, FinishRequest, Messages, RepoPath, UnitId } from "./wire.ts";

export type PreviewCommit = {
  readonly index: number;
  readonly title: string;
  /** The files whose lines in this commit are drafted. */
  readonly changed: readonly string[];
  /** The draft left it with nothing, so it is dropped. */
  readonly emptied: boolean;
  /** The reader changed its message. */
  readonly reworded: boolean;
  /** An editor holds words for it that are not saved, so they are not in it. */
  readonly unsaved: boolean;
};

export type Preview = {
  /** The draft the reader is looking at, as DraftState.content counts it. */
  readonly content: number;
  /** Messages.rev as the reader saw it. */
  readonly messages: number;
  /** Nothing in the files changed, so only the split gets anything. */
  readonly wordsOnly: boolean;
  /** The plan's commits, which the split gets. */
  readonly commits: readonly PreviewCommit[];
  /** Lines in no commit yet, and a message for one of their own. */
  readonly loose: { readonly files: readonly string[]; readonly suggestion: string } | null;
  /** Files named only that need the reader's word. */
  readonly names: readonly DraftName[];
  /** Files taken out of git and kept on disk, whose removal the page already draws. */
  readonly removed: readonly string[];
};

/** The files each commit has drafted lines in, by commit index. */
function changedBy(shown: Shown): Map<number, Set<string>> {
  const { commits, units } = shown.state;
  const owners = ownership(commits);
  /** The commit that takes all of a unit it names no lines of. */
  const whole = new Map<UnitId, number>(
    commits.flatMap((commit) =>
      commit.refs.flatMap((ref): [UnitId, number][] =>
        ref.select.kind === "rest" ? [[ref.unit, commit.index]] : [],
      ),
    ),
  );
  const changed = new Map<number, Set<string>>();
  for (const unit of units) {
    if (unit.kind !== "hunk") continue;
    for (const i of shown.drafted.get(unit.id) ?? []) {
      const line = unit.body[i];
      if (line === undefined || line.op === " ") continue;
      const commit = owners.get(unit.id)?.get(line.change) ?? whole.get(unit.id);
      if (commit === undefined) continue;
      changed.set(commit, (changed.get(commit) ?? new Set()).add(unit.path));
    }
  }
  return changed;
}

// Read as text, since it goes into a commit message.
const name = (path: string): string => asText(path.slice(path.lastIndexOf("/") + 1));

/** A first try at a message for lines no commit has: what the files are, never what they mean. */
function suggested(files: readonly string[], fresh: boolean): string {
  const verb = fresh ? "Add" : "Update";
  if (files.length === 0 || files.length > 2) return `${verb} ${files.length} files`;
  return `${verb} ${files.map(name).join(" and ")}`;
}

/**
 * What has no commit: the drafted lines the page shows so, and the files named only that the
 * reader is committing although no commit of the plan has them.
 */
function looseOf(shown: Shown, named: Answers["named"]): Preview["loose"] {
  const units = new Map(shown.state.units.map((unit) => [unit.id, unit]));
  const refs = shown.unplaced === null ? [] : (shown.state.commits[shown.unplaced]?.refs ?? []);
  const taken = refs.flatMap((ref) => {
    const unit = units.get(ref.unit);
    return unit === undefined ? [] : [unit];
  });
  const planned = new Set(shown.base.units.map((unit) => String(unit.path)));
  const unheld = [...named].flatMap(([path, commit]) =>
    commit && !planned.has(path) ? [path] : [],
  );
  const files = [...new Set([...taken.map((unit) => String(unit.path)), ...unheld])].sort();
  if (files.length === 0) return null;
  const fresh =
    unheld.length === 0 &&
    taken.every((unit) => unit.kind !== "hunk" || unit.body.every((line) => line.op === "+"));
  return { files, suggestion: suggested(files, fresh) };
}

/**
 * Null while there is nothing to read. named is what the reader said of files named only. A clean
 * tree has no draft, and a changed message alone is still something to commit.
 */
export function previewOf(
  shown: Shown,
  named: Answers["named"] = new Map(),
  messages: Messages = noMessages(shown.state.version),
  unsaved: ReadonlySet<number> = new Set(),
): Preview | null {
  const { draft } = shown;
  const reworded = new Set(messages.edits.flatMap((e) => (e.commit === null ? [] : [e.commit])));
  if (draft?.state === "paused") return null;
  if (draft === null && reworded.size === 0) return null;
  const changed = changedBy(shown);
  const commits = shown.base.commits.map((_, index) => ({
    index,
    title: titleOf(shown.state.commits[index]?.message ?? ""),
    changed: [...(changed.get(index) ?? [])].sort(),
    emptied: shown.emptied.has(index),
    reworded: reworded.has(index),
    unsaved: unsaved.has(index),
  }));
  const loose = looseOf(shown, named);
  const names = draft?.names ?? [];
  const drawn = (name: DraftName) => name.why === "removed" && draft?.files.has(name.path) === true;
  return {
    content: draft?.content ?? 0,
    messages: messages.rev,
    wordsOnly: shown.total === 0 && names.length === 0 && reworded.size > 0,
    commits,
    loose,
    names: names.filter((name) => !drawn(name)),
    removed: names.filter(drawn).map((name) => String(name.path)),
  };
}

/** The files that differ between the draft the reader opened the dialog on and the one now. */
export function changedSince(opened: PageDraft, now: PageDraft): readonly string[] {
  const files = [...new Set([...opened.files.keys(), ...now.files.keys()])].filter(
    (path) => opened.files.get(path) !== now.files.get(path),
  );
  const said = (draft: PageDraft) => new Set(draft.names.map((n) => `${n.path}\0${n.why}`));
  const [was, is] = [said(opened), said(now)];
  const names = [...was, ...is].flatMap((name) =>
    was.has(name) && is.has(name) ? [] : [name.slice(0, name.indexOf("\0"))],
  );
  return [...new Set([...files, ...names])].sort();
}

export type Answers = {
  /** The commit loose lines go into, or a new one. */
  readonly into: number | "new";
  /** The new one's message; null while the suggestion stands. */
  readonly message: string | null;
  /** Each tracked file named only that the reader decided on: true commits it. */
  readonly named: ReadonlyMap<string, boolean>;
  /** The reader said to leave out what git does not know. */
  readonly leaveUntracked: boolean;
};

export const NO_ANSWERS: Answers = {
  into: "new",
  message: null,
  named: new Map(),
  leaveUntracked: false,
};

/** The request the answers make, or null while something is still unanswered. */
export function requestOf(preview: Preview, answers: Answers): FinishRequest | null {
  const include: RepoPath[] = [];
  const leaveOut: RepoPath[] = [];
  for (const { path, why } of preview.names) {
    const left = answers.leaveUntracked ? false : undefined;
    const chosen = why === "untracked" ? left : answers.named.get(path);
    if (chosen === undefined) return null;
    (chosen ? include : leaveOut).push(path);
  }
  let loose: FinishRequest["loose"] = null;
  if (preview.loose !== null) {
    const message = (answers.message ?? preview.loose.suggestion).trim();
    if (answers.into === "new" && message === "") return null;
    loose = answers.into === "new" ? { message } : { into: answers.into };
  }
  const { content, messages } = preview;
  return { content, messages, include, leaveOut, loose };
}
