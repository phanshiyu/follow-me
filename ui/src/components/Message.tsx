// A commit's message on a review of your own branch: the words under its title that rewrite or
// edit it, an editor, and the agent's versions to flip through. The editors and the sheets of
// versions lie over their commits, drawn apart from them: a new plan only moves them, so the
// caret, the selection, a half-composed character and the focus are never touched. A kept message
// of another length is held to the space of the old one until the reader asks for all of it or
// scrolls away.

import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { announce } from "../lib/announce.ts";
import { api } from "../lib/api.ts";
import { sameList } from "../lib/external.ts";
import {
  type Caret,
  claimWordings,
  dropWording,
  joined,
  type Layer,
  newWordingId,
  otherTabs,
  partsOf,
  placeNow,
  remember,
  saveWording,
  settled,
  storedWordings,
  TAB,
  takeStep,
  VERSIONS,
  type Wording,
} from "../lib/messages.ts";
import type { AgentRequest, PlanVersion, ProjectedCommit, Suggestion } from "../lib/wire.ts";
import { scrollToCommit, usePageActions, usePageSelect } from "../page.tsx";
import { reportingTo, useActions, useReviewNow, useReviewSelect } from "../store.tsx";
import { MOD } from "./CommentBox.tsx";
import { WriteButton } from "./Gate.tsx";

/** A finger's target on a phone, as DESIGN.md sets it. */
const FINGER = "max-sm:min-h-11 max-sm:min-w-11";

const AWAY =
  "Your agent isn't listening, so it can't rewrite this. Ask it to run follow-me, or edit the message yourself.";

const narrow = () => window.matchMedia("(max-width: 639px)").matches;

const part = (within: Element, selector: string) => within.querySelector<HTMLElement>(selector);

const sectionAt = (index: number) => document.querySelector(`section[data-commit="${index}"]`);

/** How far down its column a commit's title, its line and the end of its message are. */
function spaceOf(section: Element, column: Element) {
  const from = column.getBoundingClientRect().top;
  const top = (selector: string) =>
    (part(section, selector)?.getBoundingClientRect().top ?? from) - from;
  const line = part(section, "[data-message-line]");
  const body = part(section, "[data-message-body]") ?? line;
  return {
    title: top("h2"),
    line: top("[data-message-line]"),
    end: (body?.getBoundingClientRect().bottom ?? from) - from,
  };
}

/** The titles and opening blocks kept at the height they had, by their commit's section. */
const held = new WeakMap<Element, readonly HTMLElement[]>();

/** Keeps a section's message at its height, so one of another length moves nothing below it. */
function hold(section: Element): void {
  if (held.has(section)) return;
  const title = part(section, "h2");
  const opening = part(section, '[data-margin-block="opening"]');
  const boxes = [title, opening].filter((e) => e !== null);
  const heights = boxes.map((e) => e.getBoundingClientRect().height);
  boxes.forEach((element, i) => {
    const height = heights[i] ?? 0;
    element.style.cssText =
      height === 0 ? "display: none" : `height: ${height}px; overflow: hidden`;
  });
  held.set(section, boxes);
}

function release(section: Element): void {
  const boxes = held.get(section);
  if (boxes === undefined) return;
  held.delete(section);
  // Above the window, the change in height is taken out of the scroll, so nothing seen moves.
  const above = section.getBoundingClientRect().top < 0;
  const before = section.getBoundingClientRect().height;
  for (const element of boxes) element.style.cssText = "";
  const column = part(section, "[data-message-column]");
  if (above && (column?.getBoundingClientRect().bottom ?? 0) < 0) {
    window.scrollBy(0, section.getBoundingClientRect().height - before);
  }
}

const cut = (section: Element): boolean =>
  held
    .get(section)
    ?.some((e) => e.style.display === "none" || e.scrollHeight > e.clientHeight + 1) === true;

