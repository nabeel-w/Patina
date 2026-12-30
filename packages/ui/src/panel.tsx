import type { ReactNode } from "react";
import { cn } from "./cn.ts";

/** A titled area of the window. Its heading names it for screen readers too. */
export function Panel({
  title,
  heading,
  actions,
  children,
  footer,
  bare = false,
  className,
}: {
  title: string;
  /** Shown in place of the title, which still names the panel for screen readers. Tabs go here. */
  heading?: ReactNode;
  /** Always on screen under the panel, however long its content is. */
  footer?: ReactNode;
  /** For content that fills the panel and scrolls by itself, such as the part or a conversation. */
  bare?: boolean;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const id = `panel-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  return (
    <section
      aria-labelledby={id}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md border border-seam bg-iron",
        className,
      )}
    >
      <header
        className={cn(
          "flex min-h-10 flex-wrap justify-between gap-x-2 border-b border-seam px-3",
          // Tabs stand on the line under them.
          heading ? "items-end" : "items-center py-1",
        )}
      >
        <h2 id={id} className={heading ? "sr-only" : "text-sm font-semibold text-bone"}>
          {title}
        </h2>
        {heading}
        {actions}
      </header>
      {/* Reachable with the keyboard, so that a long panel can be scrolled without a mouse. */}
      {/* "relative" holds the words that only screen readers get, which would otherwise make the window scroll. */}
      {bare ? (
        <div className="relative min-h-0 flex-1">{children}</div>
      ) : (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region has to take focus to scroll by keyboard.
        <div tabIndex={0} className="relative min-h-0 flex-1 overflow-auto p-3">
          {children}
        </div>
      )}
      {footer ? <footer className="border-t border-seam p-3">{footer}</footer> : null}
    </section>
  );
}
