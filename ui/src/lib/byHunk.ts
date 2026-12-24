// What each hunk of each commit has on it, worked out once for the page rather than by every hunk.

import type { Placement } from "./carried.ts";
import { memoBy } from "./external.ts";
import { placeRef } from "./refs.ts";
import type { LineNumber } from "./rows.ts";
import type { State, Unit, UnitId, WireComment } from "./wire.ts";

/** One hunk as one commit shows it. */
export const hunkAt = (commit: number, unit: UnitId): string => `${commit}|${unit}`;

function grouped<T>(items: readonly T[], keyOf: (item: T) => string | null): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key === null) continue;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [item]);
    else group.push(item);
  }
  return groups;
}

export const commentsByHunk = memoBy(
  (state: State) => [state.comments],
  (state): ReadonlyMap<string, readonly WireComment[]> =>
    grouped(state.comments, ({ anchor }) =>
      anchor.kind === "hunk" ? hunkAt(anchor.commit, anchor.unit) : null,
    ),
);

export const placementsByHunk = memoBy(
  (placements: readonly Placement[]) => [placements],
  (placements): ReadonlyMap<string, readonly Placement[]> =>
    grouped(placements, (p) =>
      p.commit === null || p.unit === null ? null : hunkAt(p.commit, p.unit),
    ),
);

type Lookups = {
  readonly units: ReadonlyMap<UnitId, Unit>;
  readonly owners: ReadonlyMap<UnitId, ReadonlyMap<number, number>>;
  readonly numbers: ReadonlyMap<UnitId, readonly LineNumber[]>;
};

type Names = ReadonlyMap<UnitId, readonly string[]>;

/** The rows a ref in the agent's words points at, which a hunk must not fold away. */
export const refRowsByHunk = memoBy(
  ({
    state,
    names,
  }: {
    readonly state: State;
    readonly lookups: Lookups;
    readonly names: Names;
  }) => [state.comments, state.anchor.tip, state.commits, state.units, names],
  ({ state, lookups, names }): ReadonlyMap<string, readonly number[]> => {
    const rows = new Map<string, number[]>();
    for (const comment of state.comments) {
      const refs = [
        ...(comment.refs ?? []),
        ...(comment.replies ?? []).flatMap((r) => r.refs ?? []),
      ];
      for (const ref of refs) {
        const { units, owners, numbers } = lookups;
        const placed = placeRef(
          ref,
          state.anchor.tip,
          state.commits,
          units,
          owners,
          numbers,
          names,
        );
        if (placed.kind !== "on") continue;
        for (const t of placed.targets) {
          const key = hunkAt(t.commit, t.unit);
          const held = rows.get(key);
          if (held === undefined) rows.set(key, [t.row]);
          else held.push(t.row);
        }
      }
    }
    return rows;
  },
);
