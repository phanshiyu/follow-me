import { CircleAlertIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { announce } from "../lib/announce.ts";
import type { BoxKind, Draft } from "../lib/compose.ts";
import { clearDraft, loadDraft, saveDraft } from "../lib/storage.ts";
import type { Severity } from "../lib/wire.ts";
import { useWriteGate } from "../page.tsx";
import { reportingTo } from "../store.tsx";
import { WriteButton } from "./Gate.tsx";
import { SEVERITIES, SeverityPicker } from "./Severity.tsx";

const KINDS: readonly BoxKind[] = ["ask", "flag"];
const SAVE_MS = 300;
const ARMED_MS = 2000;

/** A box as it is being taken down. */
type Moved = {
  readonly body: string;
  readonly kind: BoxKind;
  readonly severity: Severity | null;
  readonly start: number;
  readonly end: number;
  readonly focused: boolean;
};

/**
 * For the box that may replace one in the same frame: a save can move a box to another row, which
 * makes it anew. It comes back as it was, the page unmoved. The stored draft is no use for this,
 * since it is written a moment after the typing.
 */
const moving = new Map<string, Moved>();

/** ⌘ on a Mac, Ctrl elsewhere: what the hint names and what sends. */
export const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

/** One way to save the box. The first primary action is what Cmd+Enter does. */
export type BoxAction = {
  readonly label: string;
  readonly primary?: boolean;
  readonly run: (draft: Draft) => Promise<boolean>;
};

/**
 * Keeps the box's words in sessionStorage under `key`, 300 ms after the last keystroke and once
 * more as the box closes, unless they were sent or discarded.
 */
function useDraft(key: string | undefined, initial: string) {
  const [body, setBody] = useState(() => (key === undefined ? null : loadDraft(key)) ?? initial);
  const latest = useRef(body);
  latest.current = body;
  const dropped = useRef(false);
  useEffect(() => {
    if (key === undefined) return;
    const timer = setTimeout(() => saveDraft(key, body), SAVE_MS);
    return () => clearTimeout(timer);
  }, [key, body]);
  useEffect(() => {
    if (key === undefined) return;
    return () => {
      if (!dropped.current) saveDraft(key, latest.current);
    };
  }, [key]);
  const discard = () => {
    dropped.current = true;
    if (key !== undefined) clearDraft(key);
  };
  return { body, setBody, discard };
}

/**
 * A textarea with Ask or Flag. Cmd or Ctrl+Enter takes the primary action; Escape cancels, and
 * with words in the box asks a second Escape first. The box closes only once a save went through,
 * so a failed save keeps the text, and with `draftKey` the words outlive the box until sent or
 * discarded. Alt+A and Alt+F pick the kind and Alt+1, 2, 3 a severity, without leaving the box.
 */
export function CommentBox({
  bare = false,
  kind: initialKind,
  label,
  placeholder,
  actions,
  onCancel,
  kinds = true,
  className,
  initialBody = "",
  draftKey,
  calm = false,
}: {
  kind: BoxKind;
  label: string;
  placeholder?: string;
  actions: (kind: BoxKind) => readonly BoxAction[];
  onCancel: () => void;
  kinds?: boolean;
  className?: string;
  /** A first line the reviewer goes on from; the caret starts after it. */
  initialBody?: string;
  /** Where the unsent words are kept, such as "reply|c_x"; without it they go with the box. */
  draftKey?: string;
  /** For a box nobody just asked for: it takes no focus. */
  calm?: boolean;
  /** Inside a thread's card: the field and its buttons, with no card or byline of its own. */
  bare?: boolean;
}) {
  const { body, setBody, discard } = useDraft(draftKey, initialBody);
  const [kind, setKind] = useState(initialKind);
  const [severity, setSeverity] = useState<Severity | null>(null);
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);
  /** Why the last send failed, and which action to try again. */
  const [failure, setFailure] = useState<{ message: string; action: BoxAction } | null>(null);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), ARMED_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  const field = useRef<HTMLTextAreaElement>(null);
  const now = useRef({ draftKey, kind, severity, calm });
  now.current = { draftKey, kind, severity, calm };
  useLayoutEffect(() => {
    const at = field.current;
    if (at === null) return;
    const { draftKey: name } = now.current;
    const was = name === undefined ? undefined : moving.get(name);
    if (was === undefined && !now.current.calm) {
      // The box opens because the reviewer asked for it, so typing starts at once.
      at.focus();
      at.setSelectionRange(at.value.length, at.value.length);
    } else if (was !== undefined) {
      // Set here too, so the caret has its words to sit in before the next render.
      at.value = was.body;
      setBody(was.body);
      setKind(was.kind);
      setSeverity(was.severity);
      at.setSelectionRange(was.start, was.end);
      if (was.focused) at.focus({ preventScroll: true });
    }
    return () => {
      const { draftKey: key, calm: _calm, ...held } = now.current;
      if (key === undefined) return;
      moving.set(key, {
        ...held,
        body: at.value,
        start: at.selectionStart,
        end: at.selectionEnd,
        focused: document.activeElement === at,
      });
      setTimeout(() => moving.delete(key), 0);
    };
  }, [setBody]);
  const available = actions(kind);
  const { canWrite } = useWriteGate();
  const run = async (action: BoxAction | undefined) => {
    if (action === undefined || body.trim() === "" || busy || !canWrite) return;
    setBusy(true);
    setFailure(null);
    const draft: Draft = { body: body.trim(), kind, severity: kind === "flag" ? severity : null };
    const ok = await reportingTo(
      (message) => setFailure({ message, action }),
      () => action.run(draft),
    );
    setBusy(false);
    if (!ok) return;
    discard();
    if (kinds) announce(kind === "ask" ? "Question sent to the agent" : "Flag sent to the agent");
    else announce(`${action.label}: sent`);
    onCancel();
  };
  // Words the reviewer wrote and has not sent: anything but what the box opened with.
  const unsaved = body.trim() !== "" && body.trim() !== initialBody.trim();
  const cancel = () => {
    if (unsaved && !armed) {
      setArmed(true);
      return;
    }
    discard();
    onCancel();
  };
  return (
    <div
      className={cn(
        "space-y-2.5 font-sans",
        !bare && "rounded-[4px] border border-border bg-card px-3.5 pt-2.5 pb-3",
        className,
      )}
    >
      <div
        className={cn(
          "meta flex min-h-6 items-center gap-2 text-muted-foreground",
          // Inside a thread the card already says who and where; the field carries the label.
          bare && "hidden",
        )}
      >
        <span className="font-semibold text-foreground">You</span>
        <span aria-hidden>·</span>
        <span className="min-w-0 truncate">{label}</span>
        {kinds ? (
          <fieldset className="ml-auto flex gap-3">
            <legend className="sr-only">Kind</legend>
            {KINDS.map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                aria-keyshortcuts={k === "ask" ? "Alt+A" : "Alt+F"}
                title={k === "ask" ? "Ask (Alt+A)" : "Flag (Alt+F)"}
                // The caret stays in the box, so typing goes on where it was.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setKind(k)}
                className={cn(
                  "meta h-6 rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-[var(--focus,var(--ring))]",
                  kind === k
                    ? "font-semibold text-foreground underline decoration-[1.5px] decoration-ochre underline-offset-[5px]"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {k === "ask" ? "Ask" : "Flag"}
              </button>
            ))}
          </fieldset>
        ) : null}
      </div>
      <Textarea
        ref={field}
        aria-label={label}
        value={body}
        placeholder={
          placeholder ?? (kind === "ask" ? "What would you like to know?" : "What should change?")
        }
        onChange={(event) => {
          setBody(event.target.value);
          setArmed(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.shiftKey) {
            event.preventDefault();
            void run(available.find((a) => a.primary) ?? available[0]);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            cancel();
          } else if (event.altKey && kinds && (event.code === "KeyA" || event.code === "KeyF")) {
            // event.code, because Alt changes the character a Mac keyboard types.
            event.preventDefault();
            setKind(event.code === "KeyA" ? "ask" : "flag");
          } else if (event.altKey && kinds && /^Digit[1-3]$/.test(event.code)) {
            event.preventDefault();
            const level = SEVERITIES[Number(event.code.slice(5)) - 1] ?? null;
            setKind("flag");
            setSeverity((before) => (before === level ? null : level));
          }
        }}
      />
      {failure === null ? null : (
        <div
          role="alert"
          className="flex items-start gap-2 border-vermilion border-l-2 py-1 pl-3 text-sm text-vermilion"
        >
          <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 flex-1">
            Couldn't {failure.action.label === "Save" ? "save" : "send"}: {failure.message}. Your
            text is kept.
          </span>
          <Button
            size="xs"
            variant="outline"
            className="shrink-0"
            disabled={busy}
            onClick={() => void run(failure.action)}
          >
            Retry
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {kind === "flag" && kinds ? (
          // On a phone severity has its own row, and the buttons stay together under it.
          <div className="max-sm:w-full">
            <SeverityPicker value={severity} onChange={setSeverity} />
          </div>
        ) : null}
        <span aria-live="polite" className="ml-auto font-medium text-ui text-vermilion">
          {armed ? "Press Esc again to discard" : ""}
        </span>
        <Button
          variant="text"
          size="sm"
          className={cn("text-[13px]", armed && "text-vermilion")}
          title="Cancel (Esc)"
          onClick={cancel}
        >
          {armed ? "Discard" : "Cancel"}
        </Button>
        {available.map((action) => (
          <WriteButton
            key={action.label}
            size="sm"
            className="h-[30px] rounded-[4px] px-3 text-[13px]"
            variant={action.primary ? "default" : "outline"}
            disabled={busy || body.trim() === ""}
            aria-busy={busy}
            title={action.primary ? `${action.label} (${MOD}↵)` : undefined}
            onClick={() => void run(action)}
          >
            {/* Both labels share one cell, so the button keeps its width while it sends. */}
            <span className="grid">
              <span className={cn("col-start-1 row-start-1", busy && "invisible")}>
                {action.label}
              </span>
              <span
                aria-hidden={!busy}
                className={cn(
                  "col-start-1 row-start-1 flex items-center justify-center gap-1",
                  !busy && "invisible",
                )}
              >
                <LoaderCircleIcon aria-hidden className="motion-safe:animate-spin" />
                <span className="sr-only">Sending…</span>
              </span>
            </span>
          </WriteButton>
        ))}
      </div>
    </div>
  );
}
