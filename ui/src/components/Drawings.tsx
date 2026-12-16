import { WorkflowIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "../lib/api.ts";
import { acceptance, chipText, offersAt, waiting } from "../lib/drawings.ts";
import type { Offer, OfferId, ProjectedCommit, UnitId } from "../lib/wire.ts";
import { useDerived, useReview } from "../store.tsx";
import { Card, Text, ThreadCard, TurnHead, WaitingLine } from "./Thread.tsx";

/** Where the agent's diagram will land, at the width it will take; the card says it is waiting. */
function Placeholder() {
  return (
    <div aria-hidden className="mt-2 h-40 rounded-[4px] bg-code-paper motion-safe:animate-pulse" />
  );
}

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
 * The agent's offers at one place: under the message for `unit` null, above the hunk otherwise.
 * A chip turns into its question thread in place; × waves it away for good.
 */
export function Offers({ commit, unit }: { commit: ProjectedCommit; unit: UnitId | null }) {
  const { state, run } = useReview();
  const { units } = useDerived();
  const [dismissed, setDismissed] = useState<ReadonlySet<OfferId>>(new Set());
  const [accepting, setAccepting] = useState<ReadonlySet<OfferId>>(new Set());
  const placed = offersAt(commit, unit, state, dismissed);
  if (placed.length === 0) return null;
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
  return placed.map((p) => {
    const label = `Offer: ${p.offer.label}`;
    if (p.kind === "accepted") {
      return (
        <ThreadCard
          key={p.offer.id}
          comment={p.comment}
          label={label}
          className="ml-0 max-w-none"
          extra={waiting(p.comment) ? <Placeholder /> : null}
        />
      );
    }
    if (accepting.has(p.offer.id)) {
      return (
        <Card key={p.offer.id} label={label} className="ml-0 max-w-none">
          <TurnHead author="reviewer" verb="asked" />
          <Text>{p.offer.label}</Text>
          <Placeholder />
          <WaitingLine since={null} />
        </Card>
      );
    }
    return (
      <Chip
        key={p.offer.id}
        offer={p.offer}
        onAccept={() => void accept(p.offer)}
        onDismiss={() => void dismiss(p.offer)}
      />
    );
  });
}
