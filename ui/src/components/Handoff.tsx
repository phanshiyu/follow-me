import { ArrowLeftIcon, CheckIcon, CopyIcon, DownloadIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Mark } from "@/components/ui/mark";
import { cn } from "@/lib/utils";
import { announce } from "../lib/announce.ts";
import { api } from "../lib/api.ts";
import { asText } from "../lib/bytes.ts";
import {
  changedOf,
  isIncluded,
  linesOf,
  locationOf,
  markdownOf,
  type QuoteRow,
  quoteOf,
  sourceOf,
  splitAnswer,
  splitPicture,
} from "../lib/report.ts";
import { navigate } from "../lib/route.ts";
import type { ReportItem } from "../lib/wire.ts";
import { useReview } from "../store.tsx";
import { Check } from "./Check.tsx";
import { Markdown } from "./Markdown.tsx";
import { FailureNotices } from "./Notices.tsx";
import { SeverityChip } from "./Severity.tsx";
import { TurnHead } from "./Thread.tsx";

const COMMAND = "follow-me report --json";

function CopyButton({
  text,
  label,
  bare = false,
}: {
  text: string;
  label: string;
  /** Only the icon shows; the label names it. */
  bare?: boolean;
}) {
  const [done, setDone] = useState(false);
  const Icon = done ? CheckIcon : CopyIcon;
  return (
    <Button
      variant="text"
      size={bare ? "icon-xs" : "xs"}
      aria-label={bare ? label : undefined}
      title={bare ? label : undefined}
      onClick={() =>
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          announce("Copied");
          setTimeout(() => setDone(false), 1200);
        })
      }
    >
      <Icon />
      {bare ? null : done ? "Copied" : label}
    </Button>
  );
}

/** The quoted rows as the diff showed them: green for added, red for removed. */
function Quote({ rows }: { rows: readonly QuoteRow[] }) {
  return (
    <div
      className={cn(
        "scroll-fade-x mb-2.5 overflow-x-auto rounded-[4px] bg-code-paper font-mono text-ui",
        // Tinted rows run to the box's edge, so no pale band shows around them.
        rows.some((row) => row.op === " ") && "py-1",
      )}
    >
      {rows.map((row) => (
        <div
          key={row.at}
          className={cn(
            "flex whitespace-pre px-2.5",
            row.op === "+" && "bg-[var(--diff-add-code)] shadow-[inset_2px_0_0_var(--add)]",
            row.op === "-" && "bg-[var(--diff-del-code)] shadow-[inset_2px_0_0_var(--del)]",
          )}
        >
          <span aria-hidden className="w-4 shrink-0 select-none opacity-70">
            {row.op === " " ? "" : row.op === "-" ? "−" : "+"}
          </span>
          <span>{asText(row.text) || "\u00a0"}</span>
        </div>
      ))}
    </div>
  );
}

const KIND: Record<ReportItem["kind"], string> = {
  flag: "Flag",
  question: "Question",
  concern: "Kept concern",
};

/** The agent's words, under its name and along its rule. */
function AgentSaid({ children }: { children: ReactNode }) {
  return (
    <div className="mt-3 border-[var(--ref-violet)] border-l-2 pl-3">
      <TurnHead author="agent" />
      <div className="voice-agent">{children}</div>
    </div>
  );
}

