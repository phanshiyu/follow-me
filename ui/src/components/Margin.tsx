import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";
import { layoutMargin, unpadded } from "../lib/margin.ts";
import { useMedia } from "../lib/media.ts";
import { keepPlace } from "../lib/scroll.ts";
import { usePageSelect } from "../page.tsx";

/**
 * The margin: on a wide page each commit is a text column and, to its right, a margin where the
 * conversation lives. Notes stay in the DOM where they are read, right after the row they are
 * about, and only move on screen: an engine measures their rows and sets each note's top, so code
 * stays contiguous and the reading order stays the order a screen reader hears.
 */

/** Whether the page is wide enough for a margin: 1280px with the index open, 1100px without. */
export function useMarginOn(): boolean {
  const indexOpen = usePageSelect((data) => data.indexOpen);
  const withIndex = useMedia("(min-width: 1280px)");
  const without = useMedia("(min-width: 1100px)");
  return indexOpen ? withIndex : without;
}

const MarginOnContext = createContext(false);

/** Says, for everything under it, whether notes go to the margin or stay inline. */
export function MarginMode({ on, children }: { on: boolean; children: ReactNode }) {
  return <MarginOnContext value={on}>{children}</MarginOnContext>;
}

/** Whether notes sit in the margin here. */
export function useInMargin(): boolean {
  return useContext(MarginOnContext);
}

type Anchor = "previous" | "block";

type Entry = {
  readonly anchor: Anchor;
  /** Leader drawn from the anchor's row to the note. */
  leader: SVGPathElement | null;
};

const SVG = "http://www.w3.org/2000/svg";

/** How long a layout waits for a frame before it runs without one. */
const BACKUP_MS = 100;

/** Pads that change this many passes running are taken to be feeding back on themselves. */
const MAX_PAD_PASSES = 4;

/** How far below a row's top its first line sits, where a leader meets it. */
const ROW_MID = 10;

/** Passes that may set more notes in line before the layout takes what it has. */
const INLINE_PASSES = 3;

/**
 * Lays out one commit's margin. It reads every position in one pass and writes in another, so a
 * layout never interleaves with measuring; it runs again when anything it measured changes size,
 * when fonts load, and when a note comes or goes.
 */
export class MarginEngine {
  private readonly notes = new Map<HTMLElement, Entry>();
  private readonly pads = new Map<HTMLElement, number>();
  /** Threads and drawings that span the text column and the margin. */
  private readonly spans = new Set<HTMLElement>();
  /** Room added after the commit's content for a note that runs past it. */
  private tail = 0;
  private readonly observer: ResizeObserver;
  private frame = 0;
  private timer: ReturnType<typeof setTimeout> | undefined = undefined;
  private padPasses = 0;
  private queued = false;
  private lit: HTMLElement | null = null;
  private litRows: HTMLElement[] = [];
  private svg: SVGSVGElement | null = null;
  private readonly container: HTMLElement;

  constructor(container: HTMLElement) {
    this.container = container;
    this.observer = new ResizeObserver(() => this.later());
    this.observer.observe(container);
    for (const block of this.blocks()) this.observer.observe(block);
    container.addEventListener("pointerover", this.onOver);
    container.addEventListener("pointerleave", this.onLeave);
    container.addEventListener("focusin", this.onOver);
    container.addEventListener("focusout", this.onOut);
    container.addEventListener("contentvisibilityautostatechange", this.onShown);
    document.fonts?.addEventListener("loadingdone", this.later);
  }

  /** Where the leaders are drawn: an SVG laid over the commit. */
  setCanvas(svg: SVGSVGElement | null): void {
    this.svg = svg;
    this.soon();
  }

  add(note: HTMLElement, anchor: Anchor): void {
    this.notes.set(note, { anchor, leader: null });
    this.observer.observe(note);
    const block = note.closest<HTMLElement>("[data-margin-block]");
    if (block !== null) this.observer.observe(block);
    this.soon();
  }

  /** A thread that spans the margin: no note shares a line with it. */
  addSpan(span: HTMLElement): void {
    this.spans.add(span);
    this.observer.observe(span);
    const block = span.closest<HTMLElement>("[data-margin-block]");
    if (block !== null) this.observer.observe(block);
    this.soon();
  }

