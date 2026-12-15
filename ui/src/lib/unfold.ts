// Rows a commit folds away as unchanged context, opened on request: a jump to a definition or a
// ref lands on a row that has to be on the page first. Each shown hunk registers how to open its
// rows; a request for a hunk that is not shown yet waits until it is.

type Opener = (row: number) => void;

const openers = new Map<string, Opener>();
const pending = new Map<string, number[]>();
const keyOf = (commit: number, unit: string) => `${commit}|${unit}`;

/** Opens the folded context around `row` of a hunk in a commit. Call inside flushSync to use it. */
export function unfold(commit: number, unit: string, row: number): void {
  const key = keyOf(commit, unit);
  const open = openers.get(key);
  if (open !== undefined) open(row);
  else pending.set(key, [...(pending.get(key) ?? []), row]);
}

/** A hunk's way to open its rows, while it is on the page. Returns the rows asked for before. */
export function onUnfold(commit: number, unit: string, open: Opener): () => void {
  const key = keyOf(commit, unit);
  openers.set(key, open);
  for (const row of pending.get(key) ?? []) open(row);
  pending.delete(key);
  return () => {
    if (openers.get(key) === open) openers.delete(key);
  };
}

/** The rows an unfold opens: the row and three either side, as context reads around a change. */
export function around(row: number): number[] {
  return Array.from({ length: 7 }, (_, i) => row - 3 + i).filter((r) => r >= 0);
}
