// Unsent words whose box no place on the page can offer any more: the lines they were about are
// gone, or the commit or card they sat under. Nothing typed is left where it cannot be found. Pure.

import { stableKeys } from "./commit.ts";
import type { Shown } from "./draft.ts";

export type Lost = {
  readonly key: string;
  /** What the words were about and can no longer be found. */
  readonly what: "line" | "commit" | "answer";
  readonly path: string | null;
};

/** The path and row names a pick's key holds, or null for another shape. */
export function pickedIn(origin: string): { path: string; ids: readonly string[] } | null {
  try {
    const [path, ids]: unknown[] = JSON.parse(origin);
    if (typeof path !== "string" || !Array.isArray(ids)) return null;
    return { path, ids: ids.filter((id) => typeof id === "string") };
  } catch {
    return null;
  }
}

/** Where a box with this key would be offered, or what it has lost. */
function lost(key: string, shown: Shown, cards: ReadonlySet<string>): Lost | null {
  const [kind = "", ...rest] = key.split("|");
  const about = rest.join("|");
  if (kind === "pick") {
    const picked = pickedIn(about);
    if (picked === null) return null;
    const home = shown.state.units.some(
      (unit) =>
        unit.kind === "hunk" &&
        unit.path === picked.path &&
        (shown.rows.get(unit.id) ?? []).some((id) => picked.ids.includes(id)),
    );
    // With no names for rows, from an older server, there is no telling.
    return home || shown.rows.size === 0 ? null : { key, what: "line", path: picked.path };
  }
  if (kind === "message" || kind === "position") {
    const home = stableKeys(shown.state.commits).includes(about);
    return home ? null : { key, what: "commit", path: null };
  }
  if (kind === "again") return cards.has(about) ? null : { key, what: "answer", path: null };
  return null;
}

export function homeless(
  keys: readonly string[],
  shown: Shown,
  cards: ReadonlySet<string>,
): Lost[] {
  return keys.flatMap((key) => lost(key, shown, cards) ?? []);
}
