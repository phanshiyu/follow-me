// A strip that lies over the page under the header: its height goes into --over-h, which the index
// starts below, so the strip never covers the index's heading.

import { type RefObject, useLayoutEffect } from "react";

export function useOverlay(ref: RefObject<HTMLElement | null>, over: boolean): void {
  useLayoutEffect(() => {
    const strip = ref.current;
    if (!over || strip === null) return;
    const root = document.documentElement;
    const measure = () =>
      root.style.setProperty("--over-h", `${strip.getBoundingClientRect().height}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--over-h");
    };
  }, [ref, over]);
}
