import { CheckIcon, CopyIcon, Maximize2Icon, MinusIcon, PlusIcon } from "lucide-react";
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
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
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

/** Fitted inside the page, never drawn larger than Mermaid made it. */
const FIT =
  "flex justify-center [&_svg]:h-auto [&_svg]:max-h-[360px] [&_svg]:max-w-full xl:[&_svg]:max-h-[480px]";

const FOCUS =
  "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]";

function picked(event: MouseEvent | KeyboardEvent): Element | null {
  if ("key" in event && event.key !== "Enter" && event.key !== " ") return null;
  return event.target instanceof Element ? event.target.closest("[data-pick]") : null;
}

/** The page's theme, followed as it changes. */
function useTheme() {
  return useSyncExternalStore(onThemeChange, currentTheme);
}

/** The width and height Mermaid drew a diagram at, from its viewBox. */
function sizeOf(svg: string): { readonly w: number; readonly h: number } | null {
  const box = /viewBox="([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)"/.exec(svg);
  const w = Number(box?.[3]);
  const h = Number(box?.[4]);
  return w > 0 && h > 0 ? { w, h } : null;
}

/**
 * A Mermaid diagram at full content width, fitted to at most 480px tall (360px below 1280px).
 * Clicking opens it in a lightbox that zooms and pans. With `picks`, its parts are buttons in
 * both places, and Enlarge has its own button. Its source sits in a disclosure under it.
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
  useLayoutEffect(() => {
    if (svg !== null && inline.current !== null) decorate?.(inline.current);
  }, [svg, decorate]);
  const pickInline = (event: MouseEvent | KeyboardEvent) => {
    const part = picked(event);
    if (part === null) {
      if (event.type === "click") setOpen(true);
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
      <figure className="rounded-lg border border-dashed p-3 text-sm">
        <figcaption className="mb-1 text-muted-foreground text-xs">
          The diagram did not render: {failure}
        </figcaption>
        <pre className="overflow-x-auto font-mono text-xs">{source}</pre>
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
        className={FIT}
        // Mermaid renders under securityLevel "strict", which sanitises the SVG it returns.
        // biome-ignore lint/security/noDangerouslySetInnerHtml: see above
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    );
  return (
    <figure className="space-y-1">
      <figcaption className="sr-only">{title}</figcaption>
      {picks === undefined ? (
        <button
          type="button"
          aria-label={`Enlarge ${title}`}
          disabled={svg === null}
          onClick={() => setOpen(true)}
          className={`block w-full cursor-zoom-in rounded-lg border bg-card p-3 transition-[border-color] hover:border-ring ${FOCUS}`}
        >
          {drawn}
        </button>
      ) : (
        // The parts are the buttons; a click between them enlarges, as a plain diagram does.
        // biome-ignore lint/a11y/noStaticElementInteractions: Enlarge is its own button too
        <div
          className="relative cursor-zoom-in rounded-lg border bg-card p-3"
          onClick={pickInline}
          onKeyDown={pickInline}
        >
          {drawn}
          <Button
            variant="ghost"
            size="icon-xs"
            className="absolute top-2 right-2"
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
      )}
      <Source source={source} />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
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

/** The Mermaid source under a diagram, closed until asked for, with Copy. */
function Source({ source }: { source: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <details className="group text-xs">
      <summary
        className={`w-fit cursor-pointer select-none rounded-sm px-1 text-muted-foreground hover:text-foreground ${FOCUS}`}
      >
        Diagram source
      </summary>
      <div className="relative mt-1">
        <pre className="max-h-64 overflow-auto rounded-md bg-muted px-3 py-2 pr-10 font-mono text-xs leading-5">
          {source}
        </pre>
        <Button
          variant="ghost"
          size="icon-xs"
          className="absolute top-1.5 right-1.5"
          aria-label={copied ? "Copied" : "Copy diagram source"}
          onClick={() => {
            void navigator.clipboard.writeText(source).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
        </Button>
      </div>
    </details>
  );
}

type View = { readonly scale: number; readonly x: number; readonly y: number };

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;
const STEP = 1.25;

/**
 * The diagram in the lightbox: fitted at first, never larger than drawn; + and − (or Ctrl or Cmd
 * with the wheel, or a pinch) zoom at the pointer, the wheel and a drag pan, 0 fits again.
 */
function Lightbox({
  svg,
  title,
  decorate,
  dragged,
  onPick,
}: {
  svg: string;
  title: string;
  decorate: ((root: HTMLElement) => void) | undefined;
  dragged: { current: boolean };
  onPick: ((event: MouseEvent | KeyboardEvent) => void) | undefined;
}) {
  const size = sizeOf(svg) ?? { w: 800, h: 600 };
  const frame = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });

  const fitView = useCallback(() => {
    const box = frame.current?.getBoundingClientRect();
    if (box === undefined) return;
    const scale = Math.min(1, (box.width - 32) / size.w, (box.height - 32) / size.h);
    setView({ scale, x: (box.width - size.w * scale) / 2, y: (box.height - size.h * scale) / 2 });
  }, [size.w, size.h]);
  useLayoutEffect(fitView, [fitView]);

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
  const actual = () => {
    const box = frame.current?.getBoundingClientRect();
    if (box === undefined) return;
    setView({ scale: 1, x: (box.width - size.w) / 2, y: (box.height - size.h) / 2 });
  };

  // Wheel and drag are listened for on the frame itself: the wheel must be able to stop the
  // browser's own zoom, which a passive React listener cannot.
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null) return;
      frame.current = node;
      const content = node.firstElementChild;
      if (content instanceof HTMLElement) decorate?.(content);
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
      <div className="flex flex-wrap items-center gap-2 pr-10">
        <DialogTitle className="text-sm">{title}</DialogTitle>
        <div className="ml-auto flex items-center gap-1">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Zoom out"
            onClick={() => zoom(1 / STEP)}
          >
            <MinusIcon />
          </Button>
          <output
            aria-live="polite"
            aria-label="Zoom"
            className="w-12 text-center text-muted-foreground text-xs tabular-nums"
          >
            {Math.round(view.scale * 100)}%
          </output>
          <Button size="icon-xs" variant="ghost" aria-label="Zoom in" onClick={() => zoom(STEP)}>
            <PlusIcon />
          </Button>
          <Button size="xs" variant="ghost" onClick={fitView}>
            Fit
          </Button>
          <Button size="xs" variant="ghost" onClick={actual}>
            Actual size
          </Button>
        </div>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the parts inside are buttons */}
      <div
        ref={attach}
        onClick={onPick}
        onKeyDown={onPick}
        className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden rounded-md bg-background active:cursor-grabbing"
      >
        <div
          className="absolute top-0 left-0 origin-top-left [&_svg]:h-full [&_svg]:w-full [&_svg]:max-w-none!"
          style={{
            width: size.w,
            height: size.h,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          }}
          // biome-ignore lint/security/noDangerouslySetInnerHtml: the same sanitised SVG as inline.
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      </div>
    </div>
  );
}
