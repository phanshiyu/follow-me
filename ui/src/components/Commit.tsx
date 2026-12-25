// Committing the draft: the button that shows there is something to commit, and the dialog that says
// what will be written and asks what the page cannot answer itself.

import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api } from "../lib/api.ts";
import { asText } from "../lib/bytes.ts";
import type { Shown } from "../lib/draft.ts";
import {
  type Answers,
  changedSince,
  NO_ANSWERS,
  type Preview,
  previewOf,
  requestOf,
} from "../lib/finish.ts";
import { placeNow, storedWordings } from "../lib/messages.ts";
import type { Messages } from "../lib/wire.ts";
import { useActions, useReviewSelect } from "../store.tsx";
import { WHY } from "./Draft.tsx";
import { WriteButton } from "./Gate.tsx";

/** In the header while the tree holds something no commit has. */
export function CommitButton({ onOpen }: { onOpen: () => void }) {
  const show = useReviewSelect((view) => {
    const { draft, total } = view.shown;
    const files = draft !== null && (total > 0 || draft.names.length > 0);
    const words = view.messages.edits.some((e) => e.commit !== null);
    return (
      draft?.state !== "paused" &&
      (files || words) &&
      view.finish?.state !== "working" &&
      !view.ended
    );
  });
  if (!show) return null;
  return (
    <WriteButton
      size="sm"
      variant="outline"
      className="h-[30px] rounded-[4px] px-3 text-ui"
      tip="Commit the draft as the page shows it"
      onClick={onOpen}
    >
      Commit
    </WriteButton>
  );
}

const radio = "mt-1 size-3.5 shrink-0 accent-[var(--ochre-ink)]";

