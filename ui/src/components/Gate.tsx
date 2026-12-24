import type { ComponentProps, MouseEvent, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useWriteGate } from "../page.tsx";

/**
 * A tooltip on a control, or the control alone when there is nothing to say. Needs a
 * TooltipProvider above it, which ReviewPage gives the whole page.
 */
export function Tip({
  tip,
  offset = 0,
  children,
}: {
  tip: ReactNode | null;
  /** Pixels between the control and the tooltip, to clear what sits right beside it. */
  offset?: number;
  children: ReactNode;
}) {
  if (tip === null || tip === undefined || tip === "") return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent sideOffset={offset}>{tip}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A button that writes to the review. While nothing can be saved it stays focusable but inert,
 * dimmed, and its tooltip says why; a disabled button would hide that reason from the keyboard.
 */
export function WriteButton({
  tip = null,
  onClick,
  className,
  ...props
}: ComponentProps<typeof Button> & { tip?: ReactNode | null }) {
  const { canWrite, reason } = useWriteGate();
  const inert = (event: MouseEvent<HTMLButtonElement>) => event.preventDefault();
  return (
    <Tip tip={canWrite ? tip : reason}>
      <Button
        {...props}
        aria-disabled={canWrite ? undefined : true}
        onClick={canWrite ? onClick : inert}
        className={cn(className, !canWrite && "cursor-not-allowed opacity-50")}
      />
    </Tip>
  );
}