function ItemCard({
  n,
  item,
  included,
  onInclude,
  lines,
  toggleable,
}: {
  /** Its number in the hand-off, set in the gutter like a note's. */
  n: number;
  item: ReportItem;
  included: boolean;
  onInclude: (included: boolean) => void;
  lines: readonly QuoteRow[];
  toggleable: boolean;
}) {
  const location = locationOf(item);
  const at = linesOf(item);
  const changed = changedOf(item);
  const { said, answer } = splitAnswer(item.body);
  const { asked, picture } =
    item.kind === "question" ? splitPicture(said) : { asked: said, picture: null };
  const rest = item.thread.filter(
    (entry) => answer === null || entry.body.trim() !== answer.trim(),
  );
  const unanswered =
    item.kind === "question" &&
    !item.resolved &&
    answer === null &&
    picture === null &&
    !item.thread.some((entry) => entry.author === "agent");
  // With nothing to say about it, the copy button sits in the words' own first line.
  const bare =
    !toggleable &&
    included &&
    at === null &&
    item.severity === null &&
    !unanswered &&
    changed === null;
  return (
    <article
      aria-label={`${KIND[item.kind]} ${location ?? "on the branch"}`}
      className={cn(
        "relative rounded-[4px] border border-border px-4 pt-2.5 pb-3.5 text-sm transition-colors",
        included ? "bg-card" : "border-dashed bg-transparent text-muted-foreground",
      )}
    >
      <span
        aria-hidden
        className="absolute top-2 right-[calc(100%+14px)] font-serif text-chapter text-ochre italic leading-8 oldstyle-nums max-folio:hidden"
      >
        {n}
      </span>
      <div
        className={cn(
          "meta flex min-h-7 flex-wrap items-center gap-x-2.5 gap-y-1 text-muted-foreground",
          bare ? "float-right ml-2" : "mb-2",
        )}
      >
        {toggleable ? (
          <Check
            checked={included}
            onChange={onInclude}
            name={`Include ${location ?? KIND[item.kind]}`}
          >
            Include
          </Check>
        ) : null}
        {included ? null : <span className="font-semibold text-muted-foreground">Excluded</span>}
        {at === null ? null : <span className="font-mono text-foreground">{at}</span>}
        {item.severity === null ? null : <SeverityChip severity={item.severity} />}
        {unanswered ? <span className="font-semibold text-amber-ink">still open</span> : null}
        {changed === null ? null : <span className="text-amber-ink">{changed}</span>}
        <span className="ml-auto">
          <CopyButton text={item.body} label="Copy comment" bare />
        </span>
      </div>
      {lines.length > 0 ? <Quote rows={lines} /> : null}
      {/* The chip already shows the severity line the body opens with. */}
      <div className="voice-reviewer">
        <Markdown text={asked.replace(/^\*\*(blocker|major|minor)\*\*\n\n/, "")} />
      </div>
      {answer === null && picture === null ? null : (
        <AgentSaid>
          {answer === null ? null : <Markdown text={answer} />}
          {picture === null ? null : <Markdown text={picture} />}
        </AgentSaid>
      )}
      {rest.length === 0 ? null : (
        <details className="mt-3 text-muted-foreground">
          <summary className="meta cursor-pointer hover:text-foreground">
            {rest.length} more in the thread
          </summary>
          <div className="mt-2 space-y-2">
            {rest.map((entry, i) => (
              <div
                // The thread is a fixed list in the order it was said.
                // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list in the order it was said; nothing reorders it
                key={i}
                className={cn(
                  "border-l-2 pl-3",
                  entry.author === "agent" ? "border-[var(--ref-violet)]" : "border-border",
                )}
              >
                <TurnHead author={entry.author} />
                <div className={entry.author === "agent" ? "voice-agent" : "voice-reviewer"}>
                  <Markdown text={entry.body} />
                </div>
              </div>
            ))}
          </div>
        </details>
      )}
    </article>
  );
}

