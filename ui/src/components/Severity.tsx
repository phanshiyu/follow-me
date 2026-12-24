import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Severity } from "../lib/wire.ts";

export const SEVERITIES: readonly Severity[] = ["blocker", "major", "minor"];

/** Vermilion for a blocker, amber for major, muted ink for minor: words, never pills. */
const TONE: Record<Severity, string> = {
  blocker: "text-vermilion",
  major: "text-amber-ink",
  minor: "text-muted-foreground",
};

/** The picker's chosen chip carries a wash of its own ink. */
const PRESSED: Record<Severity, string> = {
  blocker: "bg-vermilion/10 text-vermilion ring-vermilion/50",
  major: "bg-amber-ink/12 text-amber-ink ring-amber-ink/50",
  minor: "bg-muted text-foreground ring-rule",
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
    <span
      className={cn(
        "meta inline-flex items-center gap-0.5 font-semibold",
        TONE[severity],
        className,
      )}
    >
      <span className="capitalize">{severity}</span>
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
            "meta h-6 rounded-sm px-2 font-medium ring-1 ring-border transition-colors",
            "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus,var(--ring))]",
            value === level
              ? PRESSED[level]
              : "text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          <span className="capitalize">{level}</span>
        </button>
      ))}
    </fieldset>
  );
}
