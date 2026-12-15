import { BellIcon, CheckCheckIcon, EllipsisIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { jumpToThread } from "../lib/jump.ts";
import { loadSet, saveSet } from "../lib/storage.ts";
import { type Notice, noticeOf, titleOfNotice } from "../lib/unread.ts";
import { usePage } from "../page.tsx";
import { useReview } from "../store.tsx";
import { Toast } from "./Toast.tsx";

type Shown = { readonly key: string; readonly notice: Notice; readonly title: string };

/** Marks the notice seen and takes the reviewer to its thread. */
function useOpen() {
  const { markSeen } = useReview();
  return useCallback(
    (notice: Notice) => {
      markSeen([notice.key]);
      if (notice.thread !== null) jumpToThread(notice.thread);
    },
    [markSeen],
  );
}

function useHidden(): boolean {
  const [hidden, setHidden] = useState(document.hidden);
  useEffect(() => {
    const on = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return hidden;
}

const OPEN_BELL = "follow-me:open-bell";

/** Whether the browser could still ask for notifications: supported, and not yet answered. */
function mayAsk(): boolean {
  return "Notification" in window && Notification.permission === "default";
}

/**
 * After the agent answered while this tab was in the background, once per session, an offer to
 * be told next time. Either answer ends it; the browser's own prompt comes only from Turn on.
 */
function useNotifyOffer(missed: boolean) {
  const { notify, setNotify } = usePage();
  const [answered, setAnswered] = useState(() => loadSet("offers").has("notify"));
  const answer = useCallback(() => {
    setAnswered(true);
    saveSet("offers", new Set([...loadSet("offers"), "notify"]));
  }, []);
  const show = missed && !answered && !notify && mayAsk();
  return {
    show,
    accept: () => {
      answer();
      void setNotify(true);
    },
    decline: answer,
  };
}
/** At most this many of the agent's toasts show at once; more fold into one. */
const MAX_TOASTS = 2;

/** The failed writes no one claimed, each with Retry, until retried or dismissed. */
function FailureToasts() {
  const { failures, dismissFailure } = useReview();
  return failures.map((failure) => (
    <Toast
      key={`failure-${failure.id}`}
      tone="error"
      title="Couldn't save that"
      preview={`${failure.message}. Nothing changed on the page.`}
      action="Retry"
      ms={null}
      onAction={() => void failure.retry()}
      onDismiss={() => dismissFailure(failure.id)}
    />
  ));
}

/**
 * The page's toasts in one corner, above the walkthrough bar when it shows. Notifications are
 * polite; an error toast is an alert of its own.
 */
function ToastStack({ children }: { children: ReactNode }) {
  return (
    <section
      aria-label="Notifications"
      aria-live="polite"
      className="toast-stack pointer-events-none fixed right-4 bottom-4 z-50 flex flex-col items-end gap-2"
    >
      {children}
    </section>
  );
}

/** Failed writes for a page without the agent's notices, such as the hand-off. */
export function FailureNotices() {
  return (
    <ToastStack>
      <FailureToasts />
    </ToastStack>
  );
}

/**
 * The agent's answers as they arrive: a toast for each, at most two at once and a third folding
 * them into one "N new from the agent" that opens the bell; a native notification when the tab is
 * in the background and the reviewer asked for them, and the unread count in the tab title. A new
 * plan version has its own banner, so it makes no toast.
 */
export function Notices() {
  const { state, events, unread } = useReview();
  const { notify } = usePage();
  const open = useOpen();
  const hidden = useHidden();
  const [toasts, setToasts] = useState<readonly Shown[]>([]);
  const [missed, setMissed] = useState(false);
  const offer = useNotifyOffer(missed);
  const handled = useRef(0);
  const latest = useRef(state);
  latest.current = state;
  const base = useRef(document.title);

  useEffect(() => {
    const fresh = events.slice(handled.current);
    handled.current = events.length;
    const shown = fresh.flatMap((event): Shown[] => {
      const notice = noticeOf(event);
      return notice === null
        ? []
        : [{ key: notice.key, notice, title: titleOfNotice(notice, latest.current) }];
    });
    if (shown.length === 0) return;
    if (document.hidden) setMissed(true);
    const toasted = shown.filter((s) => s.notice.kind !== "version");
    setToasts((before) => [
      ...before,
      ...toasted.filter((s) => !before.some((b) => b.key === s.key)),
    ]);
    if (document.hidden && notify && Notification.permission === "granted") {
      for (const { notice, title } of shown) {
        const native = new Notification(title, { body: notice.preview, tag: notice.key });
        native.onclick = () => {
          window.focus();
          open(notice);
          native.close();
        };
      }
    }
  }, [events, notify, open]);

  // A toast whose words the reviewer has read in place has nothing left to say.
  const unreadKeys = new Set(unread.map((n) => n.key));
  const live = toasts.filter((t) => unreadKeys.has(t.key));

  useEffect(() => {
    document.title =
      hidden && unread.length > 0 ? `(${unread.length}) ${base.current}` : base.current;
    return () => {
      document.title = base.current;
    };
  }, [hidden, unread.length]);

  const dismiss = useCallback(
    (key: string) => setToasts((before) => before.filter((t) => t.key !== key)),
    [],
  );
  const dismissAll = useCallback(() => setToasts([]), []);
  return (
    <ToastStack>
      <FailureToasts />
      {offer.show && !hidden ? (
        <Toast
          key="notify-offer"
          title="Hear when the agent answers?"
          preview="Get a notification when it replies while this tab is in the background."
          action="Turn on"
          ms={null}
          onAction={offer.accept}
          onDismiss={offer.decline}
        />
      ) : null}
      {live.length > MAX_TOASTS ? (
        <Toast
          key="folded"
          title={`${live.length} new from the agent`}
          preview={live.map((t) => t.title).join(" · ")}
          action="Show all"
          onAction={() => {
            dismissAll();
            window.dispatchEvent(new Event(OPEN_BELL));
          }}
          onDismiss={dismissAll}
        />
      ) : (
        live.map(({ key, notice, title }) => (
          <Toast
            key={key}
            title={title}
            preview={notice.preview}
            action="View"
            onAction={() => {
              open(notice);
              dismiss(key);
            }}
            onDismiss={() => dismiss(key)}
          />
        ))
      )}
    </ToastStack>
  );
}

/** "2 new" in the header: each answer not yet seen, by place and first words. */
export function UnreadMenu() {
  const { state, unread, markSeen } = useReview();
  const open = useOpen();
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    const show = () => setMenuOpen(true);
    window.addEventListener(OPEN_BELL, show);
    return () => window.removeEventListener(OPEN_BELL, show);
  }, []);
  if (unread.length === 0) return null;
  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" aria-label={`${unread.length} new from the agent`}>
          <BellIcon />
          {unread.length} new
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        {unread.map((notice) => (
          <DropdownMenuItem
            key={notice.key}
            className="flex-col items-start gap-0"
            onSelect={() => open(notice)}
          >
            <span className="font-medium">{titleOfNotice(notice, state)}</span>
            <span className="max-w-full truncate text-muted-foreground text-xs">
              {notice.preview}
            </span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => markSeen(unread.map((n) => n.key))}>
          <CheckCheckIcon />
          Mark all as read
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The header's ⋯: where the reviewer opts into native notifications. */
export function PageOptions() {
  const { notify, setNotify } = usePage();
  const blocked = !("Notification" in window) || Notification.permission === "denied";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Page options">
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuCheckboxItem
          checked={notify}
          disabled={blocked}
          onCheckedChange={(on) => void setNotify(on)}
        >
          Notify me when the agent replies
        </DropdownMenuCheckboxItem>
        {blocked ? (
          <p className="px-2 pb-1.5 text-muted-foreground text-xs">
            Notifications are blocked in this browser.
          </p>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
