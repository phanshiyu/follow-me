import { sessionPrefix } from "./api.ts";

/** A set of strings kept in localStorage per session, for marks the server does not hold. */
export function loadSet(name: string): Set<string> {
  try {
    const raw: unknown = JSON.parse(
      localStorage.getItem(`follow-me:${sessionPrefix}:${name}`) ?? "[]",
    );
    return new Set(Array.isArray(raw) ? raw.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function saveSet(name: string, set: ReadonlySet<string>): void {
  localStorage.setItem(`follow-me:${sessionPrefix}:${name}`, JSON.stringify([...set]));
}

const DRAFT = (key: string) => `follow-me:${sessionPrefix}:draft:${key}`;

/**
 * Unsent words of a comment box, kept per tab in sessionStorage so closing the box, picking
 * another line or reloading never loses them. Keys name what the box comments on.
 */
export function loadDraft(key: string): string | null {
  try {
    const text = sessionStorage.getItem(DRAFT(key));
    return text === null || text.trim() === "" ? null : text;
  } catch {
    return null;
  }
}

export function saveDraft(key: string, text: string): void {
  try {
    if (text.trim() === "") sessionStorage.removeItem(DRAFT(key));
    else sessionStorage.setItem(DRAFT(key), text);
  } catch {
    // Storage full or blocked: the box still holds the words while it is open.
  }
}

export function clearDraft(key: string): void {
  saveDraft(key, "");
}

/** Every box's unsent words in this tab, by its key. */
export function listDrafts(): { readonly key: string; readonly text: string }[] {
  try {
    const mine = DRAFT("");
    return Object.keys(sessionStorage).flatMap((name) => {
      if (!name.startsWith(mine)) return [];
      const key = name.slice(mine.length);
      const text = loadDraft(key);
      return text === null ? [] : [{ key, text }];
    });
  } catch {
    return [];
  }
}
