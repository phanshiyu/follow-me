import { ArrowUpIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { continueAt, leftOf, standingOf } from "../lib/outline.ts";
import { navigate } from "../lib/route.ts";
import { fromPointer, scrollToCommit } from "../page.tsx";
import { useReview } from "../store.tsx";
import { WriteButton } from "./Gate.tsx";
import { useMarks } from "./Index.tsx";

/** A tick that draws itself once (instantly under reduced motion). */
function DrawnCheck() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className="mx-auto mb-2 size-9 rounded-full bg-emerald-500/15 p-1.5 text-emerald-600 dark:text-emerald-400"
    >
      <path
        d="M5 12.5l4.5 4.5L19 7.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="check-draw"
      />
    </svg>
  );
}

/**
 * Its height in --finish-h, which the last commit subtracts from its own minimum height, so that
 * commit can still scroll to the top with this card below it.
 */
function useFinishHeight() {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const card = ref.current;
    if (card === null) return;
    const root = document.documentElement;
    const measure = () => {
      const style = getComputedStyle(card);
      const height =
        card.getBoundingClientRect().height +
        Number.parseFloat(style.marginTop) +
        Number.parseFloat(style.marginBottom);
      root.style.setProperty("--finish-h", `${height}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--finish-h");
    };
  }, []);
  return ref;
}

/** After the last commit: where the review stands, and the two ways on from here. */
export function Finish({ onSubmit }: { onSubmit: () => void }) {
  const { ended } = useReview();
  const marks = useMarks();
  const ref = useFinishHeight();
  const next = continueAt(marks);
  const done = next === null && marks.length > 0;
  return (
    <aside
      ref={ref}
      aria-label="End of the branch"
      className="mx-auto my-12 max-w-[560px] rounded-xl border bg-card px-6 py-7 text-center"
    >
      {done ? <DrawnCheck /> : null}
      <h2 className="font-semibold text-lg">
        {done ? `All ${marks.length} viewed` : "That's the whole branch"}
      </h2>
      <p className="mt-1 text-muted-foreground text-sm">
        {done ? leftOf(marks) : standingOf(marks)}
      </p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        {next === null ? null : (
          <Button
            variant="outline"
            onClick={(event) => scrollToCommit(next, { smooth: fromPointer(event) })}
          >
            Next unviewed: commit {next + 1}
            <ArrowUpIcon aria-hidden />
          </Button>
        )}
        {ended ? (
          <Button onClick={() => navigate("report")}>Open hand-off</Button>
        ) : (
          <WriteButton onClick={onSubmit}>Finish and submit</WriteButton>
        )}
      </div>
    </aside>
  );
}
