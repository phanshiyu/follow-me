// Syntax highlighting: which Prism grammar a path takes, and a hunk body cut into coloured spans per
// row. The tokenizer is passed in, so this module stays pure; prism.ts loads Prism itself.

export type Span = {
  text: string;
  readonly tone: string | null;
  /** Part of what an intraline diff marks as changed against the paired row. */
  readonly changed?: boolean;
};
type Token = { readonly type: string; readonly content: unknown; readonly alias?: unknown };
type BodyLine = { readonly op: " " | "+" | "-"; readonly text: string };

/** Prism language per file extension. Anything else is shown plain. */
const BY_EXTENSION = new Map([
  ["js", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["jsx", "jsx"],
  ["ts", "typescript"],
  ["tsx", "tsx"],
  ["json", "json"],
  ["md", "markdown"],
  ["css", "css"],
  ["html", "markup"],
  ["sh", "bash"],
  ["bash", "bash"],
  ["py", "python"],
  ["go", "go"],
  ["rs", "rust"],
  ["rb", "ruby"],
  ["java", "java"],
  ["kt", "kotlin"],
  ["c", "c"],
  ["cpp", "cpp"],
  ["h", "c"],
  ["yaml", "yaml"],
  ["yml", "yaml"],
  ["toml", "toml"],
  ["sql", "sql"],
  ["swift", "swift"],
  ["php", "php"],
]);

/** The Prism language for a repo path, or null when it stays plain. */
export function languageFor(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return BY_EXTENSION.get(name.slice(dot + 1).toLowerCase()) ?? null;
}

/** Prism token types, and aliases, grouped under the few tones the page colours. */
const TONES = new Map([
  ["comment", "comment"],
  ["prolog", "comment"],
  ["doctype", "comment"],
  ["cdata", "comment"],
  ["keyword", "keyword"],
  ["atrule", "keyword"],
  ["important", "keyword"],
  ["string", "string"],
  ["char", "string"],
  ["attr-value", "string"],
  ["template-string", "string"],
  ["url", "string"],
  ["regex", "string"],
  ["number", "number"],
  ["boolean", "number"],
  ["constant", "number"],
  ["symbol", "number"],
  ["unit", "number"],
  ["function", "function"],
  ["class-name", "type"],
  ["builtin", "type"],
  ["namespace", "type"],
  ["property", "property"],
  ["attr-name", "property"],
  ["variable", "property"],
  ["parameter", "property"],
  ["tag", "tag"],
  ["selector", "tag"],
  ["entity", "tag"],
]);

/** The tone a run takes from its token types, innermost first. null leaves it plain. */
export function toneOf(types: readonly string[]): string | null {
  for (const type of types) {
    const tone = TONES.get(type);
    if (tone !== undefined) return tone;
  }
  return null;
}

function isToken(value: unknown): value is Token {
  return typeof value === "object" && value !== null && "type" in value && "content" in value;
}

function walk(
  stream: readonly unknown[],
  inherited: readonly string[],
  out: { text: string; types: readonly string[] }[],
): void {
  for (const item of stream) {
    if (typeof item === "string") out.push({ text: item, types: inherited });
    else if (isToken(item)) {
      const alias = [item.alias].flat().filter((a): a is string => typeof a === "string");
      const types = [item.type, ...alias, ...inherited];
      walk(Array.isArray(item.content) ? item.content : [item.content], types, out);
    }
  }
}

/** A Prism token stream as lines of spans. Multi-line tokens are cut at each newline. */
export function spansByLine(stream: readonly unknown[]): Span[][] {
  const pieces: { text: string; types: readonly string[] }[] = [];
  walk(stream, [], pieces);
  const lines: Span[][] = [[]];
  for (const piece of pieces) {
    const tone = toneOf(piece.types);
    piece.text.split("\n").forEach((part, i) => {
      if (i > 0) lines.push([]);
      const line = lines.at(-1);
      if (line === undefined || part === "") return;
      const last = line.at(-1);
      if (last?.tone === tone) last.text += part;
      else line.push({ text: part, tone });
    });
  }
  return lines;
}

/**
 * Spans for every row of a hunk, or null when the tokens do not add up to the text and the caller
 * shows plain rows. The old side (context and removals) and the new side (context and additions)
 * are tokenized apart, so a removed line never changes how an added one reads.
 */
export function highlightBody(
  body: readonly BodyLine[],
  tokenize: (text: string) => readonly unknown[],
): Span[][] | null {
  const side = (keep: (line: BodyLine) => boolean): Map<number, Span[]> | null => {
    const indexes = body.flatMap((line, i) => (keep(line) ? [i] : []));
    const texts = indexes.map((i) => (body[i]?.text ?? "").replace(/\n$/, ""));
    if (texts.length === 0) return new Map();
    const lines = spansByLine(tokenize(texts.join("\n")));
    if (lines.length !== texts.length) return null;
    const ok = lines.every((spans, k) => spans.map((s) => s.text).join("") === texts[k]);
    return ok ? new Map(indexes.map((i, k) => [i, lines[k] ?? []])) : null;
  };
  const before = side((line) => line.op !== "+");
  const after = side((line) => line.op !== "-");
  if (before === null || after === null) return null;
  return body.map((line, i) => (line.op === "-" ? before.get(i) : after.get(i)) ?? []);
}

/** [start, end) character offsets into a row's text. */
export type Range = readonly [number, number];

/** A letter that runs into a word, accented ones too; scripts written without spaces do not. */
const IN_WORD = /^(?![\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}])[\p{L}\p{N}_]/u;
const graphemes = new Intl.Segmenter();

