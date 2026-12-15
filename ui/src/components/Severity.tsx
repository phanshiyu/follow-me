import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Severity } from "../lib/wire.ts";

export const SEVERITIES: readonly Severity[] = ["blocker", "major", "minor"];

const TONE: Record<Severity, string> = {
  blocker: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  major: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  minor: "bg-slate-500/15 text-slate-700 dark:text-slate-300",
};

export function SeverityChip({
  severity,
  className,
  children,
}: {
  severity: Severity;
  className?: string;
  /** Shown after the word, such as a chevron on a chip that opens a menu. */
  children?: ReactNode;
}) {
  return (
    <span className={cn("rounded-full px-2 py-px font-medium text-xs", TONE[severity], className)}>
      {severity}
      {children}
    </span>
  );
}

/** Optional severity: clicking the chosen chip again clears it. Each chip is a 24px target. */
export function SeverityPicker({
  value,
  onChange,
}: {
  value: Severity | null;
  onChange: (severity: Severity | null) => void;
}) {
  return (
    <fieldset className="flex items-center gap-1">
      <legend className="sr-only">Severity</legend>
      {SEVERITIES.map((level, i) => (
        <button
          key={level}
          type="button"
          aria-pressed={value === level}
          aria-keyshortcuts={`Alt+${i + 1}`}
          title={`${level} (Alt+${i + 1})`}
          // The caret stays in the comment box, so typing goes on where it was.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onChange(value === level ? null : level)}
          className={cn(
            "h-6 rounded-full px-2.5 text-xs ring-1 ring-border transition-colors",
            "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus,var(--ring))]",
            value === level ? TONE[level] : "text-muted-foreground hover:bg-muted",
          )}
        >
          {level}
        </button>
      ))}
    </fieldset>
  );
}
