import { ArrowLeftIcon, CheckIcon, CopyIcon, DownloadIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { announce } from "../lib/announce.ts";
import { api } from "../lib/api.ts";
import {
  changedOf,
  isIncluded,
  locationOf,
  markdownOf,
  type QuoteRow,
  quoteOf,
  sourceOf,
  splitAnswer,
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

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant="text"
      size="xs"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          announce("Copied");
          setTimeout(() => setDone(false), 1200);
        })
      }
    >
      {done ? <CheckIcon /> : <CopyIcon />}
      {done ? "Copied" : label}
    </Button>
  );
}

/** The quoted rows as the diff showed them: green for added, red for removed. */
function Quote({ rows }: { rows: readonly QuoteRow[] }) {
  return (
    <div className="mb-2.5 overflow-x-auto rounded-[4px] bg-code-paper py-1 font-mono text-ui">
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
          <span>{row.text}</span>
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
  const changed = changedOf(item);
  const { said, answer } = splitAnswer(item.body);
  const rest = item.thread.filter(
    (entry) => answer === null || entry.body.trim() !== answer.trim(),
  );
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
        className="absolute top-2 right-[calc(100%+14px)] font-serif text-chapter text-ochre italic leading-8 oldstyle-nums max-lg:hidden"
      >
        {n}
      </span>
      <div className="meta mb-2 flex min-h-7 flex-wrap items-center gap-x-2.5 gap-y-1 text-muted-foreground">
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
        {item.kind === "question" && !item.resolved ? (
          <span className="font-semibold text-amber-ink">still open</span>
        ) : null}
        <span className="font-mono text-foreground">{location ?? "General"}</span>
        {item.severity === null ? null : <SeverityChip severity={item.severity} />}
        <span>{KIND[item.kind]}</span>
        {item.resolved ? (
          <span className="flex items-center gap-1">
            <CheckIcon aria-hidden className="size-3.5 text-add" />
            Resolved
          </span>
        ) : null}
        {changed === null ? null : <span className="text-amber-ink">{changed}</span>}
        <span className="ml-auto flex gap-3">
          <CopyButton text={item.body} label="Copy comment" />
          {location === null ? null : (
            <CopyButton text={location.replace(/ \((new|old)\)$/, "")} label="Copy path:line" />
          )}
        </span>
      </div>
      {lines.length > 0 ? <Quote rows={lines} /> : null}
      {/* The chip already shows the severity line the body opens with. */}
      <div className="voice-reviewer">
        <Markdown text={said.replace(/^\*\*(blocker|major|minor)\*\*\n\n/, "")} />
      </div>
      {answer === null ? null : (
        <div className="mt-3 border-[var(--ref-violet)] border-l-2 pl-3">
          <TurnHead author="agent" />
          <div className="voice-agent">
            <Markdown text={answer} />
          </div>
        </div>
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

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 h-[52px] border-border border-b bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-[920px] items-center gap-3 px-6 max-sm:px-4">
          <a
            href="/"
            title="All sessions"
            className="shrink-0 rounded-sm font-serif text-lede text-foreground italic leading-none outline-none hover:text-ochre-ink focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)] focus-visible:outline-offset-2"
          >
            follow-me
          </a>
          <span className="meta min-w-0 truncate text-muted-foreground">
            {state.anchor.branch} → {state.anchor.baseRef} · plan v{state.version} · hand-off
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
        </div>
      </header>
      <main className="mx-auto max-w-[920px] space-y-8 px-6 pt-14 pb-8 max-sm:px-4 max-sm:pt-10">
        <section className="space-y-4">
          <p className="smallcaps font-serif text-entry text-muted-foreground">Hand-off</p>
          <h1 className="-mt-2 font-medium font-serif text-chapter text-foreground tracking-[-0.015em] sm:text-title">
            Carry the review to the merge request
          </h1>
          <p className="max-w-[66ch] font-serif text-body text-foreground/85">
            Lines are the original branch's, so they match the merge request against the same base.
            Flags and kept concerns go by default; tick a question to ask the author too.
          </p>
          {items === null ? null : (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-border border-y py-2.5 text-sm">
              <span className="meta tabular-nums">
                {included.length} included · {items.length - included.length} excluded
              </span>
              <span className="ml-auto" />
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
          )}
          <div
            data-slip
            className="flex max-w-[640px] flex-wrap items-center gap-x-3 gap-y-1 rounded-[4px] border border-border bg-card px-4 py-3 text-sm shadow-sheet"
          >
            <span className="w-full font-serif text-[15px] text-muted-foreground italic">
              Or ask your agent to run
            </span>
            <code className="whitespace-nowrap font-mono text-[13px] text-foreground">
              <span aria-hidden className="mr-2 text-ochre-ink">
                $
              </span>
              {COMMAND}
            </code>
            <span className="ml-auto">
              <CopyButton text={COMMAND} label="Copy" />
            </span>
          </div>
        </section>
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
            <h2 className="font-mono text-[13px] text-foreground">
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
        {/* The way out stays in reach however long the list is. */}
        <section className="sticky bottom-0 -mx-6 flex items-center gap-3 border-border border-t bg-background/90 px-6 py-3 text-sm backdrop-blur-md max-sm:-mx-4 max-sm:px-4">
          {over ? (
            <p className="font-serif text-[15px] text-muted-foreground italic">
              The review is handed back. Your agent reads it with{" "}
              <code className="font-mono">{COMMAND}</code>.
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
        </section>
      </main>
      <FailureNotices />
    </div>
  );
}