  removeSpan(span: HTMLElement): void {
    this.spans.delete(span);
    this.observer.unobserve(span);
    this.soon();
  }

  remove(note: HTMLElement): void {
    const entry = this.notes.get(note);
    entry?.leader?.remove();
    this.notes.delete(note);
    this.observer.unobserve(note);
    if (this.lit === note) this.light(null);
    this.soon();
  }

  /** Lays out before the next paint: for a note that just came, so it never shows unplaced. */
  soon(): void {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      this.layout();
    });
  }

  /**
   * Lays out on the next frame: for sizes that changed, batched into one pass. A timer backs the
   * frame up, since a page in a background tab gets no frames and would come back unlaid.
   */
  readonly later = (): void => {
    if (this.frame !== 0) return;
    const run = () => {
      cancelAnimationFrame(this.frame);
      clearTimeout(this.timer);
      this.frame = 0;
      this.layout();
    };
    this.frame = requestAnimationFrame(run);
    this.timer = setTimeout(run, BACKUP_MS);
  };

  dispose(): void {
    cancelAnimationFrame(this.frame);
    clearTimeout(this.timer);
    this.observer.disconnect();
    this.container.removeEventListener("pointerover", this.onOver);
    this.container.removeEventListener("pointerleave", this.onLeave);
    this.container.removeEventListener("focusin", this.onOver);
    this.container.removeEventListener("focusout", this.onOut);
    this.container.removeEventListener("contentvisibilityautostatechange", this.onShown);
    document.fonts?.removeEventListener("loadingdone", this.later);
    this.light(null);
    for (const [note, entry] of this.notes) {
      entry.leader?.remove();
      note.style.removeProperty("top");
      note.style.removeProperty("left");
      delete note.dataset["placed"];
      delete note.dataset["setInline"];
    }
    for (const block of this.pads.keys()) block.style.removeProperty("padding-bottom");
    this.pads.clear();
    this.container.style.removeProperty("padding-bottom");
    this.tail = 0;
    this.spans.clear();
  }

  private blocks(): HTMLElement[] {
    return [...this.container.querySelectorAll<HTMLElement>("[data-margin-block]")];
  }

  /** The commit's blocks, its spanning threads and these notes as they stand on the page. */
  private measure(notes: readonly (readonly [HTMLElement, Entry])[]) {
    const box = this.container.getBoundingClientRect();
    // A block with nothing in it is not shown, and takes no part.
    const blockEls = this.blocks().filter((el) => el.getClientRects().length > 0);
    const indexOf = (el: Element): number | null => {
      const block = el.closest<HTMLElement>("[data-margin-block]");
      const index = block === null ? -1 : blockEls.indexOf(block);
      return index < 0 ? null : index;
    };
    const blocks = blockEls.map((el) => {
      const r = el.getBoundingClientRect();
      return { el, top: r.top - box.top, bottom: r.bottom - box.top, pad: this.pads.get(el) ?? 0 };
    });
    // Each block's pad ends at its bottom.
    const rooms = blocks.map((b) => ({ bottom: b.bottom, pad: b.pad }));
    const spans = [...this.spans].flatMap((el) => {
      if (!el.isConnected) return [];
      const r = el.getBoundingClientRect();
      return [{ top: r.top - box.top, bottom: r.bottom - box.top, block: indexOf(el) }];
    });
    const items = notes.flatMap(([note, entry]) => {
      const anchor = this.anchorOf(note, entry.anchor);
      if (anchor === null || !note.isConnected) return [];
      const at = anchor.getBoundingClientRect();
      const parent = (note.offsetParent ?? this.container).getBoundingClientRect();
      return [
        {
          note,
          entry,
          want: unpadded(at.top - box.top, rooms),
          row: at.top - box.top,
          height: note.offsetHeight,
          block: indexOf(note),
          parentTop: parent.top - box.top,
          parentLeft: parent.left - box.left,
        },
      ];
    });
    const { tops, inline, pads, tail } = layoutMargin(
      blocks.map((b) => ({
        top: unpadded(b.top, rooms),
        bottom: unpadded(b.bottom - b.pad, rooms),
        grows: b.el.dataset["marginBlock"] !== "opening",
      })),
      items,
      spans.map((b) => ({
        top: unpadded(b.top, rooms),
        bottom: unpadded(b.bottom, rooms),
        block: b.block,
      })),
      // The content's own end: the commit may be held taller while it is measured.
      unpadded(
        (this.container.lastElementChild?.getBoundingClientRect().bottom ?? box.bottom) - box.top,
        rooms,
      ),
    );
    return { box, blocks, items, tops, inline, pads, tail };
  }

  /**
   * What a note sits level with: the first of the rows it names that is shown, else the row right
   * before it; for a block's note, the block's caption or the block itself.
   */
  private anchorOf(note: HTMLElement, anchor: Anchor): Element | null {
    if (anchor === "previous") return this.namedRows(note)[0] ?? note.previousElementSibling;
    const block = note.closest<HTMLElement>("[data-margin-block]");
    if (block === null) return null;
    return block.querySelector("[data-margin-anchor]") ?? block;
  }

  layout(): void {
    if (!this.container.isConnected) return;
    // A commit skipped off screen is not measured, which would draw it; it is laid out when the
    // browser says it is coming near. The last child is asked, since an empty block is not shown.
    const last = this.container.lastElementChild;
    if (last?.checkVisibility({ contentVisibilityAuto: true }) === false) return;
    const style = getComputedStyle(this.container);
    const gap = Number.parseFloat(style.getPropertyValue("--margin-gap")) || 40;
    const right = Number.parseFloat(style.paddingRight) || 0;
    // Which notes are set in line is worked out again from a page with none of them there. The
    // commit keeps its height meanwhile, so the page cannot shrink under the reader's scroll.
    const set = [...this.notes.keys()].filter((note) => note.dataset["setInline"] !== undefined);
    if (set.length > 0) {
      this.container.style.minHeight = `${this.container.offsetHeight}px`;
      for (const note of set) delete note.dataset["setInline"];
    }
    // Notes in reading order, as the DOM has them.
    let notes = [...this.notes].sort(([a], [b]) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    );
    // A note set in line moves the rows after it, so the rest are measured again.
    let measured = this.measure(notes);
    for (let pass = 1; measured.inline.includes(true); pass += 1) {
      const out = new Set(measured.items.filter((_, i) => measured.inline[i]).map((n) => n.note));
      for (const note of out) {
        note.dataset["setInline"] = "";
        note.style.removeProperty("top");
        note.style.removeProperty("left");
        this.notes.get(note)?.leader?.setAttribute("d", "");
      }
      notes = notes.filter(([note]) => !out.has(note));
      measured = this.measure(notes);
      if (pass === INLINE_PASSES) break;
    }
    const { box, blocks, items, tops, pads, tail } = measured;
    const text = box.width - right;
    // Write: pads first, then each note, then the leaders. A pass that changes a pad makes the
    // next one; should they ever keep changing, they freeze until something else moves.
    const padding =
      blocks.some((b, i) => Math.round(pads[i] ?? 0) !== Math.round(b.pad)) ||
      Math.round(tail) !== this.tail;
    this.padPasses = padding ? this.padPasses + 1 : 0;
    const frozen = this.padPasses > MAX_PAD_PASSES;
    blocks.forEach((b, i) => {
      const pad = Math.round(pads[i] ?? 0);
      if (frozen || pad === Math.round(b.pad)) return;
      if (pad === 0) {
        b.el.style.removeProperty("padding-bottom");
        this.pads.delete(b.el);
      } else {
        b.el.style.paddingBottom = `${pad}px`;
        this.pads.set(b.el, pad);
      }
    });
    if (!frozen && Math.round(tail) !== this.tail) {
      this.tail = Math.round(tail);
      if (this.tail === 0) this.container.style.removeProperty("padding-bottom");
      else this.container.style.paddingBottom = `${this.tail}px`;
    }
    // A pad moves what follows it; the rows a note points at move with them.
    const shiftAt = (y: number) => {
      if (frozen) return 0;
      let moved = 0;
      blocks.forEach((b, i) => {
        if (b.bottom - b.pad <= y + 0.5) moved += (pads[i] ?? 0) - b.pad;
      });
      return moved;
    };
    const left = text + gap;
    items.forEach((n, i) => {
      if (measured.inline[i]) return;
      const top = Math.round(tops[i] ?? n.want);
      const css = `${top - Math.round(n.parentTop + shiftAt(n.parentTop))}px`;
      const x = `${Math.round(left - n.parentLeft)}px`;
      if (n.note.style.top !== css) n.note.style.top = css;
      if (n.note.style.left !== x) n.note.style.left = x;
      if (n.note.dataset["placed"] === undefined) n.note.dataset["placed"] = "";
      this.drawLeader(n.note, n.entry, text, left, n.row + shiftAt(n.row) + ROW_MID, top + ROW_MID);
    });
    this.container.style.removeProperty("min-height");
    if (padding || set.length > 0 || notes.length < this.notes.size) keepPlace();
  }

  private drawLeader(
    note: HTMLElement,
    entry: Entry,
    from: number,
    to: number,
    y1: number,
    y2: number,
  ): void {
    const svg = this.svg;
    if (svg === null) return;
    if (entry.leader === null) {
      entry.leader = document.createElementNS(SVG, "path");
      entry.leader.setAttribute("data-leader", "");
      svg.append(entry.leader);
    }
    // A leader to a thread folded to one line would land on nothing. One to a card ends at its
    // edge; one to bare words stops short of them.
    const folded = [...note.children].every((c) => c.matches("article.border-transparent"));
    const card = note.firstElementChild?.matches("article") === true;
    const end = to - (card ? 2 : 6);
    const mid = (from + end) / 2;
    const d = folded
      ? ""
      : Math.abs(y2 - y1) < 1
        ? `M${from + 4} ${y1}H${end}`
        : `M${from + 4} ${y1}H${from + 10}C${mid} ${y1} ${mid} ${y2} ${end - 8} ${y2}H${end}`;
    if (entry.leader.getAttribute("d") !== d) entry.leader.setAttribute("d", d);
  }

  /** Lights a note, its leader and its rows together; null puts them out. */
  private light(note: HTMLElement | null): void {
    if (note === this.lit) return;
    if (this.lit !== null) {
      delete this.lit.dataset["lit"];
      this.notes.get(this.lit)?.leader?.removeAttribute("data-lit");
    }
    for (const row of this.litRows) delete row.dataset["lit"];
    this.litRows = [];
    this.lit = note;
    if (note === null) return;
    note.dataset["lit"] = "";
    const entry = this.notes.get(note);
    entry?.leader?.setAttribute("data-lit", "");
    this.litRows = this.rowsOf(note, entry);
    for (const row of this.litRows) row.dataset["lit"] = "";
  }

  /** The shown rows a note names, in the order they are on the page. */
  private namedRows(note: HTMLElement): HTMLElement[] {
    const list = note.closest("[role=listbox]");
    const named = new Set((note.dataset["rows"] ?? "").split(" ").filter((r) => r !== ""));
    if (list === null || named.size === 0) return [];
    return [...list.querySelectorAll<HTMLElement>("[data-row]")].filter((row) =>
      named.has(row.dataset["row"] ?? ""),
    );
  }

  private rowsOf(note: HTMLElement, entry: Entry | undefined): HTMLElement[] {
    const named = this.namedRows(note);
    if (named.length > 0) return named;
    const anchor = entry === undefined ? null : this.anchorOf(note, entry.anchor);
    return anchor instanceof HTMLElement ? [anchor] : [];
  }

  /** The note a row belongs to, when a note names it or sits right after it. */
  private noteOfRow(row: HTMLElement): HTMLElement | null {
    const key = row.dataset["row"];
    for (const note of this.notes.keys()) {
      if (note.previousElementSibling === row) return note;
      const named = (note.dataset["rows"] ?? "").split(" ");
      if (
        key !== undefined &&
        named.includes(key) &&
        note.closest("[role=listbox]") === row.closest("[role=listbox]")
      )
        return note;
    }
    return null;
  }

  private readonly onOver = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const note = target.closest<HTMLElement>("[data-note]");
    if (note !== null && this.notes.has(note)) {
      this.light(note);
      return;
    }
    const row = target.closest<HTMLElement>("[data-row]");
    this.light(row === null ? null : this.noteOfRow(row));
  };

  /** The commit came near or left; this event is its own, not a child's. */
  private readonly onShown = (event: Event): void => {
    if (event.target === this.container) this.soon();
  };

  private readonly onLeave = (): void => {
    if (!this.container.contains(document.activeElement)) this.light(null);
  };

  private readonly onOut = (event: FocusEvent): void => {
    const next = event.relatedTarget;
    if (next instanceof Node && this.lit?.contains(next)) return;
    this.light(null);
  };
}

