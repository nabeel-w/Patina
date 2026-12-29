import type { ReactNode } from "react";
import { cn } from "./cn.ts";

export type Tab<T extends string> = { id: T; label: string; extra?: ReactNode };

/** What ties a tab to its panel, for the panel's own attributes. */
export const tabPanel = (name: string, id: string) => ({
  role: "tabpanel" as const,
  id: `${name}-${id}`,
  "aria-labelledby": `${name}-tab-${id}`,
});

/** Tabs as the WAI-ARIA pattern has them: one stop for the Tab key, and the arrow keys move between them. */
export function Tabs<T extends string>({
  name,
  label,
  tabs,
  value,
  change,
  className,
}: {
  /** Starts the ids, so that two sets of tabs on one page stay apart. */
  name: string;
  label: string;
  tabs: readonly Tab<T>[];
  value: T;
  change: (id: T) => void;
  className?: string;
}) {
  const move = (event: React.KeyboardEvent, index: number) => {
    const to = {
      ArrowRight: (index + 1) % tabs.length,
      ArrowLeft: (index - 1 + tabs.length) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    const next = to === undefined ? undefined : tabs[to];
    if (!next) return;
    event.preventDefault();
    change(next.id);
    document.getElementById(`${name}-tab-${next.id}`)?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className={cn("flex gap-1", className)}>
      {tabs.map((tab, index) => {
        const chosen = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${name}-tab-${tab.id}`}
            aria-selected={chosen}
            aria-controls={`${name}-${tab.id}`}
            tabIndex={chosen ? 0 : -1}
            onClick={() => change(tab.id)}
            onKeyDown={(event) => move(event, index)}
            className={cn(
              "inline-flex items-center gap-1.5 border-b-2 px-2 py-1.5 text-sm font-medium whitespace-nowrap transition-colors",
              chosen ? "border-copper text-bone" : "border-transparent text-ash hover:text-bone",
            )}
          >
            {tab.label}
            {tab.extra}
          </button>
        );
      })}
    </div>
  );
}
