import { EllipsisIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { percentOf } from "../lib/coverage.ts";
import { usePage } from "../page.tsx";
import { useCoverageData } from "../store.tsx";

/**
 * Coverage in the ⋯ menu on a phone, where the header has no room for its figure and toggle.
 * Hidden from sm up, where both sit in the header.
 */
function CoverageItems() {
  const data = useCoverageData();
  const { coverageOn, setCoverageOn } = usePage();
  if (data === null) return null;
  return (
    <div className="sm:hidden">
      <DropdownMenuLabel className="font-normal text-muted-foreground text-xs">
        {data.branch.total === 0
          ? "No changed line the tests can run"
          : `Tests ran ${percentOf(data.branch)}% of changed lines`}
      </DropdownMenuLabel>
      <DropdownMenuCheckboxItem checked={coverageOn} onCheckedChange={setCoverageOn}>
        Show coverage
      </DropdownMenuCheckboxItem>
      <DropdownMenuSeparator />
    </div>
  );
}

/** The header's ⋯: page settings, and on a phone what the header has no room for. */
export function PageMenu() {
  const { notify, setNotify } = usePage();
  const blocked = !("Notification" in window) || Notification.permission === "denied";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Page options">
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <CoverageItems />
        <DropdownMenuCheckboxItem
          checked={notify}
          disabled={blocked}
          onCheckedChange={(on) => void setNotify(on)}
        >
          Notify me when the agent replies
        </DropdownMenuCheckboxItem>
        {blocked ? (
          <p className="px-2 pb-1.5 text-muted-foreground text-xs">
            Notifications are blocked in this browser.
          </p>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