/** Keeps `message` for a commit and remembers how to take it back. */
function useKeep() {
  const { run, heard } = useActions();
  return async (
    place: { readonly version: PlanVersion; readonly commit: number },
    was: string,
    message: string,
    onFail: (why: string) => void,
  ) => {
    const { version, commit } = place;
    const section = sectionAt(commit);
    // Before it is sent: the page can hear of the change before the answer is back.
    if (section) hold(section);
    const ok = await reportingTo(onFail, () =>
      run(async () => {
        const next = await api.message(commit, was, message, version);
        heard(next);
        const to = next.edits.find((e) => e.commit === commit)?.now;
        remember({ version, commit, from: was, to: to ?? message.trimEnd() });
      }),
    );
    if (!ok && section) release(section);
    return ok;
  };
}

/** Takes back the newest message the reader changed here, or does it again. */
export function useStepMessage(): (way: "undo" | "redo") => boolean {
  const { run, heard } = useActions();
  const now = useReviewNow();
  return (way) => {
    const view = now();
    const step = takeStep(way, view.messages, view.state.commits);
    if (step === null) return false;
    const { index, message } = step.commit;
    // What the key changed is on screen, wherever the reader was.
    const at = document.getElementById(`commit-${index + 1}-heading`)?.getBoundingClientRect();
    if (at === undefined || at.top < 0 || at.bottom > window.innerHeight) scrollToCommit(index);
    void run(async () => {
      heard(await api.message(index, message, step.write, view.state.version));
      step.done();
      announce(way === "undo" ? "Taken back. Shift+Z puts it back" : "Put back");
    });
    return true;
  };
}

function caretOf(button: HTMLElement): Caret | null {
  const [field, at] = (button.dataset["caret"] ?? "").split(":");
  delete button.dataset["caret"];
  return field === "title" || field === "body" ? { field, at: Number(at) } : null;
}

/** The words under a commit's title that open its editor and its versions. */
export function MessageRow({ commit }: { commit: ProjectedCommit }) {
  const version = useReviewSelect((view) => view.state.version);
  // Its note and what it holds belong to one commit of one plan.
  return <Row key={`${version}:${commit.index}`} commit={commit} version={version} />;
}

