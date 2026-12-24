import { cn } from "@/lib/utils";

/** follow-me's mark, the two-tone one from assets/logo, in the page's ink and ochre. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="4 16 56 32" className={cn("text-foreground", className)}>
      <g transform="translate(5.76) skewX(-10.2)">
        <path
          fill="currentColor"
          d="M6 37v-5a15 15 0 0 1 30 0 8.75 10.5 0 0 0 17.5 0L58 27v5a15 15 0 0 1-30 0 8.75 10.5 0 0 0-17.5 0z"
        />
        <path className="fill-ochre" d="M15 28.75h8.5v8.5H15zM40.5 26.75H49v8.5h-8.5z" />
      </g>
    </svg>
  );
}