/**
 * Words, runs of space, and single marks: the units an intraline diff compares. None is ever part of
 * what a reader sees as one character, such as an emoji or a letter with its accent.
 */
function wordsOf(text: string): string[] {
  // Most rows are ASCII, where a pattern is enough and far quicker than segmenting.
  if (!/[\u0080-\uffff]/.test(text)) return text.match(/\w+|\s+|[^\w\s]/g) ?? [];
  const words: string[] = [];
  let run: "word" | "space" | null = null;
  for (const { segment } of graphemes.segment(text)) {
    const kind = IN_WORD.test(segment) ? "word" : /^\s+$/.test(segment) ? "space" : null;
    if (kind !== null && kind === run) words.push(`${words.pop() ?? ""}${segment}`);
    else words.push(segment);
    run = kind;
  }
  return words;
}

/** Longer rows than this are compared whole; the table would cost more than the marks are worth. */
const MAX_WORDS = 400;
/** Below this share of code in common the rows are a rewrite, and marks would only be noise. */
const MIN_SHARED = 0.4;

/** Which words of each side the longest common subsequence leaves out. */
function unshared(a: readonly string[], b: readonly string[]): [boolean[], boolean[]] {
  const width = b.length + 1;
  const table = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const outA = a.map(() => true);
  const outB = b.map(() => true);
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      outA[i] = false;
      outB[j] = false;
      i += 1;
      j += 1;
    } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) i += 1;
    else j += 1;
  }
  return [outA, outB];
}

/**
 * The changed words as ranges, trimmed of space. Two that only space or one mark keep apart join,
 * so `text/plain` reads as one change rather than two.
 */
function rangesOf(words: readonly string[], out: readonly boolean[]): Range[] {
  const text = words.join("");
  const ranges: [number, number][] = [];
  let at = 0;
  words.forEach((word, k) => {
    const end = at + word.length;
    if (out[k] === true) {
      const last = ranges.at(-1);
      const gap = last === undefined ? null : text.slice(last[1], at).trim();
      if (last !== undefined && gap !== null && gap.length <= 1 && !/\w/.test(gap)) last[1] = end;
      else ranges.push([at, end]);
    }
    at = end;
  });
  return ranges.flatMap(([start, end]): Range[] => {
    const piece = text.slice(start, end);
    const lead = piece.length - piece.trimStart().length;
    const trail = piece.length - piece.trimEnd().length;
    return piece.trim() === "" ? [] : [[start + lead, end - trail]];
  });
}

const inToken = (c: string | undefined) => c !== undefined && /[\p{L}\p{M}\p{N}_$.]/u.test(c);

/** A mark of a character or two reads as a flaw in the print, so it takes in the whole token. */
function widened(text: string, ranges: readonly Range[]): Range[] {
  const out: [number, number][] = [];
  for (const [start, end] of ranges) {
    let from = start;
    let to = end;
    if (end - start < 3) {
      while (inToken(text[from - 1])) from -= 1;
      while (inToken(text[to])) to += 1;
    }
    const last = out.at(-1);
    if (last !== undefined && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/**
 * What changed inside a removed row and the added row that replaces it, word by word. null when
 * the rows are equal, too long, or share less than 40% of their code: a rewrite reads better
 * whole than speckled.
 */
export function intraline(
  before: string,
  after: string,
): { readonly before: Range[]; readonly after: Range[] } | null {
  if (before === after) return null;
  const a = wordsOf(before);
  const b = wordsOf(after);
  if (a.length > MAX_WORDS || b.length > MAX_WORDS || a.length + b.length === 0) return null;
  const [outA, outB] = unshared(a, b);
  // Shared code counts in characters without space, so common punctuation alone is not alike.
  const size = (words: readonly string[], keep: (k: number) => boolean) =>
    words.reduce((n, word, k) => n + (keep(k) ? word.replace(/\s/g, "").length : 0), 0);
  const shared = size(a, (k) => outA[k] === false);
  const total = size(a, () => true) + size(b, () => true);
  if (total === 0 || (2 * shared) / total < MIN_SHARED) return null;
  return { before: widened(before, rangesOf(a, outA)), after: widened(after, rangesOf(b, outB)) };
}

/**
 * Removed rows paired with the added rows that replace them: within each run of removals followed
 * by additions, the first removal with the first addition and so on. Rows are in display order.
 */
export function pairChanges(
  rows: readonly { readonly index: number; readonly op: " " | "+" | "-" | null }[],
): [number, number][] {
  const pairs: [number, number][] = [];
  let removed: number[] = [];
  let added: number[] = [];
  const flush = () => {
    removed.forEach((r, k) => {
      const a = added[k];
      if (a !== undefined) pairs.push([r, a]);
    });
    removed = [];
    added = [];
  };
  for (const row of rows) {
    if (row.op === "-") {
      if (added.length > 0) flush();
      removed.push(row.index);
    } else if (row.op === "+" && removed.length > 0) added.push(row.index);
    else flush();
  }
  flush();
  return pairs;
}

/** A row's spans cut at the changed ranges, the changed pieces marked. Tones are kept. */
export function markChanged(spans: readonly Span[], ranges: readonly Range[]): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const span of spans) {
    const end = at + span.text.length;
    let from = at;
    const cuts = ranges
      .flat()
      .filter((c) => c > at && c < end)
      .concat(end);
    for (const cut of cuts) {
      const text = span.text.slice(from - at, cut - at);
      const changed = ranges.some(([s, e]) => from >= s && from < e);
      if (text !== "") out.push(changed ? { ...span, text, changed } : { ...span, text });
      from = cut;
    }
    at = end;
  }
  return out;
}