function Row({ commit, version }: { commit: ProjectedCommit; version: PlanVersion }) {
  const own = useReviewSelect((view) => view.state.mode === "split" && !view.ended);
  const edited = useReviewSelect((view) =>
    view.messages.edits.some((e) => e.commit === commit.index),
  );
  const mode = usePageSelect(
    (data) =>
      data.layers.find((l) => l.at.version === version && l.at.commit === commit.index)?.mode ??
      null,
  );
  const { setLayers } = usePageActions();
  const { run, heard } = useActions();
  const now = useReviewNow();
  const row = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (note === null) return;
    const timer = setTimeout(() => setNote(null), 8000);
    return () => clearTimeout(timer);
  }, [note]);
  // Whether the message now says more than the space it was held to, asked as its words change.
  const words = commit.message;
  useEffect(() => {
    const here = row.current?.closest("[data-commit]") ?? null;
    setClipped(words !== "" && here !== null && cut(here));
  }, [words]);
  // Out of sight, the message takes the room it needs, and a new plan starts it afresh.
  useEffect(() => {
    const here = row.current?.closest("[data-commit]");
    const column = here && part(here, "[data-message-column]");
    if (!here || !column) return;
    const watch = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting !== false) return;
      release(here);
      setClipped(false);
    });
    watch.observe(column);
    return () => {
      watch.disconnect();
      release(here);
    };
  }, []);
  const showAll = () => {
    const here = row.current?.closest("[data-commit]");
    if (here) release(here);
    setClipped(false);
  };

  const edit = (button: HTMLElement) => {
    const caret = caretOf(button);
    if (mode === "edit") return;
    showAll();
    setNote(null);
    const at = { version, commit: commit.index };
    const wording: Wording = { ...partsOf(commit.message), was: commit.message, ...at };
    const key = newWordingId();
    setLayers((open) => [...open, { key, mode: "edit", at, wording, caret, asked: true }]);
  };
  const rewrite = async () => {
    if (mode !== null) return;
    const view = now();
    // An agent at work on something is not away: what is asked now waits its turn.
    if (view.agent !== null && !view.agent.listening && view.pickedUp.size === 0) {
      setNote(AWAY);
      announce(AWAY);
      return;
    }
    setNote(null);
    // The versions' places show at once, before the server has said it was asked.
    const key = `asked-${newWordingId()}`;
    const at = { version, commit: commit.index };
    const sheet: Layer = {
      key,
      mode: "rewrite",
      at,
      folded: narrow(),
      asked: true,
      request: null,
    };
    setLayers((open) => [...open, sheet]);
    const ok = await reportingTo(setNote, () => run(() => api.rewrite(commit.index, version)));
    if (!ok) setLayers((open) => open.filter((l) => l.key !== key));
  };
  /** Takes the reader's own message back to what the plan says; Shift+Z puts it back. */
  const revert = () =>
    void reportingTo(setNote, () =>
      run(async () => {
        const planned = commit.planned ?? commit.message;
        heard(await api.message(commit.index, commit.message, null, version));
        remember({ version, commit: commit.index, from: commit.message, to: planned });
        setNote("Taken back. Shift+Z puts your words back.");
      }),
    );

  return (
    <>
      <span ref={row} className="contents">
        {own ? (
          <span className={cn("contents", mode !== null && "invisible")}>
            <WriteButton
              variant="text"
              className={cn("text-ui", FINGER)}
              data-message-action="rewrite"
              aria-keyshortcuts="r"
              tip="Ask your agent for three versions (r)"
              onClick={() => void rewrite()}
            >
              Rewrite
            </WriteButton>
            <WriteButton
              variant="text"
              className={cn("text-ui", FINGER)}
              data-message-action="edit"
              aria-keyshortcuts="e"
              tip="Edit the message yourself (e)"
              onClick={(event) => edit(event.currentTarget)}
            >
              Edit
            </WriteButton>
            {edited ? (
              <>
                <span className="draft-chip">draft message</span>
                <Button
                  variant="text"
                  className={cn("text-ui", FINGER)}
                  aria-label="Take the message back"
                  onClick={revert}
                >
                  Undo
                </Button>
              </>
            ) : null}
            {clipped ? (
              // First on a phone, where the end of the line is off the screen.
              <Button
                variant="ink"
                className={cn("text-ui max-sm:order-first", FINGER)}
                onClick={showAll}
              >
                Show all of it
              </Button>
            ) : null}
          </span>
        ) : null}
      </span>
      {note === null ? null : (
        // Over what follows the line, so saying it moves nothing.
        <span
          role="alert"
          className="absolute z-[25] mt-14 max-w-[min(32rem,100%)] whitespace-normal rounded-[4px] border border-border bg-popover px-3 py-2 text-amber-ink shadow-sheet"
        >
          {note}
        </span>
      )}
    </>
  );
}

/**
 * Every open editor and sheet, each drawn here once for as long as it is open. It goes in the
 * column the commits are in, which positions it.
 */
