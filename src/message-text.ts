/**
 * The rules for commit messages changed on the page: what a hand edit and an agent's rewrite may
 * be, the trailers and issue references every rewrite keeps, and which commit of a new plan each
 * commit of the last one became. Pure.
 */
import type { LostTrailer, MessageCommit, Original, RequestId, SuggestionKey } from "./types.ts";

export const SUGGESTION_KEYS: readonly SuggestionKey[] = ["shorter", "plainer", "why"];
export const isSuggestionKey = (s: unknown): s is SuggestionKey =>
  SUGGESTION_KEYS.some((key) => key === s);

const REQUEST_ID = /^q_[a-z2-7]{6}$/;
export const isRequestId = (s: unknown): s is RequestId =>
  typeof s === "string" && REQUEST_ID.test(s);

/** A rewrite's title and body limits. A hand edit is the reader's own and only has to be sane. */
export const MAX_TITLE = 72;
export const MAX_BODY = 2000;
export const MAX_BODY_LINES = 30;
export const MAX_HAND_EDIT = 20_000;

export type Checked = { readonly message: string } | { readonly problem: string };

/** Control characters other than newline and tab, and the marks that reorder or hide text. */
const UNSEEN = /[\p{Cc}\p{Zl}\p{Zp}​‪-‮⁠⁦-⁩﻿]/u;
/** The joiners and direction marks that emoji and several scripts are written with. */
const MARKS = /[‌-‏]/;
const JOINERS = new Set(["‌", "‍"]);

/** Line endings made one, spaces at line ends and blank lines at both ends dropped. */
export function tidy(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/^\n+|(?<!\n)\n+$/g, "");
}

export const unseen = (text: string): boolean => UNSEEN.test(text.replace(/[\n\t]/g, " "));

/**
 * In text the reader did not type, a joiner may only sit between two characters outside ASCII, as
 * in an emoji or a Persian word, and a direction mark not at all: either could hide words.
 */
function hidden(text: string): boolean {
  const chars = [...text];
  const joinable = (c: string | undefined) => c !== undefined && (c.codePointAt(0) ?? 0) > 0x7f;
  return chars.some(
    (c, i) =>
      MARKS.test(c) && !(JOINERS.has(c) && joinable(chars[i - 1]) && joinable(chars[i + 1])),
  );
}

/** What the reader typed, as a commit would hold it. */
export function handEdit(raw: string): Checked {
  const message = tidy(raw);
  if (message.trim() === "") return { problem: "a commit needs a message" };
  if (message.length > MAX_HAND_EDIT) return { problem: "that message is too long" };
  if (unseen(message)) return { problem: "that message has characters that do not show" };
  return { message };
}

/**
 * An issue as a footer names one. Every line here is a stranger's, so each rule reads it once: a
 * list is split at its spaces and commas and each piece is matched alone, never by one pattern
 * repeating another, which can take exponential time on a line that ends in words.
 */
