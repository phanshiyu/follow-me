import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { overflows, restingTop } from "../lib/scroller.ts";

/** How far from its resting place the reader may be and still be following the newest words. */
const FOLLOW_SLACK = 8;

/** What the frame is while it scrolls: a named region the keyboard can stop on. */
const REGION: { role: string; "aria-label": string; tabIndex: number } = {
  role: "region",
  "aria-label": "Conversation",
  tabIndex: 0,
};

type Edges = { readonly above: boolean; readonly below: boolean };

function edgesOf(el: HTMLElement): Edges {
  return {
    above: el.scrollTop > 1,
    below: el.scrollHeight - el.scrollTop - el.clientHeight > 1,
  };
}

/** The newest turn's top, from the top of the content, and its height. */
function newestOf(frame: HTMLElement, content: HTMLElement) {
  const turns = content.querySelectorAll(":scope > [data-turn]");
  const newest = turns[turns.length - 1];
  if (newest === undefined) return null;
  const at = newest.getBoundingClientRect();
  return {
    top: at.top - frame.getBoundingClientRect().top + frame.scrollTop,
    height: at.height,
  };
}

/**
 * A run of a thread's turns, at most 60% of the screen tall, scrolling inside themselves past that so a long
 * talk never pushes the page or the margin's other notes around. It rests on the newest words and
 * follows each reply as it arrives, unless the reader has scrolled up to read. While it scrolls it
 * is a named region the keyboard can stop on, and a fade at an edge says there is more that way.
 * The wheel is not held: at either end it goes on to the page.
 */
export function Conversation({ children }: { children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  const [edges, setEdges] = useState<Edges>({ above: false, below: false });
  useLayoutEffect(() => {
    const el = frame.current;
    const inner = content.current;
    if (el === null || inner === null) return;
    let following = true;
    // Where this frame last scrolled itself, so its own scroll is not taken for the reader's.
    let placed: number | null = null;
    const rest = () => restingTop(el, newestOf(el, inner));
    const update = () => {
      const now = overflows(el, "y");
      setScrolls(now);
      if (now && following) {
        const top = rest();
        if (Math.abs(el.scrollTop - top) > 1) {
          el.scrollTop = top;
          placed = el.scrollTop;
        }
      }
      setEdges(now ? edgesOf(el) : { above: false, below: false });
    };
    const onScroll = () => {
      const ours = placed !== null && Math.abs(el.scrollTop - placed) <= 1;
      if (!ours) {
        placed = null;
        following = el.scrollTop >= rest() - FOLLOW_SLACK;
      }
      setEdges(edgesOf(el));
    };
    const watch = new ResizeObserver(update);
    watch.observe(el);
    watch.observe(inner);
    el.addEventListener("scroll", onScroll, { passive: true });
    update();
    return () => {
      watch.disconnect();
      el.removeEventListener("scroll", onScroll);
    };
  }, []);
  return (
    <div className="relative">
      <div
        ref={frame}
        {...(scrolls ? REGION : {})}
        // Room at the sides for what is inside to show its focus ring. No scroll anchoring: the
        // frame follows the newest words itself, and an anchoring nudge would read as the reader.
        className={cn(
          "-mx-1 max-h-[60vh] overflow-y-auto px-1 [overflow-anchor:none] [scrollbar-width:thin]",
          scrolls &&
            "rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]",
        )}
      >
        <div ref={content}>{children}</div>
      </div>
      {edges.above ? (
        <div
          aria-hidden
          data-fade="top"
          className="pointer-events-none absolute inset-x-0 top-0 h-5 bg-linear-to-b from-card to-transparent"
        />
      ) : null}
      {edges.below ? (
        <div
          aria-hidden
          data-fade="bottom"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-linear-to-t from-card to-transparent"
        />
      ) : null}
    </div>
  );
}
