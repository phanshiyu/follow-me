// The agent writes markdown. It renders as sanitised HTML, with fenced mermaid blocks split out so
// the page draws them as diagrams. Images and raw HTML never render; they show as their text.

import DOMPurify from "dompurify";
import { Marked, Renderer, type Token, type Tokens, type TokensList } from "marked";
import { curly } from "./title.ts";

export type Block =
  | { readonly kind: "html"; readonly html: string }
  | { readonly kind: "mermaid"; readonly source: string };

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const RENDERER = {
  /** Prose takes ’ for an apostrophe; code, which has renderers of its own, is left as written. */
  text(this: Renderer, token: Tokens.Text | Tokens.Escape): string {
    const nested = "tokens" in token && token.tokens !== undefined;
    return Renderer.prototype.text.call(
      this,
      nested ? token : { ...token, text: curly(token.text) },
    );
  },
  /** A task's state as a character, since the sanitiser takes no inputs. */
  checkbox: ({ checked }: Tokens.Checkbox) => `<span data-task>${checked ? "☑" : "☐"}</span> `,
  html: ({ text }: { text: string }) => escapeHtml(text),
  image: ({ text }: { text: string }) => escapeHtml(text),
  /** A table sits in a frame of its own, which scrolls sideways when the table is wider. */
  table(this: Renderer, token: Tokens.Table): string {
    return `<div data-scroll="table">${Renderer.prototype.table.call(this, token)}</div>`;
  },
  /**
   * A body cell of prose longer than PROSE_CELL is marked, so it keeps a reading width instead of
   * crushing into a narrow wrap. Code, such as an identifier, never breaks, so it needs no mark.
   */
  tablecell(this: Renderer, token: Tokens.TableCell): string {
    const html = Renderer.prototype.tablecell.call(this, token);
    return !token.header && proseLength(token.tokens) > PROSE_CELL
      ? html.replace(/^<td/, '<td data-cell="prose"')
      : html;
  },
};

/** Characters past which a cell's prose would wrap below its reading width (16ch in index.css). */
const PROSE_CELL = 16;

/** How many characters of a cell are words to wrap, leaving its code spans out. */
function proseLength(tokens: readonly Token[]): number {
  return tokens
    .filter((t) => t.type !== "codespan")
    .map((t) => t.raw)
    .join("")
    .trim().length;
}

const marked = new Marked({ gfm: true, renderer: RENDERER });

/** Which ref an inline code span writes, by its number, or null for plain code. */
export type RefNumber = (code: string) => number | null;

/**
 * A code span that writes a ref renders as an empty placeholder the page fills with its chip, so
 * the chip is a live element rather than markup.
 */
function markedWith(numberOf: RefNumber): Marked {
  return new Marked({
    gfm: true,
    renderer: {
      ...RENDERER,
      codespan: ({ text }) => {
        const n = numberOf(text);
        return n === null ? false : `<span data-ref="${n}"></span>`;
      },
    },
  });
}

const ALLOWED_TAGS = [
  "p",
  "br",
  "hr",
  "strong",
  "em",
  "del",
  "code",
  "pre",
  "blockquote",
  "a",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "span",
  "div",
];

/**
 * The sanitiser, an instance of its own so its hook touches no one else's: mermaid shares the
 * default one. Made on first use, since it needs a window and this module's parsing does not.
 */
let sanitiser: typeof DOMPurify | null = null;

function purify(): typeof DOMPurify {
  if (sanitiser !== null) return sanitiser;
  sanitiser = DOMPurify(window);
  // `start` is kept only as a number on a numbered list, so a list resumed after a block carries on.
  sanitiser.addHook("uponSanitizeAttribute", (node, data) => {
    if (data.attrName !== "start") return;
    data.keepAttr = node.nodeName === "OL" && /^\d+$/.test(data.attrValue);
  });
  return sanitiser;
}

function render(parser: Marked, tokens: Token[], links: TokensList["links"]): string {
  const list: TokensList = Object.assign([...tokens], { links });
  const html = parser.parser(list);
  return purify().sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR: [
      "href",
      "title",
      "align",
      "start",
      "data-ref",
      "data-scroll",
      "data-cell",
      "data-task",
    ],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#)/i,
    // A number is no URI; the hook above is what checks `start`.
    ADD_URI_SAFE_ATTR: ["align", "start"],
  });
}