function download(name: string, items: readonly ReportItem[]): void {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(items, null, 2)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * The hand-off to the merge request: every item with its place on the original branch, which ones
 * to carry over, and the ways to carry them (copy, report.json, or the command for the agent).
 */
export function Handoff({ finished = null }: { finished?: readonly ReportItem[] | null }) {
  const { state, run, ended } = useReview();
  const [loaded, setItems] = useState<readonly ReportItem[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [handedBack, setHandedBack] = useState(false);
  useEffect(() => {
    api
      .report()
      .then(setItems)
      .catch((error: unknown) =>
        setFailure(error instanceof Error ? error.message : String(error)),
      );
  }, []);

  const items = finished ?? loaded;
  const over = ended || handedBack;
  const sources = (items ?? []).map((item) => sourceOf(item, state));
  const included = (items ?? []).filter((item, i) =>
    isIncluded(item, overrides, sources[i]?.id ?? null),
  );
  const toggle = async (id: string, include: boolean) => {
    setOverrides((before) => new Map(before).set(id, include));
    const ok = await run(() => api.exclude(id, !include));
    if (!ok) setOverrides((before) => new Map(before).set(id, !include));
  };
  const finish = async () => {
    if (await run(() => api.end())) setHandedBack(true);
  };

  const groups = new Map<string, number[]>();
  (items ?? []).forEach((item, i) => {
    const key = item.path ?? "";
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  const ordered = [...groups].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : 0));
  // Items are numbered in the order the page lists them.
  const numberOf = new Map(ordered.flatMap(([, indexes]) => indexes).map((i, at) => [i, at + 1]));

  // Every part sits on the review page's text column, with the margin beside it where it fits.
  const column =
    "mx-auto w-full max-w-[1360px] px-3 sm:px-6 folio:pl-[5.25rem] min-[1100px]:grid min-[1100px]:grid-cols-[minmax(0,680px)_var(--margin-w)] min-[1100px]:justify-center min-[1100px]:gap-x-[var(--margin-gap)]";
  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-30 flex h-[52px] items-center gap-2.5 border-border border-b bg-background px-3 sm:px-5">
        <a
          href="/"
          title="All sessions"
          className="shrink-0 rounded-sm font-serif text-lede text-foreground italic leading-none outline-none hover:text-ochre-ink focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)] focus-visible:outline-offset-2"
        >
          follow-me
        </a>
        <span className="min-w-0 truncate font-mono text-[13px] text-muted-foreground">
          {state.anchor.branch} → {state.anchor.baseRef}
        </span>
        {over ? null : (
          <Button
            variant="text"
            size="sm"
            className="ml-auto shrink-0 text-[13px]"
            onClick={() => navigate("review")}
          >
            <ArrowLeftIcon />
            Back<span className="max-sm:hidden"> to review</span>
          </Button>
        )}
      </header>
      <main className="flex flex-1 flex-col">
        {/* Where there is room, the ways to carry the report stand beside it, in the margin. */}
        <div
          data-title-page
          className={cn(column, "content-start gap-y-8 pt-10 pb-12 max-[1099px]:space-y-8")}
        >
          <div className="relative max-w-[680px] space-y-4">
            {/* Where the title page has it: the review ends under the mark it began under. */}
            <Mark className="h-5 w-auto folio:absolute folio:top-7 folio:right-[calc(100%+18px)] folio:h-7" />
            <p className="smallcaps font-serif text-entry text-muted-foreground">
              Hand-off · <span className="whitespace-nowrap">plan v{state.version}</span>
            </p>
            <h1 className="-mt-3 font-medium font-serif text-chapter text-foreground tracking-[-0.015em] sm:text-title">
              {over ? "Handed back to your agent" : "Carry it to the merge request"}
            </h1>
            <p className="max-w-[66ch] font-serif text-body text-foreground/85">
              Lines are the original branch's, so they match the merge request against the same
              base.{" "}
              {over
                ? "The review has ended; this is what it carries."
                : "Flags and kept concerns go by default; tick a question to ask the author too."}
            </p>
          </div>
          {items === null || items.length === 0 ? null : (
            <aside
              aria-label="Carry it"
              className="flex flex-col items-start gap-3 self-start border-border border-y py-4 min-[1100px]:sticky min-[1100px]:top-[calc(52px+2.5rem)] min-[1100px]:col-start-2 min-[1100px]:row-span-2 min-[1100px]:row-start-1"
            >
              <span className="meta text-muted-foreground tabular-nums">
                {included.length} included · {items.length - included.length} excluded
              </span>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <CopyButton text={markdownOf(included)} label="Copy all as markdown" />
                <Button
                  variant="text"
                  size="xs"
                  onClick={() =>
                    download(
                      "report.json",
                      items.map((item, i) => ({
                        ...item,
                        excluded: !isIncluded(item, overrides, sources[i]?.id ?? null),
                      })),
                    )
                  }
                >
                  <DownloadIcon />
                  report.json
                </Button>
              </div>
              <p className="font-serif text-[15px] text-muted-foreground italic">
                Or have your agent run
              </p>
              <div className="-mt-2 flex items-center gap-2">
                <code className="whitespace-nowrap font-mono text-[13px] text-foreground">
                  {COMMAND}
                </code>
                <CopyButton text={COMMAND} label="Copy the command" bare />
              </div>
            </aside>
          )}
          <div className="min-w-0 max-w-[680px] space-y-8">
            {failure === null || items !== null ? null : (
              <p role="alert" className="font-serif text-[15px] text-vermilion italic">
                The report did not load: {failure}
              </p>
            )}
            {items !== null && items.length === 0 ? (
              <p className="font-serif text-[15px] text-muted-foreground italic">
                Nothing to carry over: no flags, kept concerns or questions.
              </p>
            ) : null}
            {ordered.map(([path, indexes]) => (
              <section key={path} className="space-y-3" aria-label={path === "" ? "General" : path}>
                <h2 className="font-mono text-[13px] text-foreground [overflow-wrap:anywhere]">
                  {path === "" ? (
                    <span className="smallcaps font-serif text-entry text-muted-foreground">
                      General
                    </span>
                  ) : (
                    <>
                      <span className="text-muted-foreground">
                        {path.slice(0, path.lastIndexOf("/") + 1)}
                      </span>
                      <span className="font-medium">{path.slice(path.lastIndexOf("/") + 1)}</span>
                    </>
                  )}
                </h2>
                {indexes.map((i) => {
                  const item = items?.[i];
                  if (item === undefined) return null;
                  const source = sources[i] ?? null;
                  return (
                    <ItemCard
                      n={numberOf.get(i) ?? i + 1}
                      key={source?.id ?? `item-${i}`}
                      item={item}
                      lines={quoteOf(source?.comment ?? null, state)}
                      toggleable={!over && source !== null}
                      included={isIncluded(item, overrides, source?.id ?? null)}
                      onInclude={(on) => source !== null && void toggle(source.id, on)}
                    />
                  );
                })}
              </section>
            ))}
          </div>
        </div>
        {/* The way out stays in reach however long the list is, and rests at the foot of a short one. */}
        <div className="sticky bottom-0 mt-auto border-border border-t bg-background py-3">
          <div data-title-page className={column}>
            <div className="flex max-w-[680px] flex-wrap items-center gap-x-4 gap-y-2">
              {over ? (
                <p className="flex items-center gap-2 font-serif text-[15px] text-muted-foreground italic">
                  <CheckIcon aria-hidden className="size-4 shrink-0 text-add" />
                  <span>
                    The review is handed back. Your agent reads it with{" "}
                    <code className="font-mono text-[13px] not-italic">{COMMAND}</code>.
                  </span>
                </p>
              ) : (
                <>
                  <p className="font-serif text-[15px] text-muted-foreground italic">
                    Done here? Ending the review hands it back to your agent.
                  </p>
                  <Button
                    className="ml-auto h-[30px] rounded-[4px] px-3 text-[13px]"
                    onClick={() => void finish()}
                  >
                    End review
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </main>
      <FailureNotices />
    </div>
  );
}
