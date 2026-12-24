import { useEffect, useState } from "react";
import { api } from "../lib/api.ts";
import { useRoute } from "../lib/route.ts";
import type { ReportItem } from "../lib/wire.ts";
import { useReviewSelect } from "../store.tsx";
import { Handoff } from "./Handoff.tsx";
import { ReviewPage } from "./ReviewPage.tsx";

/**
 * The report as the review ended with it. It is read the moment the review ends, whichever page
 * is up, because the server stops soon after its last review and the hand-off may open later.
 */
function useFinishedReport(): readonly ReportItem[] | null {
  const ended = useReviewSelect((view) => view.ended);
  const [items, setItems] = useState<readonly ReportItem[] | null>(null);
  useEffect(() => {
    // A server already gone leaves this empty, and the hand-off says so itself.
    if (ended) void api.report().then(setItems, () => undefined);
  }, [ended]);
  return items;
}

/** The page the address names: the review, or its hand-off. */
export function Pages() {
  const route = useRoute();
  const finished = useFinishedReport();
  return route === "report" ? <Handoff finished={finished} /> : <ReviewPage />;
}
