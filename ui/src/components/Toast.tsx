import { BotIcon, CircleAlertIcon, XIcon } from "lucide-react";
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
  preview,
  action,
  onAction,
  onDismiss,
  ms = TOAST_MS,
  tone = "agent",
}: {
  title: string;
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
        "pointer-events-auto flex w-80 max-w-[calc(100vw-2rem)] items-start gap-2.5 rounded-lg border bg-popover p-3 text-popover-foreground text-sm shadow-lg",
        "motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:animate-in motion-safe:duration-200 motion-safe:ease-out",
        leaving && "motion-safe:fade-out motion-safe:animate-out motion-safe:duration-[120ms]",
        leaving && "opacity-0",
        tone === "error" && "border-destructive/40",
      )}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <Mark tone={tone} />
      <div className="min-w-0 flex-1">
        <div className="font-medium">{title}</div>
        {preview === undefined ? null : (
          <div className="line-clamp-2 text-muted-foreground text-xs">{preview}</div>
        )}
        <Button
          size="xs"
          variant={tone === "error" ? "outline" : "default"}
          className="mt-2"
          onClick={() => leave(onAction)}
        >
          {action}
        </Button>
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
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
    return <CircleAlertIcon aria-hidden className="mt-0.5 size-5 shrink-0 text-destructive" />;
  }
  return (
    <span
      aria-hidden
      className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-[var(--ref-violet)] text-white"
    >
      <BotIcon className="size-3" />
    </span>
  );
}
