import { CheckIcon, CopyIcon, Maximize2Icon, MinusIcon, PlusIcon, XIcon } from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { cropDrawing, type Drawing, inlineScale, readableScale } from "../lib/diagramSize.ts";
import { currentTheme, onThemeChange, placeholderHeight, renderDiagram } from "../lib/mermaid.ts";

/**
 * What makes a diagram's parts clickable. `decorate` runs on every copy of the SVG, inline and in
 * the lightbox, and marks parts with `data-pick`; `onPick` gets the part's value and the inline
 * element to hang a popover from.
 */
export type Picks = {
  readonly decorate: (root: HTMLElement) => void;
  readonly onPick: (value: string, near: Element) => void;
};

const FOCUS =
  "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]";

function picked(event: MouseEvent | KeyboardEvent): Element | null {
  if ("key" in event && event.key !== "Enter" && event.key !== " ") return null;
  return event.target instanceof Element ? event.target.closest("[data-pick]") : null;
}

/** A press below the frame's content but inside its box is on its sideways scrollbar. */
function onScrollbar(event: MouseEvent | KeyboardEvent, frame: HTMLElement | null): boolean {
  if (!("clientY" in event) || frame === null || event.target !== frame) return false;
  return event.clientY - frame.getBoundingClientRect().top >= frame.clientHeight;
}

/** The page's theme, followed as it changes. */
function useTheme() {
  return useSyncExternalStore(onThemeChange, currentTheme);
}

/** Sizes the drawn SVG in `content` to the width of `frame`; says whether it then scrolls. */
function useFitted(
  svg: string | null,
  decorate: ((root: HTMLElement) => void) | undefined,
  frame: { readonly current: HTMLElement | null },
  content: { readonly current: HTMLElement | null },
): boolean {
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    const box = frame.current;
    const inner = content.current;
    if (svg === null || box === null || inner === null) return;
    decorate?.(inner);
    const drawing = inner.querySelector("svg");
    if (drawing === null) return;
    let size: Drawing | null = null;
    const refit = () => {
      // Measured once it is laid out, which a diagram in a closed disclosure is not yet.
      size ??= cropDrawing(drawing);
      if (size === null || box.clientWidth === 0) return;
      const scale = inlineScale(size, box.clientWidth);
      drawing.style.width = `${size.w * scale}px`;
      drawing.style.height = `${size.h * scale}px`;
      setScrolls(size.w * scale > box.clientWidth + 1);
    };
    // A font that lands late changes what the labels take up.
    const again = () => {
      size = null;
      refit();
    };
    refit();
    const watch = new ResizeObserver(refit);
    watch.observe(box);
    document.fonts.addEventListener("loadingdone", again);
    return () => {
      watch.disconnect();
      document.fonts.removeEventListener("loadingdone", again);
    };
  }, [svg, decorate, frame, content]);
  return scrolls;
}

/**
 * A Mermaid diagram, as large as Mermaid drew it where the column allows, and shrunk to fit only
 * while its text stays 11px; past that it is shown with its text at 12px and scrolls sideways,
 * fading the edge with more beyond. Clicking opens it in a lightbox that zooms and pans. With `picks`, its parts
 * are buttons in both places. Inside a card it has no frame of its own.
 */
