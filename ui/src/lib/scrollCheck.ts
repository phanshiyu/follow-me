// One scroll and resize listener for everything that asks, a frame at a time, where it now sits.
// Sticky bars use it rather than an observer, which misses a jump that carries an element from
// below the screen to above it in one go.

import { useEffect } from "react";

const checks = new Set<() => void>();
let frame = 0;

function run(): void {
  frame = 0;
  for (const check of checks) check();
}

function schedule(): void {
  if (frame === 0) frame = requestAnimationFrame(run);
}

/** Runs `check` now, and again after every scroll or resize. Pass a stable function. */
export function useScrollCheck(check: () => void): void {
  useEffect(() => {
    if (checks.size === 0) {
      window.addEventListener("scroll", schedule, { passive: true });
      window.addEventListener("resize", schedule);
    }
    checks.add(check);
    check();
    return () => {
      checks.delete(check);
      if (checks.size > 0) return;
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
      frame = 0;
    };
  }, [check]);
}
