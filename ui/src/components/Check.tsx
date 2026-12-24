import { type ReactNode, useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";

/** A checkbox with its visible label in one 28px row; name is what a screen reader hears. */
export function Check({
  checked,
  onChange,
  name,
  children,
  className,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  name: string;
  /** The visible word; a box without one is named only to a screen reader and by its tooltip. */
  children?: ReactNode;
  className?: string;
}) {
  const id = useId();
  // The whole row is the target: the label wraps the box, so a click anywhere on its 28px toggles.
  return (
    <label
      htmlFor={id}
      title={children === undefined ? name : undefined}
      className={cn(
        "-ml-1.5 mr-0 flex h-7 shrink-0 cursor-pointer select-none items-center gap-2 rounded-md px-1.5 text-muted-foreground text-xs hover:bg-muted/60 hover:text-foreground",
        className,
      )}
    >
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(on) => onChange(on === true)}
        aria-label={name}
      />
      {children}
    </label>
  );
}
