import { TriangleAlertIcon } from "lucide-react";
import { flash } from "../lib/jump.ts";
import { goToFile, usePageActions } from "../page.tsx";
import { useReviewSelect } from "../store.tsx";
import { Tip } from "./Gate.tsx";

/** "does not parse" on a file's bar, in the commit where it does not. It adds no height. */
export function FileCheck({ commit, path }: { commit: number; path: string }) {
  const issue = useReviewSelect((view) =>
    view.state.checks?.issues.find((i) => i.commit === commit && i.path === path),
  );
  if (issue === undefined) return null;
  return (
    <span
      data-syntax-issue
      className="meta flex shrink-0 items-center gap-1 font-semibold text-amber-ink"
      title={issue.message}
    >
      <TriangleAlertIcon aria-hidden className="size-3.5" />
      does not parse
    </span>
  );
}

/**
 * What the checks behind the page found, in the header bar, which keeps its height. It takes the
 * reader to the first file that does not parse.
 */
export function ChecksPill() {
  const checks = useReviewSelect((view) => view.state.checks);
  const branch = useReviewSelect((view) => view.state.anchor.branch);
  const mode = useReviewSelect((view) => view.state.mode);
  const { reveal } = usePageActions();
  if (checks === null || checks === undefined) return null;
  const { issues, blocked, failure } = checks;
  const first = issues[0];
  if (first === undefined && failure === null) return null;
  const split = `${branch}-split`;
  const label =
    first === undefined
      ? "Split not written"
      : `${issues.length} ${issues.length === 1 ? "file does" : "files do"} not parse`;
  const tip =
    failure ??
    (blocked
      ? `Your agent has to fix the plan.${mode === "split" ? ` ${split} is not written yet.` : ""}`
      : "Allowed by --allow-syntax-errors.");
  const go = () => {
    if (first === undefined) return;
    reveal(first.commit, first.path);
    requestAnimationFrame(() => {
      goToFile(first.commit, first.path);
      const mark = document.querySelector(`#commit-${first.commit + 1} [data-syntax-issue]`);
      if (mark !== null) flash(mark, "row-flash");
    });
  };
  return (
    <Tip tip={tip}>
      <button
        type="button"
        onClick={go}
        className="meta flex shrink-0 items-center gap-1 rounded-sm px-1 font-semibold text-amber-ink outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]"
      >
        <TriangleAlertIcon aria-hidden className="size-3.5" />
        <span className="max-lg:sr-only">{label}</span>
      </button>
    </Tip>
  );
}
