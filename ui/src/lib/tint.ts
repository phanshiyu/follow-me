// Code a card talks about, tinted while the card is hovered or focused. The mark lives on the rows
// themselves, as the agent's refs do, so tinting never re-renders a hunk.

/** The rows of a hunk as the page shows them in one commit; folded rows are simply absent. */
function rowsOf(commit: number, unit: string, rows: readonly number[]): HTMLElement[] {
  const hunk = document.querySelector(`#commit-${commit + 1} [data-unit="${CSS.escape(unit)}"]`);
  return rows.flatMap((row) => hunk?.querySelector<HTMLElement>(`[data-row="${row}"]`) ?? []);
}

/** Tints the rows a concern names and returns the undo. */
export function tintRows(commit: number, unit: string, rows: readonly number[]): () => void {
  const touched = rowsOf(commit, unit, rows);
  for (const row of touched) row.dataset["concernTint"] = "";
  return () => {
    for (const row of touched) delete row.dataset["concernTint"];
  };
}