/** The commits the split gets, and which of them the draft changes. */
function Commits({ commits }: { commits: Preview["commits"] }) {
  return (
    <ol className="space-y-1.5">
      {commits.map((commit) => (
        <li key={commit.index} className="flex items-baseline gap-2.5">
          <span className="w-5 shrink-0 text-right text-ochre-ink tabular-nums">
            {commit.index + 1}
          </span>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <span className="font-serif text-entry">{commit.title}</span>
            <span className="block text-muted-foreground text-ui">
              {commit.emptied
                ? "dropped, as the draft leaves nothing in it"
                : [
                    ...(commit.reworded ? ["your new message"] : []),
                    ...(commit.changed.length === 0
                      ? []
                      : [`fixes in ${commit.changed.map(asText).join(", ")}`]),
                  ].join(", ") || "as you read it"}
              {commit.unsaved ? (
                <span className="text-amber-ink">; your unsaved words are not in it</span>
              ) : null}
            </span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** A list of lost trailers longer than this is folded. */
const LOST_SHOWN = 3;

/**
 * The trailers of the commits being replaced that no new message holds. Dropping one can be right,
 * so it is only said, quietly, after what the reader has to answer. It is text from the branch,
 * kept from reordering what is around it.
 */
function Lost({ lost }: { lost: Messages["lost"] }) {
  if (lost === undefined || lost.trailers.length === 0) return null;
  const total = lost.trailers.length + lost.more;
  const list = (
    <ul className="mt-1.5 space-y-1.5">
      {lost.trailers.map(({ trailer, count, from }) => (
        <li key={trailer} className="[overflow-wrap:anywhere]">
          <bdi className="block whitespace-pre-wrap font-mono text-[13px] text-foreground">
            {trailer}
          </bdi>
          from <span className="font-mono text-[13px]">{from[0]?.commit.slice(0, 7)}</span>{" "}
          <bdi>{from[0]?.title}</bdi>
          {count > 1 ? ` and ${count - 1} more` : null}
        </li>
      ))}
      {lost.more > 0 ? <li>and {lost.more} more</li> : null}
    </ul>
  );
  const said =
    total === 1
      ? "No new message has this trailer of the original commits:"
      : `No new message has these ${total} trailers of the original commits:`;
  return (
    <section
      aria-label="Trailers left out"
      className="border-border border-t pt-3 text-muted-foreground text-ui"
    >
      {total > LOST_SHOWN ? (
        <details>
          <summary className="cursor-pointer">{said.slice(0, -1)}</summary>
          {list}
        </details>
      ) : (
        <>
          <p>{said}</p>
          {list}
        </>
      )}
    </section>
  );
}

type Ask = {
  readonly preview: Preview;
  readonly answers: Answers;
  readonly onAnswer: (next: Partial<Answers>) => void;
};

/** Where the lines no commit has go. */
function Loose({ preview, answers, onAnswer }: Ask) {
  const group = useId();
  const { loose, commits } = preview;
  if (loose === null) return null;
  return (
    <fieldset className="space-y-2 border-border border-t pt-3">
      <legend className="sr-only">Where the lines in no commit go</legend>
      <p className="text-ui">
        <span className="font-mono text-[13px]">{loose.files.map(asText).join(", ")}</span> has
        changes in no commit yet. Put them in:
      </p>
      <label className="flex items-start gap-2">
        <input
          type="radio"
          name={group}
          className={radio}
          checked={answers.into === "new"}
          onChange={() => onAnswer({ into: "new" })}
        />
        <span className="min-w-0 flex-1 space-y-1">
          <span className="block text-ui">a new commit</span>
          <input
            type="text"
            aria-label="Message of the new commit"
            className="w-full rounded-[4px] border border-rule bg-transparent px-2 py-1 font-serif text-entry outline-none focus-visible:outline-2 focus-visible:outline-[var(--focus)] focus-visible:outline-solid"
            value={answers.message ?? loose.suggestion}
            onFocus={() => onAnswer({ into: "new" })}
            onChange={(event) => onAnswer({ message: event.target.value })}
          />
        </span>
      </label>
      {commits.map((commit) => (
        <label key={commit.index} className="flex items-start gap-2 text-ui">
          <input
            type="radio"
            name={group}
            className={radio}
            checked={answers.into === commit.index}
            onChange={() => onAnswer({ into: commit.index })}
          />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            commit {commit.index + 1} · {commit.title}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** Files the page names only: each is committed or left out on the reader's word. */
function Named({ preview, answers, onAnswer }: Ask) {
  const group = useId();
  const untracked = preview.names.filter((n) => n.why === "untracked");
  const tracked = preview.names.filter((n) => n.why !== "untracked");
  const said = (why: (typeof tracked)[number]["why"]) =>
    why === "mode" ? "executable bit changed; its lines go in either way" : WHY[why];
  if (preview.names.length + preview.removed.length === 0) return null;
  return (
    <div className="space-y-3 border-border border-t pt-3 text-ui">
      {preview.removed.length === 0 ? null : (
        <p>
          <span className="font-mono text-[13px] [overflow-wrap:anywhere]">
            {preview.removed.map(asText).join(", ")}
          </span>{" "}
          is removed from git and kept on disk. The commit removes it too.
        </p>
      )}
      {tracked.length === 0 ? null : <p>The page does not show these changes. For each one:</p>}
      {tracked.map((named) => (
        <fieldset
          key={`${named.path}|${named.why}`}
          className="flex flex-wrap items-center gap-x-4 gap-y-1"
        >
          <legend className="sr-only">{asText(named.path)}</legend>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <span className="font-mono text-[13px]">{asText(named.path)}</span>{" "}
            <span className="text-muted-foreground">{said(named.why)}</span>
          </span>
          {([true, false] as const).map((commit) => (
            <label key={String(commit)} className="flex items-center gap-1.5">
              <input
                type="radio"
                name={`${group}${named.path}`}
                className="size-3.5 accent-[var(--ochre-ink)]"
                checked={answers.named.get(named.path) === commit}
                onChange={() => onAnswer({ named: new Map(answers.named).set(named.path, commit) })}
              />
              {commit ? "commit it" : "leave it out"}
            </label>
          ))}
        </fieldset>
      ))}
      {untracked.length === 0 ? null : (
        <div className="space-y-1.5">
          <p>
            Not in git, so in no commit:{" "}
            <span className="font-mono text-[13px] [overflow-wrap:anywhere]">
              {untracked.map((n) => asText(n.path)).join(", ")}
            </span>
            . Run <span className="font-mono text-[13px]">git add</span> on what belongs in one.
          </p>
          <div className="flex items-center gap-2">
            <Checkbox
              id={`${group}leave`}
              checked={answers.leaveUntracked}
              onCheckedChange={(checked) => onAnswer({ leaveUntracked: checked === true })}
            />
            <label htmlFor={`${group}leave`}>Leave them out</label>
          </div>
        </div>
      )}
    </div>
  );
}

/** The commits an editor holds unsaved words for. */
function unsavedFor(shown: Shown, messages: Messages): ReadonlySet<number> {
  const count = shown.state.commits.length;
  return new Set(storedWordings().flatMap((s) => placeNow(s.wording, messages, count) ?? []));
}

export function CommitDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const shown = useReviewSelect((view) => (open ? view.shown : null));
  const messages = useReviewSelect((view) => view.messages);
  const branch = useReviewSelect((view) => view.state.anchor.branch);
  const done = useReviewSelect((view) => view.finish?.state === "done");
  const { run } = useActions();
  // Kept while the dialog is closed, so trying again starts from what was answered.
  const [answers, setAnswers] = useState<Answers>(NO_ANSWERS);
  useEffect(() => {
    if (done) setAnswers(NO_ANSWERS);
  }, [done]);
  const draft = shown?.draft ?? null;
  // The draft the reader opened this on, which is the only one they have looked at.
  const [opened, setOpened] = useState<typeof draft>(null);
  const [said, setSaid] = useState<number | null>(null);
  useEffect(() => {
    if (!open) {
      setOpened(null);
      setSaid(null);
      return;
    }
    // A draft still being drawn has no number yet, and is waited for.
    if (opened === null && draft !== null && draft.content >= 0) setOpened(draft);
    if (said === null) setSaid(messages.rev);
  }, [open, draft, opened, said, messages.rev]);
  const stale = opened !== null && draft !== null && draft.content !== opened.content;
  const rewordedSince = said !== null && said !== messages.rev;
  const changed = stale ? changedSince(opened, draft) : [];
  const preview =
    shown === null ? null : previewOf(shown, answers.named, messages, unsavedFor(shown, messages));
  // A clean tree has no draft to number.
  const content = draft === null ? 0 : (opened?.content ?? null);
  const request =
    preview === null || content === null || stale || rewordedSince
      ? null
      : requestOf({ ...preview, content }, answers);
  const onAnswer = (next: Partial<Answers>) => setAnswers((now) => ({ ...now, ...next }));
  const commit = () => {
    if (request === null) return;
    onOpenChange(false);
    void run(() => api.finish(request));
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Commit the draft</DialogTitle>
          <DialogDescription>
            {preview?.wordsOnly === true ? (
              <>
                No file changed, so <span className="font-mono">{branch}</span> gets no new commit.
                Only the split branch is rewritten, with your new messages:
              </>
            ) : (
              <>
                <span className="font-mono">{branch}</span> gets one new commit with the fixes. The
                split branch gets these commits, with each fix inside its own:
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {preview === null ? (
          <p className="text-muted-foreground text-ui">
            The page has stopped following the working tree, so there is nothing to commit.
          </p>
        ) : (
          <div className="-mx-5 min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-0.5">
            <Commits commits={preview.commits} />
            <Loose preview={preview} answers={answers} onAnswer={onAnswer} />
            <Named preview={preview} answers={answers} onAnswer={onAnswer} />
            <Lost lost={messages.lost} />
          </div>
        )}
        {stale ? (
          <p role="alert" className="border-border border-t pt-3 text-ui">
            <span className="font-mono text-[13px] [overflow-wrap:anywhere]">
              {changed.length === 0 ? "The draft" : changed.map(asText).join(", ")}
            </span>{" "}
            changed since you opened this. Look at it on the page, then commit.
          </p>
        ) : null}
        {rewordedSince && !stale ? (
          <p role="alert" className="border-border border-t pt-3 text-ui">
            A message changed since you opened this. Close it, look at the page, then commit.
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {stale || rewordedSince ? "Look at the page" : "Not yet"}
          </Button>
          <WriteButton disabled={request === null} onClick={commit}>
            Commit
          </WriteButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
