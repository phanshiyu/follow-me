import { CircleAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

/** A load this quick shows nothing; a slower one shows the page's shape. */
const SKELETON_AFTER_MS = 150;

const bar = "rounded-md bg-muted motion-safe:animate-pulse";

/** The page's outline while the review loads: header, commit list and three blocks of code. */
export function Loading() {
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
          <div className="flex h-[52px] items-center gap-3 border-border border-b px-5">
            <div className={`${bar} h-4 w-40`} />
            <div className={`${bar} mx-auto h-4 w-24`} />
            <div className={`${bar} h-7 w-28`} />
          </div>
          <div className="flex">
            <div className="hidden w-[264px] shrink-0 space-y-3 border-border border-r px-5 py-6 sm:block">
              {[70, 90, 60, 80, 50, 75].map((width) => (
                <div key={width} className={`${bar} h-3`} style={{ width: `${width}%` }} />
              ))}
            </div>
            <div className="mx-auto w-full max-w-[1100px] space-y-8 px-3 pt-16 pb-6 sm:px-6 folio:pl-[5.25rem]">
              <div className="max-w-[560px] space-y-3">
                <div className={`${bar} h-3 w-20`} />
                <div className={`${bar} h-9 w-80`} />
                <div className={`${bar} h-4 w-64`} />
              </div>
              {[0, 1, 2].map((block) => (
                <div key={block} className="space-y-2">
                  <div className={`${bar} h-4 w-56`} />
                  <div className={`${bar} h-40`} />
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
      <div className="w-full max-w-[460px] border-border border-y px-2 pt-9 pb-10 text-center">
        <CircleAlertIcon aria-hidden className="mx-auto mb-3 size-6 text-vermilion" />
        <h1 className="font-medium font-serif text-chapter">{title}</h1>
        <p className="mt-2 font-serif text-[17px] text-muted-foreground italic">{detail}</p>
        <Button asChild className="mt-6 h-[30px] rounded-[4px] px-3 text-[13px]">
          <a href="/">All sessions</a>
        </Button>
      </div>
    </main>
  );
}