const EngineContext = createContext<MarginEngine | null>(null);

/**
 * One commit's manuscript: the text column and, when the page is wide, its margin. Children mark
 * their blocks with data-margin-block and put their notes in MarginNote.
 */
export function Manuscript({
  children,
  className,
  skippedHeight,
}: {
  children: ReactNode;
  className?: string;
  /**
   * Skips drawing the commit while it is off screen. It stands this tall until first drawn, given
   * the text column's width and whether the notes are beside it.
   */
  skippedHeight?: (width: number | null, margin: boolean) => number;
}) {
  const on = useInMargin();
  const [engine, setEngine] = useState<MarginEngine | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const canvas = useRef<SVGSVGElement>(null);
  const skips = skippedHeight !== undefined;
  /** The text column's width, and whether the margin took room from it when measured. */
  const [column, setColumn] = useState<{ width: number; margin: boolean } | null>(null);
  // Measured on the container itself, which has its size whether or not what is in it is drawn.
  useLayoutEffect(() => {
    const container = ref.current;
    if (!skips || container === null) return;
    const padding = Number.parseFloat(getComputedStyle(container).paddingRight) || 0;
    setColumn({ width: container.clientWidth - padding, margin: on });
  }, [skips, on]);
  useLayoutEffect(() => {
    const container = ref.current;
    if (!on || container === null) return;
    const made = new MarginEngine(container);
    made.setCanvas(canvas.current);
    setEngine(made);
    return () => {
      made.dispose();
      setEngine(null);
    };
  }, [on]);
  return (
    <div
      ref={ref}
      data-manuscript={on ? "margin" : "inline"}
      className={cn("relative", className)}
      style={
        skippedHeight === undefined
          ? undefined
          : {
              contentVisibility: "auto",
              containIntrinsicBlockSize: `auto ${skippedHeight(column?.margin === on ? column.width : null, on)}px`,
            }
      }
    >
      {on ? (
        <svg
          ref={canvas}
          aria-hidden
          data-leaders
          className="pointer-events-none absolute inset-0 size-full overflow-visible"
        />
      ) : null}
      <EngineContext value={engine}>{children}</EngineContext>
    </div>
  );
}

