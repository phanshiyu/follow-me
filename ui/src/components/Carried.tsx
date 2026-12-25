import { cn } from "@/lib/utils";
import { asText } from "../lib/bytes.ts";
import type { Placement } from "../lib/carried.ts";
import { nearRows, newRows, whatChanged } from "../lib/whatChanged.ts";
import { useDerived, useReviewSelect } from "../store.tsx";
import { responseStatus } from "./Cards.tsx";
import { Markdown } from "./Markdown.tsx";
import { ThreadCard, Turn } from "./Thread.tsx";

const chip = "font-semibold text-amber-ink";

/**
 * A thread from the previous plan version, placed in this one. Replies still go to the old
 * comment id, so the conversation carries on where the code now is. What this plan answered comes
 * after the replies, because the plan was written after them.
 */
export function CarriedCard({
  placement,
  className,
}: {
  placement: Placement;
  className?: string;
}) {
  const { comment, kind } = placement;
  const version = useReviewSelect((view) => view.state.version);
  const was = useReviewSelect((view) => view.state.previous?.version);
  const response = useReviewSelect((view) =>
    view.state.previous?.responses.find((r) => r.comment === comment.id),
  );
  const { units } = useDerived();
  const lines = comment.context.lines ?? [];
  const unit = placement.carried.unit === null ? undefined : units.get(placement.carried.unit);
  const { row } = placement;
  const picked =
    placement.carried.offsets ??
    (unit?.kind === "hunk" && row !== null ? nearRows(unit.body, row) : []);
  const now = unit?.kind === "hunk" ? newRows(unit.body, picked) : [];
  const diff = kind === "changed" ? whatChanged(lines, now) : null;
  return (
    <ThreadCard
      comment={comment}
      className={className}
      chip={
        kind === "changed" ? (
          <span className={chip}>Code changed since you asked</span>
        ) : kind === "gone" ? (
          <span className={chip}>This code is gone in v{version}</span>
        ) : undefined
      }
      extra={
        <>
          {kind !== "same" && lines.length > 0 ? (
            <details className="mt-2 text-xs">
              <summary className="cursor-pointer text-muted-foreground">
                What you commented on, in v{was}
              </summary>
              <pre className="mt-1 overflow-x-auto rounded-sm bg-code-paper px-2 py-1 font-mono">
                {lines.map(asText).join("\n")}
              </pre>
            </details>
          ) : null}
          {diff === null ? null : (
            <details open className="mt-2 text-xs">
              <summary className="cursor-pointer text-muted-foreground">What changed</summary>
              <section
                aria-label="What changed"
                className="scroll-fade-x mt-1 overflow-x-auto whitespace-pre rounded-sm bg-code-paper py-1 font-mono"
              >
                {diff.lines.map((line, i) => (
                  <div
                    // Diff lines repeat; their place in the diff is their identity.
                    // biome-ignore lint/suspicious/noArrayIndexKey: see above
                    key={i}
                    className={cn(
                      "px-2",
                      line.op === "+" &&
                        "bg-[var(--diff-add-code)] shadow-[inset_2px_0_0_var(--add)]",
                      line.op === "-" &&
                        "bg-[var(--diff-del-code)] shadow-[inset_2px_0_0_var(--del)]",
                    )}
                  >
                    {line.op} {asText(line.text)}
                  </div>
                ))}
                {diff.more > 0 ? (
                  <div className="px-2 text-muted-foreground">… {diff.more} more</div>
                ) : null}
              </section>
            </details>
          )}
        </>
      }
      answered={response !== undefined}
      after={
        response === undefined ? null : (
          <Turn author="agent" verb={`in v${version} · ${responseStatus(response.status)}`}>
            <div className="voice-agent">
              <Markdown text={response.note} />
            </div>
          </Turn>
        )
      }
    />
  );
}
