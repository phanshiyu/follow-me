import { CircleAlertIcon, PenLineIcon, XIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const TOAST_MS = 8000;
const EXIT_MS = 120;

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * One toast. It slides in, goes after `ms` (never while the pointer is on it or focus is in it,
 * so a keyboard reader has the time a mouse reader has), and fades out in 120 ms. `ms` null keeps
 * it until dismissed, as for an error.
 */
export function Toast({
  title,
  place,
  preview,
  action,
  onAction,
  onDismiss,
  ms = TOAST_MS,
  tone = "agent",
}: {
  title: string;
  /** A path or place, set in mono as written. */
  place?: string;
  preview?: string;
  /** The one thing to do with it: "View", "Retry", "Show all". */
  action: string;
  onAction: () => void;
  onDismiss: () => void;
  ms?: number | null;
  tone?: "agent" | "error";
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const leave = useCallback(
    (then: () => void) => {
      if (leaving) return;
      if (reducedMotion()) return then();
      setLeaving(true);
      setTimeout(then, EXIT_MS);
    },
    [leaving],
  );
  useEffect(() => {
    if (hovered || focused || ms === null) return;
    const timer = setTimeout(() => leave(onDismiss), ms);
    return () => clearTimeout(timer);
  }, [hovered, focused, ms, onDismiss, leave]);
  return (
    <article
      aria-label={tone === "error" ? "Error" : "Notification"}
      role={tone === "error" ? "alert" : undefined}
      className={cn(
        "pointer-events-auto flex w-80 max-w-[calc(100vw-2rem)] items-start gap-2 rounded-[4px] border border-border bg-popover py-3 pr-2 pl-3.5 text-popover-foreground text-sm shadow-sheet",
        "motion-safe:fade-in motion-safe:slide-in-from-right-2 motion-safe:animate-in motion-safe:duration-[180ms] motion-safe:ease-out",
        leaving && "motion-safe:fade-out motion-safe:animate-out motion-safe:duration-[120ms]",
        leaving && "opacity-0",
        tone === "error" ? "border-l-2 border-l-vermilion" : "border-l-2 border-l-violet-ink",
      )}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            "meta flex items-center gap-1.5 font-semibold",
            tone === "error" ? "text-vermilion" : "text-violet-ink",
          )}
        >
          <Mark tone={tone} />
          {title}
        </div>
        {place === undefined ? null : (
          <div className="mt-0.5 truncate font-mono text-muted-foreground text-ui" title={place}>
            {place}
          </div>
        )}
        {/* The agent's words are serif; the page's own error is the page's sans. */}
        {preview === undefined ? null : (
          <div
            className={cn(
              "mt-1 text-foreground text-sm",
              // An error has to say what did not happen, so it gets the third line it may need.
              tone === "agent" ? "line-clamp-2 font-serif" : "line-clamp-3",
            )}
          >
            {preview}
          </div>
        )}
        <Button variant="ink" size="xs" className="mt-2" onClick={() => leave(onAction)}>
          {action}
        </Button>
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        className="text-muted-foreground"
        aria-label="Dismiss notification"
        onClick={() => leave(onDismiss)}
      >
        <XIcon />
      </Button>
    </article>
  );
}

function Mark({ tone }: { tone: "agent" | "error" }): ReactNode {
  if (tone === "error") {
    return <CircleAlertIcon aria-hidden className="size-3.5 shrink-0" />;
  }
  return <PenLineIcon aria-hidden className="size-3 shrink-0" />;
}