/**
 * A note about a row or a block: in the margin, level with what it is about; inline otherwise,
 * where it is. `rows` names the rows it lights while hovered, by their data-row.
 */
export function MarginNote({
  anchor = "previous",
  rows,
  className,
  children,
}: {
  anchor?: Anchor;
  rows?: readonly number[];
  className?: string;
  children: ReactNode;
}) {
  const engine = useContext(EngineContext);
  const on = useInMargin();
  const attach = useCallback(
    (note: HTMLDivElement | null) => {
      if (note === null || engine === null) return;
      engine.add(note, anchor);
      return () => engine.remove(note);
    },
    [engine, anchor],
  );
  return (
    <div
      ref={attach}
      data-note={on && engine !== null ? "margin" : "inline"}
      data-rows={rows === undefined || rows.length === 0 ? undefined : rows.join(" ")}
      className={className}
    >
      {children}
    </div>
  );
}

/**
 * A thread that breaks out of the margin: in the margin, as wide as the text column and the margin
 * together, and no note shares a line with it; inline otherwise, as wide as the text column.
 */
export function MarginSpan({ children, ...props }: ComponentProps<"div">) {
  const engine = useContext(EngineContext);
  const on = useInMargin();
  const attach = useCallback(
    (span: HTMLDivElement | null) => {
      if (span === null || engine === null) return;
      engine.addSpan(span);
      return () => engine.removeSpan(span);
    },
    [engine],
  );
  return (
    <div {...props} ref={attach} data-span={on && engine !== null ? "margin" : "inline"}>
      {children}
    </div>
  );
}
