import { WorkflowIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "../lib/api.ts";
import { acceptance, chipText, drawingLabel, openOffers, wideAt } from "../lib/drawings.ts";
import type { Offer, OfferId, ProjectedCommit, UnitId } from "../lib/wire.ts";
import { useDerived, usePlacements, useReview } from "../store.tsx";
import { CarriedCard } from "./Carried.tsx";
import { Card, Text, ThreadCard, TurnHead, WaitingLine } from "./Thread.tsx";

/** Full width in the text column: a diagram is never narrower than the code it explains. */
const WIDE = "ml-0 max-w-none";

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
    <div className="flex max-w-[680px] items-center gap-1 border-border border-y border-dashed py-0.5 pr-0.5 text-muted-foreground">
      <button
        type="button"
        title="Ask the agent to draw it"
        onClick={onAccept}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-sm py-0.5 text-left font-serif text-[15px] italic outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]"
      >
        <WorkflowIcon aria-hidden className="size-4 shrink-0 text-violet-ink" />
        <span className="truncate">{chipText(offer.label)}</span>
      </button>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Dismiss offer: ${offer.label}`}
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
  const { state, run } = useReview();
  const { units } = useDerived();
  const placements = usePlacements();
  const [dismissed, setDismissed] = useState<ReadonlySet<OfferId>>(new Set());
  const [accepting, setAccepting] = useState<ReadonlySet<OfferId>>(new Set());
  const chips = openOffers(commit, unit, state, new Set([...dismissed, ...accepting]));
  const wide = wideAt(commit, unit, state, placements, units);
  // Accepted but not yet back from the server: the request, already waiting in its place.
  const sent = (commit.offers ?? []).filter(
    (o) =>
      (o.unit ?? null) === unit &&
      accepting.has(o.id) &&
      !state.comments.some((c) => c.offer === o.id),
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
  return (
    <>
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