const REF = /^(?:(?:[\w.-]+\/[\w.-]+)?#\d+|GH-\d+|[A-Z][A-Z0-9]+-\d+|https?:\/\/[^\s,]+)$/i;
const BETWEEN = /[ \t,]+/;
/** The words that open a line naming issues, as "Fixes #12" does. */
const NAMES = /^(close[sd]?|fix(es|ed)?|resolve[sd]?|refs?|see|part of|related to)\b:?[ \t]+/i;

function isReference(line: string): boolean {
  const opening = NAMES.exec(line);
  if (opening === null) return false;
  const tokens = line.slice(opening[0].length).split(BETWEEN).filter(Boolean);
  const last = tokens.pop()?.replace(/\.$/, "") ?? "";
  return (
    REF.test(last) &&
    tokens.every((token, i) => REF.test(token) || (i > 0 && token.toLowerCase() === "and"))
  );
}

/** A name and an address, then an address alone. Neither part can hold what ends it. */
const PERSON = /^[^<>]*<[^<>\s@]*@[^<>\s]*>/;
const ADDRESS = /^[^\s@]+@\S+$/;

/** A value that is only references, after at most one address or person. */
function isValue(value: string): boolean {
  const person = PERSON.exec(value)?.[0] ?? "";
  const rest = value.slice(person.length);
  if (person !== "" && rest !== "" && !BETWEEN.test(rest.charAt(0))) return false;
  const tokens = rest.split(BETWEEN).filter(Boolean);
  const first = person === "" ? (tokens.shift() ?? "") : person;
  return (
    (person !== "" || REF.test(first) || ADDRESS.test(first)) &&
    tokens.every((token) => REF.test(token))
  );
}

/** `Key: value`, the shape git calls a trailer. */
const TRAILER = /^([A-Za-z][A-Za-z0-9-]*)[ \t]*:[ \t]*(\S.*)$/;
/** The keys git and forges write, which begin no sentence. */
const KEY = /^([a-z-]+-by|change-id|reviewed-on|depends-on|see-also|reverts|jira|ticket)$/i;
/** Keys of theirs that prose begins with too, so a reference or a person must follow. */
const WORD_KEY = /^(cc|refs?|fix(es|ed)?|close[sd]?|resolve[sd]?)$/i;
const PICKED = /^\(cherry picked from commit [0-9a-f]{7,64}\)$/;
const BREAKING = /^BREAKING[ -]CHANGE:/;
/** A line git itself writes, which makes its whole paragraph trailers. */
const FROM_GIT = /^Signed-off-by:|^\(cherry picked from commit /;
/** The paragraph `git revert` writes, naming what it undid. */
const REVERTED = /^(?:This )?[Rr]everts commit ([0-9a-f]{7,64})\b/;

/** A line of an agent's that is a footer's beyond doubt, and so no words of its own. */
function gitLine(line: string): boolean {
  const [, key = "", value = ""] = TRAILER.exec(line) ?? [];
  if (PICKED.test(line) || isReference(line) || KEY.test(key)) return true;
  return WORD_KEY.test(key) && isValue(value);
}

/**
 * A line that marks its paragraph as the footer of the reader's own message, where keeping is the
 * safe side: their key may be their own, such as "Release-note:".
 */
function footerLine(line: string): boolean {
  const [, key = "", value = ""] = TRAILER.exec(line) ?? [];
  return gitLine(line) || WORD_KEY.test(key) || key.includes("-") || isValue(value);
}

/**
 * git's rule for a trailer block: every line a trailer or the continuation of one, or a line git
 * wrote and at least a quarter of them trailers. A breaking change note is a footer too.
 */
function footer(paragraph: readonly string[]): boolean {
  if (BREAKING.test(paragraph[0] ?? "")) return true;
  const lines = paragraph.filter((line, i) => i === 0 || !/^[ \t]/.test(line));
  const trailers = lines.filter(footerLine).length;
  // Shaped as trailers throughout, one known key vouches for the others, as "Bug: 1234".
  const shaped = lines.every((line) => TRAILER.test(line) || footerLine(line));
  if (shaped && trailers > 0) return true;
  return paragraph.some((l) => FROM_GIT.test(l)) && trailers * 3 >= lines.length - trailers;
}

/** A message as its text and the footer paragraphs that end it. The first is the title. */
export function splitTrailers(message: string): { text: string; trailers: string } {
  const lines = tidy(message).split("\n");
  let cut = lines.length;
  for (;;) {
    let start = cut;
    while (start > 0 && lines[start - 1] !== "") start--;
    if (start === 0 || !footer(lines.slice(start, cut))) break;
    cut = start;
    while (cut > 0 && lines[cut - 1] === "") cut--;
  }
  return {
    text: tidy(lines.slice(0, cut).join("\n")),
    trailers: tidy(lines.slice(cut).join("\n")),
  };
}

/** The trailers that end a message, each with its continuation lines; a breaking note is one. */
export function trailersOf(message: string): string[] {
  return splitTrailers(message)
    .trailers.split(/\n{2,}/)
    .filter(Boolean)
    .flatMap((paragraph) => {
      if (BREAKING.test(paragraph)) return [paragraph];
      const found: string[] = [];
      let open = false;
      for (const line of paragraph.split("\n")) {
        if (open && /^[ \t]/.test(line)) found.push(`${found.pop() ?? ""}\n${line}`);
        else {
          // Git's own block can hold a line a tool wrote, which is no trailer.
          open = TRAILER.test(line) || footerLine(line);
          if (open) found.push(line);
        }
      }
      return found;
    });
}

/** A key and what follows it, with its colon or without, as in "Fixes #12". */
const KEYED_LINE = /^([A-Za-z][A-Za-z0-9-]*)(?:[ \t]*:[ \t]*|[ \t]+)/;
const ANY_ADDRESS = /<[^<>@]*@[^<>]*>|(?<!\S)[^\s@<>]+@[^\s<>]+/g;

/**
 * Two writings of one trailer are one: the key's case and colon, the spacing and the case of an
 * address carry nothing.
 */
export function trailerKey(trailer: string): string {
  const [opening = "", key = ""] = KEYED_LINE.exec(trailer) ?? [];
  const value = trailer.slice(opening.length);
  const said = value.replace(ANY_ADDRESS, (address) => address.toLowerCase());
  return `${key.toLowerCase()} ${said.replace(/\s+/g, " ").trim()}`;
}

/** How much of one trailer is shown, in characters. A copy of what was shown holds it. */
export const SHOWN_TRAILER = 300;
export const cutText = (text: string, most: number): string => {
  const chars = [...text.slice(0, 2 * most + 2)];
  return chars.length > most ? `${chars.slice(0, most).join("")}…` : text;
};

/** A message holds at most this many trailers that are asked after, which bounds a hostile one. */
const MOST_TRAILERS = 500;
/** How many of the commits a lost trailer came from are told; `count` says how many there were. */
const TOLD_FROM = 3;

/** Each trailer of the original commits that no message holds as a trailer, first seen first. */
export function lostTrailers(
  originals: readonly Original[],
  messages: readonly string[],
): LostTrailer[] {
  const held = new Set(messages.flatMap(trailersOf).map(trailerKey));
  const lost = new Map<
    string,
    { trailer: string; count: number; from: LostTrailer["from"][number][]; last: string }
  >();
  for (const { commit, message } of originals) {
    const title = cutText(message.split("\n", 1)[0] ?? "", SHOWN_TRAILER);
    for (const trailer of trailersOf(message).slice(0, MOST_TRAILERS)) {
      const key = trailerKey(trailer);
      if (held.has(key) || held.has(trailerKey(cutText(trailer, SHOWN_TRAILER)))) continue;
      const entry = lost.get(key) ?? { trailer, count: 0, from: [], last: "" };
      if (entry.last !== commit) {
        entry.count += 1;
        entry.last = commit;
        if (entry.from.length < TOLD_FROM) entry.from.push({ commit, title });
      }
      lost.set(key, entry);
    }
  }
  return [...lost.values()].map(({ trailer, count, from }) => ({ trailer, count, from }));
}

const CHANGE_ID = /^change-id:/i;
export const isChangeId = (trailer: string): boolean => CHANGE_ID.test(trailer);
const changeIdsOf = (message: string): string[] => [
  ...new Set(trailersOf(message).filter(isChangeId).map(trailerKey)),
];

/** The Change-Ids more than one message carries, each with the places of those messages. */
export function sharedChangeIds(
  messages: readonly string[],
): { readonly trailer: string; readonly commits: readonly number[] }[] {
  const on = new Map<string, { trailer: string; commits: number[] }>();
  messages.forEach((message, commit) => {
    for (const trailer of trailersOf(message).filter(isChangeId)) {
      const entry = on.get(trailerKey(trailer)) ?? { trailer, commits: [] };
      if (entry.commits.at(-1) !== commit) entry.commits.push(commit);
      on.set(trailerKey(trailer), entry);
    }
  });
  return [...on.values()].filter((entry) => entry.commits.length > 1);
}

/** The places of the messages with more than one Change-Id, which Gerrit refuses. */
export const doubledChangeIds = (messages: readonly string[]): number[] =>
  messages.flatMap((message, commit) => (changeIdsOf(message).length > 1 ? [commit] : []));

/** What does not show in a line, joiners, direction marks and tag characters with the rest. */
const SPELLED = new RegExp(String.raw`${UNSEEN.source}|\p{Default_Ignorable_Code_Point}`, "gu");
const spelled = (c: string): string =>
  Array.from(
    { length: c.length },
    (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`,
  ).join("");

/**
 * Text from the branch as one quoted line, safe to print and to put in front of an agent: cut to
 * `most` characters, with its newlines and whatever does not show spelled out. It reads as a JSON
 * string, so an agent writing a plan can copy it as it stands.
 */
export function quoted(text: string, most = SHOWN_TRAILER): string {
  return JSON.stringify(cutText(text, most)).replace(SPELLED, spelled);
}

/**
 * The agent's text without the footer it wrote, since the message's own goes back in its place:
 * from the end, the lines git or a forge writes and those repeated from that footer. Nothing else
 * of the agent's is cut.
 */
function ownWords(raw: string, kept: ReadonlySet<string>): string {
  const paragraphs = tidy(raw).split(/\n{2,}/);
  for (let i = paragraphs.length - 1; i > 0; i--) {
    const lines = paragraphs[i]?.split("\n") ?? [];
    const own = BREAKING.test(lines[0] ?? "")
      ? []
      : lines.filter((line) => !gitLine(line) && !kept.has(line));
    if (own.length === lines.length) break;
    paragraphs[i] = own.join("\n");
  }
  return paragraphs.filter(Boolean).join("\n\n");
}

// A link ends at a comma, so that a list of them is not read as one.
const ISSUE_URL =
  /https?:\/\/[^\s<>()[\],]+\/(issues|pull|pulls|merge_requests|work_items|browse)\/[\w-]+/g;
// An owner's name starts a run of its characters, or a long run would be scanned from each of them.
const NUMBERED = /(?<![\w&#/])((?:(?<![\w.-])[\w.-]+\/[\w.-]+)?#(\d+))\b|\b(GH-\d+)\b/g;
const BEFORE_REF = /(close[sd]?|fix(es|ed)?|resolve[sd]?|refs?|see|issue|pr|mr|\()[ :]*$/i;

/**
 * The issues a message names: `#12` and its longer forms, and issue addresses. A colour such as
 * `#333` or `#333333` is left alone unless a word in front of it says it is an issue.
 */
function references(message: string): string[] {
  const numbered = [...message.matchAll(NUMBERED)].flatMap((found) => {
    const [, ref, digits = "", gh] = found;
    if (ref === undefined) return gh === undefined ? [] : [gh];
    const colour = digits.length === 6 || digits.length === 8 || /^(\d)\1\1$/.test(digits);
    // Only the words just before can say it is an issue, however long the message is.
    const before = message.slice(Math.max(0, found.index - 40), found.index);
    return colour && !BEFORE_REF.test(before) ? [] : [ref];
  });
  return [...new Set([...numbered, ...(message.match(ISSUE_URL) ?? [])])];
}

/** Whether a message has the reference, not only as the start of a longer one. No pattern is built
 * from it: it is branch text, and a long enough one is no valid pattern. */
function names(message: string, ref: string): boolean {
  for (let at = message.indexOf(ref); at >= 0; at = message.indexOf(ref, at + 1)) {
    if (!/[\w-]/.test(message.charAt(at + ref.length))) return true;
  }
  return false;
}

const CONVENTIONAL = /^[a-z]+(\([^)\n]*\))?!?: /;
/** A tracker key in front of a title, unless it is the name of a standard such as UTF-8. */
const KEYED =
  /^(\[(?!(?:UTF|SHA|ISO|RFC|MD|AES|HTTP|UTC)-)[A-Z][A-Z0-9]+-\d+\]|(?!(?:UTF|SHA|ISO|RFC|MD|AES|HTTP|UTC)-)[A-Z][A-Z0-9]+-\d+:) /;

/** The key and the conventional type in front of a title, and the words after them. */
function prefixed(title: string): { key: string; type: string; words: string } {
  const key = KEYED.exec(title)?.[0] ?? "";
  const type = CONVENTIONAL.exec(title.slice(key.length))?.[0] ?? "";
  return { key, type, words: title.slice(key.length + type.length).trim() };
}

/** Text that is an answer about a message, or a page, rather than a message. */
function notAMessage(title: string, lines: readonly string[]): string | null {
  if (/^(#|[-*>] |\d+\. |\||["'`])/.test(title)) return "the first line must be a commit title";
  if (title.endsWith(":")) return "the first line must be a commit title";
  if (lines.length > 1 && lines[1] !== "") return "leave the second line blank";
  const all = lines.join("\n");
  if (/^[ \t]*(```|~~~)/m.test(all)) return "no code blocks";
  if (
    /!\[|<!--|<\/?(a|img|script|iframe|style|svg|video|audio|object|embed|form|input|link|meta|picture|source)\b/i.test(
      all,
    )
  ) {
    return "plain text only, no images or HTML";
  }
  return null;
}

const squashed = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * An agent's rewrite of `current`, or why it is refused. The current trailers are kept as they
 * are, and so are a tracker key or conventional type in front of the title and every issue the
 * message names.
 */
export function rewriteOf(raw: unknown, current: string): Checked {
  if (typeof raw !== "string") return { problem: "a message is text" };
  if (raw.length > 4 * MAX_BODY) return { problem: "too long" };
  const kept = splitTrailers(current);
  const own = ownWords(raw, new Set(kept.trailers.split("\n").filter(Boolean)));
  if (own === "") return { problem: "empty" };
  if (unseen(own) || hidden(own)) return { problem: "it has control or invisible characters" };
  const lines = own.split("\n");
  const old = prefixed(kept.text.split("\n")[0] ?? "");
  const said = prefixed(lines[0] ?? "");
  const problem = notAMessage(said.words, lines);
  if (problem !== null) return { problem };
  if (said.words === "") return { problem: "the title is empty" };
  const title = `${old.key || said.key}${old.type}${said.words}`;
  if (title.length > MAX_TITLE) return { problem: `the title is over ${MAX_TITLE} characters` };
  const body = tidy(lines.slice(1).join("\n"));
  if (body.length > MAX_BODY || body.split("\n").length > MAX_BODY_LINES) {
    return { problem: "the body is too long" };
  }
  const text = body === "" ? title : `${title}\n\n${body}`;
  if (squashed(text) === squashed(kept.text)) return { problem: "it is the message as it stands" };
  const reverted = kept.text.split(/\n{2,}/).filter((paragraph) => {
    const commit = REVERTED.exec(paragraph)?.[1];
    return commit !== undefined && !text.includes(commit);
  });
  const written = [text, ...reverted].join("\n\n");
  const whole = `${written}\n\n${kept.trailers}`;
  const lost = references(current).filter((ref) => !names(whole, ref));
  const refs = lost.length === 0 ? "" : `Refs: ${lost.join(", ")}`;
  const trailers = [kept.trailers, refs].filter(Boolean).join("\n");
  return { message: trailers === "" ? written : `${written}\n\n${trailers}` };
}

const shared = (a: MessageCommit, b: MessageCommit): number => {
  const have = new Set(b.units);
  return a.units.filter((u) => have.has(u)).length;
};

/** The one index with the highest score above zero, or null for none or a tie. */
function onlyBest(count: number, score: (i: number) => number): number | null {
  let best: number | null = null;
  let most = 0;
  let tied = false;
  for (let i = 0; i < count; i++) {
    const s = score(i);
    if (s > most) [best, most, tied] = [i, s, false];
    else if (s === most && s > 0) tied = true;
  }
  return tied ? null : best;
}

const titleLine = (commit: MessageCommit): string => commit.message.split("\n")[0] ?? "";
const alone = (commits: readonly MessageCommit[], title: string): boolean =>
  commits.filter((c) => titleLine(c) === title).length === 1;
const sameFiles = (a: MessageCommit, b: MessageCommit): boolean =>
  a.files.length > 0 &&
  a.files.length === b.files.length &&
  a.files.every((f) => b.files.includes(f));

/**
 * Which commit of `next` each commit of `old` became, or null when that cannot be said. A commit
 * is followed by holding the same code, then by saying the same over some of its code, then by
 * holding mostly the same code. A changed line or context line renames a whole hunk, so last comes
 * the one commit of its title, on each side, over the same files. Each pair must be the other's one
 * best, so a tie places nothing.
 */
export function carried(
  old: readonly MessageCommit[],
  next: readonly MessageCommit[],
): (number | null)[] {
  const to = new Array<number | null>(old.length).fill(null);
  const taken = new Set<number>();
  const rules: ((a: MessageCommit, b: MessageCommit) => number)[] = [
    (a, b) => {
      const n = shared(a, b);
      if (n === 0 || n !== a.units.length || n !== b.units.length) return 0;
      return a.message === b.message ? 2 : 1;
    },
    (a, b) => (a.message === b.message ? shared(a, b) : 0),
    (a, b) => {
      const n = shared(a, b);
      return 2 * n > a.units.length && 2 * n > b.units.length ? n : 0;
    },
    (a, b) => {
      const title = titleLine(a);
      if (title !== titleLine(b) || !sameFiles(a, b)) return 0;
      return alone(old, title) && alone(next, title) ? 1 : 0;
    },
  ];
  for (const rule of rules) {
    for (const [i, from] of old.entries()) {
      if (to[i] !== null) continue;
      const j = onlyBest(next.length, (k) => {
        const there = next[k];
        return there === undefined || taken.has(k) ? 0 : rule(from, there);
      });
      const there = j === null ? undefined : next[j];
      if (j === null || there === undefined) continue;
      const back = onlyBest(old.length, (k) => {
        const other = old[k];
        return other === undefined || to[k] !== null ? 0 : rule(other, there);
      });
      if (back !== i) continue;
      to[i] = j;
      taken.add(j);
    }
  }
  return to;
}

/**
 * The place, unless the commit there holds none of `files`. Following one plan into the next can
 * walk, over several plans, onto code the words were never about.
 */
export function bounded(
  place: number | null,
  files: readonly string[],
  next: readonly MessageCommit[],
): number | null {
  const there = place === null ? undefined : next[place];
  return there?.files.some((f) => files.includes(f)) === true ? place : null;
}

/** The commits with the reader's messages in place of the plan's. */
export function reworded<C extends { readonly message: string }>(
  commits: readonly C[],
  edits: readonly { readonly commit: number | null; readonly now: string }[],
): readonly C[] {
  const now = new Map(edits.flatMap((e) => (e.commit === null ? [] : [[e.commit, e.now]])));
  if (now.size === 0) return commits;
  return commits.map((commit, i) => {
    const message = now.get(i);
    return message === undefined ? commit : { ...commit, message };
  });
}
