import { WorkflowIcon, XIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { followable } from "../lib/anchorRows.ts";
import { announce } from "../lib/announce.ts";
import { api } from "../lib/api.ts";
import {
  acceptance,
  chipText,
  drawCommit,
  drawingLabel,
  drawRows,
  openOffers,
  wideAt,
} from "../lib/drawings.ts";
import { sameList } from "../lib/external.ts";
import { ownersOf } from "../lib/rows.ts";
import type { NewComment, Offer, OfferId, ProjectedCommit, UnitId } from "../lib/wire.ts";
import { useCurrent, usePageActions, usePageSelect, useWriteGate } from "../page.tsx";
import {
  derivedOf,
  placementsOf,
  useActions,
  useDerived,
  useReviewNow,
  useReviewSelect,
} from "../store.tsx";
import { CarriedCard } from "./Carried.tsx";
import { MarginSpan } from "./Margin.tsx";
import { Card, Text, ThreadCard, TurnHead, WaitingLine } from "./Thread.tsx";

/**
 * Posts a request for a diagram, as every Draw control does: refused with the gate's reason while
 * nothing can be saved, and told to screen readers once asked, since nothing on screen moves focus.
 */
export function useAskDrawing(): (request: NewComment) => Promise<boolean> {
  const { run } = useActions();
  const { canWrite, reason } = useWriteGate();
  const now = useReviewNow();
  return useCallback(
    async (request: NewComment) => {
      if (!canWrite) {
        announce(reason ?? "Nothing can be saved right now.");
        return false;
      }
      const { anchor } = request;
      const rows = anchor.kind === "hunk" ? now().shown.rows.get(anchor.unit) : undefined;
      const ok = await run(() => api.comment({ ...request, anchor: followable(anchor, rows) }));
      if (ok) announce("Asked the agent for a diagram");
      return ok;
    },
    [canWrite, reason, run, now],
  );
}

/** Asks for a diagram of the picked rows and clears the pick; null while nothing is picked. */
export function useDrawPick(): (() => void) | null {
  const askDrawing = useAskDrawing();
  const pick = usePageSelect((data) => data.pick);
  const { setPick } = usePageActions();
  const commits = useReviewSelect((view) => view.state.commits);
  const { units, owners } = useDerived();
  return useMemo(() => {
    if (pick === null) return null;
    const hunk = units.get(pick.unit);
    const commit = commits[pick.commit];
    if (hunk?.kind !== "hunk" || commit === undefined) return null;
    const request = drawRows(hunk, commit, ownersOf(hunk, owners), pick.lines);
    return () => {
      void askDrawing(request).then((ok) => {
        if (ok) setPick(null);
      });
    };
  }, [pick, setPick, units, owners, commits, askDrawing]);
}

/** Asks for a diagram of the commit at the top of the page. */
export function useDrawCurrent(): (() => void) | null {
  const askDrawing = useAskDrawing();
  const commits = useReviewSelect((view) => view.state.commits);
  const commit = commits[useCurrent()];
  return useMemo(
    () => (commit === undefined ? null : () => void askDrawing(drawCommit(commit))),
    [commit, askDrawing],
  );
}

/** Full width in the text column: a diagram is never narrower than the code it explains. */
const WIDE = "ml-0 max-w-none";

/** The agent's offer to draw, one italic line; × shows while the line is in use. */
function Chip({
  offer,
  onAccept,
  onDismiss,
}: {
  offer: Offer;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="group/offer flex items-start gap-1 text-muted-foreground">
      <button
        type="button"
        title="Ask the agent to draw it"
        onClick={onAccept}
        className="flex min-w-0 items-start gap-2 rounded-sm text-left font-serif text-entry italic leading-6 underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]"
      >
        <WorkflowIcon aria-hidden className="mt-1 size-4 shrink-0 text-violet-ink" />
        <span className="line-clamp-2">{chipText(offer.label)}</span>
      </button>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Dismiss offer: ${offer.label}`}
        className="opacity-0 focus-visible:opacity-100 group-hover/offer:opacity-100 [@media(hover:none)]:opacity-100"
        onClick={onDismiss}
      >
        <XIcon />
      </Button>
    </div>
  );
}

/**
 * What is drawn, or asked to be drawn, at one place with no row of its own: under the message for
 * `unit` null, above the hunk otherwise. The agent's open offers are chips; × waves one away for
 * good. A thread with a diagram, and a request waiting for one, sit here full width.
 */
export function Drawings({ commit, unit }: { commit: ProjectedCommit; unit: UnitId | null }) {
  const { run } = useActions();
  const { units } = useDerived();
  const [dismissed, setDismissed] = useState<ReadonlySet<OfferId>>(new Set());
  const [accepting, setAccepting] = useState<ReadonlySet<OfferId>>(new Set());
  const offered = useReviewSelect(
    (view) => openOffers(commit, unit, view.state, new Set()),
    sameList,
  );
  const chips = offered.filter((o) => !dismissed.has(o.id) && !accepting.has(o.id));
  const wide = useReviewSelect(
    (view) =>
      wideAt(commit, unit, view.state, placementsOf(view.state), derivedOf(view.state).units),
    (a, b) => sameList(a.comments, b.comments) && sameList(a.placed, b.placed),
  );
  const asked = useReviewSelect(
    (view) => view.state.comments.flatMap((c) => (c.offer === undefined ? [] : [c.offer])),
    sameList,
  );
  // Accepted but not yet back from the server: the request, already waiting in its place.
  const sent = (commit.offers ?? []).filter(
    (o) => (o.unit ?? null) === unit && accepting.has(o.id) && !asked.includes(o.id),
  );
  if (chips.length === 0 && sent.length === 0 && wide.comments.length + wide.placed.length === 0)
    return null;
  const accept = async (offer: Offer) => {
    setAccepting((before) => new Set([...before, offer.id]));
    const ok = await run(() => api.comment(acceptance(offer, commit, units)));
    if (!ok) setAccepting((before) => new Set([...before].filter((id) => id !== offer.id)));
  };
  const dismiss = async (offer: Offer) => {
    setDismissed((before) => new Set([...before, offer.id]));
    const ok = await run(() => api.dismissOffer(offer.id));
    if (!ok) setDismissed((before) => new Set([...before].filter((id) => id !== offer.id)));
  };
  const spans = wide.comments.length + wide.placed.length + sent.length > 0;
  return (
    <>
      {spans ? (
        <MarginSpan>
          {wide.comments.map((comment) => (
            <ThreadCard
              key={comment.id}
              comment={comment}
              label={drawingLabel(comment, commit)}
              className={WIDE}
            />
          ))}
          {wide.placed.map((placed) => (
            <CarriedCard key={placed.comment.id} placement={placed} className={WIDE} />
          ))}
          {sent.map((offer) => (
            <Card key={offer.id} label={`Offer: ${offer.label}`} className={WIDE}>
              <TurnHead author="reviewer" verb="asked for a diagram" />
              <Text>{offer.label}</Text>
              <WaitingLine since={null} drawing />
            </Card>
          ))}
        </MarginSpan>
      ) : null}
      {chips.map((offer) => (
        <Chip
          key={offer.id}
          offer={offer}
          onAccept={() => void accept(offer)}
          onDismiss={() => void dismiss(offer)}
        />
      ))}
    </>
  );
}
