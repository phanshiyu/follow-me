/**
 * Random plans moved into random new ones: split, merged, reordered, retitled, with lines moved,
 * dropped and rewritten. An edit was written for the change lines of its commit, so wherever carried
 * puts it has to hold some of them, and it has to follow a commit that still holds exactly those.
 * Lines rewritten under it leave one way to follow: the one commit of its title, on each side, over
 * the same files.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { carried } from "../src/message-text.ts";
import type { MessageCommit } from "../src/types.ts";

const TITLES = ["wip", "wip", "fix it", "add it", "tidy"];

/** A generator of its own, so that a failure repeats from its seed. */
function dice(seed: number): (n: number) => number {
  let state = seed;
  return (n) => {
    state = (state * 48271) % 2147483647;
    return state % n;
  };
}

/** Whether these two are each the one commit of their title, and hold the same files. */
function onlyOfItsTitle(
  a: MessageCommit,
  b: MessageCommit,
  old: readonly MessageCommit[],
  next: readonly MessageCommit[],
): boolean {
  const alone = (commits: readonly MessageCommit[]) =>
    commits.filter((c) => c.message === a.message).length === 1;
  const files = (c: MessageCommit) => JSON.stringify([...c.files].sort());
  return a.message === b.message && files(a) === files(b) && alone(old) && alone(next);
}

function plans(below: (n: number) => number): [MessageCommit[], MessageCommit[]] {
  const title = () => TITLES[below(TITLES.length)] ?? "wip";
  // A line's file is the part of its name before the colon; several commits share a file or two.
  const filesOf = (units: readonly string[]) => [
    ...new Set(units.map((u) => u.split(":")[0] ?? "")),
  ];
  const commit = (units: string[]) => ({ message: title(), units, files: filesOf(units) });
  const old = Array.from({ length: 1 + below(5) }, (_, i) => {
    const file = below(6);
    return commit(Array.from({ length: 1 + below(4) }, (_, k) => `${file}:${i}.${k}`));
  });
  const next = old.map((c) => ({ ...c, units: [...c.units] }));
  for (let change = below(5); change >= 0; change--) {
    const i = below(next.length);
    const here = next[i] ?? commit([]);
    const other = next[below(next.length)] ?? here;
    const kind = below(7);
    if (kind === 0) next.splice(below(next.length), 0, ...next.splice(i, 1));
    else if (kind === 1) next.splice(i + below(2), 0, commit(here.units.splice(0, 1 + below(2))));
    else if (kind === 2 && other !== here) other.units.push(...here.units.splice(0));
    else if (kind === 3) other.units.push(...here.units.splice(0, 1));
    else if (kind === 4) here.units.splice(below(here.units.length), 1);
    else if (kind === 5) here.units = here.units.map((u) => `${u}*`);
    else here.message = title();
    const empty = next.findIndex((c) => c.units.length === 0);
    if (empty >= 0 && next.length > 1) next.splice(empty, 1);
  }
  return [old, next.map((c) => ({ ...c, files: filesOf(c.units) }))];
}

test("an edit follows its change lines into any new plan, and never onto other code", () => {
  for (let seed = 1; seed <= 3000; seed++) {
    const [old, next] = plans(dice(seed));
    const places = carried(old, next);
    for (const [i, from] of old.entries()) {
      const { units } = from;
      const place = places[i] ?? null;
      const said = `seed ${seed}, commit ${i} to ${place}: ${JSON.stringify({ old, next })}`;
      const same = next.findIndex(
        (c) => c.units.length === units.length && units.every((u) => c.units.includes(u)),
      );
      const there = place === null ? undefined : next[place];
      if (same >= 0) assert.equal(place, same, `its lines are all in one commit: ${said}`);
      else if (there !== undefined && !there.units.some((u) => units.includes(u))) {
        assert.ok(onlyOfItsTitle(from, there, old, next), `on other code: ${said}`);
      }
    }
  }
});