export function MessageLayers() {
  const layers = usePageSelect((data) => data.layers);
  const messages = useReviewSelect((view) => view.messages);
  const commits = useReviewSelect((view) => view.state.commits);
  const version = useReviewSelect((view) => view.state.version);
  const { setLayers } = usePageActions();
  const { run } = useActions();
  const now = useReviewNow();
  const dropped = useRef(new Set<string>());
  // Words typed before a reload, or in a tab since closed, come back to their commit.
  useEffect(() => {
    void claimWordings().then((stored) => {
      const view = now();
      setLayers((open) => {
        const next = [...open];
        for (const { id, wording } of stored) {
          const home = placeNow(wording, view.messages, view.state.commits.length);
          if (home === null || next.some((l) => l.mode === "edit" && l.at.commit === home))
            continue;
          const at = { version: view.state.version, commit: home };
          next.push({ key: id, mode: "edit", at, wording, caret: null, asked: false });
        }
        return next;
      });
    });
  }, [now, setLayers]);
  // Every change of the plan, the requests or what is open: unchanged, the list is the same one.
  useLayoutEffect(() => {
    if (messages.version !== version) return;
    const follow = (open: readonly Layer[]) =>
      settled(open, messages, commits.length, dropped.current, narrow());
    if (follow(layers) !== layers) setLayers(follow);
  }, [layers, messages, commits, version, setLayers]);

  // The reader goes on from the commit's heading, where j and k put them too.
  const close = (key: string, commit: number) => {
    setLayers((open) => open.filter((l) => l.key !== key));
    requestAnimationFrame(() =>
      sectionAt(commit)?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true }),
    );
  };
  // By where each is now: a new plan is drawn before the layers have followed it.
  const homeOf = (layer: Layer) => placeNow(layer.at, messages, commits.length);
  const editing = new Set(layers.flatMap((l) => (l.mode === "edit" ? [homeOf(l)] : [])));
  return layers.map((layer) => {
    const home = homeOf(layer);
    const commit = home === null ? null : (commits[home] ?? null);
    if (layer.mode === "edit") {
      return (
        <MessageEditor
          key={layer.key}
          layer={layer}
          commit={commit}
          version={version}
          onClose={() => close(layer.key, layer.at.commit)}
        />
      );
    }
    if (commit === null) return null;
    const request = messages.requests.find((r) => r.id === layer.request) ?? null;
    return (
      <MessageChoices
        key={layer.key}
        layer={layer}
        commit={commit}
        version={version}
        request={request}
        // Kept while its commit has an editor over it, to come back as it was.
        hidden={editing.has(commit.index)}
        onFold={(folded) =>
          setLayers((open) =>
            open.map((l) =>
              l.key === layer.key && l.mode === "rewrite" && l.folded !== folded
                ? { ...l, folded }
                : l,
            ),
          )
        }
        onDrop={() => {
          close(layer.key, commit.index);
          if (request === null) return;
          dropped.current.add(request.id);
          void run(() => api.dropRequest(request.id));
        }}
      />
    );
  });
}

/**
 * Lays a layer over its commit's message, again whenever it is shown, a new plan moves the commit
 * or anything above or beside it changes size, and hides the message's body while `covering`.
 */
