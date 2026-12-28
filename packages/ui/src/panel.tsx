import type { ReactNode } from "react";
import { cn } from "./cn.ts";

/** A titled area of the window. Its heading names it for screen readers too. */
export function Panel({
  title,
  actions,
  children,
  className,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const id = `panel-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  return (
    <section
      aria-labelledby={id}
      className={cn("flex min-h-0 flex-col rounded-md border border-seam bg-iron", className)}
    >
      <header className="flex items-center justify-between gap-2 border-b border-seam px-3 py-2">
        <h2 id={id} className="text-sm font-semibold text-bone">
          {title}
        </h2>
        {actions}
      </header>
      {/* Reachable with the keyboard, so that a long panel can be scrolled without a mouse. */}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region has to take focus to scroll by keyboard. */}
      <div tabIndex={0} className="min-h-0 flex-1 overflow-auto p-3">
        {children}
      </div>
    </section>
  );
}
