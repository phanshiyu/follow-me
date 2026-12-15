import { CircleAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Handoff } from "./components/Handoff.tsx";
import { ReviewPage } from "./components/ReviewPage.tsx";
import { api } from "./lib/api.ts";
import { useRoute } from "./lib/route.ts";
import type { State } from "./lib/wire.ts";
import { ReviewProvider } from "./store.tsx";

/** A load this quick shows nothing; a slower one shows the page's shape. */
const SKELETON_AFTER_MS = 150;

const bar = "rounded-md bg-muted motion-safe:animate-pulse";

/** The page's outline while the review loads: header, commit list and three blocks of code. */
function Loading() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <main aria-busy="true" aria-label="Loading the review" className="min-h-screen">
      <span className="sr-only">Loading the review…</span>
      {shown ? (
        <div aria-hidden data-skeleton>
          <div className="flex h-11 items-center gap-3 border-b px-4">
            <div className={`${bar} h-4 w-40`} />
            <div className={`${bar} mx-auto h-4 w-24`} />
            <div className={`${bar} h-7 w-28`} />
          </div>
          <div className="flex">
            <div className="hidden w-[240px] shrink-0 space-y-3 border-r p-3 sm:block">
              {[70, 90, 60, 80, 50, 75].map((width) => (
                <div key={width} className={`${bar} h-3`} style={{ width: `${width}%` }} />
              ))}
            </div>
            <div className="mx-auto w-full max-w-[1232px] space-y-6 px-3 py-6 sm:px-6">
              <div className={`${bar} h-28 rounded-xl`} />
              {[0, 1, 2].map((block) => (
                <div key={block} className="space-y-2">
                  <div className={`${bar} h-4 w-56`} />
                  <div className={`${bar} h-40 rounded-lg`} />
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}

/** One way a page can fail to show: a centred card that says so and leads back to every session. */
export function ErrorCard({ title, detail }: { title: string; detail: string }) {
  return (
    <main className="grid min-h-screen place-items-center bg-background p-4">
      <div className="w-full max-w-md rounded-xl border bg-card p-6 text-center shadow-xs">
        <CircleAlertIcon aria-hidden className="mx-auto mb-3 size-8 text-rose-600" />
        <h1 className="font-semibold text-lg">{title}</h1>
        <p className="mt-1 text-muted-foreground text-sm">{detail}</p>
        <Button asChild className="mt-5">
          <a href="/">All sessions</a>
        </Button>
      </div>
    </main>
  );
}

export function App() {
  const route = useRoute();
  const [state, setState] = useState<State | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    api
      .state()
      .then(setState)
      .catch((error: unknown) =>
        setFailure(error instanceof Error ? error.message : String(error)),
      );
  }, []);
  if (failure !== null) {
    return (
      <ErrorCard
        title="This review isn't available"
        detail={`It finished, or follow-me stopped serving it (${failure}).`}
      />
    );
  }
  if (state === null) return <Loading />;
  return (
    <ReviewProvider initial={state}>
      {route === "report" ? <Handoff /> : <ReviewPage />}
    </ReviewProvider>
  );
}