/** The markdown as blocks; with numberOf, code spans that write a ref become chip placeholders. */
export function blocksOf(text: string, numberOf?: RefNumber): Block[] {
  const parser = numberOf === undefined ? marked : markedWith(numberOf);
  const tokens = parser.lexer(text);
  const blocks: Block[] = [];
  let run: Token[] = [];
  const flush = () => {
    if (run.length > 0) blocks.push({ kind: "html", html: render(parser, run, tokens.links) });
    run = [];
  };
  for (const token of tokens) {
    if (
      token.type === "code" &&
      "lang" in token &&
      token.lang?.trim() === "mermaid" &&
      "text" in token
    ) {
      flush();
      blocks.push({ kind: "mermaid", source: String(token.text) });
    } else run.push(token);
  }
  flush();
  return blocks;
}

/**
 * The most characters of a code line a margin note shows before its frame scrolls a long way: the
 * note is 300 to 340px, and code in it sets about 8px a character.
 */
export const MARGIN_CODE_COLUMNS = 48;

/** Whether markdown holds a table, or a mermaid fence, which is drawn: something to show whole. */
export function hasFigure(text: string): boolean {
  const figure = (tokens: readonly Token[]): boolean =>
    tokens.some((token) => {
      if (token.type === "table") return true;
      if (token.type === "code" && "lang" in token) {
        return String(token.lang ?? "").trim() === "mermaid";
      }
      if (token.type === "list" && "items" in token && Array.isArray(token.items)) {
        return figure(token.items);
      }
      return figure(childrenOf(token));
    });
  return figure(marked.lexer(text));
}

/**
 * Whether markdown holds something wider than a margin note can show: a table, or a code block
 * with a line longer than MARGIN_CODE_COLUMNS. A mermaid fence is a diagram, not code.
 */
export function isWide(text: string): boolean {
  const wide = (tokens: readonly Token[]): boolean =>
    tokens.some((token) => {
      if (token.type === "table") return true;
      if (token.type === "code" && "text" in token) {
        const lang = "lang" in token ? String(token.lang ?? "").trim() : "";
        return (
          lang !== "mermaid" &&
          String(token.text)
            .split("\n")
            .some((line) => line.length > MARGIN_CODE_COLUMNS)
        );
      }
      if (token.type === "list" && "items" in token && Array.isArray(token.items)) {
        return wide(token.items);
      }
      return wide(childrenOf(token));
    });
  return wide(marked.lexer(text));
}

function childrenOf(token: Token): readonly Token[] {
  return "tokens" in token && Array.isArray(token.tokens) ? token.tokens : [];
}

/** A list item's first paragraph as one line of plain text, with its refs left out. */
function captionOf(item: Token, numberOf: RefNumber): string {
  const first = childrenOf(item).find((t) => t.type === "text" || t.type === "paragraph");
  const words = (tokens: readonly Token[]): string =>
    tokens
      .map((t) => {
        if (t.type === "codespan" && "text" in t) {
          return numberOf(String(t.text)) === null ? String(t.text) : "";
        }
        const inner = childrenOf(t);
        if (inner.length > 0) return words(inner);
        return "text" in t ? String(t.text) : "";
      })
      .join("");
  return words(first === undefined ? [] : childrenOf(first))
    .replace(/\s+/g, " ")
    .replace(/^[\s,:;.–—-]+/, "")
    .trim();
}

/**
 * Each ref's caption in a walkthrough: the words of the list item that first holds it. A ref
 * first written outside a list has none.
 */
export function captionsOf(text: string, numberOf: RefNumber): Map<number, string> {
  const captions = new Map<number, string>();
  const seen = new Set<number>();
  const visit = (tokens: readonly Token[], item: Token | null) => {
    for (const token of tokens) {
      if (token.type === "codespan" && "text" in token) {
        const n = numberOf(String(token.text));
        if (n === null || seen.has(n)) continue;
        seen.add(n);
        const caption = item === null ? "" : captionOf(item, numberOf);
        if (caption !== "") captions.set(n, caption);
      } else if (token.type === "list" && "items" in token && Array.isArray(token.items)) {
        for (const listItem of token.items) visit(childrenOf(listItem), listItem);
      } else visit(childrenOf(token), item);
    }
  };
  visit(marked.lexer(text), null);
  return captions;
}
