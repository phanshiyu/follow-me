import { type RefObject, useEffect } from "react";

const STEPS = Array.from({ length: 21 }, (_, i) => i / 20);

/**
 * Whether the reader has seen an element: most of it is on screen, or, when it is taller than the
 * screen, it fills at least half of it. A tall thread would otherwise never count as read.
 */
export function isSeen(
  entry: Pick<IntersectionObserverEntry, "intersectionRatio" | "intersectionRect" | "rootBounds">,
  viewport = window.innerHeight,
): boolean {
  if (entry.intersectionRatio >= 0.6) return true;
  const screen = entry.rootBounds?.height ?? viewport;
  return entry.intersectionRect.height >= screen * 0.5;
}

/**
 * Calls `onSeen` once the element is seen while the tab is in front, also when the tab comes back
 * to the front with the element already on screen. `active` false watches nothing.
 */
export function useSeen(ref: RefObject<Element | null>, active: boolean, onSeen: () => void): void {
  useEffect(() => {
    const element = ref.current;
    if (!active || element === null) return;
    let inView = false;
    const check = () => {
      if (inView && !document.hidden) onSeen();
    };
    const watch = new IntersectionObserver(
      (entries) => {
        const last = entries.at(-1);
        if (last === undefined) return;
        inView = last.isIntersecting && isSeen(last);
        check();
      },
      { threshold: STEPS },
    );
    watch.observe(element);
    document.addEventListener("visibilitychange", check);
    return () => {
      watch.disconnect();
      document.removeEventListener("visibilitychange", check);
    };
  }, [ref, active, onSeen]);
}
