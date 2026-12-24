import { EllipsisIcon } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { percentOf } from "../lib/coverage.ts";
import { saveSingleKeys, saveTheme, type Theme, useSingleKeys, useTheme } from "../lib/prefs.ts";
import { useCoverage, usePage } from "../page.tsx";
import { useCoverageData } from "../store.tsx";
import { useUncoveredSteps } from "./Coverage.tsx";

/** A menu item's key, at its end; the key sheet is where a screen reader hears them. */
const Shortcut = ({ children }: { children: string }) => (
  <span aria-hidden className="ml-auto pl-2">
    <Kbd>{children}</Kbd>
  </span>
);

/**
 * The test run in the ⋯ menu: how much of the new code it ran, whether to show it, and the way to
 * the next line it missed. Only there once a run has arrived.
 */
function CoverageItems({ onStep }: { onStep: () => void }) {
  const data = useCoverageData();
  const { coverageOn, setCoverageOn } = usePage();
  const stale = useCoverage()?.stale.size ?? 0;
  if (data === null) return null;
  const { branch } = data;
  const missed = branch.total - branch.run;
  return (
    <>
      <DropdownMenuLabel className="font-normal text-muted-foreground text-xs">
        {branch.total === 0
          ? "No changed line the tests can run"
          : `Tests ran ${percentOf(branch)}% of changed lines`}
        {stale === 0 ? null : (
          <span className="block font-semibold text-amber-ink">
            Stale for {stale === 1 ? "1 file" : `${stale} files`} the branch changed since
          </span>
        )}
      </DropdownMenuLabel>
      <DropdownMenuCheckboxItem checked={coverageOn} onCheckedChange={setCoverageOn}>
        Show coverage
        <Shortcut>g</Shortcut>
      </DropdownMenuCheckboxItem>
      {coverageOn && missed > 0 ? (
        <DropdownMenuItem onSelect={onStep}>
          {missed} not run: go to next
          <Shortcut>x</Shortcut>
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
    </>
  );
}

const THEMES: readonly (readonly [Theme, string])[] = [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
];

const isTheme = (value: string): value is Theme => THEMES.some(([theme]) => theme === value);

/** The header's ⋯: the test run's figures and the page's settings. */
export function PageMenu({ onKeys }: { onKeys: () => void }) {
  const { notify, setNotify } = usePage();
  const theme = useTheme();
  const singleKeys = useSingleKeys();
  const step = useUncoveredSteps();
  // A step takes focus to its row; closing the menu must not pull it back to ⋯.
  const stepped = useRef(false);
  const blocked = !("Notification" in window) || Notification.permission === "denied";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Page options">
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-64"
        onCloseAutoFocus={(event) => {
          if (!stepped.current) return;
          stepped.current = false;
          event.preventDefault();
          step(1);
        }}
      >
        <CoverageItems
          onStep={() => {
            stepped.current = true;
          }}
        />
        <DropdownMenuCheckboxItem
          checked={notify}
          disabled={blocked}
          onCheckedChange={(on) => void setNotify(on)}
        >
          Notify me of replies
        </DropdownMenuCheckboxItem>
        {blocked ? (
          <p className="px-2 pb-1.5 text-muted-foreground text-xs">
            Notifications are blocked in this browser.
          </p>
        ) : null}
        <DropdownMenuCheckboxItem checked={singleKeys} onCheckedChange={saveSingleKeys}>
          Single-key shortcuts
        </DropdownMenuCheckboxItem>
        <DropdownMenuItem onSelect={onKeys}>
          Keyboard shortcuts
          <Shortcut>?</Shortcut>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="font-normal text-muted-foreground text-xs">
          Theme
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={theme}
          onValueChange={(value) => {
            if (isTheme(value)) saveTheme(value);
          }}
        >
          {THEMES.map(([value, label]) => (
            <DropdownMenuRadioItem key={value} value={value}>
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
