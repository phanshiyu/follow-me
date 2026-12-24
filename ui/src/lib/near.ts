// Whether an element is close enough to the screen to be worth colouring.

import { type RefObject, useEffect, useState } from "react";

/** Colour is in place this far above and below the screen, ahead of a scroll. */
const AHEAD = "150% 0px";

const watched = new Map<Element, (near: boolean) => void>();
let observer: IntersectionObserver | null = null;

function holdsSelection(element: Element): boolean {
  const selection = window.getSelection();
  return selection !== null && !selection.isCollapsed && selection.containsNode(element, true);
}

function watch(element: Element, tell: (near: boolean) => void): () => void {
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        // Colour that goes takes its text nodes with it, and a selection in them.
        if (!entry.isIntersecting && holdsSelection(entry.target)) continue;
        watched.get(entry.target)?.(entry.isIntersecting);
      }
    },
    // The document by name: the margin is ignored for the implicit root when the page is framed.
    { root: document, rootMargin: AHEAD },
  );
  watched.set(element, tell);
  observer.observe(element);
  return () => {
    watched.delete(element);
    observer?.unobserve(element);
  };
}

export function useNear(ref: RefObject<Element | null>): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = ref.current;
    return element === null ? undefined : watch(element, setNear);
  }, [ref]);
  return near;
}
