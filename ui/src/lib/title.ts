// A commit title written as a conventional commit, read apart so the page can show its type as a
// quiet chip and lead with the words. Pure.

export type Conventional = {
  readonly type: string;
  readonly scope: string | null;
  /** A "!" before the colon: the commit breaks something. */
  readonly breaking: boolean;
  /** The title after "type(scope): ". */
  readonly rest: string;
};

const CONVENTIONAL = /^([a-z]+)(?:\(([^()]+)\))?(!)?: (.+)$/;

/** "feat(limit): refuse requests" read apart, or null for a title that is not one. */
export function conventional(title: string): Conventional | null {
  const m = CONVENTIONAL.exec(title.trim());
  const [, type, scope, bang, rest] = m ?? [];
  if (type === undefined || rest === undefined || type.length > 12) return null;
  return { type, scope: scope ?? null, breaking: bang !== undefined, rest };
}

/** The chip's text: "feat · limit", "fix!", "chore". */
export function chipOf(parts: Conventional): string {
  const type = `${parts.type}${parts.breaking ? "!" : ""}`;
  return parts.scope === null ? type : `${type} · ${parts.scope}`;
}

/**
 * A commit's title as every place but its chapter writes it: without the conventional prefix,
 * which the chapter's kicker shows.
 */
export function bareTitle(message: string): string {
  const title = message.split("\n")[0] ?? "";
  return curly(conventional(title)?.rest ?? title);
}

/**
 * Straight apostrophes between letters set as ’, for serif titles and prose: at title size the
 * straight one stands out. Code spans in backticks are left as written.
 */
export function curly(text: string): string {
  return text
    .split(/(`[^`\n]*`)/)
    .map((part) =>
      part.startsWith("`") && part.length > 1 ? part : part.replace(/(?<=\p{L})'(?=\p{L})/gu, "’"),
    )
    .join("");
}
