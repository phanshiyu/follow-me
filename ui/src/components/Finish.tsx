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
    <svg aria-hidden viewBox="0 0 24 24" className="mx-auto mb-1 size-8 text-add">
      <path
        d="M5 12.5l4.5 4.5L19 7.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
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
      className="mx-auto mt-16 mb-24 max-w-[560px] border-border border-y px-6 pt-8 pb-9 text-center"
    >
      {done ? <DrawnCheck /> : null}
      <p className="smallcaps font-serif text-entry text-muted-foreground">Finis</p>
      <h2 className="mt-1 font-medium font-serif text-chapter text-foreground">
        {done ? `All ${marks.length} read` : "That's the whole branch"}
      </h2>
      <p className="mt-2 font-serif text-[15px] text-muted-foreground italic oldstyle-nums">
        {done ? leftOf(marks) : standingOf(marks)}
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-3">
        {next === null ? null : (
          <Button
            variant="text"
            size="sm"
            className="text-[13px]"
            onClick={(event) => scrollToCommit(next, { smooth: fromPointer(event) })}
          >
            Next unread: commit {next + 1}
            <ArrowUpIcon aria-hidden />
          </Button>
        )}
        {ended ? (
          <Button
            className="h-[30px] rounded-[4px] px-3 text-[13px]"
            onClick={() => navigate("report")}
          >
            Open hand-off
          </Button>
        ) : (
          <WriteButton className="h-[30px] rounded-[4px] px-3 text-[13px]" onClick={onSubmit}>
            Finish and submit
          </WriteButton>
        )}
      </div>
    </aside>
  );
}
