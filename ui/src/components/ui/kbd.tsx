import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A key cap, the one shape for every key the page names. */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[2px] border border-border px-1 font-mono text-caption not-italic leading-none",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
