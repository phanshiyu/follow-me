import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { isMac } from "../lib/definition.ts";
import { useSingleKeys } from "../lib/prefs.ts";

const MOD = isMac(navigator.platform) ? "⌘" : "Ctrl";

type Group = { readonly title: string; readonly keys: readonly (readonly [string, string])[] };

/** Every key on the page, grouped by what the reviewer is doing. */
const GROUPS: readonly Group[] = [
  {
    title: "Move",
    keys: [
      [`${MOD} K`, "Go to a commit, file, thread or action"],
      ["j  k", "Next or previous commit"],
      ["n", "Next unread commit"],
      ["s", "All commits, or the index when it is open"],
      ["[", "Show or hide the index"],
      ["↑ ↓", "Commits in the index, rows in a hunk"],
      ["Alt ←", "Back to where a jump started"],
    ],
  },
  {
    title: "Pick and comment",
    keys: [
      ["Space", "Pick or unpick a row"],
      ["Shift ↑ ↓", "Extend the picked rows"],
      ["a", "Ask about the picked rows"],
      ["f", "Flag the picked rows"],
      ["d", "Ask the agent to draw the picked rows"],
      ["e", "Edit the commit message at the top"],
      ["r", "Ask for three versions of it"],
      ["h", "Fold the versions, to read what they cover"],
      ["z  Z", "Take back the last message you changed, or put it back"],
      [`${MOD} ↵`, "Send the comment"],
      ["Esc", "Clear the pick or close the box"],
    ],
  },
  {
    title: "Agent",
    keys: [
      ["u  U", "Next or previous open thread"],
      ["↵", "On a reply, walk through the places it points at"],
      [".  ,", "Next or previous step of the walk"],
      ["Esc", "End the walk"],
      [MOD, "Hold and click a name to go to its definition"],
    ],
  },
  {
    title: "Coverage",
    keys: [
      ["x  X", "Next or previous line the tests didn't run"],
      ["g", "Show or hide coverage"],
    ],
  },
  {
    title: "Review",
    keys: [
      ["v", "Mark the commit at the top read"],
      [`${MOD} ⇧ ↵`, "Submit review"],
      ["?", "This sheet"],
    ],
  },
];

function Keys({ keys }: { keys: string }) {
  return (
    <span className="flex shrink-0 gap-1">
      {keys.split("  ").map((key) => (
        <Kbd key={key} className="min-w-6 whitespace-nowrap">
          {key}
        </Kbd>
      ))}
    </span>
  );
}

export function KeySheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const singleKeys = useSingleKeys();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl"
        // Focus the sheet itself: a ring on the close button reads as though it were chosen.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          {singleKeys ? null : (
            <p className="font-serif text-[15px] text-muted-foreground italic">
              Single-key shortcuts are off; turn them on in the ⋯ menu.
            </p>
          )}
        </DialogHeader>
        <div className="columns-1 gap-8 sm:columns-2">
          {GROUPS.map((group) => (
            <section key={group.title} className="mb-5 break-inside-avoid">
              <h3 className="smallcaps mb-2 flex items-center gap-2 font-serif text-entry text-muted-foreground after:h-px after:flex-1 after:bg-border">
                {group.title}
              </h3>
              <dl className="space-y-1.5 text-sm">
                {group.keys.map(([keys, what]) => (
                  <div
                    key={`${keys}-${what}`}
                    className="flex flex-row-reverse items-baseline justify-between gap-4"
                  >
                    <dt>
                      <Keys keys={keys} />
                    </dt>
                    <dd>{what}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
