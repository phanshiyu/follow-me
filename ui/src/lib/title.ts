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