function useAnchored(
  ref: RefObject<HTMLElement | null>,
  index: number,
  from: "title" | "line",
  version: PlanVersion,
  { hidden, covering }: { readonly hidden: boolean; readonly covering: boolean },
): void {
  useLayoutEffect(() => {
    if (hidden) return;
    const layer = ref.current;
    const section = sectionAt(index);
    const column = section && part(section, "[data-message-column]");
    const frame = layer?.offsetParent;
    if (!layer || !section || !column || !frame) return;
    layer.dataset["plan"] = String(version);
    const place = () => {
      const space = spaceOf(section, column);
      const at = column.getBoundingClientRect();
      const of = frame.getBoundingClientRect();
      layer.style.top = `${at.top - of.top + space[from] - 6}px`;
      layer.style.left = `${at.left - of.left - 12}px`;
      layer.style.width = `${at.width + 24}px`;
      if (from === "title") layer.style.minHeight = `${space.end - space.title + 12}px`;
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(frame);
    watch.observe(column);
    return () => watch.disconnect();
  }, [ref, index, from, version, hidden]);
  // The body keeps its place under a layer, which may be shorter than it.
  useEffect(() => {
    const body =
      covering && !hidden
        ? sectionAt(index)?.querySelector<HTMLElement>("[data-message-body]")
        : null;
    if (!body) return;
    body.style.visibility = "hidden";
    return () => {
      body.style.visibility = "";
    };
  });
}

const FIELD =
  "block w-full resize-none border-0 bg-transparent p-0 text-foreground outline-none field-sizing-content";
const TITLE = "font-medium font-serif text-chapter tracking-[-0.01em] [overflow-wrap:anywhere]";
const BODY = "font-serif text-body [overflow-wrap:break-word] whitespace-pre-wrap";
const LAYER =
  "absolute z-[25] whitespace-normal rounded-[4px] border bg-paper text-foreground shadow-sheet";

/** A text box as tall as its words, where CSS cannot say that itself. */
const sizes = typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");
function fitted(box: HTMLTextAreaElement | null): void {
  if (box === null || sizes) return;
  box.style.height = "0";
  box.style.height = `${box.scrollHeight}px`;
}

function MessageEditor({
  layer,
  commit,
  version,
  onClose,
}: {
  layer: Layer & { readonly mode: "edit" };
  /** Null once a new plan has no commit for these words. */
  commit: ProjectedCommit | null;
  version: PlanVersion;
  onClose: () => void;
}) {
  const { key: id, wording } = layer;
  const [title, setTitle] = useState(wording.title);
  const [body, setBody] = useState(wording.body);
  const [was, setWas] = useState(wording.was);
  const [armed, setArmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [theirs, setTheirs] = useState(false);
  const keep = useKeep();
  const sheet = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  // The commit's place as last known, which a plan without the commit leaves as it was.
  const { version: placed, commit: index } = layer.at;
  const text = joined(title, body);
  /** What the boxes hold now, for a save that comes back after more was typed. */
  const latest = useRef(text);
  latest.current = text;
  const dirty = text !== joined(partsOf(was).title, partsOf(was).body);
  useAnchored(sheet, index, "title", version, { hidden: false, covering: commit !== null });
  // Every keystroke is stored, so a closed tab, a reload or a new plan keeps the words.
  useEffect(() => {
    if (dirty) saveWording(id, { title, body, was, version: placed, commit: index });
    else dropWording(id);
  }, [id, title, body, was, dirty, placed, index]);
  const opened = useRef(layer);
  useEffect(() => {
    const { caret, asked } = opened.current;
    // One found again after a reload does not take the focus from what has it.
    if (!asked && document.activeElement !== document.body) return;
    const box = caret?.field === "title" ? titleRef.current : bodyRef.current;
    box?.focus({ preventScroll: true });
    const at = caret?.at ?? box?.value.length ?? 0;
    box?.setSelectionRange(at, at);
  }, []);
  // A new plan can take the commit out of sight; the line being typed stays in sight.
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    const box = document.activeElement;
    if (!(box instanceof HTMLElement) || !sheet.current?.contains(box)) return;
    // After the page has put the reader's place back.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => box.scrollIntoView({ block: "nearest" })),
    );
  }, [version]);
  const moved = commit !== null && commit.message !== was && commit.message !== text;
  const movedHere = wording.version !== version && commit !== null && wording.commit !== index;

  const close = () => {
    dropWording(id);
    onClose();
  };
  const cancel = () => {
    if (dirty && !armed) return setArmed(true);
    close();
  };
  const save = async () => {
    if (saving || commit === null) return;
    if (title.trim() === "") return setFailure("A commit needs a title.");
    if (!dirty) return close();
    const sent = text;
    setSaving(true);
    setFailure(null);
    // Writing over words that changed under the editor is said on screen before it can be done.
    const place = { version, commit: commit.index };
    const ok = await keep(place, commit.message, sent, setFailure);
    setSaving(false);
    if (!ok) return;
    // Words typed while it was on its way stay in the editor, over the message now saved.
    if (latest.current === sent) close();
    else setWas(sent);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void save();
    }
  };
  const long = title.length > 72;
  return (
    <div
      ref={sheet}
      data-message-editor
      data-message-of={index}
      className={cn(LAYER, "border-ochre px-3 pt-1 pb-2.5")}
    >
      <textarea
        ref={(box) => {
          titleRef.current = box;
          fitted(box);
        }}
        rows={1}
        aria-label="Commit title"
        value={title}
        className={cn(FIELD, TITLE, "overflow-hidden")}
        onChange={(event) => {
          setTitle(event.target.value.replace(/\n/g, " "));
          setArmed(false);
        }}
        onKeyDown={(event) => {
          onKeyDown(event);
          if (event.key === "Enter" && !event.defaultPrevented) {
            event.preventDefault();
            bodyRef.current?.focus();
          }
        }}
      />
      <textarea
        ref={(box) => {
          bodyRef.current = box;
          fitted(box);
        }}
        aria-label="Commit body"
        value={body}
        className={cn(FIELD, BODY, "mt-2 max-h-[55dvh] min-h-7 overflow-y-auto")}
        onChange={(event) => {
          setBody(event.target.value);
          setArmed(false);
        }}
        onKeyDown={onKeyDown}
      />
      {commit === null ? (
        <p role="alert" className="mt-2 border-amber-ink border-l-2 pl-3 text-ui">
          The new plan has no commit for these words. Copy them before you close this.{" "}
          <Button
            variant="text"
            className={FINGER}
            onClick={() => void navigator.clipboard.writeText(text)}
          >
            Copy
          </Button>
        </p>
      ) : null}
      {movedHere ? (
        <p role="status" className="mt-2 border-amber-ink border-l-2 pl-3 text-ui">
          The plan changed, and your words moved here with their commit.
        </p>
      ) : null}
      {moved ? (
        <div role="status" className="mt-2 border-amber-ink border-l-2 pl-3 text-ui">
          This message changed while you were writing. Saving keeps your words.{" "}
          <Button variant="text" className={FINGER} onClick={() => setTheirs(!theirs)}>
            {theirs ? "Hide theirs" : "See theirs"}
          </Button>
          {theirs ? (
            <>
              <span className="mt-1 block whitespace-pre-wrap font-serif">{commit.message}</span>
              <Button
                variant="text"
                className={FINGER}
                onClick={() => {
                  const next = partsOf(commit.message);
                  setTitle(next.title);
                  setBody(next.body);
                  setWas(commit.message);
                }}
              >
                Start from theirs
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
      {failure === null ? null : (
        <p role="alert" className="mt-2 text-ui text-vermilion">
          {failure} Your words are kept.
        </p>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-2 border-border border-t pt-2.5">
        <span
          aria-live="polite"
          className={cn(
            "mr-auto text-ui",
            armed || long ? "font-medium text-amber-ink" : "text-muted-foreground max-sm:sr-only",
          )}
        >
          {armed
            ? "Press Esc again to throw your changes away"
            : long
              ? `The title is ${title.length} characters`
              : `${MOD}↵ save · Esc cancel`}
        </span>
        <Button variant="text" size="sm" className={FINGER} onClick={cancel}>
          {armed ? "Discard" : "Cancel"}
        </Button>
        <WriteButton
          size="sm"
          className={FINGER}
          aria-busy={saving}
          disabled={commit === null}
          onClick={() => void save()}
        >
          Save
        </WriteButton>
      </div>
    </div>
  );
}

/** A message as a commit holds it: plain text, its title set apart. */
function Plain({ message }: { message: string }) {
  const { title, body } = partsOf(message);
  return (
    <>
      <span className="block font-medium font-serif text-lede [overflow-wrap:anywhere]">
        {title}
      </span>
      {body === "" ? null : <span className={cn("mt-2 block max-w-[66ch]", BODY)}>{body}</span>}
    </>
  );
}

const tabName = (label: string, option: Suggestion | undefined) =>
  option === undefined ? label : "failed" in option ? `${label}, not written` : label;

function MessageChoices({
  layer,
  commit,
  version,
  request,
  hidden,
  onFold,
  onDrop,
}: {
  layer: Layer & { readonly mode: "rewrite" };
  hidden: boolean;
  commit: ProjectedCommit;
  version: PlanVersion;
  request: AgentRequest | null;
  onFold: (folded: boolean) => void;
  onDrop: () => void;
}) {
  const { folded } = layer;
  const [active, setActive] = useState(0);
  const flipped = useRef(false);
  const group = useRef<HTMLFieldSetElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const keep = useKeep();
  /** Folded as it opened, on a phone, until there is something to show or the reader chooses. */
  const waiting = useRef(folded);
  const fold = (next: boolean) => {
    waiting.current = false;
    onFold(next);
  };
  useAnchored(group, commit.index, "line", version, { hidden, covering: !folded });
  const [failure, setFailure] = useState<string | null>(null);
  const message = request?.message ?? commit.message;
  const options = VERSIONS.map((v) => request?.options[v.key]);
  const count = VERSIONS.length + 1;
  const ready = options.findIndex((o) => o !== undefined && "message" in o);
  const written = options.filter((o) => o !== undefined).length;
  // The first version to arrive is shown, unless the reader is already looking around.
  useEffect(() => {
    if (ready >= 0 && !flipped.current) setActive(ready + 1);
  }, [ready]);
  useEffect(() => {
    if (ready < 0 || !waiting.current) return;
    waiting.current = false;
    onFold(false);
  }, [ready, onFold]);
  const asked = useRef(layer.asked);
  useEffect(() => {
    if (asked.current || document.activeElement === document.body) {
      group.current?.focus({ preventScroll: true });
    }
  }, []);
  const flip = (to: number) => {
    flipped.current = true;
    const next = (to + count) % count;
    setActive(next);
    fold(false);
    if (sheet.current) sheet.current.scrollTop = 0;
    announce(next === 0 ? "Current message" : `${VERSIONS[next - 1]?.label}, ${next} of 3`);
    group.current?.focus({ preventScroll: true });
  };
  const option = active === 0 ? undefined : options[active - 1];
  const keepable = option !== undefined && "message" in option;
  const choose = async () => {
    if (active === 0) return onDrop();
    if (option === undefined || !("message" in option)) return;
    setFailure(null);
    const place = { version, commit: commit.index };
    if (await keep(place, commit.message, option.message, setFailure)) onDrop();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowLeft") flip(active - 1);
    else if (event.key === "ArrowRight") flip(active + 1);
    else if (event.key === "Escape") onDrop();
    else if (event.key === "h") fold(!folded);
    else if (event.key === "Enter" && event.target === group.current) void choose();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const status =
    request === null || (!request.picked && written === 0)
      ? "Waiting for your agent"
      : written < VERSIONS.length
        ? `Your agent is writing: ${written} of 3 here`
        : null;
  return (
    <fieldset
      ref={group}
      tabIndex={-1}
      data-message-choices
      data-message-of={commit.index}
      hidden={hidden}
      onKeyDown={onKeyDown}
      className={cn(LAYER, "min-w-0 border-border p-0 outline-none focus-within:border-ochre")}
    >
      <legend className="sr-only">Versions of this message</legend>
      {/* Its rows and the widths in them never change, so no arrival moves a button. */}
      <div className="flex flex-wrap items-center gap-1 border-border border-b bg-card px-2 py-1">
        <div role="tablist" aria-label="Versions" className="flex gap-0.5">
          {["Current", ...VERSIONS.map((v) => v.label)].map((label, i) => {
            const made = i === 0 ? undefined : options[i - 1];
            const waiting = i > 0 && made === undefined;
            return (
              <button
                key={label}
                type="button"
                role="tab"
                tabIndex={-1}
                aria-selected={i === active}
                aria-label={tabName(label, made)}
                onClick={() => flip(i)}
                className={cn(
                  "flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-sm px-2 text-ui max-sm:px-1.5",
                  FINGER,
                  i === active
                    ? "font-semibold text-foreground underline decoration-2 decoration-ochre underline-offset-[7px]"
                    : "text-muted-foreground hover:text-foreground",
                  made !== undefined && "failed" in made && "text-vermilion",
                )}
              >
                {label}
                {i === 0 ? null : (
                  // Waiting, written or failed, its mark takes the same room.
                  <span aria-hidden className="flex w-2.5 justify-center text-[11px]">
                    {made !== undefined && "failed" in made ? "✕" : null}
                    {waiting ? (
                      <span className="size-1.5 rounded-full border border-violet-ink motion-safe:animate-pulse" />
                    ) : null}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <span
          className={cn(
            "ml-auto flex items-center gap-2 max-sm:order-last max-sm:basis-full max-sm:justify-end",
            folded && "max-sm:hidden",
          )}
        >
          <WriteButton
            size="sm"
            className={FINGER}
            aria-keyshortcuts="Enter"
            disabled={!keepable}
            onClick={() => void choose()}
          >
            Keep
          </WriteButton>
          <Button
            variant="text"
            size="sm"
            className={FINGER}
            aria-keyshortcuts="Escape"
            onClick={onDrop}
          >
            Drop
          </Button>
        </span>
        <Button
          variant="text"
          size="sm"
          className={cn("max-sm:ml-auto", FINGER)}
          aria-expanded={!folded}
          aria-keyshortcuts="h"
          aria-label={folded ? "Show the version again" : "Fold to see what is underneath"}
          title={folded ? "Show the version again (h)" : "Fold to see what is underneath (h)"}
          onClick={() => {
            fold(!folded);
            group.current?.focus({ preventScroll: true });
          }}
        >
          {folded ? <ChevronDownIcon aria-hidden /> : <ChevronUpIcon aria-hidden />}
        </Button>
      </div>
      {/* As tall as what it shows, growing downward; a long one scrolls. */}
      <div
        ref={sheet}
        data-sheet
        className={cn("max-h-[min(50vh,28rem)] overflow-y-auto px-3 py-2", folded && "hidden")}
      >
        <div className="grid">
          {[undefined, ...options].map((made, i) => (
            <div
              // The places are fixed: current, then one for each version.
              key={VERSIONS[i - 1]?.key ?? "current"}
              aria-hidden={i !== active}
              data-shown={i === active || undefined}
              className={cn(
                "col-start-1 row-start-1 min-w-0 text-foreground will-change-[opacity]",
                i !== active && "pointer-events-none select-none opacity-0",
                // A hidden longer version gives the shown one no more to scroll.
                i !== active && "max-h-0 overflow-hidden",
              )}
            >
              {made !== undefined && "failed" in made ? (
                <span className="block font-serif text-muted-foreground italic">
                  No version: {made.failed}
                </span>
              ) : (
                // Until it arrives, its place holds the message as it stands.
                <Plain message={made === undefined ? message : made.message} />
              )}
            </div>
          ))}
        </div>
        <p aria-live="polite" className="text-muted-foreground text-ui not-empty:pt-2">
          {failure ?? status}
        </p>
      </div>
    </fieldset>
  );
}

/** Words typed or kept that no editor on this page has, and that are not in a commit. */
export function LostMessages() {
  const count = useReviewSelect((view) => view.state.commits.length);
  const version = useReviewSelect((view) => view.state.version);
  const messages = useReviewSelect((view) => view.messages);
  const layers = usePageSelect((data) => data.layers);
  const { run, heard } = useActions();
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  /** The tabs open beside this one, whose words are theirs; null until the browser has said. */
  const [elsewhere, setElsewhere] = useState<ReadonlySet<string> | null>(null);
  // Tabs come and go without a word, so they are asked about again each time this is drawn.
  useEffect(() => {
    void otherTabs().then((tabs) =>
      setElsewhere((had) => (had && sameList([...had], [...tabs]) ? had : tabs)),
    );
  });
  if (messages.version !== version || elsewhere === null) return null;
  const lost = [
    ...storedWordings().flatMap((s) => {
      if (dismissed.has(s.id) || elsewhere.has(s.tab)) return [];
      if (layers.some((l) => l.key === s.id)) return [];
      const home = placeNow(s.wording, messages, count);
      // Words with a commit are listed only once this tab has taken them and has no editor for
      // them, as when two were left for one commit. Until then they are about to be opened.
      if (home !== null && s.tab !== TAB) return [];
      const discard = () => {
        dropWording(s.id);
        setDismissed((was) => new Set([...was, s.id]));
      };
      return [{ id: s.id, home, text: joined(s.wording.title, s.wording.body), discard }];
    }),
    ...messages.edits
      .filter((e) => e.commit === null)
      .map((e) => ({
        id: e.now,
        home: null,
        text: e.now,
        discard: () => void run(async () => heard(await api.dropMessage(e.now))),
      })),
  ];
  if (lost.length === 0) return null;
  return (
    <aside aria-label="Messages with no commit" className="mb-8 space-y-3">
      {lost.map((words) => (
        <div key={words.id} className="rounded-[4px] border border-amber-ink/60 px-4 py-3">
          <p className="text-ui">
            {words.home === null
              ? "You wrote this message for a commit the new plan no longer has."
              : `You also wrote this for commit ${words.home + 1}, and have not saved it.`}
          </p>
          <p className="mt-2 whitespace-pre-wrap font-serif">{words.text}</p>
          <div className="mt-2 flex gap-4">
            <Button
              variant="ink"
              className={FINGER}
              onClick={() => void navigator.clipboard.writeText(words.text)}
            >
              Copy
            </Button>
            <Button variant="text" className={FINGER} onClick={words.discard}>
              Discard
            </Button>
          </div>
        </div>
      ))}
    </aside>
  );
}
