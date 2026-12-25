import { isChangeId, trailerKey, trailersOf } from "./message-text.ts";
import { PLAN_SCHEMA } from "./plan.ts";
import type { Diff, RepoPath, Unit, UnitId } from "./types.ts";

/**
 * The plan that needs no planner: one commit per touched file in diff order, holding every unit
 * of that file and the trailers of the original commits that changed it. It tells no story, but it
 * runs the whole pipeline on a real branch. Returns the draft as the wire format, for validatePlan
 * to judge like any other draft. `name` reads a path's bytes as text for its title.
 */
export function naiveDraft(diff: Diff, name: (path: RepoPath) => string): unknown {
  const byPath = new Map<RepoPath, Unit[]>();
  for (const unit of diff.units.values()) {
    byPath.set(unit.path, [...(byPath.get(unit.path) ?? []), unit]);
  }
  const carried = trailersByPath(diff, byPath);
  const commits = [...byPath].map(([path, units]) => {
    const trailers = [...(carried.get(path)?.values() ?? [])];
    return {
      message: [`wip: ${name(path)}${suffix(units)}`, ...footer(trailers)].join("\n\n"),
      units: units.map((u): UnitId => u.id),
    };
  });
  return { schema: PLAN_SCHEMA, base: diff.base, tip: diff.tip, commits, responses: [] };
}

/**
 * The trailers each file's commit carries, once each. A Change-Id names one change to Gerrit, so
 * it goes to one commit only, the file its original changed most, and no commit gets two.
 */
function trailersByPath(
  diff: Diff,
  byPath: ReadonlyMap<RepoPath, readonly Unit[]>,
): Map<RepoPath, Map<string, string>> {
  const carried = new Map<RepoPath, Map<string, string>>();
  const placed = new Set<string>();
  const identified = new Set<RepoPath>();
  for (const { message, files } of diff.originals ?? []) {
    const held = files.filter((path) => byPath.has(path));
    for (const trailer of trailersOf(message)) {
      const key = trailerKey(trailer);
      const once = isChangeId(trailer);
      if (once && placed.has(key)) continue;
      // Most lines of this original first, past the files that have a Change-Id already.
      const to = once ? held.filter((path) => !identified.has(path)).slice(0, 1) : held;
      for (const path of to) {
        const own = carried.get(path) ?? new Map<string, string>();
        carried.set(path, own.set(key, trailer));
        placed.add(key);
        if (once) identified.add(path);
      }
    }
  }
  return carried;
}

/** The trailer lines as one block, after any breaking change notes, which are paragraphs. */
function footer(trailers: readonly string[]): string[] {
  const breaking = trailers.filter((t) => t.startsWith("BREAKING"));
  const block = trailers.filter((t) => !breaking.includes(t)).join("\n");
  return block === "" ? breaking : [...breaking, block];
}

/** Names what a file with no text hunk is, so `wip: logo.bin (binary)` says why it has no lines. */
function suffix(units: readonly Unit[]): string {
  if (units.some((u) => u.kind === "hunk")) return "";
  const first = units[0];
  if (first === undefined) return "";
  return first.kind === "mode" ? " (mode)" : first.kind === "file" ? ` (${first.reason})` : "";
}