export function Diagram({
  source,
  title,
  picks,
}: {
  source: string;
  title: string;
  picks?: Picks;
}) {
  const theme = useTheme();
  const [svg, setSvg] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const inline = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  /** A pick in the lightbox closes it; focus must not go back and scroll the page to the diagram. */
  const leaving = useRef(false);
  /** A drag that panned the lightbox is not a click on the part it ended on. */
  const dragged = useRef(false);
  // Drawn again in the page's colours when it turns light or dark; the old drawing stays meanwhile.
  useEffect(() => {
    let live = true;
    renderDiagram(source, theme)
      .then((drawn) => {
        if (!live) return;
        setSvg(drawn);
        setFailure(null);
      })
      .catch(
        (error: unknown) =>
          live && setFailure(error instanceof Error ? error.message : String(error)),
      );
    return () => {
      live = false;
    };
  }, [source, theme]);
  const decorate = picks?.decorate;
  const scrolls = useFitted(svg, decorate, scroller, inline);
  const pickInline = (event: MouseEvent | KeyboardEvent) => {
    const part = picked(event);
    if (part === null) {
      // Not while it is still drawing, which would open an empty box, and not for a press on the
      // scrollbar, which is for scrolling.
      if (event.type === "click" && svg !== null && !onScrollbar(event, scroller.current))
        setOpen(true);
      return;
    }
    event.preventDefault();
    picks?.onPick(part.getAttribute("data-pick") ?? "", part);
  };
  const pickInLightbox = (event: MouseEvent | KeyboardEvent) => {
    if (dragged.current) return;
    const part = picked(event);
    if (part === null) return;
    event.preventDefault();
    const value = part.getAttribute("data-pick") ?? "";
    leaving.current = true;
    setOpen(false);
    requestAnimationFrame(() => {
      const near =
        inline.current?.querySelector(`[data-pick="${CSS.escape(value)}"]`) ?? inline.current;
      if (near !== null) picks?.onPick(value, near);
    });
  };

  if (failure !== null && svg === null) {
    return (
      <figure>
        <figcaption className="font-serif text-entry text-muted-foreground italic">
          The diagram did not render.
        </figcaption>
        <details className="mt-1">
          <summary
            className={`meta w-fit cursor-pointer rounded-sm text-muted-foreground ${FOCUS}`}
          >
            What went wrong
          </summary>
          <pre className="mt-1 overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs">
            {failure}
            {"\n\n"}
            {source}
          </pre>
        </details>
      </figure>
    );
  }
  const drawn =
    svg === null ? (
      <div
        aria-hidden
        className="rounded-sm bg-muted motion-safe:animate-pulse"
        style={{ height: placeholderHeight(source) }}
      />
    ) : (
      <div
        ref={inline}
        className="mx-auto w-max [&_svg]:block"
        // Mermaid renders under securityLevel "strict", which sanitises the SVG it returns.
        // biome-ignore lint/security/noDangerouslySetInnerHtml: see above
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    );
  return (
    <figure>
      <figcaption className="sr-only">{title}</figcaption>
      {/*
       * A press anywhere on the drawing enlarges it; the corner button does the same for the
       * keyboard. The frame cannot be a button itself, since it holds that one, the drawing's parts
       * and a region that scrolls.
       */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Enlarge is its own button too */}
      <div
        data-diagram-frame
        // It wears the scroll region's focus ring, which that region's own fade would cut away.
        className="group/diagram relative cursor-zoom-in rounded-md border bg-card p-3 transition-[border-color] hover:border-ring has-[[role=region]:focus-visible]:outline-2 has-[[role=region]:focus-visible]:outline-[var(--focus)] has-[[role=region]:focus-visible]:outline-offset-2 has-[[role=region]:focus-visible]:outline-solid in-[article]:border-transparent in-[article]:bg-transparent"
        onClick={pickInline}
        onKeyDown={picks === undefined ? undefined : pickInline}
      >
        <div
          ref={scroller}
          {...(scrolls
            ? { role: "region", "aria-label": `${title}, scrolls sideways`, tabIndex: 0 }
            : {})}
          className={cn(
            "overflow-x-auto outline-none [scrollbar-width:thin]",
            scrolls && "scroll-fade-x",
          )}
        >
          {drawn}
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          className={cn(
            "absolute top-1.5 right-1.5 bg-card/90",
            // A drawing with parts to press keeps it in sight; a plain one is a press anywhere.
            picks === undefined &&
              "opacity-0 focus-visible:opacity-100 group-hover/diagram:opacity-100 [@media(hover:none)]:opacity-100",
          )}
          aria-label={`Enlarge ${title}`}
          disabled={svg === null}
          onClick={(event) => {
            event.stopPropagation();
            setOpen(true);
          }}
        >
          <Maximize2Icon />
        </Button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          showCloseButton={false}
          className="flex h-[90vh] w-[95vw] max-w-none flex-col sm:max-w-none"
          onCloseAutoFocus={(event) => {
            if (!leaving.current) return;
            leaving.current = false;
            event.preventDefault();
          }}
        >
          {open && svg !== null ? (
            <Lightbox
              svg={svg}
              source={source}
              title={title}
              decorate={decorate}
              dragged={dragged}
              onPick={picks === undefined ? undefined : pickInLightbox}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </figure>
  );
}

/** Copies the Mermaid source of the drawing in the lightbox. */
function CopySource({ source }: { source: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="xs"
      variant="ghost"
      onClick={() => {
        void navigator.clipboard.writeText(source).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      {copied ? "Copied" : "Copy source"}
    </Button>
  );
}

type View = { readonly scale: number; readonly x: number; readonly y: number };

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;
const STEP = 1.25;
/** How far Fit enlarges a small drawing. */
const MAX_FIT = 2.5;
/** The room Fit and the opening view keep around the drawing. */
const STAGE_PAD = 16;

/**
 * The diagram in the lightbox, fitted at first and enlarged if it is small. If fitting it would
 * put its text under 11px, it opens with its text at 12px, at its start, to be panned. + and − (or Ctrl or
 * Cmd with the wheel, or a pinch) zoom at the pointer, the wheel and a drag pan, 0 fits.
 */
function Lightbox({
  svg,
  source,
  title,
  decorate,
  dragged,
  onPick,
}: {
  svg: string;
  source: string;
  title: string;
  decorate: ((root: HTMLElement) => void) | undefined;
  dragged: { current: boolean };
  onPick: ((event: MouseEvent | KeyboardEvent) => void) | undefined;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Drawing | null>(null);
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });

  /** The view at `scale`: centred where the drawing fits, else from its start. */
  const viewAt = useCallback(
    (scale: number) => {
      const box = frame.current?.getBoundingClientRect();
      if (box === undefined || size === null) return;
      const place = (room: number, length: number) =>
        length + 2 * STAGE_PAD <= room ? (room - length) / 2 : STAGE_PAD;
      setView({ scale, x: place(box.width, size.w * scale), y: place(box.height, size.h * scale) });
    },
    [size],
  );
  const fitScale = useCallback(() => {
    const box = frame.current?.getBoundingClientRect();
    if (box === undefined || size === null) return 1;
    return Math.min(
      MAX_FIT,
      (box.width - 2 * STAGE_PAD) / size.w,
      (box.height - 2 * STAGE_PAD) / size.h,
    );
  }, [size]);
  const fitView = useCallback(() => viewAt(fitScale()), [viewAt, fitScale]);
  useLayoutEffect(() => {
    if (size !== null) viewAt(readableScale(size, fitScale()));
  }, [size, viewAt, fitScale]);

  /** Zooms by `factor` keeping the point (cx, cy) of the frame where it is; centre by default. */
  const zoom = useCallback((factor: number, cx?: number, cy?: number) => {
    const box = frame.current?.getBoundingClientRect();
    const px = cx ?? (box?.width ?? 0) / 2;
    const py = cy ?? (box?.height ?? 0) / 2;
    setView((v) => {
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * factor));
      const k = scale / v.scale;
      return { scale, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
    });
  }, []);
  const actual = () => viewAt(1);

  // Wheel and drag are listened for on the frame itself: the wheel must be able to stop the
  // browser's own zoom, which a passive React listener cannot.
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null) return;
      frame.current = node;
      const content = node.firstElementChild;
      if (content instanceof HTMLElement) {
        decorate?.(content);
        const drawing = content.querySelector("svg");
        if (drawing !== null) setSize(cropDrawing(drawing));
      }
      const onWheel = (event: WheelEvent) => {
        event.preventDefault();
        const box = node.getBoundingClientRect();
        if (event.ctrlKey || event.metaKey) {
          zoom(Math.exp(-event.deltaY * 0.01), event.clientX - box.left, event.clientY - box.top);
        } else setView((v) => ({ ...v, x: v.x - event.deltaX, y: v.y - event.deltaY }));
      };
      let from: { x: number; y: number; id: number } | null = null;
      const onDown = (event: PointerEvent) => {
        if (event.button !== 0) return;
        from = { x: event.clientX, y: event.clientY, id: event.pointerId };
        dragged.current = false;
      };
      const onMove = (event: PointerEvent) => {
        if (from === null || event.pointerId !== from.id) return;
        const dx = event.clientX - from.x;
        const dy = event.clientY - from.y;
        if (!dragged.current && Math.hypot(dx, dy) < 4) return;
        if (!dragged.current) node.setPointerCapture(event.pointerId);
        dragged.current = true;
        from = { ...from, x: event.clientX, y: event.clientY };
        setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
      };
      const onUp = () => {
        from = null;
        // The click that ends a drag comes after this; let it see the drag, then forget it.
        setTimeout(() => {
          dragged.current = false;
        });
      };
      node.addEventListener("wheel", onWheel, { passive: false });
      node.addEventListener("pointerdown", onDown);
      node.addEventListener("pointermove", onMove);
      node.addEventListener("pointerup", onUp);
      node.addEventListener("pointercancel", onUp);
      return () => {
        node.removeEventListener("wheel", onWheel);
        node.removeEventListener("pointerdown", onDown);
        node.removeEventListener("pointermove", onMove);
        node.removeEventListener("pointerup", onUp);
        node.removeEventListener("pointercancel", onUp);
      };
    },
    [decorate, zoom, dragged],
  );

  // The keys zoom while focus is anywhere in the lightbox, the buttons included; they repeat the
  // buttons, so they are listened for rather than made the wrapper's own handlers.
  const keys = useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null) return;
      const onKey = (event: globalThis.KeyboardEvent) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.target instanceof Element && event.target.closest("[data-pick]") !== null) return;
        if (event.key === "+" || event.key === "=") zoom(STEP);
        else if (event.key === "-") zoom(1 / STEP);
        else if (event.key === "0") fitView();
        else return;
        event.preventDefault();
      };
      node.addEventListener("keydown", onKey);
      return () => node.removeEventListener("keydown", onKey);
    },
    [zoom, fitView],
  );

  return (
    <div ref={keys} className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <DialogTitle className="min-w-0 truncate text-sm">{title}</DialogTitle>
        <div className="ml-auto flex h-7 items-center gap-1">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Zoom out"
            onClick={() => zoom(1 / STEP)}
          >
            <MinusIcon />
          </Button>
          <Button
            size="xs"
            variant="ghost"
            aria-label="Actual size"
            title="Actual size"
            className="w-14"
            onClick={actual}
          >
            <output aria-live="polite" aria-label="Zoom" className="tabular-nums">
              {Math.round(view.scale * 100)}%
            </output>
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label="Zoom in" onClick={() => zoom(STEP)}>
            <PlusIcon />
          </Button>
          <Button size="xs" variant="ghost" onClick={fitView}>
            Fit
          </Button>
          <CopySource source={source} />
          <DialogClose asChild>
            <Button size="icon-xs" variant="ghost" aria-label="Close">
              <XIcon />
            </Button>
          </DialogClose>
        </div>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the parts inside are buttons */}
      <div
        ref={attach}
        onClick={onPick}
        onKeyDown={onPick}
        className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden rounded-md bg-card active:cursor-grabbing"
      >
        <div
          className="absolute top-0 left-0 origin-top-left [&_svg]:h-full [&_svg]:w-full [&_svg]:max-w-none!"
          style={{
            width: size?.w,
            height: size?.h,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          }}
          // biome-ignore lint/security/noDangerouslySetInnerHtml: the same sanitised SVG as inline.
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      </div>
    </div>
  );
}
