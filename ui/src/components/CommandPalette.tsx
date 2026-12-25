import { SearchIcon } from "lucide-react";
import { type KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { asText } from "../lib/bytes.ts";
import { filesOf } from "../lib/commit.ts";
import { useMedia } from "../lib/media.ts";
import { continueAt } from "../lib/outline.ts";
import { saveTheme } from "../lib/prefs.ts";
import { bareTitle } from "../lib/title.ts";
import { goToFile, goToThread, scrollToCommit, useCurrent, usePage } from "../page.tsx";
import { useCoverageData, useDerived, useReview } from "../store.tsx";
import { useDrawCurrent, useDrawPick } from "./Drawings.tsx";
import { useMarks } from "./Index.tsx";
import { SUBMIT_KEYS } from "./SubmitDialog.tsx";

type Kind = "Commit" | "File" | "Thread" | "Action";

/** The heading over each kind's rows, in the order the list sets them. */
const HEADINGS: readonly (readonly [Kind, string])[] = [
  ["Action", "Actions"],
  ["Commit", "Commits"],
  ["File", "Files"],
  ["Thread", "Threads"],
];

/** One thing the palette can go to or do. */
type Entry = {
  readonly key: string;
  readonly kind: Kind;
  readonly label: string;
  /** Muted words after the label: where it is. */
  readonly hint: string;
  /** The label is the agent's words, set in its serif as they are on the page. */
  readonly agent?: boolean;
  readonly run: () => void;
};

/** How many entries the list shows at once; typing narrows the rest in. */
const SHOWN = 60;

/**
 * An entry's words in the voice they have on the page. A path gives up its folder before its
 * file's name, so a narrow list still says which file it is.
 */
function Label({ entry }: { entry: Entry }) {
  if (entry.kind === "File") {
    const cut = entry.label.lastIndexOf("/") + 1;
    return (
      <span className="flex min-w-0 font-mono text-ui" title={entry.label}>
        <span className="truncate text-muted-foreground">{entry.label.slice(0, cut)}</span>
        <span className="max-w-full shrink-0 truncate">{entry.label.slice(cut)}</span>
      </span>
    );
  }
  return (
    <span
      className={cn(
        "min-w-0 truncate",
        (entry.kind === "Commit" || entry.agent === true) && "font-serif text-entry",
      )}
    >
      {entry.label}
    </span>
  );
}

/** Every word typed appears somewhere in the label, hint or kind, in any order. */
export function matches(entry: Pick<Entry, "kind" | "label" | "hint">, query: string): boolean {
  const haystack = `${entry.kind} ${entry.label} ${entry.hint}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "")
    .every((word) => haystack.includes(word));
}

function useEntries(actions: { submit: () => void; keys: () => void }): readonly Entry[] {
  const { state } = useReview();
  const { units } = useDerived();
  const { indexOpen, setIndexOpen, coverageOn, setCoverageOn } = usePage();
  const hasCoverage = useCoverageData() !== null;
  const marks = useMarks();
  const phone = useMedia("(max-width: 639px)");
  const drawPick = useDrawPick();
  const drawCurrent = useDrawCurrent();
  const current = useCurrent();
  return useMemo(() => {
    const commits = state.commits.map(
      (c): Entry => ({
        key: `c${c.index}`,
        kind: "Commit",
        label: `${c.index + 1} · ${bareTitle(c.message)}`,
        hint: "",
        run: () => scrollToCommit(c.index),
      }),
    );
    const files = state.commits.flatMap((c) =>
      filesOf(c, units).map(
        (f): Entry => ({
          key: `f${c.index}|${f.path}`,
          kind: "File",
          label: asText(f.path),
          hint: `in commit ${c.index + 1}`,
          run: () => goToFile(c.index, f.path),
        }),
      ),
    );
    const said = [...state.comments, ...(state.carried ?? []).map((c) => c.comment)];
    const threads = said.map((c): Entry => {
      const commit = c.anchor.kind === "plan" ? null : c.anchor.commit;
      return {
        key: `t${c.id}`,
        kind: "Thread",
        // A drawing request may have no words of its own.
        label: c.body.split("\n")[0] || (c.draw === true ? "Diagram request" : ""),
        agent: c.author === "agent",
        hint: commit === null ? "on the branch" : `in commit ${commit + 1}`,
        run: () => goToThread(c.id, commit),
      };
    });
    const next = continueAt(marks);
    const act = (key: string, label: string, run: () => void, hint = ""): Entry => ({
      key: `a${key}`,
      kind: "Action",
      label,
      hint,
      run,
    });
    // The next unread commit leads, so Enter on an empty box reads on rather than submits.
    const doing = [
      ...(next === null
        ? []
        : [act("next", `Next unread commit (${next + 1})`, () => scrollToCommit(next), "n")]),
      act("submit", "Submit review", actions.submit, SUBMIT_KEYS),
      // On a phone the index is hidden whatever its setting, so there is nothing to toggle.
      ...(phone
        ? []
        : [
            act(
              "index",
              indexOpen ? "Hide the index" : "Show the index",
              () => setIndexOpen(!indexOpen),
              "[",
            ),
          ]),
      ...(hasCoverage
        ? [
            act(
              "coverage",
              coverageOn ? "Hide coverage" : "Show coverage",
              () => setCoverageOn(!coverageOn),
              "g",
            ),
          ]
        : []),
      ...(drawPick === null ? [] : [act("draw-pick", "Draw the picked rows", drawPick, "d")]),
      ...(drawCurrent === null
        ? []
        : [act("draw-commit", `Draw commit ${current + 1}`, drawCurrent)]),
      act("keys", "Keyboard shortcuts", actions.keys, "?"),
      act("light", "Theme: Light", () => saveTheme("light")),
      act("dark", "Theme: Dark", () => saveTheme("dark")),
      act("system", "Theme: System", () => saveTheme("system")),
    ];
    return [...doing, ...commits, ...files, ...threads];
  }, [
    state.commits,
    state.comments,
    state.carried,
    units,
    marks,
    indexOpen,
    setIndexOpen,
    coverageOn,
    setCoverageOn,
    hasCoverage,
    actions,
    phone,
    drawPick,
    drawCurrent,
    current,
  ]);
}

/**
 * ⌘K: one box to go to any commit, file or thread, or to run a page action. The arrows move, Enter
 * goes there and focus follows; the dialog closes first so the jump keeps it.
 */
export function CommandPalette({
  open,
  onOpenChange,
  onSubmit,
  onKeys,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: () => void;
  onKeys: () => void;
}) {
  const actions = useMemo(() => ({ submit: onSubmit, keys: onKeys }), [onSubmit, onKeys]);
  const entries = useEntries(actions);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const pending = useRef<(() => void) | null>(null);
  const list = useId();
  const found = useMemo(
    () => entries.filter((e) => matches(e, query)).slice(0, SHOWN),
    [entries, query],
  );
  const at = Math.min(active, Math.max(0, found.length - 1));
  const optionId = (i: number) => `${list}-${i}`;

  const choose = (entry: Entry | undefined) => {
    if (entry === undefined) return;
    pending.current = entry.run;
    onOpenChange(false);
  };
  const move = (to: number) => {
    const next = (to + found.length) % Math.max(1, found.length);
    setActive(next);
    document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") move(at + 1);
    else if (event.key === "ArrowUp") move(at - 1);
    else if (event.key === "Enter") choose(found[at]);
    else return;
    event.preventDefault();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) return;
        setQuery("");
        setActive(0);
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="top-[15vh] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
        onCloseAutoFocus={(event) => {
          const run = pending.current;
          if (run === null) return;
          pending.current = null;
          event.preventDefault();
          run();
        }}
      >
        <DialogTitle className="sr-only">Go to</DialogTitle>
        <div className="flex items-center gap-2.5 border-border border-b px-4">
          <SearchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <input
            role="combobox"
            aria-expanded
            aria-controls={list}
            aria-activedescendant={found.length === 0 ? undefined : optionId(at)}
            aria-label="Go to a commit, file, thread or action"
            placeholder="Go to a commit, file, thread or action…"
            className="h-12 min-w-0 flex-1 bg-transparent font-serif text-body outline-none placeholder:text-muted-foreground placeholder:italic"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
          />
        </div>
        <div
          id={list}
          role="listbox"
          aria-label="Results"
          className="scroll-fade-y max-h-[min(60vh,420px)] scroll-py-8 overflow-y-auto p-1.5"
        >
          {found.length === 0 ? (
            <p className="px-3 py-6 text-center font-serif text-[15px] text-muted-foreground italic">
              Nothing matches.
            </p>
          ) : (
            HEADINGS.map(([kind, heading]) => {
              const rows = found.flatMap((entry, i) => (entry.kind === kind ? [{ entry, i }] : []));
              if (rows.length === 0) return null;
              return (
                <fieldset key={kind} aria-label={heading} className="min-w-0">
                  <div
                    aria-hidden
                    className="smallcaps px-2.5 pt-2 pb-1 font-serif text-entry text-muted-foreground"
                  >
                    {heading}
                  </div>
                  {rows.map(({ entry, i }) => (
                    <div
                      key={entry.key}
                      id={optionId(i)}
                      role="option"
                      tabIndex={-1}
                      aria-selected={i === at}
                      onPointerMove={() => setActive(i)}
                      // On press, and without taking focus from the box, as a combobox's options do.
                      onMouseDown={(event) => {
                        event.preventDefault();
                        choose(entry);
                      }}
                      className={cn(
                        "flex cursor-default items-baseline gap-3 rounded-sm px-2.5 py-1.5 text-sm",
                        i === at && "rounded-l-none bg-accent shadow-[inset_2px_0_0_var(--ochre)]",
                      )}
                    >
                      <Label entry={entry} />
                      {entry.hint === "" ? null : (
                        <span className="ml-auto shrink-0 text-muted-foreground text-ui">
                          {entry.hint}
                        </span>
                      )}
                    </div>
                  ))}
                </fieldset>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
